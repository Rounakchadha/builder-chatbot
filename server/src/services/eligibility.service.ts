import type { LenderOffer, Segment } from '@builder-chatbot/shared';
import { env } from '../config/env';
import { computeEligibility, computeLenderEligibility, LENDERS } from '../flow-engine/eligibility';
import { finfinityClient } from './finfinityClient';
import { journeyWorkflowService } from './journeyWorkflow.service';

export interface EligibilityInput {
  segment: Segment;
  product: string;
  income: number;
  emi: number;
  seedKey: string; // used only by the mock to deterministically vary lender offers
  /** The real backend's own lead id — required for a real getcustomeroffers call (HL/LAP use
   * leadid, not raw income/segment/product; the backend pulls those from the lead itself). Not
   * used by the mock. */
  leadId?: string;
  /** The most recent access token captured this conversation. Not used by the mock. */
  token?: string;
  /** The real backend's product code (e.g. "HL") — undocumented for this specific endpoint (the
   * docs only show it for the PL/EL/AL flow), but confirmed live (2026-09-23) that HL/LAP actually
   * needs it too: omitting it crashes getcustomeroffers with a Python KeyError, `'product_code'`. */
  productCode?: string;
  /** "Self-occupied" / "Rented" / "Vacant" (LAP only) — mapped to this endpoint's own Title Case
   * values (see RealEligibilityService). */
  occupancy?: string;
  /** True for a balance-transfer loan type — mapped to this endpoint's bt_type field. */
  isBalanceTransfer?: boolean;
}

export interface EligibilityResult {
  eligible: boolean;
  emi: number;
  tenureYears: number;
  loanAmountLakh: string;
  offers?: LenderOffer[];
  /** Real property-based cap from getcustomeroffers' new final_elig_prop_based field (2026-11-20),
   * in lakh — same figure repeated on every lender in a live response, so just the first one found.
   * Undefined for the mock, or if a future real response ever omits it. */
  propertyBasedEligibilityLakh?: number;
  /** The true income/FOIR-based eligibility, ignoring the property entirely — from
   * getcustomeroffers' applicant_list[0].eligibility_amount. NOT the same as offers[0].amountLakh:
   * every lender's own eligibility_amount in final_lender_list is already property-capped (confirmed
   * live, 2026-11-26, Sparsh's own test — every one of 17 lenders showed the same capped 44L figure
   * while applicant_list showed the real uncapped 69L), so that field can never be used as the
   * "financial eligibility" headline. Undefined for the mock, or if a real response omits it. */
  incomeBasedEligibilityLakh?: number;
  /** Bitsflow/CIS's own documented "Step 11 fix" (CIS_Step11_Offer_Selection_Example_Guide.pdf,
   * 2026-12-14): FRM throws "Error in Fetching" when opening a lead's offer-detail page unless
   * setcorpamtten was called with the chosen offer's full raw JSON in `fin_elig_response` — the
   * mapped/display LenderOffer shape (offers above) drops fields (pf, hasMultipleTenure,
   * company_category, ...) that FRM needs. Keyed by lender_name so select-offer can look up the
   * exact raw object for whichever lender the customer picked, same pattern as
   * personalLoanFinancer.service.ts's rawByLender. Undefined for the mock (no real offer to forward). */
  rawByLender?: Record<string, FinalLenderOffer>;
}

export interface EligibilityService {
  evaluate(input: EligibilityInput): Promise<EligibilityResult>;
}

/**
 * NOTE: every number this produces is a placeholder. The real eligibility figures, interest
 * rates, and lender-specific offers are meant to come from the main app's BRE (Business Rule
 * Engine) API — that integration hasn't happened yet. This mock keeps the flow end-to-end testable
 * in the meantime using the same FOIR-based formula the original prototype used, with lender offers
 * deterministically varied by a hash of (lender name + PAN/mobile) so results are stable per
 * customer but differ across lenders.
 */
class MockEligibilityService implements EligibilityService {
  async evaluate(input: EligibilityInput): Promise<EligibilityResult> {
    const outcome = computeEligibility(input);
    if (!outcome.eligible) return outcome;

    const offers = LENDERS.map((l) => computeLenderEligibility(input, l)).sort((x, y) => y.amountLakh - x.amountLakh);
    return { ...outcome, offers };
  }
}

export interface FinalLenderOffer {
  lender_name: string;
  eligibility_amount: number;
  rate: number;
  emi: number;
  min_tenure: number;
  max_tenure: number;
  ltv: number;
  /** New fields seen live (2026-11-20) — not in any earlier confirmed response, so all optional. */
  final_elig_prop_based?: number;
  is_selectable?: boolean;
  unselectable_reason?: string;
  existing_lead_id?: number;
  /** Present in Bitsflow/CIS's own documented example response (CIS_Step11_Offer_Selection_Example_
   * Guide.pdf, 2026-12-14) but never read until now — needed to forward this offer's own real
   * pf/hasMultipleTenure onto setcorpamtten/setbrefinanceroffertenure (see routes/chat.ts's
   * select-offer handler) instead of guessing/hardcoding them. `[key: string]: unknown` below keeps
   * ANY other field Bitsflow sends (company_category, foir, loan_used, key, coapp_flag, etc.) intact
   * on the raw object too, so fin_elig_response can forward the whole real offer unmodified. */
  pf?: string;
  hasMultipleTenure?: string;
  min_loan_amount?: number;
  max_loan_amount?: number;
  [key: string]: unknown;
}
interface RejectedLenderOffer {
  lender_name: string;
  rejection_reason: string;
}
/** The applicant's own income/FOIR-based eligibility — NOT capped by the property, unlike every
 * lender's own eligibility_amount in final_lender_list (see EligibilityResult.incomeBasedEligibilityLakh). */
interface ApplicantListEntry {
  eligibility_amount: number;
}
/** Confirmed live (2026-09-23): the real payload is nested one level deeper than the docs' example
 * showed — the lender lists live at `data[0].data[0]`, not `data[0]`. finfinityClient already
 * unwraps the outer envelope, so this type is that OUTER array's element shape; `result[0].data[0]`
 * below reaches the actual lender lists. */
interface GetCustomerOffersHlResponse {
  data: Array<{
    final_lender_list: FinalLenderOffer[];
    rejected_lender_list: RejectedLenderOffer[];
    applicant_list?: ApplicantListEntry[];
    exec_status: string;
  }>;
  error_msg: string;
  error_code: string;
}

/** "Self-occupied" -> "Self Occupied", etc. — confirmed live (2026-10-16) that getcustomeroffers
 * wants its OWN Title Case / spaced format for this, different from updatelead's lowercase/
 * underscored "self_occupied". Two separate fields on two separate endpoints, two separate
 * formats — not a typo, confirmed by testing both. */
function toTitleCaseSpaced(value: string): string {
  return value.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Real BRE/lender-offers API — POST /leadflow/getcustomeroffers. For HL/LAP (the only products
 * this flow supports today) it's keyed by leadid, not by the raw income/segment/product this
 * interface was designed around — the backend pulls those straight from the lead it already has.
 * flows/homeLoan.ts's computeResultPayload already creates the lead before calling this (see
 * ensureLead there), so `input.leadId` is always the real lead's id by the time evaluate() runs.
 *
 * income/emi ARE pushed onto the lead before this ever runs — see updateLead's monthly_income/
 * existing_emi in lead.service.ts and syncLeadFinancials in flows/homeLoan.ts, which both
 * computeResultPayload and recomputeEligibility call before getting here.
 *
 * CRITICAL FIX (2026-10-16): this call was crashing for every LAP lead with `EXEC_ERR: "cannot
 * unpack non-iterable NoneType object"` — confirmed live that it's NOT about collateral_type being
 * missing/invalid on the lead (as first suspected and reported to Bitsflow). The real cause: this
 * endpoint needs a much richer payload than just {leadid, product_code} — ownership/secure_loan/
 * company_type/occupancy_type/property_type/builder_name/corporate_name/bt_type/campaign_code/
 * filter/collateral_type ALL need to be in THIS request body directly (not just synced onto the
 * lead beforehand via updatelead). Confirmed live: sending these (even with collateral_type as a
 * blank string) returns a full, real 20-lender offer list with zero crash — reproduced on a fresh
 * lead end-to-end. Most of these fields (ownership, secure_loan, builder_name, corporate_name)
 * have no real collected-data source in this flow yet and are sent as fixed individual-applicant
 * defaults; swap them for real values if/when this flow ever supports non-individual or
 * company-owned-property applicants. company_type is the one exception — see its own doc comment
 * below (2026-11-02 fix for self-employed Home Loan applicants showing no eligibility). */
class RealEligibilityService implements EligibilityService {
  async evaluate(input: EligibilityInput): Promise<EligibilityResult> {
    if (!input.leadId) {
      throw new Error('RealEligibilityService.evaluate() needs input.leadId — getcustomeroffers requires an already-created lead. See computeResultPayload in flows/homeLoan.ts.');
    }

    // Fixed 2026-11-02 (user report: self-employed Home Loan applicants were showing no
    // eligibility at all) — this was hardcoded blank for EVERY applicant, salaried or not. Home
    // Loan only ever reaches this point for an individual PAN (entity PANs are rejected earlier
    // — see isIndividualPan/entityNotSupported in homeLoan.ts), so a non-salaried applicant here
    // is, by definition, running their business as a sole proprietorship under their own PAN,
    // not a registered company — same "individual PAN -> Proprietorship" rule businessLoan.ts
    // already uses (blPanEntityClassify). Left blank for Salaried, where no company exists at
    // all and the field presumably doesn't apply.
    //
    // 2026-12-10, real lead 79094 (self-employed-business applicant): getcustomeroffers crashed
    // with `EXEC_ERR: "cannot unpack non-iterable NoneType object"`. First suspected company_type
    // (a same-day salaried lead with company_type:"" succeeded fine, 21 real lenders) — but a live
    // retest against the SAME lead/token proved that theory wrong: "Proprietorship", "Private
    // Limited", "Pvt Ltd", and "" ALL crash identically. The real differentiator is the customer's
    // own applicant_type/segment on file at Bitsflow — their own `searchcustomer` response for this
    // customer showed `"customer_segment":"self_employed_business"`, and the crash tracks that, not
    // anything in this request body. No payload-side workaround exists — this needs Bitsflow to fix
    // their own hygiene check for self-employed/business HL applicants. Flagged to CIS with lead
    // 79094 as the repro; not something we can patch from here.
    const results = await finfinityClient.post<GetCustomerOffersHlResponse[]>(
      '/leadflow/getcustomeroffers',
      {
        leadid: Number(input.leadId),
        product_code: input.productCode,
        ownership: 'Individual',
        secure_loan: 'No',
        occupancy_type: input.occupancy ? toTitleCaseSpaced(input.occupancy) : '',
        // Construction status, not collected in this flow yet — "Ready to Move" is the common
        // default and what both confirmed-working live examples used.
        property_type: 'Ready to Move',
        builder_name: '',
        corporate_name: '',
        bt_type: input.isBalanceTransfer ? 'BT' : '',
        campaign_code: env.FINFINITY_CAMPAIGN_CODE,
        filter: {},
        collateral_type: '',
        company_type: input.segment === 'Salaried' ? '' : 'Proprietorship',
      },
      { token: input.token },
    );
    const data = results[0]?.data?.[0];
    if (!data) throw new Error('getcustomeroffers returned no data');

    // 2026-12-07: single journeyWorkflow hit after getcustomeroffers succeeds (sets Bitsflow's
    // current_page to /CustomerLoanOffers for both HL and LAP) — see journeyWorkflow.service.ts.
    await journeyWorkflowService.advance(input.leadId, Number(input.leadId), input.token, 1);

    const offers: LenderOffer[] = data.final_lender_list
      .map((l) => ({
        name: l.lender_name,
        amountLakh: l.eligibility_amount / 100000,
        emi: l.emi,
        rate: String(l.rate),
        // Security-review finding, 2026-10-23: was Math.round, which can round UP — a real max
        // tenure of e.g. 211 months became "18 years" (216 months), overstating what this lender
        // actually offers. Math.floor never overstates it.
        tenureYears: Math.floor(l.max_tenure / 12),
        // New fields, 2026-11-20 — see this file's FinalLenderOffer doc comment. `is_selectable`
        // only ever shows up as `false` (customer already locked to a different lender's
        // application); undefined/true both mean normal/selectable, so pass through as-is rather
        // than defaulting to true here — the widget's own check already treats undefined as fine.
        isSelectable: l.is_selectable,
        unselectableReason: l.unselectable_reason,
        existingLeadId: l.existing_lead_id,
        // Bug fixed 2026-12-04 (real LAP lead, same response as the financialEligibilityLakh 0-bug
        // above) — Bitsflow sends a literal `null` here (not just undefined) when there's no real
        // property-based cap for this lender, and `!== undefined` let that null through as if it
        // were a genuine ₹0 cap, zeroing out every lender's displayed amount in the widget's own
        // per-lender property-cap math. Only a real positive number counts as "provided" now, same
        // "0/null can be real data, not just missing" guard already applied elsewhere in this file.
        propertyCappedAmountLakh: typeof l.final_elig_prop_based === 'number' && l.final_elig_prop_based > 0 ? l.final_elig_prop_based / 100000 : undefined,
      }))
      // Security-review finding, 2026-10-23: this used to trust getcustomeroffers already returned
      // lenders best-first and just took offers[0] — nothing actually guaranteed that ordering.
      .sort((a, b) => b.amountLakh - a.amountLakh);

    if (offers.length === 0) {
      return { eligible: false, emi: 0, tenureYears: 0, loanAmountLakh: '0' };
    }

    const rawByLender: Record<string, FinalLenderOffer> = {};
    for (const l of data.final_lender_list) rawByLender[l.lender_name] = l;
    // Same figure repeated on every lender in the live example that introduced this field — just
    // take the first one that actually has it, rather than assuming every lender always will.
    const propertyBasedEligLakh = data.final_lender_list.find((l) => l.final_elig_prop_based !== undefined)?.final_elig_prop_based;
    const incomeBasedEligAmount = data.applicant_list?.[0]?.eligibility_amount;
    const best = offers[0];
    return {
      eligible: true,
      emi: best.emi,
      tenureYears: best.tenureYears,
      loanAmountLakh: String(best.amountLakh),
      offers,
      propertyBasedEligibilityLakh: propertyBasedEligLakh !== undefined ? propertyBasedEligLakh / 100000 : undefined,
      incomeBasedEligibilityLakh: incomeBasedEligAmount !== undefined ? incomeBasedEligAmount / 100000 : undefined,
      rawByLender,
    };
  }
}

const configuredEligibilityService: EligibilityService = env.FINFINITY_OFFERS_ENABLED ? new RealEligibilityService() : new MockEligibilityService();
const sandboxEligibilityService: EligibilityService = new MockEligibilityService();

/** Same per-call sandbox routing as lead.service.ts/pan/bureau/dedupe — gated the same way
 * lead.service.ts's updateLead/setOfferTenure are (by the leadId's own "MOCK-" prefix, which
 * lead.service.ts's createLead always produces for a sandbox customer — see its own comment),
 * since EligibilityInput carries a leadId but no raw PAN/mobile to check directly. Direct request,
 * 2026-12-03: "all the products should show [placeholder offers]" for the sandbox test identity —
 * this is Home Loan/LAP's own real getcustomeroffers call, which would otherwise crash the same way
 * lead creation did (no real remoteCustomerId/token exists for a sandbox identity to send). */
export const eligibilityService: EligibilityService = {
  evaluate: (input) => (input.leadId?.startsWith('MOCK-') ? sandboxEligibilityService : configuredEligibilityService).evaluate(input),
};
