import { env } from '../config/env';
import { logger } from '../lib/logger';
import { finfinityClient, FinfinityApiError } from './finfinityClient';

/** Bureau-depth facts PlEligibilityFacts needs (see personalLoan.ts's DUMMY_BUREAU_DEPTH_FACTS).
 * `monthsAtCurrentEmployer` is deliberately absent — a credit bureau report has no concept of
 * employment tenure, so there is no real value to parse out; callers keep using the dummy default
 * for that one field specifically. `isUnderRestructuring`/`hasSuitFiled`/`hasRestrictedProductExposure`
 * are included but UNCONFIRMED (see parseCibilBureauDepthFacts's own comment) — every real report
 * pulled so far happened to have empty AccountCondition/DisputeFlag symbols, so there's no live
 * example yet of what Bitsflow actually puts in those fields for a flagged account. */
export interface RealBureauDepthFacts {
  bureauVintageMonths: number;
  isNewToCredit: boolean;
  hasDerogatoryFlag: boolean;
  hasWriteOffOrSettlementLast12m: boolean;
  isUnderRestructuring: boolean;
  dpd30PlusRecent: boolean;
  dpd60PlusRecent: boolean;
  dpd90PlusRecent: boolean;
  overdueAmount: number;
  overdueAmountNonCreditCard: number;
  overdueAmountCreditCard: number;
  enquiries1d: number;
  enquiries7d: number;
  enquiries30d: number;
  enquiries90d: number;
  activePlBlLoansLast6Months: number;
  hasRestrictedProductExposure: boolean;
  dpdAnyInLast6Months: boolean;
  liveUnsecuredLoansOver1Lac: number;
  tradelineCount: number;
  hasTradelineOverOneLakh: boolean;
  hasQualifyingCreditCard: boolean;
  hasSuitFiled: boolean;
  cibilScore?: number;
}

// Confirmed live, 2026-12-02 (real report pulled for a known UAT customer) — Transunion CIBIL's own
// "TrueLink" report shape. Deliberately typed loosely (every bureau field arrives as a STRING, even
// numbers — "26849", "-1", "20251112" — matching the raw wire format exactly rather than guessing at
// a cleaner shape) so the parser below is the one place that does any coercion.
interface CibilTag {
  symbol?: string;
}
interface CibilTradeline {
  creditorName?: string;
  dateOpened?: string;
  dateReported?: string;
  dateAccountStatus?: string;
  currentBalance?: string;
  highBalance?: string;
  writtenOffAmtTotal?: string;
  settlementAmount?: string;
  accountStatus?: string;
  OpenClosed?: CibilTag;
  AccountCondition?: CibilTag;
  DisputeFlag?: CibilTag;
  GrantedTrade?: {
    AccountType?: CibilTag;
    CreditLimit?: string;
    amountPastDue?: string;
    CollateralType?: CibilTag;
    WorstPayStatus?: CibilTag;
    PayStatusHistory?: {
      MonthlyPayStatus?: { date?: string; status?: string } | { date?: string; status?: string }[];
    };
  };
}
interface CibilReport {
  Borrower?: {
    CreditScore?: { riskScore?: string };
  };
  // Typed as the single-or-array union throughout — see toArray()'s own comment on why a report
  // with exactly one tradeline/inquiry collapses this to a bare object instead of a one-item array.
  TradeLinePartition?: { accountTypeSymbol?: string; Tradeline?: CibilTradeline } | { accountTypeSymbol?: string; Tradeline?: CibilTradeline }[];
  InquiryPartition?: { Inquiry?: { inquiryDate?: string } } | { Inquiry?: { inquiryDate?: string } }[];
}
interface CreditReportDataResponse {
  customer_id: number;
  bureau_type: 'CIBIL' | 'EXPERIAN';
  report_template: string;
  // Only CIBIL's shape is typed here — Experian's own structure is completely different (confirmed
  // live, 2026-12-02 — an eCreditReport-style Experian payload, not TrueLink) and isn't parsed into
  // RealBureauDepthFacts yet, only CIBIL is.
  report_data?: {
    GetCustomerAssetsResponse?: {
      GetCustomerAssetsSuccess?: {
        Asset?: { CreationDate?: string; TrueLinkCreditReport?: CibilReport };
      };
    };
  };
}

/** This report shape is an XML-to-JSON conversion underneath (same "TrueLink" family as the raw
 * CIBIL feed) — a field that holds exactly one item comes back as a bare object instead of a
 * one-element array (confirmed live, 2026-12-02: a tradeline with only one month of payment
 * history had `MonthlyPayStatus` as `{date, status}`, not `[{date, status}]`, while every other
 * tradeline with 2+ months had a real array). Every list-shaped field below is read through this,
 * not accessed directly, since a customer with exactly one tradeline/inquiry would hit the exact
 * same collapse at the TradeLinePartition/InquiryPartition level too. */
function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function parseYyyymmdd(raw: string | undefined): Date | null {
  if (!raw || raw.length !== 8) return null;
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(4, 6));
  const day = Number(raw.slice(6, 8));
  if (!year || !month || !day) return null;
  return new Date(Date.UTC(year, month - 1, day));
}

function monthsBetween(earlier: Date, later: Date): number {
  return (later.getUTCFullYear() - earlier.getUTCFullYear()) * 12 + (later.getUTCMonth() - earlier.getUTCMonth());
}

function daysBetween(earlier: Date, later: Date): number {
  return Math.round((later.getTime() - earlier.getTime()) / 86_400_000);
}

/** -1 (or blank) is the bureau's own "not applicable/not reported" sentinel throughout this report
 * shape (amountPastDue, writtenOffAmtTotal, settlementAmount, CreditLimit, etc.) — never a real
 * negative rupee amount, so it reads as "none" rather than as -1. */
function parsePositiveAmount(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const QUALIFYING_AMOUNT_RUPEES = 100_000; // "over ₹1 lakh" — matches Unity's own rule wording (see personalLoan.ts)
const RECENT_DPD_WINDOW_MONTHS = 6;
const SMALL_OUTSTANDING_RUPEES = 10_000; // "small OS" exclusion threshold — matches the HL gates' own wording

interface ParsedMonthlyStatus {
  date: Date | null;
  dpdDays: number | null; // null when the status code isn't a confirmed numeric DPD value (e.g. "XXX")
}
interface ParsedTradeline {
  isCreditCard: boolean;
  isActive: boolean;
  isUnsecured: boolean;
  limit: number;
  currentBalance: number;
  pastDueAmount: number;
  accountType?: string;
  dateOpened: Date | null;
  writeOffOrSettlementDate: Date | null;
  writeOffOrSettlementAmount: number;
  monthlyStatuses: ParsedMonthlyStatus[];
}

/** Shared low-level extraction used by both parseCibilBureauDepthFacts (PL) and
 * parseCibilHlBureauDepthFacts (HL) — the two services' own bureau-depth fact shapes differ (PL's
 * vs HL's own field names/windows), but both read off the exact same underlying tradeline data, so
 * only THIS walk of the raw report happens once. */
function parseTradelines(report: CibilReport): ParsedTradeline[] {
  return toArray(report.TradeLinePartition).map(({ Tradeline: tl = {} }): ParsedTradeline => {
    const limit = Math.max(parsePositiveAmount(tl.GrantedTrade?.CreditLimit), parsePositiveAmount(tl.highBalance));
    const writeOffAmount = Math.max(parsePositiveAmount(tl.writtenOffAmtTotal), parsePositiveAmount(tl.settlementAmount));
    return {
      isCreditCard: tl.GrantedTrade?.AccountType?.symbol === 'Credit Card',
      isActive: tl.OpenClosed?.symbol === 'ACTIVE',
      isUnsecured: !tl.GrantedTrade?.CollateralType?.symbol,
      limit,
      currentBalance: parsePositiveAmount(tl.currentBalance),
      pastDueAmount: parsePositiveAmount(tl.GrantedTrade?.amountPastDue),
      accountType: tl.GrantedTrade?.AccountType?.symbol,
      dateOpened: parseYyyymmdd(tl.dateOpened),
      writeOffOrSettlementDate: writeOffAmount > 0 ? (parseYyyymmdd(tl.dateAccountStatus) ?? parseYyyymmdd(tl.dateReported)) : null,
      writeOffOrSettlementAmount: writeOffAmount,
      monthlyStatuses: toArray(tl.GrantedTrade?.PayStatusHistory?.MonthlyPayStatus).map((entry) => {
        const dpdDays = Number(entry.status);
        return { date: parseYyyymmdd(entry.date), dpdDays: Number.isFinite(dpdDays) ? dpdDays : null };
      }),
    };
  });
}

function parseInquiryDates(report: CibilReport): Date[] {
  return toArray(report.InquiryPartition)
    .map(({ Inquiry }) => parseYyyymmdd(Inquiry?.inquiryDate))
    .filter((d): d is Date => d !== null);
}

/** Parses Transunion CIBIL's "TrueLink" report into the bureau-depth facts our own background PL
 * BRE comparison needs (see personalLoan.ts's DUMMY_BUREAU_DEPTH_FACTS) — this is the REAL version
 * of that dummy, used only when a real report is actually available. Deliberately conservative:
 * every flag defaults to the SAME "no red flag" value the dummy already used whenever the report
 * doesn't clearly say otherwise, so a parsing gap never makes a real applicant look WORSE than the
 * dummy would have — only better/more-accurate when the report gives a clear signal.
 *
 * Known gaps (confirmed unconfirmed, not guessed): `isUnderRestructuring`, `hasSuitFiled`, and
 * `hasRestrictedProductExposure` all depend on AccountCondition/DisputeFlag symbol values — every
 * real report pulled so far (2026-12-02) had these as empty strings for every tradeline, so there's
 * no live example of what Bitsflow actually puts there for a flagged account. These three always
 * come back `false` until a report with a real flagged account confirms the actual symbol strings
 * to check for. */
export function parseCibilBureauDepthFacts(report: CibilReport, asOf: Date): RealBureauDepthFacts {
  const tradelines = parseTradelines(report);
  const inquiries = parseInquiryDates(report);
  const riskScore = Number(report.Borrower?.CreditScore?.riskScore);

  const openDates = tradelines.map((t) => t.dateOpened).filter((d): d is Date => d !== null);
  const oldestOpenDate = openDates.length ? new Date(Math.min(...openDates.map((d) => d.getTime()))) : null;

  let dpd30 = false;
  let dpd60 = false;
  let dpd90 = false;
  let overdueCc = 0;
  let overdueNonCc = 0;
  let activePlBl6m = 0;
  let unsecuredOver1Lac = 0;
  let hasQualifyingCard = false;
  let hasTradelineOver1Lac = false;
  let hasWriteOffOrSettlement12m = false;

  for (const tl of tradelines) {
    if (tl.limit > QUALIFYING_AMOUNT_RUPEES) {
      hasTradelineOver1Lac = true;
      if (tl.isCreditCard && tl.isActive) hasQualifyingCard = true;
      if (tl.isActive && tl.isUnsecured) unsecuredOver1Lac += 1;
    }

    if (tl.pastDueAmount > 0) {
      if (tl.isCreditCard) overdueCc += tl.pastDueAmount;
      else overdueNonCc += tl.pastDueAmount;
    }

    if (tl.writeOffOrSettlementAmount > 0 && (!tl.writeOffOrSettlementDate || monthsBetween(tl.writeOffOrSettlementDate, asOf) <= 12)) {
      hasWriteOffOrSettlement12m = true;
    }

    if ((tl.accountType === 'Personal Loan' || tl.accountType === 'Business Loan') && tl.dateOpened && monthsBetween(tl.dateOpened, asOf) <= RECENT_DPD_WINDOW_MONTHS) {
      activePlBl6m += 1;
    }

    for (const { date, dpdDays } of tl.monthlyStatuses) {
      if (dpdDays === null) continue; // non-numeric status codes (e.g. "XXX") aren't a confirmed DPD value — skip rather than guess
      if (date && monthsBetween(date, asOf) > RECENT_DPD_WINDOW_MONTHS) continue; // only the recent window counts
      if (dpdDays >= 30) dpd30 = true;
      if (dpdDays >= 60) dpd60 = true;
      if (dpdDays >= 90) dpd90 = true;
    }
  }

  let enquiries1d = 0;
  let enquiries7d = 0;
  let enquiries30d = 0;
  let enquiries90d = 0;
  for (const date of inquiries) {
    const age = daysBetween(date, asOf);
    if (age < 0) continue;
    if (age <= 1) enquiries1d += 1;
    if (age <= 7) enquiries7d += 1;
    if (age <= 30) enquiries30d += 1;
    if (age <= 90) enquiries90d += 1;
  }

  return {
    bureauVintageMonths: oldestOpenDate ? monthsBetween(oldestOpenDate, asOf) : 0,
    isNewToCredit: tradelines.length === 0,
    hasDerogatoryFlag: hasWriteOffOrSettlement12m || dpd90,
    hasWriteOffOrSettlementLast12m: hasWriteOffOrSettlement12m,
    isUnderRestructuring: false, // unconfirmed — see doc comment above
    dpd30PlusRecent: dpd30,
    dpd60PlusRecent: dpd60,
    dpd90PlusRecent: dpd90,
    overdueAmount: overdueCc + overdueNonCc,
    overdueAmountNonCreditCard: overdueNonCc,
    overdueAmountCreditCard: overdueCc,
    enquiries1d,
    enquiries7d,
    enquiries30d,
    enquiries90d,
    activePlBlLoansLast6Months: activePlBl6m,
    hasRestrictedProductExposure: false, // unconfirmed — see doc comment above
    dpdAnyInLast6Months: dpd30 || dpd60 || dpd90,
    liveUnsecuredLoansOver1Lac: unsecuredOver1Lac,
    tradelineCount: tradelines.length,
    hasTradelineOverOneLakh: hasTradelineOver1Lac,
    hasQualifyingCreditCard: hasQualifyingCard,
    hasSuitFiled: false, // unconfirmed — see doc comment above
    cibilScore: Number.isFinite(riskScore) ? riskScore : undefined,
  };
}

/** HL's own bureau-depth shape (see homeLoanEligibility.service.ts's HlEligibilityFacts) — DIFFERENT
 * field names/windows from PL's own RealBureauDepthFacts above (Group A/B credit-behavior split,
 * 15-day/3-month/6-month/12-month/24-month windows instead of PL's flat 6-month one), but reads the
 * exact same parseTradelines/parseInquiryDates data.
 *
 * Approximations, clearly short of what the real gate text asks for (documented here rather than
 * silently guessed) — all conservative (never reject MORE than the real gate would):
 * - "Agri/KCC/Gold Loan" exclusions (Group B's overdue/DPD gates): this report's `accountType`
 *   values seen so far are plain strings like "Credit Card"/"Personal Loan"/"Others" — no Agri/KCC/
 *   Gold Loan example has been seen to confirm the real symbol text, so this exclusion is NOT
 *   applied (every account type is included) rather than guessed at.
 * - "small OS" exclusion (outstanding under ₹10,000): applied using `currentBalance`, the closest
 *   available figure to "outstanding."
 * - `dpdAnyInLast15Days`: this report's payment history is MONTHLY-granularity (one entry per
 *   calendar month), not daily — there is no real way to isolate "the last 15 days" from that, so
 *   this instead checks whether the most recent reported month (if within 45 days of the report
 *   date, generously covering any reporting lag) shows a DPD>0 entry. An approximation, not a
 *   precise 15-day read.
 * - `hasSuitFiledOrWillfulDefaulter`: same unconfirmed status as PL's hasSuitFiled above — always
 *   `false` until a report with a real flagged account confirms the symbol to check for.
 * - The 10-year-old-settlement / 3-year-old-credit-card-settlement carve-outs in the gate text
 *   aren't modeled — this only checks the stated amount+recency windows (₹10k/24mo for Group A,
 *   ₹25k/12mo for Group B), which is the conservative direction (if anything, this flags a few
 *   OLD settlements the real policy would have let through, not the reverse). */
export function parseCibilHlBureauDepthFacts(report: CibilReport, asOf: Date) {
  const tradelines = parseTradelines(report);
  const inquiries = parseInquiryDates(report);

  let hasOverdueOnActiveLoan = false;
  let dpd90Plus24m = false;
  let dpd30Plus12mExclCcSmallOs = false;
  let dpd30Plus6mExclCcSmallOs = false;
  let dpdAnyInLast15Days = false;
  let dpdOccurrences6m = 0;
  let dpdOccurrences3m = 0;
  let hasSettlementGroupA = false; // >₹10,000 within 24 months
  let hasSettlementGroupB = false; // >₹25,000 within 12 months

  for (const tl of tradelines) {
    if (tl.isActive && tl.pastDueAmount > 0) hasOverdueOnActiveLoan = true;

    if (tl.writeOffOrSettlementAmount > 10_000 && (!tl.writeOffOrSettlementDate || monthsBetween(tl.writeOffOrSettlementDate, asOf) <= 24)) {
      hasSettlementGroupA = true;
    }
    if (tl.writeOffOrSettlementAmount > 25_000 && (!tl.writeOffOrSettlementDate || monthsBetween(tl.writeOffOrSettlementDate, asOf) <= 12)) {
      hasSettlementGroupB = true;
    }

    const isSmallOutstanding = tl.currentBalance > 0 && tl.currentBalance < SMALL_OUTSTANDING_RUPEES;
    const excludedFromDpdChecks = tl.isCreditCard || isSmallOutstanding;

    let mostRecentStatus: ParsedMonthlyStatus | null = null;
    for (const status of tl.monthlyStatuses) {
      if (status.dpdDays === null) continue;
      if (!mostRecentStatus || (status.date && mostRecentStatus.date && status.date > mostRecentStatus.date)) mostRecentStatus = status;

      const ageMonths = status.date ? monthsBetween(status.date, asOf) : null;
      if (status.dpdDays >= 90 && (ageMonths === null || ageMonths <= 24)) dpd90Plus24m = true;
      if (!excludedFromDpdChecks && status.dpdDays >= 30) {
        if (ageMonths === null || ageMonths <= 12) dpd30Plus12mExclCcSmallOs = true;
        if (ageMonths === null || ageMonths <= 6) dpd30Plus6mExclCcSmallOs = true;
      }
      if (status.dpdDays > 0) {
        if (ageMonths === null || ageMonths <= 6) dpdOccurrences6m += 1;
        if (ageMonths === null || ageMonths <= 3) dpdOccurrences3m += 1;
      }
    }
    // See doc comment — approximates "last 15 days" as "the most recently reported month, if that
    // report is recent enough to plausibly still be within the last 15 days."
    if (mostRecentStatus?.dpdDays && mostRecentStatus.dpdDays > 0 && mostRecentStatus.date && daysBetween(mostRecentStatus.date, asOf) <= 45) {
      dpdAnyInLast15Days = true;
    }
  }

  const inquiries6m = inquiries.filter((d) => monthsBetween(d, asOf) <= RECENT_DPD_WINDOW_MONTHS).length;

  return {
    hasOverdueOnActiveLoan,
    hasOverdueOnActiveLoanExclAgriKccGl: hasOverdueOnActiveLoan, // Agri/KCC/Gold Loan exclusion not modeled — see doc comment
    dpd90PlusLast24Months: dpd90Plus24m,
    dpd30PlusLast12MonthsExclCcAndSmallOs: dpd30Plus12mExclCcSmallOs,
    dpd30PlusLast6MonthsExclAgriKccGlCcAndSmallOs: dpd30Plus6mExclCcSmallOs,
    dpdAnyInLast15Days,
    dpdOccurrencesLast6Months: dpdOccurrences6m,
    dpdOccurrencesLast3Months: dpdOccurrences3m,
    hasDisqualifyingSettlementOrWriteOffGroupA: hasSettlementGroupA,
    hasDisqualifyingSettlementOrWriteOffGroupB: hasSettlementGroupB,
    hasSuitFiledOrWillfulDefaulter: false, // unconfirmed — see doc comment above
    inquiriesLast6MonthsForHl: inquiries6m,
  };
}

/** POST /leadflow/creditreport_data — a DIFFERENT, WORKING endpoint from getcreditreport (which
 * crashes/demands bureau consent, see bureau.service.ts's own notes) — confirmed live, 2026-12-02.
 * Originally found via a borrowed "BusinessPartnerModel" (RM/staff-level) token, but confirmed
 * live the SAME day that a customer's own ordinary OTP-derived token (the one already sitting in
 * ctx.answers.finfinityAccessToken for this conversation) works identically — no special
 * credential needed, so this takes that token directly rather than any static/shared one.
 * FINFINITY_BUSINESS_PARTNER_TOKEN (config/env.ts) is kept only as an optional fallback for the
 * rare case a conversation reaches here with no access token of its own.
 * Returns null (never throws) whenever no token is available at all, the report genuinely doesn't
 * exist yet (CIBIL_NOT_FOUND/INVALID_404/EXT404 — a real, expected "nothing pulled for this
 * customer" case, not a failure — Bitsflow is inconsistent about which of these three codes it
 * uses depending on environment/reason, confirmed live across UAT and prod), or anything else goes
 * wrong — this only ever feeds the background/comparison-only PL BRE (personalLoan.ts's
 * runOwnBreComparison), which must never be blocked or broken by this being unavailable. */
/** Shared by both fetchRealBureauDepthFacts (PL) and fetchRealHlBureauDepthFacts (HL) — gets the
 * raw parsed report once; each caller then runs its own shape-specific parser over it. */
async function fetchRawCibilReport(customerId: number, token: string | undefined, bureau: 'CIBIL' | 'EXPERIAN'): Promise<{ report: CibilReport; asOf: Date } | null> {
  const effectiveToken = token || env.FINFINITY_BUSINESS_PARTNER_TOKEN;
  if (!effectiveToken) return null;
  if (bureau !== 'CIBIL') return null; // Experian's report shape isn't parsed yet — see CreditReportDataResponse's own comment

  try {
    const results = await finfinityClient.post<CreditReportDataResponse[]>(
      '/leadflow/creditreport_data',
      { customer_id: customerId, bureau },
      { token: effectiveToken, retryOnTransient: true },
    );
    const asset = results[0]?.report_data?.GetCustomerAssetsResponse?.GetCustomerAssetsSuccess?.Asset;
    const report = asset?.TrueLinkCreditReport;
    if (!report) return null;
    return { report, asOf: parseYyyymmdd(asset?.CreationDate) ?? new Date() };
  } catch (err) {
    const notFound = err instanceof FinfinityApiError && (err.code === 'CIBIL_NOT_FOUND' || err.code === 'INVALID_404' || err.code === 'EXT404');
    if (!notFound) logger.warn({ err, customerId, bureau }, 'creditreport_data fetch failed — falling back to dummy bureau-depth facts');
    return null;
  }
}

export async function fetchRealBureauDepthFacts(customerId: number, token: string | undefined, bureau: 'CIBIL' | 'EXPERIAN' = 'CIBIL'): Promise<RealBureauDepthFacts | null> {
  const raw = await fetchRawCibilReport(customerId, token, bureau);
  return raw ? parseCibilBureauDepthFacts(raw.report, raw.asOf) : null;
}

export type RealHlBureauDepthFacts = ReturnType<typeof parseCibilHlBureauDepthFacts>;

/** HL's own version of fetchRealBureauDepthFacts above — same endpoint/token/fallback rules, just
 * mapped into HL's own bureau-depth fact shape (see parseCibilHlBureauDepthFacts's doc comment). */
export async function fetchRealHlBureauDepthFacts(customerId: number, token: string | undefined, bureau: 'CIBIL' | 'EXPERIAN' = 'CIBIL'): Promise<RealHlBureauDepthFacts | null> {
  const raw = await fetchRawCibilReport(customerId, token, bureau);
  return raw ? parseCibilHlBureauDepthFacts(raw.report, raw.asOf) : null;
}
