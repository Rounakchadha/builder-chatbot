import { Prisma } from '@prisma/client';
import { env } from '../config/env';
import { isSandboxPan } from '../config/sandbox';
import { encryptPii } from '../lib/crypto';
import { logger } from '../lib/logger';
import { prisma } from '../lib/prisma';
import { finfinityClient } from './finfinityClient';
import { journeyWorkflowService } from './journeyWorkflow.service';

export interface LeadProfile {
  conversationId: string;
  panMasked: string;
  name?: string;
  mobileMasked?: string;
  creditScore?: number;
  product: string;
  loanType: string;
  /** The real backend's own integer customer id — required by create_anacity_lead. Absent when
   * we've only ever created a local mock Customer row (no real backend configured yet). */
  remoteCustomerId?: number;
  /** The most recent access token captured this conversation (from OTP #1, or OTP #2/bureau if
   * that's happened) — required by the real service. */
  token?: string;
}

export interface LeadSyncResult {
  builderLeadId: string | null;
  status: 'synced' | 'failed' | 'pending';
  /** The real relationship manager Finfinity actually assigned to this lead — returned right in
   * create_anacity_lead's own response. Only ever set by the real service; the mock leaves this
   * undefined so the flow's placeholder RM (see flows/rm.ts's pickRm) still applies there. */
  rm?: { name: string; phone: string; email: string };
  /** True only for a genuine double-submit of the SAME conversation (a retried request after a
   * network blip, a double click) — see ensureLeadOnce's own comment. Removed 2026-11-16 (explicit
   * instruction): this used to also cover reusing a prior lead for the same real customer+product
   * across DIFFERENT conversations, so a repeat visit never created a new real lead or notified
   * CIS again — every repeat run now creates its own genuinely new lead instead. */
  reused?: boolean;
  /** Whatever was last successfully synced onto this lead (see Lead.lastSyncedFinancialsJson's own
   * comment in schema.prisma) — undefined on a genuinely new lead (nothing synced yet), so callers
   * naturally always sync the first time. */
  lastSyncedFinancialsJson?: string | null;
}

/** Everything updatelead accepts — the fields getcustomeroffers actually needs to compute a real
 * eligibility number, which create_anacity_lead alone never captures. */
export interface LeadFinancials {
  loanType: string; // our display string, e.g. "Fresh purchase" — mapped below
  income: number;
  emi: number;
  propertyIdentified: boolean;
  propertyType?: string;
  occupancy?: string;
  collateralType?: string;
  propertyValue?: number;
}

export interface LeadService {
  createLead(profile: LeadProfile): Promise<LeadSyncResult>;
  /** Syncs income/EMI/property details onto an already-created lead. `token` is the most recent
   * access token captured this conversation. */
  updateLead(leadId: string, financials: LeadFinancials, token?: string): Promise<void>;
  /** Records the customer's chosen tenure for whichever offer they picked — POST
   * /leadflow/setbrefinanceroffertenure, confirmed live (2026-10-15) to work identically across
   * Home Loan, LAP, and Personal Loan leads (same payload shape, no product-specific quirks).
   * `details` (added 2026-12-14, per CIS's documented "Step 11 fix") carries the real offer's own
   * hasMultipleTenure/emi when the caller has them — omitted entirely (same payload as before this
   * fix) when it doesn't, so any path we haven't confirmed raw data for behaves exactly as before. */
  setOfferTenure(leadId: string, tenureMonths: number, token?: string, details?: OfferTenureDetails): Promise<void>;
  /** POST /leadflow/setcorpamtten for Home Loan/LAP — added 2026-12-14 per CIS's documented "Step 11
   * fix" (CIS_Step11_Offer_Selection_Example_Guide.pdf): without this call (with the chosen offer's
   * full raw JSON in fin_elig_response), FRM throws "Error in Fetching" when opening the lead's
   * offer-detail page. Personal Loan already has its own equivalent call in
   * personalLoanFinancer.service.ts's confirmOffer — this is only for HL/LAP, which never called
   * setcorpamtten at all before this fix. */
  setOfferDetails(leadId: string, offer: SetOfferDetailsInput, token?: string): Promise<void>;
}

/** The real offer's own hasMultipleTenure/emi, when the caller has the raw object (HL/LAP's
 * offersRawByLender, or PL's rawByLender) to read them from. */
export interface OfferTenureDetails {
  hasMultipleTenure?: string;
  emi?: unknown;
}

export interface SetOfferDetailsInput {
  reqLoanAmount: number;
  reqTenure: number;
  emi: unknown;
  lenderName: string;
  roi: unknown;
  pfAmount: unknown;
  eligibleLoanAmount: unknown;
  eligibleTenure: unknown;
  /** The exact raw offer object from getcustomeroffers, forwarded unmodified — see this interface's
   * own doc comment above on why this is mandatory per Bitsflow/CIS's own documented fix. */
  finEligResponse: unknown;
}

/**
 * Stubbed until the Builder module's lead-creation API docs/credentials are
 * shared. Called exactly once per conversation, only when panConsent=true
 * and the CIBIL pull succeeded (enforced by the route, not here).
 */
class MockLeadService implements LeadService {
  async createLead(profile: LeadProfile): Promise<LeadSyncResult> {
    logger.info({ event: 'lead_create_mock', conversationId: profile.conversationId, product: profile.product }, 'mock lead created (Builder module not yet wired)');
    return { builderLeadId: `MOCK-${profile.conversationId.slice(0, 8)}`, status: 'pending' };
  }

  async updateLead(): Promise<void> {
    logger.info({ event: 'lead_update_mock' }, 'mock lead update (no-op — nothing real to sync)');
  }

  async setOfferTenure(): Promise<void> {
    logger.info({ event: 'lead_set_offer_tenure_mock' }, 'mock offer-tenure select (no-op — nothing real to sync)');
  }

  async setOfferDetails(): Promise<void> {
    logger.info({ event: 'lead_set_offer_details_mock' }, 'mock setcorpamtten (no-op — nothing real to sync)');
  }
}

/** Only "fresh" is a confirmed real value (from Ritendra's example payload) — the rest (balance
 * transfer, LAP-specific) are a best-effort guess pending confirmation of the real enum. */
function mapLoanType(loanType: string): string {
  // Was 'balance_transfer' — confirmed live (2026-10-21) that updatelead rejects it outright for
  // BOTH Home Loan and LAP ("Loan type 'Balance Transfer' is not valid for product HL/LAP"),
  // meaning every Balance Transfer customer's income/EMI silently never reached the real lead.
  // 'loan_takeover' is the real value (partner-confirmed, re-verified live on fresh HL and LAP
  // leads 76137/76138 — "Lead Updated Successfully" both times). A 'bt+topup' value also exists
  // and was verified working too, but isn't wired in — no top-up option exists anywhere in this
  // flow for the customer to actually choose it (2026-10-21 instruction: "topup is not an option").
  if (loanType.includes('Balance transfer')) return 'loan_takeover';
  if (loanType === 'Loan Against Property (LAP)') return 'lap';
  return 'fresh'; // 'Fresh purchase' or 'Property purchase'
}

// Bug fixed 2026-11-19 (live failure: real customer hit updatelead's INVALID_PROPERTY_TYPE for
// "plot purchase" on UAT, silently dropping their income/EMI sync — same class of bug as
// mapLoanType above, confirmed live 2026-10-21 but the fix was never actually applied to this
// call site, only documented). A plain `.toLowerCase()` matches 2 of Home Loan's 4 options
// ("Row house"/"Bungalow") but not the other 2 — confirmed live: "apartment" and "plot purchase"
// are both rejected outright with INVALID_PROPERTY_TYPE; the real values are "apartment/flat" and
// "plot". LAP's own three options (Residential/Commercial/Industrial) are unaffected by this —
// their lowercased form already works and isn't touched here.
const PROPERTY_TYPE_OVERRIDES: Record<string, string> = {
  apartment: 'apartment/flat',
  'plot purchase': 'plot',
};
function mapPropertyType(propertyType: string | undefined): string {
  if (!propertyType) return '';
  const lower = propertyType.toLowerCase();
  return PROPERTY_TYPE_OVERRIDES[lower] ?? lower;
}

/** Our display strings -> the real backend's product codes for create_anacity_lead. 'GL'/'PL'/'BL'
 * confirmed live against UAT (2026-10-16) — same call, same real RM-in-response behavior as HL/LAP,
 * now the MAIN lead-creation path for every product (superseding createcorplead, which never
 * returned an RM — see goldLoan.service.ts/businessLoan.service.ts, now updated to use this too). */
export const PRODUCT_CODE: Record<string, string> = {
  'Home loan': 'HL',
  'Loan Against Property': 'LAP',
  'Loan Against Securities': 'LAS',
  'Gold Loan': 'GL',
  'Personal Loan': 'PL',
  'Business Loan': 'BL',
};

// Confirmed live against UAT (2026-09-23): "FINFINITY" (the docs' example value) is not a real
// registered campaign and crashed create_anacity_lead with an internal server error every time
// ("Error processing UTM params" / "object of type 'NoneType' has no len()") — "anacity" (matching
// the endpoint's own name) is a real one and works. Env-configurable (see config/env.ts) since prod
// uses its own campaign code ("CIS") — defaults to the UAT value so nothing changes there.
const CAMPAIGN_CODE = env.FINFINITY_CAMPAIGN_CODE;

interface CreateLeadResponse {
  leadid: number;
  customer_id: number;
  product_code: string;
  // Confirmed live (2026-09-29): create_anacity_lead assigns a real relationship manager right
  // away and hands their details back in this same response.
  rm_name?: string;
  rm_email?: string;
  rm_mobile_number?: string;
}

/** Real Lead-creation API — POST /leadflow/create_anacity_lead. Needs the real backend's own
 * customer_id, which only exists once a customer has actually gone through searchcustomer (found)
 * or validateotpv2 (not-found) against the real backend — see dedupe.service.ts/sms.service.ts. */
class RealLeadService implements LeadService {
  async createLead(profile: LeadProfile): Promise<LeadSyncResult> {
    if (profile.remoteCustomerId === undefined) {
      throw new Error('createLead: no remoteCustomerId on this conversation — the real backend needs one from searchcustomer or validateotpv2 first');
    }
    const productCode = PRODUCT_CODE[profile.product];
    if (!productCode) throw new Error(`createLead: no product_code mapping for "${profile.product}"`);

    // retryOnTransient: false — this creates a brand-new lead every call; retrying blind after a
    // timeout risks creating a second real lead if the first request actually landed.
    const results = await finfinityClient.post<CreateLeadResponse[]>(
      env.FINFINITY_LEAD_ENDPOINT,
      {
        customer_id: profile.remoteCustomerId,
        product_code: productCode,
        campaign_code: CAMPAIGN_CODE,
      },
      { token: profile.token, retryOnTransient: false },
    );
    const lead = results[0];
    if (!lead) throw new Error('create_anacity_lead returned no data');

    // Raw 10-digit, no country code or spacing — formatted to match the same "+91 XXXXX XXXXX"
    // style the placeholder RM list already used, so a real RM doesn't look inconsistent.
    const rmPhone = lead.rm_mobile_number && /^\d{10}$/.test(lead.rm_mobile_number)
      ? `+91 ${lead.rm_mobile_number.slice(0, 5)} ${lead.rm_mobile_number.slice(5)}`
      : lead.rm_mobile_number;
    const rm = lead.rm_name && lead.rm_email && rmPhone ? { name: lead.rm_name, email: lead.rm_email, phone: rmPhone } : undefined;

    // 2026-12-07: sync Bitsflow's own journey state right after each real milestone call — see
    // journeyWorkflow.service.ts's own doc comment. Skipped for Gold Loan: CIS's doc states its
    // backend advances current_page automatically for this product, no journeyWorkflow hit needed.
    if (productCode !== 'GL') {
      await journeyWorkflowService.advance(String(lead.leadid), lead.leadid, profile.token, 1);
    }

    // 2026-12-14: Loan Against Securities has no updatelead/getcustomeroffers/offer-selection step
    // at all (per CIS's doc, eligibility is computed on CIS's own side) — lead creation IS this
    // product's entire real sequence, so getwebpage (the documented final call for every product)
    // belongs right here for LAS specifically. Every other product calls it at its own later,
    // actual terminal point instead (see routes/chat.ts's select-offer handler for HL/LAP/PL,
    // goldLoan.service.ts for GL, businessLoan.service.ts for BL).
    if (productCode === 'LAS') {
      await journeyWorkflowService.getWebPage(String(lead.leadid), lead.leadid, profile.token);
    }

    return { builderLeadId: String(lead.leadid), status: 'synced', rm };
  }

  /** Real API — POST /leadflow/updatelead. Their example shows occupancy_type/collateral_type as
   * plain lowercased versions of the same option names we already show the customer (e.g. our
   * "Apartment/Flat" -> their "apartment/flat") — applying that pattern to property_type too, since
   * it wasn't shown non-blank in their example. */
  async updateLead(leadId: string, financials: LeadFinancials, token?: string): Promise<void> {
    // seller_type/completion_status/carpet_area/resale_flag are collected for Finfinity's record-
    // keeping only — never asked of the customer, never shown to them, and not used in our own
    // eligibility math. Per Ritendra: "builder" for seller_type when a property's actually been
    // identified (even though "individual" is a valid option) — but blank when it hasn't, since
    // there's no seller at all yet to describe (2026-10-16 direct instruction). A fixed carpet_area
    // of 1000, and resale_flag: false (never a resale). completion_status is "completed" unless the
    // chosen property/collateral is a plot, in which case it's "yet_to_start" (a plot has nothing
    // built yet). resale_flag doesn't come back in updatelead's own response either way (confirmed
    // live, 2026-10-08 — identical response whether sent true/false/"Yes"/1/omitted/a bogus field
    // name), but a real lead (75305) was confirmed changed on Finfinity's own internal side after
    // sending it, so it is a real field.
    const isPlot = /plot/i.test(financials.propertyType ?? '') || /plot/i.test(financials.collateralType ?? '');

    await finfinityClient.post(
      '/leadflow/updatelead',
      {
        leadid: Number(leadId),
        loan_type: mapLoanType(financials.loanType),
        monthly_income: financials.income,
        bonus_income: 0, // not collected in chat
        rental_income: 0, // not collected in chat
        existing_emi: financials.emi,
        property_identified: financials.propertyIdentified ? 'Yes' : 'No',
        property_type: mapPropertyType(financials.propertyType),
        occupancy_type: financials.occupancy?.toLowerCase().replace(/[^a-z]+/g, '_'),
        // Was a plain .toLowerCase() with no separator normalization, unlike occupancy_type right
        // above it — broke any multi-word option (e.g. "School/College" -> "school/college",
        // "Nursing Home" -> "nursing home") and was confirmed live (2026-10-16) to get "APMC"
        // rejected outright as "Invalid collateral type" even single-worded. Normalizing to match
        // occupancy_type's pattern fixes the multi-word cases; APMC's rejection is a separate,
        // already-flagged issue (its own value may simply not be in their accepted list at all).
        collateral_type: financials.collateralType?.toLowerCase().replace(/[^a-z]+/g, '_'),
        property_value: financials.propertyValue,
        seller_type: financials.propertyIdentified ? 'builder' : '',
        completion_status: isPlot ? 'yet_to_start' : 'completed',
        carpet_area: '1000',
        resale_flag: false,
      },
      { token },
    );

    // 2026-12-07: per CIS's documented sequence, updatelead is followed by a LOOP of journeyWorkflow
    // hits (their internal page machine advances through several intermediate pages this one call
    // triggers) — LAP's loop is 3 hits, HL's is 4 (doc-observed counts, unconfirmed against live
    // response shape yet — see journeyWorkflow.service.ts).
    const isLap = mapLoanType(financials.loanType) === 'lap';
    await journeyWorkflowService.advance(leadId, Number(leadId), token, isLap ? 3 : 4);
  }

  async setOfferTenure(leadId: string, tenureMonths: number, token?: string, details?: OfferTenureDetails): Promise<void> {
    // hasMultipleTenure/emi added 2026-12-14 per CIS's documented "Step 11 fix" (this endpoint's
    // own example always includes emi, even for the single-EMI case) — only when the caller actually
    // has the real offer's raw values; omitted entirely otherwise, so any path we haven't confirmed
    // raw data for sends the exact same payload as before this fix. hasMultipleTenure === 'Y' means
    // Bitsflow's emi field is itself a slab-wise array/object (per their doc) — JSON.stringify
    // forwards it as-is rather than assuming a plain number.
    const hasMultipleTenure = details?.hasMultipleTenure ?? 'N';
    const emiField = details?.emi === undefined ? undefined : hasMultipleTenure === 'Y' ? JSON.stringify(details.emi) : String(details.emi);

    // retryOnTransient defaults to true (safe — this just records a choice, not a creation) — no
    // override needed, unlike the non-idempotent lead-creation calls above.
    await finfinityClient.post(
      '/leadflow/setbrefinanceroffertenure',
      { leadid: Number(leadId), hasMultipleTenure, tenure: String(tenureMonths), ...(emiField !== undefined ? { emi: emiField } : {}) },
      { token },
    );

    // 2026-12-07: single journeyWorkflow hit after tenure selection, same for every product that
    // calls this (HL/LAP -> /SetCustomerLoanDetail, PL -> /PLAddressSelection) — see
    // journeyWorkflow.service.ts's own doc comment.
    await journeyWorkflowService.advance(leadId, Number(leadId), token, 1);
  }

  async setOfferDetails(leadId: string, offer: SetOfferDetailsInput, token?: string): Promise<void> {
    await finfinityClient.post(
      '/leadflow/setcorpamtten',
      {
        leadid: Number(leadId),
        req_loan_amount: String(offer.reqLoanAmount),
        req_tenure: String(offer.reqTenure),
        emi: String(offer.emi),
        lender_name: offer.lenderName,
        roi: String(offer.roi),
        pf_amount: String(offer.pfAmount),
        eligible_loan_amount: String(offer.eligibleLoanAmount),
        eligible_tenure: String(offer.eligibleTenure),
        fin_elig_response: offer.finEligResponse,
      },
      { token },
    );
  }

}

const configuredLeadService: LeadService = env.FINFINITY_API_BASE_URL ? new RealLeadService() : new MockLeadService();
const sandboxLeadService: LeadService = new MockLeadService();

/** Same per-call sandbox routing as pan/bureau/dedupe.service.ts. Bug fixed 2026-12-03 (real
 * failure: Sai testing the CIS reviewer sandbox identity on Loan Against Securities hit
 * "createLead: no remoteCustomerId on this conversation" — lead creation was the one real-backend
 * call in the whole journey that was never gated for a sandbox identity, since it only ever existed
 * for a Google Play reviewer who apparently never reached a lead-creation step before this).
 * `updateLead`/`setOfferTenure` take a `leadId`, not a PAN — routed by whether that id is one of
 * MockLeadService's own `MOCK-<conversationId prefix>` ids instead, which a sandbox customer's
 * createLead (below) always produces. */
export const leadService: LeadService = {
  createLead: (profile) => (isSandboxPan((profile as EnsureLeadInput).rawPan) ? sandboxLeadService : configuredLeadService).createLead(profile),
  updateLead: (leadId, financials, token) => (leadId.startsWith('MOCK-') ? sandboxLeadService : configuredLeadService).updateLead(leadId, financials, token),
  setOfferTenure: (leadId, tenureMonths, token, details) => (leadId.startsWith('MOCK-') ? sandboxLeadService : configuredLeadService).setOfferTenure(leadId, tenureMonths, token, details),
  setOfferDetails: (leadId, offer, token) => (leadId.startsWith('MOCK-') ? sandboxLeadService : configuredLeadService).setOfferDetails(leadId, offer, token),
};

export interface EnsureLeadInput extends LeadProfile {
  /** Raw PAN (never logged/persisted anywhere unencrypted) — only needed here to populate the
   * local Lead row's panEncrypted, same as homeLoan.ts's old inline ensureLead used to do. */
  rawPan: string;
}

/**
 * The ONE place every flow (Home Loan, Personal Loan, Gold Loan, Loan Against Securities —
 * Business Loan has its own parallel version in businessLoan.service.ts, same idea) should go
 * through to create a real lead, instead of calling leadService.createLead() directly.
 *
 * Only ever skips creating a real lead for a genuine double-submit of THIS SAME conversation (a
 * retried request after a network blip, a double click) — see step 1 below. Removed 2026-11-16
 * (explicit instruction): this used to ALSO check for a prior lead belonging to the same real
 * customer+product from a DIFFERENT conversation and reuse it instead — so a "Start over," a
 * reload, or reopening the same product never created a second real lead or notified CIS again for
 * a returning customer. Every repeat run now creates its own genuinely new real lead and fires
 * CIS's webhook for it, same as any other new lead — "one lead per person per product" is no
 * longer enforced here.
 */
/** Reconstructs the RM shape LeadSyncResult.rm expects from a stored Lead row's rmName/rmPhone/
 * rmEmail — undefined (not a partially-empty object) unless all three are present, so callers'
 * existing `lead?.rm ?? { name: 'Our team', ... }` fallback keeps working unchanged for any lead
 * created before this migration existed. */
function rmFromRow(row: { rmName: string | null; rmPhone: string | null; rmEmail: string | null }): LeadSyncResult['rm'] {
  if (!row.rmName || !row.rmPhone || !row.rmEmail) return undefined;
  return { name: row.rmName, phone: row.rmPhone, email: row.rmEmail };
}

export async function ensureLeadOnce(input: EnsureLeadInput): Promise<LeadSyncResult> {
  // 1. Already created for THIS exact conversation? (same guard homeLoan.ts's old ensureLead had —
  // a double-click or a retried request after a network blip shouldn't create a second real lead.)
  const existingHere = await prisma.lead.findUnique({ where: { conversationId: input.conversationId } });
  if (existingHere) {
    return {
      builderLeadId: existingHere.builderLeadId,
      status: existingHere.builderSyncStatus as LeadSyncResult['status'],
      reused: true,
      rm: rmFromRow(existingHere),
      lastSyncedFinancialsJson: existingHere.lastSyncedFinancialsJson,
    };
  }

  const leadRowData = (builderLeadId: string | null, builderSyncStatus: LeadSyncResult['status'], rm?: LeadSyncResult['rm']): Prisma.LeadUncheckedCreateInput => ({
    conversationId: input.conversationId,
    remoteCustomerId: input.remoteCustomerId ?? null,
    product: input.product,
    panEncrypted: encryptPii(input.rawPan),
    panMasked: input.panMasked,
    nameEncrypted: input.name ? encryptPii(input.name) : null,
    creditScore: input.creditScore ?? null,
    builderLeadId,
    builderSyncStatus,
    rmName: rm?.name ?? null,
    rmPhone: rm?.phone ?? null,
    rmEmail: rm?.email ?? null,
  });

  // 2. Genuinely new — create for real, same race-recovery as before (P2002 = a true concurrent
  // second request for this same conversation won the insert a moment ago).
  //
  // Removed 2026-11-16 (explicit instruction): this used to check for a prior lead for the SAME
  // real customer + product from a DIFFERENT conversation and reuse it instead of creating a new
  // one — every repeat run of the same customer+product now gets its own genuinely new real lead,
  // and CIS's webhook fires for it too, same as any other new lead. Only the SAME-conversation guard
  // above (a double click/retry within one conversation) still skips creating a second lead.
  const result = await leadService.createLead(input);
  try {
    await prisma.lead.create({ data: leadRowData(result.builderLeadId, result.status, result.rm) });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const winner = await prisma.lead.findUnique({ where: { conversationId: input.conversationId } });
      return { builderLeadId: winner?.builderLeadId ?? result.builderLeadId, status: 'synced', rm: winner ? rmFromRow(winner) : result.rm, lastSyncedFinancialsJson: winner?.lastSyncedFinancialsJson };
    }
    throw err;
  }
  return result;
}

/** Records what was just successfully pushed onto this lead (see homeLoan.ts's ensureLead, the
 * only caller) so the NEXT time this lead gets reused — same conversation or a fresh one — we know
 * whether anything has actually changed since, instead of either always skipping the sync (the
 * 2026-11-10 staleness bug) or always running it (the original 2026-10-31 RM-email-spam problem). */
export async function markLeadFinancialsSynced(conversationId: string, snapshotJson: string): Promise<void> {
  await prisma.lead.update({ where: { conversationId }, data: { lastSyncedFinancialsJson: snapshotJson } });
}

/** Has the RM-summary email already gone out for this exact customer+product, in ANY conversation?
 * See Lead.rmEmailSent's own doc comment in schema.prisma for the bug this fixes — checked by
 * routes/chat.ts BEFORE calling emailService.sendRmSummary, not just ctx.answers' own per-
 * conversation flag. Mock mode (no remoteCustomerId) has no cross-conversation identity to check
 * against, same as ensureLeadOnce's own lead-reuse dedupe — always false there. */
export async function hasRmSummaryEmailAlreadySent(remoteCustomerId: number | undefined, product: string): Promise<boolean> {
  if (remoteCustomerId === undefined) return false;
  const prior = await prisma.lead.findFirst({ where: { remoteCustomerId, product, rmEmailSent: true } });
  return Boolean(prior);
}

/** Marks THIS conversation's own Lead row as having sent the RM-summary email — called once
 * emailService.sendRmSummary actually reports success. A later conversation reusing the same real
 * lead will find this via hasRmSummaryEmailAlreadySent regardless of which conversation's row it's
 * actually stored on, since that query matches on remoteCustomerId+product, not conversationId. */
export async function markRmSummaryEmailSent(conversationId: string): Promise<void> {
  await prisma.lead.update({ where: { conversationId }, data: { rmEmailSent: true } });
}
