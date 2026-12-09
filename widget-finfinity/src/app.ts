import { CHECK_ELIGIBILITY, CHECK_EXISTING_APPLICATION, type ChatTurnResponse, type EligibilityResultPayload } from '@builder-chatbot/shared';
import { ChatApi, SessionExpiredError, describeApiError } from './api';
import finfinityLogo from './assets/finfinity-logo.svg?raw';
import { ICON } from './icons';
import { ProfilePanel } from './profilePanel';
import { renderResultCard, rmCardHtml, lenderThankYouHtml } from './resultCard';
import widgetStyles from './style.css?inline';

function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeSetItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in private browsing / locked-down policies
  }
}
function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing to clean up
  }
}

const STORAGE_KEY = 'lc_session_token_v1';
const IDENTITY_STORAGE_KEY = 'lc_identity_token_v1';
const LOADING_LABEL: Record<string, string> = {
  dedupeCheck: 'Checking your details…',
  panFetch: 'Looking up your details…',
  bureauFetchFound: 'Fetching your credit report…',
  bureauFetchNotFound: 'Fetching your credit report…',
  result: 'Checking your eligibility across lenders…',
};
const NEXT_STEP_LOADING_LABEL: Record<string, string> = {
  mobile: 'Sending you a one-time code…',
  pan: 'Looking up your details…',
  otpDedupe: 'Checking your details…',
  otpBureauFound: 'Fetching your credit report…',
  otpBureauNotFound: 'Fetching your credit report…',
  panDuplicateChoice: 'One moment…',
  emailDuplicateChoice: 'One moment…',
  blLoanPurpose: 'Looking up your business details…',
  blProfileSummary: 'Submitting your application…',
  lasProfileSummary: 'Submitting your application…',
};

const PRODUCT_META: Record<string, { icon: string; subtitle: string }> = {
  'home loan': { icon: ICON.home, subtitle: 'Buy, build or renovate · up to 30 yrs' },
  'loan against property': { icon: ICON.building, subtitle: 'Unlock value from property you own' },
  'personal loan': { icon: ICON.wallet, subtitle: 'Weddings, travel, medical · no collateral' },
  'gold loan': { icon: ICON.coins, subtitle: 'Instant funds against your gold' },
  'business loan': { icon: ICON.briefcase, subtitle: 'Working capital & expansion' },
  'loan against securities': { icon: ICON.trendUp, subtitle: 'Borrow against shares & mutual funds' },
};

const INCOME_QUICK_CHIPS: Array<{ label: string; value: string }> = [
  { label: '₹50k', value: '50000' },
  { label: '₹1 lakh', value: '100000' },
  { label: '₹1.5 lakh', value: '150000' },
  { label: '₹2 lakh', value: '200000' },
];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function welcomeIconForOption(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes('eligib')) return ICON.shieldCheck;
  if (lower.includes('existing') || lower.includes('track') || lower.includes('status')) return ICON.search;
  if (lower.includes('compare') || lower.includes('rate')) return ICON.scales;
  if (lower.includes('expert') || lower.includes('talk')) return ICON.headset;
  return ICON.shieldCheck;
}

export interface ChatWidgetOptions {
  apiBaseUrl: string;
  mountTo?: HTMLElement;
  hideLauncher?: boolean;
  theme?: Record<string, string>;
}

export class ChatWidget {
  private api: ChatApi;
  private sessionToken: string | null = null;
  private started = false;
  /** Set on every renderTurn — lets a reopen (see toggle()) tell whether the server's state has
   * actually moved on since the panel was last shown, without having to guess from an idle timer. */
  private lastStepId: string | null = null;
  private lastResult: EligibilityResultPayload | null = null;
  private resultCardShown = false;
  private pendingUserBubbleText: string | null = null;
  private resultCollapsed = false;
  private panOfferOffered = false;
  private panOfferNeedsMobile = false;
  private panOfferResolved: 'declined' | 'shared' | null = null;
  private statusActionsShown = false;
  private profilePanel!: ProfilePanel;

  private requestGen = 0;
  private startRetryCount = 0;
  private hostEl: HTMLElement | null = null;
  private cleanupFns: Array<() => void> = [];
  private launchToken: string | null = null;

  private panelEl!: HTMLDivElement;
  private launcherEl!: HTMLButtonElement;
  private bodyEl!: HTMLDivElement;
  private chatLogEl!: HTMLDivElement;
  private networkBannerEl!: HTMLDivElement;
  private composerEl!: HTMLDivElement;
  private resultContainerEl!: HTMLDivElement;
  private progressFillEl!: HTMLDivElement;
  private progressStepEl!: HTMLSpanElement;
  private progressPctEl!: HTMLSpanElement;

  constructor(private opts: ChatWidgetOptions) {
    this.api = new ChatApi(opts.apiBaseUrl);
    this.sessionToken = safeGetItem(STORAGE_KEY);
    this.buildDom();
  }

  private buildDom() {
    const host = document.createElement('div');
    if (this.opts.theme) {
      for (const [prop, value] of Object.entries(this.opts.theme)) host.style.setProperty(prop, value);
    }
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = widgetStyles;
    shadow.appendChild(styleEl);

    const root = document.createElement('div');
    root.className = 'lc-root';

    const launcherBubbleText = document.createElement('span');
    const launcherBubble = document.createElement('div');
    launcherBubble.className = 'lc-launcher-bubble';
    launcherBubble.appendChild(launcherBubbleText);
    launcherBubble.onclick = () => this.toggle();

    const launcher = document.createElement('button');
    launcher.className = 'lc-launcher';
    launcher.setAttribute('aria-label', 'Open loan eligibility chat');
    launcher.innerHTML = `
      <span class="lc-launcher-face"><img class="lc-launcher-avatar" src="${this.opts.apiBaseUrl}/assets/widget/launcher-avatar.png" alt="" /></span>
    `;
    launcher.onclick = () => this.toggle();
    if (this.opts.hideLauncher) {
      launcher.style.display = 'none';
      launcherBubble.style.display = 'none';
    } else {
      this.typeBubbleText(launcherBubble, launcherBubbleText, 'Check Your Eligibility');
    }

    const panel = document.createElement('div');
    panel.className = 'lc-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'Loan eligibility assistant');
    panel.innerHTML = `
      <div class="lc-masthead">
        <div class="lc-masthead-top">
          <div class="lc-masthead-left">
            <div class="lc-logo">${finfinityLogo}</div>
            <div class="lc-masthead-divider"></div>
            <div>
              <h1>Loan eligibility assistant</h1>
              <p>Typically replies instantly</p>
            </div>
          </div>
          <div class="lc-progress-wrap">
            <div class="lc-progress-label">
              <span class="lc-progress-step">Getting started</span>
              <span class="lc-progress-pct"></span>
            </div>
            <div class="lc-progress-track"><div class="lc-progress-fill"></div></div>
          </div>
          <div class="lc-masthead-right">
            <button class="lc-start-over" type="button" aria-label="Start over" title="Start over">${ICON.restart} <span>Start over</span></button>
            <button class="lc-sidebar-toggle" type="button" aria-label="View your details" title="Your details">${ICON.user}</button>
            <button class="lc-close" type="button" aria-label="Close chat" title="Close">${ICON.close}</button>
          </div>
        </div>
      </div>
      <div class="lc-content-row">
        <div class="lc-body">
          <div class="lc-chat-log"></div>
          <div class="lc-network-banner" style="display:none" role="status" aria-live="polite"></div>
          <div class="lc-composer"></div>
        </div>
        <div class="lc-sidebar-backdrop"></div>
        <aside class="lc-sidebar">
          <div class="lc-sidebar-header">
            <div>
              <div class="lc-sidebar-title">Your details</div>
              <div class="lc-sidebar-subtitle">Saved automatically as you go</div>
            </div>
            <button class="lc-sidebar-close" type="button" aria-label="Close">${ICON.close}</button>
          </div>
          <div class="lc-sidebar-fields"></div>
        </aside>
      </div>
    `;
    panel.querySelector<HTMLButtonElement>('.lc-close')!.onclick = () => this.toggle(false);
    panel.querySelector<HTMLButtonElement>('.lc-start-over')!.onclick = () => {
      this.showConfirmDialog(
        'Start a new eligibility check?',
        'This clears your answers so far. Your verified number and saved details stay safe.',
        () => this.restart(),
      );
    };

    const sidebarEl = panel.querySelector<HTMLElement>('.lc-sidebar')!;
    const sidebarBackdropEl = panel.querySelector<HTMLElement>('.lc-sidebar-backdrop')!;
    const openSidebar = () => {
      sidebarEl.classList.add('lc-sidebar-open');
      sidebarBackdropEl.classList.add('lc-sidebar-open');
    };
    const closeSidebar = () => {
      sidebarEl.classList.remove('lc-sidebar-open');
      sidebarBackdropEl.classList.remove('lc-sidebar-open');
    };
    panel.querySelector<HTMLButtonElement>('.lc-sidebar-toggle')!.onclick = openSidebar;
    panel.querySelector<HTMLButtonElement>('.lc-sidebar-close')!.onclick = closeSidebar;
    sidebarBackdropEl.onclick = closeSidebar;

    this.panelEl = panel;
    this.launcherEl = launcher;
    this.profilePanel = new ProfilePanel(
      panel.querySelector('.lc-sidebar-fields')!,
      this.api,
      () => this.sessionToken,
      (result, messages) => void this.applyUpdatedResult(result, messages),
    );
    this.bodyEl = panel.querySelector('.lc-body')!;
    this.chatLogEl = panel.querySelector('.lc-chat-log')!;
    this.chatLogEl.setAttribute('aria-live', 'polite');
    this.networkBannerEl = panel.querySelector('.lc-network-banner')!;
    this.composerEl = panel.querySelector('.lc-composer')!;
    this.wireNetworkStatus();
    this.progressFillEl = panel.querySelector('.lc-progress-fill')!;
    this.progressStepEl = panel.querySelector('.lc-progress-step')!;
    this.progressPctEl = panel.querySelector('.lc-progress-pct')!;

    panel.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.toggle(false);
        return;
      }
      if (e.key === 'Tab') this.trapFocus(e);
    });

    // Keep background host page completely still whenever the cursor is over the chatbot panel:
    // 1) stopPropagation() prevents host smooth-scroll libraries (e.g. Lenis/window wheel listeners)
    //    from scrolling the page underneath.
    // 2) preventDefault() when the hovered inner container can't scroll further in the wheel
    //    direction (or doesn't overflow yet) stops native browser scroll-chaining to the host page.
    panel.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.stopPropagation();
        const path = e.composedPath();
        let scroller: HTMLElement | null = null;
        for (const node of path) {
          if (node === panel) break;
          if (node instanceof HTMLElement) {
            const style = getComputedStyle(node);
            const canOverflowY = style.overflowY === 'auto' || style.overflowY === 'scroll';
            if (canOverflowY && node.scrollHeight > node.clientHeight + 1) {
              scroller = node;
              break;
            }
          }
        }
        if (!scroller) {
          e.preventDefault();
          return;
        }
        const atTop = scroller.scrollTop <= 0;
        const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
        if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) {
          e.preventDefault();
        }
      },
      { passive: false },
    );
    panel.addEventListener('touchmove', (e: TouchEvent) => e.stopPropagation(), { passive: true });

    root.appendChild(panel);
    root.appendChild(launcher);
    root.appendChild(launcherBubble);
    shadow.appendChild(root);
    this.hostEl = host;
    (this.opts.mountTo ?? document.body).appendChild(host);
  }

  /** Live Offline / Back online banner (Figma D2 & D3). */
  private wireNetworkStatus() {
    let onlineHideTimer: ReturnType<typeof setTimeout> | undefined;
    const showOffline = () => {
      if (onlineHideTimer) clearTimeout(onlineHideTimer);
      this.networkBannerEl.className = 'lc-network-banner lc-network-offline';
      this.networkBannerEl.innerHTML = `${ICON.wifiOff}<span>You're offline. We'll reconnect once your connection is back.</span>`;
      this.networkBannerEl.style.display = 'flex';
    };
    const showOnline = () => {
      if (this.networkBannerEl.style.display === 'none') return;
      this.networkBannerEl.className = 'lc-network-banner lc-network-online';
      this.networkBannerEl.innerHTML = `${ICON.check}<span>Back online</span>`;
      this.networkBannerEl.style.display = 'flex';
      onlineHideTimer = setTimeout(() => {
        this.networkBannerEl.style.display = 'none';
      }, 3000);
    };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) showOffline();
    window.addEventListener('offline', showOffline);
    window.addEventListener('online', showOnline);
    this.cleanupFns.push(() => {
      if (onlineHideTimer) clearTimeout(onlineHideTimer);
      window.removeEventListener('offline', showOffline);
      window.removeEventListener('online', showOnline);
    });
  }

  private trapFocus(e: KeyboardEvent) {
    const focusable = Array.from(
      this.panelEl.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
    ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeEl = this.panelEl.getRootNode() instanceof ShadowRoot ? (this.panelEl.getRootNode() as ShadowRoot).activeElement : document.activeElement;
    if (e.shiftKey && activeEl === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && activeEl === last) {
      e.preventDefault();
      first.focus();
    }
  }

  open(launchToken?: string): void {
    if (launchToken) this.launchToken = launchToken;
    this.toggle(true);
  }

  private typeBubbleText(bubbleEl: HTMLElement, el: HTMLElement, text: string) {
    const cursor = document.createElement('span');
    cursor.className = 'lc-launcher-bubble-cursor';
    el.textContent = '';
    el.after(cursor);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.textContent = text;
      cursor.remove();
      this.startBubbleCycle(bubbleEl);
      return;
    }
    let i = 0;
    const tick = () => {
      i += 1;
      el.textContent = text.slice(0, i);
      if (i < text.length) {
        window.setTimeout(tick, 35 + Math.random() * 35);
      } else {
        window.setTimeout(() => cursor.remove(), 600);
        this.startBubbleCycle(bubbleEl);
      }
    };
    window.setTimeout(tick, 500);
  }

  private startBubbleCycle(bubbleEl: HTMLElement) {
    let faded = false;
    const intervalId = window.setInterval(() => {
      faded = !faded;
      bubbleEl.classList.toggle('lc-launcher-bubble-faded', faded);
    }, 30_000);
    this.cleanupFns.push(() => window.clearInterval(intervalId));
  }

  private toggle(force?: boolean) {
    const open = force ?? !this.panelEl.classList.contains('lc-open');
    this.panelEl.classList.toggle('lc-open', open);
    this.launcherEl.classList.toggle('lc-launcher-open', open);
    const isFullScreen = getComputedStyle(this.panelEl).maxWidth === 'none';
    document.body.style.overflow = open && isFullScreen ? 'hidden' : '';
    if (open) {
      const firstFocusable = this.panelEl.querySelector<HTMLElement>('input, button:not([disabled])');
      firstFocusable?.focus();
    }
    if (open && !this.started) {
      this.started = true;
      void this.start();
    } else if (open) {
      void this.resync();
    }
  }

  private async resync(): Promise<void> {
    const gen = ++this.requestGen;
    try {
      const resp = this.sessionToken
        ? await this.api.send({ sessionToken: this.sessionToken })
        : await this.api.send({ identityToken: safeGetItem(IDENTITY_STORAGE_KEY) ?? undefined, launchToken: this.launchToken ?? undefined });
      if (gen !== this.requestGen) return;
      if (resp.sessionToken === this.sessionToken && resp.stepId === this.lastStepId) return;
      this.sessionToken = resp.sessionToken;
      safeSetItem(STORAGE_KEY, resp.sessionToken);
      this.chatLogEl.innerHTML = '';
      this.clearComposer();
      this.panelEl.classList.remove('lc-welcome-mode');
      this.resultCardShown = false;
      this.resultCollapsed = false;
      this.lastResult = null;
      await this.renderTurn(resp);
    } catch (err) {
      if (gen !== this.requestGen) return;
      if (err instanceof SessionExpiredError) {
        safeRemoveItem(STORAGE_KEY);
        this.sessionToken = null;
        this.chatLogEl.innerHTML = '';
        this.clearComposer();
        this.panelEl.classList.remove('lc-welcome-mode');
        this.resultCardShown = false;
        this.resultCollapsed = false;
        this.lastResult = null;
        return this.start();
      }
    }
  }

  destroy(): void {
    document.body.style.overflow = '';
    for (const cleanup of this.cleanupFns) cleanup();
    this.cleanupFns = [];
    this.hostEl?.remove();
    this.hostEl = null;
  }

  private async start(): Promise<void> {
    const gen = ++this.requestGen;
    try {
      const resp = this.sessionToken
        ? await this.api.send({ sessionToken: this.sessionToken })
        : await this.api.send({ identityToken: safeGetItem(IDENTITY_STORAGE_KEY) ?? undefined, launchToken: this.launchToken ?? undefined });
      if (gen !== this.requestGen) return;
      this.startRetryCount = 0;
      this.sessionToken = resp.sessionToken;
      safeSetItem(STORAGE_KEY, resp.sessionToken);
      await this.renderTurn(resp);
    } catch (err) {
      if (gen !== this.requestGen) return;
      if (err instanceof SessionExpiredError) {
        if (this.startRetryCount >= 1) {
          this.renderFatalError('This session could not be restored. Please refresh the page and try again.');
          return;
        }
        this.startRetryCount++;
        safeRemoveItem(STORAGE_KEY);
        this.sessionToken = null;
        return this.start();
      }
      this.renderFatalError(describeApiError(err, 'Sorry, something went wrong on our end. Please try again in a moment.'));
    }
  }

  private scrollDown() {
    requestAnimationFrame(() => {
      this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
    });
  }

  private scrollToResultTop() {
    requestAnimationFrame(() => {
      const target = (this.chatLogEl.lastElementChild as HTMLElement | null) ?? this.resultContainerEl;
      target.scrollIntoView({ block: 'start', behavior: 'auto' });
    });
  }

  private get botAvatarHtml(): string {
    return `<img class="lc-avatar-img" src="${this.opts.apiBaseUrl}/assets/widget/launcher-avatar.png" alt="" />`;
  }

  private appendUserBubble(text: string) {
    // Exit centered welcome hero if still shown
    this.exitWelcomeMode();
    const row = document.createElement('div');
    row.className = 'lc-row lc-user';
    row.innerHTML = `<div class="lc-bubble"></div>`;
    row.querySelector('.lc-bubble')!.textContent = text;
    this.chatLogEl.appendChild(row);
    this.scrollDown();
  }

  /** Option B bot message (Figma v3): no dark box — current message shows 22px avatar + "Finfinity"
   * mint sender row above 17px crisp white text; earlier bot messages drop to muted 14px text. */
  private async appendBotBubble(html: string, hint?: string | null) {
    this.exitWelcomeMode();
    const typingRow = document.createElement('div');
    typingRow.className = 'lc-row lc-bot lc-typing-row';
    typingRow.innerHTML = `<div class="lc-typing-wrap"><div class="lc-avatar">${this.botAvatarHtml}</div><div class="lc-typing"><span></span><span></span><span></span></div></div>`;
    this.chatLogEl.appendChild(typingRow);
    this.scrollDown();
    await sleep(420);
    typingRow.remove();

    const row = document.createElement('div');
    row.className = 'lc-row lc-bot';
    row.innerHTML = `
      <div class="lc-avatar">${this.botAvatarHtml}</div>
      <div class="lc-bubble-wrap">
        <div class="lc-bubble">${html}</div>
        ${hint ? `<div class="lc-hint">${ICON.info}<span>${hint}</span></div>` : ''}
      </div>`;
    this.chatLogEl.appendChild(row);
    this.scrollDown();
  }

  private async appendLoadingThenBot(label: string, html: string, hint?: string | null) {
    this.exitWelcomeMode();
    const row = document.createElement('div');
    row.className = 'lc-row lc-bot lc-loading-bot';
    row.innerHTML = `<div class="lc-loading-row"><div class="lc-avatar">${this.botAvatarHtml}</div><div class="lc-spinner"></div><span></span></div>`;
    row.querySelector('span')!.textContent = label;
    this.chatLogEl.appendChild(row);
    this.scrollDown();
    await sleep(800);
    row.remove();
    await this.appendBotBubble(html, hint);
  }

  /** Centered v3 Welcome Hero (Figma A2) — shown on the initial 'intent' step before any chat turns. */
  private renderWelcomeHero() {
    this.panelEl.classList.add('lc-welcome-mode');
    this.chatLogEl.innerHTML = `
      <div class="lc-welcome-hero">
        <div class="lc-welcome-avatar">${this.botAvatarHtml}</div>
        <div class="lc-welcome-eyebrow">FINFINITY LOAN ASSISTANT</div>
        <h2 class="lc-welcome-title">How can I help you with your loan today?</h2>
        <p class="lc-welcome-sub">Eligibility across 24 lenders in ~2 minutes.<br>No impact on your credit score.</p>
      </div>
    `;
  }

  private exitWelcomeMode() {
    if (!this.panelEl.classList.contains('lc-welcome-mode')) return;
    this.panelEl.classList.remove('lc-welcome-mode');
    this.chatLogEl.querySelector('.lc-welcome-hero')?.remove();
  }

  private updateProgress(resp: ChatTurnResponse) {
    const pct = Math.min(100, Math.max(0, Math.round((resp.progress.stepNumber / Math.max(resp.progress.totalSteps, 1)) * 100)));
    this.progressFillEl.style.width = `${resp.done ? 100 : pct}%`;

    if (resp.done && resp.result) {
      const r = resp.result as EligibilityResultPayload;
      this.progressStepEl.textContent = 'Complete';
      if (r.selectedLenderName) {
        this.progressPctEl.textContent = 'Offer locked';
      } else if (r.product === 'Business Loan' || r.product === 'Loan Against Securities') {
        this.progressPctEl.textContent = 'Application received';
      } else if (r.eligible && r.offers?.length) {
        this.progressPctEl.textContent = `${r.offers.length} offer${r.offers.length === 1 ? '' : 's'} found`;
      } else {
        this.progressPctEl.textContent = 'Check complete';
      }
      return;
    }

    this.progressStepEl.textContent = resp.progress.label;
    this.progressPctEl.textContent = `Step ${resp.progress.stepNumber} of ${resp.progress.totalSteps}`;
  }

  private clearComposer() {
    this.composerEl.innerHTML = '';
  }

  private async renderTurn(resp: ChatTurnResponse) {
    this.lastStepId = resp.stepId;
    this.updateProgress(resp);

    if (resp.identityToken) safeSetItem(IDENTITY_STORAGE_KEY, resp.identityToken);

    if (resp.errorText) {
      this.pendingUserBubbleText = null;
      this.renderComposer(resp);

      if (resp.input.type === 'none') {
        const banner = document.createElement('div');
        banner.className = 'lc-alert-banner';
        banner.innerHTML = `${ICON.alertCircle}<span></span>`;
        banner.querySelector('span')!.textContent = resp.errorText;
        this.composerEl.appendChild(banner);

        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.className = 'lc-primary-btn';
        if (resp.errorAction === 'restart') {
          actionBtn.innerHTML = `<span>Restart chat</span><span class="lc-cta-icon">${ICON.arrowUpRightCircle}</span>`;
          actionBtn.onclick = () => this.restart();
        } else {
          actionBtn.innerHTML = `<span>Try again</span><span class="lc-cta-icon">${ICON.arrowUpRightCircle}</span>`;
          actionBtn.onclick = () => void this.sendAndRender(resp.stepId, undefined);
        }
        this.composerEl.appendChild(actionBtn);
      } else {
        const err = document.createElement('div');
        err.className = 'lc-error-text';
        err.innerHTML = `${ICON.alertCircle}<span></span>`;
        err.querySelector('span')!.textContent = resp.errorText;

        const otpBoxes = this.composerEl.querySelector<HTMLElement>('.lc-otp-boxes');
        const chatbar = this.composerEl.querySelector<HTMLElement>('.lc-chatbar');
        if (otpBoxes) {
          otpBoxes.classList.add('lc-otp-error');
          otpBoxes.insertAdjacentElement('afterend', err);
        } else if (chatbar) {
          chatbar.classList.add('lc-chatbar-error');
          chatbar.insertAdjacentElement('afterend', err);
        } else {
          this.composerEl.appendChild(err);
        }
      }

      this.scrollDown();
      return;
    }

    if (this.pendingUserBubbleText) {
      this.appendUserBubble(this.pendingUserBubbleText);
      this.pendingUserBubbleText = null;
    }

    // Centered Welcome screen (Figma A2) for fresh initial 'intent' step
    const isFreshWelcome =
      resp.stepId === 'intent' &&
      resp.input.type === 'choice' &&
      !resp.done &&
      this.chatLogEl.children.length === 0;

    if (isFreshWelcome) {
      this.renderWelcomeHero();
      this.renderComposer(resp);
      void this.profilePanel.refresh();
      return;
    }

    if (resp.recapMessage) {
      await this.appendBotBubble(resp.recapMessage);
    }

    if (resp.botMessage) {
      if (resp.loading && !resp.done) {
        await this.appendLoadingThenBot(LOADING_LABEL[resp.stepId] ?? 'One moment…', resp.botMessage, resp.hint);
      } else {
        await this.appendBotBubble(resp.botMessage, resp.hint);
      }
    }

    if (resp.done) {
      const isFirstResultRender = resp.done && Boolean(resp.result) && !this.resultCardShown;
      if (isFirstResultRender) {
        this.clearComposer();
        this.resultContainerEl = document.createElement('div');
        this.composerEl.appendChild(this.resultContainerEl);
        this.panOfferOffered = resp.panOffer ?? false;
        this.panOfferNeedsMobile = resp.panOfferNeedsMobile ?? false;
        this.renderResultInto(resp.result);
        this.resultCardShown = true;
      } else if (resp.stepId === 'result' && resp.statusCheck && !this.statusActionsShown) {
        this.renderStatusActions();
        this.statusActionsShown = true;
      }
      void this.profilePanel.refresh();
      if (isFirstResultRender) {
        this.scrollToResultTop();
      } else {
        this.scrollDown();
      }
      return;
    }

    this.renderComposer(resp);
    this.scrollDown();

    if (resp.input.type === 'none') {
      await sleep(300);
      void this.sendAndRender(resp.stepId, undefined);
    } else {
      void this.profilePanel.refresh();
    }
  }

  private renderResultInto(result: unknown) {
    this.lastResult = result as EligibilityResultPayload;
    this.resultContainerEl.innerHTML = renderResultCard(this.lastResult, this.opts.apiBaseUrl);
    const restartBtn = this.resultContainerEl.querySelector<HTMLButtonElement>('#lc-btn-restart');
    if (restartBtn) restartBtn.onclick = () => this.restart();
    const expertLink = this.resultContainerEl.querySelector<HTMLButtonElement>('#lc-expert-link');
    if (expertLink) {
      expertLink.onclick = () => {
        const rmEl = this.resultContainerEl.querySelector<HTMLElement>('#lc-rm-card');
        if (!rmEl) return;
        rmEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        rmEl.classList.add('lc-rm-highlight');
        window.setTimeout(() => rmEl.classList.remove('lc-rm-highlight'), 1400);
      };
    }
    this.wireResultMinimize();
    this.wireLenderToggles();
    this.wireGoldSubmitCard();
    this.wireSelectOfferButtons();
    this.renderPanOffer();
  }

  private wireSelectOfferButtons() {
    this.resultContainerEl.querySelectorAll<HTMLButtonElement>('[data-select-offer]').forEach((btn) => {
      const lenderName = btn.dataset.selectOffer!;
      const plCard = btn.closest<HTMLElement>('[data-pl-lender-card]');
      btn.onclick = async (e) => {
        e.stopPropagation();
        const slot = btn.closest<HTMLElement>('[data-select-offer-slot]');
        btn.disabled = true;
        btn.textContent = 'Selecting…';
        let result: Awaited<ReturnType<ChatApi['selectOffer']>>;
        try {
          result = await this.api.selectOffer(this.sessionToken!, lenderName);
        } catch (err) {
          if (slot) slot.innerHTML = `<div class="lc-gold-submit-confirmed">${describeApiError(err, "Couldn't select this offer right now — please try again shortly.")}</div>`;
          return;
        }
        if (!slot) return;
        if (result.ok) {
          void this.profilePanel.refresh();
          this.progressPctEl.textContent = 'Offer locked';
          const rmName = this.resultContainerEl.querySelector('#lc-rm-card .lc-rm-name')?.textContent?.split('·')[0]?.trim();
          const matchedOffer = this.lastResult?.offers?.find((o) => o.name === lenderName);
          const highestEl =
            this.resultContainerEl.querySelector<HTMLElement>('#lc-pl-highest-eligibility') ??
            this.resultContainerEl.querySelector<HTMLElement>('#lc-highest-eligibility');
          const expertLink = this.resultContainerEl.querySelector<HTMLElement>('#lc-expert-link');
          if (highestEl) highestEl.style.display = 'none';
          if (expertLink) expertLink.style.display = 'none';

          if (plCard) {
            plCard.parentElement?.querySelectorAll<HTMLElement>('[data-pl-lender-card]').forEach((card) => {
              if (card !== plCard) card.style.display = 'none';
            });
            plCard.outerHTML = lenderThankYouHtml(lenderName, this.opts.apiBaseUrl, rmName, matchedOffer);
          } else {
            const lenderList = this.resultContainerEl.querySelector<HTMLElement>('#lc-lender-list');
            if (lenderList) lenderList.innerHTML = lenderThankYouHtml(lenderName, this.opts.apiBaseUrl, rmName, matchedOffer);
          }
        } else {
          slot.innerHTML = `<div class="lc-gold-submit-confirmed">Couldn't select this offer right now — please try again shortly.</div>`;
        }
      };
    });
  }

  private wireGoldSubmitCard() {
    const card = this.resultContainerEl.querySelector<HTMLButtonElement>('#lc-gold-submit-card');
    if (!card) return;
    card.onclick = async () => {
      const lender = card.dataset.lender ?? 'the lender';
      const amountLakh = card.dataset.amountLakh;
      const amountText = amountLakh ? `₹${amountLakh} lakh` : 'this amount';
      const slot = this.resultContainerEl.querySelector<HTMLElement>('#lc-gold-submit-slot');
      card.disabled = true;
      let result: Awaited<ReturnType<ChatApi['goldSubmit']>>;
      try {
        result = await this.api.goldSubmit(this.sessionToken!);
      } catch (err) {
        if (slot) slot.innerHTML = `<div class="lc-gold-submit-confirmed">${describeApiError(err, "Couldn't submit this application right now — please try again shortly.")}</div>`;
        return;
      }
      if (!slot) return;
      if (result.rm) {
        const rmCard = this.resultContainerEl.querySelector<HTMLElement>('#lc-rm-card');
        const leadIdMatch = rmCard?.textContent?.match(/Lead\s+(\S+)/);
        if (rmCard) rmCard.outerHTML = rmCardHtml(result.rm, result.leadId ?? leadIdMatch?.[1]);
      }
      if (result.ok) {
        this.progressPctEl.textContent = 'Offer locked';
        slot.innerHTML = `<div class="lc-gold-submit-confirmed">${ICON.check}<span>Your application has been submitted to <strong>${lender}</strong> for ${amountText}.</span></div>`;
      } else {
        slot.innerHTML = `<div class="lc-gold-submit-confirmed">${result.message ?? "Couldn't submit this application right now — please try again shortly."}</div>`;
      }
    };
  }

  private wireLenderToggles() {
    this.resultContainerEl.querySelectorAll<HTMLElement>('[data-lender-toggle]').forEach((row) => {
      const idx = row.dataset.lenderToggle;
      const detail = this.resultContainerEl.querySelector<HTMLElement>(`#lc-lender-detail-${idx}`);
      if (!detail) return;
      row.onclick = () => {
        const isOpen = detail.style.display !== 'none';
        detail.style.display = isOpen ? 'none' : 'block';
        row.classList.toggle('lc-lender-row-open', !isOpen);
      };
    });
  }

  private async applyUpdatedResult(result?: unknown, messages: string[] = []) {
    for (const message of messages) {
      await this.appendBotBubble(message);
    }
    this.scrollDown();
    if (result === undefined || !this.resultCardShown) return;
    this.renderResultInto(result);
  }

  private renderPanOffer() {
    const container = this.resultContainerEl.querySelector<HTMLElement>('#lc-pan-offer');
    if (!container) return;

    if (this.panOfferResolved) {
      container.innerHTML = `<div class="lc-helper-info" style="margin-top:8px">${ICON.info}<span>${
        this.panOfferResolved === 'shared' ? 'Thanks — an RM will reach out shortly.' : 'You can always start a new check to share it later.'
      }</span></div>`;
      return;
    }
    if (!this.panOfferOffered) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = `<div class="lc-field-label" style="margin-top:10px">Want an RM to follow up directly?</div><div class="lc-choice-row lc-choice-column"></div>`;
    const row = container.querySelector<HTMLElement>('.lc-choice-row')!;
    const yesBtn = this.createChoiceButton(this.panOfferNeedsMobile ? 'Yes, share details' : 'Yes, share PAN');
    yesBtn.id = 'lc-pan-offer-yes';
    yesBtn.onclick = () => this.showPanOfferInput();
    const noBtn = this.createChoiceButton('No thanks');
    noBtn.id = 'lc-pan-offer-no';
    noBtn.onclick = () => void this.resolvePanOffer({ decision: 'decline' });
    row.appendChild(yesBtn);
    row.appendChild(noBtn);
  }

  private showPanOfferInput() {
    const container = this.resultContainerEl.querySelector<HTMLElement>('#lc-pan-offer')!;
    container.innerHTML = `
      ${
        this.panOfferNeedsMobile
          ? `<div class="lc-field-label" style="margin-top:12px">Your mobile number</div>
             <input class="lc-input" id="lc-pan-offer-mobile" type="text" placeholder="10-digit mobile number" maxlength="10" style="margin-bottom:8px">`
          : ''
      }
      <div class="lc-field-label" style="margin-top:12px">Your PAN</div>
      <div class="lc-chatbar">
        <input class="lc-chatbar-input" type="text" placeholder="ABCDE1234F" maxlength="10">
        <button class="lc-chatbar-send" aria-label="Send">${ICON.send}</button>
      </div>
      <div class="lc-error-text" id="lc-pan-offer-error" style="display:none"></div>
    `;
    const mobileInput = container.querySelector<HTMLInputElement>('#lc-pan-offer-mobile');
    const input = container.querySelector<HTMLInputElement>('.lc-chatbar-input')!;
    const btn = container.querySelector<HTMLButtonElement>('.lc-chatbar-send')!;
    input.addEventListener('input', () => {
      input.value = input.value.toUpperCase();
    });
    const submit = () => void this.resolvePanOffer({ pan: input.value.trim(), mobile: mobileInput?.value.trim() });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
    btn.onclick = submit;
    (mobileInput ?? input).focus();
  }

  private async resolvePanOffer(opts: { decision: 'decline' } | { pan: string; mobile?: string }) {
    let outcome: Awaited<ReturnType<ChatApi['panOffer']>>;
    try {
      outcome = await this.api.panOffer(this.sessionToken!, opts);
    } catch (err) {
      const errEl = this.resultContainerEl.querySelector<HTMLElement>('#lc-pan-offer-error');
      if (errEl) {
        errEl.textContent = describeApiError(err, 'Something went wrong — please try again.');
        errEl.style.display = 'block';
      }
      return;
    }
    if (!outcome.ok) {
      const errEl = this.resultContainerEl.querySelector<HTMLElement>('#lc-pan-offer-error');
      if (errEl) {
        errEl.textContent = outcome.error ?? 'Something went wrong — please try again.';
        errEl.style.display = 'block';
      }
      return;
    }
    this.panOfferResolved = 'pan' in opts ? 'shared' : 'declined';
    if (outcome.resultPayload) void this.applyUpdatedResult(outcome.resultPayload);
    else this.renderPanOffer();
  }

  private renderComposer(resp: ChatTurnResponse) {
    this.clearComposer();
    const input = resp.input;
    switch (input.type) {
      case 'mobile':
        this.renderChatBar(resp.stepId, {
          type: 'text',
          maxLength: 10,
          placeholder: '10-digit mobile number…',
          isReady: (v) => v.replace(/\D/g, '').length === 10,
        });
        break;
      case 'pan':
        this.renderChatBar(resp.stepId, {
          type: 'text',
          maxLength: 10,
          placeholder: 'Type your PAN, e.g. ABCDE1234F…',
          uppercase: true,
          isReady: (v) => v.trim().length === 10,
        });
        break;
      case 'number':
        this.renderChatBar(resp.stepId, {
          type: 'text',
          placeholder: input.placeholder ? `Type ${input.placeholder}…` : 'Type your answer…',
          quickChips: resp.stepId === 'income' || resp.stepId === 'plIncome' ? INCOME_QUICK_CHIPS : undefined,
        });
        break;
      case 'text':
        this.renderChatBar(resp.stepId, {
          type: 'text',
          placeholder: input.placeholder ? `Type ${input.placeholder}…` : 'Type your answer…',
          maxLength: input.maxLength,
        });
        break;
      case 'otp':
        this.renderOtpComposer(resp.stepId, input.length);
        break;
      case 'choice':
        this.renderChoiceComposer(resp.stepId, input.options, input.layout);
        break;
      case 'typeahead':
        this.renderTypeaheadComposer(resp.stepId, input.searchKey, input.placeholder);
        break;
      case 'date':
        this.renderDateComposer(resp.stepId, input.max);
        break;
      case 'none':
        break;
    }
  }

  private renderChatBar(
    stepId: string,
    opts: {
      type: string;
      placeholder?: string;
      maxLength?: number;
      inputMode?: string;
      uppercase?: boolean;
      max?: string;
      isReady?: (value: string) => boolean;
      quickChips?: Array<{ label: string; value: string }>;
    },
  ) {
    if (opts.quickChips?.length) {
      const chipsRow = document.createElement('div');
      chipsRow.className = 'lc-quick-chips';
      for (const chip of opts.quickChips) {
        const chipBtn = document.createElement('button');
        chipBtn.type = 'button';
        chipBtn.className = 'lc-quick-chip';
        chipBtn.textContent = chip.label;
        chipBtn.onclick = () => this.submitUserValue(stepId, chip.value, chip.label);
        chipsRow.appendChild(chipBtn);
      }
      this.composerEl.appendChild(chipsRow);
    }

    const wrap = document.createElement('div');
    wrap.className = 'lc-chatbar';

    const input = document.createElement('input');
    input.className = 'lc-chatbar-input';
    input.type = opts.type;
    if (opts.placeholder) input.placeholder = opts.placeholder;
    if (opts.maxLength) input.maxLength = opts.maxLength;
    if (opts.inputMode) input.inputMode = opts.inputMode as any;
    if (opts.uppercase) input.style.textTransform = 'uppercase';
    if (opts.max) input.max = opts.max;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lc-chatbar-send';
    btn.setAttribute('aria-label', 'Send');
    btn.innerHTML = ICON.send;

    const checkReady = () => {
      const ready = opts.isReady ? opts.isReady(input.value) : input.value.trim().length > 0;
      btn.classList.toggle('lc-chatbar-send-inactive', !ready);
    };
    checkReady();

    const submit = () => {
      if (!input.value.trim()) return;
      this.submitUserValue(stepId, input.value, input.value);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
    input.addEventListener('input', () => {
      if (opts.uppercase) input.value = input.value.toUpperCase();
      wrap.classList.remove('lc-chatbar-error');
      this.composerEl.querySelector('.lc-error-text')?.remove();
      checkReady();
    });
    btn.onclick = submit;

    wrap.appendChild(input);
    wrap.appendChild(btn);
    this.composerEl.appendChild(wrap);
    input.focus();
  }

  private createChoiceButton(label: string, variant: 'default' | 'cta' = 'default'): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (variant === 'cta') {
      btn.className = 'lc-primary-btn lc-cta-choice';
      btn.innerHTML = `<span class="lc-choice-btn-label"></span><span class="lc-cta-icon">${ICON.arrowUpRightCircle}</span>`;
      btn.querySelector<HTMLElement>('.lc-choice-btn-label')!.textContent = label;
      return btn;
    }
    btn.className = 'lc-choice-btn';
    btn.innerHTML = `<span class="lc-choice-btn-left"><span class="lc-choice-btn-icon">${ICON.shieldCheck}</span><span class="lc-choice-btn-label"></span></span><span class="lc-choice-btn-chevron">${ICON.chevronRight}</span>`;
    btn.querySelector<HTMLElement>('.lc-choice-btn-label')!.textContent = label;
    return btn;
  }

  private renderChoiceComposer(stepId: string, options: string[], layout: 'row' | 'column') {
    // 1. Welcome screen centered pills (Figma A2)
    if (stepId === 'intent' && this.panelEl.classList.contains('lc-welcome-mode')) {
      const wrap = document.createElement('div');
      wrap.className = 'lc-welcome-options';
      options.forEach((option, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isPrimary = idx === 0 || option === CHECK_ELIGIBILITY;
        btn.className = isPrimary ? 'lc-welcome-pill lc-welcome-pill-primary' : 'lc-welcome-pill';
        btn.innerHTML = `<span class="lc-welcome-pill-icon">${welcomeIconForOption(option)}</span><span class="lc-welcome-pill-label"></span>`;
        btn.querySelector<HTMLElement>('.lc-welcome-pill-label')!.textContent = option;
        btn.onclick = () => this.submitUserValue(stepId, option, option);
        wrap.appendChild(btn);
      });
      this.composerEl.appendChild(wrap);
      return;
    }

    // 2. Loan product selection cards with icon + subtitle (Figma B1)
    const isProductStep = options.length >= 2 && options.every((o) => Boolean(PRODUCT_META[o.toLowerCase()]));
    if (isProductStep) {
      const list = document.createElement('div');
      list.className = 'lc-product-list';
      for (const option of options) {
        const meta = PRODUCT_META[option.toLowerCase()];
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'lc-product-card';
        card.innerHTML = `
          <span class="lc-product-icon">${meta.icon}</span>
          <span class="lc-product-copy">
            <span class="lc-product-title"></span>
            <span class="lc-product-sub"></span>
          </span>
          <span class="lc-product-chevron">${ICON.chevronRight}</span>
        `;
        card.querySelector<HTMLElement>('.lc-product-title')!.textContent = option;
        card.querySelector<HTMLElement>('.lc-product-sub')!.textContent = meta.subtitle;
        card.onclick = () => this.submitUserValue(stepId, option, option);
        list.appendChild(card);
      }
      this.composerEl.appendChild(list);
      return;
    }

    // 3. Standard v3 pill choice buttons (with v3 gradient CTA for primary confirm steps)
    const isSummaryConfirm = /summary/i.test(stepId);
    const wrap = document.createElement('div');
    wrap.className = `lc-choice-row lc-choice-${layout}`;
    options.forEach((option, idx) => {
      const useCta = isSummaryConfirm && idx === 0 && /^(looks good|confirm|check|submit|proceed|continue)/i.test(option.trim());
      const btn = this.createChoiceButton(option, useCta ? 'cta' : 'default');
      btn.onclick = () => this.submitUserValue(stepId, option, option);
      wrap.appendChild(btn);
    });
    this.composerEl.appendChild(wrap);
  }

  /** Typeahead search (Figma B3) — matched company list appears above the pill search bar with
   * magnifying glass icons, bolded typed prefix, and first match highlighted. */
  private renderTypeaheadComposer(stepId: string, searchKey: string, placeholder?: string) {
    const wrap = document.createElement('div');
    wrap.className = 'lc-typeahead-wrap';

    const list = document.createElement('div');
    list.className = 'lc-typeahead-list';
    list.style.display = 'none';

    const bar = document.createElement('div');
    bar.className = 'lc-chatbar';

    const input = document.createElement('input');
    input.className = 'lc-chatbar-input';
    input.type = 'text';
    input.placeholder = placeholder ? `${placeholder}…` : 'Type to search…';

    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'lc-chatbar-send';
    sendBtn.setAttribute('aria-label', 'Select match');
    sendBtn.innerHTML = ICON.send;

    let currentMatches: string[] = [];

    const highlightMatch = (text: string, query: string): string => {
      const safeText = escapeHtml(text);
      const q = query.trim();
      if (!q) return safeText;
      const idx = text.toLowerCase().indexOf(q.toLowerCase());
      if (idx === -1) return safeText;
      return `${escapeHtml(text.slice(0, idx))}<strong>${escapeHtml(text.slice(idx, idx + q.length))}</strong>${escapeHtml(text.slice(idx + q.length))}`;
    };

    const renderList = (matches: string[], query: string) => {
      currentMatches = matches;
      list.innerHTML = '';
      matches.forEach((match, idx) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = idx === 0 ? 'lc-typeahead-item lc-typeahead-item-active' : 'lc-typeahead-item';
        item.innerHTML = `<span class="lc-typeahead-icon">${ICON.search}</span><span class="lc-typeahead-label">${highlightMatch(match, query)}</span>`;
        item.onclick = () => this.submitUserValue(stepId, match, match);
        list.appendChild(item);
      });
      const other = document.createElement('button');
      other.type = 'button';
      other.className = 'lc-typeahead-item lc-typeahead-other';
      other.innerHTML = `<span class="lc-typeahead-icon">${ICON.search}</span><span class="lc-typeahead-label">Others (not listed)</span>`;
      other.onclick = () => this.submitUserValue(stepId, 'Others', 'Others');
      list.appendChild(other);
      list.style.display = 'flex';
      this.scrollDown();
    };

    const submitTop = () => {
      if (currentMatches.length > 0) {
        this.submitUserValue(stepId, currentMatches[0], currentMatches[0]);
      } else if (input.value.trim().length >= 2) {
        this.submitUserValue(stepId, 'Others', 'Others');
      }
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitTop();
    });
    sendBtn.onclick = submitTop;

    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    input.addEventListener('input', () => {
      const query = input.value.trim();
      if (debounceTimer) clearTimeout(debounceTimer);
      if (query.length < 2) {
        currentMatches = [];
        list.style.display = 'none';
        return;
      }
      debounceTimer = setTimeout(async () => {
        try {
          const { matches } = await this.api.typeaheadSearch(searchKey, query);
          renderList(matches, query);
        } catch {
          renderList([], query);
        }
      }, 250);
    });

    bar.appendChild(input);
    bar.appendChild(sendBtn);
    wrap.appendChild(list);
    wrap.appendChild(bar);
    this.composerEl.appendChild(wrap);
    input.focus();
  }

  private renderStatusActions() {
    this.clearComposer();
    const wrap = document.createElement('div');
    wrap.className = 'lc-choice-row lc-choice-column';

    const eligibilityBtn = this.createChoiceButton('Check my eligibility', 'cta');
    eligibilityBtn.onclick = () => void this.restartWithIntent(CHECK_ELIGIBILITY);

    const statusBtn = this.createChoiceButton('Check status again');
    statusBtn.onclick = () => void this.restartWithIntent(CHECK_EXISTING_APPLICATION);

    wrap.appendChild(eligibilityBtn);
    wrap.appendChild(statusBtn);
    this.composerEl.appendChild(wrap);
  }

  private async restartWithIntent(intent: string) {
    this.requestGen++;
    this.startRetryCount = 0;
    const gen = this.requestGen;
    safeRemoveItem(STORAGE_KEY);
    this.sessionToken = null;
    this.lastResult = null;
    this.resultCardShown = false;
    this.resultCollapsed = false;
    this.panOfferOffered = false;
    this.panOfferNeedsMobile = false;
    this.panOfferResolved = null;
    this.statusActionsShown = false;
    this.panelEl.classList.remove('lc-welcome-mode');
    this.chatLogEl.innerHTML = '';
    this.clearComposer();
    try {
      const start = await this.api.send({});
      if (gen !== this.requestGen) return;
      this.sessionToken = start.sessionToken;
      safeSetItem(STORAGE_KEY, start.sessionToken);
      const answered = await this.api.send({ sessionToken: this.sessionToken, stepId: 'intent', value: intent });
      if (gen !== this.requestGen) return;
      await this.renderTurn(answered);
    } catch (err) {
      if (gen !== this.requestGen) return;
      this.renderFatalError(describeApiError(err, 'Sorry, something went wrong on our end. Please try again in a moment.'));
    }
  }

  /** Three explicit Day/Month/Year dropdowns (Figma B2) — short month names for crisp scanning
   * while submitting ISO YYYY-MM-DD and showing DD/MM/YYYY in the user pill. */
  private renderDateComposer(stepId: string, max?: string) {
    const wrap = document.createElement('div');
    const l = document.createElement('div');
    l.className = 'lc-field-label';
    l.textContent = /dob|birth/i.test(stepId) ? 'Date of birth' : 'Date (DD/MM/YYYY)';
    wrap.appendChild(l);

    const row = document.createElement('div');
    row.className = 'lc-date-row';

    const maxDate = max ? new Date(`${max}T00:00:00`) : undefined;
    const maxYear = maxDate?.getFullYear() ?? new Date().getFullYear();
    const EARLIEST_YEAR = maxYear - 150;

    const daySelect = document.createElement('select');
    daySelect.className = 'lc-date-select lc-date-select-day';
    const monthSelect = document.createElement('select');
    monthSelect.className = 'lc-date-select lc-date-select-month';
    const yearSelect = document.createElement('select');
    yearSelect.className = 'lc-date-select lc-date-select-year';

    const addPlaceholder = (select: HTMLSelectElement, text: string) => {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = text;
      opt.disabled = true;
      opt.selected = true;
      select.appendChild(opt);
    };

    addPlaceholder(daySelect, 'DD');
    addPlaceholder(monthSelect, 'MM');
    addPlaceholder(yearSelect, 'YYYY');

    for (let m = 1; m <= 12; m++) {
      const opt = document.createElement('option');
      opt.value = String(m).padStart(2, '0');
      opt.textContent = SHORT_MONTHS[m - 1];
      monthSelect.appendChild(opt);
    }
    for (let y = maxYear; y >= EARLIEST_YEAR; y--) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = String(y);
      yearSelect.appendChild(opt);
    }

    const daysInMonth = (year: number, month: number) => new Date(year, month, 0).getDate();

    const refreshDayOptions = () => {
      const previousDay = daySelect.value;
      const year = Number(yearSelect.value) || new Date().getFullYear();
      const month = Number(monthSelect.value) || 1;
      const total = daysInMonth(year, month);
      while (daySelect.options.length > 1) daySelect.remove(1);
      for (let d = 1; d <= total; d++) {
        const opt = document.createElement('option');
        opt.value = String(d).padStart(2, '0');
        opt.textContent = String(d).padStart(2, '0');
        daySelect.appendChild(opt);
      }
      if (previousDay && Number(previousDay) <= total) daySelect.value = previousDay;
    };
    refreshDayOptions();
    monthSelect.addEventListener('change', refreshDayOptions);
    yearSelect.addEventListener('change', refreshDayOptions);

    row.appendChild(daySelect);
    row.appendChild(monthSelect);
    row.appendChild(yearSelect);
    wrap.appendChild(row);

    const errorEl = document.createElement('div');
    errorEl.className = 'lc-date-error';
    errorEl.style.display = 'none';
    wrap.appendChild(errorEl);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lc-primary-btn';
    btn.disabled = true;
    btn.innerHTML = `<span>Continue</span><span class="lc-cta-icon">${ICON.arrowUpRightCircle}</span>`;

    const syncDateValid = () => {
      btn.disabled = !(daySelect.value && monthSelect.value && yearSelect.value);
      errorEl.style.display = 'none';
    };
    daySelect.addEventListener('change', syncDateValid);
    monthSelect.addEventListener('change', syncDateValid);
    yearSelect.addEventListener('change', syncDateValid);

    btn.onclick = () => {
      if (!daySelect.value || !monthSelect.value || !yearSelect.value) {
        errorEl.textContent = 'Pick a day, month, and year.';
        errorEl.style.display = 'block';
        return;
      }
      const iso = `${yearSelect.value}-${monthSelect.value}-${daySelect.value}`;
      if (maxDate && new Date(`${iso}T00:00:00`) > maxDate) {
        errorEl.textContent = "That date can't be in the future.";
        errorEl.style.display = 'block';
        return;
      }
      this.submitUserValue(stepId, iso, `${daySelect.value}/${monthSelect.value}/${yearSelect.value}`);
    };
    wrap.appendChild(btn);

    this.composerEl.appendChild(wrap);
  }

  /** OTP Composer (Figma A4) — 6 rounded dark boxes, amber clock countdown, mint-gradient Verify CTA,
   * and subtle mint Change number link below. */
  private renderOtpComposer(stepId: string, length: number) {
    const wrap = document.createElement('div');

    const boxes = document.createElement('div');
    boxes.className = 'lc-otp-boxes';
    const inputs: HTMLInputElement[] = [];

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lc-primary-btn';
    btn.disabled = true;
    btn.innerHTML = `<span>Verify OTP</span><span class="lc-cta-icon">${ICON.arrowUpRightCircle}</span>`;

    const tryAutoSubmit = () => {
      const filled = inputs.every((f) => f.value.length === 1);
      btn.disabled = !filled;
      const isUat = this.opts.apiBaseUrl.includes('uatfinfinity');
      if ((isUat || window.matchMedia('(max-width:768px)').matches) && filled) {
        const code = inputs.map((f) => f.value).join('');
        this.submitUserValue(stepId, code, '••••••', true);
      }
    };

    const clearOtpError = () => {
      boxes.classList.remove('lc-otp-error');
      this.composerEl.querySelector('.lc-error-text')?.remove();
    };

    const distributeDigits = (startIdx: number, raw: string) => {
      const digits = raw.replace(/\D/g, '').slice(0, length - startIdx);
      if (!digits) return;
      clearOtpError();
      for (let k = 0; k < digits.length; k++) {
        inputs[startIdx + k].value = digits[k];
      }
      const nextIdx = Math.min(startIdx + digits.length, length - 1);
      inputs[nextIdx].focus();
      tryAutoSubmit();
    };

    for (let i = 0; i < length; i++) {
      const inp = document.createElement('input');
      inp.className = 'lc-input lc-otp-digit';
      inp.maxLength = i === 0 ? length : 1;
      inp.inputMode = 'numeric';
      inp.autocomplete = i === 0 ? 'one-time-code' : 'off';
      inp.addEventListener('input', () => {
        const digits = inp.value.replace(/\D/g, '');
        if (digits.length > 1) {
          distributeDigits(i, digits);
          return;
        }
        inp.value = digits;
        clearOtpError();
        if (inp.value && inputs[i + 1]) inputs[i + 1].focus();
        tryAutoSubmit();
      });
      inp.addEventListener('paste', (e) => {
        const text = e.clipboardData?.getData('text') ?? '';
        const digits = text.replace(/\D/g, '');
        if (digits.length > 1) {
          e.preventDefault();
          distributeDigits(i, digits);
        }
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !inp.value && inputs[i - 1]) inputs[i - 1].focus();
        if (e.key === 'Enter' && !btn.disabled) btn.click();
      });
      inputs.push(inp);
      boxes.appendChild(inp);
    }
    wrap.appendChild(boxes);

    const RESEND_COOLDOWN_SECONDS = 30;
    const resend = document.createElement('button');
    resend.type = 'button';
    resend.className = 'lc-otp-resend';
    let cooldownTimer: ReturnType<typeof setInterval> | undefined;
    this.cleanupFns.push(() => clearInterval(cooldownTimer));

    const formatTimer = (sec: number) => `0:${String(sec).padStart(2, '0')}`;

    const startCooldown = (seconds: number) => {
      clearInterval(cooldownTimer);
      let remaining = seconds;
      resend.disabled = true;
      resend.classList.add('lc-otp-resend-waiting');
      resend.innerHTML = `${ICON.clock}<span>Resend available in ${formatTimer(remaining)}</span>`;
      cooldownTimer = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(cooldownTimer);
          resend.disabled = false;
          resend.classList.remove('lc-otp-resend-waiting');
          resend.innerHTML = `${ICON.restart}<span>Resend OTP</span>`;
          return;
        }
        resend.innerHTML = `${ICON.clock}<span>Resend available in ${formatTimer(remaining)}</span>`;
      }, 1000);
    };

    resend.onclick = async () => {
      clearInterval(cooldownTimer);
      resend.disabled = true;
      resend.classList.add('lc-otp-resend-waiting');
      resend.innerHTML = `${ICON.clock}<span>Sending new OTP…</span>`;
      try {
        const result = await this.api.resendOtp(this.sessionToken!);
        if ('ok' in result) {
          await this.appendBotBubble("I've sent you a new OTP.");
        } else {
          await this.appendBotBubble(result.message ?? "Couldn't resend the OTP right now — please try again shortly.");
        }
      } catch (err) {
        await this.appendBotBubble(describeApiError(err, "Couldn't resend the OTP right now — please try again shortly."));
      }
      startCooldown(RESEND_COOLDOWN_SECONDS);
    };
    wrap.appendChild(resend);
    startCooldown(RESEND_COOLDOWN_SECONDS);

    btn.onclick = () => {
      const code = inputs.map((i) => i.value).join('');
      this.submitUserValue(stepId, code, '••••••', true);
    };
    wrap.appendChild(btn);

    if (stepId === 'otpDedupe') {
      const editWrap = document.createElement('div');
      editWrap.className = 'lc-text-link-row';
      const editNumber = document.createElement('button');
      editNumber.type = 'button';
      editNumber.className = 'lc-text-link';
      editNumber.textContent = 'Change number';
      editNumber.onclick = () => this.restart();
      editWrap.appendChild(editNumber);
      wrap.appendChild(editWrap);
    }

    this.composerEl.appendChild(wrap);
    inputs[0].focus();
  }

  private submitUserValue(stepId: string, value: string, displayText: string, deferBubbleUntilAccepted = false) {
    if (deferBubbleUntilAccepted) {
      this.pendingUserBubbleText = displayText;
    } else {
      this.appendUserBubble(displayText);
    }
    this.clearComposer();
    void this.sendAndRender(stepId, value);
  }

  private showLoadingRow(label: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'lc-row lc-bot lc-loading-bot';
    row.innerHTML = `<div class="lc-loading-row"><div class="lc-avatar">${this.botAvatarHtml}</div><div class="lc-spinner"></div><span></span></div>`;
    row.querySelector('span')!.textContent = label;
    this.chatLogEl.appendChild(row);
    this.scrollDown();
    return row;
  }

  /** Offer-card-shaped shimmer skeleton (Figma C2) shown while eligibility is computing. */
  private showSkeletonCard(): HTMLElement {
    this.clearComposer();
    const wrap = document.createElement('div');
    wrap.className = 'lc-skeleton-wrap';
    wrap.innerHTML = `
      <div class="lc-typing-wrap" style="margin-bottom:4px">
        <div class="lc-avatar">${this.botAvatarHtml}</div>
        <div class="lc-typing"><span></span><span></span><span></span></div>
      </div>
      <div class="lc-skeleton-offer">
        <div class="lc-skeleton-circle"></div>
        <div class="lc-skeleton-lines">
          <div class="lc-skeleton-bar" style="width:68%"></div>
          <div class="lc-skeleton-bar" style="width:92%"></div>
        </div>
        <div class="lc-skeleton-pill"></div>
      </div>
      <div class="lc-skeleton-offer">
        <div class="lc-skeleton-circle"></div>
        <div class="lc-skeleton-lines">
          <div class="lc-skeleton-bar" style="width:60%"></div>
          <div class="lc-skeleton-bar" style="width:86%"></div>
        </div>
        <div class="lc-skeleton-pill"></div>
      </div>
      <div class="lc-chatbar lc-chatbar-disabled" aria-hidden="true">
        <span class="lc-chatbar-locked-text">Checking partner lenders…</span>
        <span class="lc-chatbar-send lc-chatbar-send-muted">${ICON.send}</span>
      </div>
    `;
    this.composerEl.appendChild(wrap);
    this.scrollDown();
    return wrap;
  }

  private async sendAndRender(stepId: string | undefined, value: string | undefined) {
    const isEligibilityCompute = stepId === 'profileSummary' || stepId === 'glProfileSummary';
    const loadingLabel = stepId ? NEXT_STEP_LOADING_LABEL[stepId] : undefined;
    const loadingRow = !isEligibilityCompute && loadingLabel ? this.showLoadingRow(loadingLabel) : null;
    const skeletonCard = isEligibilityCompute ? this.showSkeletonCard() : null;
    const gen = ++this.requestGen;
    try {
      const resp = await this.api.send({ sessionToken: this.sessionToken!, stepId, value });
      if (gen !== this.requestGen) return;
      loadingRow?.remove();
      skeletonCard?.remove();
      await this.renderTurn(resp);
    } catch (err) {
      if (gen !== this.requestGen) return;
      loadingRow?.remove();
      skeletonCard?.remove();
      if (err instanceof SessionExpiredError) {
        safeRemoveItem(STORAGE_KEY);
        this.sessionToken = null;
        this.chatLogEl.innerHTML = '';
        this.panelEl.classList.remove('lc-welcome-mode');
        return this.start();
      }
      this.renderFatalError(describeApiError(err, 'Sorry, something went wrong on our end. Please try again in a moment.'));
    }
  }

  private renderFatalError(message = 'Sorry, something went wrong on our end. Please try again in a moment.') {
    this.exitWelcomeMode();
    this.clearComposer();
    const banner = document.createElement('div');
    banner.className = 'lc-alert-banner';
    banner.innerHTML = `${ICON.alertCircle}<span></span>`;
    banner.querySelector('span')!.textContent = message;
    this.composerEl.appendChild(banner);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lc-primary-btn';
    btn.innerHTML = `<span>Try again</span><span class="lc-cta-icon">${ICON.arrowUpRightCircle}</span>`;
    btn.onclick = () => this.start();
    this.composerEl.appendChild(btn);
    this.scrollDown();
  }

  private showConfirmDialog(title: string, body: string, onConfirm: () => void) {
    const existing = this.panelEl.querySelector('.lc-confirm-overlay');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.className = 'lc-confirm-overlay';
    overlay.innerHTML = `
      <div class="lc-confirm-dialog" role="alertdialog" aria-modal="true">
        <h3>${title}</h3>
        <p>${body}</p>
        <div class="lc-confirm-actions">
          <button type="button" class="lc-confirm-cancel" data-confirm-cancel>Cancel</button>
          <button type="button" class="lc-confirm-ok" data-confirm-ok>Yes, start over</button>
        </div>
      </div>
    `;
    const close = () => overlay.remove();
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    overlay.querySelector('[data-confirm-cancel]')!.addEventListener('click', close);
    overlay.querySelector('[data-confirm-ok]')!.addEventListener('click', () => {
      close();
      onConfirm();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);
    this.panelEl.appendChild(overlay);
    overlay.querySelector<HTMLButtonElement>('[data-confirm-ok]')!.focus();
  }

  private restart() {
    this.requestGen++;
    this.startRetryCount = 0;
    safeRemoveItem(STORAGE_KEY);
    this.sessionToken = null;
    this.lastResult = null;
    this.resultCardShown = false;
    this.resultCollapsed = false;
    this.panOfferOffered = false;
    this.panOfferNeedsMobile = false;
    this.panOfferResolved = null;
    this.statusActionsShown = false;
    this.panelEl.classList.remove('lc-welcome-mode');
    this.chatLogEl.innerHTML = '';
    this.clearComposer();
    void this.start();
  }

  private wireResultMinimize() {
    const expanded = this.resultContainerEl.querySelector<HTMLElement>('#lc-result-expanded');
    const pill = this.resultContainerEl.querySelector<HTMLButtonElement>('#lc-result-pill');
    const minimizeBtn = this.resultContainerEl.querySelector<HTMLButtonElement>('#lc-btn-minimize');
    if (!expanded || !pill || !minimizeBtn) return;

    expanded.style.display = this.resultCollapsed ? 'none' : 'flex';
    pill.style.display = this.resultCollapsed ? 'flex' : 'none';

    minimizeBtn.onclick = () => {
      this.resultCollapsed = true;
      expanded.style.display = 'none';
      pill.style.display = 'flex';
    };
    pill.onclick = () => {
      this.resultCollapsed = false;
      pill.style.display = 'none';
      expanded.style.display = 'flex';
    };
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
