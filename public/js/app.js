/**
 * Main Application Controller
 * Strictly 3 main user tabs: standings (Jadval), matches (Natija kiritish), profile (Profil)
 * Admin Panel opens ONLY via Profil -> Admin Panel button (4 internal admin tabs)
 * Paid 3-Step Stepper Gate activates ONLY when league.paid_entry_enabled === true
 * eFootball 2026 Dark Mode Mobile UI
 */
const App = {
  VIEW_ORDER: {
    standings: 0,
    matches: 1,
    hall_of_champions: 1,
    hallOfChampions: 1,
    playoffs: 1,
    profile: 2,
    admin: 3
  },
  currentView: 'standings',
  activeLeagueCode: 'A',
  activePlayoffType: 'UCL',
  _userManuallyPickedLeague: false,
  currentUser: null,
  myPlayoffs: { ucl: false, challenge: false },
  isAdmin: false,
  _adminVerifiedByServer: false,
  playerPreviewMode: false,
  paidEntryEnabled: false,
  spectatorMode: false,
  paymentStatus: 'none',
  paymentRecord: null,
  initialized: false,
  ws: null,
  wsRetryDelay: 3000,
  wsMaxDelay: 30000,
  wsReconnectTimer: null,
  wsManualClose: false,
  _visibilityBound: false,
  _errorTelemetryBound: false,
  _errorRecentMap: {},
  _errorWindowTimestamps: [],
  _subGateActive: false,
  _lastSubStatus: null,
  _pendingBoot: null,
  _prefetchScheduled: false,
  _hasRenderedView: false,

  async init() {
    this.initialized = true;
    this.bindGlobalErrorTelemetry();

    try {
      window.TelegramService?.init();
    } catch (e) {
      console.warn('[App] Telegram init warning:', e);
    }

    // Initialize i18n dictionaries (uz default, pt-BR supported)
    try {
      if (window.I18n) {
        await I18n.init();
      }
    } catch (e) { }

    // Remove legacy insecure URL-secret if any existed previously
    try {
      localStorage.removeItem('efootball_admin_secret');
      this.spectatorMode = sessionStorage.getItem('efootball_spectator') === '1';
      const savedCode = sessionStorage.getItem('efootball_league_code');
      if (savedCode && ['A', 'B', 'C', 'D'].includes(savedCode)) {
        this.activeLeagueCode = savedCode;
      }
    } catch (e) { }

    // Production guard: outside Telegram WebApp on non-localhost domains, show dedicated gate screen
    const inTelegram = Boolean(window.TelegramService?.isTelegram?.());
    const isLocalDev = Boolean(window.TelegramService?.isLocalDev?.());
    if (!inTelegram && !isLocalDev) {
      this.renderTelegramOnlyGate();
      return;
    }

    // 0. Restore cached user session immediately (no flickering)
    try {
      const savedUser = localStorage.getItem('efootball_current_user');
      if (savedUser) {
        this.currentUser = JSON.parse(savedUser);
        if (this.currentUser?.league_code && ['A', 'B', 'C', 'D'].includes(this.currentUser.league_code)) {
          this.activeLeagueCode = this.currentUser.league_code;
        }
      }
      const savedPlayoffs = localStorage.getItem('efootball_my_playoffs');
      if (savedPlayoffs) {
        const parsedP = JSON.parse(savedPlayoffs);
        this.myPlayoffs = { ucl: Boolean(parsedP?.ucl), challenge: Boolean(parsedP?.challenge) };
      }
      this.isAdmin = localStorage.getItem('efootball_is_admin') === '1';
    } catch (e) { }
    this.renderHeaderUser();

    // Setup navigation tabs (Strictly 3 tabs)
    document.querySelectorAll('#bottomNav .pill').forEach(tab => {
      tab.addEventListener('click', () => {
        const view = tab.getAttribute('data-view');
        if (view) this.navigateTo(view);
      });
    });

    // Check URL parameters and saved session view (NO ?secret= / ?key= persistence!)
    const urlParams = new URLSearchParams(window.location.search);
    const targetTab = (urlParams.get('tab') || '').trim().toLowerCase();
    const targetView = (urlParams.get('view') || '').trim().toLowerCase();
    const targetMatchId = urlParams.get('match_id');
    const savedView = sessionStorage.getItem('efootball_active_view');

    const requestedParam = targetTab || targetView;
    const requestedAdmin = requestedParam === 'admin';

    // If reloading while Player Preview Mode was active, verify true admin status first
    // via /api/admin/auth/check (which ignores x-preview-player) before fetching /me
    let savedPreview = false;
    try { savedPreview = !requestedAdmin && sessionStorage.getItem('efootball_player_preview') === '1'; } catch (e) { }
    if (savedPreview && window.API?.checkAdminAuth) {
      try {
        const authRes = await API.checkAdminAuth();
        if (authRes && (authRes.isAdmin === true || authRes.authenticated === true)) {
          this.isAdmin = true;
          this._adminVerifiedByServer = true;
          this.playerPreviewMode = true;
          try { localStorage.setItem('efootball_is_admin', '1'); } catch (e) { }
        } else {
          this.playerPreviewMode = false;
          try { sessionStorage.removeItem('efootball_player_preview'); } catch (e) { }
        }
      } catch (e) {
        this.playerPreviewMode = false;
        try { sessionStorage.removeItem('efootball_player_preview'); } catch (e) { }
      }
    }

    // 1. Check registration + user's own league + paid_entry_enabled + authoritative backend isAdmin
    try {
      await this.checkUserRegistration();
    } catch (e) { }

    // 2. Resolve initial view strictly AFTER backend admin verification
    let canOpenAdmin = Boolean(this._adminVerifiedByServer);

    // Double-check via /api/admin/auth/check if deep-linked to ?tab=admin and not yet verified
    if (requestedAdmin && !canOpenAdmin && window.API?.checkAdminAuth) {
      try {
        const authRes = await API.checkAdminAuth();
        if (authRes && (authRes.isAdmin === true || authRes.authenticated === true)) {
          this.isAdmin = true;
          this._adminVerifiedByServer = true;
          canOpenAdmin = true;
          try { localStorage.setItem('efootball_is_admin', '1'); } catch (e) { }
        }
      } catch (e) {
        canOpenAdmin = false;
      }
    }

    let initialView = 'standings';
    if (requestedAdmin) {
      // Admin opens Bento Admin Panel directly; non-admin silently lands on normal home screen
      initialView = canOpenAdmin ? 'admin' : 'standings';
      if (canOpenAdmin) {
        this.playerPreviewMode = false;
        try { sessionStorage.removeItem('efootball_player_preview'); } catch (e) { }
      } else {
        try {
          if (savedView === 'admin') sessionStorage.removeItem('efootball_active_view');
        } catch (e) { }
      }
    } else {
      if (!canOpenAdmin) {
        this.playerPreviewMode = false;
        try { sessionStorage.removeItem('efootball_player_preview'); } catch (e) { }
      }

      if (requestedParam && ['standings', 'matches', 'profile'].includes(requestedParam)) {
        initialView = requestedParam;
      } else if (savedView && ['standings', 'matches', 'profile'].includes(savedView)) {
        initialView = savedView;
      } else if (savedView === 'admin' && canOpenAdmin && !this.playerPreviewMode) {
        initialView = 'admin';
      }
    }

    if (this.playerPreviewMode) {
      this.renderPlayerPreviewBanner();
    } else {
      this.removePlayerPreviewBanner();
    }

    // 2.5 Mandatory Subscription Check (Official Channel + Group) — Admins bypass automatically
    if (!canOpenAdmin && window.API?.getSubscriptionStatus && window.SubscriptionGate) {
      try {
        const sub = await API.getSubscriptionStatus(false);
        this._lastSubStatus = sub;
        if (sub && sub.enabled && !sub.subscribed) {
          this._subGateActive = true;
          this._pendingBoot = { initialView, targetMatchId };
          SubscriptionGate.render(document.getElementById('mainContent'), sub);
          return;
        }
      } catch (e) {
        // Non-blocking fallback on transient network error
      }
    }

    this._pendingBoot = { initialView, targetMatchId };
    this.finishPostSubscriptionBoot();
  },

  finishPostSubscriptionBoot() {
    const boot = this._pendingBoot || { initialView: 'standings', targetMatchId: null };
    const { initialView, targetMatchId } = boot;
    this._subGateActive = false;

    // 3. Decide whether to show Paid Entry 3-Step Stepper or open main view directly
    if (
      this.paidEntryEnabled &&
      !this.currentUser &&
      !this.isEffectiveAdmin() &&
      !this.spectatorMode &&
      initialView !== 'admin' &&
      window.PaymentGateView
    ) {
      this.openPaymentGate(1, false);
    } else {
      this.navigateTo(initialView);
    }

    // 4. Bind visibility control and connect WebSocket in background
    this.bindVisibilityHandler();
    try {
      this.connectWebSocket();
    } catch (e) { }

    // 5. If specific match requested via deep-link
    if (targetMatchId) {
      setTimeout(() => {
        if (window.MatchesView) {
          MatchesView.openMatchModal(parseInt(targetMatchId, 10));
        }
      }, 400);
    }

    // 6. Schedule gentle sequential background prefetch 2000ms after initial load (Save-Data aware)
    this.scheduleCorePrefetch();

    // 7. Check for any unseen ChL / Challenge Champion Celebration Ceremony
    setTimeout(() => {
      window.Celebration?.checkPending?.(true);
    }, 550);
  },

  scheduleCorePrefetch() {
    if (this._prefetchScheduled) return;
    this._prefetchScheduled = true;

    setTimeout(() => {
      if (navigator.connection && navigator.connection.saveData === true) {
        return;
      }
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => this.prefetchCoreViews(), { timeout: 2000 });
      } else {
        this.prefetchCoreViews();
      }
    }, 2000);
  },

  async prefetchCoreViews() {
    if (!window.API) return;
    if (navigator.connection && navigator.connection.saveData === true) return;

    const code = this.activeLeagueCode || this.getOwnLeagueCode() || 'A';
    const silentOpts = { silent: true };

    // Sequential lightweight prefetch ONLY for the 2 most-used tabs (Matches -> 800ms -> Profile)
    try {
      if (!API.getCachedMatches(code)) {
        await API.getLeagueMatches(code, {}, silentOpts).catch(() => {});
      }
    } catch (e) {}

    await new Promise((r) => setTimeout(r, 800));
    if (document.visibilityState === 'hidden') return;

    try {
      if (!API.getCachedProfile()) {
        await API.getMyProfile(null, silentOpts).catch(() => {});
      }
    } catch (e) {}
  },

  isRealAdmin() {
    return Boolean(this.isAdmin);
  },

  isEffectiveAdmin() {
    return Boolean(this.isAdmin && !this.playerPreviewMode);
  },

  async refreshAll(targetView = null) {
    window.API?.invalidateCache();
    try {
      await this.checkUserRegistration();
    } catch (e) { }
    if (this.playerPreviewMode) {
      this.renderPlayerPreviewBanner();
    } else {
      this.removePlayerPreviewBanner();
    }
    this.renderHeaderUser();
    const view = targetView || this.currentView || 'standings';
    this.navigateTo(view, { force: true });
  },

  async enterPlayerPreview() {
    if (!this.isRealAdmin()) return;
    this.playerPreviewMode = true;
    this._userManuallyPickedLeague = false;
    try {
      sessionStorage.setItem('efootball_player_preview', '1');
    } catch (e) { }
    this.renderPlayerPreviewBanner();
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    await this.refreshAll('standings');
    if (window.UI) {
      UI.toast("O'yinchi ko'rinishiga o'tildi", 'info', 2200);
    }
  },

  async exitPlayerPreview() {
    this.playerPreviewMode = false;
    try {
      sessionStorage.removeItem('efootball_player_preview');
    } catch (e) { }
    this.removePlayerPreviewBanner();
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    await this.refreshAll('admin');
  },

  renderPlayerPreviewBanner() {
    if (!this.playerPreviewMode || !this.isRealAdmin()) {
      this.removePlayerPreviewBanner();
      return;
    }
    let bar = document.getElementById('adminPlayerPreviewBanner');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'adminPlayerPreviewBanner';
      bar.className = 'player-preview-banner';
      bar.innerHTML = `
        <div class="player-preview-banner-left">
          ${window.UI ? UI.icon('eye', 15) : ''}
          <span>O'yinchi ko'rinishi</span>
        </div>
        <button type="button" class="player-preview-exit-btn" onclick="App.exitPlayerPreview()">
          ${window.UI ? UI.icon('settings', 13) : ''}
          <span>Adminga qaytish</span>
        </button>
      `;
      document.body.prepend(bar);
    }
    document.body.classList.add('has-preview-banner');
  },

  removePlayerPreviewBanner() {
    const bar = document.getElementById('adminPlayerPreviewBanner');
    if (bar) bar.remove();
    document.body.classList.remove('has-preview-banner');
  },

  bindGlobalErrorTelemetry() {
    if (this._errorTelemetryBound) return;
    this._errorTelemetryBound = true;

    const reportError = (rawMessage, rawStack, routeHint) => {
      try {
        const msg = String(rawMessage || '').trim();
        if (!msg) return;
        // Ignore benign browser/WebView resize noise
        if (/ResizeObserver loop|Script error\.?$/i.test(msg)) return;

        const now = Date.now();
        // Max 5 reports per 60s
        this._errorWindowTimestamps = (this._errorWindowTimestamps || []).filter(ts => now - ts < 60000);
        if (this._errorWindowTimestamps.length >= 5) return;

        // Deduplicate identical messages within 60s
        const dedupeKey = msg.slice(0, 120);
        if (this._errorRecentMap[dedupeKey] && now - this._errorRecentMap[dedupeKey] < 60000) {
          return;
        }
        this._errorRecentMap[dedupeKey] = now;
        this._errorWindowTimestamps.push(now);

        const payload = {
          route_or_view: String(routeHint || this.currentView || window.location.pathname || 'app').slice(0, 160),
          message: msg.slice(0, 500),
          stack_preview: String(rawStack || '').slice(0, 1000)
        };

        const headers = { 'Content-Type': 'application/json' };
        const initData = window.TelegramService?.getInitData?.();
        if (initData) headers['x-telegram-init-data'] = initData;

        fetch('/api/client-error', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          keepalive: true
        }).catch(() => { });
      } catch (e) { }
    };

    window.addEventListener('error', (event) => {
      const err = event?.error;
      const msg = err?.message || event?.message || 'Window runtime error';
      const loc = event?.filename ? `${event.filename}:${event.lineno || 0}:${event.colno || 0}` : '';
      const stack = err?.stack || loc;
      reportError(msg, stack, `${this.currentView || 'app'}${loc ? ' @ ' + loc : ''}`);
    });

    window.addEventListener('unhandledrejection', (event) => {
      const reason = event?.reason;
      const msg = (reason && typeof reason === 'object' && reason.message)
        ? reason.message
        : String(reason || 'Unhandled promise rejection');
      const stack = (reason && typeof reason === 'object' && reason.stack) ? reason.stack : '';
      reportError(`UnhandledRejection: ${msg}`, stack, this.currentView || 'app');
    });
  },

  setActiveLeague(code, isManual = true) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.activeLeagueCode = code;
    if (isManual) this._userManuallyPickedLeague = true;
    try {
      sessionStorage.setItem('efootball_league_code', code);
    } catch (e) { }
  },

  getOwnLeagueCode() {
    const code = this.currentUser?.league_code;
    return (code && ['A', 'B', 'C', 'D'].includes(code)) ? code : 'A';
  },

  openPlayoffs(type = 'UCL') {
    const up = String(type || 'UCL').toUpperCase();
    this.activePlayoffType = up === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    if (window.PlayoffBracketView) {
      PlayoffBracketView.openFullScreenOverlay(this.activePlayoffType);
    }
  },

  openHallOfChampions() {
    this.navigateTo('hall_of_champions');
  },

  renderTelegramOnlyGate() {
    const nav = document.getElementById('bottomNav');
    if (nav) nav.style.display = 'none';

    const headerUserTag = document.getElementById('headerUserTag');
    if (headerUserTag) headerUserTag.innerHTML = '';

    const content = document.getElementById('mainContent');
    if (!content) return;

    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    content.innerHTML = `
      <section class="view-section telegram-gate-wrap">
        <div class="state-box telegram-gate-card">
          <div class="modal-icon-wrap" style="margin-bottom: 16px;">
            <svg class="i" viewBox="0 0 24 24">
              <path d="M22 2L11 13"/>
              <path d="M22 2l-7 20-4-9-9-4 20-7z"/>
            </svg>
          </div>
          <h3>${this.escape(tr('ui.common.telegramOnlyTitle', 'Ilovani faqat Telegram bot ichidan oching'))}</h3>
          <p>
            ${this.escape(tr('ui.common.telegramOnlyDesc', 'Xavfsizlik sababli eFootball League Mini App faqat rasmiy Telegram bot orqali ishlaydi.'))}
          </p>
        </div>
      </section>
    `;
  },

  updateChrome(viewName) {
    const appContainer = document.getElementById('appContainer');
    const bottomNav = document.getElementById('bottomNav');
    const topHeader = document.querySelector('.top-header');

    if (viewName !== 'admin' && window.AdminView && typeof AdminView.unmount === 'function') {
      AdminView.unmount();
    }
    if (viewName !== 'payment_gate' && window.PaymentGateView && typeof PaymentGateView.unmount === 'function') {
      PaymentGateView.unmount();
    }
    if (viewName !== 'hall_of_champions' && window.HallOfChampionsView && typeof HallOfChampionsView.unmount === 'function') {
      HallOfChampionsView.unmount();
    }

    if (viewName === 'admin') {
      // Opening Admin Panel always exits Player Preview Mode
      if (this.playerPreviewMode) {
        this.playerPreviewMode = false;
        try { sessionStorage.removeItem('efootball_player_preview'); } catch (e) { }
        this.removePlayerPreviewBanner();
      }
      if (appContainer) {
        appContainer.classList.add('admin-mode');
        appContainer.classList.remove('payment-gate-mode');
      }
      if (bottomNav) bottomNav.style.display = 'none';
      if (topHeader) topHeader.style.display = 'none';
    } else if (viewName === 'payment_gate') {
      if (appContainer) {
        appContainer.classList.add('payment-gate-mode');
        appContainer.classList.remove('admin-mode');
      }
      if (bottomNav) bottomNav.style.display = 'none';
      if (topHeader) topHeader.style.display = 'none';
    } else {
      if (appContainer) {
        appContainer.classList.remove('admin-mode');
        appContainer.classList.remove('payment-gate-mode');
      }
      if (bottomNav) bottomNav.style.display = '';
      if (topHeader) topHeader.style.display = '';
    }
  },

  openPaymentGate(initialStep = 1, forceStep = false) {
    if (!window.PaymentGateView) {
      return this.showRegisterModal();
    }
    this.currentView = 'payment_gate';
    this._hasRenderedView = false;
    this.updateChrome('payment_gate');
    const content = document.getElementById('mainContent');
    if (content) {
      PaymentGateView.render(content, { initialStep, forceStep });
    }
    try { window.WinterSnow?.onViewChange?.(); } catch (e) { }
  },

  enterSpectatorMode() {
    this.spectatorMode = true;
    try {
      sessionStorage.setItem('efootball_spectator', '1');
    } catch (e) { }
    this.renderHeaderUser();
    this.navigateTo('standings', { force: true });
  },

  navigateTo(viewName, opts = {}) {
    if (!['standings', 'matches', 'profile', 'admin', 'playoffs', 'hall_of_champions'].includes(viewName)) {
      viewName = 'standings';
    }

    // Do not flicker or re-render if user taps the already active tab
    if (!opts.force && this._hasRenderedView && this.currentView === viewName) {
      return;
    }

    const wasRendered = this._hasRenderedView;
    const prevView = this.currentView;
    if (prevView === 'payment_gate' && window.PaymentGateView?.unmount) {
      PaymentGateView.unmount();
    }
    const prevIdx = this.VIEW_ORDER[prevView] ?? 0;
    const nextIdx = this.VIEW_ORDER[viewName] ?? 0;

    this.currentView = viewName;
    this._hasRenderedView = true;
    try {
      if (viewName !== 'playoffs' && viewName !== 'hall_of_champions') {
        sessionStorage.setItem('efootball_active_view', viewName);
      }
    } catch (e) { }

    if (wasRendered) {
      try { window.UISound?.tab(); } catch (e) { }
    }

    // Toggle main 3-tab bottom nav vs dedicated Admin Panel chrome
    this.updateChrome(viewName);

    // Update bottom nav active state (.on + .active) with spring icon bounce
    const navHighlight = (viewName === 'playoffs' || viewName === 'hall_of_champions') ? 'standings' : viewName;
    document.querySelectorAll('#bottomNav .pill').forEach(tab => {
      const isAct = tab.getAttribute('data-view') === navHighlight;
      tab.classList.toggle('on', isAct);
      tab.classList.toggle('active', isAct);
    });

    const content = document.getElementById('mainContent');
    if (!content) return;

    // Directional Native Slide (240ms GPU-only translateX + opacity, zero blur)
    const enterCls = !wasRendered
      ? 'motion-view-enter'
      : (nextIdx > prevIdx
        ? 'view-enter-right'
        : (nextIdx < prevIdx ? 'view-enter-left' : 'motion-view-enter'));
    content.classList.remove('motion-view-enter', 'view-enter-right', 'view-enter-left');
    void content.offsetWidth;
    content.classList.add(enterCls);

    try {
      if (viewName === 'standings' && window.StandingsView) {
        StandingsView.render(content);
      } else if (viewName === 'playoffs' && window.PlayoffBracketView) {
        PlayoffBracketView.render(content, this.activePlayoffType);
      } else if (viewName === 'hall_of_champions' && window.HallOfChampionsView) {
        HallOfChampionsView.render(content);
      } else if (viewName === 'matches' && window.MatchesView) {
        MatchesView.render(content);
      } else if (viewName === 'profile' && window.ProfileView) {
        ProfileView.render(content);
      } else if (viewName === 'admin' && window.AdminView) {
        AdminView.render(content);
      }
      try { window.WinterSnow?.onViewChange?.(); } catch (e) { }
    } catch (err) {
      console.error(`[App.navigateTo] Error rendering ${viewName}:`, err);
      const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
      content.innerHTML = `
        <div class="state-box">
          <h3 style="color: var(--loss);">${this.escape(tr('ui.common.screenLoadError', 'Ekranni yuklashda xatolik'))}</h3>
          <p>${this.escape(err.message || tr('ui.common.unknownError', "Noma'lum xatolik"))}</p>
          <button class="pill on" onclick="App.navigateTo('${viewName}', { force: true })" type="button">
            ${this.escape(tr('ui.common.retry', 'Qayta urinish'))}
          </button>
        </div>
      `;
    }
  },

  renderHeaderUser() {
    const headerUserTag = document.getElementById('headerUserTag');
    if (!headerUserTag) return;

    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    if (this.currentUser && this.currentUser.player_name) {
      const divLabel = this.currentUser.league_code ? `${this.currentUser.league_code} • ` : '';
      headerUserTag.innerHTML = `
        <span class="user-status-pill" onclick="App.navigateTo('profile')" style="cursor:pointer;">
          <span class="dot"></span>
          <span>${this.escape(divLabel + (this.currentUser.club_name || this.currentUser.player_name))}</span>
        </span>
      `;
    } else if (this.paidEntryEnabled) {
      headerUserTag.innerHTML = `
        <button class="pill header-reg-btn" id="headerJoinBtn" onclick="App.openPaymentGate(1, true)" type="button">
          ${this.escape(tr('ui.standings.joinBannerBtn', "Turnirga qo'shilish"))}
        </button>
      `;
    } else {
      headerUserTag.innerHTML = `
        <button class="pill header-reg-btn" id="headerRegBtn" onclick="App.showRegisterModal()" type="button">
          ${this.escape(tr('ui.profile.registerBtn', "Ro'yxatdan o'tish"))}
        </button>
      `;
    }
  },

  async checkUserRegistration() {
    const hasAuthCreds = Boolean(
      window.TelegramService?.getInitData() ||
      window.TelegramService?.isLocalDev?.() ||
      localStorage.getItem('efootball_admin_token')
    );

    if (!hasAuthCreds) {
      this.currentUser = null;
      this.isAdmin = false;
      this._adminVerifiedByServer = false;
      try {
        localStorage.setItem('efootball_is_admin', '0');
        const lgs = await API.getLeagues();
        const aLg = (lgs?.leagues || []).find(l => l.code === 'A');
        if (aLg) this.paidEntryEnabled = Boolean(aLg.paid_entry_enabled);
        if (typeof lgs?.snowEnabled === 'boolean') {
          window.WinterSnow?.setGlobalEnabled?.(lgs.snowEnabled);
        }
      } catch (e) { }
      this.renderHeaderUser();
      return null;
    }

    try {
      const res = await API.getMyProfile();
      this.currentUser = res.participant || null;
      if (!this.playerPreviewMode) {
        this.isAdmin = Boolean(res.isAdmin);
        this._adminVerifiedByServer = Boolean(res.isAdmin);
      }
      if (res.myPlayoffs && typeof res.myPlayoffs === 'object') {
        this.myPlayoffs = {
          ucl: Boolean(res.myPlayoffs.ucl),
          challenge: Boolean(res.myPlayoffs.challenge)
        };
      }
      if (typeof res.paidEntryEnabled === 'boolean') {
        this.paidEntryEnabled = res.paidEntryEnabled;
      }
      if (typeof res.snowEnabled === 'boolean') {
        window.WinterSnow?.setGlobalEnabled?.(res.snowEnabled);
      }
      if (res.language && window.I18n) {
        I18n.applyServerLanguage(res.language);
      }

      // Auto-select user's own league division unless they manually switched
      if (this.currentUser?.league_code && !this._userManuallyPickedLeague) {
        this.setActiveLeague(this.currentUser.league_code, false);
      }

      try {
        localStorage.setItem('efootball_current_user', JSON.stringify(this.currentUser));
        localStorage.setItem('efootball_my_playoffs', JSON.stringify(this.myPlayoffs));
        if (!this.playerPreviewMode) {
          localStorage.setItem('efootball_is_admin', this.isAdmin ? '1' : '0');
        }
      } catch (e) { }
      this.renderHeaderUser();

      if (this.currentView === 'matches' && window.MatchesView?.refreshAllowedTabsUI) {
        MatchesView.refreshAllowedTabsUI();
      }

      if (this.currentView === 'standings' && window.StandingsView) {
        StandingsView.updateLeagueHeaderBar();
        if (StandingsView.currentStandings?.length) {
          StandingsView.renderRows(StandingsView.currentStandings, false);
        }
      }
      return this.currentUser;
    } catch (e) {
      if (e.status === 401) {
        this.currentUser = null;
        if (!this.playerPreviewMode) {
          this.isAdmin = false;
          this._adminVerifiedByServer = false;
          try {
            localStorage.setItem('efootball_is_admin', '0');
          } catch (err) { }
        }
        try {
          localStorage.removeItem('efootball_current_user');
        } catch (err) { }
        this.renderHeaderUser();
      } else {
        if (!this.playerPreviewMode) {
          this._adminVerifiedByServer = false;
        }
        console.warn('Registration check failed:', e);
      }
      return this.currentUser;
    }
  },

  bindVisibilityHandler() {
    if (this._visibilityBound) return;
    this._visibilityBound = true;

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (this.wsReconnectTimer) {
          clearTimeout(this.wsReconnectTimer);
          this.wsReconnectTimer = null;
        }
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
          this.wsManualClose = true;
          try { this.ws.close(); } catch (e) { }
        }
      } else if (document.visibilityState === 'visible') {
        this.wsManualClose = false;
        this.wsRetryDelay = 3000;
        if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
          this.connectWebSocket();
        }
        // Check unseen celebrations on app resume (15s debounced inside Celebration)
        window.Celebration?.checkPending?.(false);
      }
    });
  },

  connectWebSocket() {
    if (document.visibilityState === 'hidden') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this.wsReconnectTimer) {
      clearTimeout(this.wsReconnectTimer);
      this.wsReconnectTimer = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    try {
      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        this.wsRetryDelay = 3000;
        // Identify authenticated user on WebSocket for targeted events (e.g., championship celebration)
        try {
          const initData = window.TelegramService?.getInitData?.() || '';
          const devUser = window.TelegramService?.isLocalDev?.() ? window.TelegramService?.getUser?.() : null;
          if (initData) {
            socket.send(JSON.stringify({ type: 'auth', initData }));
          } else if (devUser?.id) {
            socket.send(JSON.stringify({ type: 'auth', devTelegramId: String(devUser.id) }));
          }
        } catch (e) {}
      };

      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          this.handleWebSocketMessage(msg);
        } catch (e) { }
      };

      socket.onerror = () => {
        try { socket.close(); } catch (e) { }
      };

      socket.onclose = () => {
        if (this.ws === socket) {
          this.ws = null;
        }
        if (this.wsManualClose || document.visibilityState === 'hidden') {
          return;
        }

        const delay = this.wsRetryDelay;
        this.wsRetryDelay = Math.min(this.wsRetryDelay * 2, this.wsMaxDelay);
        this.wsReconnectTimer = setTimeout(() => {
          this.wsReconnectTimer = null;
          this.connectWebSocket();
        }, delay);
      };
    } catch (e) { }
  },

  handleWebSocketMessage(msg) {
    const t = msg?.type;
    if (!t) return;
    // Invalidate SWR cache immediately on server push events
    window.API?.invalidateCache();
    if (t === 'celebration' && msg.payload) {
      window.Celebration?.show?.(msg.payload, { preview: false });
      return;
    }
    if (t === 'snow_updated') {
      const enabled = Boolean(msg.enabled);
      window.WinterSnow?.setGlobalEnabled?.(enabled);
      if (window.AdminView?.state) {
        AdminView.state.snowEnabled = enabled;
        const cb = document.getElementById('setWinterSnowGlobal');
        if (cb) cb.checked = enabled;
      }
      if (this.currentView === 'profile' && window.ProfileView) {
        const snowCard = document.getElementById('profileSnowCard');
        if (snowCard) snowCard.outerHTML = ProfileView.renderSnowCardHtml();
      }
      return;
    }
    if (
      t === 'standings_updated' ||
      t === 'participants_updated' ||
      t === 'league_updated' ||
      t === 'season_completed' ||
      t === 'new_season_started' ||
      t === 'payment_updated' ||
      t === 'premiere_updated'
    ) {
      if ((t === 'payment_updated' || t === 'premiere_updated') && this.currentView === 'payment_gate' && window.PaymentGateView) {
        PaymentGateView.loadInfo({ forceRefresh: true, forceStep: false });
      }
      if (t === 'premiere_updated' && document.getElementById('registerModal') && window.RegisterModal) {
        RegisterModal.loadDivisions(true);
      }
      if (this.currentView === 'standings') StandingsView.loadData();
      if (this.currentView === 'profile') ProfileView.loadProfile();
      if (this.currentView === 'matches') MatchesView.loadMatches();
      if (this.currentView === 'admin' && window.AdminView?.loadAdminData) AdminView.loadAdminData(true);
    } else if (
      t === 'schedule_generated' ||
      t === 'match_reset' ||
      t === 'match_event' ||
      t === 'round_updated' ||
      t === 'round_completed' ||
      t === 'round_advanced' ||
      t === 'cups_updated' ||
      t === 'playoffs_updated' ||
      t === 'puskas_updated' ||
      t === 'puskas_submitted' ||
      t === 'payment_submitted' ||
      t === 'postpone_submitted' ||
      t === 'postpone_updated' ||
      t === 'waitlist_updated'
    ) {
      if (t === 'playoffs_updated' && window.PlayoffBracketView?.state?.overlayOpen) {
        PlayoffBracketView.loadBracket(true);
      }
      if (this.currentView === 'matches') {
        if (window.MatchesView && (MatchesView.activeTab === 'UCL' || MatchesView.activeTab === 'CHALLENGE')) {
          MatchesView.loadPlayoffMatches(MatchesView.activeTab, true);
        } else {
          MatchesView.loadMatches();
        }
      }
      if (this.currentView === 'standings') StandingsView.loadData();
      if (this.currentView === 'admin' && window.AdminView?.loadAdminData) AdminView.loadAdminData(true);
    }
  },

  refreshStandings() {
    window.API?.invalidateCache('/standings');
    window.API?.invalidateCache('/leagues');
    try { window.TelegramService?.haptic('medium'); } catch (e) { }
    if (window.StandingsView) StandingsView.loadData();
  },

  refreshMatches() {
    window.API?.invalidateCache('/matches');
    try { window.TelegramService?.haptic('medium'); } catch (e) { }
    if (window.MatchesView) MatchesView.loadMatches();
  },

  showRegisterModal(leagueCode = null) {
    if (this.paidEntryEnabled && !this.isEffectiveAdmin() && window.PaymentGateView) {
      if (leagueCode && ['A', 'B', 'C', 'D'].includes(leagueCode)) {
        PaymentGateView.state.leagueCode = leagueCode;
      }
      this.openPaymentGate(1, true);
      return;
    }
    if (window.RegisterModal) {
      RegisterModal.show(leagueCode || this.activeLeagueCode);
    }
  },

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.App = App;

// Bootstrap on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  App.init();
});
