/**
 * Main Application Controller
 * Strictly 3 views: standings (Jadval), matches (Natija kiritish), profile (Profil)
 * eFootball 2026 Dark Mode Mobile UI
 */
const App = {
  currentView: 'standings',
  currentUser: null,
  isAdmin: false,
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

  async init() {
    this.initialized = true;

    try {
      window.TelegramService?.init();
    } catch (e) {
      console.warn('[App] Telegram init warning:', e);
    }

    // Remove legacy insecure URL-secret storage if any existed previously
    try {
      localStorage.removeItem('efootball_admin_secret');
    } catch (e) {}

    // Production guard: outside Telegram WebApp on non-localhost domains, show dedicated gate screen
    const inTelegram = Boolean(window.TelegramService?.isTelegram?.());
    const isLocalDev = Boolean(window.TelegramService?.isLocalDev?.());
    if (!inTelegram && !isLocalDev) {
      this.renderTelegramOnlyGate();
      return;
    }

    // 0. Restore cached user session & spectator mode
    try {
      const savedUser = localStorage.getItem('efootball_current_user');
      if (savedUser) {
        this.currentUser = JSON.parse(savedUser);
      }
      this.isAdmin = localStorage.getItem('efootball_is_admin') === '1';
      this.spectatorMode = sessionStorage.getItem('efootball_spectator') === '1';
    } catch (e) {}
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
    const targetView = urlParams.get('view');
    const targetMatchId = urlParams.get('match_id');
    const savedView = sessionStorage.getItem('efootball_active_view');

    const initialView = (targetView && ['standings', 'matches', 'profile', 'admin'].includes(targetView))
      ? targetView
      : (savedView && ['standings', 'matches', 'profile', 'admin'].includes(savedView))
        ? savedView
        : 'standings';

    // Bind visibility control and connect WebSocket in background
    this.bindVisibilityHandler();
    try {
      this.connectWebSocket();
    } catch (e) {}

    // 1. Decide whether to open app immediately or resolve payment gate first
    const canBypassGateImmediately = Boolean(
      targetView === 'admin' ||
      this.currentUser ||
      this.isAdmin ||
      this.spectatorMode
    );

    if (canBypassGateImmediately) {
      this.navigateTo(initialView);
      try {
        await this.checkUserRegistration();
      } catch (e) {}

      // If cached user is no longer registered (e.g. removed or switched account) and not admin/spectator -> show Payment Gate
      if (targetView !== 'admin' && !this.currentUser && !this.isAdmin && !this.spectatorMode) {
        this.openPaymentGate(1, false);
        return;
      }
    } else {
      // Unregistered / first-visit user: verify with backend before deciding gate vs standings
      try {
        await this.checkUserRegistration();
      } catch (e) {}

      if (this.currentUser || this.isAdmin || this.spectatorMode) {
        this.navigateTo(initialView);
      } else {
        this.openPaymentGate(1, false);
        return;
      }
    }

    // 2. If specific match requested via deep-link
    if (targetMatchId) {
      setTimeout(() => {
        if (window.MatchesView) {
          MatchesView.openMatchModal(parseInt(targetMatchId, 10));
        }
      }, 400);
    }
  },

  renderTelegramOnlyGate() {
    const nav = document.getElementById('bottomNav');
    if (nav) nav.style.display = 'none';

    const headerUserTag = document.getElementById('headerUserTag');
    if (headerUserTag) headerUserTag.innerHTML = '';

    const content = document.getElementById('mainContent');
    if (!content) return;

    content.innerHTML = `
      <section class="view-section telegram-gate-wrap">
        <div class="state-box telegram-gate-card">
          <div class="modal-icon-wrap" style="margin-bottom: 16px;">
            <svg class="i" viewBox="0 0 24 24">
              <path d="M22 2L11 13"/>
              <path d="M22 2l-7 20-4-9-9-4 20-7z"/>
            </svg>
          </div>
          <h3>Ilovani faqat Telegram bot ichidan oching</h3>
          <p>
            Xavfsizlik sababli eFootball League Mini App faqat rasmiy Telegram bot orqali ishlaydi.
            Turnir jadvali, natijalar va shaxsiy profilingizga kirish uchun Telegram ilovasidagi bot menyusidan foydalaning.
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
    if (viewName !== 'paymentGate' && window.PaymentGateView && typeof PaymentGateView.unmount === 'function') {
      PaymentGateView.unmount();
    }

    if (viewName === 'admin') {
      if (appContainer) {
        appContainer.classList.add('admin-mode');
        appContainer.classList.remove('payment-gate-mode');
      }
      if (bottomNav) bottomNav.style.display = 'none';
      if (topHeader) topHeader.style.display = 'none';
    } else if (viewName === 'paymentGate') {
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

  enterSpectatorMode() {
    this.spectatorMode = true;
    try {
      sessionStorage.setItem('efootball_spectator', '1');
    } catch (e) {}
    this.renderHeaderUser();
    this.navigateTo('standings');
  },

  openPaymentGate(initialStep = 1, forceStep = false) {
    this.navigateTo('paymentGate', { initialStep, forceStep });
  },

  navigateTo(viewName, options = {}) {
    if (!['standings', 'matches', 'profile', 'admin', 'paymentGate'].includes(viewName)) {
      viewName = 'standings';
    }
    this.currentView = viewName;
    if (viewName !== 'paymentGate') {
      try {
        sessionStorage.setItem('efootball_active_view', viewName);
      } catch (e) {}
    }

    // Toggle standard 3-tab chrome vs Admin Panel vs Payment Stepper Gate
    this.updateChrome(viewName);

    // Update bottom nav active state (.on) for standard 3 tabs
    document.querySelectorAll('#bottomNav .pill').forEach(tab => {
      tab.classList.toggle('on', tab.getAttribute('data-view') === viewName);
    });

    const content = document.getElementById('mainContent');
    if (!content) return;

    try {
      window.TelegramService?.haptic('selection');
    } catch (e) {}

    try {
      if (viewName === 'standings' && window.StandingsView) {
        StandingsView.render(content);
      } else if (viewName === 'matches' && window.MatchesView) {
        MatchesView.render(content);
      } else if (viewName === 'profile' && window.ProfileView) {
        ProfileView.render(content);
      } else if (viewName === 'admin' && window.AdminView) {
        AdminView.render(content);
      } else if (viewName === 'paymentGate' && window.PaymentGateView) {
        PaymentGateView.render(content, options);
      }
    } catch (err) {
      console.error(`[App.navigateTo] Error rendering ${viewName}:`, err);
      content.innerHTML = `
        <div class="state-box">
          <h3 style="color: var(--loss);">Ekranni yuklashda xatolik</h3>
          <p>${this.escape(err.message || "Noma'lum xatolik")}</p>
          <button class="pill on" onclick="App.navigateTo('${viewName}')" type="button">
            Qayta urinish
          </button>
        </div>
      `;
    }
  },

  renderHeaderUser() {
    const headerUserTag = document.getElementById('headerUserTag');
    if (!headerUserTag) return;

    if (this.currentUser && this.currentUser.player_name) {
      headerUserTag.innerHTML = `
        <span class="user-status-pill">
          <span class="dot"></span>
          <span>${this.escape(this.currentUser.player_name)}</span>
        </span>
      `;
    } else if (this.isAdmin) {
      headerUserTag.innerHTML = `
        <button class="pill header-reg-btn" id="headerAdminPillBtn" onclick="App.navigateTo('admin')" type="button">
          Admin Panel
        </button>
      `;
    } else if (this.paymentStatus === 'pending') {
      headerUserTag.innerHTML = `
        <button class="pill header-pending-btn" id="headerPendingBtn" onclick="App.openPaymentGate(1, false)" type="button">
          Tekshiruvda
        </button>
      `;
    } else {
      headerUserTag.innerHTML = `
        <button class="pill header-reg-btn" id="headerJoinBtn" onclick="App.openPaymentGate(1, true)" type="button">
          Turnirga qo'shilish
        </button>
      `;
    }
  },

  async checkUserRegistration() {
    // Only request /api/participants/me when Telegram initData or Admin session token is available
    const hasAuthCreds = Boolean(
      window.TelegramService?.getInitData() ||
      localStorage.getItem('efootball_admin_token')
    );

    if (!hasAuthCreds) {
      this.currentUser = null;
      this.isAdmin = false;
      this.paymentStatus = 'none';
      this.paymentRecord = null;
      this.renderHeaderUser();
      return null;
    }

    try {
      const res = await API.getMyProfile();
      this.currentUser = res.participant || null;
      this.isAdmin = Boolean(res.isAdmin);
      this.paymentStatus = res.paymentStatus || (this.currentUser ? 'approved' : 'none');
      this.paymentRecord = res.payment || null;
      if (this.currentUser) {
        this.spectatorMode = false;
        try { sessionStorage.removeItem('efootball_spectator'); } catch (e) {}
      }
      try {
        localStorage.setItem('efootball_current_user', JSON.stringify(this.currentUser));
        localStorage.setItem('efootball_is_admin', this.isAdmin ? '1' : '0');
      } catch (e) {}
      this.renderHeaderUser();

      // Re-highlight current user row in Standings once participant_id is resolved
      if (this.currentView === 'standings' && window.StandingsView && StandingsView.currentStandings?.length) {
        StandingsView.renderRows(StandingsView.currentStandings, false);
      }
      return this.currentUser;
    } catch (e) {
      if (e.status === 401) {
        this.currentUser = null;
        this.isAdmin = false;
        this.paymentStatus = 'none';
        this.paymentRecord = null;
        try {
          localStorage.removeItem('efootball_current_user');
          localStorage.setItem('efootball_is_admin', '0');
        } catch (err) {}
        this.renderHeaderUser();
      } else {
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
        // Pause reconnect timers and close socket cleanly while backgrounded
        if (this.wsReconnectTimer) {
          clearTimeout(this.wsReconnectTimer);
          this.wsReconnectTimer = null;
        }
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
          this.wsManualClose = true;
          try { this.ws.close(); } catch (e) {}
        }
      } else if (document.visibilityState === 'visible') {
        this.wsManualClose = false;
        this.wsRetryDelay = 3000;
        if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
          this.connectWebSocket();
        }
        // Sync payment approval/rejection that may have happened while Mini App was backgrounded
        if (!this.currentUser && (this.currentView === 'paymentGate' || this.paymentStatus === 'pending')) {
          this.checkUserRegistration().then((user) => {
            if (user) {
              UI.toast("To'lovingiz tasdiqlandi! Turnirga xush kelibsiz!", 'success', 4800);
              if (this.currentView === 'paymentGate') {
                this.navigateTo('standings');
              } else if (this.currentView === 'standings' && window.StandingsView) {
                StandingsView.loadData();
              }
            } else if (this.currentView === 'paymentGate' && window.PaymentGateView) {
              PaymentGateView.loadInfo({ forceStep: false });
            }
          }).catch(() => {});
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
        } catch (e) {}
      };

      socket.onerror = () => {
        try { socket.close(); } catch (e) {}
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
    } catch (e) {}
  },

  handleWebSocketMessage(msg) {
    const t = msg?.type;
    if (t === 'payment_submitted') {
      if (this.currentView === 'admin' && window.AdminView?.loadAdminData) {
        AdminView.loadAdminData(true);
      }
      return;
    }
    if (t === 'payment_updated') {
      const wasUnregistered = !this.currentUser;
      if (wasUnregistered) {
        this.checkUserRegistration().then((user) => {
          if (user) {
            UI.toast("To'lovingiz tasdiqlandi! Turnirga xush kelibsiz!", 'success', 4800);
            if (this.currentView === 'paymentGate') {
              this.navigateTo('standings');
            } else if (this.currentView === 'standings') {
              StandingsView.loadData();
            } else if (this.currentView === 'profile') {
              ProfileView.loadProfile();
            }
          } else if (this.currentView === 'paymentGate' && window.PaymentGateView) {
            PaymentGateView.loadInfo({ forceStep: false });
          } else if (this.currentView === 'profile') {
            ProfileView.loadProfile();
          }
        }).catch(() => {});
      }
      if (this.currentView === 'admin' && window.AdminView?.loadAdminData) {
        AdminView.loadAdminData(true);
      }
      return;
    }
    if (t === 'standings_updated' || t === 'participants_updated' || t === 'league_updated' || t === 'season_completed' || t === 'new_season_started') {
      if (this.currentView === 'standings') StandingsView.loadData();
      if (this.currentView === 'profile') ProfileView.loadProfile();
      if (this.currentView === 'matches') MatchesView.loadMatches();
      if (this.currentView === 'admin' && window.AdminView?.loadAdminData) AdminView.loadAdminData(true);
    } else if (t === 'schedule_generated' || t === 'match_reset' || t === 'match_event' || t === 'round_updated' || t === 'round_advanced') {
      if (this.currentView === 'matches') MatchesView.loadMatches();
      if (this.currentView === 'standings') StandingsView.loadData();
      if (this.currentView === 'admin' && window.AdminView?.loadAdminData) AdminView.loadAdminData(true);
    }
  },

  refreshStandings() {
    try { window.TelegramService?.haptic('medium'); } catch (e) {}
    if (window.StandingsView) StandingsView.loadData();
  },

  refreshMatches() {
    try { window.TelegramService?.haptic('medium'); } catch (e) {}
    if (window.MatchesView) MatchesView.loadMatches();
  },

  showRegisterModal() {
    this.openPaymentGate(1, true);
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
