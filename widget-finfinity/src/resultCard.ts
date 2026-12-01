import type { EligibilityResultPayload, LenderOffer } from '@builder-chatbot/shared';
import { ICON } from './icons';

function initials(name: string): string {
  return name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
}

/** Real lender logos where we have them (see widget/src/assets/lenders) — falls back to the
 * initials circle for anyone not in this list (e.g. Muthoot, L&T Housing Finance, Aadhar Housing,
 * Fullerton — no usable public logo found for these). Several real lenders returned by Finfinity's
 * actual getcustomeroffers (confirmed live, 2026-10-16) are a specific arm/subsidiary with no logo
 * of its own — those reuse the parent brand's mark, the closest real asset available: Bajaj Housing
 * Finance -> Bajaj group, Tata Capital Housing -> Tata Capital, ICICI HFC -> ICICI Bank, PNB
 * Housing -> PNB Housing Finance, Jio Credit Limited -> Jio Financial Services, Piramal Housing ->
 * Piramal Finance, Aditya Birla Housing Finance -> Aditya Birla Group.
 *
 * Personal Loan's real financerwiseeligibility chain (2026-10-21, switched on) returns 13 lenders
 * with its own naming — several keys above are aliases for the exact same lender spelled
 * differently there (Poonawalla Fincorp Limited, Unity Bank, Kotak Bank, IDFC Bank, Piramal). Bajaj
 * Finserv/IndusInd Bank/Chola (Cholamandalam)/Hero Fincorp are new logos added for this chain,
 * sourced directly from each company's own Wikipedia infobox image; Fullerton/Poonawala/Tata
 * Capital/Unity Small Finance Bank came from each company's own official site instead (2026-10-21 —
 * the old Poonawala/Tata/Unity assets were solid-color square tiles designed for the old
 * crop-to-circle badge; once that badge switched to "contain, don't crop" for Personal Loan's wide
 * wordmark logos, those three looked boxed-in/wrong, so they were replaced with cleaner official
 * ones at the same time). */
// Values are filenames only (not imports) — the actual image files live in test-page/assets/lenders/
// on the server, served statically and fetched by ABSOLUTE url (see logoHtml below). They used to be
// imported here and inlined as base64 straight into this JS bundle, which alone made the bundle
// huge (security-review finding, 2026-11-02) — a relative path wouldn't work here since this
// widget's HTML gets injected into an arbitrary partner's page, so any image url has to be absolute
// against our own API server, never relative to wherever the script happens to be embedded.
const LENDER_LOGOS: Record<string, string> = {
  'Poonawala Fincorp': 'poonawala-fincorp.svg',
  // Personal Loan's real financerwiseeligibility chain spells this one differently (2026-10-21) —
  // "Poonawalla" (double L) + "Limited" suffix, same lender, same logo.
  'Poonawalla Fincorp Limited': 'poonawala-fincorp.svg',
  'Tata Capital': 'tata-capital.svg',
  'Tata Capital Housing': 'tata-capital.svg',
  'Unity Small Finance Bank': 'unity-small-finance-bank.png',
  'Unity Bank': 'unity-small-finance-bank.png',
  'HDFC Bank': 'hdfc-bank.png',
  'ICICI Bank': 'icici-bank.png',
  'ICICI HFC': 'icici-bank.png',
  'SBI Home Loans': 'sbi-home-loans.png',
  // Confirmed 2026-10-31 that Home Loan's own HL_LENDER_DISPLAY_NAME map (used for our own BRE
  // comparison against the exact same real lender, homeLoanEligibility.service.ts) spells this one
  // 'State Bank of India', not 'SBI Home Loans' — the real getcustomeroffers chain apparently uses
  // that full name too, which never matched the only key that existed here, so it silently fell
  // back to the initials circle instead of the real logo. 'SBI' added too as a cheap extra guard in
  // case a shorter form shows up somewhere.
  'State Bank of India': 'sbi-home-loans.png',
  'SBI': 'sbi-home-loans.png',
  // Karur Vysya — had no logo asset or map entry at all before 2026-10-31 (same report); same
  // HL_LENDER_DISPLAY_NAME map confirms the real display name is exactly 'Karur Vysya'. Logo
  // sourced from the bank's own Wikipedia infobox image, same precedent as the other logos above.
  'Karur Vysya': 'karur-vysya-bank.svg',
  'Karur Vysya Bank': 'karur-vysya-bank.svg',
  'Axis Bank': 'axis-bank.png',
  'Kotak Mahindra Bank': 'kotak-mahindra-bank.png',
  'Kotak Bank': 'kotak-mahindra-bank.png',
  'Bajaj Housing Finance': 'bajaj-housing-finance.png',
  'Bajaj Finserv': 'bajaj-finserv.svg',
  'LIC Housing Finance': 'lic-housing-finance.png',
  'PNB Housing Finance': 'pnb-housing-finance.png',
  'PNB Housing': 'pnb-housing-finance.png',
  'Federal Bank': 'federal-bank.png',
  'HSBC': 'hsbc.png',
  'Jio Credit Limited': 'jio-credit.png',
  'RBL Bank': 'rbl-bank.png',
  'IDFC First Bank': 'idfc-first-bank.png',
  'IDFC Bank': 'idfc-first-bank.png',
  'IIFL': 'iifl.png',
  'Piramal Housing': 'piramal-finance.png',
  // Added 2026-10-30 — the user supplied these 3 directly, previously the only confirmed-missing
  // logos (see the comment above this map); exact display-name strings confirmed from
  // FINFINITY-BRE-MAIN/hl-eligibility-precheck's lenders-data (L&T/Aadhar) and
  // server/src/services/personalLoanEligibility.service.ts + flows/goldLoan.ts (Muthoot).
  'L&T Housing Finance': 'lt-housing-finance.png',
  'Aadhar Housing': 'aadhar-housing-finance.jpg',
  'Muthoot Finance': 'muthoot-finance.png',
  'Piramal Finance': 'piramal-finance.png',
  'Piramal': 'piramal-finance.png',
  'Aditya Birla Housing Finance': 'aditya-birla.png',
  'Aditya Birla Finance': 'aditya-birla.png',
  'IndusInd Bank': 'indusind-bank.svg',
  'Chola': 'cholamandalam.svg',
  'Hero Fincorp': 'hero-fincorp.svg',
  // Fullerton India rebranded to SMFG India Credit (2021, after SMBC/Sumitomo Mitsui acquired it) —
  // same company the real chain's "Fullerton" name still refers to, so its current official logo is
  // the accurate one to show, sourced directly from smfgindiacredit.com's own site header.
  'Fullerton': 'fullerton.svg',
};

function logoHtml(name: string, apiBase: string): string {
  const logo = LENDER_LOGOS[name];
  return logo ? `<img src="${apiBase}/assets/lenders/${logo}" alt="${name}" />` : initials(name);
}

/** Replaces the lender list once an offer's selected (see wireSelectOfferButtons in app.ts) —
 * used by Personal Loan (one lender card survives, replaced in place) and Home Loan/LAP (the whole
 * accordion list is replaced by this single card) alike. Logo sits in its own white badge (not the
 * circular avatar the live offer cards use) so a wide wordmark logo — most real lender logos are
 * lockups, not icons — renders in full instead of being cropped by a circle. */
export function lenderThankYouHtml(lenderName: string, apiBase: string, rmName?: string): string {
  return `
    <div class="lc-offer-thank-you">
      <div class="lc-offer-thank-you-logo">${logoHtml(lenderName, apiBase)}</div>
      <div class="lc-offer-thank-you-text">
        <div class="lc-offer-thank-you-title">You're all set with <strong>${lenderName}</strong></div>
        <div class="lc-offer-thank-you-sub">${rmName ?? 'Our relationship manager'} will reach out to you shortly.</div>
      </div>
    </div>`;
}

/** amountLakh is always in lakhs from the server — switch to crore above 100 lakh so "3000 lakh"
 * reads as "30 Cr" the way anyone would actually say it. */
function formatAmount(amountLakh: number, unitWord: 'short' | 'full' = 'short'): string {
  const trim = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  if (amountLakh >= 100) {
    const cr = amountLakh / 100;
    return `₹${trim(cr)} ${unitWord === 'full' ? 'crore' : 'Cr'}`;
  }
  // Below ₹10,000 (0.1 lakh), "lakh" rounded to one decimal reads as a misleading "₹0.0 lakh" —
  // small gold-loan amounts in particular can genuinely be this small, so show plain rupees instead.
  if (amountLakh > 0 && amountLakh < 0.1) {
    return `₹${Math.round(amountLakh * 100_000).toLocaleString('en-IN')}`;
  }
  return `₹${trim(amountLakh)} ${unitWord === 'full' ? 'lakh' : 'L'}`;
}

export function rmCardHtml(rm: EligibilityResultPayload['rm'], leadId?: string): string {
  return `
    <div class="lc-rm-card" id="lc-rm-card">
      <div class="lc-rm-avatar">${initials(rm.name)}</div>
      <div>
        <div class="lc-rm-name">${rm.name} · your relationship manager</div>
        <div class="lc-rm-meta">${rm.phone} · ${rm.email}</div>
        ${leadId ? `<div class="lc-rm-meta">Lead ID: ${leadId}</div>` : ''}
      </div>
    </div>`;
}

const DISCLAIMER = `<div class="lc-disclaimer">Eligibility, interest rate, processing fee, and other charges shown are tentative and based on the details provided. Final eligibility and terms are subject to each lender's verification and credit policy, and may differ from what is displayed here.</div>`;

function minimizeBarHtml(): string {
  return `<button class="lc-min-bar" id="lc-btn-minimize" type="button">${ICON.minimize} Minimize</button>`;
}

/** Unified compact header row shared by every eligibility result (Personal Loan, Home Loan, LAP,
 * Gold Loan) — status pill on the left, optional Minimize button on the right on a single line. */
function resultTopbarHtml(badgeText: string, muted = false, withMinimize = false): string {
  const icon = muted ? ICON.info : ICON.check;
  return `
    <div class="lc-result-topbar">
      <div class="lc-badge${muted ? ' lc-badge-muted' : ''}">${icon} ${badgeText}</div>
      ${withMinimize ? minimizeBarHtml() : ''}
    </div>`;
}

/** The compact pill shown after minimizing — tapping it re-expands the full card. Kept in the DOM
 * (just hidden) rather than rebuilt, so re-expanding doesn't need another server round-trip. */
function collapsedPillHtml(result: EligibilityResultPayload): string {
  const best = result.offers?.[0];
  const label = result.eligible && best ? `Eligible for ${formatAmount(best.amountLakh, 'full')} — tap to view` : 'Not eligible right now — tap to view';
  return `<button class="lc-result-pill" id="lc-result-pill" type="button" style="display:none">${ICON.check}<span>${label}</span></button>`;
}

/** Gold loan submit card — uses the exact same compact `.lc-offer-card` design as Personal Loan
 * and Home Loan/LAP lender cards so every product shares one unified visual system. */
function goldSubmitCardHtml(best: LenderOffer, apiBase: string, isEstimate?: boolean): string {
  return `
    <button class="lc-offer-card lc-offer-card-best lc-gold-submit-card" id="lc-gold-submit-card" type="button" data-lender="${best.name}" data-amount-lakh="${best.amountLakh}">
      <div class="lc-offer-top">
        <div class="lc-offer-brand">
          <div class="lc-offer-logo">${logoHtml(best.name, apiBase)}</div>
          <div class="lc-offer-name-wrap">
            <div class="lc-offer-name">${best.name}</div>
            ${isEstimate ? '<span class="lc-best-tag">Estimate</span>' : ''}
          </div>
        </div>
        <div class="lc-offer-figure">
          <div class="lc-offer-amount">Upto ${formatAmount(best.amountLakh, 'full')}</div>
          <div class="lc-offer-rate">from ${best.rate}% p.a.</div>
        </div>
      </div>
      <div class="lc-offer-stats">
        <div class="lc-offer-stat"><span class="lc-offer-stat-k">Tenure</span><span class="lc-offer-stat-v">${best.tenureYears * 12} months</span></div>
        <div class="lc-offer-stat"><span class="lc-offer-stat-k">Fees</span><span class="lc-offer-stat-v">0.25% to 2%</span></div>
      </div>
      <div class="lc-offer-cta">Submit to ${best.name}</div>
      ${isEstimate ? '<div class="lc-offer-note">Based on your gold details — final amount &amp; rate confirmed after physical verification.</div>' : ''}
    </button>`;
}

/** Loan Against Securities and Business Loan (lead-only, no BRE offers) — same unified compact
 * card language as every other product. */
function renderLasResultCard(result: EligibilityResultPayload): string {
  return `
    <div id="lc-result-expanded">
      ${resultTopbarHtml('Application received')}
      ${rmCardHtml(result.rm, result.leadId)}
      <div id="lc-pan-offer"></div>
      <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
    </div>
  `;
}

/** Gold loan result — same unified compact topbar + offer card + RM card as all other products. */
function renderGoldResultCard(result: EligibilityResultPayload, apiBase: string): string {
  const best = result.offers?.[0];

  if (!result.eligible || !best) {
    return `
      ${collapsedPillHtml(result)}
      <div id="lc-result-expanded">
        ${resultTopbarHtml('Eligibility check complete', true, true)}
        <div class="lc-not-eligible">
          <div class="lc-not-eligible-title">No eligibility for this profile right now</div>
          <div class="lc-not-eligible-text">Based on the details provided, we couldn't find a lender offer for you at this time. Updating your details, or checking again later, may change this.</div>
        </div>
        ${rmCardHtml(result.rm, result.leadId)}
        <div id="lc-pan-offer"></div>
        ${DISCLAIMER}
        <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
      </div>
    `;
  }

  return `
    ${collapsedPillHtml(result)}
    <div id="lc-result-expanded">
      ${resultTopbarHtml('Eligibility check complete', false, true)}
      <div id="lc-gold-submit-slot">${goldSubmitCardHtml(best, apiBase, result.isEstimate)}</div>
      ${rmCardHtml(result.rm, result.leadId)}
      <div id="lc-pan-offer"></div>
      ${DISCLAIMER}
      <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
    </div>
  `;
}

/** Unified compact lender offer card shared across Personal Loan, Home Loan, LAP, and any other
 * multi-lender product — clean horizontal top row (logo + name + amount/rate), compact 2-stat bar,
 * and pill action button. */
function lenderCardHtml(o: LenderOffer, isBest: boolean, apiBase: string): string {
  return `
    <div class="lc-offer-card${isBest ? ' lc-offer-card-best' : ''}" data-pl-lender-card="${o.name}">
      <div class="lc-offer-top">
        <div class="lc-offer-brand">
          <div class="lc-offer-logo">${logoHtml(o.name, apiBase)}</div>
          <div class="lc-offer-name-wrap">
            <div class="lc-offer-name">${o.name}</div>
            ${isBest ? '<span class="lc-best-tag">Best offer</span>' : ''}
          </div>
        </div>
        <div class="lc-offer-figure">
          <div class="lc-offer-amount">Upto ${formatAmount(o.amountLakh, 'full')}</div>
          <div class="lc-offer-rate">from ${o.rate}% p.a.</div>
        </div>
      </div>
      <div class="lc-offer-stats">
        <div class="lc-offer-stat"><span class="lc-offer-stat-k">EMI</span><span class="lc-offer-stat-v">₹${o.emi.toLocaleString('en-IN')}/mo</span></div>
        <div class="lc-offer-stat"><span class="lc-offer-stat-k">Tenure</span><span class="lc-offer-stat-v">${o.tenureYears} yrs</span></div>
      </div>
      <div class="lc-select-offer-slot" data-select-offer-slot="${o.name}">
        <button class="lc-offer-cta lc-select-offer-btn" type="button" data-select-offer="${o.name}">Select this offer</button>
      </div>
    </div>`;
}

/** Compact inline summary chips for Home Loan / LAP metadata so details stay scannable without
 * bloating card height. */
function summaryChipsHtml(result: EligibilityResultPayload, showFinancialStat: boolean): string {
  const chips: string[] = [];
  if (result.product) chips.push(result.product);
  if (result.loanType && result.loanType !== result.product) chips.push(result.loanType);
  if (result.creditScore) chips.push(`CIBIL ${result.creditScore}`);
  if (result.segment) chips.push(result.segment);
  if (result.propertyType) chips.push(result.propertyType);
  if (result.collateralType) chips.push(result.collateralType);
  if (result.occupancy) chips.push(result.occupancy);
  if (result.propertyValueLakh) chips.push(`Property ${formatAmount(result.propertyValueLakh)}`);
  if (showFinancialStat) chips.push(`Financial ${formatAmount(result.financialEligibilityLakh!)}`);
  if (chips.length === 0) return '';
  return `<div class="lc-meta-chips">${chips.map((c) => `<span class="lc-meta-chip">${c}</span>`).join('')}</div>`;
}

/** Unified eligibility result renderer used by Personal Loan, Home Loan, LAP, and any other
 * multi-lender product — guarantees ONE consistent compact design across the whole widget. */
function renderMultiLenderResultCard(result: EligibilityResultPayload, apiBase: string): string {
  const offers = result.offers ?? [];
  const best = offers[0];

  if (!result.eligible || !best) {
    return `
      ${collapsedPillHtml(result)}
      <div id="lc-result-expanded">
        ${resultTopbarHtml('Eligibility check complete', true, true)}
        <div class="lc-not-eligible">
          <div class="lc-not-eligible-title">No eligibility for this profile right now</div>
          <div class="lc-not-eligible-text">Based on the income, EMI, and other details provided, we couldn't find a lender offer for you at this time. Updating your income or EMI details, or checking again later, may change this.</div>
        </div>
        ${rmCardHtml(result.rm, result.leadId)}
        <div id="lc-pan-offer"></div>
        ${DISCLAIMER}
        <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
      </div>
    `;
  }

  if (result.selectedLenderName) {
    return `
      ${collapsedPillHtml(result)}
      <div id="lc-result-expanded">
        ${resultTopbarHtml('Eligibility check complete', false, true)}
        ${lenderThankYouHtml(result.selectedLenderName, apiBase, result.rm?.name)}
        ${rmCardHtml(result.rm, result.leadId)}
        <div id="lc-pan-offer"></div>
        ${DISCLAIMER}
        <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
      </div>
    `;
  }

  const headlineLakh = result.propertyCappedEligibilityLakh ?? best.amountLakh;
  const showFinancialStat = result.propertyCappedEligibilityLakh !== undefined && result.financialEligibilityLakh !== undefined;
  const isPersonalLoan = result.product === 'Personal Loan';

  return `
    ${collapsedPillHtml(result)}
    <div id="lc-result-expanded">
      ${resultTopbarHtml('Eligibility check complete', false, true)}
      <div class="lc-sanction" id="lc-highest-eligibility">
        <div class="lc-sanction-header">
          <div class="lc-sanction-copy">
            <div class="lc-eyebrow">${result.propertyCappedEligibilityLakh !== undefined ? 'Highest eligibility (property-capped)' : 'Highest eligibility'}</div>
            <div class="lc-amount">Upto ${formatAmount(headlineLakh, 'full')}</div>
            <div class="lc-amount-note">with ${best.name} · ${best.rate}% p.a. · ${best.tenureYears} yrs</div>
          </div>
          <div class="lc-sanction-logo">${logoHtml(best.name, apiBase)}</div>
        </div>
        ${isPersonalLoan ? '' : summaryChipsHtml(result, showFinancialStat)}
      </div>

      <div class="lc-field-label" id="lc-eligibility-by-lender-label" style="margin-top:10px">Eligibility by lender</div>
      <div class="lc-lender-list" id="lc-lender-list">
        ${offers.map((o, i) => lenderCardHtml(o, i === 0, apiBase)).join('')}
      </div>

      ${rmCardHtml(result.rm, result.leadId)}
      <div id="lc-pan-offer"></div>
      ${DISCLAIMER}
      <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
    </div>
  `;
}

export function renderResultCard(result: EligibilityResultPayload, apiBase: string): string {
  if (result.segmentNotSupported) {
    const reason =
      result.product === 'Personal Loan'
        ? 'This product is only available for salaried applicants.'
        : 'This product is only available for business owners and self-employed professionals.';
    return `
      <div id="lc-result-expanded">
        ${resultTopbarHtml('Not available for this profile', true)}
        <div class="lc-not-eligible">
          <div class="lc-not-eligible-title">${result.product} isn't available for this profile</div>
          <div class="lc-not-eligible-text">${reason}</div>
        </div>
        ${DISCLAIMER}
        <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
      </div>
    `;
  }

  if (result.product === 'Gold Loan') return renderGoldResultCard(result, apiBase);
  if (result.product === 'Loan Against Securities') return renderLasResultCard(result);
  if (result.product === 'Business Loan' && !result.entityNotSupported) return renderLasResultCard(result);

  if (result.entityNotSupported) {
    return `
      <div id="lc-result-expanded">
        ${resultTopbarHtml('Entities not supported yet', true)}
        <div class="lc-not-eligible">
          <div class="lc-not-eligible-title">We don't have a journey for entities yet</div>
          <div class="lc-not-eligible-text">This product is currently only available for individual applicants. Support for companies, firms/LLPs, and other entity types is coming soon.</div>
        </div>
        ${DISCLAIMER}
        <button class="lc-ghost-btn" id="lc-btn-restart">Start a new check</button>
      </div>
    `;
  }

  return renderMultiLenderResultCard(result, apiBase);
}
