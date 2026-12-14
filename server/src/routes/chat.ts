import type { FastifyInstance } from 'fastify';
import { ChatMessageRequest, CHECK_ELIGIBILITY, CHECK_EXISTING_APPLICATION, matchLoanType, type ChatTurnResponse, type EligibilityResultPayload } from '@builder-chatbot/shared';
import { applicablePath, getStep, nextStepId, renderStep } from '../flow-engine/engine';
import type { StepContext } from '../flow-engine/types';
import { mainFlow } from '../flows';
import { recomputeEligibility, createLeadFromResult, renderFoundProfileSummary } from '../flows/homeLoan';
import { buildGoldLoanRmDetails } from '../flows/goldLoan';
import { buildLasRmDetails } from '../flows/loanAgainstShares';
import { buildBusinessLoanRmDetails } from '../flows/businessLoan';
import { EDITABLE_FIELDS, isEditableField, isFieldEditableNow, PROFILE_FIELDS } from '../flows/editableFields';
import { createSession, loadSession, persistAnswer, advanceCurrentStep, saveSession, logMessage, type SessionState } from '../services/session.service';
import { smsService } from '../services/sms.service';
import { realBureauApi } from '../services/bureau.service';
import { FinfinityApiError } from '../services/finfinityClient';
import { goldLeadService, sandboxGoldLeadService } from '../services/goldLoan.service';
import { isSandboxPan, isSandboxMobile } from '../config/sandbox';
import { leadService, ensureLeadOnce, hasRmSummaryEmailAlreadySent, markRmSummaryEmailSent } from '../services/lead.service';
import { sendLeadCreatedWebhook } from '../services/webhook.service';
import { personalLoanFinancerService, type PlFinancerLenderEntry } from '../services/personalLoanFinancer.service';
import type { FinalLenderOffer } from '../services/eligibility.service';
import { journeyWorkflowService } from '../services/journeyWorkflow.service';
import { env } from '../config/env';
import { emailService } from '../services/email.service';
import { recallIdentity } from '../services/identity.service';
import { recallProfile, recallProductSession, rememberProductSession, forgetProductSession } from '../services/profile.service';
import { verifyLaunchToken } from '../services/launchToken.service';
import { fetchClientToken } from '../services/clientToken.service';
import { searchEmployers } from '../services/employer.service';
import { hmacLookup, maskMobile, maskPan } from '../lib/crypto';
import { logger } from '../lib/logger';
import { UserFacingError } from '../lib/userFacingError';
import { prisma } from '../lib/prisma';
import { redis } from '../lib/redis';
import { z } from 'zod';

const FLOW = mainFlow;

// 2026-11-13 instruction: a per-product session left untouched this long auto-starts fresh on next
// open instead of resuming the old chat — see its use in beginNewSession's resume block below.
const RESUME_IDLE_MS = 10 * 60 * 1000;

function toCtx(state: SessionState, ip: string, userAgent?: string): StepContext {
  return { answers: state.answers, conversationId: state.conversationId, meta: { ip, userAgent } };
}

// Matches the whole (trimmed) answer, not a substring — so it only fires when that's clearly all
// the customer meant, not a coincidental word inside a longer, unrelated answer.
const RESTART_PATTERN = /^(start\s*over|restart(\s*(the\s*)?(chat|conversation|everything))?|start\s*again|reset(\s*(the\s*)?chat)?|new\s*(chat|conversation)?|begin\s*again)[.!]?$/i;

/** `identityToken` (only ever meaningful when starting a brand-new session) lets a customer who
 * verified mobile+OTP within the last 10 minutes skip straight past both — see
 * identity.service.ts and the 'intent'/'mobile'/'triggerOtpDedupe'/'otpDedupe' step guards in
 * homeLoan.ts. An unrecognized/expired/missing token just falls back to a normal blank session. */
async function beginNewSession(ip: string, userAgent: string | undefined, identityToken?: string, launchToken?: string, forceNew?: boolean): Promise<ChatTurnResponse> {
  const ctxAnswers: Record<string, unknown> = {};
  let mobileHash: string | undefined;
  let mobileMasked: string | undefined;

  if (identityToken) {
    const identity = await recallIdentity(identityToken);
    if (identity) {
      Object.assign(ctxAnswers, {
        intent: CHECK_ELIGIBILITY,
        mobile: identity.mobile,
        finfinityAccessToken: identity.finfinityAccessToken,
        finfinityRefreshToken: identity.finfinityRefreshToken,
        remoteCustomerId: identity.remoteCustomerId,
      });
      mobileHash = hmacLookup(identity.mobile);
      mobileMasked = maskMobile(identity.mobile);
    }
  }

  // SDK launch token (see launchToken.service.ts) — a partner's own backend encrypts a customer's
  // product/mobile/email with a shared secret and hands the result straight to the widget; no API
  // call to us is involved in minting it at all.
  // `name` (2026-11-03 instruction: "dont use it anywhere yet... dont show the name they give us
  // also") — stored ONLY as prefilledName, never into answers.name, so nothing anywhere displays
  // it or treats it as the customer's actual name yet. It's kept purely so homeLoan.ts's
  // panNameMismatchChoice fuzzy-match feature has something to compare against the moment it's
  // switched on (see HOME_LOAN_NAME_MISMATCH_CHECK_ENABLED) — until then this field is otherwise
  // completely inert.
  let prefillVerified = false;
  if (launchToken) {
    const prefill = verifyLaunchToken(launchToken);
    if (prefill) {
      if (prefill.product) ctxAnswers.product = prefill.product;
      // Checked against LOAN_TYPES here (not left to the loanType step's own validation) because
      // that step is SKIPPED entirely once ctx.answers.loanType is already set — an invalid value
      // would otherwise silently lock in a loan type that was never a real option, with no chance
      // left to ask properly. An unmatched value here just means the question gets asked normally.
      // matchLoanType (not a strict LOAN_TYPES[...].includes check — see its own 2026-11-30 comment)
      // tolerates case/whitespace differences and a missing "(BT)"/"(LAP)" abbreviation, so a close
      // partner-sent value still resolves to the real canonical option instead of silently failing.
      const matchedLoanType = prefill.product && prefill.loanType ? matchLoanType(prefill.product, prefill.loanType) : undefined;
      if (matchedLoanType) {
        ctxAnswers.loanType = matchedLoanType;
      }
      if (prefill.mobile) ctxAnswers.mobile = prefill.mobile;
      if (prefill.email) ctxAnswers.email = prefill.email;
      if (prefill.name) ctxAnswers.prefilledName = prefill.name;
      if (prefill.product || prefill.mobile || prefill.email) ctxAnswers.intent = CHECK_ELIGIBILITY;
      prefillVerified = Boolean(prefill.verified);
      // Flags every lead that came in through the SDK launch-token path (CIS is the only partner
      // using it today) so the RM summary email can show where the lead originated — a lead with
      // no launch token at all (e.g. a direct widget visit with no partner page) leaves this unset.
      ctxAnswers.leadSource = 'CIS';
    }
  }

  // Cross-product memory (2026-11-12 instruction): CIS embeds 5 product buttons on one page, each
  // opening its own launch token for the SAME customer. `mobile`/`product` are both known by this
  // point (from identityToken above or the launchToken just above) whenever this matters at all —
  // see profile.service.ts's own doc comment for why this is a separate, server-only cache from
  // identityToken rather than an extension of it.
  const mobileForProfile = ctxAnswers.mobile as string | undefined;
  const productForProfile = ctxAnswers.product as string | undefined;

  // forceNew (2026-11-13 — set ONLY by the widget's explicit "Start over" button, see
  // ChatMessageRequest's own doc comment): a deliberate restart must not resolve right back to the
  // same in-progress/completed session via the resume pointer below, and must re-ask everything
  // rather than silently reusing cached PAN/pincode/income/etc. too — "only start new when the
  // customer selects start new" means a genuine restart really does start over, not a disguised
  // resume. Explicitly forgetting the stale pointer (not just skipping the lookup) stops it from
  // resurfacing the next time this product's launch token is opened.
  if (forceNew && mobileForProfile && productForProfile) {
    void forgetProductSession(mobileForProfile, productForProfile);
  }

  if (!forceNew && mobileForProfile && productForProfile) {
    const existing = await recallProductSession(mobileForProfile, productForProfile);
    if (existing) {
      const existingState = await loadSession(existing.sessionToken);
      if (existingState) {
        // Idle-expiry (2026-11-13 instruction: "past 10 mins if someones session is still open
        // reload it to new automatically" — reported after reopening a product 10 minutes later
        // and still landing on the same old chat). `advanceCurrentStep` is the only thing that
        // ever touches Conversation's own row (and so its `@updatedAt`) — it only fires when the
        // customer actually answers something and moves to a new step, never on a bare resume
        // render like this one — so it's a true "last real activity" timestamp, not "last time the
        // tab was open". Past RESUME_IDLE_MS since that, treat it exactly like an explicit "Start
        // over": forget the stale pointer and fall through to the normal fresh-session path below,
        // rather than resuming a chat the customer has effectively walked away from.
        // Bug fixed 2026-11-16 (direct instruction: "if the eligibility has been calculated and
        // the customer has not started start over dont start it again automatically") — a result
        // already shown (any product's own terminal step, checked by TYPE not the literal id
        // 'result' — same convention render() already uses) means there is nothing left to walk
        // through from scratch; idle time alone should never force a restart of a FINISHED check,
        // only of one still mid-flight. The 10-minute idle-expiry below still applies to every
        // in-progress session exactly as before.
        const alreadyFinished = getStep(FLOW, existingState.currentStepId).type === 'result';
        const conversationRow = alreadyFinished
          ? null
          : await prisma.conversation.findUnique({
              where: { id: existingState.conversationId },
              select: { updatedAt: true },
            });
        const idleMs = alreadyFinished ? 0 : conversationRow ? Date.now() - conversationRow.updatedAt.getTime() : Infinity;
        if (idleMs > RESUME_IDLE_MS) {
          await forgetProductSession(mobileForProfile, productForProfile);
        } else {
          // Exact resume — same conversation, wherever it was left, not a fresh start. Still only
          // shows the CURRENT step, not a full transcript replay (deliberate — see this block's own
          // history). But a cold resume (no local chat history on the client — e.g. switching into a
          // product for the first time this page load, or after a reload) landing well past the
          // identity recap left the customer looking at a bare question with zero context: "how much
          // loan amount do you need?" with no idea whose numbers that even is (reported 2026-11-13 —
          // looked like Personal Loan "skipped" the customer-details card Gold Loan/LAS seemed to
          // show, though those only looked fine because the browser's own in-tab cache still had
          // their earlier messages — this reconnects regardless of that). Re-showing the "here's what
          // we have on file" recap every time a known customer's session is cold-resumed past it
          // fixes that — never shown twice in the SAME request (profileFound's own render already
          // includes it once there), so this only ever fires on a step strictly after it.
          const existingCtx = toCtx(existingState, ip, userAgent);
          const response = await render(existingState.currentStepId, existingState.sessionToken, existingCtx);
          if (existingCtx.answers.dedupeFound === true && existingState.currentStepId !== 'profileFound') {
            // Own field, not merged into botMessage (2026-11-13 instruction) — the widget renders
            // this as its own separate bot bubble, above the current question's.
            response.recapMessage = renderFoundProfileSummary(existingCtx);
          }
          return response;
        }
      }
    }
  }

  if (!forceNew && mobileForProfile) {
    const profile = await recallProfile(mobileForProfile);
    if (profile) {
      // Fill gaps only — never clobber something identityToken/launchToken already set more
      // authoritatively for THIS brand-new session.
      if (profile.finfinityAccessToken && !ctxAnswers.finfinityAccessToken) ctxAnswers.finfinityAccessToken = profile.finfinityAccessToken;
      if (profile.finfinityRefreshToken && !ctxAnswers.finfinityRefreshToken) ctxAnswers.finfinityRefreshToken = profile.finfinityRefreshToken;
      if (profile.remoteCustomerId !== undefined && ctxAnswers.remoteCustomerId === undefined) ctxAnswers.remoteCustomerId = profile.remoteCustomerId;
      if (profile.creditScore !== undefined && ctxAnswers.creditScore === undefined) ctxAnswers.creditScore = profile.creditScore;
      if (profile.bureauSource && !ctxAnswers.bureauSource) ctxAnswers.bureauSource = profile.bureauSource;
      if (profile.pincode && !ctxAnswers.pincode) ctxAnswers.pincode = profile.pincode;
      if (profile.income !== undefined && ctxAnswers.income === undefined) ctxAnswers.income = profile.income;
      // Personal Loan reads its own separate `plIncome` key (see personalLoan.ts) rather than the
      // shared `income` field Home Loan/LAP use — both get pre-seeded from the same cached value
      // so income given on EITHER side skips the question on the other.
      if (profile.income !== undefined && ctxAnswers.plIncome === undefined) ctxAnswers.plIncome = profile.income;
      // Same pattern for existing EMIs (2026-11-16 instruction) — can legitimately be 0 ("no"), so
      // every check here is `=== undefined`, never a plain falsy check.
      if (profile.emi !== undefined && ctxAnswers.emi === undefined) ctxAnswers.emi = profile.emi;
      if (profile.emi !== undefined && ctxAnswers.plEmi === undefined) ctxAnswers.plEmi = profile.emi;
      if (profile.pan && !ctxAnswers.pan) ctxAnswers.pan = profile.pan;
      if (profile.fullName && !ctxAnswers.fullName) {
        ctxAnswers.fullName = profile.fullName;
        ctxAnswers.name = profile.fullName;
      }
      if (profile.dob && !ctxAnswers.dob) ctxAnswers.dob = profile.dob;
      if (profile.gender && !ctxAnswers.gender) ctxAnswers.gender = profile.gender;
      if (profile.panDuplicateChecked) ctxAnswers.panDuplicateChecked = true;
    }
  }

  // 2026-11-12 instruction: "if the customer is logged in from cis side then also u dont ask any
  // details" — `verified: true` + a mobile number is what unlocks this; a prefilled mobile with no
  // verification claim still goes through OTP normally. Only hit the real client-token endpoint
  // when nothing's already cached above (cheaper, and avoids a pointless network call on a UAT box
  // where this endpoint doesn't even exist).
  //
  // Known gap, not yet resolved: this only works cleanly for a customer dedupeCheck FINDS
  // (searchcustomer returns a real remoteCustomerId). For a customer dedupeCheck does NOT find,
  // today's code only ever learns a new remoteCustomerId as a side effect of validateotpv2 (the OTP
  // step we're skipping here) — there's no other call site in this flow that creates one. Flagged,
  // not fixed — needs Bitsflow's input before relying on it for a genuinely new customer.
  if (prefillVerified && mobileForProfile && !ctxAnswers.finfinityAccessToken) {
    const clientToken = await fetchClientToken();
    if (clientToken) {
      ctxAnswers.finfinityAccessToken = clientToken;
      // Security-review finding, 2026-11-23: this is the one real risk flagged in the pre-launch
      // audit — EXTERNAL_SDK_SECRET's whole blast radius is "whoever holds it can claim any mobile
      // number is verified," and this is the exact moment that trust gets exercised (OTP skipped
      // entirely, real PII fetched for whatever mobile the launch token claims). No behavior change
      // here, just making every real use of this path visible after the fact — this should log
      // rarely until CIS actually starts sending verified:true for real.
      logger.info({ event: 'launch_token_otp_skipped', mobileMasked }, 'OTP skipped via verified:true launch token + client-token');
    } else {
      logger.warn({ event: 'launch_token_verified_no_client_token' }, 'launch token claimed verified but no client token is configured/available — falling back to the normal OTP flow');
    }
  }

  const firstId = applicablePath(FLOW, { answers: ctxAnswers, conversationId: '', meta: { ip } })[0].id;
  const state = await createSession(FLOW.id, firstId, { answers: ctxAnswers, mobileHash, mobileMasked, panConsent: mobileHash ? true : undefined });
  if (mobileForProfile && productForProfile) {
    void rememberProductSession(mobileForProfile, productForProfile, state.conversationId, state.sessionToken);
  }
  if (mobileHash) {
    // Same compliance trail the 'mobile' step's own onAnswer would have written — skipped here
    // since that step itself never runs for a resumed identity. Marked source: 'identity_resume'
    // (not the default 'mobile_step') since this isn't a fresh consent decision — see ConsentAudit's
    // own doc comment in schema.prisma.
    await prisma.consentAudit.create({ data: { conversationId: state.conversationId, decision: true, source: 'identity_resume', ipAddress: ip, userAgent } });
  }
  const ctx = toCtx(state, ip, userAgent);

  // A resumed identity can land the very FIRST applicable step on an auto ("none"-type) step like
  // dedupeCheck (normal fresh sessions always start on 'intent', an interactive step, so this
  // never came up before). Every other "none"-type step in this flow has its onAnswer run
  // immediately by advanceAndRender the moment it's reached — this is the one entry point that
  // skipped that, which meant its own onAnswer never ran at all: the client's next "continue" call
  // (matching the step it already saw) then treated dedupeCheck as already handled and walked
  // straight past it — past 'pan'/'profileFound' too, since dedupeFound was never actually set —
  // landing on the first step whose guard didn't need dedupeFound resolved (email), asking for
  // details a found customer already has on file.
  let errorText: string | undefined;
  const firstStep = getStep(FLOW, firstId);
  if (firstStep.input(ctx).type === 'none') {
    try {
      await runOnAnswer(firstId, undefined, ctx);
      state.answers = ctx.answers;
      await saveSession(state);
    } catch (err) {
      logger.error({ err, stepId: firstId, conversationId: state.conversationId }, 'first-step onAnswer failed for a new/resumed session');
      errorText = resolveErrorText(err);
    }
  }

  const response = await render(state.currentStepId, state.sessionToken, ctx, errorText);
  if (response.botMessage) await logMessage(state.conversationId, 'bot', response.botMessage, state.currentStepId);
  return response;
}

/** The Message table is a full transcript kept for RM/analyst visibility — it must never hold a
 * secret or a raw PII value in plaintext, the same standard the rest of the app already holds PAN
 * (encrypted) and mobile (hashed) to. Logging the user's raw typed answer unconditionally would
 * have quietly stored real PANs, mobile numbers, and OTP codes in this table regardless. */
function redactForTranscript(stepType: string, value: string): string {
  if (stepType === 'otp') return '••••••';
  if (stepType === 'mobile') return maskMobile(value);
  if (stepType === 'pan') return maskPan(value.trim().toUpperCase());
  return value;
}

/** Runs a step's onAnswer (if any), merging any extra keys it returns into the session's answers. */
async function runOnAnswer(stepId: string, parsed: unknown, ctx: StepContext): Promise<void> {
  const step = getStep(FLOW, stepId);
  if (!step.onAnswer) return;
  const extras = await step.onAnswer(parsed, ctx);
  if (extras) {
    Object.assign(ctx.answers, extras);
    // Persisted under the flat key itself (not namespaced) so a Postgres rehydration after a
    // Redis TTL expiry reconstructs the exact same ctx.answers shape as the live hot state.
    // persistAnswer itself now decides what actually gets written vs. skipped/encrypted (see
    // session.service.ts's NEVER_PERSIST_KEYS/ENCRYPT_KEYS) — centralized there so every call site
    // (this one, the raw current-step answer below, and createSession's own seeding) gets the same
    // protection automatically instead of each needing its own copy of this check.
    for (const [k, v] of Object.entries(extras)) {
      await persistAnswer(ctx.conversationId, k, v);
    }
  }
}

/** Fires the RM summary email — exactly once per REAL customer+product, ever (see
 * hasRmSummaryEmailAlreadySent's own doc comment in lead.service.ts for the cross-conversation
 * dedupe this relies on). `rmSummaryEmailSent` additionally guards against sending again within
 * this one conversation (widget polling, page refresh, etc.).
 *
 * Bug fixed 2026-11-10 (direct instruction): this used to fire the moment eligibility was FIRST
 * shown, for every product — but Home Loan/LAP/Personal Loan all let the customer keep editing
 * income/EMI/etc. from the profile panel right up until they actually pick an offer (see
 * editableFields.ts's notSubmitted). The RM was being notified with whatever numbers happened to be
 * on screen at that first moment, which could be stale by the time the customer actually committed
 * to anything. Now called explicitly once applicationSubmitted is true — the select-offer handler
 * for HL/LAP/PL, gold-submit for Gold Loan — the same moment editing actually locks. Business
 * Loan/LAS set applicationSubmitted the instant their own result exists (no separate "pick an
 * offer" step, nothing left to edit by then anyway), so calling this from their own result render
 * is still correct and unchanged for them. */
async function maybeSendRmSummaryEmail(
  ctx: StepContext,
  payload: { leadCreated?: boolean; rm?: { name: string; phone: string; email: string }; product?: string; loanType?: string; leadId?: string } | undefined,
): Promise<void> {
  if (!payload?.leadCreated || !payload.rm || ctx.answers.rmSummaryEmailSent) return;
  const product = payload.product ?? (ctx.answers.product as string | undefined) ?? 'Unknown';
  const alreadySentElsewhere = await hasRmSummaryEmailAlreadySent(ctx.answers.remoteCustomerId as number | undefined, product);
  if (alreadySentElsewhere) {
    ctx.answers.rmSummaryEmailSent = true;
    await persistAnswer(ctx.conversationId, 'rmSummaryEmailSent', true);
    return;
  }
  // Gold Loan/LAS send everything the customer answered; Business Loan sends everything except
  // PAN and CIBIL score (2026-10-21 instruction) — every other product still only gets the
  // generic rows above, unchanged.
  const productDetails =
    product === 'Gold Loan'
      ? buildGoldLoanRmDetails(ctx)
      : product === 'Loan Against Securities'
        ? buildLasRmDetails(ctx)
        : product === 'Business Loan'
          ? buildBusinessLoanRmDetails(ctx)
          : undefined;
  // Security-review finding, 2026-10-23: the "sent" flag used to be set BEFORE this call, so a
  // real SMTP failure (sendRmSummary logs and swallows its own error, see email.service.ts) was
  // marked permanently "done" anyway — the RM silently never heard about the lead with nothing
  // to retry it. Now only persisted once the send actually reports success.
  const sent = await emailService.sendRmSummary({
    // TEMPORARY (2026-10-21 instruction) — every send goes to RM_EMAIL_OVERRIDE_TO instead of
    // the real/fallback RM's own email, for test visibility. RM name/phone shown in the email
    // body are still the real assigned RM's — only the actual delivery address is overridden.
    rm: env.RM_EMAIL_OVERRIDE_TO ? { ...payload.rm, email: env.RM_EMAIL_OVERRIDE_TO } : payload.rm,
    customerName: ctx.answers.name as string | undefined,
    mobile: ctx.answers.mobile as string | undefined,
    customerEmail: ctx.answers.email as string | undefined,
    product,
    loanType: payload.loanType,
    leadId: payload.leadId,
    source: ctx.answers.leadSource as string | undefined,
    productDetails,
  });
  if (sent) {
    ctx.answers.rmSummaryEmailSent = true;
    await persistAnswer(ctx.conversationId, 'rmSummaryEmailSent', true);
    await markRmSummaryEmailSent(ctx.conversationId);
  }
}

/** renderStep + the one bit of extra state (the computed result payload) it doesn't know about — every
 * call site that might render the 'result' step goes through this so the payload is never forgotten. */
async function render(stepId: string, sessionToken: string, ctx: StepContext, errorText?: string): Promise<ChatTurnResponse> {
  const response = renderStep(FLOW, stepId, sessionToken, ctx, errorText);
  response.product = ctx.answers.product as string | undefined;
  // Checked by step TYPE (not the literal id "result") so every product's own terminal step — each
  // has its own unique id, e.g. 'plResult'/'glResult'/'blResult' (see flows/personalLoan.ts etc.) —
  // gets the same treatment as homeLoan.ts's 'result' step, without homeLoan.ts needing to know
  // these other flows exist.
  const isResultType = getStep(FLOW, stepId).type === 'result';
  if (isResultType && ctx.answers.intent === CHECK_ELIGIBILITY) {
    response.result = ctx.answers.resultPayload;
    // Offer to share PAN for a lead/RM follow-up only when PAN is genuinely still unknown — the
    // Home Loan "declined PAN upfront" path is the only real case for this. Personal/Gold/Business
    // loan always already have a real PAN by their own result step (they branch off AFTER the full
    // identity chain — see personalLoan.ts's doc comment), so this naturally stays false for them
    // even when leadCreated is false for an unrelated reason — e.g. Gold Loan's real
    // "customer already has an active Muthoot lead" case (see goldLoan.service.ts) — where offering
    // to "share PAN" would be nonsensical since it's already fully known.
    const payload = ctx.answers.resultPayload as { leadCreated?: boolean; rm?: { name: string; phone: string; email: string }; product?: string; loanType?: string; leadId?: string } | undefined;
    response.panOffer = !payload?.leadCreated && !ctx.answers.pan;
    // The no-contact-consent branch never asked for a mobile number either — the offer needs to
    // collect one too before a lead/RM follow-up is even possible.
    response.panOfferNeedsMobile = !ctx.answers.mobile;

    // Business Loan/LAS only — see maybeSendRmSummaryEmail's own doc comment for why HL/LAP/PL/
    // Gold Loan call it explicitly from select-offer/gold-submit instead of from here.
    if (ctx.answers.applicationSubmitted === true) {
      await maybeSendRmSummaryEmail(ctx, payload);
    }
  }
  if (isResultType && ctx.answers.intent === CHECK_EXISTING_APPLICATION) {
    // The status branch otherwise dead-ends here — offer a way back into either flow instead of
    // leaving "Start over" (which re-asks the intent question) as the only option.
    response.statusCheck = true;
  }
  if (ctx.answers.identityToken) response.identityToken = ctx.answers.identityToken as string;
  return response;
}

const OTP_STEP_IDS = ['otpDedupe', 'otpBureauFound', 'otpBureauNotFound', 'otpPanDuplicateVerify', 'otpEmailDuplicateVerify', 'otpBureauRealFound', 'otpBureauRealNotFound'];

// Bug fixed 2026-11-22/23 (real prod customer, first real bureau pull ever run: the CIBIL OTP never
// arrived and there was no way to ask for a new one) — every OTP step above gets its code from our
// own smsService.sendOtp (a simple mobile-number resend), but the REAL bureau consent step's OTP
// needs its own handling. Initial fix (2026-11-22) called generateBureau() again, which starts an
// entirely NEW bureau session (new otp_session_id/question) — confirmed with Bitsflow (2026-11-23)
// that's not how they expect a resend to work: it reuses the EXISTING session via validatebureau's
// own `resendOTP: true` flag instead (see resendBureauOtp in bureau.service.ts). Covers both found
// (otpBureauRealFound) and not-found (otpBureauRealNotFound) customers — the earlier fix only
// handled the found case, leaving brand-new customers (the segment most likely to need a resend on
// a first partner integration) with no way to ask for a new code at all.
const REAL_BUREAU_OTP_STEP_IDS = ['otpBureauRealFound', 'otpBureauRealNotFound'];

// Direct instruction (2026-11-23): a real bureau resend re-triggers a real, billed CIBIL/Experian
// action with no natural ceiling otherwise — cap it at 2 total attempts per conversation ("once,
// and if that one fails, one retry"), separate from and on top of the existing 30s pacing cooldown.
const MAX_REAL_BUREAU_OTP_RESENDS = 2;

/** A step's onAnswer throwing here almost always means an external call failed (a real bank API
 * timing out, erroring, or being unreachable) — never something the customer did wrong. Shown as
 * a generic, friendly message rather than the underlying error (which may name an internal
 * service/endpoint), and logged with enough detail on the server side to actually debug it. */
const EXTERNAL_SERVICE_ERROR_TEXT = "We're having trouble reaching one of our services right now. Please try again in a moment.";

// Bug fixed 2026-11-06: a real customer hit a repeating getpandetail 402 and kept retrying for over
// an hour, because EXTERNAL_SERVICE_ERROR_TEXT above actively tells people to "try again in a
// moment" even when the underlying issue is NOT a momentary blip — see alerting.service.ts, which is
// what actually knows the difference (the same endpoint+code failing many times in a short window).
const SYSTEMIC_SERVICE_ERROR_TEXT =
  "We're having a wider issue with one of our partner services right now, and our team has already been notified. Trying again immediately probably won't help — please check back in a little while.";

/** Picks the right customer-facing text for a thrown error — a UserFacingError's own message as-is,
 * the "known, ongoing issue" text when alerting.service.ts has flagged this exact failure as
 * systemic (see FinfinityApiError.isSystemic), or the generic fallback otherwise. Centralized so the
 * three call sites below can't drift out of sync with each other on this logic. */
function resolveErrorText(err: unknown, knownSafeMessages: string[] = []): string {
  if (err instanceof UserFacingError) return err.message;
  if (err instanceof Error && knownSafeMessages.includes(err.message)) return err.message;
  if (err instanceof FinfinityApiError && err.isSystemic) return SYSTEMIC_SERVICE_ERROR_TEXT;
  return EXTERNAL_SERVICE_ERROR_TEXT;
}

/** Advances currentStepId forward one step, executing the new step's onAnswer immediately (see architecture notes). */
async function advanceAndRender(state: SessionState, fromStepId: string, ctx: StepContext): Promise<ChatTurnResponse> {
  const nextId = nextStepId(FLOW, fromStepId, ctx);
  if (!nextId) {
    // Shouldn't happen — 'result' is always the last applicable step — but fail safe by re-rendering current.
    return await render(fromStepId, state.sessionToken, ctx);
  }
  // Only auto-executing steps (input type "none" — apiFetch/message/result) run their onAnswer
  // immediately on arrival, since there's no user input to wait for. Interactive steps (mobile,
  // otp, choice, etc.) must wait until the user actually submits a value for THAT step — handled
  // in the main route handler, not here.
  const nextStep = getStep(FLOW, nextId);
  if (nextStep.input(ctx).type === 'none') {
    try {
      await runOnAnswer(nextId, undefined, ctx);
    } catch (err) {
      // Nothing about `state`/`ctx.answers` has been mutated for this step yet (the throw happens
      // before any of that below), so it's safe to just re-render the step the customer was
      // already sitting on, with a friendly error — same as an interactive step's onAnswer failing.
      logger.error({ err, stepId: nextId, conversationId: ctx.conversationId }, 'auto-step onAnswer failed');
      const errorText = resolveErrorText(err);
      const response = await render(fromStepId, state.sessionToken, ctx, errorText);
      if (err instanceof UserFacingError && err.action) response.errorAction = err.action;
      return response;
    }
  }
  state.currentStepId = nextId;
  state.answers = ctx.answers;
  await advanceCurrentStep(ctx.conversationId, nextId);
  await saveSession(state);

  const response = await render(nextId, state.sessionToken, ctx);
  if (response.botMessage) await logMessage(ctx.conversationId, 'bot', response.botMessage, nextId);
  return response;
}

interface EditOutcome {
  ok: boolean;
  error?: string;
  display?: string;
  resultPayload?: unknown;
  /** A new chat-log entry confirming what changed — shown as its own bot bubble, not folded
   * silently into the sidebar, so the transcript actually reflects that (and what) was edited. */
  summaryMessage?: string;
  /** A second bubble right after, since the whole point of the edit was to see how it changed
   * the number — explicitly says so when it now comes back ineligible, rather than the result
   * card silently going blank where the sanction amount used to be. */
  eligibilityMessage?: string;
}

/** Called by the profile-panel edit endpoint (/api/chat/edit) — the only real way a customer
 * revises an answer after the fact; there's no free-text "change my income to 90000" chat parser
 * anywhere (confirmed 2026-10-17 — an earlier comment here implied one existed). Revalidates
 * through the field's own step definition (so an edit can never bypass the rules a fresh answer
 * would have to pass), then re-runs eligibility math if a result already exists. */
async function applyFieldEdit(state: SessionState, ctx: StepContext, field: string, rawValue: string): Promise<EditOutcome> {
  if (!isEditableField(field)) return { ok: false, error: 'That detail can\'t be edited directly — start a new check if it needs to change.' };
  // Locked the moment a real application has gone in (see editableFields.ts's notSubmitted) —
  // checked before the found/not-found reason below so the customer gets the right explanation.
  if (ctx.answers.applicationSubmitted === true) {
    return { ok: false, error: "This application has already been submitted and can't be edited anymore — start a new eligibility check if anything needs to change." };
  }
  // An existing (dedupe-found) customer's segment/pincode/email came from Finfinity's own
  // verified records — only income/emi (always self-declared either way) stay editable for them.
  if (!isFieldEditableNow(ctx, field)) {
    return { ok: false, error: "That detail is on file with your verified profile and can't be edited here — only income and existing EMIs can." };
  }

  const step = getStep(FLOW, field);
  const validation = step.validate?.(rawValue, ctx) ?? { ok: true, parsed: rawValue };
  if (!validation.ok) return { ok: false, error: validation.error };
  // Known gap, not fixed here (security-review finding, 2026-10-23): this only re-validates an
  // edited email's FORMAT, not whether it belongs to a different existing customer — the real
  // duplicate-email check only runs during initial signup (emailDuplicateCheck in homeLoan.ts),
  // which is a multi-step OTP-gated flow (check -> choice -> verify), not a single validator
  // function this edit path could just call inline. Wiring a profile-panel edit into that same
  // multi-step flow would need real restructuring (the edit endpoint would have to hand control
  // back to the conversation's step machine mid-edit) — left alone rather than attempting that
  // under this batch of fixes; flag for a follow-up if email-duplicate-on-edit matters in practice.

  ctx.answers[field] = validation.parsed;
  await persistAnswer(ctx.conversationId, field, validation.parsed);

  const fieldDef = EDITABLE_FIELDS.find((f) => f.key === field)!;
  const outcome: EditOutcome = { ok: true, display: fieldDef.format(ctx) };
  outcome.summaryMessage = `Got it — ${fieldDef.label} updated to ${outcome.display}.`;
  await logMessage(ctx.conversationId, 'bot', outcome.summaryMessage);

  // Security-review finding, 2026-10-23: this used to call Home Loan's own recomputeEligibility
  // unconditionally for ANY product's edit — editing a Business Loan address, or income/pincode/
  // email on a Personal or Gold Loan result, ran Home Loan's eligibility math against data it was
  // never designed to read, which usually came back "no eligibility" and silently replaced a real
  // result with a wrong one. Home Loan/LAP (the product recomputeEligibility actually exists for)
  // keeps the real recompute; every other product's editable fields (segment/income/emi/pincode/
  // email, and Business Loan's address) don't feed into that product's own eligibility math anyway
  // (Personal Loan's offers come from a real, non-idempotent BRE call chain that isn't safe to
  // re-fire on every edit; Gold Loan's cap comes from gold weight/purity, neither of which is
  // editable here; Business Loan/LAS have no eligibility math at all, just a lead) — so for those,
  // the answer is saved and the existing result is left exactly as it was instead of being
  // reached into with the wrong product's formula.
  const product = ctx.answers.product as string | undefined;
  const isHomeLoanOrLap = !product || product === 'Home loan' || product === 'Loan Against Property';
  if (ctx.answers.resultPayload && isHomeLoanOrLap) {
    const updated = await recomputeEligibility(ctx, ctx.answers.resultPayload as any);
    ctx.answers.resultPayload = updated;
    await persistAnswer(ctx.conversationId, 'resultPayload', updated);
    outcome.resultPayload = updated;
    outcome.eligibilityMessage = (updated as { eligible?: boolean }).eligible
      ? "Here's your updated eligibility."
      : "Based on this update, there's no eligibility for your profile right now.";
    await logMessage(ctx.conversationId, 'bot', outcome.eligibilityMessage);
  }

  state.answers = ctx.answers;
  await saveSession(state);
  return outcome;
}

export async function chatRoutes(app: FastifyInstance) {
  app.post('/api/chat/message', async (req, reply) => {
    const body = ChatMessageRequest.parse(req.body ?? {});
    const ip = req.ip;
    const userAgent = req.headers['user-agent'];

    // --- Brand new session ---
    if (!body.sessionToken) {
      return reply.send(await beginNewSession(ip, userAgent, body.identityToken, body.launchToken, body.forceNew));
    }

    const state = await loadSession(body.sessionToken);
    if (!state) {
      return reply.code(404).send({ error: 'session_not_found', message: 'This session has expired. Please start again.' });
    }

    const ctx = toCtx(state, ip, userAgent);
    const currentStep = getStep(FLOW, state.currentStepId);

    // No stepId at all means "just tell me where I am" — a fresh page load resuming an existing
    // session via a stored sessionToken. Never treat this as an answer submission (an interactive
    // step's validate() would otherwise see an empty value and show a spurious error).
    // A stale/replayed stepId that doesn't match is handled the same way: just re-sync the client.
    if (!body.stepId || body.stepId !== state.currentStepId) {
      return reply.send(await render(state.currentStepId, state.sessionToken, ctx));
    }

    // A customer typing "start over"/"restart"/etc. as their answer to whatever question is on
    // screen wants a fresh conversation, not to have that phrase validated as an actual answer to
    // the current step (which would usually just show a validation error and confuse them).
    if (typeof body.value === 'string' && RESTART_PATTERN.test(body.value.trim())) {
      return reply.send(await beginNewSession(ip, userAgent, body.identityToken, body.launchToken, true));
    }

    const inputSpec = currentStep.input(ctx);

    // --- "Continue" signal for an already-rendered auto step (apiFetch/message) — no value to validate. ---
    if (inputSpec.type === 'none' && currentStep.type !== 'result') {
      const response = await advanceAndRender(state, state.currentStepId, ctx);
      return reply.send(response);
    }
    if (currentStep.type === 'result') {
      // Terminal step — nothing more to validate, just re-serve the current result (e.g. a
      // page-reload resync, or the idempotent "continue" the widget sends after rendering it).
      return reply.send(await render(state.currentStepId, state.sessionToken, ctx));
    }

    // --- Interactive step: validate the user's answer ---
    if (body.value !== undefined) {
      await logMessage(ctx.conversationId, 'user', redactForTranscript(currentStep.type, body.value), state.currentStepId);
    }
    const validation = currentStep.validate?.(body.value, ctx) ?? { ok: true, parsed: body.value };

    if (!validation.ok) {
      // Persist ctx.answers even on a failed validation — validateChoice() may have stashed a
      // "did you mean X?" suggestion on it, which needs to survive until the next message.
      await saveSession(state);
      const response = await render(state.currentStepId, state.sessionToken, ctx, validation.error);
      return reply.send(response);
    }

    // --- Valid answer: run side effects, persist, advance ---
    try {
      await runOnAnswer(state.currentStepId, validation.parsed, ctx);
    } catch (err) {
      // Every current interactive step's onAnswer only ever throws its own deliberately
      // customer-safe messages (e.g. "Incorrect OTP" — none of which are UserFacingError, just
      // plain Errors written to be shown as-is) — but a future step wired to a real external call
      // must not leak that call's raw error text, so the same allow-list applies here too.
      const knownSafeMessages = ['Incorrect OTP. Please try again.', 'Too many incorrect attempts. Please request a new OTP.'];
      const message = resolveErrorText(err, knownSafeMessages);
      if (message === EXTERNAL_SERVICE_ERROR_TEXT || message === SYSTEMIC_SERVICE_ERROR_TEXT) logger.error({ err, stepId: state.currentStepId, conversationId: ctx.conversationId }, 'interactive-step onAnswer failed');
      const response = await render(state.currentStepId, state.sessionToken, ctx, message);
      return reply.send(response);
    }

    ctx.answers[state.currentStepId] = validation.parsed;
    await persistAnswer(ctx.conversationId, state.currentStepId, validation.parsed);
    state.answers = ctx.answers;

    const response = await advanceAndRender(state, state.currentStepId, ctx);
    return reply.send(response);
  });

  app.post('/api/chat/resend-otp', async (req, reply) => {
    const body = ChatMessageRequest.pick({ sessionToken: true }).parse(req.body ?? {});
    if (!body.sessionToken) return reply.code(400).send({ error: 'missing_session_token' });

    const state = await loadSession(body.sessionToken);
    if (!state) return reply.code(404).send({ error: 'session_not_found', message: 'This session has expired. Please start again.' });
    if (!OTP_STEP_IDS.includes(state.currentStepId) || !state.answers.mobile) {
      return reply.code(409).send({ error: 'not_awaiting_otp' });
    }

    const cooldownKey = `otp:resend-cooldown:${state.conversationId}`;
    // Security-review finding, 2026-10-23: this used to read the cooldown key, then only set it
    // later after a successful send — two resend clicks arriving close enough together could both
    // read "no cooldown" before either one set it, letting both through as real sends. SET ... NX
    // claims the cooldown atomically in the same call that checks it, so only one concurrent request
    // can ever win. If the send itself then fails for a reason OTHER than the real backend's own
    // cooldown, the claim is released below so the customer isn't stuck waiting on a resend that
    // never actually went out.
    const isRealBureauStep = REAL_BUREAU_OTP_STEP_IDS.includes(state.currentStepId);

    // Separate, stricter cap for the bureau step specifically — a real, billed CIBIL/Experian
    // action, unlike the free SMS resend every other OTP step uses. Counted (and persisted)
    // regardless of whether the attempt below actually succeeds, per direct instruction: "once,
    // unless it fails then one retry" — i.e. a hard ceiling of attempts, not of successes.
    if (isRealBureauStep) {
      const resendCount = (state.answers.bureauOtpResendCount as number | undefined) ?? 0;
      if (resendCount >= MAX_REAL_BUREAU_OTP_RESENDS) {
        return reply.code(429).send({ error: 'resend_limit_reached', message: "You've already requested a new code the maximum number of times for this check — please start over if you still haven't received it." });
      }
      state.answers.bureauOtpResendCount = resendCount + 1;
      await persistAnswer(state.conversationId, 'bureauOtpResendCount', resendCount + 1);
    }

    const claimed = await redis.set(cooldownKey, '1', 'EX', 30, 'NX');
    if (!claimed) return reply.code(429).send({ error: 'resend_too_soon', message: 'Please wait a bit before requesting another OTP.' });

    try {
      if (isRealBureauStep) {
        // Confirmed with Bitsflow (2026-11-23): reuses the EXISTING otp_session_id (and, for CIBIL,
        // the same questionKey/answerKey/ChallengeConfigGUID already on file) via validatebureau's
        // own `resendOTP: true` — NOT a fresh generateBureau() call, which would start an entirely
        // new session. See resendBureauOtp's own doc comment in bureau.service.ts.
        const a = state.answers;
        await realBureauApi.resendBureauOtp({
          bureauType: a.bureauRealType as 'CIBIL' | 'EXPERIAN',
          customerId: a.bureauRealCustomerId as number,
          otpSessionId: a.bureauRealOtpSessionId as string,
          phoneNumber: a.mobile as string,
          questionKey: a.bureauRealQuestionKey as string | undefined,
          answerKey: a.bureauRealAnswerKey as string | undefined,
          challengeConfigGuid: a.bureauRealChallengeGuid as string | undefined,
          token: a.finfinityAccessToken as string,
        });
      } else {
        await smsService.sendOtp(state.conversationId, state.answers.mobile as string);
      }
    } catch (err) {
      // The real Finfinity backend has its OWN resend cooldown (OTPWAIT, commonly ~60s — longer
      // than our own 30s Redis cooldown above), so this can legitimately fire even once our own
      // cooldown has expired. Previously unhandled here — any error, including this expected one,
      // crashed to a generic 500. Surface it the same safe way as the cooldown check above instead.
      if (err instanceof FinfinityApiError && err.code === 'OTPWAIT') {
        return reply.code(429).send({ error: 'resend_too_soon', message: 'Please wait a bit before requesting another OTP.' });
      }
      await redis.del(cooldownKey);
      logger.error({ err, event: 'resend_otp_failed' }, 'resend-otp failed');
      return reply.code(502).send({ error: 'resend_failed', message: "Couldn't resend the OTP right now — please try again shortly." });
    }
    return reply.send({ ok: true });
  });

  // Security-review finding, 2026-10-23: see ChatMessageRequest's own comment in shared/src/index.ts
  // — same reasoning, applied to this route's own request schemas.
  const EditRequest = z.object({ sessionToken: z.string().max(128), field: z.string().max(100), value: z.string().max(1000) });

  app.post('/api/chat/edit', async (req, reply) => {
    const body = EditRequest.parse(req.body ?? {});
    const state = await loadSession(body.sessionToken);
    if (!state) return reply.code(404).send({ ok: false, error: 'This session has expired. Please start again.' });

    const ctx = toCtx(state, req.ip, req.headers['user-agent']);
    const outcome = await applyFieldEdit(state, ctx, body.field, body.value);
    return reply.send(outcome);
  });

  /** Fired when the customer taps the Gold Loan submit card — the ENTIRE real submission to
   * Finfinity/Muthoot happens here now (create_anacity_lead + setmuthootlenderoffer +
   * muthootleadgeneration, see services/goldLoan.service.ts's submitApplication), not before.
   * Redesigned 2026-10-15: previously lead creation + lender attach happened silently as soon as
   * glResult was reached, before any customer action — meaning a customer who never clicked submit
   * still had a real lead permanently blocking any future real attempt (Finfinity allows only one
   * Muthoot lead per customer). Nothing real touches Finfinity until this one explicit click now. */
  app.post('/api/chat/gold-submit', async (req, reply) => {
    const body = ChatMessageRequest.pick({ sessionToken: true }).parse(req.body ?? {});
    if (!body.sessionToken) return reply.code(400).send({ ok: false, error: 'missing_session_token' });

    const state = await loadSession(body.sessionToken);
    if (!state) return reply.code(404).send({ ok: false, error: 'This session has expired. Please start again.' });
    const resultPayload = state.answers.resultPayload as { eligible?: boolean; leadId?: string; rm?: { name: string; phone: string; email: string } } | undefined;
    if (state.currentStepId !== 'glResult' || !resultPayload?.eligible) {
      return reply.code(409).send({ ok: false, error: 'not_awaiting_gold_submit' });
    }
    // The real lead (and real RM) were already created the moment this branch was entered
    // (glCreateLead, see flows/goldLoan.ts) — this endpoint only attaches Muthoot and submits,
    // the two calls that actually consume Finfinity's "one Muthoot lead per customer" slot. The RM
    // summary email fires below, once the submission actually succeeds — not at glResult's first
    // render — see maybeSendRmSummaryEmail's own doc comment for why.
    if (!resultPayload.leadId || !resultPayload.rm) {
      return reply.code(409).send({ ok: false, error: 'no_lead_for_gold_submit' });
    }

    // SANDBOX_TEST_PAN/SANDBOX_TEST_MOBILE (config/sandbox.ts): never reaches the real Muthoot
    // submission, even in production — see sandboxGoldLeadService's own comment.
    const isSandboxCustomer = isSandboxPan(state.answers.pan as string | undefined) || isSandboxMobile(state.answers.mobile as string | undefined);
    const result = await (isSandboxCustomer ? sandboxGoldLeadService : goldLeadService).submitApplication({
      leadId: resultPayload.leadId,
      rm: resultPayload.rm,
      token: state.answers.finfinityAccessToken as string | undefined,
    });

    // A real submission (or a confirmed prior one — alreadyExists) locks the profile panel's edit
    // pencils (see editableFields.ts's notSubmitted). A transient failure leaves editing open so
    // the customer can still retry with corrected details.
    if (result.ok || result.alreadyExists) {
      const ctx = toCtx(state, req.ip, req.headers['user-agent']);
      ctx.answers.applicationSubmitted = true;
      await persistAnswer(ctx.conversationId, 'applicationSubmitted', true);
      // Bug fixed 2026-11-02: persistAnswer only writes Postgres — loadSession's fast path reads
      // the Redis-cached session blob first (see session.service.ts), which this never refreshed.
      // The very next request within the cache's TTL (e.g. a profile-panel refresh) saw the stale
      // cached copy with no applicationSubmitted at all, so the edit lock silently never took
      // effect until the cache happened to expire. saveSession writes the updated answers back to
      // Redis immediately, same as the normal step-answer flow already does elsewhere in this file.
      await saveSession(state);
      await maybeSendRmSummaryEmail(ctx, { leadCreated: true, rm: resultPayload.rm, product: 'Gold Loan', loanType: 'Gold Loan', leadId: resultPayload.leadId });
    }

    return reply.send(result);
  });

  const SelectOfferRequest = z.object({ sessionToken: z.string().max(128), lenderName: z.string().max(100) });

  /** Fired when the customer picks a specific lender's offer on a result screen — POST
   * /leadflow/setbrefinanceroffertenure, confirmed live (2026-10-15) to work identically for Home
   * Loan, LAP, and Personal Loan (see lead.service.ts's setOfferTenure doc comment). Home Loan/LAP
   * already have a real lead by this point (created earlier in their own flow); Personal Loan does
   * not yet — its real lead is created HERE, lazily, via create_anacity_lead (2026-10-16 — switched
   * from createcorplead, which never returned an RM), only because the customer explicitly picked
   * an offer, same "nothing real until explicit action" principle as Gold Loan's submit click. */
  app.post('/api/chat/select-offer', async (req, reply) => {
    const body = SelectOfferRequest.parse(req.body ?? {});
    const state = await loadSession(body.sessionToken);
    if (!state) return reply.code(404).send({ ok: false, error: 'This session has expired. Please start again.' });

    const isResultStep = getStep(FLOW, state.currentStepId)?.type === 'result';
    const payload = state.answers.resultPayload as EligibilityResultPayload | undefined;
    if (!isResultStep || !payload?.offers?.length) {
      return reply.code(409).send({ ok: false, error: 'not_awaiting_offer_select' });
    }

    const offer = payload.offers.find((o) => o.name === body.lenderName);
    if (!offer) return reply.code(400).send({ ok: false, error: 'unknown_lender' });

    const ctx = toCtx(state, req.ip, req.headers['user-agent']);
    const token = ctx.answers.finfinityAccessToken as string | undefined;
    let leadId = payload.leadId;
    let rm: { name: string; phone: string; email: string } | undefined;
    // Bug fixed 2026-11-25 (real customer report, Sparsh's own test: "couldn't select this offer",
    // 3 identical failures in a row) — this whole block had no try/catch at all. finfinityAccessToken
    // deliberately never survives a Redis TTL expiry (see session.service.ts's NEVER_PERSIST_KEYS) —
    // a customer who sits on the eligibility screen for more than the session's idle window before
    // picking a lender loses it entirely, and the real call below then fails with a clean, already-
    // written "Your session needs to be refreshed" message (finfinityClient.ts's own 401 handling) —
    // except nothing here ever caught it, so it crashed to a bare 500 and the widget showed a generic
    // "couldn't select this offer" with no indication a restart would fix it.
    try {
    if (!leadId) {
      // Routed through ensureLeadOnce (2026-10-31 fix, same as every flow's own lead-creation step)
      // instead of calling leadService.createLead directly — reuses an existing real lead for this
      // customer+product if one already exists, rather than risking a duplicate in this rarer
      // "no lead yet by the time an offer was picked" edge case.
      const lead = await ensureLeadOnce({
        conversationId: ctx.conversationId,
        rawPan: ctx.answers.pan as string,
        panMasked: maskPan(ctx.answers.pan as string),
        name: ctx.answers.name as string | undefined,
        mobileMasked: ctx.answers.mobile ? maskMobile(ctx.answers.mobile as string) : undefined,
        creditScore: ctx.answers.creditScore as number | undefined,
        product: payload.product,
        loanType: payload.loanType,
        remoteCustomerId: ctx.answers.remoteCustomerId as number | undefined,
        token,
      });
      if (!lead.builderLeadId) return reply.code(502).send({ ok: false, error: 'lead_creation_failed' });
      leadId = lead.builderLeadId;
      rm = lead.rm;
      // This is the fallback "no lead yet by the time an offer was picked" path — by now the
      // customer's already seen eligibility, so loan amount/income are already collected. Fire CIS's
      // webhook here with the full picture (2026-11-06), same as every other product's own moment.
      if (!lead.reused) {
        void sendLeadCreatedWebhook({
          leadId: lead.builderLeadId,
          name: ctx.answers.name as string | undefined,
          mobile: ctx.answers.mobile as string | undefined,
          email: ctx.answers.email as string | undefined,
          pan: ctx.answers.pan as string | undefined,
          product: payload.product,
          loanType: payload.loanType,
          segment: ctx.answers.segment as string | undefined,
          pincode: ctx.answers.pincode as string | undefined,
          city: ctx.answers.pincodeArea as string | undefined,
          loanAmount: Number(ctx.answers.plLoanAmount) || undefined,
          monthlyIncome: Number(ctx.answers.plIncome ?? ctx.answers.income) || undefined,
        });
      }
      payload.leadId = leadId;
      payload.leadCreated = true;
      if (rm) payload.rm = rm;
      ctx.answers.resultPayload = payload;
      await persistAnswer(ctx.conversationId, 'resultPayload', payload);
    }

    // Personal Loan's real financer chain (off by default — see personalLoanFinancer.service.ts)
    // needs two extra calls (setcorpamtten + pl_financer_offer) before the tenure can be confirmed
    // — writes the customer's chosen lender/amount/tenure onto the lead, then recomputes the final
    // numbers for exactly that selection. Every other product skips straight to setOfferTenure, same
    // as before this chain existed.
    let plRawLender: PlFinancerLenderEntry | undefined;
    if (payload.product === 'Personal Loan' && env.PL_REAL_FINANCER_CHAIN_ENABLED) {
      const rawByLender = ctx.answers.plFinancerRawByLender as Record<string, PlFinancerLenderEntry> | undefined;
      plRawLender = rawByLender?.[body.lenderName];
      if (!plRawLender) return reply.code(500).send({ ok: false, error: 'missing_financer_lender_data' });
      await personalLoanFinancerService.confirmOffer({
        leadId,
        lender: plRawLender,
        requestedLoanAmount: Number(ctx.answers.plLoanAmount),
        requestedTenureMonths: offer.tenureYears * 12,
        token,
      });
    }

    // Home Loan/LAP never called setcorpamtten at all before this fix (2026-12-14, per CIS's own
    // documented "Step 11 fix" — CIS_Step11_Offer_Selection_Example_Guide.pdf) — without it, FRM
    // throws "Error in Fetching" when opening this lead's offer-detail page. payload.offersRawByLender
    // is only populated by the real (non-mock) eligibility service — absent for a sandbox/mock
    // customer, in which case this is skipped (no real FRM record exists to fix up anyway).
    const hlRawOffer = payload.offersRawByLender?.[body.lenderName] as FinalLenderOffer | undefined;
    if ((payload.product === 'Home loan' || payload.product === 'Loan Against Property') && hlRawOffer) {
      await leadService.setOfferDetails(
        leadId,
        {
          reqLoanAmount: Math.round(offer.amountLakh * 100000),
          reqTenure: offer.tenureYears * 12,
          emi: hlRawOffer.emi,
          lenderName: hlRawOffer.lender_name,
          roi: hlRawOffer.rate,
          pfAmount: hlRawOffer.pf,
          eligibleLoanAmount: hlRawOffer.eligibility_amount,
          eligibleTenure: hlRawOffer.max_tenure,
          finEligResponse: hlRawOffer,
        },
        token,
      );
    }

    // hasMultipleTenure/emi forwarded from whichever raw offer object is available (PL's own
    // financerwiseeligibility entry, or HL/LAP's getcustomeroffers entry) — see lead.service.ts's
    // setOfferTenure doc comment. Left undefined (same payload as before this fix) for any case with
    // no raw data (e.g. a sandbox/mock customer).
    const offerTenureDetails = plRawLender
      ? { hasMultipleTenure: plRawLender.hasMultipleTenure, emi: plRawLender.emi }
      : hlRawOffer
        ? { hasMultipleTenure: hlRawOffer.hasMultipleTenure, emi: hlRawOffer.emi }
        : undefined;
    await leadService.setOfferTenure(leadId, offer.tenureYears * 12, token, offerTenureDetails);

    // 2026-12-14: getwebpage is the documented final call in HL/LAP/PL's own sequence, right after
    // offer+tenure selection — see journeyWorkflow.service.ts's own doc comment on why this never
    // redirects the customer on our side.
    await journeyWorkflowService.getWebPage(leadId, Number(leadId), token);
    } catch (err) {
      logger.error({ err, event: 'select_offer_failed', conversationId: ctx.conversationId }, 'select-offer failed');
      return reply.code(502).send({ ok: false, error: 'select_offer_failed', message: resolveErrorText(err) });
    }

    // The explicit "apply with this lender" action — the real submission for Home Loan/LAP/
    // Personal Loan (see editableFields.ts's notSubmitted). Locks the profile panel's edit pencils
    // from here on; only a brand-new conversation (started via "start over") brings them back.
    ctx.answers.applicationSubmitted = true;
    await persistAnswer(ctx.conversationId, 'applicationSubmitted', true);

    // Bug fixed 2026-11-02 ("selected offer vanishes on reload"): which lender was picked used to
    // live only in the browser's DOM (resultCard.ts's thank-you swap) — a fresh page load re-fetched
    // the same resultPayload, which still had the full offers list and no memory of the pick, so the
    // widget asked the customer to select an offer all over again. Persisting it onto the payload
    // itself lets renderResultCard jump straight to the thank-you state on any later render.
    payload.selectedLenderName = body.lenderName;
    ctx.answers.resultPayload = payload;
    await persistAnswer(ctx.conversationId, 'resultPayload', payload);

    // See maybeSendRmSummaryEmail's own doc comment — this, not the first eligibility render, is
    // the actual "customer committed, numbers are now final" moment for HL/LAP/PL.
    await maybeSendRmSummaryEmail(ctx, payload);

    // Bug fixed 2026-11-02: persistAnswer only writes Postgres — loadSession's fast path reads the
    // Redis-cached session blob first (see session.service.ts), which this never refreshed. The
    // very next request within the cache's TTL (a profile-panel refresh, or a reload before the
    // cache happened to expire) saw the stale cached copy — no applicationSubmitted, no
    // selectedLenderName — so the edit lock silently never took effect and the offer looked
    // unselected again. saveSession writes the updated answers back to Redis immediately, same as
    // the normal step-answer flow already does elsewhere in this file.
    await saveSession(state);

    return reply.send({ ok: true, leadId, rm });
  });

  const PanOfferRequest = z.object({
    sessionToken: z.string().max(128),
    decision: z.enum(['decline']).optional(),
    pan: z.string().max(20).optional(),
    mobile: z.string().max(20).optional(),
  });

  /** Post-eligibility offer for anyone who declined PAN up front (and, for the no-contact-consent
   * branch, mobile too): "decision: decline" just dismisses it, a valid "pan" (plus "mobile" when
   * missing) creates the lead from the already-computed result — no OTP/bureau pull here, just
   * identity + the numbers already on screen. */
  app.post('/api/chat/pan-offer', async (req, reply) => {
    const body = PanOfferRequest.parse(req.body ?? {});
    const state = await loadSession(body.sessionToken);
    if (!state) return reply.code(404).send({ ok: false, error: 'This session has expired. Please start again.' });
    if (state.currentStepId !== 'result' || !state.answers.resultPayload) {
      return reply.code(409).send({ ok: false, error: 'not_awaiting_pan_offer' });
    }

    const ctx = toCtx(state, req.ip, req.headers['user-agent']);

    if (body.decision === 'decline') {
      return reply.send({ ok: true });
    }

    // Security-review finding, 2026-10-23: this used to let a second /pan-offer call through
    // unconditionally — ensureLead (called below via createLeadFromResult) already stops a SECOND
    // real lead from being created, but it also means a PAN submitted here after one was already on
    // file just got silently swapped into ctx.answers.pan/resultPayload while the real lead (and its
    // Lead row) stayed registered under the FIRST PAN — the customer-facing state and the actual
    // Finfinity lead would then disagree about whose PAN this application is under. A PAN is already
    // on file either from the normal consent flow or from an earlier pan-offer call, so there's
    // nothing left for this endpoint to do.
    if (ctx.answers.pan) {
      return reply.code(409).send({ ok: false, error: 'A PAN is already on file for this application.' });
    }

    if (!ctx.answers.mobile) {
      const mobile = (body.mobile || '').trim();
      if (!/^[6-9]\d{9}$/.test(mobile)) {
        return reply.code(400).send({ ok: false, error: 'Enter a valid 10-digit mobile number.' });
      }
      ctx.answers.mobile = mobile;
      await prisma.conversation.update({
        where: { id: ctx.conversationId },
        data: { mobileHash: hmacLookup(mobile), mobileMasked: maskMobile(mobile) },
      });
      await persistAnswer(ctx.conversationId, 'mobile', mobile);
    }

    const pan = (body.pan || '').trim().toUpperCase();
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) {
      return reply.code(400).send({ ok: false, error: 'Enter a valid PAN, e.g. ABCDE1234F.' });
    }

    const updated = await createLeadFromResult(ctx, ctx.answers.resultPayload as any, {
      pan,
      name: ctx.answers.name as string | undefined,
      creditScore: ctx.answers.creditScore as number | undefined,
    });
    ctx.answers.pan = pan;
    ctx.answers.resultPayload = updated;
    await persistAnswer(ctx.conversationId, 'pan', pan);
    await persistAnswer(ctx.conversationId, 'resultPayload', updated);
    state.answers = ctx.answers;
    await saveSession(state);

    return reply.send({ ok: true, resultPayload: updated });
  });

  /** What the live profile panel renders — every editable field's current value (blank if not yet answered). */
  app.post('/api/chat/profile', async (req, reply) => {
    const body = ChatMessageRequest.pick({ sessionToken: true }).parse(req.body ?? {});
    if (!body.sessionToken) return reply.code(400).send({ error: 'missing_session_token' });
    const state = await loadSession(body.sessionToken);
    if (!state) return reply.code(404).send({ error: 'session_not_found' });

    const ctx = toCtx(state, req.ip, req.headers['user-agent']);
    const fields = PROFILE_FIELDS.map((f) => ({ key: f.key, label: typeof f.label === 'function' ? f.label(ctx) : f.label, editable: f.editable(ctx), value: f.format(ctx) })).filter((f) => f.value !== '');
    return reply.send({ fields });
  });

  // Backs every 'typeahead'-type step's input (see InputSpec in shared) — `searchKey` picks which
  // server-side list to search; add a new entry here when a second typeahead-backed field shows up.
  const TYPEAHEAD_SEARCHERS: Record<string, (query: string) => string[]> = { employer: searchEmployers };
  const TypeaheadSearchRequest = z.object({ searchKey: z.string().max(50), query: z.string().max(100) });
  app.post('/api/chat/typeahead-search', async (req, reply) => {
    const body = TypeaheadSearchRequest.parse(req.body ?? {});
    const search = TYPEAHEAD_SEARCHERS[body.searchKey];
    if (!search) return reply.code(400).send({ error: 'unknown_search_key' });
    return reply.send({ matches: search(body.query) });
  });
}
