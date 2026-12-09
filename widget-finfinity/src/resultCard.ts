import type { EligibilityResultPayload, LenderOffer } from '@builder-chatbot/shared';
import { ICON } from './icons';

function initials(name: string): string {
  return name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
}

const LENDER_LOGOS: Record<string, string> = {
  'Poonawala Fincorp': 'poonawala-fincorp.svg',
  'Poonawalla Fincorp Limited': 'poonawala-fincorp.svg',
  'Tata Capital': 'tata-capital.svg',
  'Tata Capital Housing': 'tata-capital.svg',
  'Unity Small Finance Bank': 'unity-small-finance-bank.png',
  'Unity Bank': 'unity-small-finance-bank.png',
  'HDFC Bank': 'hdfc-bank.png',
  'ICICI Bank': 'icici-bank.png',
  'ICICI HFC': 'icici-bank.png',
  'SBI Home Loans': 'sbi-home-loans.png',
  'State Bank of India': 'sbi-home-loans.png',
  'SBI': 'sbi-home-loans.png',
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
  'Jio Finance': 'jio-credit.png',
  'Mahindra Finance': 'mahindra-finance.png',
  'RBL Bank': 'rbl-bank.png',
  'IDFC First Bank': 'idfc-first-bank.png',
  'IDFC Bank': 'idfc-first-bank.png',
  'IIFL': 'iifl.png',
  'Piramal Housing': 'piramal-finance.png',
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
  'Fullerton': 'fullerton.svg',
};

interface BankTheme {
  rgb: string;       // e.g. '255, 106, 0'
  deep: string;      // deep shade of the same hue (never black)
  btnFrom: string;   // Select pill top gradient stop
  btnTo: string;     // Select pill bottom gradient stop
  btnInk?: string;   // text color on Select pill (defaults to #06100D)
}

const MINT_BEST_THEME: BankTheme = {
  rgb: '37, 240, 192',
  deep: '#08352A',
  btnFrom: '#44FFDF',
  btnTo: '#25F0C0',
};

const BANK_THEMES: Record<string, BankTheme> = {
  // Exact Figma C3 bank washes
  'ICICI Bank': { rgb: '255, 106, 0', deep: '#4D2000', btnFrom: '#FF891F', btnTo: '#FF6A00' },
  'ICICI HFC': { rgb: '255, 106, 0', deep: '#4D2000', btnFrom: '#FF891F', btnTo: '#FF6A00' },
  'SBI Home Loans': { rgb: '0, 180, 255', deep: '#00364D', btnFrom: '#1FD3FF', btnTo: '#00B4FF' },
  'State Bank of India': { rgb: '0, 180, 255', deep: '#00364D', btnFrom: '#1FD3FF', btnTo: '#00B4FF' },
  'SBI': { rgb: '0, 180, 255', deep: '#00364D', btnFrom: '#1FD3FF', btnTo: '#00B4FF' },
  'Axis Bank': { rgb: '255, 31, 110', deep: '#4D0921', btnFrom: '#FF3E8D', btnTo: '#FF1F6E' },
  'HDFC Bank': { rgb: '30, 115, 255', deep: '#092452', btnFrom: '#5496FF', btnTo: '#1E73FF' },
  'Bajaj Housing Finance': { rgb: '0, 148, 255', deep: '#002D4D', btnFrom: '#3BB1FF', btnTo: '#0094FF' },
  'Bajaj Finserv': { rgb: '0, 148, 255', deep: '#002D4D', btnFrom: '#3BB1FF', btnTo: '#0094FF' },
  'Kotak Mahindra Bank': { rgb: '238, 36, 62', deep: '#4B0A14', btnFrom: '#FF576B', btnTo: '#EE243E' },
  'Kotak Bank': { rgb: '238, 36, 62', deep: '#4B0A14', btnFrom: '#FF576B', btnTo: '#EE243E' },
  'IDFC First Bank': { rgb: '209, 38, 72', deep: '#470B18', btnFrom: '#F05372', btnTo: '#D12648' },
  'IDFC Bank': { rgb: '209, 38, 72', deep: '#470B18', btnFrom: '#F05372', btnTo: '#D12648' },
  'Tata Capital': { rgb: '46, 125, 255', deep: '#0C2552', btnFrom: '#66A3FF', btnTo: '#2E7DFF' },
  'Tata Capital Housing': { rgb: '46, 125, 255', deep: '#0C2552', btnFrom: '#66A3FF', btnTo: '#2E7DFF' },
  'Poonawala Fincorp': { rgb: '14, 178, 224', deep: '#053545', btnFrom: '#45D0F5', btnTo: '#0EB2E0' },
  'Poonawalla Fincorp Limited': { rgb: '14, 178, 224', deep: '#053545', btnFrom: '#45D0F5', btnTo: '#0EB2E0' },
  'LIC Housing Finance': { rgb: '245, 179, 20', deep: '#4A3504', btnFrom: '#FFD04D', btnTo: '#F5B314' },
  'PNB Housing Finance': { rgb: '240, 140, 24', deep: '#4A2B06', btnFrom: '#FFAE42', btnTo: '#F08C18' },
  'PNB Housing': { rgb: '240, 140, 24', deep: '#4A2B06', btnFrom: '#FFAE42', btnTo: '#F08C18' },
  'Muthoot Finance': { rgb: '245, 158, 11', deep: '#4A2F03', btnFrom: '#FFC145', btnTo: '#F59E0B' },
  'IndusInd Bank': { rgb: '214, 48, 86', deep: '#470E1C', btnFrom: '#F25F80', btnTo: '#D63056' },
  'Federal Bank': { rgb: '247, 178, 28', deep: '#4A3506', btnFrom: '#FFCE54', btnTo: '#F7B21C' },
  'HSBC': { rgb: '235, 32, 46', deep: '#4A080D', btnFrom: '#FF5964', btnTo: '#EB202E' },
  'Jio Credit Limited': { rgb: '56, 132, 255', deep: '#0E244D', btnFrom: '#6CA6FF', btnTo: '#3884FF' },
  'Jio Finance': { rgb: '56, 132, 255', deep: '#0E244D', btnFrom: '#6CA6FF', btnTo: '#3884FF' },
  'Mahindra Finance': { rgb: '232, 38, 66', deep: '#4A0B14', btnFrom: '#FF5B73', btnTo: '#E82642' },
  'Piramal Housing': { rgb: '255, 122, 31', deep: '#4D2408', btnFrom: '#FF9A4D', btnTo: '#FF7A1F' },
  'Piramal Finance': { rgb: '255, 122, 31', deep: '#4D2408', btnFrom: '#FF9A4D', btnTo: '#FF7A1F' },
  'Piramal': { rgb: '255, 122, 31', deep: '#4D2408', btnFrom: '#FF9A4D', btnTo: '#FF7A1F' },
  'Aditya Birla Housing Finance': { rgb: '232, 74, 54', deep: '#4A150E', btnFrom: '#FF7563', btnTo: '#E84A36' },
  'Aditya Birla Finance': { rgb: '232, 74, 54', deep: '#4A150E', btnFrom: '#FF7563', btnTo: '#E84A36' },
  'L&T Housing Finance': { rgb: '245, 192, 24', deep: '#4A3A05', btnFrom: '#FFD859', btnTo: '#F5C018' },
  'Aadhar Housing': { rgb: '38, 168, 255', deep: '#093452', btnFrom: '#66C2FF', btnTo: '#26A8FF' },
  'RBL Bank': { rgb: '52, 118, 245', deep: '#0D224A', btnFrom: '#6E9FFF', btnTo: '#3476F5' },
  'IIFL': { rgb: '255, 115, 29', deep: '#4D2207', btnFrom: '#FF944D', btnTo: '#FF731D' },
  'Karur Vysya': { rgb: '34, 197, 94', deep: '#0A3D1D', btnFrom: '#4ADE80', btnTo: '#22C55E' },
  'Karur Vysya Bank': { rgb: '34, 197, 94', deep: '#0A3D1D', btnFrom: '#4ADE80', btnTo: '#22C55E' },
  'Unity Small Finance Bank': { rgb: '124, 92, 255', deep: '#241852', btnFrom: '#9E85FF', btnTo: '#7C5CFF' },
  'Unity Bank': { rgb: '124, 92, 255', deep: '#241852', btnFrom: '#9E85FF', btnTo: '#7C5CFF' },
  'Chola': { rgb: '0, 162, 255', deep: '#003252', btnFrom: '#42BEFF', btnTo: '#00A2FF' },
  'Hero Fincorp': { rgb: '240, 56, 72', deep: '#4A0F15', btnFrom: '#FF6B78', btnTo: '#F03848' },
  'Fullerton': { rgb: '24, 184, 134', deep: '#073B2B', btnFrom: '#47E0B0', btnTo: '#18B886' },
};

const FALLBACK_THEMES: BankTheme[] = [
  { rgb: '255, 106, 0', deep: '#4D2000', btnFrom: '#FF891F', btnTo: '#FF6A00' },
  { rgb: '0, 180, 255', deep: '#00364D', btnFrom: '#1FD3FF', btnTo: '#00B4FF' },
  { rgb: '255, 31, 110', deep: '#4D0921', btnFrom: '#FF3E8D', btnTo: '#FF1F6E' },
  { rgb: '139, 92, 246', deep: '#29184F', btnFrom: '#A78BFA', btnTo: '#8B5CF6' },
  { rgb: '245, 158, 11', deep: '#4A2F03', btnFrom: '#FBBF24', btnTo: '#F59E0B' },
];

function getBankTheme(name: string, index: number): BankTheme {
  if (BANK_THEMES[name]) return BANK_THEMES[name];
  const lower = name.toLowerCase();
  for (const [key, theme] of Object.entries(BANK_THEMES)) {
    if (lower.includes(key.toLowerCase()) || key.toLowerCase().includes(lower)) return theme;
  }
  return FALLBACK_THEMES[index % FALLBACK_THEMES.length];
}

function cardStyleVars(theme: BankTheme): string {
  return `--lc-card-rgb:${theme.rgb};--lc-card-deep:${theme.deep};--lc-btn-from:${theme.btnFrom};--lc-btn-to:${theme.btnTo};`;
}

function logoHtml(name: string, apiBase: string): string {
  const logo = LENDER_LOGOS[name];
  return logo ? `<img src="${apiBase}/assets/lenders/${logo}" alt="${name}" />` : initials(name);
}

/** amountLakh is always in lakhs from the server — switch to crore above 100 lakh so "3000 lakh"
 * reads as "30 Cr" the way anyone would actually say it. */
function formatAmount(amountLakh: number, unitWord: 'short' | 'full' = 'short'): string {
  const trim = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  if (amountLakh >= 100) {
    const cr = amountLakh / 100;
    return `₹${trim(cr)} ${unitWord === 'full' ? 'crore' : 'Cr'}`;
  }
  if (amountLakh > 0 && amountLakh < 0.1) {
    return `₹${Math.round(amountLakh * 100_000).toLocaleString('en-IN')}`;
  }
  return `₹${trim(amountLakh)} ${unitWord === 'full' ? 'lakh' : 'L'}`;
}

function effectiveAmountLakh(o: LenderOffer): number {
  return o.propertyCappedAmountLakh !== undefined ? Math.min(o.amountLakh, o.propertyCappedAmountLakh) : o.amountLakh;
}

/** Selected-offer confirmation card (Figma C4) — used both when an offer is clicked live and
 * when a session reloads with `selectedLenderName` already locked in. */
export function lenderThankYouHtml(lenderName: string, apiBase: string, rmName?: string, offer?: LenderOffer): string {
  const banner = `
    <div class="lc-offer-selected-banner">
      <span class="lc-offer-selected-banner-icon">${ICON.check}</span>
      <div class="lc-offer-selected-banner-copy">
        <div class="lc-offer-selected-banner-title">You're all set with <strong>${lenderName}</strong></div>
        <div class="lc-offer-selected-banner-sub">${rmName ?? 'Our relationship manager'} will reach out to you shortly.</div>
      </div>
    </div>`;

  if (offer) {
    const amountLakh = effectiveAmountLakh(offer);
    return `
      ${banner}
      <div class="lc-offer-card lc-offer-card-best lc-offer-card-selected" style="${cardStyleVars(MINT_BEST_THEME)}">
        <div class="lc-best-tag">★ SELECTED OFFER</div>
        <div class="lc-offer-logo">${logoHtml(offer.name, apiBase)}</div>
        <div class="lc-offer-details">
          <div class="lc-offer-name">${offer.name}</div>
          <div class="lc-offer-meta">Rate <strong>${offer.rate}%</strong> &bull; Tenure <strong>${offer.tenureYears} yrs</strong></div>
          <div class="lc-offer-meta">EMI <strong>₹${offer.emi.toLocaleString('en-IN')}/mo</strong></div>
        </div>
        <div class="lc-offer-right">
          <div class="lc-offer-figure">
            <div class="lc-offer-upto">Upto</div>
            <div class="lc-offer-amount">${formatAmount(amountLakh, 'full')}</div>
          </div>
          <span class="lc-offer-select-pill lc-offer-selected-pill">Selected ${ICON.check}</span>
        </div>
      </div>`;
  }
  return `
    ${banner}
    <div class="lc-offer-card lc-offer-card-best lc-offer-card-selected" style="${cardStyleVars(MINT_BEST_THEME)}">
      <div class="lc-best-tag">★ SELECTED OFFER</div>
      <div class="lc-offer-logo">${logoHtml(lenderName, apiBase)}</div>
      <div class="lc-offer-details">
        <div class="lc-offer-name">${lenderName}</div>
        <div class="lc-offer-meta">${rmName ?? 'Our relationship manager'} will reach out shortly.</div>
      </div>
      <div class="lc-offer-right">
        <span class="lc-offer-select-pill lc-offer-selected-pill">Selected ${ICON.check}</span>
      </div>
    </div>`;
}

/** v3 RM Contact Card (Figma C4, C5, C3e) — dark glass card with initials circle, RM details,
 * and bright mint circular call action button. */
export function rmCardHtml(rm: EligibilityResultPayload['rm'], leadId?: string): string {
  const telHref = `tel:${rm.phone.replace(/[^\d+]/g, '')}`;
  const subParts = [rm.phone, leadId ? `Lead ${leadId}` : rm.email].filter(Boolean).join(' · ');
  return `
    <div class="lc-rm-card" id="lc-rm-card">
      <div class="lc-rm-avatar">${initials(rm.name)}</div>
      <div class="lc-rm-info">
        <div class="lc-rm-name">${rm.name} <span class="lc-rm-role">· Relationship manager</span></div>
        <div class="lc-rm-meta">${subParts}</div>
      </div>
      <a class="lc-rm-call" href="${telHref}" aria-label="Call ${rm.name}" title="Call ${rm.name}">${ICON.phone}</a>
    </div>`;
}

const DISCLAIMER = `<div class="lc-disclaimer">Rates and amounts are indicative and subject to the lender's verification and credit policy.</div>`;

function restartBtnHtml(): string {
  return `<button class="lc-ghost-btn lc-restart-btn" id="lc-btn-restart" type="button">${ICON.restart}<span>Start a new check</span></button>`;
}

function minimizeBarHtml(): string {
  return `<button class="lc-min-bar" id="lc-btn-minimize" type="button">${ICON.minimize} Minimize</button>`;
}

function collapsedPillHtml(result: EligibilityResultPayload): string {
  const best = result.offers?.[0];
  const label = result.eligible && best ? `Eligible for ${formatAmount(effectiveAmountLakh(best), 'full')} — tap to view` : 'Not eligible right now — tap to view';
  return `<button class="lc-result-pill" id="lc-result-pill" type="button" style="display:none">${ICON.check}<span>${label}</span></button>`;
}

/** Unified v3 horizontal Offer Card (Figma C3) — same sleek ~90px size for every lender across
 * Home Loan, LAP, Personal Loan, Gold Loan, and LAS. Best match uses Finfinity mint glow + tag;
 * every other lender uses its brand-color gradient wash ending in a deep shade of that hue. */
function lenderCardHtml(o: LenderOffer, index: number, isBest: boolean, lowestEmi: number | null, apiBase: string): string {
  const theme = isBest ? MINT_BEST_THEME : getBankTheme(o.name, index);
  const amountLakh = effectiveAmountLakh(o);
  const isLowestEmi = lowestEmi !== null && o.emi === lowestEmi && o.emi > 0;
  const badgeLabel = isBest ? (isLowestEmi ? '★ BEST MATCH · LOWEST EMI' : '★ BEST MATCH') : '';
  const selectable = o.isSelectable !== false;

  return `
    <div class="lc-offer-card${isBest ? ' lc-offer-card-best' : ''}" data-pl-lender-card="${o.name}" data-lender-amount="${amountLakh}" style="${cardStyleVars(theme)}">
      ${badgeLabel ? `<div class="lc-best-tag">${badgeLabel}</div>` : ''}
      <div class="lc-offer-logo">${logoHtml(o.name, apiBase)}</div>
      <div class="lc-offer-details">
        <div class="lc-offer-name">${o.name}</div>
        <div class="lc-offer-meta">Rate <strong>${o.rate}%</strong> &bull; Tenure <strong>${o.tenureYears} yrs</strong></div>
        <div class="lc-offer-meta">EMI <strong>₹${o.emi.toLocaleString('en-IN')}/mo</strong></div>
        ${!selectable && o.unselectableReason ? `<div class="lc-offer-unselectable-note">${o.unselectableReason}</div>` : ''}
      </div>
      <div class="lc-offer-right">
        <div class="lc-offer-figure">
          <div class="lc-offer-upto">Upto</div>
          <div class="lc-offer-amount">${formatAmount(amountLakh, 'full')}</div>
        </div>
        <div class="lc-select-offer-slot" data-select-offer-slot="${o.name}">
          ${
            selectable
              ? `<button class="lc-offer-select-pill lc-select-offer-btn" type="button" data-select-offer="${o.name}"><span>Select</span>${ICON.chevronRight}</button>`
              : `<span class="lc-offer-locked-pill">Unavailable</span>`
          }
        </div>
      </div>
    </div>`;
}

/** Gold loan submit card — exact same v3 mint horizontal offer card language. */
function goldSubmitCardHtml(best: LenderOffer, apiBase: string, isEstimate?: boolean): string {
  const tagText = isEstimate ? '★ ESTIMATE · GOLD LOAN' : '★ BEST MATCH · GOLD LOAN';
  return `
    <button class="lc-offer-card lc-offer-card-best lc-gold-submit-card" id="lc-gold-submit-card" type="button" data-lender="${best.name}" data-amount-lakh="${best.amountLakh}" style="${cardStyleVars(MINT_BEST_THEME)}">
      <div class="lc-best-tag">${tagText}</div>
      <div class="lc-offer-logo">${logoHtml(best.name, apiBase)}</div>
      <div class="lc-offer-details">
        <div class="lc-offer-name">${best.name}</div>
        <div class="lc-offer-meta">Rate <strong>${best.rate}%</strong> &bull; Tenure <strong>${best.tenureYears * 12} mo</strong></div>
        <div class="lc-offer-meta">Fees <strong>0.25% to 2%</strong></div>
      </div>
      <div class="lc-offer-right">
        <div class="lc-offer-figure">
          <div class="lc-offer-upto">Upto</div>
          <div class="lc-offer-amount">${formatAmount(best.amountLakh, 'full')}</div>
        </div>
        <span class="lc-offer-select-pill"><span>Submit</span>${ICON.chevronRight}</span>
      </div>
    </button>
    ${isEstimate ? '<div class="lc-offer-footnote">Based on your gold details — final amount &amp; rate confirmed after physical verification.</div>' : ''}`;
}

/** Read-only v3 card for LAS placeholder offers. */
function lasLenderCardHtml(o: LenderOffer, index: number, apiBase: string): string {
  const isBest = index === 0;
  const theme = isBest ? MINT_BEST_THEME : getBankTheme(o.name, index);
  return `
    <div class="lc-offer-card${isBest ? ' lc-offer-card-best' : ''}" data-las-lender-card="${o.name}" style="${cardStyleVars(theme)}">
      <div class="lc-offer-logo">${logoHtml(o.name, apiBase)}</div>
      <div class="lc-offer-details">
        <div class="lc-offer-name">${o.name}</div>
        <div class="lc-offer-meta">Rate <strong>${o.rate}%</strong> &bull; Tenure <strong>${o.tenureYears} yrs</strong></div>
        <div class="lc-offer-meta">EMI <strong>₹${o.emi.toLocaleString('en-IN')}/mo</strong></div>
      </div>
      <div class="lc-offer-right">
        <div class="lc-offer-figure">
          <div class="lc-offer-upto">Upto</div>
          <div class="lc-offer-amount">${formatAmount(o.amountLakh, 'full')}</div>
        </div>
      </div>
    </div>`;
}

/** Lead-only products (Figma C5: Business Loan & Loan Against Securities). */
function renderLasResultCard(result: EligibilityResultPayload, apiBase: string): string {
  const offers = result.offers ?? [];
  const pillLabel = result.leadId ? `Application received · ${result.leadId}` : 'Application received';
  return `
    <div id="lc-result-expanded" class="lc-result-stack">
      <div class="lc-status-pill">${ICON.info}<span>${pillLabel}</span></div>
      ${offers.length ? `<div class="lc-lender-list">${offers.map((o, i) => lasLenderCardHtml(o, i, apiBase)).join('')}</div>` : ''}
      ${rmCardHtml(result.rm, result.leadId)}
      <div class="lc-helper-info">${ICON.info}<span>Expect a call within 1 working day (Mon–Sat, 9am–7pm).</span></div>
      <div id="lc-pan-offer"></div>
      ${restartBtnHtml()}
    </div>
  `;
}

/** Not-eligible / edge-case status card (Figma C3e). */
function notEligibleBlockHtml(pillText: string, title: string, body: string): string {
  return `
    <div class="lc-not-eligible">
      <div class="lc-status-pill lc-status-pill-amber">${ICON.clock}<span>${pillText}</span></div>
      <div class="lc-not-eligible-title">${title}</div>
      <div class="lc-not-eligible-text">${body}</div>
    </div>`;
}

/** Gold loan result — unified v3 card + RM card. */
function renderGoldResultCard(result: EligibilityResultPayload, apiBase: string): string {
  const best = result.offers?.[0];

  if (!result.eligible || !best) {
    return `
      ${collapsedPillHtml(result)}
      <div id="lc-result-expanded" class="lc-result-stack">
        ${notEligibleBlockHtml(
          'Check complete',
          'No offers for this profile right now',
          "Based on the details provided, partner lenders couldn't make an offer today. Updating your details or checking again later may change this.",
        )}
        ${rmCardHtml(result.rm, result.leadId)}
        <div id="lc-pan-offer"></div>
        ${DISCLAIMER}
        ${restartBtnHtml()}
      </div>
    `;
  }

  return `
    ${collapsedPillHtml(result)}
    <div id="lc-result-expanded" class="lc-result-stack">
      <div class="lc-result-meta-bar">${minimizeBarHtml()}</div>
      <div id="lc-gold-submit-slot" class="lc-lender-list">${goldSubmitCardHtml(best, apiBase, result.isEstimate)}</div>
      ${rmCardHtml(result.rm, result.leadId)}
      <div id="lc-pan-offer"></div>
      ${DISCLAIMER}
      ${restartBtnHtml()}
    </div>
  `;
}

/** Compact single-row metadata chips for Home Loan / LAP so extra property/bureau context is
 * visible without adding a bulky secondary header card. */
function summaryChipsHtml(result: EligibilityResultPayload): string {
  const chips: string[] = [];
  if (result.creditScore) {
    const bureau = result.bureauSource === 'experian' ? 'Experian' : 'CIBIL';
    chips.push(`${bureau} ${result.creditScore}`);
  }
  if (result.propertyType) chips.push(result.propertyType);
  if (result.collateralType) chips.push(result.collateralType);
  if (result.propertyValueLakh) chips.push(`Property ${formatAmount(result.propertyValueLakh)}`);
  if (result.propertyCappedEligibilityLakh !== undefined && result.financialEligibilityLakh !== undefined) {
    chips.push(`Financial ${formatAmount(result.financialEligibilityLakh)}`);
  }
  if (chips.length === 0) return '';
  return `<div class="lc-meta-chips">${chips.map((c) => `<span class="lc-meta-chip">${c}</span>`).join('')}</div>`;
}

/** Unified eligibility result renderer (Figma C3 & C4) for Personal Loan, Home Loan, LAP, and any
 * other multi-lender product. */
function renderMultiLenderResultCard(result: EligibilityResultPayload, apiBase: string): string {
  const offers = result.offers ?? [];
  const best = offers[0];

  if (result.offersPendingReview) {
    const pillLabel = result.leadId ? `Details received · ${result.leadId}` : 'Details received';
    return `
      ${collapsedPillHtml(result)}
      <div id="lc-result-expanded" class="lc-result-stack">
        ${notEligibleBlockHtml(
          pillLabel,
          "We've got your details",
          "We couldn't pull instant lender offers right now, but your application is in. Our relationship manager will review and call you with tailored offers.",
        )}
        ${rmCardHtml(result.rm, result.leadId)}
        <div id="lc-pan-offer"></div>
        ${DISCLAIMER}
        ${restartBtnHtml()}
      </div>
    `;
  }

  if (!result.eligible || !best) {
    return `
      ${collapsedPillHtml(result)}
      <div id="lc-result-expanded" class="lc-result-stack">
        ${notEligibleBlockHtml(
          'Check complete',
          'No offers for this profile right now',
          "Based on your income and existing EMIs, partner lenders couldn't make an offer today. A lower amount, updated details, or fewer EMIs can change this.",
        )}
        ${rmCardHtml(result.rm, result.leadId)}
        <div id="lc-pan-offer"></div>
        ${DISCLAIMER}
        ${restartBtnHtml()}
      </div>
    `;
  }

  if (result.selectedLenderName) {
    const matched = offers.find((o) => o.name === result.selectedLenderName);
    return `
      ${collapsedPillHtml(result)}
      <div id="lc-result-expanded" class="lc-result-stack">
        <div class="lc-lender-list">${lenderThankYouHtml(result.selectedLenderName, apiBase, result.rm?.name, matched)}</div>
        ${rmCardHtml(result.rm, result.leadId)}
        <div id="lc-pan-offer"></div>
        ${DISCLAIMER}
        ${restartBtnHtml()}
      </div>
    `;
  }

  const lowestEmi = offers.reduce<number | null>((min, o) => (o.emi > 0 && (min === null || o.emi < min) ? o.emi : min), null);
  const chips = result.product === 'Personal Loan' ? '' : summaryChipsHtml(result);

  return `
    ${collapsedPillHtml(result)}
    <div id="lc-result-expanded" class="lc-result-stack">
      <div class="lc-result-meta-bar" id="lc-highest-eligibility">
        ${chips || '<span class="lc-result-count-note">Compare offers below</span>'}
        ${minimizeBarHtml()}
      </div>

      <div class="lc-lender-list" id="lc-lender-list">
        ${offers.map((o, i) => lenderCardHtml(o, i, i === 0, lowestEmi, apiBase)).join('')}
      </div>

      <button type="button" class="lc-expert-link" id="lc-expert-link">
        ${ICON.phone}
        <span>Not sure which to pick? <strong>Talk to a loan expert</strong></span>
      </button>

      ${rmCardHtml(result.rm, result.leadId)}
      <div id="lc-pan-offer"></div>
      ${DISCLAIMER}
      ${restartBtnHtml()}
    </div>
  `;
}

export function renderResultCard(result: EligibilityResultPayload, apiBase: string): string {
  if (result.underageNotSupported) {
    return `
      <div id="lc-result-expanded" class="lc-result-stack">
        ${notEligibleBlockHtml(
          'Minimum age requirement',
          'Applicants must be at least 18 years old',
          'Lenders require borrowers to be 18 or older to apply for this loan. Please check again once eligible.',
        )}
        ${DISCLAIMER}
        ${restartBtnHtml()}
      </div>
    `;
  }

  if (result.segmentNotSupported) {
    const reason =
      result.product === 'Personal Loan'
        ? 'This product is only available for salaried applicants.'
        : 'This product is only available for business owners and self-employed professionals.';
    return `
      <div id="lc-result-expanded" class="lc-result-stack">
        ${notEligibleBlockHtml('Not available for this profile', `${result.product} isn't available for this profile`, reason)}
        ${DISCLAIMER}
        ${restartBtnHtml()}
      </div>
    `;
  }

  if (result.product === 'Gold Loan') return renderGoldResultCard(result, apiBase);
  if (result.product === 'Loan Against Securities') return renderLasResultCard(result, apiBase);
  if (result.product === 'Business Loan' && !result.entityNotSupported) return renderLasResultCard(result, apiBase);

  if (result.entityNotSupported) {
    return `
      <div id="lc-result-expanded" class="lc-result-stack">
        ${notEligibleBlockHtml(
          'Entities not supported yet',
          "We don't have a journey for entities yet",
          'This product is currently only available for individual applicants. Support for companies, firms/LLPs, and other entity types is coming soon.',
        )}
        ${DISCLAIMER}
        ${restartBtnHtml()}
      </div>
    `;
  }

  return renderMultiLenderResultCard(result, apiBase);
}
