import { z } from 'zod';

/**
 * Contract shared between the server (flow engine, source of truth) and the
 * widget (thin renderer). The widget never encodes business logic — every
 * step's copy, input type, and validation comes from this payload.
 */

export const STEP_TYPES = [
  'message', // bot-only message, auto-advances (e.g. after an apiFetch)
  'mobile',
  'otp',
  'pan',
  'choice', // a question with a fixed set of valid answers, rendered as buttons
  'number',
  'text', // free text, validated with plain rules server-side (no NLU)
  'apiFetch', // server performs an async lookup (dedupe, PAN, bureau) then auto-continues
  'result', // terminal step
] as const;
export type StepType = (typeof STEP_TYPES)[number];

export const ProductId = z.enum(['home_loan']); // future: personal_loan, credit_card, ...
export type ProductId = z.infer<typeof ProductId>;

// The two options on the very first 'intent' step — shared so the widget can re-submit one
// directly (e.g. the status-check result's "Check my eligibility" / "Check status again" buttons)
// without hardcoding a copy of the exact option string.
export const CHECK_ELIGIBILITY = 'Check my eligibility';
export const CHECK_EXISTING_APPLICATION = 'Check an existing application';

export const SEGMENTS = ['Salaried', 'Business owner', 'Self-employed professional'] as const;
export type Segment = (typeof SEGMENTS)[number];

// The flat list on the existing "what are you looking for" question (homeLoan.ts's 'product'
// step). Home loan/Loan Against Property continue into the existing, unchanged flow (including
// the Fresh purchase vs Balance transfer sub-choice that follows); the other three branch into
// their own short flows right after this question (see flows/personalLoan.ts etc.).
export const PRODUCT_OPTIONS = ['Home loan', 'Loan Against Property', 'Personal Loan', 'Gold Loan', 'Business Loan', 'Loan Against Securities'] as const;
export type ProductOption = (typeof PRODUCT_OPTIONS)[number];

// ---------- Personal loan ----------
export const QUALIFICATION_TYPES = ['Below 10th', '10th pass', '12th pass', 'Graduate', 'Post-graduate', 'Professional/Doctorate'] as const;

export const RESIDENCE_TYPES = ['Owned', 'Rented', 'Family owned'] as const;

// ---------- Gold loan ----------
export const GOLD_TYPES = ['Jewellery', 'Coin', 'Bars', 'Mixed'] as const;

export const GOLD_PURITY_OPTIONS = ['18k', '20k', '22k', '24k', 'Not sure'] as const;

export const GOLD_LOAN_PURPOSES = ['Personal need', 'Medical', 'Education', 'Business', 'Agriculture', 'Wedding', 'Other'] as const;

// ---------- Business loan ----------
export const BUSINESS_LOAN_PURPOSES = ['Working capital', 'Purchase/Upgrade of Machinery', 'Renovation of Business', 'Expansion', 'Inventory purchase'] as const;

export const BUSINESS_TYPES = ['Proprietorship', 'Partnership', 'LLP', 'Private limited', 'Public limited', 'OPC'] as const;

export const INDUSTRY_TYPES = ['Manufacturing', 'Trading', 'Services'] as const;

// ---------- Loan against securities (shares / mutual funds) ----------
export const LAS_TYPES = ['Loan Against Shares', 'Loan Against Mutual Funds'] as const;

export const LAS_INVESTMENT_VALUE_BANDS = ['Below ₹2 lakh', '₹2 lakh to ₹5 lakh', '₹5 lakh to ₹10 lakh', '₹10 lakh to ₹25 lakh', 'Above ₹25 lakh'] as const;

export const LAS_MUTUAL_FUND_TYPES = ['Equity mutual funds', 'Debt mutual funds', 'Hybrid / other funds', 'Not sure'] as const;

export const LAS_MUTUAL_FUND_HOLDING_MODES = ['Through an investment app or AMC', 'In a demat account', 'Not sure'] as const;

export const LAS_DEPOSITORY_PARTICIPANTS = ['CDSL', 'NSDL', 'Not Sure'] as const;

export const LAS_FUNDS_TIMELINE = ['As soon as possible', 'Within 7 days', 'Within a month'] as const;

export const LOAN_TYPES: Record<string, string[]> = {
  'Home loan': ['Fresh purchase', 'Balance transfer (BT)'],
  'Loan Against Property': ['Property purchase', 'Loan Against Property (LAP)', 'Balance transfer (BT)'],
};

// Bug fixed 2026-11-30 (real CIS case) — a launch token's loanType is matched against LOAN_TYPES
// with a strict exact-string check, and CIS sent "Balance transfer" (no " (BT)" suffix) against our
// "Balance transfer (BT)" — a silent mismatch that dropped the prefill and asked the customer the
// loanType question again, inconsistently (it worked fine for "Fresh purchase", which happens to
// match exactly). Normalizes case/whitespace and ignores any parenthetical suffix (the "(BT)"/"(LAP)"
// abbreviation) on both sides before comparing, so close-but-not-exact values from any partner still
// match the real option instead of failing silently.
function normalizeLoanTypeForMatch(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/, '') // strip a trailing "(...)" abbreviation, if present
    .trim();
}

/** Finds the canonical LOAN_TYPES[product] entry a partner's (possibly loosely-formatted) loanType
 * string refers to, or undefined if it doesn't match any real option for that product. */
export function matchLoanType(product: string, rawLoanType: string): string | undefined {
  const options = LOAN_TYPES[product];
  if (!options) return undefined;
  const normalized = normalizeLoanTypeForMatch(rawLoanType);
  return options.find((option) => normalizeLoanTypeForMatch(option) === normalized);
}

export const PROPERTY_TYPES: Record<string, string[]> = {
  // 'Plot purchase' moved to the end (2026-10-31 direct instruction) — it's the least common choice
  // here, listing the more common ones first.
  'Home loan': ['Row house', 'Bungalow', 'Apartment', 'Plot purchase'],
  'Loan Against Property': ['Residential', 'Commercial', 'Industrial'],
};

// LAP-only — the collateral options depend on which of the three PROPERTY_TYPES['Loan against
// property'] values was picked. Not asked for Home loan at all.
export const COLLATERAL_TYPES: Record<string, string[]> = {
  // 'Plot' moved to the end of each list (2026-10-31), same reasoning as PROPERTY_TYPES above.
  Commercial: ['Godown', 'Hotel', 'School/College', 'Resort', 'Restaurant', 'Nursing Home', 'Hospital', 'APMC', 'Shop', 'Banquet Hall', 'Plot'],
  Industrial: ['Godown', 'Factory', 'Warehouse', 'Plot'],
  Residential: ['Apartment/Flat', 'Bunglow', 'Rowhouse', 'Plot'],
};

/** What the widget renders for the current step's input control. */
export const InputSpec = z.discriminatedUnion('type', [
  z.object({ type: z.literal('mobile') }),
  z.object({ type: z.literal('otp'), length: z.number().default(6) }),
  z.object({ type: z.literal('choice'), options: z.array(z.string()), layout: z.enum(['row', 'column']).default('column') }),
  z.object({ type: z.literal('number'), placeholder: z.string().optional(), min: z.number().optional() }),
  z.object({ type: z.literal('text'), placeholder: z.string().optional(), maxLength: z.number().optional() }),
  z.object({ type: z.literal('pan') }),
  // Native date picker — e.g. Business loan's date of incorporation. `max` (YYYY-MM-DD) stops the
  // customer picking a future date; the widget also enforces it natively via the input's own max attr.
  z.object({ type: z.literal('date'), max: z.string().optional() }),
  // Type-to-search against a large server-side list (e.g. the employer master) — the widget calls
  // /api/chat/typeahead-search as the customer types and shows matches, plus an always-present
  // "Other" option for anything not found. See flows/personalLoan.ts's plEmployer step.
  z.object({ type: z.literal('typeahead'), placeholder: z.string().optional(), searchKey: z.string() }),
  z.object({ type: z.literal('none') }), // e.g. while an apiFetch is loading, or the terminal result step
]);
export type InputSpec = z.infer<typeof InputSpec>;

export const ChatTurnResponse = z.object({
  sessionToken: z.string(),
  stepId: z.string(),
  botMessage: z.string().nullable(),
  hint: z.string().nullable().optional(),
  input: InputSpec,
  progress: z.object({
    stepNumber: z.number(),
    totalSteps: z.number(),
    label: z.string(),
  }),
  loading: z.boolean().default(false), // widget shows a spinner row, then immediately calls /continue
  done: z.boolean().default(false),
  errorText: z.string().nullable().optional(),
  // Set only alongside errorText, for a none-type (apiFetch) step's error — 'restart' means
  // retrying the same step can only ever fail the same way again (a genuine dead end), so the
  // widget shows a button that actually leads somewhere instead of the default "Try again".
  errorAction: z.enum(['restart']).optional(),
  result: z.unknown().optional(), // EligibilityResultPayload when stepId === 'result'
  panOffer: z.boolean().optional(), // stepId === 'result' && no PAN on file — offer to share one for a lead
  panOfferNeedsMobile: z.boolean().optional(), // the panOffer must also collect a mobile number (no-contact-consent branch)
  statusCheck: z.boolean().optional(), // stepId === 'result' via the "check an existing application" intent
  // Present once identity (mobile + OTP) has just been verified — the widget stores this and
  // sends it back on a future brand-new session to skip asking for mobile+OTP again, as long as
  // it's still within the remembered window (see identity.service.ts).
  identityToken: z.string().optional(),
  // Which product this turn belongs to, once known (undefined before the product/intent step is
  // answered) — lets the widget keep each product's visible chat history separate rather than one
  // merged scrollback across all 5 (2026-11-12 instruction: switching products was showing a
  // confusing mix of both products' messages/buttons in one log).
  product: z.string().optional(),
  // A known customer's "here's what we have on file" recap, re-shown whenever a product session is
  // cold-resumed past it (see chat.ts's beginNewSession) — kept as its own field, not merged into
  // botMessage, so the widget renders it as its own separate bot bubble above the current question
  // instead of one combined message (2026-11-13 instruction: "should be a different msg do not
  // merge it with the customer profile msg").
  recapMessage: z.string().optional(),
});
export type ChatTurnResponse = z.infer<typeof ChatTurnResponse>;

// Security-review finding, 2026-10-23: none of these had an upper bound — a customer's single chat
// answer (name, address, a free-typed amount) has no legitimate reason to be huge, so an unbounded
// string here was an open door to a resource-exhaustion/log-bloat vector (a multi-megabyte "value").
// 1000 chars comfortably covers the longest real answer in this flow (a full business address plus
// landmark); finer per-field limits are still each step's own job (see each flow's `validate`).
export const ChatMessageRequest = z.object({
  sessionToken: z.string().max(128).optional(),
  stepId: z.string().max(100).optional(), // omitted on the very first call
  value: z.string().max(1000).optional(), // the answer, or free-typed text
  // Only read when starting a brand-new session (no sessionToken) — see identity.service.ts.
  // Lets a customer re-checking eligibility within the remembered window skip mobile+OTP entirely.
  identityToken: z.string().max(128).optional(),
  // Only read when starting a brand-new session (no sessionToken) — see launchToken.service.ts.
  // Minted locally by a partner's own backend (no API call to us) so the widget can open with
  // product/mobile/email/name prefilled, without re-asking what the partner's app already knows.
  // OTP and PAN still run normally — this only saves retyping, never skips verification.
  // Bug fixed 2026-11-03: this was capped at 128 chars, which a realistic token (long product name
  // + full name + email, all 4 fields CIS actually sends) can exceed — measured ~280 chars worst
  // case. 400 leaves real headroom without being unbounded.
  launchToken: z.string().max(400).optional(),
  // Only read when starting a brand-new session (no sessionToken) — set ONLY by the widget's own
  // explicit "Start over" button/confirm dialog (2026-11-13), never by a plain reload or a normal
  // product-switch open() call. Without this, the server has no way to tell "customer deliberately
  // wants to restart THIS product" apart from "this is just the very first open() of a brand-new
  // page load" — both look identical otherwise (no sessionToken, same launchToken) — so a genuine
  // restart would otherwise still resolve right back to the same in-progress/completed session via
  // the per-product resume pointer (see profile.service.ts's recallProductSession).
  forceNew: z.boolean().optional(),
});
export type ChatMessageRequest = z.infer<typeof ChatMessageRequest>;

export interface LenderOffer {
  name: string;
  amountLakh: number;
  emi: number;
  rate: string;
  tenureYears: number;
  /** New field seen live from getcustomeroffers (2026-11-20) — false when Bitsflow's own backend
   * refuses to let this lender be picked (e.g. the customer already has another application
   * assigned to a different lender). Undefined/true means normal, selectable as always — this
   * field didn't exist before, so older/mock responses simply never set it. */
  isSelectable?: boolean;
  /** Bitsflow's own human-readable explanation for isSelectable === false — shown to the customer
   * in place of the "Select this offer" button rather than letting them hit a dead end at the real
   * select-offer call. */
  unselectableReason?: string;
  /** The lead id Bitsflow says this customer is already locked to, when isSelectable === false. */
  existingLeadId?: number;
  /** Real property-based cap from getcustomeroffers' final_elig_prop_based field (2026-11-20),
   * repeated on THIS lender's own entry (confirmed live, 2026-11-26 — every lender in a real
   * response carries its own copy, not just a single top-level figure). The card's headline amount
   * is min(amountLakh, this), with amountLakh shown as the secondary "Financial eligibility" line —
   * same split already used for the top summary card, just applied per lender now. Undefined for
   * the mock, LAP, or any older response that predates this field. */
  propertyCappedAmountLakh?: number;
}

export interface EligibilityResultPayload {
  eligible: boolean;
  name?: string;
  product: string;
  loanType: string;
  // Optional because Gold loan doesn't ask for an employment segment at all (see flows/goldLoan.ts).
  segment?: Segment;
  creditScore?: number;
  /** Which bureau the score above actually came from — CIBIL is the default/assumed bureau
   * everywhere this was displayed before 2026-11-25, which was wrong whenever the real flow fell
   * back to Experian (real customer, Sparsh's own test: pulled an Experian score, shown as "CIBIL
   * score" regardless). Undefined only for the mock path/older cached data that predates this
   * field — treated the same as 'bureau' (CIBIL) for display, matching the old hardcoded behavior. */
  bureauSource?: 'bureau' | 'experian';
  propertyType?: string;
  collateralType?: string;
  occupancy?: string;
  /** What the customer said the identified property is worth — only asked once a property is identified. */
  propertyValueLakh?: number;
  /** Pure income/FOIR-based eligibility, ignoring property value entirely — always computed. This
   * is the headline figure when no property is identified yet. */
  financialEligibilityLakh?: number;
  /** Only present once a property value is known: financialEligibilityLakh capped by an LTV % of
   * propertyValueLakh. Becomes the headline figure in that case, with financialEligibilityLakh
   * shown alongside it so the customer can see both numbers. */
  propertyCappedEligibilityLakh?: number;
  /** New field seen live from getcustomeroffers (2026-11-20): `final_elig_prop_based`, a real
   * property-value-based ceiling Bitsflow now computes server-side, same figure repeated on every
   * lender in the response. When present, this replaces our own placeholder 80%/65% LTV guess as
   * the source for propertyCappedEligibilityLakh above — still only applied to that one headline
   * figure, never to each lender's own (still-uncapped) amountLakh. */
  propertyBasedEligibilityLakh?: number;
  offers?: LenderOffer[];
  rm: { name: string; phone: string; email: string };
  leadId?: string;
  leadCreated: boolean;
  /** Home Loan/LAP only — set when the applicant's PAN is a non-individual entity (company, firm/
   * LLP, HUF, trust, etc. — identified by the PAN's 4th character not being 'P'). There's no
   * eligibility journey built for entity applicants yet, so `eligible` is always false and no
   * income/property questions were ever asked — see flows/homeLoan.ts's isIndividualPan. */
  entityNotSupported?: boolean;
  /** Business Loan only — set when the applicant's employment segment is 'Salaried', which this
   * product doesn't support at all (2026-10-17 instruction). `eligible` is always false and no
   * business questions were asked beyond loan amount/purpose/PAN — see flows/businessLoan.ts's
   * isSalariedSegment. */
  segmentNotSupported?: boolean;
  /** Gold Loan only (security-review finding, 2026-10-23) — the amount/rate shown are computed from
   * a real weight x purity-rate x LTV formula, but the per-gram rate isn't today's live gold rate
   * and the rate is a fixed placeholder, so this is a ballpark, not a locked offer. Tells the widget
   * to label the figure as an estimate rather than presenting it as firm. See flows/goldLoan.ts. */
  isEstimate?: boolean;
  /** Home Loan/LAP only (security-review finding, 2026-10-23) — set when the applicant's real DOB
   * (from the PAN lookup) puts them under 18. There was no minimum-age check at all before this —
   * `eligible` is always false and no lead is created. See flows/homeLoan.ts's computeResultPayload. */
  underageNotSupported?: boolean;
  /** Set once the customer has actually picked one lender's offer (POST /api/chat/select-offer) —
   * lets the widget re-render straight into the "you're all set with X" state on a fresh page load
   * instead of showing the full lender list again and asking them to pick once more (bug found
   * 2026-11-02: this used to be pure client-side DOM state, lost on every reload). */
  selectedLenderName?: string;
  /** Set when a real lender-eligibility API (e.g. Personal Loan's financerwiseeligibility) failed
   * outright rather than genuinely returning no offers (bug fixed 2026-11-20: a customer who hit
   * this used to be shown the same "No eligibility for this profile" card as a real rejection, with
   * no way forward — even though their real lead already exists by this point). `leadCreated`/
   * `leadId`/`rm` are still populated as normal; the widget shows a distinct "we've got your
   * details, an RM will follow up" card instead of either the lender list or the not-eligible card. */
  offersPendingReview?: boolean;
  /** Home Loan/LAP only, server-side use — the exact raw lender object getcustomeroffers returned
   * for each offer (keyed by lender name), so select-offer can forward it unmodified as
   * `fin_elig_response` on setcorpamtten (Bitsflow/CIS's own documented "Step 11 fix" — FRM throws
   * "Error in Fetching" without it). Not meant to be rendered by the widget, which should ignore it;
   * kept on this payload rather than a separate field so it survives session persistence the same
   * way `offers` already does, with no new plumbing. */
  offersRawByLender?: Record<string, Record<string, unknown>>;
}
