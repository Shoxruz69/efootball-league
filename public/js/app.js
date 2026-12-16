/**
 * Main Application Controller
 * Strictly 3 main user tabs: standings (Jadval), matches (Natija kiritish), profile (Profil)
 * Admin Panel opens ONLY via Profil -> Admin Panel button (4 internal admin tabs)
 * Paid 3-Step Stepper Gate activates ONLY when league.paid_entry_enabled === true
 * eFootball 2026 Dark Mode Mobile UI
 */
const App = {
  currentView: 'standings',
  activeLeagueCode: 'A',
  activePlayoffType: 'UCL',
  _userManuallyPickedLeague: false,
  currentUser: null,
  isAdmin: false,
  _adminVerifiedByServer: false,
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
  _subGateActive: false,
  _lastSubStatus: null,
  _pendingBoot: null,

  async init() {
    this.initialized = true;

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
    } catch (e) {}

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

    // 1. Check registration + user's own league + paid_entry_enabled + authoritative backend isAdmin
    try {
      await this.checkUserRegistration();
    } catch (e) { }

    // 2. Resolve initial view strictly AFTER backend admin verification
    const requestedParam = targetTab || targetView;
    const requestedAdmin = requestedParam === 'admin';
    let canOpenAdmin = Boolean(this._adminVerifiedByServer);

    // Double-check via /api/admin/auth/check if deep-linked to ?tab=admin and not yet verified
    if (requestedAdmin && !canOpenAdmin && window.API?.checkAdminAuth) {
      try {
        const authRes = await API.checkAdminAuth();
        if (authRes && authRes.authenticated === true) {
          this.isAdmin = true;
          this._adminVerifiedByServer = true;
          canOpenAdmin = true;
          try { localStorage.setItem('efootball_is_admin', '1'); } catch (e) {}
        }
      } catch (e) {
        canOpenAdmin = false;
      }
    }

    let initialView = 'standings';
    if (requestedAdmin) {
      // Admin opens Bento Admin Panel directly; non-admin silently lands on normal home screen
      initialView = canOpenAdmin ? 'admin' : 'standings';
      if (!canOpenAdmin) {
        try {
          if (savedView === 'admin') sessionStorage.removeItem('efootball_active_view');
        } catch (e) {}
      }
    } else if (requestedParam && ['standings', 'matches', 'profile'].includes(requestedParam)) {
      initialView = requestedParam;
    } else if (savedView && ['standings', 'matches', 'profile'].includes(savedView)) {
      initialView = savedView;
    } else if (savedView === 'admin' && canOpenAdmin) {
      initialView = 'admin';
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
      !this.isAdmin &&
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
  },

  setActiveLeague(code, isManual = true) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.activeLeagueCode = code;
    if (isManual) this._userManuallyPickedLeague = true;
    try {
      sessionStorage.setItem('efootball_league_code', code);
    } catch (e) {}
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

    if (viewName === 'admin') {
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
    this.updateChrome('payment_gate');
    const content = document.getElementById('mainContent');
    if (content) {
      PaymentGateView.render(content, { initialStep, forceStep });
    }
  },

  enterSpectatorMode() {
    this.spectatorMode = true;
    try {
      sessionStorage.setItem('efootball_spectator', '1');
    } catch (e) {}
    this.renderHeaderUser();
    this.navigateTo('standings');
  },

  navigateTo(viewName) {
    if (!['standings', 'matches', 'profile', 'admin', 'playoffs'].includes(viewName)) {
      viewName = 'standings';
    }
    this.currentView = viewName;
    try {
      if (viewName !== 'playoffs') {
        sessionStorage.setItem('efootball_active_view', viewName);
      }
    } catch (e) {}

    // Toggle main 3-tab bottom nav vs dedicated Admin Panel chrome
    this.updateChrome(viewName);

    // Update bottom nav active state (.on) for standard 3 tabs
    const navHighlight = viewName === 'playoffs' ? 'standings' : viewName;
    document.querySelectorAll('#bottomNav .pill').forEach(tab => {
      tab.classList.toggle('on', tab.getAttribute('data-view') === navHighlight);
    });

    const content = document.getElementById('mainContent');
    if (!content) return;

    try {
      window.TelegramService?.haptic('selection');
    } catch (e) { }

    try {
      if (viewName === 'standings' && window.StandingsView) {
        StandingsView.render(content);
      } else if (viewName === 'playoffs' && window.PlayoffBracketView) {
        PlayoffBracketView.render(content, this.activePlayoffType);
      } else if (viewName === 'matches' && window.MatchesView) {
        MatchesView.render(content);
      } else if (viewName === 'profile' && window.ProfileView) {
        ProfileView.render(content);
      } else if (viewName === 'admin' && window.AdminView) {
        AdminView.render(content);
      }
    } catch (err) {
      console.error(`[App.navigateTo] Error rendering ${viewName}:`, err);
      const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
      content.innerHTML = `
        <div class="state-box">
          <h3 style="color: var(--loss);">${this.escape(tr('ui.common.screenLoadError', 'Ekranni yuklashda xatolik'))}</h3>
          <p>${this.escape(err.message || tr('ui.common.unknownError', "Noma'lum xatolik"))}</p>
          <button class="pill on" onclick="App.navigateTo('${viewName}')" type="button">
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
      } catch (e) {}
      this.renderHeaderUser();
      return null;
    }

    try {
      const res = await API.getMyProfile();
      this.currentUser = res.participant || null;
      this.isAdmin = Boolean(res.isAdmin);
      this._adminVerifiedByServer = Boolean(res.isAdmin);
      if (typeof res.paidEntryEnabled === 'boolean') {
        this.paidEntryEnabled = res.paidEntryEnabled;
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
        localStorage.setItem('efootball_is_admin', this.isAdmin ? '1' : '0');
      } catch (e) { }
      this.renderHeaderUser();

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
        this.isAdmin = false;
        this._adminVerifiedByServer = false;
        try {
          localStorage.removeItem('efootball_current_user');
          localStorage.setItem('efootball_is_admin', '0');
        } catch (err) { }
        this.renderHeaderUser();
      } else {
        this._adminVerifiedByServer = false;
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
    if (
      t === 'standings_updated' ||
      t === 'participants_updated' ||
      t === 'league_updated' ||
      t === 'season_completed' ||
      t === 'new_season_started' ||
      t === 'payment_updated'
    ) {
      if (t === 'payment_updated' && this.currentView === 'payment_gate' && window.PaymentGateView) {
        PaymentGateView.loadInfo({ forceStep: false });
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
        PlayoffBracketView.loadBracket();
      }
      if (this.currentView === 'matches') MatchesView.loadMatches();
      if (this.currentView === 'standings') StandingsView.loadData();
      if (this.currentView === 'admin' && window.AdminView?.loadAdminData) AdminView.loadAdminData(true);
    }
  },

  refreshStandings() {
    try { window.TelegramService?.haptic('medium'); } catch (e) { }
    if (window.StandingsView) StandingsView.loadData();
  },

  refreshMatches() {
    try { window.TelegramService?.haptic('medium'); } catch (e) { }
    if (window.MatchesView) MatchesView.loadMatches();
  },

  showRegisterModal(leagueCode = null) {
    if (this.paidEntryEnabled && !this.isAdmin && window.PaymentGateView) {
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
