/**
 * Kengaytirilgan Dark-Mode Admin Panel (4 ta ichki tab + 4 Liga A/B/C/D boshqaruvi)
 * - Faqat Profil -> Admin Panel tugmasi orqali ochiladi (server-side API.checkAdminAuth() majburiy)
 * - 4 ta ichki pastki tab: Turlar, O'yinchilar, O'yinlar (qizil nizo+chek+so'rov badge), Sozlamalar
 * - Yuqorida doimiy "← Orqaga" tugmasi + A/B/C/D Liga switcher + 4 ta KPI karta
 * - Barcha tasdiqlash/kiritish oynalari custom dark-mode modal va UI.toast() orqali
 */
const AdminView = {
  state: {
    authorized: false,
    activeLeagueCode: 'A',
    activeTab: 'rounds', // 'rounds' | 'players' | 'matches' | 'settings'
    divisions: [],
    league: null,
    active: [],
    waitlist: [],
    standings: [],
    matches: [],
    roundsInfo: [],
    disputes: [],
    payments: [],
    pendingPaymentsCount: 0,
    postpones: [],
    pendingPostponesCount: 0,
    puskasPending: [],
    pendingPuskasCount: 0,
    cups: { ucl: null, challenge: null },
    clubs: [],
    // Draw generator state
    drawRounds: 5,
    drawShuffle: true,
    drawBalance: true,
    drawUserEdited: false,
    // Filters
    playerSearch: '',
    matchRoundFilter: 'all',
    // Kanal Posteri Generator state (Admin-only)
    posterLeague: 'A',
    posterType: 'standings', // 'standings' | 'round'
    posterRound: null,
    posterRoundsCache: {},
    rulesText: ''
  },

  async render(container) {
    if (window.App?.activeLeagueCode && ['A', 'B', 'C', 'D'].includes(App.activeLeagueCode)) {
      this.state.activeLeagueCode = App.activeLeagueCode;
    }

    container.innerHTML = `
      <section class="view-section admin-panel-shell" id="adminPanelRoot">
        <div class="admin-topbar">
          <button class="admin-back-btn" id="adminBackBtn" onclick="AdminView.exitAdmin()" type="button">
            <svg class="i" viewBox="0 0 24 24"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg>
            <span>Orqaga</span>
          </button>
          <div class="admin-topbar-meta">
            <span class="admin-topbar-badge">ADMIN PANEL</span>
            <span class="admin-topbar-league" id="adminTopLeagueName">Tekshirilmoqda...</span>
          </div>
          <button class="admin-icon-btn" onclick="AdminView.loadAdminData()" title="Yangilash" aria-label="Yangilash" type="button">
            <svg class="i" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>

        <div id="adminBodyArea">
          <div class="state-box" style="margin-top: 24px;">
            <div class="spinner"></div>
            <div class="loading-status-text" style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">
              Admin ruxsati tekshirilmoqda...
            </div>
          </div>
        </div>
      </section>
    `;

    await this.loadAdminData(false);
  },

  exitAdmin() {
    this.unmount();
    if (window.App) {
      App.navigateTo('profile');
    }
  },

  unmount() {
    const adminNav = document.getElementById('adminBottomNav');
    if (adminNav) adminNav.remove();
    [
      'adminAddPlayerModal',
      'adminEditPlayerModal',
      'adminKickModal',
      'adminMatchEditModal',
      'adminImportModal',
      'adminVipModal',
      'adminCupMatchModal'
    ].forEach(id => {
      const m = document.getElementById(id);
      if (m) m.remove();
    });
  },

  switchDivision(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.state.activeLeagueCode = code;
    this.state.drawUserEdited = false;
    this.state.matchRoundFilter = 'all';
    if (window.App) App.setActiveLeague(code);
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.loadAdminData(true);
  },

  async loadAdminData(silent = false) {
    const bodyArea = document.getElementById('adminBodyArea');
    if (!bodyArea) return;

    try {
      // 1. Strict server-side Admin Auth check every time
      const auth = await API.checkAdminAuth().catch(() => ({ isAdmin: false }));
      if (!auth || !auth.isAdmin) {
        this.state.authorized = false;
        this.unmount();
        const topName = document.getElementById('adminTopLeagueName');
        if (topName) topName.textContent = "Ruxsat yo'q";
        bodyArea.innerHTML = `
          <div class="state-box" style="margin-top: 24px; padding: 36px 20px;">
            <div class="modal-icon-wrap ui-icon-danger" style="margin-bottom: 14px;">
              <svg class="i" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10"/>
                <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>
              </svg>
            </div>
            <h3 style="color: var(--loss);">Kirish taqiqlangan</h3>
            <p>Ushbu Admin Panel faqat tasdiqlangan liga adminlari uchun mo'ljallangan.</p>
            <button class="pill on" onclick="AdminView.exitAdmin()" type="button" style="width: 100%;">
              Profilga qaytish
            </button>
          </div>
        `;
        return;
      }

      this.state.authorized = true;

      // 2. Fetch full admin overview for active division
      const overview = await API.adminGetOverview(this.state.activeLeagueCode);
      this.state.divisions = overview.divisions || [];
      this.state.league = overview.league || null;
      this.state.active = overview.active || [];
      this.state.waitlist = overview.waitlist || [];
      this.state.standings = overview.standings || [];
      this.state.matches = overview.matches || [];
      this.state.roundsInfo = overview.roundsInfo || [];
      this.state.disputes = overview.disputes || [];
      this.state.payments = overview.payments || [];
      this.state.pendingPaymentsCount = overview.pendingPaymentsCount ?? this.state.payments.filter(p => p.status === 'pending').length;
      this.state.postpones = overview.postpones || [];
      this.state.pendingPostponesCount = overview.pendingPostponesCount ?? this.state.postpones.filter(p => p.status === 'pending').length;
      this.state.puskasPending = overview.puskasPending || [];
      this.state.pendingPuskasCount = overview.pendingPuskasCount ?? this.state.puskasPending.filter(g => g.status === 'pending').length;
      this.state.cups = overview.cups || { ucl: null, challenge: null };
      this.state.clubs = overview.clubs || [];
      this.state.rulesText = overview.rules_text || overview.league?.rules || '';

      if (window.App && this.state.league) {
        if (this.state.league.code === 'A') {
          App.paidEntryEnabled = Boolean(this.state.league.paid_entry_enabled);
        }
      }

      if (!this.state.drawUserEdited) {
        const n = this.state.active.length;
        const oneCycle = n >= 2 ? (n % 2 === 0 ? n - 1 : n) : 5;
        this.state.drawRounds = Math.min(Math.max(oneCycle, 1), 30);
      }

      const code = this.state.activeLeagueCode || 'A';
      this.state.posterLeague = code;
      this.state.posterRoundsCache[code] = {
        currentRound: this.state.league?.current_round || 1,
        roundsInfo: this.state.roundsInfo || []
      };
      if (!this.state.posterRound || !this.state.roundsInfo.some(r => r.round === Number(this.state.posterRound))) {
        this.state.posterRound = this.state.league?.current_round || (this.state.roundsInfo[0]?.round || 1);
      }

      const topName = document.getElementById('adminTopLeagueName');
      if (topName) {
        topName.textContent = this.state.league
          ? `${this.state.league.code || 'A'} Liga • ${this.state.league.season || '1-Mavsum'}`
          : 'Faol liga topilmadi';
      }

      this.renderAdminBottomNav();
      this.renderDashboardBody();
    } catch (err) {
      console.error('Admin panel yuklash xatosi:', err);
      if (!silent && bodyArea) {
        bodyArea.innerHTML = `
          <div class="state-box" style="margin-top: 20px;">
            <h3 style="color: var(--loss);">Admin paneliga ulanib bo'lmadi</h3>
            <p>${this.escape(err.message || 'Server xatosi')}</p>
            <button class="pill on" onclick="AdminView.loadAdminData()" type="button">Qayta urinish</button>
          </div>
        `;
      }
    }
  },

  getPendingAlertsTotal() {
    return (this.state.disputes?.length || 0)
      + (this.state.pendingPaymentsCount || 0)
      + (this.state.pendingPostponesCount || 0)
      + (this.state.pendingPuskasCount || 0);
  },

  renderAdminBottomNav() {
    const appContainer = document.getElementById('appContainer');
    if (!appContainer) return;

    const alertsTotal = this.getPendingAlertsTotal();
    const activeTab = this.state.activeTab;

    let nav = document.getElementById('adminBottomNav');
    if (!nav) {
      nav = document.createElement('nav');
      nav.id = 'adminBottomNav';
      nav.className = 'admin-bottom-nav';
      nav.setAttribute('aria-label', 'Admin Panel navigatsiyasi');
      appContainer.appendChild(nav);
    } else {
      nav.className = 'admin-bottom-nav';
    }

    // Strictly 4 Admin Bottom Tabs: Turlar, O'yinchilar, O'yinlar, Sozlamalar
    nav.innerHTML = `
      <button class="admin-nav-btn ${activeTab === 'rounds' ? 'on' : ''}" data-admin-tab="rounds" onclick="AdminView.switchTab('rounds')" type="button">
        <svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        <span>Turlar</span>
      </button>

      <button class="admin-nav-btn ${activeTab === 'players' ? 'on' : ''}" data-admin-tab="players" onclick="AdminView.switchTab('players')" type="button">
        <svg class="i" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        <span>O'yinchilar</span>
      </button>

      <button class="admin-nav-btn ${activeTab === 'matches' ? 'on' : ''}" data-admin-tab="matches" onclick="AdminView.switchTab('matches')" type="button">
        <span class="admin-nav-icon-wrap">
          <svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8"/></svg>
          ${alertsTotal > 0 ? `<em class="admin-nav-badge" id="adminAlertsBadge">${alertsTotal}</em>` : ''}
        </span>
        <span>O'yinlar</span>
      </button>

      <button class="admin-nav-btn ${activeTab === 'settings' ? 'on' : ''}" data-admin-tab="settings" onclick="AdminView.switchTab('settings')" type="button">
        <svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>Sozlamalar</span>
      </button>
    `;
  },

  switchTab(tabName) {
    if (!['rounds', 'players', 'matches', 'settings'].includes(tabName)) return;
    this.state.activeTab = tabName;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    this.renderAdminBottomNav();
    this.renderTabContent();
  },

  renderDashboardBody() {
    const bodyArea = document.getElementById('adminBodyArea');
    if (!bodyArea) return;

    const l = this.state.league;
    const code = this.state.activeLeagueCode || 'A';
    const activeCount = this.state.active.length;
    const limit = l?.participant_limit || 14;
    const curRound = l?.current_round || 1;
    const totRounds = this.state.roundsInfo.length || l?.total_rounds || 0;
    const totalMatches = this.state.matches.length;
    const finishedMatches = this.state.matches.filter(m => m.status === 'finished').length;
    const alertsTotal = this.getPendingAlertsTotal();

    bodyArea.innerHTML = `
      <!-- 4-Division Switcher inside Admin Panel -->
      <div class="league-switcher-bar" id="adminLeagueSwitcher" style="margin-bottom: 10px;">
        ${['A', 'B', 'C', 'D'].map(c => {
          const dInfo = (this.state.divisions || []).find(d => d.code === c);
          const cnt = dInfo ? `${dInfo.active_count}` : '';
          return `
            <button
              type="button"
              class="league-tab-btn ${c === code ? 'active' : ''}"
              data-admin-div="${c}"
              onclick="AdminView.switchDivision('${c}')"
            >
              ${c} Liga${cnt !== '' ? ` <small style="opacity:0.75;">(${cnt})</small>` : ''}
            </button>
          `;
        }).join('')}
      </div>

      <!-- 4 KPI Cards -->
      <div class="admin-kpi-grid" id="adminKpiGrid">
        <div class="admin-kpi-card">
          <span class="admin-kpi-label">O'yinchi</span>
          <strong class="admin-kpi-val">${activeCount}<span>/${limit}</span></strong>
        </div>
        <div class="admin-kpi-card">
          <span class="admin-kpi-label">Joriy tur</span>
          <strong class="admin-kpi-val">${totRounds > 0 ? curRound : '—'}<span>${totRounds > 0 ? '/' + totRounds : ''}</span></strong>
        </div>
        <div class="admin-kpi-card">
          <span class="admin-kpi-label">O'yinlar</span>
          <strong class="admin-kpi-val">${finishedMatches}<span>/${totalMatches}</span></strong>
        </div>
        <div class="admin-kpi-card ${alertsTotal > 0 ? 'is-alert' : ''}" onclick="AdminView.switchTab('matches')" style="cursor: pointer;">
          <span class="admin-kpi-label">Navbat</span>
          <strong class="admin-kpi-val ${alertsTotal > 0 ? 'text-loss' : ''}">${alertsTotal}</strong>
        </div>
      </div>

      <!-- Active Tab Container -->
      <div id="adminTabPanel"></div>
    `;

    this.renderTabContent();
  },

  renderTabContent() {
    const panel = document.getElementById('adminTabPanel');
    if (!panel) return;

    if (this.state.activeTab === 'rounds') {
      this.renderRoundsTab(panel);
    } else if (this.state.activeTab === 'players') {
      this.renderPlayersTab(panel);
    } else if (this.state.activeTab === 'matches') {
      this.renderMatchesTab(panel);
    } else if (this.state.activeTab === 'settings') {
      this.renderSettingsTab(panel);
    }
  },

  // =========================================================================
  // KANAL POSTERI GENERATOR CARD (STRICTLY ADMIN-ONLY, ZERO EMOJIS)
  // =========================================================================
  renderPosterGeneratorCardHtml() {
    if (!window.App || App.isAdmin !== true) return '';

    const pLeague = this.state.posterLeague || this.state.activeLeagueCode || 'A';
    const pType = this.state.posterType || 'standings';
    const cached = this.state.posterRoundsCache[pLeague] || {
      currentRound: pLeague === this.state.activeLeagueCode ? (this.state.league?.current_round || 1) : 1,
      roundsInfo: pLeague === this.state.activeLeagueCode ? (this.state.roundsInfo || []) : []
    };
    const roundsInfo = cached.roundsInfo || [];
    const selectedRound = Number(this.state.posterRound) || cached.currentRound || (roundsInfo[0]?.round || 1);

    const roundOptionsHtml = roundsInfo.length > 0
      ? roundsInfo.map(r => {
          const tag = r.isCurrent
            ? ' (Joriy)'
            : (r.totalMatches > 0 && r.finishedMatches >= r.totalMatches ? ' (Yakunlangan)' : '');
          return `<option value="${r.round}" ${r.round === selectedRound ? 'selected' : ''}>${r.round}-tur${tag}</option>`;
        }).join('')
      : `<option value="${selectedRound}">${selectedRound}-tur</option>`;

    return `
      <div class="admin-card poster-gen-card" id="adminPosterGeneratorCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">TELEGRAM KANAL • 1080×1350 HD</span>
            <h3 style="display:flex;align-items:center;gap:7px;">
              ${UI.icon('image', 17)}
              <span>Kanal Posteri</span>
            </h3>
          </div>
          <span class="admin-badge badge-cyan">4:5 PNG</span>
        </div>

        <div class="poster-gen-label">Liga tanlash</div>
        <div class="poster-league-pills" id="posterLeaguePills">
          ${['A', 'B', 'C', 'D'].map(c => `
            <button
              type="button"
              class="poster-league-pill ${pLeague === c ? 'active' : ''}"
              data-poster-league="${c}"
              onclick="AdminView.selectPosterLeague('${c}')"
            >
              ${c} Liga
            </button>
          `).join('')}
        </div>

        <div class="poster-gen-label" style="margin-top:12px;">Poster turi</div>
        <div class="poster-type-grid" id="posterTypeGrid">
          <button
            type="button"
            class="poster-type-btn ${pType === 'standings' ? 'active' : ''}"
            id="btnPosterTypeStandings"
            onclick="AdminView.selectPosterType('standings')"
          >
            ${UI.icon('trophy', 15)}
            <div>
              <strong>Turnir Jadvali</strong>
              <small>Barcha jamoalar, ChL va Chellenj zonalari</small>
            </div>
          </button>

          <button
            type="button"
            class="poster-type-btn ${pType === 'round' ? 'active' : ''}"
            id="btnPosterTypeRound"
            onclick="AdminView.selectPosterType('round')"
          >
            ${UI.icon('calendar-days', 15)}
            <div>
              <strong>Tur Natijalari / Taqvimi</strong>
              <small>Tanlangan tur juftliklari va hisoblari</small>
            </div>
          </button>
        </div>

        ${pType === 'round' ? `
          <div class="poster-round-select-wrap" id="posterRoundSelectWrap">
            <label class="poster-gen-label" for="posterRoundSelect" style="margin-top:12px;">Turni tanlang</label>
            <select
              id="posterRoundSelect"
              class="form-control poster-round-select"
              onchange="AdminView.selectPosterRound(this.value)"
            >
              ${roundOptionsHtml}
            </select>
          </div>
        ` : ''}

        <button
          type="button"
          class="pill on poster-create-btn"
          id="btnCreateChannelPoster"
          onclick="AdminView.triggerPosterGenerate()"
        >
          ${UI.icon('image', 16)}
          <span>Poster yaratish</span>
        </button>
      </div>
    `;
  },

  refreshPosterCardInDom() {
    const oldCard = document.getElementById('adminPosterGeneratorCard');
    if (oldCard) {
      oldCard.outerHTML = this.renderPosterGeneratorCardHtml();
    }
  },

  async selectPosterLeague(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.state.posterLeague = code;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    if (!this.state.posterRoundsCache[code]) {
      try {
        const res = await API.adminGetOverview(code);
        if (res && res.success) {
          this.state.posterRoundsCache[code] = {
            currentRound: res.league?.current_round || 1,
            roundsInfo: res.roundsInfo || []
          };
        }
      } catch (e) {}
    }

    const cached = this.state.posterRoundsCache[code];
    this.state.posterRound = cached?.currentRound || (cached?.roundsInfo?.[0]?.round || 1);
    this.refreshPosterCardInDom();
  },

  selectPosterType(type) {
    if (!['standings', 'round'].includes(type)) return;
    this.state.posterType = type;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    const pLeague = this.state.posterLeague || this.state.activeLeagueCode || 'A';
    const cached = this.state.posterRoundsCache[pLeague];
    if (type === 'round' && (!this.state.posterRound || !(cached?.roundsInfo || []).some(r => r.round === Number(this.state.posterRound)))) {
      this.state.posterRound = cached?.currentRound || (cached?.roundsInfo?.[0]?.round || 1);
    }
    this.refreshPosterCardInDom();
  },

  selectPosterRound(val) {
    const num = parseInt(val, 10);
    if (Number.isFinite(num) && num >= 1) {
      this.state.posterRound = num;
    }
  },

  async triggerPosterGenerate() {
    if (!window.App || App.isAdmin !== true) {
      UI.toast('Faqat adminlar poster yarata oladi.', 'error');
      return;
    }
    if (!window.PosterGenerator) {
      UI.toast('Poster generator moduli yuklanmadi.', 'error');
      return;
    }

    const leagueCode = this.state.posterLeague || this.state.activeLeagueCode || 'A';
    const type = this.state.posterType || 'standings';
    const roundEl = document.getElementById('posterRoundSelect');
    const roundNumber = roundEl ? parseInt(roundEl.value, 10) : (this.state.posterRound || this.state.league?.current_round || 1);

    await PosterGenerator.generateAndPreview({ leagueCode, type, roundNumber });
  },

  // =========================================================================
  // TAB 1: TURLAR (Auto-Taqvim + Rounds Management + ChL / Chellenj Generator)
  // =========================================================================
  renderRoundsTab(panel) {
    const n = this.state.active.length;
    const code = this.state.activeLeagueCode || 'A';
    const oneCycle = n >= 2 ? (n % 2 === 0 ? n - 1 : n) : 5;
    const twoCycle = Math.min(30, oneCycle * 2);
    const roundsVal = Math.min(Math.max(parseInt(this.state.drawRounds, 10) || 1, 1), 30);
    const perRound = Math.floor(n / 2);
    const totalMatchesEst = perRound * roundsVal;
    const isOdd = n >= 2 && n % 2 !== 0;

    const roundsInfo = this.state.roundsInfo || [];
    const quickChips = [
      { label: `1 davra (${oneCycle})`, val: oneCycle },
      { label: `2 davra (${twoCycle})`, val: twoCycle },
      { label: '3 tur', val: 3 },
      { label: '5 tur', val: 5 },
      { label: '10 tur', val: 10 }
    ];

    const ucl = this.state.cups?.ucl;
    const challenge = this.state.cups?.challenge;
    const posterCardHtml = (window.App && App.isAdmin === true) ? this.renderPosterGeneratorCardHtml() : '';

    panel.innerHTML = `
      ${posterCardHtml}

      <!-- Auto-Schedule Generator Card -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">AVTO-TAQVIM (BERGER) • ${code} LIGA</span>
            <h3>Turlar generatori</h3>
          </div>
        </div>

        <!-- 1 Davra (uy-safarsiz) vs 2 Davra (uy-safar) explicit mode selector -->
        <div class="admin-cycle-mode-grid" id="adminCycleModeGrid">
          <button
            type="button"
            class="admin-cycle-mode-btn ${roundsVal === oneCycle && !this.state.drawBalance ? 'active' : ''}"
            id="btnCycleMode1"
            onclick="AdminView.selectCycleMode(1, ${oneCycle})"
          >
            <strong>1 davra (uy-safarsiz)</strong>
            <small>${n >= 2 ? `${n} jamoa = ${oneCycle} tur` : 'Masalan: 10 jamoa = 9 tur'}</small>
          </button>
          <button
            type="button"
            class="admin-cycle-mode-btn ${roundsVal === twoCycle && this.state.drawBalance ? 'active' : ''}"
            id="btnCycleMode2"
            onclick="AdminView.selectCycleMode(2, ${twoCycle})"
          >
            <strong>2 davra (uy-safar)</strong>
            <small>${n >= 2 ? `${n} jamoa = ${twoCycle} tur` : 'Masalan: 14 jamoa = 26 tur'}</small>
          </button>
        </div>

        <div class="admin-stepper-row">
          <span class="admin-field-label">Turlar soni (1–30):</span>
          <div class="admin-stepper">
            <button type="button" class="admin-step-btn" onclick="AdminView.stepDrawRounds(-1)" aria-label="Kamaytirish">−</button>
            <input
              type="number"
              id="adminRoundsInput"
              class="form-control admin-step-input"
              min="1"
              max="30"
              value="${roundsVal}"
              oninput="AdminView.onDrawRoundsInput(this.value)"
            />
            <button type="button" class="admin-step-btn" onclick="AdminView.stepDrawRounds(1)" aria-label="Oshirish">+</button>
          </div>
        </div>

        <div class="admin-quick-chips">
          ${(() => {
            let matched = false;
            return quickChips.map(c => {
              const isActive = !matched && roundsVal === c.val;
              if (isActive) matched = true;
              return `<button type="button" class="admin-chip ${isActive ? 'active' : ''}" onclick="AdminView.setDrawRounds(${c.val})">${c.label}</button>`;
            }).join('');
          })()}
        </div>

        <div class="admin-switches-box">
          <label class="admin-switch-row">
            <div>
              <strong>Tasodifiy qur'a</strong>
              <small>Juftliklar tartibini tasodifiy aralashtirish</small>
            </div>
            <span class="admin-switch">
              <input type="checkbox" id="chkDrawShuffle" ${this.state.drawShuffle ? 'checked' : ''} onchange="AdminView.state.drawShuffle = this.checked" />
              <span class="admin-switch-slider"></span>
            </span>
          </label>

          <label class="admin-switch-row">
            <div>
              <strong>Uy/Safar balansi</strong>
              <small>Keyingi davralarda mezbon-mehmon almashadi</small>
            </div>
            <span class="admin-switch">
              <input type="checkbox" id="chkDrawBalance" ${this.state.drawBalance ? 'checked' : ''} onchange="AdminView.state.drawBalance = this.checked" />
              <span class="admin-switch-slider"></span>
            </span>
          </label>
        </div>

        <div class="admin-preview-banner" id="adminDrawPreview">
          ${n < 2
            ? `<span class="text-loss">${code} Ligada taqvim tuzish uchun kamida 2 ta faol o‘yinchi kerak (hozir: ${n}).</span>`
            : `<b>${n}</b> ta o‘yinchi → har turda <b>${perRound}</b> o‘yin → jami <b>${roundsVal}</b> tur / <b>${totalMatchesEst}</b> o‘yin${isOdd ? '<br><span class="admin-preview-note">Toq son: har turda 1 o‘yinchi navbat bilan dam oladi</span>' : ''}`
          }
        </div>

        <button
          type="button"
          class="pill on"
          id="btnGenerateSchedule"
          style="width: 100%;"
          ${n < 2 ? 'disabled' : ''}
          onclick="AdminView.generateCustomSchedule()"
        >
          Qur'a tashlash va taqvim tuzish
        </button>
      </div>

      <!-- Existing Rounds List -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">MAVJUD TURLAR (${code} LIGA)</span>
            <h3>Turlar boshqaruvi (${roundsInfo.length})</h3>
          </div>
          <button type="button" class="pill admin-sm-pill" onclick="AdminView.appendRound()" ${n < 2 ? 'disabled' : ''}>
            +1 Tur qo'shish
          </button>
        </div>

        ${roundsInfo.length === 0 ? `
          <div class="admin-empty-text">Hali birorta tur yaratilmagan. Yuqoridan turlar sonini tanlab taqvim tuzing.</div>
        ` : `
          <div class="admin-list-stack">
            ${roundsInfo.map(r => `
              <div class="admin-round-item ${r.isCurrent ? 'is-current' : ''}">
                <div class="admin-round-top">
                  <div class="admin-round-title">
                    <strong>${r.round}-tur</strong>
                    ${r.isCurrent ? '<span class="admin-badge badge-cyan">Faol</span>' : ''}
                    <span class="admin-badge ${r.isLocked ? 'badge-warn' : 'badge-win'}">${r.isLocked ? 'Yopiq' : 'Ochiq'}</span>
                  </div>
                  <span class="admin-round-stat">${r.finishedMatches}/${r.totalMatches} o'yin</span>
                </div>

                <div class="admin-round-actions">
                  ${r.withdrawnPending > 0 ? `
                    <button type="button" class="admin-mini-btn btn-win-outline" onclick="AdminView.settleWithdrawnRound(${r.round})" title="Chiqib ketgan jamoaga qarshi o'yinni 3:0 qilish">
                      3:0 Texnik
                    </button>
                  ` : ''}
                  ${!r.isCurrent ? `
                    <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.setCurrentRound(${r.round})">
                      Faol qilish
                    </button>
                  ` : ''}
                  <button type="button" class="admin-mini-btn" onclick="AdminView.toggleRoundLock(${r.round}, ${!r.isLocked})">
                    ${r.isLocked ? 'Ochish' : 'Yopish'}
                  </button>
                  <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.deleteRound(${r.round})" title="Turni o'chirish" aria-label="${r.round}-turni o'chirish">
                    ${UI.icon('x', 13)}
                  </button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <!-- 1-Click ChL & Challenge League Cups Card -->
      <div class="admin-card" id="adminCupsCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">YEVROKUBOKLAR (1 BOSISHDA)</span>
            <h3>ChL va Chellenj Liga</h3>
          </div>
        </div>

        <p style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;line-height:1.45;">
          Barcha faol ligalarning <b>Top 1–4</b> jamoalaridan Chempionlar Ligasi, <b>5–8-o'rin</b> jamoalaridan esa Chellenj Liga (guruh + pley-off) avtomatik yaratiladi.
        </p>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
          <button type="button" class="pill on" id="btnGenUcl" style="font-size:12px;padding:8px 10px;min-height:40px;" onclick="AdminView.generatePlayoffBracket('UCL')">
            ${UI.icon('trophy', 14)}
            <span>ChL Setka tuzish</span>
          </button>
          <button type="button" class="pill" id="btnGenChallenge" style="font-size:12px;padding:8px 10px;min-height:40px;" onclick="AdminView.generatePlayoffBracket('CHALLENGE')">
            ${UI.icon('shield', 14)}
            <span>Chellenj Setka</span>
          </button>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;">
          <button type="button" class="admin-mini-btn btn-accent" style="padding:8px;display:inline-flex;align-items:center;justify-content:center;gap:5px;" onclick="AdminView.exitToPlayoffs('UCL')">
            <span>ChL Setkani ochish</span>
            ${UI.icon('arrow-right', 13)}
          </button>
          <button type="button" class="admin-mini-btn" style="padding:8px;display:inline-flex;align-items:center;justify-content:center;gap:5px;" onclick="AdminView.exitToPlayoffs('CHALLENGE')">
            <span>Chellenj Setkani ochish</span>
            ${UI.icon('arrow-right', 13)}
          </button>
        </div>

        ${this.renderAdminCupSummary(ucl, 'Chempionlar Ligasi')}
        ${this.renderAdminCupSummary(challenge, 'Chellenj Liga')}
      </div>
    `;
  },

  renderAdminCupSummary(cup, label) {
    if (!cup) {
      return `<div class="admin-cup-box"><small>${this.escape(label)}: hali yaratilmagan</small></div>`;
    }
    const matches = cup.matches || [];
    const done = matches.filter(m => m.status === 'finished').length;
    return `
      <div class="admin-cup-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
          <div>
            <strong style="font-size:13.5px;color:#fff;">${this.escape(cup.name)}</strong>
            <div style="font-size:11px;color:var(--text-secondary);">${done}/${matches.length} o'yin yakunlangan</div>
          </div>
          <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.advanceCupPlayoffs(${cup.id})">
            Pley-off →
          </button>
        </div>
        <div class="admin-list-stack" style="max-height:180px;overflow-y:auto;">
          ${matches.slice(0, 12).map(m => `
            <div class="admin-cup-match-row" onclick="AdminView.openCupMatchModal(${m.id}, '${this.escape(cup.type)}')">
              <span class="admin-badge badge-muted">${m.stage === 'group' ? (m.group_name + '-g') : this.escape(m.stage)}</span>
              <span style="flex:1;font-size:12px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${this.escape(m.home_club_name || m.home_player_name)} vs ${this.escape(m.away_club_name || m.away_player_name)}
              </span>
              <strong style="font-size:12px;color:${m.status === 'finished' ? 'var(--win)' : 'var(--cyan)'};">
                ${m.status === 'finished' ? `${m.home_score}:${m.away_score}` : 'Kiritish'}
              </strong>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  },

  async generatePlayoffBracket(type) {
    const isChallenge = type === 'CHALLENGE';
    const title = isChallenge ? 'Chellenj Liga' : 'Chempionlar Ligasi';
    const ok = await UI.confirm(
      `A-B-C-D ligalarning ${isChallenge ? '5–8-o‘rin' : 'Top 1–4'} jamoalaridan yangi ${title} pley-off setkasi (qur'a) tuzilsinmi?`,
      { title: `${title} pley-off setkasi`, confirmText: 'Setkani tuzish' }
    );
    if (!ok) return;
    try {
      const res = await API.adminGeneratePlayoff(type);
      UI.toast(res.message || `${title} setkasi tuzildi!`, 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Setka tuzishda xatolik', 'error');
    }
  },

  exitToPlayoffs(type) {
    this.unmount();
    if (window.App) {
      App.openPlayoffs(type);
    }
  },

  async generateCup(type) {
    const title = type === 'challenge' ? 'Chellenj Liga' : 'Chempionlar Ligasi';
    const ok = await UI.confirm(
      `Ligalarning ${type === 'challenge' ? '5–8-o‘rin' : 'Top 1–4'} jamoalaridan yangi ${title} (guruh + pley-off) yaratilsinmi?`,
      { title: `${title} yaratish`, confirmText: 'Yaratish' }
    );
    if (!ok) return;
    try {
      const res = await API.adminGenerateCup(type);
      UI.toast(res.message || `${title} yaratildi!`, 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || `${title} yaratishda xatolik`, 'error');
    }
  },

  async advanceCupPlayoffs(cupId) {
    try {
      const res = await API.adminAdvanceCupPlayoffs(cupId);
      UI.toast(res.message || 'Pley-off bosqichi yaratildi!', 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Pley-off bosqichini yaratishda xatolik', 'error');
    }
  },

  openCupMatchModal(matchId, cupType) {
    const cup = cupType === 'challenge' ? this.state.cups?.challenge : this.state.cups?.ucl;
    const m = (cup?.matches || []).find(x => x.id === matchId);
    if (!m) return;
    const hVal = m.home_score ?? 0;
    const aVal = m.away_score ?? 0;

    UI.modal('adminCupMatchModal', `
      <span class="admin-eyebrow">KUBOK UCHRASHUVI</span>
      <h3>Hisobni saqlash</h3>
      <p>${this.escape(m.home_club_name || m.home_player_name)} vs ${this.escape(m.away_club_name || m.away_player_name)}</p>
      <form onsubmit="AdminView.submitCupMatch(event, ${m.id})">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;">
          <div class="form-group" style="margin:0;">
            <label class="form-label">${this.escape(m.home_club_name || m.home_player_name)}</label>
            <input type="number" id="cupHomeScore" class="form-control" min="0" max="99" value="${hVal}" required style="text-align:center;font-size:18px;font-weight:700;" />
          </div>
          <div class="form-group" style="margin:0;">
            <label class="form-label">${this.escape(m.away_club_name || m.away_player_name)}</label>
            <input type="number" id="cupAwayScore" class="form-control" min="0" max="99" value="${aVal}" required style="text-align:center;font-size:18px;font-weight:700;" />
          </div>
        </div>
        <div class="ui-dialog-actions">
          <button type="button" class="pill ui-dialog-btn" onclick="UI.closeModal('adminCupMatchModal')">Bekor qilish</button>
          <button type="submit" class="pill on ui-dialog-btn">Saqlash</button>
        </div>
      </form>
    `);
  },

  async submitCupMatch(e, matchId) {
    e.preventDefault();
    const home_score = parseInt(document.getElementById('cupHomeScore')?.value || '0', 10);
    const away_score = parseInt(document.getElementById('cupAwayScore')?.value || '0', 10);
    try {
      const res = await API.adminUpdateCupMatch(matchId, { home_score, away_score, status: 'finished' });
      UI.closeModal('adminCupMatchModal');
      UI.toast(res.message || 'Kubok natijasi saqlandi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Saqlashda xatolik', 'error');
    }
  },

  selectCycleMode(cycles, roundsCount) {
    const clamped = Math.min(Math.max(parseInt(roundsCount, 10) || 1, 1), 30);
    this.state.drawRounds = clamped;
    this.state.drawBalance = cycles >= 2;
    this.state.drawUserEdited = true;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    this.renderTabContent();
  },

  stepDrawRounds(delta) {
    const next = Math.min(Math.max((parseInt(this.state.drawRounds, 10) || 1) + delta, 1), 30);
    this.setDrawRounds(next);
  },

  setDrawRounds(val) {
    const clamped = Math.min(Math.max(parseInt(val, 10) || 1, 1), 30);
    this.state.drawRounds = clamped;
    this.state.drawUserEdited = true;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    this.renderTabContent();
  },

  onDrawRoundsInput(raw) {
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(Math.max(parsed, 1), 30);
    this.state.drawRounds = clamped;
    this.state.drawUserEdited = true;
    const n = this.state.active.length;
    const perRound = Math.floor(n / 2);
    const totalEst = perRound * clamped;
    const isOdd = n >= 2 && n % 2 !== 0;
    const preview = document.getElementById('adminDrawPreview');
    if (preview && n >= 2) {
      preview.innerHTML = `<b>${n}</b> ta o‘yinchi → har turda <b>${perRound}</b> o‘yin → jami <b>${clamped}</b> tur / <b>${totalEst}</b> o‘yin${isOdd ? '<br><span class="admin-preview-note">Toq son: har turda 1 o‘yinchi navbat bilan dam oladi</span>' : ''}`;
    }
  },

  async generateCustomSchedule() {
    const hasExisting = this.state.matches.length > 0;
    let force = false;

    if (hasExisting) {
      const ok = await UI.confirm(
        `${this.state.activeLeagueCode} Ligadagi mavjud ${this.state.matches.length} ta uchrashuv o‘chirilib, yangi ${this.state.drawRounds} turlik taqvim tuziladi. Davom etasizmi?`,
        { title: 'Taqvimni qaytadan tuzish', confirmText: 'Ha, yangilash', danger: true }
      );
      if (!ok) return;
      force = true;
    }

    const btn = document.getElementById('btnGenerateSchedule');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Taqvim tuzilmoqda...';
    }

    try {
      const res = await API.adminTriggerDraw({
        league_code: this.state.activeLeagueCode,
        rounds_count: this.state.drawRounds,
        shuffle: this.state.drawShuffle,
        balance_home_away: this.state.drawBalance,
        force
      });
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || 'Taqvim tuzildi!', 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) { }
      UI.toast(err.message || 'Taqvim tuzishda xatolik', 'error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Qur'a tashlash va taqvim tuzish";
      }
    }
  },

  async appendRound() {
    try {
      const res = await API.adminAppendRound({
        league_code: this.state.activeLeagueCode,
        balance_home_away: this.state.drawBalance
      });
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || '+1 tur qo‘shildi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) { }
      UI.toast(err.message || 'Tur qo‘shishda xatolik', 'error');
    }
  },

  async setCurrentRound(roundNum) {
    try {
      const res = await API.adminUpdateRound(roundNum, {
        league_code: this.state.activeLeagueCode,
        set_current: true
      });
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || `${roundNum}-tur faol qilindi`, 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async settleWithdrawnRound(roundNum) {
    try {
      const res = await API.adminSettleWithdrawn(roundNum, this.state.activeLeagueCode);
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || `${roundNum}-turda 3:0 texnik g‘alaba yozildi`, 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async toggleRoundLock(roundNum, shouldLock) {
    try {
      const res = await API.adminUpdateRound(roundNum, {
        league_code: this.state.activeLeagueCode,
        locked: shouldLock
      });
      try { window.TelegramService?.haptic('selection'); } catch (e) { }
      UI.toast(res.message || (shouldLock ? `${roundNum}-tur yopildi` : `${roundNum}-tur ochildi`), 'info');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async deleteRound(roundNum) {
    const ok = await UI.confirm(
      `${roundNum}-tur va undagi barcha uchrashuvlar o‘chiriladi, qolgan turlar avtomatik qayta raqamlanadi. Tasdiqlaysizmi?`,
      { title: `${roundNum}-turni o‘chirish`, confirmText: 'O‘chirish', danger: true }
    );
    if (!ok) return;

    try {
      const res = await API.adminDeleteRound(roundNum, this.state.activeLeagueCode);
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || `${roundNum}-tur o‘chirildi`, 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Turni o‘chirishda xatolik', 'error');
    }
  },

  // =========================================================================
  // TAB 2: O'YINCHILAR (Search, +Add, Bulk Import, Edit Club+Stats, VIP, 2-Mode Kick)
  // =========================================================================
  renderPlayersTab(panel) {
    const active = this.state.active || [];
    const waitlist = this.state.waitlist || [];
    const code = this.state.activeLeagueCode || 'A';
    const standingsMap = new Map();
    (this.state.standings || []).forEach(s => standingsMap.set(s.participant_id || s.id, s));

    const q = (this.state.playerSearch || '').trim().toLowerCase();
    const filteredActive = q
      ? active.filter(p =>
        (p.player_name || '').toLowerCase().includes(q) ||
        (p.club_name || '').toLowerCase().includes(q) ||
        (p.username || '').toLowerCase().includes(q) ||
        String(p.telegram_id || '').includes(q)
      )
      : active;

    panel.innerHTML = `
      <!-- Search, Add & Bulk Import Bar -->
      <div class="admin-search-bar" style="flex-wrap:wrap;">
        <input
          type="search"
          id="adminPlayerSearch"
          class="form-control admin-search-input"
          placeholder="Klub yoki o'yinchi qidirish..."
          value="${this.escape(this.state.playerSearch)}"
          oninput="AdminView.onPlayerSearch(this.value)"
        />
        <button type="button" class="pill on admin-add-btn" onclick="AdminView.openAddPlayerModal()">
          ${UI.icon('plus', 14)}
          <span>Qo'shish</span>
        </button>
        <button type="button" class="pill admin-add-btn" id="btnOpenBulkImport" onclick="AdminView.openBulkImportModal()">
          ${UI.icon('upload', 14)}
          <span>Davom ettirish</span>
        </button>
      </div>

      <!-- Active Players List -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">ASOSIY TARKIB (${code} LIGA)</span>
            <h3>O'yinchilar (${active.length}/${this.state.league?.participant_limit || 14})</h3>
          </div>
        </div>

        <div class="admin-list-stack" id="adminActivePlayersList">
          ${this.renderActivePlayersHtml(filteredActive, standingsMap)}
        </div>
      </div>

      <!-- Waitlist Section -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">ZAXIRA NAVBATI</span>
            <h3>Kutish ro'yxati (${waitlist.length})</h3>
          </div>
        </div>

        ${waitlist.length === 0 ? `
          <div class="admin-empty-text">Kutish ro‘yxatida hech kim yo‘q.</div>
        ` : `
          <div class="admin-list-stack">
            ${waitlist.map(w => `
              <div class="admin-player-card">
                <div class="admin-player-info">
                  <div class="admin-player-name-row">
                    <span class="admin-badge badge-cyan">#${w.waitlist_order}</span>
                    <strong>${this.escape(w.player_name)}</strong>
                  </div>
                  <div class="admin-player-meta">
                    ${w.club_name ? this.escape(w.club_name) + ' • ' : ''}${w.username ? '@' + this.escape(w.username) : this.escape(w.telegram_id || 'Qo‘lda')}
                  </div>
                </div>
                <div class="admin-player-actions">
                  <button type="button" class="admin-mini-btn btn-win-outline" onclick="AdminView.promoteWaitlist(${w.id})">Qabul</button>
                  <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.deleteWaitlist(${w.id})" aria-label="O'chirish">${UI.icon('x', 13)}</button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    `;
  },

  renderActivePlayersHtml(players, standingsMap) {
    if (!players.length) {
      return '<div class="admin-empty-text">Mos o‘yinchi topilmadi.</div>';
    }
    return players.map((p) => {
      const st = standingsMap.get(p.id) || { rank: '—', won: 0, drawn: 0, lost: 0, points: 0 };
      const handle = p.username ? `@${this.escape(p.username)}` : (p.telegram_id ? `ID: ${this.escape(p.telegram_id)}` : '');
      const isVip = p.vip_type && p.vip_type !== 'none';
      const isWithdrawn = p.status === 'withdrawn';
      const logoHtml = isWithdrawn
        ? UI.withdrawnBadgeHtml(28)
        : UI.clubLogoHtml(p.club_logo, p.club_name || p.player_name, p.club_badge_color, 28);

      return `
        <div class="admin-player-card ${isWithdrawn ? 'is-withdrawn-row' : ''}">
          <div class="admin-player-info">
            <div class="admin-player-name-row">
              <span class="admin-rank-pill">#${st.rank}</span>
              ${logoHtml}
              <div style="min-width:0;">
                <strong style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${this.escape(p.club_name || p.player_name)}
                  ${isWithdrawn ? '<span class="tag-withdrawn" style="margin-left:4px;">Chiqib ketgan</span>' : ''}
                  ${!isWithdrawn && isVip ? '<span class="tag-vip" style="margin-left:4px;">VIP</span>' : ''}
                </strong>
                <div class="admin-player-meta">${this.escape(p.player_name)}${handle ? ' • ' + handle : ''}</div>
              </div>
            </div>
            <div class="admin-player-stats" style="margin-top:6px;">
              <span class="text-win">${st.won} G'</span>
              <span class="dot-sep">•</span>
              <span class="text-muted">${st.drawn} D</span>
              <span class="dot-sep">•</span>
              <span class="text-loss">${st.lost} M</span>
              <span class="dot-sep">•</span>
              <strong class="text-white">${st.points} ochko</strong>
            </div>
          </div>
          <div class="admin-player-actions" style="flex-direction:column;align-items:stretch;">
            <div style="display:flex;gap:5px;">
              <button type="button" class="admin-mini-btn" onclick="AdminView.openEditPlayerModal(${p.id})">Tahrir</button>
              <button type="button" class="admin-mini-btn ${isVip ? 'btn-accent' : ''}" onclick="AdminView.openVipAssignModal(${p.id})">VIP</button>
            </div>
            <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.openKickPlayerModal(${p.id})">Chiqarish</button>
          </div>
        </div>
      `;
    }).join('');
  },

  onPlayerSearch(value) {
    this.state.playerSearch = value || '';
    const listEl = document.getElementById('adminActivePlayersList');
    if (!listEl) return;
    const standingsMap = new Map();
    (this.state.standings || []).forEach(s => standingsMap.set(s.participant_id || s.id, s));
    const q = this.state.playerSearch.trim().toLowerCase();
    const filtered = q
      ? this.state.active.filter(p =>
        (p.player_name || '').toLowerCase().includes(q) ||
        (p.club_name || '').toLowerCase().includes(q) ||
        (p.username || '').toLowerCase().includes(q) ||
        String(p.telegram_id || '').includes(q)
      )
      : this.state.active;
    listEl.innerHTML = this.renderActivePlayersHtml(filtered, standingsMap);
  },

  buildClubSelectOptions(selectedClubId = null, currentParticipantId = null) {
    const clubs = this.state.clubs || [];
    const opts = ['<option value="">— Klub tanlanmagan —</option>'];
    for (const c of clubs) {
      const takenByOther = c.is_taken && c.taken_by_participant_id !== currentParticipantId;
      const sel = c.id === selectedClubId ? 'selected' : '';
      const leagueTag = c.taken_in_league ? ` (${c.taken_in_league} Liga)` : '';
      opts.push(`<option value="${this.escape(c.id)}" ${sel} ${takenByOther ? 'disabled' : ''}>${this.escape(c.name)} (${this.escape(c.league)})${takenByOther ? ' — BAND' + this.escape(leagueTag) + ': ' + this.escape(c.taken_by_name) : ''}</option>`);
    }
    return opts.join('');
  },

  openAddPlayerModal() {
    this.closeAdminModal('adminAddPlayerModal');
    const code = this.state.activeLeagueCode || 'A';
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminAddPlayerModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminAddPlayerModal')">
        <div class="modal-dialog">
          <span class="admin-eyebrow">${code} LIGA</span>
          <h3>Yangi o'yinchi qo'shish</h3>
          <p>O'yinchi, klub va (ixtiyoriy) boshlang'ich statistikasini kiriting.</p>
          <form onsubmit="AdminView.submitAddPlayer(event)" style="text-align:left;">
            <div class="form-group">
              <label class="form-label" for="addPlayerName">Nickname (Majburiy)</label>
              <input type="text" id="addPlayerName" class="form-control" placeholder="Masalan: Jasur_eF" minlength="2" maxlength="32" required autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="addPlayerUsername">Telegram username (Ixtiyoriy)</label>
              <input type="text" id="addPlayerUsername" class="form-control" placeholder="@username" maxlength="32" autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="addPlayerClub">Klub (32 klub)</label>
              <select id="addPlayerClub" class="form-control">${this.buildClubSelectOptions()}</select>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px;">
              <div>
                <label class="form-label" style="font-size:11px;">G'alaba</label>
                <input type="number" id="addBaseWon" class="form-control" min="0" value="0" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">Durang</label>
                <input type="number" id="addBaseDrawn" class="form-control" min="0" value="0" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">Mag'lub</label>
                <input type="number" id="addBaseLost" class="form-control" min="0" value="0" />
              </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px;">
              <div>
                <label class="form-label" style="font-size:11px;">UG</label>
                <input type="number" id="addBaseGf" class="form-control" min="0" value="0" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">O'G</label>
                <input type="number" id="addBaseGa" class="form-control" min="0" value="0" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">Ochko</label>
                <input type="number" id="addBasePts" class="form-control" min="0" placeholder="Avto" />
              </div>
            </div>
            <div class="ui-dialog-actions">
              <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminAddPlayerModal')">Bekor qilish</button>
              <button type="submit" id="btnSubmitAddPlayer" class="pill on ui-dialog-btn">Qo'shish</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
    setTimeout(() => document.getElementById('addPlayerName')?.focus(), 40);
  },

  async submitAddPlayer(e) {
    e.preventDefault();
    const player_name = document.getElementById('addPlayerName')?.value?.trim();
    const username = document.getElementById('addPlayerUsername')?.value?.trim() || '';
    const club_id = document.getElementById('addPlayerClub')?.value || null;
    const base_won = parseInt(document.getElementById('addBaseWon')?.value || '0', 10) || 0;
    const base_drawn = parseInt(document.getElementById('addBaseDrawn')?.value || '0', 10) || 0;
    const base_lost = parseInt(document.getElementById('addBaseLost')?.value || '0', 10) || 0;
    const base_gf = parseInt(document.getElementById('addBaseGf')?.value || '0', 10) || 0;
    const base_ga = parseInt(document.getElementById('addBaseGa')?.value || '0', 10) || 0;
    const rawPts = document.getElementById('addBasePts')?.value?.trim();
    const btn = document.getElementById('btnSubmitAddPlayer');

    if (!player_name || player_name.length < 2) {
      UI.toast("Nickname kamida 2 ta belgi bo'lishi kerak.", 'warning');
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = "Qo'shilmoqda..."; }
    try {
      const res = await API.adminAddParticipant({
        league_code: this.state.activeLeagueCode,
        player_name,
        username,
        club_id,
        base_won,
        base_drawn,
        base_lost,
        base_gf,
        base_ga,
        ...(rawPts !== '' ? { base_points: parseInt(rawPts, 10) || 0 } : {})
      });
      try { window.TelegramService?.haptic('success'); } catch (err) { }
      this.closeAdminModal('adminAddPlayerModal');
      UI.toast(res.message || "O'yinchi qo'shildi!", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "Qo'shishda xatolik", 'error');
      if (btn) { btn.disabled = false; btn.textContent = "Qo'shish"; }
    }
  },

  /**
   * "Kelgan joyidan davom ettirish" (Import existing A/B Liga standings + played rounds + current_round)
   */
  openBulkImportModal() {
    const code = this.state.activeLeagueCode || 'A';
    const curRound = this.state.league?.current_round || 1;
    UI.modal('adminImportModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('upload', 13)} <span>${code} LIGA • KELGAN JOYIDAN</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('adminImportModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:4px;">Kelgan joyidan davom ettirish</h3>
      <p style="text-align:left;margin-bottom:10px;font-size:12px;">
        Hozir davom etayotgan ${code} Liga jamoalari, o'ynalgan turlari va ochkolarini bir martada kiriting. Har qatorda vergul bilan:<br>
        <code>Klub nomi, O'yinchi ismi, @username, G', D, M, UG, O'G, Ochko</code>
      </p>
      <form onsubmit="AdminView.submitBulkImport(event)" style="text-align:left;">
        <div class="form-group" style="margin-bottom:10px;">
          <label class="form-label" for="bulkImportCurrentRound">Qaysi turdan davom ettirilsin (Joriy tur):</label>
          <input
            type="number"
            id="bulkImportCurrentRound"
            class="form-control"
            min="1"
            max="60"
            value="${curRound}"
            required
          />
        </div>
        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label" for="bulkImportTextarea">Jamoalar va joriy natijalar (CSV / matn):</label>
          <textarea
            id="bulkImportTextarea"
            class="form-control admin-textarea"
            rows="7"
            placeholder="Real Madrid, Shox, @shox_ef, 5, 1, 0, 14, 4, 16&#10;Barcelona, Sardor, @sardor_ef, 4, 1, 1, 11, 6, 13"
            required
          ></textarea>
        </div>
        <div class="ui-dialog-actions" style="margin-top:12px;">
          <button type="button" class="pill ui-dialog-btn" onclick="UI.closeModal('adminImportModal')">Bekor qilish</button>
          <button type="submit" id="btnBulkImportSubmit" class="pill on ui-dialog-btn">Saqlash va davom ettirish</button>
        </div>
      </form>
    `, { maxWidth: '460px' });
  },

  async submitBulkImport(e) {
    e.preventDefault();
    const raw = (document.getElementById('bulkImportTextarea')?.value || '').trim();
    const curRoundVal = parseInt(document.getElementById('bulkImportCurrentRound')?.value || '0', 10);
    const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      UI.toast("Kamida 1 qator jamoa ma'lumotini kiriting.", 'warning');
      return;
    }

    const teams = lines.map(line => {
      const parts = line.split(/[;,|\t]+/).map(x => x.trim());
      const club_name = parts[0] || '';
      const player_name = parts[1] || club_name;
      const username = (parts[2] || '').replace(/^@+/, '');
      const won = parseInt(parts[3] || '0', 10) || 0;
      const drawn = parseInt(parts[4] || '0', 10) || 0;
      const lost = parseInt(parts[5] || '0', 10) || 0;
      const gf = parseInt(parts[6] || '0', 10) || 0;
      const ga = parseInt(parts[7] || '0', 10) || 0;
      const points = parts[8] !== undefined && parts[8] !== '' ? (parseInt(parts[8], 10) || 0) : (won * 3 + drawn);
      return { club_name, player_name, username, won, drawn, lost, played: won + drawn + lost, gf, ga, points };
    });

    const btn = document.getElementById('btnBulkImportSubmit');
    if (btn) { btn.disabled = true; btn.textContent = 'Import qilinmoqda...'; }
    try {
      const payload = { league_code: this.state.activeLeagueCode, teams };
      if (Number.isFinite(curRoundVal) && curRoundVal >= 1) {
        payload.current_round = curRoundVal;
      }
      const res = await API.adminImportBulk(payload);
      UI.closeModal('adminImportModal');
      UI.toast(res.message || `${teams.length} ta jamoa import qilindi!`, 'success', 4500);
      await this.loadAdminData(true);
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Saqlash va davom ettirish'; }
      UI.toast(err.message || 'Import qilishda xatolik', 'error');
    }
  },

  openVipAssignModal(participantId) {
    const p = this.state.active.find(x => x.id === participantId);
    if (!p) return;
    const cur = p.vip_type || 'none';
    UI.modal('adminVipModal', `
      <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>VIP BOSHQARUVI</span></span>
      <h3 style="margin-top:8px;">${this.escape(p.player_name)}</h3>
      <p>${this.escape(p.club_name || '')} • Hozirgi holat: <b>${cur === 'permanent' ? 'Butunlay VIP' : (cur === 'tournament' ? '1 turnir VIP' : 'Oddiy')}</b></p>
      <div class="admin-kick-options">
        <button type="button" class="admin-kick-option ${cur === 'tournament' ? 'is-selected-opt' : ''}" onclick="AdminView.setPlayerVip(${p.id}, 'tournament')">
          <strong style="display:inline-flex;align-items:center;gap:6px;">${UI.icon('crown', 14)} <span>1 turnir uchun VIP (29 000 so'm)</span></strong>
          <small>Joriy turnir oxirigacha kelajak turlar + o'yin qoldirish ochiladi.</small>
        </button>
        <button type="button" class="admin-kick-option ${cur === 'permanent' ? 'is-selected-opt' : ''}" onclick="AdminView.setPlayerVip(${p.id}, 'permanent')">
          <strong style="display:inline-flex;align-items:center;gap:6px;">${UI.icon('crown', 14)} <span>Butunlay VIP (49 000 so'm)</span></strong>
          <small>Barcha mavsumlar uchun doimiy VIP maqomi.</small>
        </button>
        <button type="button" class="admin-kick-option is-danger" onclick="AdminView.setPlayerVip(${p.id}, 'none')">
          <strong>VIP ni olib tashlash</strong>
          <small>Oddiy ishtirokchi holatiga qaytarish.</small>
        </button>
      </div>
      <button type="button" class="pill" style="width:100%;margin-top:12px;" onclick="UI.closeModal('adminVipModal')">Bekor qilish</button>
    `);
  },

  async setPlayerVip(participantId, vipType) {
    try {
      const res = await API.adminSetVip(participantId, vipType);
      UI.closeModal('adminVipModal');
      UI.toast(res.message || 'VIP holati yangilandi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'VIP yangilashda xatolik', 'error');
    }
  },

  openEditPlayerModal(participantId) {
    const p = this.state.active.find(x => x.id === participantId);
    if (!p) return;
    this.closeAdminModal('adminEditPlayerModal');
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminEditPlayerModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminEditPlayerModal')">
        <div class="modal-dialog">
          <h3>O'yinchini tahrirlash</h3>
          <p>Ism, @username, klub va baza statistikasini yangilang.</p>
          <form onsubmit="AdminView.submitEditPlayer(event, ${p.id})" style="text-align:left;">
            <div class="form-group">
              <label class="form-label" for="editPlayerName">Nickname</label>
              <input type="text" id="editPlayerName" class="form-control" value="${this.escape(p.player_name)}" minlength="2" maxlength="32" required autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="editPlayerUsername">Telegram username</label>
              <input type="text" id="editPlayerUsername" class="form-control" value="${this.escape(p.username || '')}" placeholder="username" maxlength="32" autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="editPlayerClub">Klub</label>
              <select id="editPlayerClub" class="form-control">${this.buildClubSelectOptions(p.club_id, p.id)}</select>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px;">
              <div>
                <label class="form-label" style="font-size:11px;">Baza G'</label>
                <input type="number" id="editBaseWon" class="form-control" min="0" value="${p.base_won || 0}" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">Baza D</label>
                <input type="number" id="editBaseDrawn" class="form-control" min="0" value="${p.base_drawn || 0}" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">Baza M</label>
                <input type="number" id="editBaseLost" class="form-control" min="0" value="${p.base_lost || 0}" />
              </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px;">
              <div>
                <label class="form-label" style="font-size:11px;">Baza UG</label>
                <input type="number" id="editBaseGf" class="form-control" min="0" value="${p.base_gf || 0}" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">Baza O'G</label>
                <input type="number" id="editBaseGa" class="form-control" min="0" value="${p.base_ga || 0}" />
              </div>
              <div>
                <label class="form-label" style="font-size:11px;">Baza Ochko</label>
                <input type="number" id="editBasePts" class="form-control" min="0" value="${p.base_points || 0}" />
              </div>
            </div>
            <div class="ui-dialog-actions">
              <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminEditPlayerModal')">Bekor qilish</button>
              <button type="submit" id="btnSubmitEditPlayer" class="pill on ui-dialog-btn">Saqlash</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
    setTimeout(() => document.getElementById('editPlayerName')?.focus(), 40);
  },

  async submitEditPlayer(e, participantId) {
    e.preventDefault();
    const player_name = document.getElementById('editPlayerName')?.value?.trim();
    const username = document.getElementById('editPlayerUsername')?.value?.trim() || '';
    const club_id = document.getElementById('editPlayerClub')?.value || '';
    const base_won = parseInt(document.getElementById('editBaseWon')?.value || '0', 10) || 0;
    const base_drawn = parseInt(document.getElementById('editBaseDrawn')?.value || '0', 10) || 0;
    const base_lost = parseInt(document.getElementById('editBaseLost')?.value || '0', 10) || 0;
    const base_gf = parseInt(document.getElementById('editBaseGf')?.value || '0', 10) || 0;
    const base_ga = parseInt(document.getElementById('editBaseGa')?.value || '0', 10) || 0;
    const base_points = parseInt(document.getElementById('editBasePts')?.value || '0', 10) || 0;
    const btn = document.getElementById('btnSubmitEditPlayer');
    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }
    try {
      const res = await API.adminUpdateParticipant(participantId, {
        player_name,
        username,
        club_id,
        base_played: base_won + base_drawn + base_lost,
        base_won,
        base_drawn,
        base_lost,
        base_gf,
        base_ga,
        base_points
      });
      try { window.TelegramService?.haptic('success'); } catch (err) { }
      this.closeAdminModal('adminEditPlayerModal');
      UI.toast(res.message || "Ma'lumotlar yangilandi!", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Saqlashda xatolik', 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Saqlash'; }
    }
  },

  openKickPlayerModal(participantId) {
    const p = this.state.active.find(x => x.id === participantId);
    if (!p) return;
    const unplayedCount = this.state.matches.filter(
      m => (m.home_participant_id === p.id || m.away_participant_id === p.id) && m.status !== 'finished'
    ).length;
    const nextWait = this.state.waitlist[0] || null;

    this.closeAdminModal('adminKickModal');
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminKickModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminKickModal')">
        <div class="modal-dialog">
          <div class="modal-icon-wrap ui-icon-danger">
            <svg class="i" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="18" y1="8" x2="23" y2="13"/><line x1="23" y1="8" x2="18" y2="13"/></svg>
          </div>
          <h3>${this.escape(p.player_name)} ni chiqarish</h3>
          <p>Chiqarish usulini tanlang (${unplayedCount} ta o'ynalmagan o'yin mavjud):</p>

          <div class="admin-kick-options">
            <button type="button" class="admin-kick-option" onclick="AdminView.executeKick(${p.id}, 'normal')">
              <strong>Oddiy chiqarish</strong>
              <small>${nextWait ? `Zaxiradan ${this.escape(nextWait.player_name)} avtomatik asosiy tarkibga o‘tadi va o‘ynalmagan o‘yinlar unga biriktiriladi.` : "O‘yinchi tarkibdan chiqariladi (kutish ro‘yxati bo‘sh)."}</small>
            </button>

            <button type="button" class="admin-kick-option is-danger" onclick="AdminView.executeKick(${p.id}, 'tech_loss')">
              <strong>Texnik mag'lubiyat (0–3) bilan chiqarish</strong>
              <small>Barcha ${unplayedCount} ta o‘ynalmagan o‘yinda raqiblariga avtomatik 3–0 texnik g‘alaba yoziladi va jadval darhol yangilanadi.</small>
            </button>
          </div>

          <button type="button" class="pill" style="width: 100%; margin-top: 12px;" onclick="AdminView.closeAdminModal('adminKickModal')">
            Bekor qilish
          </button>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  async executeKick(participantId, mode) {
    try {
      const res = await API.adminKickParticipant(participantId, mode);
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      this.closeAdminModal('adminKickModal');
      UI.toast(res.message || "O'yinchi chiqarildi", 'success', 4500);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Chiqarishda xatolik', 'error');
    }
  },

  async promoteWaitlist(participantId) {
    try {
      const res = await API.adminPromoteWaitlist(participantId);
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || 'Asosiy tarkibga qabul qilindi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async deleteWaitlist(participantId) {
    const w = this.state.waitlist.find(x => x.id === participantId);
    const ok = await UI.confirm(
      `${w?.player_name || "O'yinchi"} ni kutish ro‘yxatidan o‘chirmoqchimisiz?`,
      { title: "Zaxiradan o'chirish", confirmText: "O'chirish", danger: true }
    );
    if (!ok) return;
    try {
      const res = await API.adminDeleteWaitlist(participantId);
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || "Kutish ro'yxatidan o'chirildi", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  // =========================================================================
  // TAB 3: O'YINLAR & NIZOLAR (+ To'lov/VIP Cheklari + VIP Postpone + Puskas)
  // =========================================================================
  formatMoney(amount, currency) {
    const num = Number(amount) || 0;
    const spaced = num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return currency === 'KGS' ? `${spaced} KGS` : `${spaced} so'm`;
  },

  formatShortDate(raw) {
    if (!raw) return '';
    const d = new Date(raw);
    if (isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  },

  renderMatchesTab(panel) {
    const disputes = this.state.disputes || [];
    const matches = this.state.matches || [];
    const pendingPayments = (this.state.payments || []).filter(p => p.status === 'pending');
    const recentPayments = (this.state.payments || []).filter(p => p.status !== 'pending').slice(0, 8);
    const pendingPostpones = (this.state.postpones || []).filter(p => p.status === 'pending');
    const pendingPuskas = (this.state.puskasPending || []).filter(g => g.status === 'pending');

    const rounds = Array.from(new Set(matches.map(m => m.round))).sort((a, b) => a - b);
    const selectedRound = this.state.matchRoundFilter;
    const filteredMatches = selectedRound === 'all'
      ? matches
      : matches.filter(m => String(m.round) === String(selectedRound));

    panel.innerHTML = `
      <!-- 1. Pending Payment & VIP Receipts Queue -->
      <div class="admin-card ${pendingPayments.length > 0 ? 'admin-card-alert' : ''}" id="adminPaymentsQueueCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow ${pendingPayments.length > 0 ? 'text-loss' : ''}">TO'LOV VA VIP CHEKLARI</span>
            <h3>Kutilayotgan cheklar (${pendingPayments.length})</h3>
          </div>
        </div>
        ${pendingPayments.length === 0 ? `
          <div class="admin-empty-text">Kutilayotgan to'lov/VIP cheklari yo'q.</div>
        ` : `
          <div class="admin-list-stack">
            ${pendingPayments.map(p => this.renderPaymentCardHtml(p, true)).join('')}
          </div>
        `}
        ${recentPayments.length > 0 ? `
          <details style="margin-top:10px;">
            <summary style="font-size:12px;color:var(--text-secondary);cursor:pointer;">Oxirgi ko'rib chiqilgan cheklar (${recentPayments.length})</summary>
            <div class="admin-list-stack" style="margin-top:8px;">
              ${recentPayments.map(p => this.renderPaymentCardHtml(p, false)).join('')}
            </div>
          </details>
        ` : ''}
      </div>

      <!-- 2. VIP Match Postpone Requests -->
      ${pendingPostpones.length > 0 ? `
        <div class="admin-card admin-card-alert">
          <div class="admin-card-head">
            <div>
              <span class="admin-eyebrow text-loss">VIP O'YIN KO'CHIRISH</span>
              <h3>So'rovlar (${pendingPostpones.length})</h3>
            </div>
          </div>
          <div class="admin-list-stack">
            ${pendingPostpones.map(pr => `
              <div class="admin-dispute-item">
                <div class="admin-round-top">
                  <strong class="text-white">${this.escape(pr.league_code || 'A')} Liga • ${pr.round}-tur: ${this.escape(pr.home_club || pr.home_name)} vs ${this.escape(pr.away_club || pr.away_name)}</strong>
                  <span class="admin-badge badge-warn">VIP</span>
                </div>
                <div class="admin-dispute-reason">
                  So'rovchi: <b>${this.escape(pr.requester_name || '')}</b> • Sabab: ${this.escape(pr.reason)}
                  ${pr.proposed_time ? `<br>Taklif vaqti: <b>${this.escape(pr.proposed_time)}</b>` : ''}
                </div>
                <div class="admin-payment-actions">
                  <button type="button" class="admin-pay-approve-btn" onclick="AdminView.resolvePostpone(${pr.id}, 'approve')">${UI.icon('check', 13)} <span>Tasdiqlash</span></button>
                  <button type="button" class="admin-pay-reject-btn" onclick="AdminView.resolvePostpone(${pr.id}, 'reject')">${UI.icon('x', 13)} <span>Rad etish</span></button>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <!-- 3. Pending Puskas Videos Queue -->
      ${pendingPuskas.length > 0 ? `
        <div class="admin-card admin-card-alert">
          <div class="admin-card-head">
            <div>
              <span class="admin-eyebrow text-loss">PUSKAS VIDEOLARI</span>
              <h3>Tasdiqlash navbati (${pendingPuskas.length})</h3>
            </div>
          </div>
          <div class="admin-list-stack">
            ${pendingPuskas.map(g => {
              const safeVid = (g.video_url && (g.video_url.startsWith('/uploads/') || g.video_url.startsWith('/api/media/'))) ? g.video_url : '';
              return `
                <div class="admin-dispute-item">
                  <div class="admin-round-top">
                    <strong class="text-white">${this.escape(g.title)}</strong>
                    <span class="admin-badge badge-cyan">${g.duration_sec || 15}s</span>
                  </div>
                  <div style="font-size:12px;color:var(--text-secondary);margin:4px 0 8px;">${this.escape(g.player_name)} ${g.club_name ? '• ' + this.escape(g.club_name) : ''}</div>
                  ${safeVid ? `<video class="puskas-video" controls playsinline preload="metadata" src="${this.escape(safeVid)}" style="margin-bottom:8px;"></video>` : ''}
                  <div class="admin-payment-actions">
                    <button type="button" class="admin-pay-approve-btn" onclick="AdminView.resolvePuskas(${g.id}, 'approve')">${UI.icon('check', 13)} <span>Tasdiqlash</span></button>
                    <button type="button" class="admin-pay-reject-btn" onclick="AdminView.resolvePuskas(${g.id}, 'reject')">${UI.icon('x', 13)} <span>Rad etish</span></button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- 4. Disputes Queue -->
      <div class="admin-card ${disputes.length > 0 ? 'admin-card-alert' : ''}">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow ${disputes.length > 0 ? 'text-loss' : ''}">NIZOLAR NAVBATI</span>
            <h3>E'tirozli uchrashuvlar (${disputes.length})</h3>
          </div>
        </div>

        ${disputes.length === 0 ? `
          <div class="admin-empty-text">Hozirda nizoli uchrashuvlar yo‘q.</div>
        ` : `
          <div class="admin-list-stack">
            ${disputes.map(d => `
              <div class="admin-dispute-item">
                <div class="admin-round-top">
                  <strong class="text-white">${d.round}-tur: ${this.escape(d.home_club || d.home_name)} vs ${this.escape(d.away_club || d.away_name)}</strong>
                  <span class="admin-badge badge-loss">${d.home_score ?? '-'} : ${d.away_score ?? '-'}</span>
                </div>
                <div class="admin-dispute-reason">
                  Sabab: ${this.escape(d.dispute_reason || "Sabab ko'rsatilmagan")}
                </div>
                <div class="admin-dispute-actions">
                  ${d.home_score !== null && d.away_score !== null ? `
                    <button type="button" class="admin-mini-btn btn-win-outline" onclick="AdminView.quickResolveDispute(${d.id}, 'finish', ${d.home_score}, ${d.away_score})">Tasdiqlash</button>
                  ` : ''}
                  <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.openMatchEditModal(${d.id})">Hisob kiritish</button>
                  <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.quickResolveDispute(${d.id}, 'reset')">Qayta o'ynash</button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <!-- 5. All Matches by Round Chips -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">TAQVIM VA HISOBLAR (${this.state.activeLeagueCode} LIGA)</span>
            <h3>Barcha uchrashuvlar (${filteredMatches.length})</h3>
          </div>
        </div>

        <div class="chips-scroll-bar" style="padding-bottom: 10px;">
          <button type="button" class="admin-chip ${selectedRound === 'all' ? 'active' : ''}" onclick="AdminView.setMatchRoundFilter('all')">Barchasi</button>
          ${rounds.map(r => `
            <button type="button" class="admin-chip ${String(selectedRound) === String(r) ? 'active' : ''}" onclick="AdminView.setMatchRoundFilter('${r}')">${r}-tur</button>
          `).join('')}
        </div>

        ${filteredMatches.length === 0 ? `
          <div class="admin-empty-text">Uchrashuvlar topilmadi.</div>
        ` : `
          <div class="admin-list-stack">
            ${filteredMatches.map(m => {
              const statusMap = {
                finished: { text: 'Yakunlangan', cls: 'badge-win' },
                cancelled: { text: 'Bekor qilingan', cls: 'badge-muted' },
                submitted: { text: 'Kiritildi', cls: 'badge-warn' },
                disputed: { text: 'Nizoli', cls: 'badge-loss' },
                scheduled: { text: 'Kutilmoqda', cls: 'badge-muted' }
              };
              const st = statusMap[m.status] || statusMap.scheduled;
              const scoreTxt = (m.home_score !== null && m.away_score !== null) ? `${m.home_score} : ${m.away_score}` : '— : —';
              return `
                <div class="admin-match-item">
                  <div class="admin-round-top">
                    <span class="admin-match-round">${m.round}-tur</span>
                    <span class="admin-badge ${st.cls}">${st.text}</span>
                  </div>
                  <div class="admin-match-vs">
                    <span class="team-left">${this.escape(m.home_club_name || m.home_player_name || 'Mezbon')}</span>
                    <strong class="score-pill">${scoreTxt}</strong>
                    <span class="team-right">${this.escape(m.away_club_name || m.away_player_name || 'Mehmon')}</span>
                  </div>
                  <div class="admin-match-foot">
                    <span class="text-muted" style="font-size: 11.5px;">${m.dispute_reason ? this.escape(m.dispute_reason) : (m.screenshot_url ? 'Skrinshot mavjud' : 'Skrinshotsiz')}</span>
                    <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.openMatchEditModal(${m.id})">Tahrirlash</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `;
  },

  renderPaymentCardHtml(p, isPending) {
    const safeUrl = (p.receipt_url && (String(p.receipt_url).startsWith('/uploads/') || String(p.receipt_url).startsWith('/api/media/'))) ? p.receipt_url : '';
    const amountTxt = this.formatMoney(p.amount, p.currency);
    const handle = p.username ? `@${this.escape(p.username)}` : `ID: ${this.escape(p.telegram_id)}`;
    const dateTxt = this.formatShortDate(p.created_at);

    const typeBadge = p.request_type === 'vip_permanent'
      ? '<span class="tag-vip">DOIMIY VIP</span>'
      : (p.request_type === 'vip_tournament'
        ? '<span class="tag-vip">1-TURNIR VIP</span>'
        : `<span class="admin-badge badge-cyan">${this.escape(p.league_code || 'A')} Liga</span>`);

    let statusBadge = '<span class="admin-badge badge-warn">Kutilmoqda</span>';
    if (p.status === 'approved') statusBadge = '<span class="admin-badge badge-win">Tasdiqlangan</span>';
    else if (p.status === 'rejected') statusBadge = '<span class="admin-badge badge-loss">Rad etilgan</span>';

    return `
      <div class="admin-payment-card" id="adminPaymentCard_${p.id}">
        <div class="admin-payment-top">
          <div class="admin-payment-info">
            <div class="admin-player-name-row" style="flex-wrap:wrap;">
              <strong>${this.escape(p.nickname)}</strong>
              ${typeBadge}
              ${statusBadge}
            </div>
            <div class="admin-player-meta">${handle}${dateTxt ? ` • ${this.escape(dateTxt)}` : ''}</div>
            <div class="admin-payment-amount">${this.escape(amountTxt)} <span>(${this.escape(p.currency)})</span></div>
          </div>

          ${safeUrl ? `
            <button
              type="button"
              class="admin-receipt-thumb-btn"
              data-url="${this.escape(safeUrl)}"
              data-title="${this.escape(p.nickname + ' — ' + amountTxt)}"
              onclick="ProfileView.openScreenshotFromBtn(this)"
              aria-label="Chekni kattalashtirib ko'rish"
            >
              <img src="${this.escape(safeUrl)}" alt="Chek" />
            </button>
          ` : ''}
        </div>

        ${p.status === 'rejected' && p.reject_reason ? `
          <div class="admin-dispute-reason" style="margin-top: 8px;">Sabab: ${this.escape(p.reject_reason)}</div>
        ` : ''}

        ${isPending ? `
          <div class="admin-payment-actions">
            <button type="button" class="admin-pay-approve-btn" id="btnApprovePay_${p.id}" onclick="AdminView.approvePayment(${p.id})">${UI.icon('check', 13)} <span>Tasdiqlash</span></button>
            <button type="button" class="admin-pay-reject-btn" id="btnRejectPay_${p.id}" onclick="AdminView.rejectPayment(${p.id})">${UI.icon('x', 13)} <span>Rad etish</span></button>
          </div>
        ` : ''}
      </div>
    `;
  },

  async approvePayment(paymentId) {
    const p = (this.state.payments || []).find(x => x.id === paymentId);
    const ok = await UI.confirm(
      `${p ? `"${p.nickname}" (${this.formatMoney(p.amount, p.currency)})` : `#${paymentId}`} chekini tasdiqlaysizmi?`,
      { title: "Chekni tasdiqlash", confirmText: 'Tasdiqlash' }
    );
    if (!ok) return;
    try {
      const res = await API.adminApprovePayment(paymentId);
      UI.toast(res.message || "To'lov tasdiqlandi!", 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "Tasdiqlashda xatolik", 'error');
    }
  },

  async rejectPayment(paymentId) {
    const reason = await UI.prompt(
      "Rad etish sababini yozing (foydalanuvchiga Telegram bot orqali yuboriladi):",
      '',
      { title: "Chekni rad etish", placeholder: "Masalan: Chek xira / summa kam", confirmText: 'Rad etish' }
    );
    if (reason === null) return;
    try {
      const res = await API.adminRejectPayment(paymentId, reason.trim());
      UI.toast(res.message || "Chek rad etildi.", 'info');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Rad etishda xatolik', 'error');
    }
  },

  async resolvePostpone(id, action) {
    let note = '';
    if (action === 'reject') {
      const inp = await UI.prompt("Rad etish izohi (ixtiyoriy):", '', { title: "So'rovni rad etish", confirmText: 'Rad etish' });
      if (inp === null) return;
      note = inp.trim();
    }
    try {
      const res = await API.adminResolvePostpone(id, action, note);
      UI.toast(res.message || "Ko'chirish so'rovi hal qilindi", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async resolvePuskas(id, action) {
    try {
      const res = await API.adminResolvePuskas(id, action);
      UI.toast(res.message || 'Puskas goli yangilandi', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  setMatchRoundFilter(val) {
    this.state.matchRoundFilter = val;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    this.renderTabContent();
  },

  async quickResolveDispute(matchId, action, h, a) {
    if (action === 'reset') {
      const ok = await UI.confirm(
        "Uchrashuv natijasi bekor qilinib, qayta o‘ynash uchun tiklanadi. Tasdiqlaysizmi?",
        { title: "Qayta o'ynash", confirmText: 'Tiklash', danger: true }
      );
      if (!ok) return;
    }
    try {
      const res = await API.adminResolveDispute(matchId, action, h, a);
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || 'Nizo hal qilindi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  openMatchEditModal(matchId) {
    const m = this.state.matches.find(x => x.id === matchId);
    if (!m) return;
    const hVal = m.home_score !== null && m.home_score !== undefined ? m.home_score : 0;
    const aVal = m.away_score !== null && m.away_score !== undefined ? m.away_score : 0;
    const homeName = m.home_club_name || m.home_player_name || 'Mezbon';
    const awayName = m.away_club_name || m.away_player_name || 'Mehmon';

    this.closeAdminModal('adminMatchEditModal');
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminMatchEditModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminMatchEditModal')">
        <div class="modal-dialog">
          <span class="admin-eyebrow">${m.round}-TUR UCHRASHUVI</span>
          <h3>Hisobni tahrirlash</h3>
          <p>${this.escape(homeName)} vs ${this.escape(awayName)}</p>

          <div class="admin-tech-row">
            <button type="button" class="admin-tech-btn" onclick="AdminView.applyQuickTechScore(3, 0)">
              Texnik: 3–0 (Mezbon)
            </button>
            <button type="button" class="admin-tech-btn" onclick="AdminView.applyQuickTechScore(0, 3)">
              Texnik: 0–3 (Mehmon)
            </button>
          </div>

          <form onsubmit="AdminView.submitMatchEdit(event, ${m.id})">
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px;">
              <div class="form-group" style="margin: 0;">
                <label class="form-label" for="admEditHome">${this.escape(homeName)}</label>
                <input type="number" id="admEditHome" class="form-control" min="0" max="99" value="${hVal}" required style="text-align: center; font-size: 18px; font-weight: 700;" />
              </div>
              <div class="form-group" style="margin: 0;">
                <label class="form-label" for="admEditAway">${this.escape(awayName)}</label>
                <input type="number" id="admEditAway" class="form-control" min="0" max="99" value="${aVal}" required style="text-align: center; font-size: 18px; font-weight: 700;" />
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="admEditStatus">Uchrashuv holati</label>
              <select id="admEditStatus" class="form-control">
                <option value="finished" ${m.status === 'finished' || m.status === 'scheduled' || m.status === 'disputed' ? 'selected' : ''}>Yakunlangan (Jadvalga yoziladi)</option>
                <option value="submitted" ${m.status === 'submitted' ? 'selected' : ''}>Kiritilgan (Tasdiq kutilmoqda)</option>
                <option value="scheduled">Kutilmoqda (Hisobni tozalash)</option>
                <option value="disputed">Nizoli</option>
              </select>
            </div>

            <div class="ui-dialog-actions">
              <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminMatchEditModal')">Bekor qilish</button>
              <button type="submit" id="btnSaveAdminMatch" class="pill on ui-dialog-btn">Saqlash</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  applyQuickTechScore(homeScore, awayScore) {
    const hInput = document.getElementById('admEditHome');
    const aInput = document.getElementById('admEditAway');
    const stSelect = document.getElementById('admEditStatus');
    if (hInput) hInput.value = String(homeScore);
    if (aInput) aInput.value = String(awayScore);
    if (stSelect) stSelect.value = 'finished';
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    UI.toast(`Texnik hisob tanlandi: ${homeScore}–${awayScore}. Saqlash tugmasini bosing.`, 'info', 2200);
  },

  async submitMatchEdit(e, matchId) {
    e.preventDefault();
    const home_score = parseInt(document.getElementById('admEditHome')?.value || '0', 10);
    const away_score = parseInt(document.getElementById('admEditAway')?.value || '0', 10);
    const status = document.getElementById('admEditStatus')?.value || 'finished';
    const btn = document.getElementById('btnSaveAdminMatch');

    if (status !== 'scheduled' && (isNaN(home_score) || isNaN(away_score) || home_score < 0 || away_score < 0)) {
      UI.toast("Hisob to'g'ri raqamlarda kiritilishi shart.", 'warning');
      return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }
    try {
      const res = await API.adminUpdateMatchScore(matchId, { home_score, away_score, status });
      try { window.TelegramService?.haptic('success'); } catch (err) { }
      this.closeAdminModal('adminMatchEditModal');
      UI.toast(res.message || 'Hisob saqlandi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Saqlashda xatolik', 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Saqlash'; }
    }
  },

  // =========================================================================
  // TAB 4: SOZLAMALAR (League Settings + Paid Entry Switch + Regulations + Lifecycle)
  // =========================================================================
  renderSettingsTab(panel) {
    const l = this.state.league || {};
    const code = this.state.activeLeagueCode || 'A';
    const regOpen = l.registration_open !== false && l.registration_open !== 0;
    const paidEnabled = Boolean(l.paid_entry_enabled);
    const rulesVal = this.state.rulesText || l.rules || '';

    panel.innerHTML = `
      <!-- Dedicated Official Rules / Reglament Editor Card -->
      <div class="admin-card" id="adminRulesEditorCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">RASMIY REGLAMENT (BARCHA LIGALAR)</span>
            <h3 style="display:flex;align-items:center;gap:7px;">
              ${UI.icon('file-text', 16)}
              <span>Qoidalar matni</span>
            </h3>
          </div>
          <button type="button" class="admin-mini-btn btn-accent" onclick="UI.openRulesModal()" style="display:inline-flex;align-items:center;gap:5px;">
            ${UI.icon('eye', 13)}
            <span>Ko'rish</span>
          </button>
        </div>

        <div class="form-group" style="margin-bottom: 12px;">
          <label class="form-label" for="setGlobalRulesText">Turnir reglament va qoidalari</label>
          <textarea id="setGlobalRulesText" class="form-control admin-textarea" rows="12" style="line-height: 1.55;">${this.escape(rulesVal)}</textarea>
        </div>

        <button type="button" id="btnSaveRulesOnly" class="pill on" style="width: 100%; min-height: 42px;" onclick="AdminView.saveRulesOnly()">
          ${UI.icon('check', 15)}
          <span>Saqlash</span>
        </button>
      </div>

      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">LIGA SOZLAMALARI (${code} LIGA)</span>
            <h3>Asosiy parametrlar</h3>
          </div>
        </div>

        <form id="adminSettingsForm" onsubmit="AdminView.saveLeagueSettings(event)">
          <div class="form-group">
            <label class="form-label" for="setLeagueName">Liga nomi</label>
            <input type="text" id="setLeagueName" class="form-control" value="${this.escape(l.name || '')}" required maxlength="80" />
          </div>

          <div style="display: grid; grid-template-columns: 1fr 90px 90px; gap: 8px;">
            <div class="form-group">
              <label class="form-label" for="setLeagueSeason">Mavsum nomi</label>
              <input type="text" id="setLeagueSeason" class="form-control" value="${this.escape(l.season || '')}" required maxlength="50" />
            </div>
            <div class="form-group">
              <label class="form-label" for="setParticipantLimit">Limit</label>
              <input type="number" id="setParticipantLimit" class="form-control" min="2" max="64" value="${l.participant_limit || 14}" required />
            </div>
            <div class="form-group">
              <label class="form-label" for="setMatchDuration">Daqiqa</label>
              <input type="number" id="setMatchDuration" class="form-control" min="5" max="30" value="${l.match_duration || 10}" required />
            </div>
          </div>

          <div class="admin-switches-box" style="margin-bottom: 14px;">
            <label class="admin-switch-row">
              <div>
                <strong>Ro'yxatdan o'tish ochiq</strong>
                <small>Yopilsa yangi foydalanuvchilar ro'yxatdan o'ta olmaydi</small>
              </div>
              <span class="admin-switch">
                <input type="checkbox" id="setRegOpen" ${regOpen ? 'checked' : ''} />
                <span class="admin-switch-slider"></span>
              </span>
            </label>

            <label class="admin-switch-row">
              <div>
                <strong>Pullik kirish (20 000 UZS / 150 KGS)</strong>
                <small>Yoqilsa yangi o'yinchilarga 3 bosqichli to'lov oynasi chiqadi</small>
              </div>
              <span class="admin-switch">
                <input type="checkbox" id="setPaidEntryEnabled" ${paidEnabled ? 'checked' : ''} />
                <span class="admin-switch-slider"></span>
              </span>
            </label>
          </div>

          <!-- Payment Fees & Card Settings -->
          <div class="admin-settings-divider">
            <span class="admin-eyebrow">TO'LOV SUMMALARI VA KARTALAR (KIRISH / VIP)</span>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
            <div class="form-group">
              <label class="form-label" for="setEntryFeeUzs">UZS summa (so'm)</label>
              <input type="number" id="setEntryFeeUzs" class="form-control" min="0" max="10000000" value="${l.entry_fee_uzs !== undefined ? l.entry_fee_uzs : 20000}" required />
            </div>
            <div class="form-group">
              <label class="form-label" for="setEntryFeeKgs">KGS summa (som)</label>
              <input type="number" id="setEntryFeeKgs" class="form-control" min="0" max="1000000" value="${l.entry_fee_kgs !== undefined ? l.entry_fee_kgs : 150}" required />
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="setUzsCardNumber">UZS karta raqami (Uzcard / Humo)</label>
            <input type="text" id="setUzsCardNumber" class="form-control" placeholder="8600 0000 0000 0000" value="${this.escape(l.uzs_card_number || '')}" maxlength="64" autocomplete="off" />
          </div>
          <div class="form-group">
            <label class="form-label" for="setUzsCardOwner">UZS karta egasi</label>
            <input type="text" id="setUzsCardOwner" class="form-control" placeholder="ISM FAMILIYA" value="${this.escape(l.uzs_card_owner || '')}" maxlength="80" autocomplete="off" />
          </div>

          <div class="form-group">
            <label class="form-label" for="setKgsCardNumber">KGS karta / hisob (Mbank / Elkart)</label>
            <input type="text" id="setKgsCardNumber" class="form-control" placeholder="9417 0000 0000 0000" value="${this.escape(l.kgs_card_number || '')}" maxlength="64" autocomplete="off" />
          </div>
          <div class="form-group">
            <label class="form-label" for="setKgsCardOwner">KGS karta egasi</label>
            <input type="text" id="setKgsCardOwner" class="form-control" placeholder="ISM FAMILIYA" value="${this.escape(l.kgs_card_owner || '')}" maxlength="80" autocomplete="off" />
          </div>

          <button type="submit" id="btnSaveSettings" class="pill on" style="width: 100%;">
            Sozlamalarni saqlash
          </button>
        </form>
      </div>

      <!-- Season Lifecycle Card -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">MAVSUM BOSHQARUVI</span>
            <h3>Yakunlash va yangi mavsum</h3>
          </div>
        </div>

        <div class="admin-list-stack">
          <button type="button" class="pill" style="width: 100%; color: var(--win); border-color: rgba(45, 224, 138, 0.35);" onclick="AdminView.completeSeason()">
            Mavsumni yakunlash (Arxivlash)
          </button>

          <button type="button" class="pill on" style="width: 100%; background: linear-gradient(90deg, #10b981, #19c9ff);" onclick="AdminView.startNewSeason()">
            Yangi mavsum boshlash
          </button>

          <button type="button" class="pill" style="width: 100%;" onclick="AdminView.openWebLink()">
            Noutbuk web admin panelini ochish
          </button>
        </div>
      </div>
    `;
  },

  async saveRulesOnly() {
    const textarea = document.getElementById('setGlobalRulesText');
    const btn = document.getElementById('btnSaveRulesOnly');
    const rulesText = (textarea?.value || '').trim();

    if (!rulesText) {
      UI.toast("Qoidalar matni bo'sh bo'lishi mumkin emas.", 'warning');
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${UI.icon('refresh-cw', 15)}<span>Saqlanmoqda...</span>`;
    }
    try {
      const res = await API.adminSaveSettings({ rules_text: rulesText });
      const saved = res.rules_text || rulesText;
      this.state.rulesText = saved;
      if (this.state.league) this.state.league.rules = saved;
      try { window.TelegramService?.haptic('success'); } catch (err) { }
      UI.toast(res.message || 'Qoidalar saqlandi', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) { }
      UI.toast(err.message || 'Qoidalarni saqlashda xatolik', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${UI.icon('check', 15)}<span>Saqlash</span>`;
      }
    }
  },

  async saveLeagueSettings(e) {
    e.preventDefault();
    const btn = document.getElementById('btnSaveSettings');
    const rulesEl = document.getElementById('setGlobalRulesText');
    const rulesText = rulesEl ? rulesEl.value : (this.state.rulesText || this.state.league?.rules || '');
    const payload = {
      id: this.state.league?.id,
      league_code: this.state.activeLeagueCode,
      name: document.getElementById('setLeagueName')?.value?.trim(),
      season: document.getElementById('setLeagueSeason')?.value?.trim(),
      participant_limit: parseInt(document.getElementById('setParticipantLimit')?.value || '14', 10),
      match_duration: parseInt(document.getElementById('setMatchDuration')?.value || '10', 10),
      registration_open: Boolean(document.getElementById('setRegOpen')?.checked),
      paid_entry_enabled: Boolean(document.getElementById('setPaidEntryEnabled')?.checked),
      rules: rulesText,
      rules_text: rulesText,
      entry_fee_uzs: parseInt(document.getElementById('setEntryFeeUzs')?.value || '20000', 10),
      entry_fee_kgs: parseInt(document.getElementById('setEntryFeeKgs')?.value || '150', 10),
      uzs_card_number: document.getElementById('setUzsCardNumber')?.value?.trim() || '',
      uzs_card_owner: document.getElementById('setUzsCardOwner')?.value?.trim() || '',
      kgs_card_number: document.getElementById('setKgsCardNumber')?.value?.trim() || '',
      kgs_card_owner: document.getElementById('setKgsCardOwner')?.value?.trim() || ''
    };

    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }
    try {
      const res = await API.adminSaveLeagueSettings(payload);
      if (res.league?.rules) {
        this.state.rulesText = res.league.rules;
      }
      try { window.TelegramService?.haptic('success'); } catch (err) { }
      UI.toast(res.message || 'Qoidalar va sozlamalar saqlandi', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Sozlamalarni saqlashda xatolik', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Sozlamalarni saqlash'; }
    }
  },

  async completeSeason() {
    const ok = await UI.confirm(
      "Mavsumni rasman yakunlamoqchimisiz? Final jadval va barcha o‘yinlar arxivga saqlanadi.",
      { title: 'Mavsumni yakunlash', confirmText: 'Yakunlash' }
    );
    if (!ok) return;
    try {
      const res = await API.adminCompleteSeason();
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || 'Mavsum yakunlandi va arxivga saqlandi!', 'success', 4500);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async startNewSeason() {
    const ok = await UI.confirm(
      "Yangi mavsum boshlashni tasdiqlaysizmi? Barcha faol o‘yinchilar yangi mavsumga o‘tkaziladi, ochkolar 0 dan boshlanadi.",
      { title: 'Yangi mavsum', confirmText: 'Boshlash' }
    );
    if (!ok) return;
    try {
      const res = await API.adminStartNewSeason();
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || 'Yangi mavsum boshlandi!', 'success', 4500);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  openWebLink() {
    const webUrl = `${window.location.origin}/admin`;
    if (window.Telegram?.WebApp?.openLink) {
      window.Telegram.WebApp.openLink(webUrl);
    } else {
      window.open(webUrl, '_blank', 'noopener,noreferrer');
    }
  },

  closeAdminModal(id) {
    const modal = document.getElementById(id);
    if (modal) {
      modal.classList.add('closing');
      setTimeout(() => modal.remove(), 180);
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.AdminView = AdminView;
