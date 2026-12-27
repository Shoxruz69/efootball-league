/**
 * Admin Panel — Bento Karta Menyusi (Hub -> Ichki Sahifalar)
 * - Faqat tasdiqlangan adminlar (6876312568, 103037146) uchun ochiq (API.checkAdminAuth() majburiy)
 * - Doimiy tepa header: shield-check + Admin Panel + jonli liga holati + o'ngda Liga dropdown (A/B/C/D)
 * - Hub (0 scroll): Tanlangan liga summary kartasi + 2x3 Bento Grid (6 ta karta)
 * - 6 ta ichki sahifa (sticky "← Orqaga" + sarlavha):
 *   1. rounds_scores   — Turlar va Hisob (Turlar boshqaruvi, Nizolar, O'yinlar, 3:0 texnik, Bekor qilish)
 *   2. teams           — Jamoalar (Qidiruv, Qo'shish/Tahrir, Klub, Chetlatilgan, Zaxira)
 *   3. poster          — Kanal Posteri (HD 1080x1350 PNG + Botga yuborish)
 *   4. vip_puskas      — VIP va Puskas (VIP/To'lov cheklari, Ko'chirish so'rovlari, Puskas videolari)
 *   5. rules_settings  — Qoidalar va Sozlama (Rasmiy reglament, Liga parametrlari, Pullik kirish, Mavsum)
 *   6. schedule_import — Taqvim va Import (1/2 davra Berger generatori, Import, ChL/Chellenj setka)
 * - 0 emoji (faqat Lucide SVG), custom dark-mode modal/toast (alert/confirm/prompt yo'q)
 */
const AdminView = {
  state: {
    authorized: false,
    activeLeagueCode: 'A',
    adminView: 'hub', // 'hub' | 'rounds_scores' | 'teams' | 'poster' | 'vip_puskas' | 'rules_settings' | 'schedule_import'
    divisions: [],
    league: null,
    active: [],
    waitlist: [],
    standings: [],
    matches: [],
    roundsInfo: [],
    disputes: [],
    postponedMatches: [],
    payments: [],
    pendingPaymentsCount: 0,
    postpones: [],
    pendingPostponesCount: 0,
    puskasPending: [],
    pendingPuskasCount: 0,
    cups: { ucl: null, challenge: null },
    clubs: [],
    clubCategories: [
      "O'zbekiston", 'Angliya', 'Ispaniya', 'Italiya', 'Germaniya',
      'Fransiya', 'Portugaliya/NL', 'Turkiya', 'Saudiya', 'Amerika', 'Boshqa'
    ],
    clubPickers: {},
    // Draw generator state
    drawRounds: 5,
    drawShuffle: true,
    drawBalance: true,
    drawUserEdited: false,
    // Filters
    playerSearch: '',
    matchRoundFilter: null, // null = default to active current_round; 'all' = all rounds
    // Kanal Posteri Generator state (Admin-only)
    posterLeague: 'A',
    posterType: 'standings', // 'standings' | 'round_announce' | 'round_results' | 'playoff_ucl' | 'playoff_challenge' | 'top_scorers'
    posterRound: null,
    posterPlayoffStage: 'auto', // 'auto' | 'R16' | 'QF' | 'SF' | 'FINAL'
    posterRoundsCache: {},
    rulesText: '',
    notificationSettings: {
      reminders_enabled: true,
      events_enabled: true,
      group_moderation_enabled: true
    },
    subscriptionSettings: {
      enabled: true,
      channel_id: '@efootballleagueuz',
      channel_url: 'https://t.me/efootballleagueuz',
      group_id: '',
      group_url: ''
    },
    premiere: {
      enabled: false,
      rawEnabled: false,
      title: '2-Mavsum (2027) Premyerasi',
      openAt: '',
      openAtInput: '',
      vipOpenAt: '',
      phase: 'open'
    },
    waitingRoom: {
      limit: 50,
      count: 0,
      entries: []
    },
    slotDiagnostics: {
      orphanedSlots: [],
      unassignedPlayers: [],
      activePlayers: []
    },
    reigningTitles: [],
    allActiveParticipants: [],
    seasonPasses: [],
    playoffRoundsData: null,
    playoffRoundsType: null,
    playoffRoundsReqId: 0
  },
  _editMatchTechLoss: false,

  SUBVIEW_META: {
    rounds_scores:   { title: 'Turlar va Hisob',     icon: 'swords' },
    teams:           { title: 'Jamoalar',            icon: 'users' },
    waiting_room:    { title: 'Kutuv zali',          icon: 'clock' },
    poster:          { title: 'Kanal Posteri',       icon: 'image-plus' },
    vip_puskas:      { title: 'VIP va Taqdirlash',   icon: 'crown' },
    rules_settings:  { title: 'Qoidalar va Sozlama', icon: 'scroll-text' },
    schedule_import: { title: 'Taqvim va Import',    icon: 'calendar-range' }
  },

  async render(container) {
    if (window.App?.activeLeagueCode && ['A', 'B', 'C', 'D'].includes(App.activeLeagueCode)) {
      this.state.activeLeagueCode = App.activeLeagueCode;
    }
    this.state.adminView = 'hub';
    const curCode = this.state.activeLeagueCode || 'A';
    const cachedAuth = window.API?.getCachedAdminAuth ? API.getCachedAdminAuth() : null;
    const cachedOverview = window.API?.getCachedAdminOverview ? API.getCachedAdminOverview(curCode) : null;
    const hasCachedReady = Boolean(cachedAuth && cachedAuth.isAdmin && cachedOverview);

    container.innerHTML = `
      <section class="view-section admin-panel-shell admin-bento-shell" id="adminPanelRoot">
        <!-- Clean 2-Row 360px-Safe Admin Panel Header -->
        <header class="admin-topbar admin-topbar-bento" id="adminTopHeader">
          <div class="admin-topbar-row1">
            <div class="admin-topbar-left">
              <button
                class="admin-exit-icon-btn"
                id="adminBackBtn"
                onclick="AdminView.handleTopBack()"
                title="Orqaga"
                aria-label="Orqaga"
                type="button"
              >
                ${UI.icon('arrow-left', 16)}
              </button>
              <span class="admin-shield-badge" aria-hidden="true">${UI.icon('shield-check', 17)}</span>
              <strong class="admin-topbar-title">Admin Panel</strong>
            </div>

            <button
              class="admin-preview-pill-btn"
              id="adminPlayerPreviewTopBtn"
              onclick="App.enterPlayerPreview()"
              title="O'yinchilar oynasi"
              type="button"
            >
              ${UI.icon('eye', 14)}
              <span>O'yinchilar</span>
            </button>
          </div>

          <div class="admin-topbar-row2">
            <div class="admin-topbar-league-wrap">
              <span class="admin-topbar-league-label">TANLANGAN LIGA</span>
              <select
                id="adminLeagueDropdown"
                class="admin-league-select"
                aria-label="Ligani tanlash"
                onchange="AdminView.switchDivision(this.value)"
              >
                ${['A', 'B', 'C', 'D'].map(c => `<option value="${c}" ${c === curCode ? 'selected' : ''}>${c} Liga</option>`).join('')}
                <option value="UCL" ${curCode === 'UCL' ? 'selected' : ''}>ChL (Chempionlar Ligasi)</option>
                <option value="CHALLENGE" ${curCode === 'CHALLENGE' ? 'selected' : ''}>Chellenj Liga</option>
              </select>
            </div>
            <button
              class="admin-icon-btn admin-topbar-refresh-btn"
              onclick="AdminView.loadAdminData(false, { forceRefresh: true })"
              title="Yangilash"
              aria-label="Yangilash"
              type="button"
            >
              ${UI.icon('refresh-cw', 15)}
            </button>
          </div>
          <span class="admin-topbar-league" id="adminTopLeagueName" aria-hidden="true"></span>
        </header>

        <div id="adminBodyArea">
          ${hasCachedReady ? '' : `
            <div class="state-box" style="margin-top: 24px;">
              <div class="spinner"></div>
              <div class="loading-status-text" style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">
                Admin ruxsati tekshirilmoqda...
              </div>
            </div>
          `}
        </div>
      </section>
    `;

    await this.loadAdminData(false);
  },

  handleTopBack() {
    if (this.state.adminView && this.state.adminView !== 'hub') {
      this.openSubView('hub');
      return;
    }
    this.exitAdmin();
  },

  exitAdmin() {
    this.unmount();
    if (window.App) {
      App.navigateTo('profile');
    }
  },

  openSubView(viewName) {
    const valid = ['hub', 'rounds_scores', 'teams', 'waiting_room', 'poster', 'vip_puskas', 'rules_settings', 'schedule_import'];
    if (!valid.includes(viewName)) return;
    if (viewName === 'poster' && (!window.App || App.isAdmin !== true)) {
      UI.toast('Faqat adminlar poster yarata oladi.', 'error');
      return;
    }
    this.state.adminView = viewName;
    try { window.UISound?.tab(); } catch (e) {}
    this.renderDashboardBody(false);
    const main = document.getElementById('mainContent');
    if (main) {
      try { main.scrollTo({ top: 0, behavior: 'auto' }); } catch (e) { main.scrollTop = 0; }
    }
  },

  unmount() {
    const adminNav = document.getElementById('adminBottomNav');
    if (adminNav) adminNav.remove();
    [
      'adminAddPlayerModal',
      'adminEditPlayerModal',
      'adminReplaceSlotModal',
      'adminKickModal',
      'adminPenaltyModal',
      'adminWaitingAssignModal',
      'adminMatchEditModal',
      'adminNextRoundModal',
      'adminImportModal',
      'adminVipModal',
      'adminAwardTitleModal',
      'adminCupMatchModal',
      'adminAiKnowledgeModal',
      'adminCompleteSeasonBlockedModal'
    ].forEach(id => {
      const m = document.getElementById(id);
      if (m) m.remove();
    });
  },

  isPlayoffDivision(code = null) {
    const c = String(code || this.state.activeLeagueCode || '').toUpperCase();
    return c === 'UCL' || c === 'CHALLENGE';
  },

  switchDivision(code) {
    if (!['A', 'B', 'C', 'D', 'UCL', 'CHALLENGE'].includes(code)) return;
    this.state.activeLeagueCode = code;
    this.state.drawUserEdited = false;
    this.state.matchRoundFilter = null;
    try { window.UISound?.tab(); } catch (e) {}

    if (code === 'UCL' || code === 'CHALLENGE') {
      this.state.adminView = 'hub';
      this.loadPlayoffAdminRounds(code, true);
      return;
    }

    if (window.App) App.setActiveLeague(code);
    this.loadAdminData(true);
  },

  applyOverviewState(overview, fromCache = false) {
      this.state.authorized = true;
      this.state.divisions = overview.divisions || [];
      this.state.league = overview.league || null;
      this.state.active = overview.active || [];
      this.state.waitlist = overview.waitlist || [];
      this.state.standings = overview.standings || [];
      this.state.matches = overview.matches || [];
      this.state.roundsInfo = overview.roundsInfo || [];
      this.state.disputes = overview.disputes || [];
      this.state.postponedMatches = overview.postponedMatches || [];
      this.state.payments = overview.payments || [];
      this.state.pendingPaymentsCount = overview.pendingPaymentsCount ?? this.state.payments.filter(p => p.status === 'pending').length;
      this.state.postpones = overview.postpones || [];
      this.state.pendingPostponesCount = overview.pendingPostponesCount ?? this.state.postpones.filter(p => p.status === 'pending').length;
      this.state.puskasPending = overview.puskasPending || [];
      this.state.pendingPuskasCount = overview.pendingPuskasCount ?? this.state.puskasPending.filter(g => g.status === 'pending').length;
      this.state.cups = overview.cups || { ucl: null, challenge: null };
      this.state.clubs = overview.clubs || [];
      if (Array.isArray(overview.clubCategories) && overview.clubCategories.length > 0) {
        this.state.clubCategories = overview.clubCategories;
      }
      this.state.rulesText = overview.rules_text || overview.league?.rules || '';
      if (overview.premiere) {
        this.state.premiere = overview.premiere;
      }
      if (overview.notificationSettings) {
        this.state.notificationSettings = {
          reminders_enabled: overview.notificationSettings.reminders_enabled !== false,
          events_enabled: overview.notificationSettings.events_enabled !== false,
          group_moderation_enabled: overview.notificationSettings.group_moderation_enabled !== false
        };
      }
      if (typeof overview.snowEnabled === 'boolean') {
        this.state.snowEnabled = overview.snowEnabled;
        window.WinterSnow?.setGlobalEnabled?.(overview.snowEnabled);
      }
      if (overview.subscriptionSettings) {
        this.state.subscriptionSettings = overview.subscriptionSettings;
      }
      if (overview.waitingRoom) {
        this.state.waitingRoom = overview.waitingRoom;
      }
      this.state.slotDiagnostics = overview.slotDiagnostics || {
        orphanedSlots: [],
        unassignedPlayers: [],
        activePlayers: []
      };
      this.state.reigningTitles = Array.isArray(overview.reigningTitles) ? overview.reigningTitles : [];
      this.state.allActiveParticipants = Array.isArray(overview.allActiveParticipants) ? overview.allActiveParticipants : [];
      this.state.seasonPasses = Array.isArray(overview.seasonPasses) ? overview.seasonPasses : [];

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
      const leagueStatusTxt = this.state.roundsInfo.length > 0
        ? `${this.state.league?.current_round || 1}-tur faol`
        : "Ro'yxatdan o'tish";
      if (topName) {
        topName.textContent = this.state.league
          ? `${code} Liga • ${leagueStatusTxt}`
          : 'Faol liga topilmadi';
      }
      const leagueSelect = document.getElementById('adminLeagueDropdown');
      if (leagueSelect && leagueSelect.value !== code) {
        leagueSelect.value = code;
      }

      const oldAdminNav = document.getElementById('adminBottomNav');
      if (oldAdminNav) oldAdminNav.remove();

      this.renderDashboardBody(fromCache);
  },

  async loadAdminData(silent = false, opts = {}) {
    const bodyArea = document.getElementById('adminBodyArea');
    if (!bodyArea) return;
    const forceRefresh = Boolean(opts?.forceRefresh);
    const code = this.state.activeLeagueCode || 'A';

    if (this.isPlayoffDivision(code)) {
      await this.loadPlayoffAdminRounds(code, forceRefresh);
      return;
    }

    // 0ms Synchronous Cache-First Render (eliminates spinner flash on Admin Panel open)
    if (!forceRefresh && window.API?.getCachedAdminAuth && window.API?.getCachedAdminOverview) {
      const cachedAuth = API.getCachedAdminAuth();
      const cachedOverview = API.getCachedAdminOverview(code);
      if (cachedAuth && cachedAuth.isAdmin && cachedOverview) {
        const cachedHash = API.hashPayload(cachedOverview);
        this.applyOverviewState(cachedOverview, true);

        // Silent background revalidation; repaint ONLY if payload changed
        API.adminGetOverview(code, { forceRefresh: true, silent: true }).then((freshOverview) => {
          if (window.App?.currentView !== 'admin' || this.state.activeLeagueCode !== code) return;
          if (freshOverview && API.hashPayload(freshOverview) !== cachedHash && document.getElementById('adminBodyArea')) {
            this.applyOverviewState(freshOverview, true);
          }
        }).catch(() => {});
        return;
      }
    }

    try {
      // 1. Strict server-side Admin Auth check
      const auth = await API.checkAdminAuth(forceRefresh ? { forceRefresh: true } : {}).catch(() => ({ isAdmin: false }));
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

      // 2. Fetch full admin overview for active division
      const overview = await API.adminGetOverview(code, forceRefresh ? { forceRefresh: true } : {});
      if (window.App?.currentView !== 'admin' || this.state.activeLeagueCode !== code) return;
      this.applyOverviewState(overview, false);
    } catch (err) {
      console.error('Admin panel yuklash xatosi:', err);
      if (!silent && bodyArea) {
        bodyArea.innerHTML = `
          <div class="state-box" style="margin-top: 20px;">
            <h3 style="color: var(--loss);">Admin paneliga ulanib bo'lmadi</h3>
            <p>${this.escape(err.message || 'Server xatosi')}</p>
            <button class="pill on" onclick="AdminView.loadAdminData(false, { forceRefresh: true })" type="button">Qayta urinish</button>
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

  getVipPuskasPendingCount() {
    return (this.state.pendingPaymentsCount || 0)
      + (this.state.pendingPostponesCount || 0)
      + (this.state.pendingPuskasCount || 0);
  },

  getLeagueFormatLabel() {
    const l = this.state.league;
    const code = this.state.activeLeagueCode || 'A';
    const totRounds = this.state.roundsInfo.length || l?.total_rounds || 0;
    const limit = l?.participant_limit || (code === 'A' ? 14 : 10);
    if (totRounds > limit || code === 'A') return '2-davra';
    return '1-davra';
  },

  // Backward-compatible tab switcher alias (maps old tab keys to new Bento sub-views)
  switchTab(tabName) {
    const map = {
      rounds: 'rounds_scores',
      players: 'teams',
      matches: 'rounds_scores',
      settings: 'rules_settings'
    };
    this.openSubView(map[tabName] || 'hub');
  },

  renderDashboardBody(fromCache = false) {
    const bodyArea = document.getElementById('adminBodyArea');
    if (!bodyArea) return;

    if (!this.state.adminView || this.state.adminView === 'hub') {
      this.renderHubScreen(bodyArea, fromCache);
      return;
    }

    const v = this.state.adminView;
    const meta = this.SUBVIEW_META[v] || { title: 'Admin', icon: 'settings' };
    const isAdminFlag = Boolean(window.App && App.isAdmin === true);
    const navItems = [
      { key: 'hub', label: 'Umumiy', icon: 'shield-check' },
      { key: 'rounds_scores', label: 'Turlar', icon: 'swords', alert: (this.state.disputes || []).length > 0 },
      { key: 'teams', label: 'Jamoalar', icon: 'users', alert: (this.state.slotDiagnostics?.orphanedSlots || []).length > 0 },
      { key: 'vip_puskas', label: 'VIP', icon: 'crown', alert: this.getVipPuskasPendingCount() > 0 },
      ...(isAdminFlag ? [{ key: 'poster', label: 'Poster', icon: 'image-plus' }] : []),
      { key: 'rules_settings', label: 'Sozlama', icon: 'scroll-text' },
      { key: 'schedule_import', label: 'Taqvim', icon: 'calendar-range' },
      { key: 'waiting_room', label: 'Kutuv', icon: 'clock' }
    ];

    bodyArea.innerHTML = `
      <div class="admin-subpage-wrap motion-view-enter" id="adminSubpageWrap">
        <div class="admin-subpage-header" id="adminSubpageHeader">
          <button type="button" class="admin-sub-back-btn" id="adminSubBackBtn" onclick="AdminView.openSubView('hub')">
            ${UI.icon('arrow-left', 15)}
            <span>Orqaga</span>
          </button>
          <div class="admin-sub-title">
            ${UI.icon(meta.icon, 16)}
            <h2>${this.escape(meta.title)}</h2>
          </div>
        </div>
        <div class="admin-sliding-tabs" id="adminSlidingTabs" role="tablist" aria-label="Admin bo'limlari">
          <div class="admin-sliding-indicator" aria-hidden="true"></div>
          ${navItems.map(item => `
            <button
              type="button"
              class="admin-sliding-tab-btn ${item.key === v ? 'is-active' : ''}"
              role="tab"
              aria-selected="${item.key === v ? 'true' : 'false'}"
              onclick="AdminView.openSubView('${item.key}')"
            >
              ${item.alert ? '<span class="admin-pulse-dot is-danger" aria-hidden="true"></span>' : UI.icon(item.icon, 13)}
              <span>${this.escape(item.label)}</span>
            </button>
          `).join('')}
        </div>
        <div id="adminTabPanel" class="admin-subpage-content"></div>
      </div>
    `;

    this.renderTabContent(fromCache);
    try { window.Motion?.updateSlidingTabs('adminSlidingTabs'); } catch (e) {}
  },

  /**
   * 2-Variant: Compact 0-Scroll Bento Hub Screen
   */
  renderHubScreen(container, fromCache = false) {
    const l = this.state.league || {};
    const code = this.state.activeLeagueCode || 'A';
    const activeCount = this.state.active.length;
    const limit = l.participant_limit || (code === 'A' ? 14 : 10);
    const curRound = l.current_round || 1;
    const hasRounds = this.state.roundsInfo.length > 0;
    const formatLabel = this.getLeagueFormatLabel();
    const disputesCount = (this.state.disputes || []).length;
    const postponedCount = (this.state.postponedMatches || []).filter(m => m.status === 'postponed').length;
    const waitlistCount = (this.state.waitlist || []).length;
    const orphanCount = (this.state.slotDiagnostics?.orphanedSlots || []).length;
    const vipPuskasCount = this.getVipPuskasPendingCount();
    const isAdminFlag = Boolean(window.App && App.isAdmin === true);

    const roundCompleted = Boolean(l.round_completed);
    const roundsSubtitle = hasRounds
      ? (roundCompleted
          ? `${curRound}-tur yakunlandi`
          : (postponedCount > 0 ? `${curRound}-tur • ${postponedCount} qoldirilgan` : `${curRound}-tur faol`))
      : "Taqvim yo'q";
    const teamsSubtitle = orphanCount > 0
      ? `${activeCount}/${limit} • ${orphanCount} bo'sh slot`
      : `${activeCount}/${limit} jamoa`;
    const vipSubtitle = vipPuskasCount > 0
      ? `${vipPuskasCount} ta so'rov`
      : "So'rov yo'q";

    const totalMatches = (this.state.matches || []).length;
    const wrCount = Number(this.state.waitingRoom?.count) || 0;
    const wrLimit = Number(this.state.waitingRoom?.limit) || 50;

    container.innerHTML = `
      <div class="admin-hub-wrap motion-view-enter" id="adminHubRoot">
        <!-- 1. Compact Selected League Summary Card -->
        <div class="admin-hub-hero" id="adminHubSummaryCard">
          <div class="admin-hub-hero-info">
            <span class="admin-eyebrow">TANLANGAN LIGA</span>
            <h2>${this.escape(l.name || `${code} Liga`)}</h2>
            <div class="admin-hub-meta-pills">
              <span class="admin-hub-pill">${this.escape(formatLabel)}</span>
              <span class="admin-hub-pill"><span data-admin-kpi="${activeCount}">${activeCount}</span>/${limit} jamoa</span>
              <span class="admin-hub-pill is-accent">${hasRounds ? `<span data-admin-kpi="${curRound}">${curRound}</span>-tur` : "Ro'yxat"}</span>
              ${totalMatches > 0 ? `<span class="admin-hub-pill"><span data-admin-kpi="${totalMatches}">${totalMatches}</span> o'yin</span>` : ''}
            </div>
          </div>
          <div class="admin-hub-letter" aria-hidden="true">${this.escape(code)}</div>
        </div>

        <!-- 1.5 Quick Admin Tools: Player View Preview + Manual AI Health Check -->
        <div class="admin-quick-tools-row">
          <button type="button" class="admin-quick-tool-btn is-preview" onclick="App.enterPlayerPreview()">
            ${UI.icon('eye', 15)}
            <span>O'yinchilar oynasi</span>
          </button>
          <button type="button" class="admin-quick-tool-btn is-ai" id="adminHubAiCheckBtn" onclick="AdminView.triggerAiHealthCheck(this)">
            ${UI.icon('activity', 15)}
            <span>AI Tekshiruvni boshlash</span>
          </button>
        </div>

        <!-- 2. 2-Column Bento Menu Grid (6 Cards, 0 Scroll) -->
        <div class="admin-bento-grid" id="adminBentoGrid">
          <button type="button" class="admin-bento-card" data-bento="rounds_scores" onclick="AdminView.openSubView('rounds_scores')">
            <div class="admin-bento-top">
              <span class="admin-bento-icon is-cyan">${UI.icon('swords', 20)}</span>
              ${disputesCount > 0 ? `<span class="admin-bento-badge is-danger"><span class="admin-pulse-dot is-danger" aria-hidden="true"></span><span data-admin-kpi="${disputesCount}">${disputesCount}</span></span>` : ''}
            </div>
            <strong class="admin-bento-title">Turlar va Hisob</strong>
            <span class="admin-bento-sub">${this.escape(roundsSubtitle)}</span>
          </button>

          <button type="button" class="admin-bento-card" data-bento="teams" onclick="AdminView.openSubView('teams')">
            <div class="admin-bento-top">
              <span class="admin-bento-icon is-blue">${UI.icon('users', 20)}</span>
              ${orphanCount > 0
                ? `<span class="admin-bento-badge is-danger"><span class="admin-pulse-dot is-danger" aria-hidden="true"></span><span data-admin-kpi="${orphanCount}">${orphanCount}</span></span>`
                : (waitlistCount > 0 ? `<span class="admin-bento-badge is-info">+<span data-admin-kpi="${waitlistCount}">${waitlistCount}</span></span>` : '')}
            </div>
            <strong class="admin-bento-title">Jamoalar</strong>
            <span class="admin-bento-sub">${this.escape(teamsSubtitle)}</span>
          </button>

          ${isAdminFlag ? `
            <button type="button" class="admin-bento-card" data-bento="poster" onclick="AdminView.openSubView('poster')">
              <div class="admin-bento-top">
                <span class="admin-bento-icon is-accent">${UI.icon('image-plus', 20)}</span>
                <span class="admin-bento-tag">4:5</span>
              </div>
              <strong class="admin-bento-title">Kanal Posteri</strong>
              <span class="admin-bento-sub">HD PNG + Bot</span>
            </button>
          ` : ''}

          <button type="button" class="admin-bento-card" data-bento="vip_puskas" onclick="AdminView.openSubView('vip_puskas')">
            <div class="admin-bento-top">
              <span class="admin-bento-icon is-gold">${UI.icon('crown', 20)}</span>
              ${vipPuskasCount > 0 ? `<span class="admin-bento-badge is-danger"><span class="admin-pulse-dot is-danger" aria-hidden="true"></span><span data-admin-kpi="${vipPuskasCount}">${vipPuskasCount}</span></span>` : `<span class="admin-bento-tag" data-admin-kpi="${(this.state.reigningTitles || []).length}">${(this.state.reigningTitles || []).length}</span>`}
            </div>
            <strong class="admin-bento-title">VIP va Taqdirlash</strong>
            <span class="admin-bento-sub">${this.escape(vipPuskasCount > 0 ? vipSubtitle : `${(this.state.reigningTitles || []).length} ta chempion • Puskas`)}</span>
          </button>

          <button type="button" class="admin-bento-card" data-bento="rules_settings" onclick="AdminView.openSubView('rules_settings')">
            <div class="admin-bento-top">
              <span class="admin-bento-icon is-win">${UI.icon('scroll-text', 20)}</span>
            </div>
            <strong class="admin-bento-title">Qoidalar va Sozlama</strong>
            <span class="admin-bento-sub">Reglament</span>
          </button>

          <button type="button" class="admin-bento-card" data-bento="schedule_import" onclick="AdminView.openSubView('schedule_import')">
            <div class="admin-bento-top">
              <span class="admin-bento-icon is-purple">${UI.icon('calendar-range', 20)}</span>
            </div>
            <strong class="admin-bento-title">Taqvim va Import</strong>
            <span class="admin-bento-sub">1/2 davra</span>
          </button>

          <button type="button" class="admin-bento-card" data-bento="waiting_room" onclick="AdminView.openSubView('waiting_room')" style="grid-column:1 / -1;min-height:82px;flex-direction:row;align-items:center;gap:12px;">
            <span class="admin-bento-icon is-cyan" style="margin:0;">${UI.icon('clock', 20)}</span>
            <div style="flex:1;min-width:0;">
              <strong class="admin-bento-title" style="margin:0;">Kutuv zali (Navbat)</strong>
              <span class="admin-bento-sub"><span data-admin-kpi="${wrCount}">${wrCount}</span> / ${wrLimit} kishi navbatda</span>
            </div>
            ${wrCount > 0 ? `<span class="admin-bento-badge is-info"><span class="admin-pulse-dot is-warn" aria-hidden="true"></span><span data-admin-kpi="${wrCount}">${wrCount}</span></span>` : `<span class="admin-bento-tag">${wrLimit}</span>`}
          </button>
        </div>

        <!-- 3. Compact Championship Celebration Preview Card (Admin-only, Zero Emojis) -->
        ${isAdminFlag ? `
          <div class="admin-celebration-test-card" id="adminCelebrationTestCard">
            <div class="admin-celebration-test-head">
              <span class="admin-celebration-test-title">
                ${UI.icon('award', 16)}
                <span>Taqdirlash animatsiyasi (Test)</span>
              </span>
              <span class="admin-bento-tag">60fps</span>
            </div>
            <div class="admin-celebration-test-btns">
              <button
                type="button"
                class="admin-celebration-test-btn is-ucl"
                id="btnAdminTestCelebrationUcl"
                onclick="if(window.Celebration) Celebration.preview('UCL')"
              >
                ${UI.icon('trophy', 15)}
                <span>ChL Chempioni — Test ko‘rish</span>
              </button>
              <button
                type="button"
                class="admin-celebration-test-btn is-challenge"
                id="btnAdminTestCelebrationChallenge"
                onclick="if(window.Celebration) Celebration.preview('CHALLENGE')"
              >
                ${UI.icon('shield', 15)}
                <span>Chellenj G‘olibi — Test ko‘rish</span>
              </button>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    // Visible 35ms waterfall stagger on Bento cards + KPI count-up
    if (window.Motion) {
      Motion.observeStagger(container, '.admin-bento-card', { stepMs: 35, maxItems: 10 });
      if (!fromCache) {
        container.querySelectorAll('[data-admin-kpi]').forEach((el) => {
          const val = parseInt(el.getAttribute('data-admin-kpi') || '0', 10);
          if (val > 0) Motion.countUp(el, val, { duration: 360 });
        });
      }
    }
  },

  renderTabContent(fromCache = false) {
    const panel = document.getElementById('adminTabPanel');
    if (!panel) return;

    const v = this.state.adminView;
    if (v === 'rounds_scores') {
      this.renderRoundsScoresPage(panel);
    } else if (v === 'teams') {
      this.renderPlayersTab(panel);
    } else if (v === 'waiting_room') {
      this.renderWaitingRoomPage(panel);
    } else if (v === 'poster') {
      this.renderPosterPage(panel);
    } else if (v === 'vip_puskas') {
      this.renderVipPuskasPage(panel);
    } else if (v === 'rules_settings') {
      this.renderSettingsTab(panel);
    } else if (v === 'schedule_import') {
      this.renderScheduleImportPage(panel);
    }

    if (window.Motion) {
      Motion.observeStagger(panel, '.admin-card', { stepMs: 35, maxItems: 10 });
    }
  },

  renderPosterPage(panel) {
    if (!window.App || App.isAdmin !== true) {
      panel.innerHTML = `<div class="admin-card"><div class="admin-empty-text">Faqat adminlar uchun ruxsat etilgan.</div></div>`;
      return;
    }
    const code = this.state.activeLeagueCode || 'A';
    const curRound = this.state.league?.current_round || 1;
    const journalistCard = `
      <div class="admin-card" id="adminAiJournalistCard" style="margin-bottom:14px;">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">AI KANAL JURNALISTI (@efootballleagueuz)</span>
            <h3 style="display:flex;align-items:center;gap:7px;">
              ${UI.icon('file-text', 16)}
              <span>AI Post Generator (${this.escape(code)} Liga • ${curRound}-tur)</span>
            </h3>
          </div>
          <span class="admin-badge badge-cyan">TASDIQ BILAN</span>
        </div>
        <p style="font-size:12px;color:var(--text-secondary);margin:0 0 12px;line-height:1.45;">
          Postlar avtomatik kanalga chiqmaydi — avval Telegram botingizga <b>Kanalga chiqarish / Bekor qilish</b> tugmalari bilan yuboriladi.
        </p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <button type="button" id="btnAiMotw" class="pill on" style="min-height:40px;font-size:12.5px;display:inline-flex;align-items:center;justify-content:center;gap:6px;" onclick="AdminView.generateAiJournalistPost('motw', this)">
            ${UI.icon('flame', 15)}
            <span>Markaziy o'yin anonsi</span>
          </button>
          <button type="button" id="btnAiRecap" class="pill" style="min-height:40px;font-size:12.5px;display:inline-flex;align-items:center;justify-content:center;gap:6px;" onclick="AdminView.generateAiJournalistPost('recap', this)">
            ${UI.icon('file-text', 15)}
            <span>AI Tur Sharhi yaratish</span>
          </button>
        </div>
        <div id="adminAiJournalistPreview" style="margin-top:10px;"></div>
      </div>
    `;
    panel.innerHTML = journalistCard + this.renderPosterGeneratorCardHtml();
  },

  async generateAiJournalistPost(kind, btnEl) {
    const code = this.state.activeLeagueCode || 'A';
    const round = this.state.league?.current_round || 1;
    const prevHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerHTML = `${UI.icon('refresh-cw', 14)} <span>Yaratilmoqda...</span>`;
    }
    try {
      const res = kind === 'motw'
        ? await API.adminGenerateMotw({ league_code: code, round })
        : await API.adminGenerateRoundRecap({ league_code: code, round });
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(res.message || 'Post tayyorlandi va Telegram botingizga yuborildi!', 'success', 4200);
      const box = document.getElementById('adminAiJournalistPreview');
      if (box && res.postHtml) {
        const plainPreview = String(res.postHtml).replace(/<[^>]+>/g, '');
        box.innerHTML = `
          <div style="background:rgba(255,255,255,0.03);border:1px solid rgba(25,201,255,0.22);border-radius:12px;padding:12px;font-size:12px;line-height:1.5;color:#dbe4f3;white-space:pre-wrap;">${this.escape(plainPreview)}</div>
          <div style="font-size:11.5px;color:var(--win);margin-top:6px;">Telegram botingizga tasdiqlash tugmasi bilan yuborildi (#${res.draftId || ''}).</div>
        `;
      }
    } catch (err) {
      UI.toast(err.message || 'AI post yaratishda xatolik', 'warning', 4000);
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.innerHTML = prevHtml;
      }
    }
  },

  // =========================================================================
  // SUB-PAGE 7: KUTUV ZALI (50-SEAT GLOBAL WAITING ROOM MANAGEMENT)
  // =========================================================================
  renderWaitingRoomPage(panel) {
    const wr = this.state.waitingRoom || { limit: 50, count: 0, entries: [] };
    const entries = Array.isArray(wr.entries) ? wr.entries : [];
    const limit = Number(wr.limit) || 50;

    panel.innerHTML = `
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">GLOBAL NAVBAT • KUTUV ZALI</span>
            <h3>Kutuv zali (${entries.length} / ${limit})</h3>
          </div>
          <span class="admin-badge badge-cyan">${Math.max(0, limit - entries.length)} bo'sh</span>
        </div>

        <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;">
          <label for="adminWaitingRoomLimitInput" style="font-size:12px;color:var(--text-secondary);white-space:nowrap;">Maksimal limit:</label>
          <input type="number" id="adminWaitingRoomLimitInput" class="form-control" min="1" max="1000" value="${limit}" style="max-width:96px;padding:7px 10px;" />
          <button type="button" class="pill on" style="padding:7px 14px;min-height:36px;font-size:12px;" onclick="AdminView.saveWaitingRoomLimit()">Saqlash</button>
        </div>

        ${entries.length === 0 ? `
          <div class="admin-empty-text">Hozirda kutuv zalida hech kim yo'q.</div>
        ` : `
          <div class="admin-list-stack">
            ${entries.map(item => {
              const nameTxt = item.first_name || (item.username ? `@${item.username}` : `ID_${item.telegram_id}`);
              const userTxt = item.username ? `@${this.escape(item.username)}` : '@username yo‘q';
              const dtTxt = this.formatShortDate(item.created_at);
              return `
                <div class="admin-player-card" id="wrEntryCard_${item.id}">
                  <div class="admin-player-info">
                    <div class="admin-player-name-row">
                      <span class="admin-badge badge-cyan">#${item.position}</span>
                      <strong>${this.escape(nameTxt)}</strong>
                    </div>
                    <div class="admin-player-meta">
                      ${userTxt} • ID: ${this.escape(item.telegram_id)}${dtTxt ? ` • ${this.escape(dtTxt)}` : ''}
                    </div>
                    ${item.favorite_club ? `<div style="font-size:11.5px;color:var(--cyan);margin-top:3px;">Sevimli klub: <b>${this.escape(item.favorite_club)}</b></div>` : ''}
                  </div>
                  <div class="admin-player-actions" style="flex-direction:column;align-items:stretch;gap:5px;">
                    <button type="button" class="admin-mini-btn btn-win-outline" onclick="AdminView.openWaitingAssignModal(${item.id})">Ligaga qo'shish</button>
                    <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.deleteWaitingRoomEntry(${item.id})">O'chirish</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `;
  },

  async saveWaitingRoomLimit() {
    const val = parseInt(document.getElementById('adminWaitingRoomLimitInput')?.value || '50', 10);
    if (!Number.isFinite(val) || val < 1 || val > 1000) {
      UI.toast("Limit 1 dan 1000 gacha bo'lishi kerak.", 'warning');
      return;
    }
    try {
      const res = await API.adminUpdateWaitingRoomLimit(val);
      UI.toast(res.message || 'Limit yangilandi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Limitni saqlashda xatolik', 'error');
    }
  },

  openWaitingAssignModal(entryId) {
    const entry = (this.state.waitingRoom?.entries || []).find(x => x.id === entryId);
    if (!entry) return;
    this.closeAdminModal('adminWaitingAssignModal');
    this.initAdminClubPicker('wrassign', '', null);
    const curCode = this.state.activeLeagueCode || 'A';
    const displayName = entry.username ? `@${entry.username}` : (entry.first_name || `ID_${entry.telegram_id}`);
    const divs = this.state.divisions || [];

    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminWaitingAssignModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminWaitingAssignModal')">
        <div class="modal-dialog" style="max-width:440px;text-align:left;">
          <span class="admin-eyebrow">KUTUV ZALIDAN QABUL (#${entry.position})</span>
          <h3 style="margin-top:3px;">${this.escape(displayName)}</h3>
          <p style="margin-bottom:10px;">${entry.favorite_club ? `Sevimli klubi: <b>${this.escape(entry.favorite_club)}</b>. ` : ''}Liga va bo'sh klubni tanlang:</p>

          <form onsubmit="AdminView.submitWaitingAssign(event, ${entry.id})">
            <div class="form-group">
              <label class="form-label" for="wrAssignLeagueSelect">Liga</label>
              <select id="wrAssignLeagueSelect" class="form-control">
                ${['A', 'B', 'C', 'D'].map(c => {
                  const d = divs.find(x => x.code === c);
                  const cntTxt = d ? ` (${d.active_count}/${d.participant_limit})` : '';
                  return `<option value="${c}" ${c === curCode ? 'selected' : ''}>${c} Liga${cntTxt}</option>`;
                }).join('')}
              </select>
            </div>

            <div class="form-group">
              <label class="form-label">Bo'sh klubni tanlang</label>
              ${this.renderAdminClubPickerHtml('wrassign', 'wrAssignClubId')}
            </div>

            <div class="ui-dialog-actions">
              <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminWaitingAssignModal')">Bekor qilish</button>
              <button type="submit" id="btnSubmitWrAssign" class="pill on ui-dialog-btn">Ligaga qo'shish</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  async submitWaitingAssign(e, entryId) {
    e.preventDefault();
    const league_code = document.getElementById('wrAssignLeagueSelect')?.value || 'A';
    const club_id = document.getElementById('wrAssignClubId')?.value || '';
    if (!club_id) {
      UI.toast("Iltimos, avval bo'sh klubni tanlang.", 'warning');
      return;
    }
    const btn = document.getElementById('btnSubmitWrAssign');
    if (btn) { btn.disabled = true; btn.textContent = "Qo'shilmoqda..."; }
    try {
      const res = await API.adminAssignWaitingRoom(entryId, { league_code, club_id });
      this.closeAdminModal('adminWaitingAssignModal');
      try { window.TelegramService?.haptic('success'); } catch (e2) {}
      UI.toast(res.message || "O'yinchi ligaga qo'shildi!", 'success', 4500);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "Qo'shishda xatolik", 'error');
      if (btn) { btn.disabled = false; btn.textContent = "Ligaga qo'shish"; }
    }
  },

  async deleteWaitingRoomEntry(entryId) {
    const ok = await UI.confirm("Ushbu foydalanuvchini kutuv zalidan o'chirmoqchimisiz?", {
      title: "Kutuv zalidan o'chirish",
      confirmText: "O'chirish",
      danger: true
    });
    if (!ok) return;
    try {
      const res = await API.adminDeleteWaitingRoom(entryId);
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`wrEntryCard_${entryId}`);
      }
      UI.toast(res.message || "O'chirildi", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "O'chirishda xatolik", 'error');
    }
  },

  // =========================================================================
  // KANAL POSTERI GENERATOR CARD (STRICTLY ADMIN-ONLY, ZERO EMOJIS)
  // =========================================================================
  renderPosterGeneratorCardHtml() {
    if (!window.App || App.isAdmin !== true) return '';

    const pLeague = this.state.posterLeague || this.state.activeLeagueCode || 'A';
    const pType = this.state.posterType || 'standings';
    const pStage = this.state.posterPlayoffStage || 'auto';
    const isPlayoffType = pType === 'playoff_ucl' || pType === 'playoff_challenge';
    const isRoundType = pType === 'round_announce' || pType === 'round_results' || pType === 'round';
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
          <span class="admin-badge badge-cyan">4:5 HD</span>
        </div>

        <div class="poster-gen-label">Poster turi</div>
        <div class="poster-type-grid poster-type-grid-6" id="posterTypeGrid">
          <button
            type="button"
            class="poster-type-btn ${pType === 'standings' ? 'active' : ''}"
            id="btnPosterTypeStandings"
            onclick="AdminView.selectPosterType('standings')"
          >
            ${UI.icon('trophy', 15)}
            <div>
              <strong>Turnir Jadvali</strong>
              <small>ChL va Chellenj zonalari</small>
            </div>
          </button>

          <button
            type="button"
            class="poster-type-btn ${pType === 'round_announce' ? 'active' : ''}"
            id="btnPosterTypeAnnounce"
            onclick="AdminView.selectPosterType('round_announce')"
          >
            ${UI.icon('calendar-days', 15)}
            <div>
              <strong>Tur Anonsi</strong>
              <small>VS juftliklar, 23:30 muddat</small>
            </div>
          </button>

          <button
            type="button"
            class="poster-type-btn ${(pType === 'round_results' || pType === 'round') ? 'active' : ''}"
            id="btnPosterTypeResults"
            onclick="AdminView.selectPosterType('round_results')"
          >
            ${UI.icon('swords', 15)}
            <div>
              <strong>Tur Natijalari</strong>
              <small>Hisoblar, 0:3 va qoldirilgan</small>
            </div>
          </button>

          <button
            type="button"
            class="poster-type-btn ${pType === 'top_scorers' ? 'active' : ''}"
            id="btnPosterTypeTopScorers"
            onclick="AdminView.selectPosterType('top_scorers')"
          >
            ${UI.icon('flame', 15)}
            <div>
              <strong>To‘purarlar</strong>
              <small>Oltin Butsa • Top-10 gollar</small>
            </div>
          </button>

          <button
            type="button"
            class="poster-type-btn ${pType === 'playoff_ucl' ? 'active' : ''}"
            id="btnPosterTypeUcl"
            onclick="AdminView.selectPosterType('playoff_ucl')"
          >
            ${UI.icon('crown', 15)}
            <div>
              <strong>ChL Pley-off</strong>
              <small>1/8, 1/4, 1/2 va Final</small>
            </div>
          </button>

          <button
            type="button"
            class="poster-type-btn ${pType === 'playoff_challenge' ? 'active' : ''}"
            id="btnPosterTypeChallenge"
            onclick="AdminView.selectPosterType('playoff_challenge')"
          >
            ${UI.icon('shield', 15)}
            <div>
              <strong>Chellenj Liga</strong>
              <small>Pley-off bosqich juftliklari</small>
            </div>
          </button>
        </div>

        ${!isPlayoffType ? `
          <div class="poster-gen-label" style="margin-top:12px;">Liga tanlash</div>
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
        ` : `
          <div class="poster-round-select-wrap" id="posterPlayoffStageWrap">
            <label class="poster-gen-label" for="posterPlayoffStageSelect" style="margin-top:12px;">Bosqichni tanlang</label>
            <select
              id="posterPlayoffStageSelect"
              class="form-control poster-round-select"
              onchange="AdminView.selectPosterPlayoffStage(this.value)"
            >
              <option value="auto" ${pStage === 'auto' ? 'selected' : ''}>Avtomatik (Joriy faol bosqich)</option>
              <option value="R16" ${pStage === 'R16' ? 'selected' : ''}>1/8 Final</option>
              <option value="QF" ${pStage === 'QF' ? 'selected' : ''}>1/4 Final (Chorak final)</option>
              <option value="SF" ${pStage === 'SF' ? 'selected' : ''}>1/2 Final (Yarim final)</option>
              <option value="FINAL" ${pStage === 'FINAL' ? 'selected' : ''}>Final</option>
            </select>
          </div>
        `}

        ${isRoundType ? `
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
    if (window.UISound && typeof UISound.tap === 'function') UISound.tap();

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
    const normalized = type === 'round' ? 'round_results' : type;
    const allowed = ['standings', 'round_announce', 'round_results', 'top_scorers', 'playoff_ucl', 'playoff_challenge'];
    if (!allowed.includes(normalized)) return;
    this.state.posterType = normalized;
    if (window.UISound && typeof UISound.tap === 'function') UISound.tap();

    const pLeague = this.state.posterLeague || this.state.activeLeagueCode || 'A';
    const cached = this.state.posterRoundsCache[pLeague];
    if ((normalized === 'round_announce' || normalized === 'round_results') && (!this.state.posterRound || !(cached?.roundsInfo || []).some(r => r.round === Number(this.state.posterRound)))) {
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

  selectPosterPlayoffStage(val) {
    const allowed = ['auto', 'R16', 'QF', 'SF', 'FINAL'];
    if (allowed.includes(String(val))) {
      this.state.posterPlayoffStage = String(val);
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

    if (type === 'playoff_ucl') {
      const stEl = document.getElementById('posterPlayoffStageSelect');
      const stVal = stEl ? stEl.value : (this.state.posterPlayoffStage || 'auto');
      return PosterGenerator.openPlayoffPoster('UCL', stVal === 'auto' ? null : stVal);
    }
    if (type === 'playoff_challenge') {
      const stEl = document.getElementById('posterPlayoffStageSelect');
      const stVal = stEl ? stEl.value : (this.state.posterPlayoffStage || 'auto');
      return PosterGenerator.openPlayoffPoster('CHALLENGE', stVal === 'auto' ? null : stVal);
    }
    if (type === 'top_scorers') {
      return PosterGenerator.openTopScorersPoster(leagueCode);
    }

    const roundEl = document.getElementById('posterRoundSelect');
    const roundNumber = roundEl ? parseInt(roundEl.value, 10) : (this.state.posterRound || this.state.league?.current_round || 1);

    await PosterGenerator.generateAndPreview({ leagueCode, type, roundNumber });
  },

  // =========================================================================
  // SUB-PAGE 6: TAQVIM VA IMPORT (1/2 Davra Berger + Import + ChL/Chellenj)
  // =========================================================================
  renderScheduleImportPage(panel) {
    const n = this.state.active.length;
    const code = this.state.activeLeagueCode || 'A';
    const oneCycle = n >= 2 ? (n % 2 === 0 ? n - 1 : n) : 5;
    const twoCycle = Math.min(30, oneCycle * 2);
    const roundsVal = Math.min(Math.max(parseInt(this.state.drawRounds, 10) || 1, 1), 30);
    const perRound = Math.floor(n / 2);
    const totalMatchesEst = perRound * roundsVal;
    const isOdd = n >= 2 && n % 2 !== 0;

    const quickChips = [
      { label: `1 davra (${oneCycle})`, val: oneCycle },
      { label: `2 davra (${twoCycle})`, val: twoCycle },
      { label: '3 tur', val: 3 },
      { label: '5 tur', val: 5 },
      { label: '10 tur', val: 10 }
    ];

    const ucl = this.state.cups?.ucl;
    const challenge = this.state.cups?.challenge;

    panel.innerHTML = `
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

      <!-- Bulk Resume / Import Card -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">DAVOM ETTIRISH / IMPORT • ${code} LIGA</span>
            <h3>Kelgan joyidan import qilish</h3>
          </div>
        </div>
        <p style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;line-height:1.45;">
          Davom etayotgan ligalarning jamoalari, o'ynalgan turlari va ochkolarini CSV / matn formatida bir martada yuklash.
        </p>
        <button type="button" class="pill on" style="width:100%;" onclick="AdminView.openImportModal()">
          ${UI.icon('upload', 15)}
          <span>Import oynasini ochish</span>
        </button>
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

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
          <button type="button" class="admin-mini-btn btn-accent" style="padding:8px;display:inline-flex;align-items:center;justify-content:center;gap:5px;" onclick="AdminView.exitToPlayoffs('UCL')">
            <span>ChL Setkani ochish</span>
            ${UI.icon('arrow-right', 13)}
          </button>
          <button type="button" class="admin-mini-btn" style="padding:8px;display:inline-flex;align-items:center;justify-content:center;gap:5px;" onclick="AdminView.exitToPlayoffs('CHALLENGE')">
            <span>Chellenj Setkani ochish</span>
            ${UI.icon('arrow-right', 13)}
          </button>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px;">
          <button type="button" class="admin-mini-btn btn-danger-outline" id="btnResetUcl" style="padding:8px;display:inline-flex;align-items:center;justify-content:center;gap:5px;" onclick="AdminView.openResetPlayoffModal('UCL')">
            ${UI.icon('trash-2', 13)}
            <span>ChL Qur'ani tozalash</span>
          </button>
          <button type="button" class="admin-mini-btn btn-danger-outline" id="btnResetChallenge" style="padding:8px;display:inline-flex;align-items:center;justify-content:center;gap:5px;" onclick="AdminView.openResetPlayoffModal('CHALLENGE')">
            ${UI.icon('trash-2', 13)}
            <span>Chellenj tozalash</span>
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
    const seedRule = isChallenge ? '5 vs 8 va 6 vs 7' : '1 vs 4 va 2 vs 3';

    UI.modal('adminGeneratePlayoffModal', `
      <div class="pp-modal-head">
        <span class="admin-badge ${isChallenge ? 'badge-win' : 'badge-cyan'}">${UI.icon(isChallenge ? 'shield' : 'trophy', 13)} <span>UEFA SEEDING • ${this.escape(title)}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('adminGeneratePlayoffModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:6px;">${this.escape(title)} qur'asini tuzish</h3>
      <p style="font-size:12.5px;color:var(--text-secondary);line-height:1.45;margin-bottom:12px;">
        Qat'iy UEFA qoidasi qo'llanadi: <b>bir ligadagi jamoalar 1/8 finalda tushmaydi</b> va faqat <b>${seedRule}</b> juftlanadi.
      </p>
      <label style="display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);cursor:pointer;margin-bottom:14px;">
        <input type="checkbox" id="chkPlayoffRandomSeed" style="margin-top:2px;accent-color:var(--cyan);" />
        <span style="font-size:12px;color:var(--text);line-height:1.4;">
          <b>Qayta qur'a (Random Seeded)</b><br/>
          <small style="color:var(--text-secondary);">4 ta liga o'rnini tasodifiy almashtiradi, lekin 1 vs 4 / 2 vs 3 va bir liga to'qnashmaslik qoidasini 100% saqlaydi.</small>
        </span>
      </label>
      <div style="display:flex;gap:8px;">
        <button type="button" class="pill on" id="btnConfirmGenPlayoff" style="flex:1;" onclick="AdminView.confirmGeneratePlayoff('${this.escape(type)}')">
          ${UI.icon('refresh-cw', 14)}
          <span>Setkani tuzish</span>
        </button>
        <button type="button" class="pill" onclick="UI.closeModal('adminGeneratePlayoffModal')">Bekor qilish</button>
      </div>
    `, { maxWidth: '430px' });
  },

  async confirmGeneratePlayoff(type) {
    const randomize = Boolean(document.getElementById('chkPlayoffRandomSeed')?.checked);
    const btn = document.getElementById('btnConfirmGenPlayoff');
    if (btn) { btn.disabled = true; btn.textContent = 'Tuzilmoqda...'; }
    try {
      const res = await API.adminGeneratePlayoff(type, { randomize });
      UI.closeModal('adminGeneratePlayoffModal');
      UI.toast(res.message || 'Pley-off setkasi tuzildi!', 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Setkani tuzish'; }
      UI.toast(err.message || 'Setka tuzishda xatolik', 'error');
    }
  },

  openResetPlayoffModal(type) {
    const isChallenge = type === 'CHALLENGE';
    const title = isChallenge ? 'Chellenj Liga' : 'Chempionlar Ligasi';

    UI.modal('adminResetPlayoffModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-danger">${UI.icon('trash-2', 13)} <span>QUR'ANI TOZALASH</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('adminResetPlayoffModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:6px;">${this.escape(title)} qur'asini tozalash</h3>
      <p style="font-size:12.5px;color:var(--text-secondary);line-height:1.45;margin-bottom:12px;">
        Setka to'liq tozalanadi (<code>not_started</code>) va o'yinchilarga bot orqali yuborilgan barcha qur'a SMS lari ularning Telegram chatlaridan avtomatik o'chiriladi.
      </p>
      <label style="display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:10px;background:rgba(255,77,109,0.08);border:1px solid rgba(255,77,109,0.22);cursor:pointer;margin-bottom:14px;">
        <input type="checkbox" id="chkPlayoffCancelNotice" style="margin-top:2px;accent-color:var(--loss);" />
        <span style="font-size:12px;color:var(--text);line-height:1.4;">
          Oldingi saqlanmagan SMS lar uchun <b>bekor qilish xabari</b> ham yuborilsinmi?<br/>
          <small style="color:var(--text-secondary);">Agar avvalgi qur'a eski versiyada yuborilgan bo'lsa, o'yinchilarga 1 marta ogohlantirish ketadi.</small>
        </span>
      </label>
      <div style="display:flex;gap:8px;">
        <button type="button" class="pill btn-danger-solid" id="btnConfirmResetPlayoff" style="flex:1;" onclick="AdminView.confirmResetPlayoff('${this.escape(type)}')">
          ${UI.icon('trash-2', 14)}
          <span>Qur'ani tozalash (va SMSlarni o'chirish)</span>
        </button>
        <button type="button" class="pill" onclick="UI.closeModal('adminResetPlayoffModal')">Bekor qilish</button>
      </div>
    `, { maxWidth: '440px' });
  },

  async confirmResetPlayoff(type) {
    const sendCancelNotice = Boolean(document.getElementById('chkPlayoffCancelNotice')?.checked);
    const btn = document.getElementById('btnConfirmResetPlayoff');
    if (btn) { btn.disabled = true; btn.textContent = 'Tozalanmoqda...'; }
    try {
      const res = await API.adminResetPlayoff(type, { sendCancelNotice });
      UI.closeModal('adminResetPlayoffModal');
      UI.toast(res.message || "Qur'a tozalandi!", 'success', 4500);
      await this.loadAdminData(true);
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = "Qur'ani tozalash"; }
      UI.toast(err.message || "Qur'ani tozalashda xatolik", 'error');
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

    const diag = this.state.slotDiagnostics || { orphanedSlots: [], unassignedPlayers: [], activePlayers: [] };
    const orphanedSlots = Array.isArray(diag.orphanedSlots) ? diag.orphanedSlots : [];
    const hasOrphans = orphanedSlots.length > 0;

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
      <!-- Search, Add, Slot Bind & Bulk Import Bar -->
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
        <button type="button" class="pill admin-add-btn ${hasOrphans ? 'admin-slot-btn-alert' : ''}" id="btnOpenReplaceSlot" onclick="AdminView.openReplaceSlotModal()">
          ${UI.icon('git-branch', 14)}
          <span>Slotga bog'lash${hasOrphans ? ` (${orphanedSlots.length})` : ''}</span>
        </button>
        <button type="button" class="pill admin-add-btn" id="btnOpenBulkImport" onclick="AdminView.openBulkImportModal()">
          ${UI.icon('upload', 14)}
          <span>Davom ettirish</span>
        </button>
      </div>

      ${hasOrphans ? `
        <div class="admin-orphan-banner" id="adminOrphanSlotsBanner">
          <div class="admin-orphan-head">
            <span class="admin-orphan-icon">${UI.icon('alert-triangle', 16)}</span>
            <div>
              <strong>Egasiz qolgan o'yin slotlari (${orphanedSlots.length})</strong>
              <small>Chiqib ketgan o'yinchining o'ynalmagan turlarini qayta qur'asiz yangi o'yinchiga o'tkazing.</small>
            </div>
          </div>
          <div class="admin-orphan-list">
            ${orphanedSlots.map(o => `
              <div class="admin-orphan-item">
                <div class="admin-orphan-item-info">
                  <strong>${this.escape(o.club_name || o.player_name)}</strong>
                  <small>${this.escape(o.player_name)} • ${o.unplayed_count} ta o'ynalmagan tur${o.finished_count > 0 ? ` (${o.finished_count} yakunlangan saqlanadi)` : ''}</small>
                </div>
                <button type="button" class="admin-mini-btn btn-warn-outline" onclick="AdminView.openReplaceSlotModal(${o.id}, null)">
                  ${UI.icon('git-branch', 12)}
                  <span>Slotga bog'lash</span>
                </button>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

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
              <div class="admin-player-card" id="adminWaitlistCard_${w.id}">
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
    const diag = this.state.slotDiagnostics || { orphanedSlots: [], activePlayers: [] };
    const orphanedSlots = Array.isArray(diag.orphanedSlots) ? diag.orphanedSlots : [];
    const slotCountMap = new Map();
    (diag.activePlayers || []).forEach(ap => slotCountMap.set(ap.id, ap));
    const hasSchedule = (this.state.matches || []).length > 0;

    return players.map((p) => {
      const st = standingsMap.get(p.id) || { rank: '—', won: 0, drawn: 0, lost: 0, points: 0 };
      const slotInfo = slotCountMap.get(p.id);
      const needsSlotBind = hasSchedule && p.status === 'active' && slotInfo && slotInfo.unplayed_count === 0 && orphanedSlots.length > 0;
      const handle = p.username ? `@${this.escape(p.username)}` : (p.telegram_id ? `ID: ${this.escape(p.telegram_id)}` : '');
      const hasUsername = Boolean(p.username && String(p.username).trim());
      const isVip = p.vip_type && p.vip_type !== 'none';
      const isWithdrawn = p.status === 'withdrawn';
      const isVacant = p.status === 'vacant';
      const logoHtml = isWithdrawn
        ? UI.withdrawnBadgeHtml(28)
        : UI.clubLogoHtml(p.club_logo, p.club_name || p.player_name, p.club_badge_color, 28);

      return `
        <div class="admin-player-card ${isWithdrawn ? 'is-withdrawn-row' : ''} ${isVacant ? 'is-vacant-row' : ''}">
          <div class="admin-player-info">
            <div class="admin-player-name-row">
              <span class="admin-rank-pill">#${st.rank}</span>
              ${logoHtml}
              <div style="min-width:0;">
                <strong style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  ${this.escape(p.club_name || p.player_name)}
                  ${isVacant ? '<span class="tag-vacant" style="margin-left:4px;">BO\'SH SLOT</span>' : ''}
                  ${isWithdrawn ? '<span class="tag-withdrawn" style="margin-left:4px;">Chiqib ketgan</span>' : ''}
                  ${!isWithdrawn && !isVacant && isVip ? `<span class="tag-vip admin-vip-crown-pill" style="margin-left:4px;">${UI.icon('crown', 10)} <span>VIP</span></span>` : ''}
                  ${!isWithdrawn && !isVacant && Number(p.ucl_direct_qualified) === 1 ? `<span class="title-badge-pill title-badge-chl-ticket" style="margin-left:4px;">${UI.icon('ticket', 10)} <span>ChL</span></span>` : ''}
                  ${!isWithdrawn && !isVacant && !hasUsername ? '<span class="tag-no-username" style="margin-left:4px;">@username yo‘q</span>' : ''}
                  ${needsSlotBind ? '<span class="tag-no-username" style="margin-left:4px;">0 ta tur</span>' : ''}
                </strong>
                <div class="admin-player-meta">${isVacant ? "Yangi o'yinchi kutilmoqda" : `${this.escape(p.player_name)}${handle ? ' • ' + handle : ''}`}</div>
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
              ${Number(p.penalty_points) > 0 ? `<span class="admin-badge badge-loss" style="margin-left:5px;font-size:10px;">-${p.penalty_points} jarima</span>` : ''}
            </div>
          </div>
          <div class="admin-player-actions" style="flex-direction:column;align-items:stretch;">
            <div style="display:flex;gap:5px;">
              <button type="button" class="admin-mini-btn" onclick="AdminView.openEditPlayerModal(${p.id})">Tahrir</button>
              ${!isVacant ? `<button type="button" class="admin-mini-btn ${!hasUsername ? 'btn-warn-outline' : ''}" onclick="AdminView.openEditUsernameModal(${p.id})" title="Telegram @username tahrirlash">@user</button>` : ''}
              ${!isVacant ? `<button type="button" class="admin-mini-btn ${isVip ? 'btn-accent' : ''}" onclick="AdminView.openVipAssignModal(${p.id})">VIP</button>` : ''}
            </div>
            <div style="display:flex;gap:5px;">
              ${!isVacant ? `
                <button type="button" class="admin-mini-btn btn-accent" style="flex:1;display:inline-flex;align-items:center;justify-content:center;gap:4px;" onclick="AdminView.vacatePlayerSlot(${p.id})" title="Slotni bo'shatish — yangi o'yinchi o'zi kirishi uchun">
                  ${UI.icon('unlock', 12)}
                  <span>Slotni bo'shatish</span>
                </button>
              ` : ''}
              ${needsSlotBind
                ? `<button type="button" class="admin-mini-btn btn-accent" style="flex:1;" onclick="AdminView.openReplaceSlotModal(${orphanedSlots[0].id}, ${p.id})" title="Egasiz qolgan o'yin slotini biriktirish">Slotga bog'lash</button>`
                : (!isVacant ? `<button type="button" class="admin-mini-btn btn-warn-outline" onclick="AdminView.openPenaltyModal(${p.id})" title="Jadvaldan -3 ochko jarima ayirish">-3</button>` : '')}
              <button type="button" class="admin-mini-btn btn-danger-outline" ${isVacant ? 'style="flex:1;"' : ''} onclick="AdminView.openKickPlayerModal(${p.id})">Chiqarish</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  },

  async vacatePlayerSlot(participantId) {
    const p = (this.state.active || []).find(x => Number(x.id) === Number(participantId));
    if (!p) return;
    const code = this.state.activeLeagueCode || 'A';
    const clubLabel = p.club_name || p.player_name || `#${p.id}`;

    const ok = await UI.confirm(
      `${code} Ligadagi "${clubLabel}" (${p.player_name}) slotini bo'shatmoqchimisiz? Eski natijalar, ochkolar va barcha turlar saqlanadi — yangi o'yinchi Mini App orqali o'zi kirib davom ettira oladi.`,
      {
        title: "Slotni bo'shatish",
        confirmText: "Bo'shatish",
        cancelText: 'Bekor qilish',
        danger: true
      }
    );
    if (!ok) return;

    try {
      const res = await API.adminVacateSlot(p.id, code);
      UI.toast(res.message || "Slot bo'shatildi!", 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "Slotni bo'shatishda xatolik yuz berdi.", 'error', 4000);
    }
  },

  async openReplaceSlotModal(preselectedOldId = null, preselectedNewId = null) {
    this.closeAdminModal('adminReplaceSlotModal');
    const code = this.state.activeLeagueCode || 'A';

    let diag = this.state.slotDiagnostics || { orphanedSlots: [], unassignedPlayers: [], activePlayers: [] };
    try {
      const fresh = await API.adminGetSlots(code);
      if (fresh && fresh.success) {
        diag = {
          orphanedSlots: fresh.orphanedSlots || [],
          unassignedPlayers: fresh.unassignedPlayers || [],
          activePlayers: fresh.activePlayers || []
        };
        this.state.slotDiagnostics = diag;
      }
    } catch (e) {}

    const orphans = diag.orphanedSlots || [];
    const activePlayers = diag.activePlayers || [];
    const unassignedPlayers = (diag.unassignedPlayers || activePlayers.filter(p => p.unplayed_count === 0))
      .filter(p => p.username || p.player_name);
    const activeWithUnplayed = activePlayers.filter(p => p.unplayed_count > 0);

    const hasOldOptions = orphans.length > 0 || activeWithUnplayed.length > 0;
    const defaultOldId = preselectedOldId || (orphans[0]?.id ?? activeWithUnplayed[0]?.id ?? '');

    const preNewPlayer = preselectedNewId
      ? activePlayers.find(p => Number(p.id) === Number(preselectedNewId))
      : null;
    const initialUsername = preNewPlayer
      ? (preNewPlayer.username ? `@${String(preNewPlayer.username).replace(/^@+/, '')}` : (String(preNewPlayer.player_name || '').startsWith('@') ? preNewPlayer.player_name : ''))
      : '';
    const initialClubName = preNewPlayer?.club_name || '';

    const oldOptionsHtml = [
      orphans.length > 0
        ? `<optgroup label="Chiqib ketgan (${orphans.length})">
            ${orphans.map(o => `
              <option value="${o.id}" ${Number(defaultOldId) === Number(o.id) ? 'selected' : ''}>
                ${this.escape(o.club_name || o.player_name)} (${this.escape(o.player_name)}) — ${o.unplayed_count} tur
              </option>
            `).join('')}
          </optgroup>`
        : '',
      activeWithUnplayed.length > 0
        ? `<optgroup label="Faol klublar">
            ${activeWithUnplayed.map(p => `
              <option value="${p.id}" ${Number(defaultOldId) === Number(p.id) ? 'selected' : ''}>
                ${this.escape(p.club_name || p.player_name)} (${this.escape(p.player_name)}) — ${p.unplayed_count} tur
              </option>
            `).join('')}
          </optgroup>`
        : ''
    ].join('');

    const quickChipsHtml = unassignedPlayers.length > 0
      ? `
        <div class="admin-quick-user-chips">
          ${unassignedPlayers.map(p => {
            const rawU = p.username
              ? `@${String(p.username).replace(/^@+/, '')}`
              : (String(p.player_name || '').startsWith('@') ? p.player_name : '');
            if (!rawU) return '';
            const safeUAttr = this.escape(rawU);
            const safeClubAttr = this.escape(p.club_name || '');
            return `
              <button
                type="button"
                class="admin-quick-user-chip"
                data-username="${safeUAttr}"
                data-club="${safeClubAttr}"
                onclick="AdminView.pickReplaceSlotQuickUser(this.getAttribute('data-username'), this.getAttribute('data-club'))"
              >
                ${safeUAttr}${p.club_name ? ` • ${this.escape(p.club_name)}` : ''}
              </button>
            `;
          }).join('')}
        </div>
      `
      : '';

    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminReplaceSlotModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminReplaceSlotModal')">
        <div class="modal-dialog" style="max-width:420px;">
          <span class="admin-eyebrow">${this.escape(code)} LIGA</span>
          <h3 style="display:flex;align-items:center;justify-content:center;gap:8px;">
            ${UI.icon('git-branch', 18)}
            <span>O'yinchi almashtirish</span>
          </h3>

          ${!hasOldOptions ? `
            <div class="admin-empty-text" style="margin:14px 0;">
              ${this.escape(code)} Ligada o'ynalmagan turi bor klub topilmadi.
            </div>
            <div class="ui-dialog-actions">
              <button type="button" class="pill on ui-dialog-btn" onclick="AdminView.closeAdminModal('adminReplaceSlotModal')">Yopish</button>
            </div>
          ` : `
            <form onsubmit="AdminView.submitReplaceSlot(event)" style="text-align:left;margin-top:12px;">
              <div class="form-group">
                <label class="form-label" for="replaceSlotOldSelect">Chiqib ketgan klub</label>
                <select id="replaceSlotOldSelect" class="form-control" required>
                  ${oldOptionsHtml}
                </select>
              </div>

              <div class="form-group">
                <label class="form-label" for="replaceSlotUsername">Yangi o'yinchi @username</label>
                <input
                  type="text"
                  id="replaceSlotUsername"
                  class="form-control"
                  placeholder="@username"
                  value="${this.escape(initialUsername)}"
                  autocomplete="off"
                  required
                />
                ${quickChipsHtml}
              </div>

              <div class="form-group" style="margin-bottom:4px;">
                <label class="form-label" for="replaceSlotClubName">Yangi klub nomi (ixtiyoriy)</label>
                <input
                  type="text"
                  id="replaceSlotClubName"
                  class="form-control"
                  placeholder="Masalan: Mash'al (bo'sh qolsa eski klub qoladi)"
                  value="${this.escape(initialClubName)}"
                  autocomplete="off"
                />
              </div>

              <div class="ui-dialog-actions" style="margin-top:16px;">
                <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminReplaceSlotModal')">Bekor qilish</button>
                <button type="submit" id="btnSubmitReplaceSlot" class="pill on ui-dialog-btn">Almashtirish</button>
              </div>
            </form>
          `}
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  pickReplaceSlotQuickUser(username, clubName) {
    const uEl = document.getElementById('replaceSlotUsername');
    const cEl = document.getElementById('replaceSlotClubName');
    if (uEl && username) uEl.value = username;
    if (cEl && clubName !== undefined && clubName !== null) cEl.value = clubName;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
  },

  async submitReplaceSlot(e) {
    e.preventDefault();
    const oldEl = document.getElementById('replaceSlotOldSelect');
    const userEl = document.getElementById('replaceSlotUsername');
    const clubEl = document.getElementById('replaceSlotClubName');
    const btn = document.getElementById('btnSubmitReplaceSlot');
    const code = this.state.activeLeagueCode || 'A';

    const oldPlayerId = parseInt(oldEl?.value, 10);
    const newUsername = String(userEl?.value || '').trim();
    const newClubName = String(clubEl?.value || '').trim();

    if (!Number.isFinite(oldPlayerId)) {
      UI.toast('Chiqib ketgan klubni tanlang.', 'warning');
      return;
    }
    if (!newUsername || newUsername.replace(/^@+/, '').length < 2) {
      UI.toast("Yangi o'yinchi @username ini kiriting.", 'warning');
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Almashtirilmoqda...';
    }

    try {
      const res = await API.adminReplaceSlot({
        league: code,
        oldPlayerId,
        newUsername,
        newClubName,
        includeCompleted: false
      });
      this.closeAdminModal('adminReplaceSlotModal');
      UI.toast(res.message || "O'yinchi almashtirildi!", 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "Almashtirishda xatolik yuz berdi.", 'error', 4000);
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Almashtirish';
      }
    }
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

  initAdminClubPicker(prefix, selectedClubId = null, currentParticipantId = null) {
    this.state.clubPickers[prefix] = {
      selectedClubId: selectedClubId || '',
      currentParticipantId: currentParticipantId || null,
      filter: 'ALL',
      search: ''
    };
  },

  renderAdminClubPickerHtml(prefix, inputId) {
    const pk = this.state.clubPickers[prefix] || { selectedClubId: '', currentParticipantId: null, filter: 'ALL', search: '' };
    const clubs = this.state.clubs || [];
    const cats = this.state.clubCategories || [];
    const selClub = clubs.find(c => c.id === pk.selectedClubId) || null;

    return `
      <input type="hidden" id="${this.escape(inputId)}" value="${this.escape(pk.selectedClubId || '')}" />
      <div class="admin-club-picker" id="adminClubPicker_${this.escape(prefix)}">
        <div class="admin-club-selected-bar" id="adminClubSelected_${this.escape(prefix)}">
          ${this.renderAdminClubSelectedHtml(prefix, selClub)}
        </div>
        <div class="admin-club-search-wrap">
          <span class="admin-club-search-icon">${UI.icon('search', 14)}</span>
          <input
            type="search"
            id="adminClubSearch_${this.escape(prefix)}"
            class="form-control admin-club-search-input"
            placeholder="Klub nomini yozing..."
            value="${this.escape(pk.search || '')}"
            autocomplete="off"
            oninput="AdminView.onAdminClubSearch('${this.escape(prefix)}', this.value)"
          />
        </div>
        <div class="club-filter-chips admin-club-chips" id="adminClubChips_${this.escape(prefix)}">
          <button type="button" class="club-filter-chip ${pk.filter === 'ALL' ? 'active' : ''}" data-filter="ALL" onclick="AdminView.setAdminClubFilter('${this.escape(prefix)}', 'ALL')">
            Barchasi (${clubs.length})
          </button>
          ${cats.map(cat => `
            <button type="button" class="club-filter-chip ${pk.filter === cat ? 'active' : ''}" data-filter="${this.escape(cat)}" onclick="AdminView.setAdminClubFilter('${this.escape(prefix)}', this.getAttribute('data-filter'))">
              ${this.escape(cat)}
            </button>
          `).join('')}
        </div>
        <div class="admin-club-grid" id="adminClubGrid_${this.escape(prefix)}">
          ${this.renderAdminClubListHtml(prefix)}
        </div>
      </div>
    `;
  },

  renderAdminClubSelectedHtml(prefix, club) {
    if (!club) {
      return `<span class="admin-club-none">Klub tanlanmagan (${(this.state.clubs || []).length} ta klub)</span>`;
    }
    return `
      <div class="admin-club-sel-info">
        ${UI.clubLogoHtml(club.logo, club.name, club.color, 22, club.shortName)}
        <strong>${this.escape(club.name)}</strong>
        <small>${this.escape(club.city || club.category || club.league)}</small>
      </div>
      <button type="button" class="admin-club-clear-btn" onclick="AdminView.clearAdminClub('${this.escape(prefix)}')" aria-label="Tozalash">
        ${UI.icon('x', 13)}
      </button>
    `;
  },

  renderAdminClubListHtml(prefix) {
    const pk = this.state.clubPickers[prefix];
    if (!pk) return '';
    const clubs = this.state.clubs || [];
    const list = clubs.filter(c => {
      if (pk.filter !== 'ALL' && (c.category || 'Boshqa') !== pk.filter) return false;
      if (pk.search && !UI.matchesClubSearch(c, pk.search)) return false;
      return true;
    });

    if (list.length === 0) {
      return `<div class="admin-club-empty">Mos klub topilmadi.</div>`;
    }

    return list.map(c => {
      const takenByOther = c.is_taken && c.taken_by_participant_id !== pk.currentParticipantId;
      const isSelected = pk.selectedClubId === c.id && !takenByOther;
      const cls = takenByOther ? 'is-taken' : (isSelected ? 'is-selected' : '');
      const bandLabel = c.taken_in_league ? `Band (${c.taken_in_league})` : 'Band';
      return `
        <button
          type="button"
          class="admin-club-item ${cls}"
          id="adminClubItem_${this.escape(prefix)}_${this.escape(c.id)}"
          onclick="AdminView.selectAdminClub('${this.escape(prefix)}', '${this.escape(c.id)}')"
        >
          ${UI.clubLogoHtml(c.logo, c.name, c.color, 24, c.shortName)}
          <span class="admin-club-item-meta">
            <strong class="admin-club-item-name">${this.escape(c.name)}</strong>
            ${takenByOther
              ? `<small class="admin-club-item-band">${this.escape(bandLabel)} • ${this.escape(c.taken_by_name || '')}</small>`
              : `<small class="admin-club-item-sub">${this.escape(c.city || c.category || c.league)}</small>`}
          </span>
        </button>
      `;
    }).join('');
  },

  setAdminClubFilter(prefix, cat) {
    const pk = this.state.clubPickers[prefix];
    if (!pk) return;
    pk.filter = cat;
    document.querySelectorAll(`#adminClubChips_${prefix} .club-filter-chip`).forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-filter') === cat);
    });
    const grid = document.getElementById(`adminClubGrid_${prefix}`);
    if (grid) grid.innerHTML = this.renderAdminClubListHtml(prefix);
  },

  onAdminClubSearch(prefix, val) {
    const pk = this.state.clubPickers[prefix];
    if (!pk) return;
    pk.search = String(val || '').trim();
    const grid = document.getElementById(`adminClubGrid_${prefix}`);
    if (grid) grid.innerHTML = this.renderAdminClubListHtml(prefix);
  },

  selectAdminClub(prefix, clubId) {
    const pk = this.state.clubPickers[prefix];
    if (!pk) return;
    const club = (this.state.clubs || []).find(c => c.id === clubId);
    if (!club) return;
    const takenByOther = club.is_taken && club.taken_by_participant_id !== pk.currentParticipantId;
    if (takenByOther) {
      const el = document.getElementById(`adminClubItem_${prefix}_${clubId}`);
      if (el) {
        el.classList.remove('club-shake');
        void el.offsetWidth;
        el.classList.add('club-shake');
      }
      const leagueTag = club.taken_in_league ? ` (${club.taken_in_league} Liga)` : '';
      UI.toast(`Bu klub band${leagueTag}! Uni ${club.taken_by_name || 'boshqa o‘yinchi'} tanlagan.`, 'error', 3400);
      return;
    }
    pk.selectedClubId = club.id;
    const inputId = prefix === 'add' ? 'addPlayerClub' : 'editPlayerClub';
    const hidden = document.getElementById(inputId);
    if (hidden) hidden.value = club.id;
    const selBar = document.getElementById(`adminClubSelected_${prefix}`);
    if (selBar) selBar.innerHTML = this.renderAdminClubSelectedHtml(prefix, club);
    const grid = document.getElementById(`adminClubGrid_${prefix}`);
    if (grid) grid.innerHTML = this.renderAdminClubListHtml(prefix);
  },

  clearAdminClub(prefix) {
    const pk = this.state.clubPickers[prefix];
    if (!pk) return;
    pk.selectedClubId = '';
    const inputId = prefix === 'add' ? 'addPlayerClub' : 'editPlayerClub';
    const hidden = document.getElementById(inputId);
    if (hidden) hidden.value = '';
    const selBar = document.getElementById(`adminClubSelected_${prefix}`);
    if (selBar) selBar.innerHTML = this.renderAdminClubSelectedHtml(prefix, null);
    const grid = document.getElementById(`adminClubGrid_${prefix}`);
    if (grid) grid.innerHTML = this.renderAdminClubListHtml(prefix);
  },

  openAddPlayerModal() {
    this.closeAdminModal('adminAddPlayerModal');
    this.initAdminClubPicker('add', '', null);
    const code = this.state.activeLeagueCode || 'A';
    const totalClubs = (this.state.clubs || []).length || 98;
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminAddPlayerModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminAddPlayerModal')">
        <div class="modal-dialog" style="max-width:440px;">
          <span class="admin-eyebrow">${code} LIGA</span>
          <h3>Yangi o'yinchi qo'shish</h3>
          <p>O'yinchi, klub va (ixtiyoriy) boshlang'ich statistikasini kiriting.</p>
          <form onsubmit="AdminView.submitAddPlayer(event)" style="text-align:left;">
            <div class="form-group">
              <label class="form-label" for="addPlayerName">Nickname (Majburiy)</label>
              <input type="text" id="addPlayerName" class="form-control" placeholder="Masalan: Jasur_eF" minlength="2" maxlength="32" required autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="adminClubSearch_add">Klub (${totalClubs} ta klub)</label>
              ${this.renderAdminClubPickerHtml('add', 'addPlayerClub')}
            </div>
            <div class="form-group">
              <label class="form-label" for="addPlayerUsername">Telegram username (Ixtiyoriy)</label>
              <input type="text" id="addPlayerUsername" class="form-control" placeholder="@username" maxlength="32" autocomplete="off" />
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

  openPenaltyModal(participantId) {
    const p = this.state.active.find(x => x.id === participantId);
    if (!p) return;
    this.closeAdminModal('adminPenaltyModal');
    const curPen = Number(p.penalty_points) || 0;
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminPenaltyModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminPenaltyModal')">
        <div class="modal-dialog" style="max-width:420px;text-align:left;">
          <span class="admin-eyebrow text-loss">JARIMA • OCHKO AYIRISH</span>
          <h3 style="margin-top:3px;">${this.escape(p.club_name || p.player_name)}</h3>
          <p>${this.escape(p.player_name)} • Hozirgi jarima: <b>-${curPen} ochko</b></p>
          <form onsubmit="AdminView.submitPlayerPenalty(event, ${p.id})">
            <div class="form-group">
              <label class="form-label" for="penaltyPointsInput">Ayiriladigan ochko</label>
              <input type="number" id="penaltyPointsInput" class="form-control" min="1" max="30" value="3" required />
            </div>
            <div class="form-group">
              <label class="form-label" for="penaltyReasonInput">Jarima sababi (o'yinchiga botdan yuboriladi)</label>
              <textarea id="penaltyReasonInput" class="form-control" rows="3" maxlength="240" required>Yutqazgan o'yinni 2 marta qasddan tasdiqlamaganlik uchun</textarea>
            </div>
            <div class="ui-dialog-actions">
              <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminPenaltyModal')">Bekor qilish</button>
              <button type="submit" id="btnSubmitPenalty" class="pill ui-dialog-btn ui-btn-danger-solid">-3 ochko ayirish</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  async submitPlayerPenalty(e, participantId) {
    e.preventDefault();
    const pts = parseInt(document.getElementById('penaltyPointsInput')?.value || '3', 10) || 3;
    const reason = (document.getElementById('penaltyReasonInput')?.value || '').trim();
    const btn = document.getElementById('btnSubmitPenalty');
    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }
    try {
      const res = await API.adminApplyPenalty(participantId, pts, reason);
      this.closeAdminModal('adminPenaltyModal');
      try { window.TelegramService?.haptic('success'); } catch (e2) {}
      UI.toast(res.message || `-${pts} ochko jarima ayirildi`, 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Jarima ayirishda xatolik', 'error');
      if (btn) { btn.disabled = false; btn.textContent = `-${pts} ochko ayirish`; }
    }
  },

  openVipAssignModal(participantId) {
    const p = this.state.active.find(x => x.id === participantId);
    if (!p) return;
    const cur = p.vip_type || 'none';
    UI.modal('adminVipModal', `
      <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>VIP BOSHQARUVI</span></span>
      <h3 style="margin-top:8px;">${this.escape(p.player_name)}</h3>
      <p>${this.escape(p.club_name || '')} • Hozirgi holat: <b>${cur === 'permanent' ? '1 mavsum VIP' : (cur === 'tournament' ? 'Yarim mavsum VIP' : 'Oddiy')}</b></p>
      <div class="admin-kick-options">
        <button type="button" class="admin-kick-option ${cur === 'tournament' ? 'is-selected-opt' : ''}" onclick="AdminView.setPlayerVip(${p.id}, 'tournament')">
          <strong style="display:inline-flex;align-items:center;gap:6px;">${UI.icon('crown', 14)} <span>Yarim mavsum VIP (10 000 so'm)</span></strong>
          <small>1 davra / 13 tur (Chellenj Liga g'olibiga bepul).</small>
        </button>
        <button type="button" class="admin-kick-option ${cur === 'permanent' ? 'is-selected-opt' : ''}" onclick="AdminView.setPlayerVip(${p.id}, 'permanent')">
          <strong style="display:inline-flex;align-items:center;gap:6px;">${UI.icon('crown', 14)} <span>1 mavsum VIP (20 000 so'm)</span></strong>
          <small>To'liq 1 mavsum (Chempionlar Ligasi g'olibiga bepul).</small>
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
    this.initAdminClubPicker('edit', p.club_id || '', p.id);
    const totalClubs = (this.state.clubs || []).length || 98;
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminEditPlayerModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminEditPlayerModal')">
        <div class="modal-dialog" style="max-width:440px;">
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
              <label class="form-label" for="adminClubSearch_edit">Klub (${totalClubs} ta klub)</label>
              ${this.renderAdminClubPickerHtml('edit', 'editPlayerClub')}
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

  async openEditUsernameModal(participantId) {
    const p = this.state.active.find(x => x.id === participantId);
    if (!p) return;
    const raw = await UI.prompt(
      `${p.club_name || p.player_name} (${p.player_name}) uchun Telegram @username kiriting (bo'sh qoldirsangiz o'chiriladi):`,
      p.username ? `@${p.username}` : '',
      {
        title: "Telegram @username tahrirlash",
        placeholder: '@username',
        confirmText: 'Saqlash',
        cancelText: 'Bekor qilish'
      }
    );
    if (raw === null) return;
    const clean = String(raw).trim().replace(/^@+/, '');
    if (clean && !/^[a-zA-Z0-9_]{3,32}$/.test(clean)) {
      UI.toast("Telegram @username 3-32 ta harf, raqam yoki '_' dan iborat bo'lishi kerak.", 'warning');
      return;
    }
    try {
      await API.adminUpdateParticipant(participantId, { username: clean });
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(clean ? `@${clean} saqlandi!` : "@username tozalandi.", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "@username saqlashda xatolik", 'error');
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
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`adminWaitlistCard_${participantId}`);
      }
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

  // =========================================================================
  // SUB-PAGE 1: TURLAR VA HISOB (Turlar boshqaruvi + Nizolar + Uchrashuvlar)
  // =========================================================================
  renderRoundsScoresPage(panel) {
    const code = this.state.activeLeagueCode || 'A';
    const n = this.state.active.length;
    const roundsInfo = this.state.roundsInfo || [];
    const disputes = this.state.disputes || [];
    const postponedMatches = this.state.postponedMatches || [];
    const matches = this.state.matches || [];
    const curRound = this.state.league?.current_round || 1;
    const roundCompleted = Boolean(this.state.league?.round_completed);
    const maxRound = roundsInfo.length > 0 ? roundsInfo[roundsInfo.length - 1].round : 0;
    const nextRoundNum = curRound < maxRound ? curRound + 1 : null;
    const unfinishedCurRoundCount = matches.filter(
      m => Number(m.round) === curRound && !['finished', 'cancelled', 'postponed'].includes(m.status)
    ).length;

    const rounds = Array.from(new Set(matches.map(m => m.round))).sort((a, b) => a - b);
    const selectedRound = (this.state.matchRoundFilter === null || this.state.matchRoundFilter === undefined)
      ? (rounds.includes(curRound) ? String(curRound) : 'all')
      : String(this.state.matchRoundFilter);
    const filteredMatches = selectedRound === 'all'
      ? matches
      : selectedRound === 'postponed'
        ? matches.filter(m => m.status === 'postponed' || (m.status === 'scheduled' && (Number(m.home_postpone_req) === 1 || Number(m.away_postpone_req) === 1)))
        : matches.filter(m => String(m.round) === String(selectedRound));

    panel.innerHTML = `
      <!-- 0. Manual Next Round Control Card (Auto-advance disabled) -->
      ${maxRound > 0 ? `
        <div class="admin-card ${roundCompleted ? 'admin-card-ready-next' : ''}" id="adminNextRoundControlCard">
          <div class="admin-card-head" style="margin-bottom:8px;">
            <div>
              <span class="admin-eyebrow ${roundCompleted ? 'text-win' : ''}">${roundCompleted ? 'TUR YAKUNLANDI' : 'JORIY TUR BOSHQARUVI'} • ${code} LIGA</span>
              <h3>${curRound}-tur ${roundCompleted ? 'tugadi' : `(${unfinishedCurRoundCount} o'yin qoldi)`}</h3>
            </div>
            <span class="admin-badge ${roundCompleted ? 'badge-win' : 'badge-cyan'}">${curRound}/${maxRound}</span>
          </div>
          <p style="font-size:12px;color:var(--text-secondary);margin:0 0 11px;line-height:1.45;">
            ${nextRoundNum
              ? (roundCompleted
                ? `${curRound}-turning barcha o'yinlari yakunlandi. Keyingi (${nextRoundNum}-tur) turni qo'lda ochishingiz mumkin.`
                : `Keyingi turga avtomatik o'tish o'chirilgan. Tayyor bo'lgach ${nextRoundNum}-turni shu yerdan oching.`)
              : `${curRound}-tur oxirgi tur hisoblanadi. Barcha o'yinlar tugagach Sozlamalardan mavsumni yakunlashingiz mumkin.`}
          </p>
          ${nextRoundNum ? `
            <button type="button" class="pill on" id="btnOpenNextRoundModal" style="width:100%;min-height:42px;" onclick="AdminView.openNextRoundModal()">
              ${UI.icon('play', 14)}
              <span>Keyingi turni ochish (${nextRoundNum}-tur)</span>
            </button>
          ` : `
            <button type="button" class="pill on" id="btnCompleteSeasonFromRounds" style="width:100%;min-height:42px;background:linear-gradient(90deg, #10b981, #19c9ff);" onclick="AdminView.completeSeason()">
              ${UI.icon('flag', 14)}
              <span>Mavsumni yakunlash (Arxivlash)</span>
            </button>
          `}
        </div>
      ` : ''}

      <!-- 1. Disputes Queue (shown prominently at top when any exist) -->
      ${disputes.length > 0 ? `
        <div class="admin-card admin-card-alert">
          <div class="admin-card-head">
            <div>
              <span class="admin-eyebrow text-loss">NIZOLAR NAVBATI</span>
              <h3>E'tirozli uchrashuvlar (${disputes.length})</h3>
            </div>
          </div>
          <div class="admin-list-stack">
            ${disputes.map(d => {
              const hasVip = Boolean(d.has_vip || d.home_is_vip || d.away_is_vip);
              return `
              <div class="admin-dispute-item ${hasVip ? 'admin-vip-priority' : ''}" id="adminDisputeCard_${d.id}">
                <div class="admin-round-top">
                  <strong class="text-white" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span class="admin-pulse-dot is-danger" aria-hidden="true"></span>
                    ${hasVip ? `<span class="tag-vip admin-vip-crown-pill">${UI.icon('crown', 11)} <span>VIP</span></span>` : ''}
                    <span>${d.round}-tur: ${this.escape(d.home_club || d.home_name)} vs ${this.escape(d.away_club || d.away_name)}</span>
                  </strong>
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
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- 1.5 Postponed Matches Queue (Visible to Admin whenever any match is postponed or 1/2 requested) -->
      ${postponedMatches.length > 0 ? `
        <div class="admin-card admin-card-warn" id="adminPostponedMatchesCard">
          <div class="admin-card-head">
            <div>
              <span class="admin-eyebrow" style="color:#fbbf24;">QOLDIRILGAN O'YINLAR</span>
              <h3>Qoldirilgan va so'ralgan (${postponedMatches.length})</h3>
            </div>
          </div>
          <div class="admin-list-stack">
            ${postponedMatches.map(pm => {
              const isConfirmedPostponed = pm.status === 'postponed';
              const reqBy = Number(pm.home_postpone_req) === 1
                ? (pm.home_club_name || pm.home_player_name || 'Mezbon')
                : (pm.away_club_name || pm.away_player_name || 'Mehmon');
              return `
                <div class="admin-dispute-item">
                  <div class="admin-round-top">
                    <strong class="text-white">${pm.round}-tur: ${this.escape(pm.home_club_name || pm.home_player_name)} vs ${this.escape(pm.away_club_name || pm.away_player_name)}</strong>
                    <span class="admin-badge ${isConfirmedPostponed ? 'badge-warn' : 'badge-muted'}">${isConfirmedPostponed ? 'Qoldirilgan (2/2)' : 'So‘rov (1/2)'}</span>
                  </div>
                  <div class="admin-dispute-reason">
                    ${isConfirmedPostponed
                      ? "Har ikki o'yinchi roziligi bilan qoldirilgan (posterda sariq QOLDIRILDI deb chiqadi)."
                      : `${this.escape(reqBy)} qoldirishni so'ragan — raqib tasdig'i kutilmoqda.`}
                  </div>
                  <div class="admin-dispute-actions">
                    <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.openMatchEditModal(${pm.id})">Hisob kiritish</button>
                    <button type="button" class="admin-mini-btn btn-win-outline" onclick="AdminView.quickSetMatchStatus(${pm.id}, 'scheduled')">Qayta ochish</button>
                    ${!isConfirmedPostponed ? `
                      <button type="button" class="admin-mini-btn btn-warn-outline" onclick="AdminView.quickSetMatchStatus(${pm.id}, 'postponed')">Qoldirish</button>
                    ` : `
                      <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.quickSetMatchStatus(${pm.id}, 'cancelled')">Bekor qilish</button>
                    `}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- 2. Matches & Scores by Round -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">O'YINLAR VA HISOBLAR (${code} LIGA)</span>
            <h3>Uchrashuvlar (${filteredMatches.length})</h3>
          </div>
          ${nextRoundNum ? `
            <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.openNextRoundModal()">
              Keyingi turni ochish
            </button>
          ` : ''}
        </div>

        <div class="chips-scroll-bar" style="padding-bottom: 10px;">
          <button type="button" class="admin-chip ${selectedRound === 'all' ? 'active' : ''}" onclick="AdminView.setMatchRoundFilter('all')">Barchasi</button>
          <button type="button" class="admin-chip ${selectedRound === 'postponed' ? 'active' : ''}" onclick="AdminView.setMatchRoundFilter('postponed')">Qoldirilgan (${postponedMatches.length})</button>
          ${rounds.map(r => `
            <button type="button" class="admin-chip ${String(selectedRound) === String(r) ? 'active' : ''}" onclick="AdminView.setMatchRoundFilter('${r}')">${r}-tur${r === curRound ? ' •' : ''}</button>
          `).join('')}
        </div>

        ${filteredMatches.length === 0 ? `
          <div class="admin-empty-text">Uchrashuvlar topilmadi. Taqvim tuzish uchun "Taqvim va Import" bo'limidan foydalaning.</div>
        ` : `
          <div class="admin-list-stack">
            ${filteredMatches.map(m => {
              const statusMap = {
                finished: { text: 'Yakunlangan', cls: 'badge-win' },
                postponed: { text: 'Qoldirilgan', cls: 'badge-warn' },
                cancelled: { text: 'Bekor qilingan', cls: 'badge-muted' },
                submitted: { text: 'Kiritildi', cls: 'badge-warn' },
                disputed: { text: 'Nizoli', cls: 'badge-loss' },
                scheduled: { text: 'Kutilmoqda', cls: 'badge-muted' }
              };
              const st = statusMap[m.status] || statusMap.scheduled;
              const scoreTxt = m.status === 'postponed'
                ? 'QOLD.'
                : ((m.home_score !== null && m.away_score !== null) ? `${m.home_score} : ${m.away_score}` : '— : —');
              const partialPostpone = m.status === 'scheduled' && (Number(m.home_postpone_req) === 1 || Number(m.away_postpone_req) === 1);
              return `
                <div class="admin-match-item">
                  <div class="admin-round-top">
                    <span class="admin-match-round">${m.round}-tur</span>
                    <span class="admin-badge ${st.cls}">${partialPostpone ? 'Qoldirish so‘rovi (1/2)' : st.text}</span>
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

      <!-- 3. Rounds Management List -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">MAVJUD TURLAR (${code} LIGA)</span>
            <h3>Turlar boshqaruvi (${roundsInfo.length})</h3>
          </div>
          <button type="button" class="pill admin-sm-pill" onclick="AdminView.appendRound()" ${n < 2 ? 'disabled' : ''}>
            +1 Tur
          </button>
        </div>

        ${roundsInfo.length === 0 ? `
          <div class="admin-empty-text">Hali birorta tur yaratilmagan. "Taqvim va Import" bo'limidan taqvim tuzing.</div>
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
    `;
  },

  // =========================================================================
  // SUB-PAGE 4: VIP, TAQDIRLASH VA PUSKAS (Ko'chma nishonlar + VIP Cheklar + Ko'chirish + Puskas)
  // =========================================================================
  TITLE_SLOTS_META: [
    { key: 'ucl', label: 'Amaldagi ChL Chempioni', badge: 'ChL', icon: 'trophy', reward: '1 mavsum VIP', accent: 'gold' },
    { key: 'challenge', label: "Amaldagi Chellenj G'olibi", badge: 'Chellenj', icon: 'shield', reward: "Yarim mavsum VIP + ChL yo'llanmasi", accent: 'silver' },
    { key: 'league_A', label: 'A Liga Chempioni', badge: 'A Liga', icon: 'award', reward: 'Yarim mavsum VIP', accent: 'cyan' },
    { key: 'league_B', label: 'B Liga Chempioni', badge: 'B Liga', icon: 'award', reward: 'Yarim mavsum VIP', accent: 'cyan' },
    { key: 'league_C', label: 'C Liga Chempioni', badge: 'C Liga', icon: 'award', reward: 'Yarim mavsum VIP', accent: 'cyan' },
    { key: 'league_D', label: 'D Liga Chempioni', badge: 'D Liga', icon: 'award', reward: 'Yarim mavsum VIP', accent: 'cyan' }
  ],

  renderVipPuskasPage(panel) {
    const pendingPayments = (this.state.payments || []).filter(p => p.status === 'pending');
    const recentPayments = (this.state.payments || []).filter(p => p.status !== 'pending').slice(0, 10);
    const pendingPostpones = (this.state.postpones || []).filter(p => p.status === 'pending');
    const allPuskas = this.state.puskasPending || [];
    const pendingPuskas = allPuskas.filter(g => g.status === 'pending');
    const reviewedPuskas = allPuskas.filter(g => g.status !== 'pending').slice(0, 8);
    const reigningMap = new Map((this.state.reigningTitles || []).map(t => [t.title_key, t]));

    panel.innerHTML = `
      <!-- 0. G'olibni taqdirlash (Ko'chma chempionlik nishonlari + Bepul VIP + ChL yo'llanmasi) -->
      <div class="admin-card admin-card-gold" id="adminAwardTitlesCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow" style="color:#ffd166;">KO'CHMA CHEMPIONLIK NISHONLARI</span>
            <h3 style="display:inline-flex;align-items:center;gap:6px;">
              ${UI.icon('trophy', 17)}
              <span>G'olibni taqdirlash</span>
            </h3>
          </div>
          <button type="button" class="pill on" id="btnOpenAwardTitleModal" style="padding:7px 12px;font-size:12px;min-height:36px;" onclick="AdminView.openAwardTitleModal('ucl')">
            ${UI.icon('award', 13)}
            <span>Taqdirlash</span>
          </button>
        </div>

        <p style="font-size:11.5px;color:var(--text-secondary);margin:0 0 10px;line-height:1.45;">
          Yangi g'olib tanlanganda ko'chma nishon eski egasidan avtomatik olinib yangi chempionga o'tadi va bepul VIP faollashadi.
        </p>

        <div class="admin-titles-grid">
          ${this.TITLE_SLOTS_META.map(slot => {
            const holder = reigningMap.get(slot.key);
            return `
              <div class="admin-title-slot-card ${holder ? 'has-holder' : ''} accent-${slot.accent}">
                <div class="admin-title-slot-top">
                  <span class="admin-title-slot-pill accent-${slot.accent}">
                    ${UI.icon(slot.icon, 12)}
                    <span>${this.escape(slot.badge)}</span>
                  </span>
                  <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.openAwardTitleModal('${slot.key}')">
                    ${holder ? 'Almashtirish' : 'Tanlash'}
                  </button>
                </div>
                <div class="admin-title-slot-body">
                  ${holder ? `
                    <strong>${this.escape(holder.club_name || holder.player_name)}</strong>
                    <small>${this.escape(holder.player_name || '')}${holder.season_label ? ` • ${this.escape(holder.season_label)}` : ''}</small>
                  ` : `
                    <strong style="color:var(--text-secondary);">Hali tayinlanmagan</strong>
                    <small>${this.escape(slot.reward)}</small>
                  `}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- 0.5 2-Mavsum Chiptalari (season_passes: to'laganlar, chempionlar, admin berganlar) -->
      <div class="admin-card" id="adminSeasonPassesCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">2-MAVSUM CHIPTALARI (QAYTA TO'LOVSIZ)</span>
            <h3 style="display:inline-flex;align-items:center;gap:6px;">
              ${UI.icon('ticket', 16)}
              <span>2-Mavsum chiptalari (${(this.state.seasonPasses || []).length})</span>
            </h3>
          </div>
          <span class="admin-badge badge-win">${(this.state.seasonPasses || []).filter(sp => !sp.used_participant_id).length} faol</span>
        </div>

        <form onsubmit="AdminView.grantSeasonPassFromForm(event)" style="display:flex;gap:8px;margin-bottom:12px;">
          <input
            type="text"
            id="adminGrantPassUsername"
            class="form-control"
            placeholder="@username (masalan: @Asadbee3333)"
            autocomplete="off"
            style="flex:1;min-width:0;height:38px;font-size:13px;"
          />
          <button type="submit" id="btnAdminGrantPass" class="pill on" style="min-height:38px;padding:0 13px;font-size:12px;white-space:nowrap;">
            ${UI.icon('plus', 13)}
            <span>Chipta berish</span>
          </button>
        </form>

        ${(this.state.seasonPasses || []).length === 0 ? `
          <div class="admin-empty-text">Hozircha 2-mavsum chiptalari yo'q.</div>
        ` : `
          <div class="admin-list-stack" style="max-height:240px;overflow-y:auto;">
            ${(this.state.seasonPasses || []).map(sp => {
              const srcLabel = sp.source === 'champion_free'
                ? 'Chempion'
                : (sp.source === 'admin_grant' ? 'Admin' : "To'lagan");
              const isUsed = Boolean(sp.used_participant_id);
              const handle = sp.username ? `@${sp.username}` : (sp.telegram_id ? `ID:${sp.telegram_id}` : `#${sp.id}`);
              return `
                <div class="admin-pass-row">
                  <div class="admin-pass-meta">
                    <strong>${this.escape(handle)}</strong>
                    <small>${this.escape(srcLabel)} • ${isUsed ? `Ishlatildi (${this.escape(sp.used_club_name || sp.used_league_code || '')})` : 'Faol (2-mavsum)'}</small>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="admin-badge ${isUsed ? 'badge-muted' : 'badge-win'}">${isUsed ? 'Ishlatildi' : 'Faol'}</span>
                    <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.removeSeasonPass(${sp.id})" title="O'chirish" aria-label="O'chirish">
                      ${UI.icon('trash-2', 12)}
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      <!-- 1. Pending VIP & Entry Payment Receipts Queue -->
      <div class="admin-card ${pendingPayments.length > 0 ? 'admin-card-alert' : ''}" id="adminPaymentsQueueCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow ${pendingPayments.length > 0 ? 'text-loss' : ''}">${pendingPayments.length > 0 ? '<span class="admin-pulse-dot is-danger" aria-hidden="true"></span>' : ''}VIP VA TO'LOV CHEKLARI</span>
            <h3>Kutilayotgan cheklar (${pendingPayments.length})</h3>
          </div>
        </div>
        ${pendingPayments.length === 0 ? `
          <div class="admin-empty-text">Hozirda kutilayotgan VIP yoki kirish to'lov cheklari yo'q.</div>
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
      <div class="admin-card ${pendingPostpones.length > 0 ? 'admin-card-alert' : ''}">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow ${pendingPostpones.length > 0 ? 'text-loss' : ''}">VIP O'YIN KO'CHIRISH</span>
            <h3>Ko'chirish so'rovlari (${pendingPostpones.length})</h3>
          </div>
        </div>
        ${pendingPostpones.length === 0 ? `
          <div class="admin-empty-text">Kutilayotgan o'yin ko'chirish so'rovlari yo'q.</div>
        ` : `
          <div class="admin-list-stack">
            ${pendingPostpones.map(pr => {
              const isVipReq = pr.requester_is_vip !== false;
              return `
              <div class="admin-dispute-item ${isVipReq ? 'admin-vip-priority' : ''}" id="adminPostponeCard_${pr.id}">
                <div class="admin-round-top">
                  <strong class="text-white"><span class="admin-pulse-dot is-warn" aria-hidden="true"></span>${this.escape(pr.league_code || 'A')} Liga • ${pr.round}-tur: ${this.escape(pr.home_club || pr.home_name)} vs ${this.escape(pr.away_club || pr.away_name)}</strong>
                  <span class="tag-vip admin-vip-crown-pill">${UI.icon('crown', 11)} <span>VIP</span></span>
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
              `;
            }).join('')}
          </div>
        `}
      </div>

      <!-- 3. Puskas Goal Videos -->
      <div class="admin-card ${pendingPuskas.length > 0 ? 'admin-card-alert' : ''}">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow ${pendingPuskas.length > 0 ? 'text-loss' : ''}">PUSKAS SOVRINI</span>
            <h3>Gol videolari (${pendingPuskas.length} kutilmoqda)</h3>
          </div>
        </div>
        ${pendingPuskas.length === 0 ? `
          <div class="admin-empty-text">Tasdiqlashni kutayotgan Puskas gollari yo'q.</div>
        ` : `
          <div class="admin-list-stack">
            ${pendingPuskas.map(g => {
              const safeVid = (g.video_url && (g.video_url.startsWith('/uploads/') || g.video_url.startsWith('/api/media/'))) ? g.video_url : '';
              return `
                <div class="admin-dispute-item" id="adminPuskasCard_${g.id}">
                  <div class="admin-round-top">
                    <strong class="text-white"><span class="admin-pulse-dot is-warn" aria-hidden="true"></span>${this.escape(g.title)}</strong>
                    <span class="admin-badge badge-cyan">${g.duration_sec || 15}s</span>
                  </div>
                  <div style="font-size:12px;color:var(--text-secondary);margin:4px 0 8px;">${this.escape(g.player_name)} ${g.club_name ? '• ' + this.escape(g.club_name) : ''}</div>
                  ${g.ai_is_valid === 0 ? `
                    <div style="display:flex;align-items:center;gap:6px;padding:7px 10px;border-radius:10px;background:rgba(255,77,109,0.14);border:1px solid rgba(255,77,109,0.35);color:#ff8ea3;font-size:11.5px;margin-bottom:8px;">
                      ${UI.icon('alert-triangle', 14)}
                      <span>AI Ekspert ogohlantirish: Haqiqiy eFootball goli emas (${this.escape(g.ai_comment || 'Rad etish tavsiya etiladi')})</span>
                    </div>
                  ` : (g.ai_rating || g.ai_comment ? `
                    <div style="display:flex;align-items:center;gap:6px;padding:7px 10px;border-radius:10px;background:rgba(25,201,255,0.10);border:1px solid rgba(25,201,255,0.24);color:#8fe8ff;font-size:11.5px;margin-bottom:8px;">
                      ${UI.icon('star', 14)}
                      <span><b>AI Ekspert bahosi: ${this.escape(g.ai_rating || '')}</b>${g.ai_comment ? ' — ' + this.escape(g.ai_comment) : ''}</span>
                    </div>
                  ` : '')}
                  ${safeVid ? `<video class="puskas-video" controls playsinline preload="metadata" src="${this.escape(safeVid)}" style="margin-bottom:8px;"></video>` : ''}
                  <div class="admin-payment-actions">
                    <button type="button" class="admin-pay-approve-btn" onclick="AdminView.resolvePuskas(${g.id}, 'approve')">${UI.icon('check', 13)} <span>Tasdiqlash</span></button>
                    <button type="button" class="admin-pay-reject-btn" onclick="AdminView.resolvePuskas(${g.id}, 'reject')">${UI.icon('x', 13)} <span>Rad etish</span></button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
        ${reviewedPuskas.length > 0 ? `
          <details style="margin-top:10px;">
            <summary style="font-size:12px;color:var(--text-secondary);cursor:pointer;">Ko'rib chiqilgan Puskas gollari (${reviewedPuskas.length})</summary>
            <div class="admin-list-stack" style="margin-top:8px;">
              ${reviewedPuskas.map(g => `
                <div class="admin-dispute-item">
                  <div class="admin-round-top">
                    <strong class="text-white">${this.escape(g.title)}</strong>
                    <span class="admin-badge ${g.status === 'approved' ? 'badge-win' : 'badge-loss'}">${g.status === 'approved' ? 'Tasdiqlangan' : 'Rad etilgan'}</span>
                  </div>
                  <div style="font-size:11.5px;color:var(--text-secondary);margin-top:4px;">${this.escape(g.player_name)} ${g.club_name ? '• ' + this.escape(g.club_name) : ''} • ${g.votes_count || 0} ovoz</div>
                </div>
              `).join('')}
            </div>
          </details>
        ` : ''}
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

    let statusBadge = '<span class="admin-badge badge-warn"><span class="admin-pulse-dot is-warn" aria-hidden="true"></span>Kutilmoqda</span>';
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
              <img src="${this.escape(safeUrl)}" alt="Chek" loading="lazy" decoding="async" />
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
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`adminPaymentCard_${paymentId}`);
      }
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
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`adminPaymentCard_${paymentId}`);
      }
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
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`adminPostponeCard_${id}`);
      }
      UI.toast(res.message || "Ko'chirish so'rovi hal qilindi", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async resolvePuskas(id, action) {
    try {
      const res = await API.adminResolvePuskas(id, action);
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`adminPuskasCard_${id}`);
      }
      UI.toast(res.message || 'Puskas goli yangilandi', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  getAwardCandidatesForKey(titleKey) {
    const all = Array.isArray(this.state.allActiveParticipants) && this.state.allActiveParticipants.length > 0
      ? this.state.allActiveParticipants
      : (this.state.active || []).filter(p => p.status === 'active').map(p => ({ ...p, league_code: this.state.activeLeagueCode || 'A' }));

    if (String(titleKey || '').startsWith('league_')) {
      const divCode = String(titleKey).slice('league_'.length).toUpperCase();
      const filtered = all.filter(p => String(p.league_code || 'A').toUpperCase() === divCode);
      return filtered.length > 0 ? filtered : all;
    }
    return all;
  },

  buildAwardRewardPreviewHtml(titleKey) {
    const slot = this.TITLE_SLOTS_META.find(s => s.key === titleKey) || this.TITLE_SLOTS_META[0];
    const currentHolder = (this.state.reigningTitles || []).find(t => t.title_key === titleKey);
    const holderNote = currentHolder
      ? `<div style="margin-top:6px;color:#fbbf24;">Hozirgi egasi: <b>${this.escape(currentHolder.club_name || currentHolder.player_name)}</b> — nishon avtomatik yangi g'olibga o'tadi.</div>`
      : '';
    return `
      <div class="admin-award-preview-box">
        <div><strong>Mukofot:</strong> ${this.escape(slot.reward)} + <b>${this.escape(slot.label)}</b> ko'chma nishoni.</div>
        ${titleKey === 'challenge' ? '<div style="margin-top:4px;color:var(--cyan);">Chellenj g\'olibiga keyingi mavsum ChL uchun to\'g\'ridan-to\'g\'ri yo\'llanma belgisi yoqiladi.</div>' : ''}
        ${holderNote}
      </div>
    `;
  },

  onAwardTitleKeyChange(titleKey) {
    const sel = document.getElementById('awardParticipantSelect');
    const preview = document.getElementById('awardTitlePreviewWrap');
    const candidates = this.getAwardCandidatesForKey(titleKey);
    if (sel) {
      sel.innerHTML = candidates.length === 0
        ? '<option value="">Faol o\'yinchi topilmadi</option>'
        : candidates.map(p => {
            const label = `[${p.league_code || 'A'} Liga] ${p.club_name || p.player_name} — ${p.player_name}${p.username ? ' (@' + p.username + ')' : ''}`;
            return `<option value="${p.id}">${this.escape(label)}</option>`;
          }).join('');
    }
    if (preview) {
      preview.innerHTML = this.buildAwardRewardPreviewHtml(titleKey);
    }
  },

  openAwardTitleModal(presetKey = 'ucl') {
    this.closeAdminModal('adminAwardTitleModal');
    const selectedKey = this.TITLE_SLOTS_META.some(s => s.key === presetKey) ? presetKey : 'ucl';
    const candidates = this.getAwardCandidatesForKey(selectedKey);
    const defaultSeason = this.state.league?.season || '1-Mavsum (2026)';

    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminAwardTitleModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminAwardTitleModal')">
        <div class="modal-dialog" style="max-width:440px;text-align:left;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            <span class="tag-vip admin-vip-crown-pill">${UI.icon('trophy', 12)} <span>G'OLIBNI TAQDIRLASH</span></span>
            <button type="button" class="pp-close-btn" onclick="AdminView.closeAdminModal('adminAwardTitleModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
          </div>
          <h3 style="margin-bottom:4px;">Chempionlik nishonini topshirish</h3>
          <p style="margin-bottom:12px;font-size:12.5px;color:var(--text-secondary);">Musobaqa va g'olibni tanlang — ko'chma nishon, bepul VIP va Telegram tabrik xabari darhol beriladi.</p>

          <form onsubmit="AdminView.submitAwardTitle(event)">
            <div class="form-group">
              <label class="form-label" for="awardTitleKeySelect">Musobaqa turi</label>
              <select id="awardTitleKeySelect" class="form-control" onchange="AdminView.onAwardTitleKeyChange(this.value)">
                ${this.TITLE_SLOTS_META.map(s => `
                  <option value="${s.key}" ${s.key === selectedKey ? 'selected' : ''}>${this.escape(s.label)} (${this.escape(s.reward)})</option>
                `).join('')}
              </select>
            </div>

            <div class="form-group">
              <label class="form-label" for="awardParticipantSelect">G'olib o'yinchi</label>
              <select id="awardParticipantSelect" class="form-control" required>
                ${candidates.length === 0
                  ? '<option value="">Faol o\'yinchi topilmadi</option>'
                  : candidates.map(p => {
                      const label = `[${p.league_code || 'A'} Liga] ${p.club_name || p.player_name} — ${p.player_name}${p.username ? ' (@' + p.username + ')' : ''}`;
                      return `<option value="${p.id}">${this.escape(label)}</option>`;
                    }).join('')}
              </select>
            </div>

            <div class="form-group">
              <label class="form-label" for="awardSeasonLabelInput">Mavsum yorlig'i</label>
              <input type="text" id="awardSeasonLabelInput" class="form-control" value="${this.escape(defaultSeason)}" maxlength="64" placeholder="Masalan: 1-Mavsum (2026)" />
            </div>

            <div id="awardTitlePreviewWrap" style="margin-bottom:12px;">
              ${this.buildAwardRewardPreviewHtml(selectedKey)}
            </div>

            <div class="ui-dialog-actions">
              <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminAwardTitleModal')">Bekor</button>
              <button type="submit" id="btnSubmitAwardTitle" class="pill on ui-dialog-btn" ${candidates.length === 0 ? 'disabled' : ''}>Taqdirlash</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  async submitAwardTitle(e) {
    e.preventDefault();
    const titleKey = document.getElementById('awardTitleKeySelect')?.value || '';
    const participantId = parseInt(document.getElementById('awardParticipantSelect')?.value || '', 10);
    const seasonLabel = (document.getElementById('awardSeasonLabelInput')?.value || '').trim();

    if (!titleKey || !Number.isFinite(participantId)) {
      UI.toast("Musobaqa va g'olib o'yinchini tanlang.", 'warning');
      return;
    }

    const btn = document.getElementById('btnSubmitAwardTitle');
    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }

    try {
      const res = await API.adminAwardTitle({ titleKey, participantId, seasonLabel });
      this.closeAdminModal('adminAwardTitleModal');
      UI.toast(res.message || "G'olib muvaffaqiyatli taqdirlandi!", 'success', 4800);
      await this.loadAdminData(true);
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Taqdirlash'; }
      UI.toast(err.message || "Taqdirlashda xatolik yuz berdi.", 'error', 4200);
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
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`adminDisputeCard_${matchId}`);
      }
      UI.toast(res.message || 'Nizo hal qilindi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  openNextRoundModal() {
    const l = this.state.league;
    if (!l) return;
    const code = this.state.activeLeagueCode || l.code || 'A';
    const curRound = Number(l.current_round) || 1;
    const roundsInfo = this.state.roundsInfo || [];
    const maxRound = Math.max(
      roundsInfo.length > 0 ? roundsInfo[roundsInfo.length - 1].round : 0,
      Number(l.total_rounds) || 0
    );
    if (curRound >= maxRound) {
      UI.toast(`${curRound}-tur oxirgi tur hisoblanadi.`, 'warning');
      return;
    }

    const nextRound = curRound + 1;
    const unfinished = (this.state.matches || []).filter(
      m => Number(m.round) === curRound && !['finished', 'cancelled', 'postponed'].includes(m.status)
    );

    this.closeAdminModal('adminNextRoundModal');
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminNextRoundModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminNextRoundModal')">
        <div class="modal-dialog" style="max-width:440px;text-align:left;">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:10px;">
            <div>
              <span class="admin-eyebrow">KEYINGI TURNI OCHISH • ${this.escape(code)} LIGA</span>
              <h3 style="margin:3px 0 0;">${curRound}-tur → ${nextRound}-tur</h3>
            </div>
            <button type="button" class="pp-close-btn" onclick="AdminView.closeAdminModal('adminNextRoundModal')" aria-label="Yopish">
              ${UI.icon('x', 15)}
            </button>
          </div>

          ${unfinished.length > 0 ? `
            <div class="admin-next-round-warn" id="nextRoundUnfinishedWarn">
              <div class="admin-next-round-warn-head">
                ${UI.icon('alert-triangle', 15)}
                <strong>${curRound}-turda ${unfinished.length} ta tugamagan o'yin bor!</strong>
              </div>
              <ul class="admin-next-round-warn-list">
                ${unfinished.slice(0, 5).map(m => `
                  <li>${this.escape(m.home_club_name || m.home_player_name || 'Mezbon')} vs ${this.escape(m.away_club_name || m.away_player_name || 'Mehmon')}</li>
                `).join('')}
                ${unfinished.length > 5 ? `<li>...va yana ${unfinished.length - 5} ta o'yin</li>` : ''}
              </ul>
              <label class="admin-force-check-row">
                <input type="checkbox" id="nextRoundForceChk" />
                <span>Tugamagan o'yinlar bo'lsa ham ${nextRound}-turni ochishni tasdiqlayman</span>
              </label>
            </div>
          ` : `
            <div class="admin-next-round-ok">
              ${UI.icon('check-circle', 15)}
              <span>${curRound}-turdagi barcha o'yinlar yakunlangan. ${nextRound}-turni ochishga tayyor!</span>
            </div>
          `}

          <form onsubmit="AdminView.submitOpenNextRound(event)">
            <div class="form-group" style="margin-top:12px;">
              <label class="form-label" for="nextRoundDeadlineInput">Muddat (Toshkent vaqti)</label>
              <input
                type="text"
                id="nextRoundDeadlineInput"
                class="form-control"
                value="23:30"
                placeholder="23:30 yoki DD.MM.YYYY 23:30"
                maxlength="40"
                autocomplete="off"
              />
              <small style="display:block;margin-top:4px;font-size:11px;color:var(--text-secondary);">
                Faqat soat yozsangiz (masalan 23:30), ertangi kun 23:30 (Asia/Tashkent) qilib saqlanadi.
              </small>
            </div>

            <div class="admin-switches-box" style="margin-bottom:14px;">
              <label class="admin-switch-row">
                <div>
                  <strong>O'yinchilarga xabar yuborish</strong>
                  <small>Har bir o'yinchiga botdan raqibi va muddati yuboriladi</small>
                </div>
                <span class="admin-switch">
                  <input type="checkbox" id="nextRoundNotifyChk" checked />
                  <span class="admin-switch-slider"></span>
                </span>
              </label>
            </div>

            <div class="ui-dialog-actions">
              <button type="button" class="pill ui-dialog-btn" onclick="AdminView.closeAdminModal('adminNextRoundModal')">Bekor qilish</button>
              <button type="submit" id="btnConfirmNextRound" class="pill on ui-dialog-btn">${nextRound}-turni ochish</button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  async submitOpenNextRound(e) {
    e.preventDefault();
    const l = this.state.league;
    if (!l) return;
    const code = this.state.activeLeagueCode || l.code || 'A';
    const deadline = (document.getElementById('nextRoundDeadlineInput')?.value || '23:30').trim() || '23:30';
    const notifyPlayers = Boolean(document.getElementById('nextRoundNotifyChk')?.checked);
    const forceEl = document.getElementById('nextRoundForceChk');
    const force = forceEl ? Boolean(forceEl.checked) : false;

    const btn = document.getElementById('btnConfirmNextRound');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Ochilmoqda...';
    }

    try {
      const res = await API.adminOpenNextRound(l.id || code, {
        deadline,
        notifyPlayers,
        force
      });
      try { window.TelegramService?.haptic('success'); } catch (err) {}
      this.closeAdminModal('adminNextRoundModal');
      UI.toast(res.message || `${res.currentRound || ''}-tur ochildi!`, 'success', 4500);
      this.state.matchRoundFilter = null;
      await this.loadAdminData(true);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e2) {}
      UI.toast(err.message || 'Keyingi turni ochishda xatolik', 'warning', 4500);
      if (btn) {
        btn.disabled = false;
        btn.textContent = `${(Number(l.current_round) || 1) + 1}-turni ochish`;
      }
    }
  },

  openMatchEditModal(matchId) {
    const m = this.state.matches.find(x => x.id === matchId);
    if (!m) return;
    this._editMatchTechLoss = false;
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
                <input type="number" id="admEditHome" class="form-control" min="0" max="99" value="${hVal}" required oninput="AdminView._editMatchTechLoss = false" style="text-align: center; font-size: 18px; font-weight: 700;" />
              </div>
              <div class="form-group" style="margin: 0;">
                <label class="form-label" for="admEditAway">${this.escape(awayName)}</label>
                <input type="number" id="admEditAway" class="form-control" min="0" max="99" value="${aVal}" required oninput="AdminView._editMatchTechLoss = false" style="text-align: center; font-size: 18px; font-weight: 700;" />
              </div>
            </div>

            <div class="form-group">
              <label class="form-label" for="admEditStatus">Uchrashuv holati</label>
              <select id="admEditStatus" class="form-control">
                <option value="finished" ${m.status === 'finished' || m.status === 'scheduled' || m.status === 'disputed' ? 'selected' : ''}>Yakunlangan (Jadvalga yoziladi)</option>
                <option value="submitted" ${m.status === 'submitted' ? 'selected' : ''}>Kiritilgan (Tasdiq kutilmoqda)</option>
                <option value="scheduled">Kutilmoqda (Hisobni tozalash)</option>
                <option value="postponed" ${m.status === 'postponed' ? 'selected' : ''}>Qoldirilgan (0 ochko • Posterda QOLDIRILDI)</option>
                <option value="cancelled" ${m.status === 'cancelled' ? 'selected' : ''}>Bekor qilingan (0 ochko • Posterda BEKOR QILINDI)</option>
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
    this._editMatchTechLoss = true;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    UI.toast(`Texnik hisob tanlandi: ${homeScore}–${awayScore}. Saqlash tugmasini bosing.`, 'info', 2200);
  },

  async quickSetMatchStatus(matchId, newStatus) {
    try {
      const res = await API.adminUpdateMatchScore(matchId, { status: newStatus });
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      const label = newStatus === 'scheduled'
        ? "O'yin qayta ochildi!"
        : (newStatus === 'postponed' ? "O'yin qoldirildi!" : "O'yin bekor qilindi!");
      UI.toast(res.message || label, 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async submitMatchEdit(e, matchId) {
    e.preventDefault();
    const home_score = parseInt(document.getElementById('admEditHome')?.value || '0', 10);
    const away_score = parseInt(document.getElementById('admEditAway')?.value || '0', 10);
    const status = document.getElementById('admEditStatus')?.value || 'finished';
    const btn = document.getElementById('btnSaveAdminMatch');

    if (status !== 'scheduled' && status !== 'cancelled' && status !== 'postponed' && (isNaN(home_score) || isNaN(away_score) || home_score < 0 || away_score < 0)) {
      UI.toast("Hisob to'g'ri raqamlarda kiritilishi shart.", 'warning');
      return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }
    try {
      const isTechLoss = Boolean(this._editMatchTechLoss)
        && status === 'finished'
        && ((home_score === 3 && away_score === 0) || (home_score === 0 && away_score === 3));
      const res = await API.adminUpdateMatchScore(matchId, {
        home_score,
        away_score,
        status,
        is_technical_loss: isTechLoss
      });
      this._editMatchTechLoss = false;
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
    const notifCfg = this.state.notificationSettings || { reminders_enabled: true, events_enabled: true, group_moderation_enabled: true };
    const notifRemindersOn = notifCfg.reminders_enabled !== false;
    const notifEventsOn = notifCfg.events_enabled !== false;
    const groupModOn = notifCfg.group_moderation_enabled !== false;
    const subCfg = this.state.subscriptionSettings || {
      enabled: true,
      channel_id: '@efootballleagueuz',
      channel_url: 'https://t.me/efootballleagueuz',
      group_id: '',
      group_url: ''
    };
    const pr = this.state.premiere || {
      enabled: false,
      rawEnabled: false,
      title: '2-Mavsum (2027) Premyerasi',
      openAtInput: '',
      phase: 'open'
    };
    const premiereBadge = !pr.enabled
      ? { cls: 'badge-muted', txt: "O'CHIK" }
      : (pr.phase === 'vip_early'
        ? { cls: 'badge-warn', txt: 'VIP ERTA KIRISH' }
        : (pr.phase === 'countdown'
          ? { cls: 'badge-cyan', txt: 'SANOQ FAOL' }
          : { cls: 'badge-win', txt: 'OCHIQ' }));
    const vipPreviewTxt = this.formatPremiereVipPreview(pr.openAtInput);

    panel.innerHTML = `
      <!-- Season Launch Premiere Countdown & VIP 24h Early Access Card -->
      <div class="admin-card" id="adminPremiereSettingsCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">SERVER VAQTI • VIP 24 SOAT ERTA</span>
            <h3 style="display:flex;align-items:center;gap:7px;">
              ${UI.icon('sparkles', 16)}
              <span>Yangi mavsum premyerasi</span>
            </h3>
          </div>
          <span class="admin-badge ${premiereBadge.cls}">${premiereBadge.txt}</span>
        </div>

        <form onsubmit="AdminView.savePremiereSettings(event, true)">
          <div class="form-group">
            <label class="form-label" for="setPremiereTitle">Premyera sarlavhasi</label>
            <input
              type="text"
              id="setPremiereTitle"
              class="form-control"
              value="${this.escape(pr.title || '2-Mavsum (2027) Premyerasi')}"
              placeholder="2-Mavsum (2027) Premyerasi"
              maxlength="90"
            />
          </div>

          <div class="form-group" style="margin-bottom:8px;">
            <label class="form-label" for="setPremiereOpenAt">Umumiy ochilish vaqti (Toshkent, UTC+5)</label>
            <input
              type="datetime-local"
              id="setPremiereOpenAt"
              class="form-control"
              value="${this.escape(pr.openAtInput || '')}"
              oninput="AdminView.updatePremiereVipPreview()"
            />
          </div>

          <div class="admin-premiere-vip-preview" id="premiereVipPreviewRow">
            ${UI.icon('crown', 14)}
            <span id="premiereVipPreviewText">${this.escape(vipPreviewTxt)}</span>
          </div>

          <div class="admin-premiere-actions">
            <button type="submit" id="btnSavePremiereEnable" class="pill on" style="width:100%;min-height:41px;">
              ${UI.icon('clock', 14)}
              <span>Premyerani saqlash / yoqish</span>
            </button>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <button type="button" id="btnPremiereOpenNow" class="pill" style="min-height:38px;color:var(--win);border-color:rgba(45,224,138,0.35);font-size:12px;" onclick="AdminView.openPremiereNow()">
                ${UI.icon('unlock', 13)}
                <span>Hoziroq ochish</span>
              </button>
              <button type="button" id="btnPremiereDisable" class="pill" style="min-height:38px;color:var(--text-secondary);font-size:12px;" onclick="AdminView.disablePremiere()">
                ${UI.icon('x', 13)}
                <span>O'chirish</span>
              </button>
            </div>
          </div>
        </form>
      </div>

      <!-- Mandatory Subscription Settings Card (Channel + Group) -->
      <div class="admin-card" id="adminSubscriptionSettingsCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">KANAL + GURUH TEKSHIRUVI</span>
            <h3 style="display:flex;align-items:center;gap:7px;">
              ${UI.icon('shield-check', 16)}
              <span>Majburiy obuna</span>
            </h3>
          </div>
          <span class="admin-badge ${subCfg.enabled ? 'badge-win' : 'badge-muted'}">${subCfg.enabled ? 'YOQILGAN' : "O'CHIK"}</span>
        </div>

        <form onsubmit="AdminView.saveSubscriptionSettings(event)">
          <div class="admin-switches-box" style="margin-bottom:12px;">
            <label class="admin-switch-row">
              <div>
                <strong>Majburiy obunani yoqish</strong>
                <small>Adminlar avtomatik tekshiruvdan o'tadi</small>
              </div>
              <span class="admin-switch">
                <input type="checkbox" id="setSubEnabled" ${subCfg.enabled ? 'checked' : ''} />
                <span class="admin-switch-slider"></span>
              </span>
            </label>
          </div>

          <div class="form-group">
            <label class="form-label" for="setSubChannelId">Rasmiy kanal (@username yoki -100... ID)</label>
            <input type="text" id="setSubChannelId" class="form-control" value="${this.escape(subCfg.channel_id || '')}" placeholder="@efootballleagueuz" maxlength="100" />
          </div>
          <div class="form-group">
            <label class="form-label" for="setSubChannelUrl">Kanal havolasi (URL)</label>
            <input type="text" id="setSubChannelUrl" class="form-control" value="${this.escape(subCfg.channel_url || '')}" placeholder="https://t.me/efootballleagueuz" maxlength="180" />
          </div>
          <div class="form-group">
            <label class="form-label" for="setSubGroupId">Rasmiy guruh (@username yoki -100... ID)</label>
            <input type="text" id="setSubGroupId" class="form-control" value="${this.escape(subCfg.group_id || '')}" placeholder="@guruh_username yoki -1001234567890" maxlength="100" />
          </div>
          <div class="form-group">
            <label class="form-label" for="setSubGroupUrl">Guruh havolasi (Invite URL)</label>
            <input type="text" id="setSubGroupUrl" class="form-control" value="${this.escape(subCfg.group_url || '')}" placeholder="https://t.me/+invite_link" maxlength="180" />
          </div>

          <button type="submit" id="btnSaveSubSettings" class="pill on" style="width:100%;min-height:40px;">
            ${UI.icon('check', 15)}
            <span>Obuna sozlamalarini saqlash</span>
          </button>
        </form>
      </div>

      <!-- Auto-Notifications Toggle Card (4H) -->
      <div class="admin-card" id="adminNotificationsSettingsCard">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">TELEGRAM BOT (ASIA/TASHKENT)</span>
            <h3 style="display:flex;align-items:center;gap:7px;">
              ${UI.icon('bell', 16)}
              <span>Avto-bildirishnomalar</span>
            </h3>
          </div>
          <span class="admin-badge badge-cyan">BOT</span>
        </div>

        <div class="admin-switches-box">
          <label class="admin-switch-row">
            <div>
              <strong>18:00 va 21:00 eslatmalar</strong>
              <small>O'ynamagan o'yinchilarga Toshkent vaqti bilan kunlik shaxsiy eslatma</small>
            </div>
            <span class="admin-switch">
              <input type="checkbox" id="setNotifReminders" ${notifRemindersOn ? 'checked' : ''} onchange="AdminView.toggleNotificationSetting()" />
              <span class="admin-switch-slider"></span>
            </span>
          </label>

          <label class="admin-switch-row">
            <div>
              <strong>Tur/Qur'a avto-xabarlari</strong>
              <small>Tur tugashi, yangi tur ochilishi, qur'a va mavsum yakuni xabarlari</small>
            </div>
            <span class="admin-switch">
              <input type="checkbox" id="setNotifEvents" ${notifEventsOn ? 'checked' : ''} onchange="AdminView.toggleNotificationSetting()" />
              <span class="admin-switch-slider"></span>
            </span>
          </label>

          <label class="admin-switch-row">
            <div>
              <strong>Guruh Avto-Moderatori (Anti-Spam / So'kinish)</strong>
              <small>Begona t.me linklar va so'kinishni o'chiradi (adminlarga ta'sir qilmaydi)</small>
            </div>
            <span class="admin-switch">
              <input type="checkbox" id="setGroupModeration" ${groupModOn ? 'checked' : ''} onchange="AdminView.toggleNotificationSetting()" />
              <span class="admin-switch-slider"></span>
            </span>
          </label>

          <label class="admin-switch-row" id="adminWinterSnowToggleRow">
            <div>
              <strong style="display:inline-flex;align-items:center;gap:5px;">
                ${UI.icon('snowflake', 14)}
                <span>Qishki qor rejimi (Barchaga)</span>
              </strong>
              <small>Mini App bo'ylab qor yog'ishi va tokchalarda koptok fizikasi (1 bosishda barchaga o'chadi)</small>
            </div>
            <span class="admin-switch">
              <input type="checkbox" id="setWinterSnowGlobal" ${this.state.snowEnabled !== false ? 'checked' : ''} onchange="AdminView.toggleGlobalSnow()" />
              <span class="admin-switch-slider"></span>
            </span>
          </label>
        </div>
      </div>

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

      <!-- AI System Health Monitor Card (09:00 & 21:00 Asia/Tashkent) -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">AI TIZIM MONITORINGI (09:00 / 21:00)</span>
            <h3>Avtomatik AI Tizim Analizi</h3>
          </div>
          <span class="admin-badge badge-cyan">${UI.icon('activity', 12)} <span>2x / kun</span></span>
        </div>
        <p style="font-size: 12.5px; color: var(--text-secondary); margin: 0 0 12px; line-height: 1.5;">
          Toshkent vaqti bilan kuniga 2 marta (09:00 va 21:00) Frontend, Backend, Bot xatolari, DB/Neon va qolib ketgan o'yinlarni Gemini AI tahlil qilib Telegramga yuboradi.
        </p>
        <button type="button" id="btnRunAiHealthCheck" class="pill on" style="width: 100%; min-height: 42px;" onclick="AdminView.triggerAiHealthCheck(this)">
          ${UI.icon('cpu', 15)}
          <span>AI Tekshiruvni boshlash</span>
        </button>
        <div id="adminAiHealthResultBox" style="margin-top: 10px;"></div>
      </div>

      <!-- Daily AI Learning & Knowledge Base Card (22:00 Asia/Tashkent) -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">AI KUNLIK O'RGANISH (22:00)</span>
            <h3>AI Bilim Bazasi</h3>
          </div>
          <span class="admin-badge badge-cyan">${UI.icon('brain', 12)} <span>Avto 22:00</span></span>
        </div>
        <p style="font-size: 12.5px; color: var(--text-secondary); margin: 0 0 12px; line-height: 1.5;">
          Bot kanal postlari, guruh xabarlari va support murojaatlaridan har kuni 22:00 da foydali yangiliklarni o'rganadi va Support AI kontekstini avtomatik yangilaydi.
        </p>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
          <button type="button" id="btnRunAiLearning" class="pill on" style="min-height: 40px; font-size: 12px;" onclick="AdminView.triggerAiLearningRun(this)">
            ${UI.icon('brain', 14)}
            <span>AI Bilimini yangilash</span>
          </button>
          <button type="button" class="pill" style="min-height: 40px; font-size: 12px;" onclick="AdminView.openAiKnowledgeModal()">
            ${UI.icon('scroll-text', 14)}
            <span>Bilimlarni ko'rish</span>
          </button>
        </div>
        <div id="adminAiLearningResultBox" style="margin-top: 10px;"></div>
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

  async saveSubscriptionSettings(e) {
    e.preventDefault();
    const btn = document.getElementById('btnSaveSubSettings');
    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }
    try {
      const res = await API.adminUpdateSubscriptionSettings({
        enabled: Boolean(document.getElementById('setSubEnabled')?.checked),
        channel_id: (document.getElementById('setSubChannelId')?.value || '').trim(),
        channel_url: (document.getElementById('setSubChannelUrl')?.value || '').trim(),
        group_id: (document.getElementById('setSubGroupId')?.value || '').trim(),
        group_url: (document.getElementById('setSubGroupUrl')?.value || '').trim()
      });
      if (res.subscriptionSettings) {
        this.state.subscriptionSettings = res.subscriptionSettings;
      }
      try { window.TelegramService?.haptic('success'); } catch (e2) {}
      UI.toast(res.message || 'Majburiy obuna sozlamalari saqlandi', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Saqlashda xatolik', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${UI.icon('check', 15)}<span>Obuna sozlamalarini saqlash</span>`;
      }
    }
  },

  async toggleNotificationSetting() {
    const remEl = document.getElementById('setNotifReminders');
    const evEl = document.getElementById('setNotifEvents');
    const modEl = document.getElementById('setGroupModeration');
    const prev = { ...(this.state.notificationSettings || { reminders_enabled: true, events_enabled: true, group_moderation_enabled: true }) };
    const next = {
      reminders_enabled: remEl ? Boolean(remEl.checked) : prev.reminders_enabled,
      events_enabled: evEl ? Boolean(evEl.checked) : prev.events_enabled,
      group_moderation_enabled: modEl ? Boolean(modEl.checked) : prev.group_moderation_enabled
    };
    this.state.notificationSettings = next;

    try {
      const res = await API.adminUpdateNotificationSettings(next);
      if (res.notificationSettings) {
        this.state.notificationSettings = res.notificationSettings;
      }
      try { window.TelegramService?.haptic('selection'); } catch (e) {}
      UI.toast(res.message || 'Bot va moderatsiya sozlamalari saqlandi', 'success', 2600);
    } catch (err) {
      this.state.notificationSettings = prev;
      if (remEl) remEl.checked = prev.reminders_enabled;
      if (evEl) evEl.checked = prev.events_enabled;
      if (modEl) modEl.checked = prev.group_moderation_enabled;
      UI.toast(err.message || 'Sozlamani saqlab bo‘lmadi', 'error');
    }
  },

  async toggleGlobalSnow() {
    const el = document.getElementById('setWinterSnowGlobal');
    const prev = this.state.snowEnabled !== false;
    const next = el ? Boolean(el.checked) : !prev;
    this.state.snowEnabled = next;

    try {
      const res = await API.adminUpdateSnow(next);
      const finalVal = typeof res.enabled === 'boolean' ? res.enabled : next;
      this.state.snowEnabled = finalVal;
      if (el) el.checked = finalVal;
      window.WinterSnow?.setGlobalEnabled?.(finalVal);
      try { window.UISound?.tap(); } catch (e) {}
      UI.toast(res.message || (finalVal ? 'Qishki qor rejimi yoqildi' : "Qishki qor rejimi barchaga o'chirildi"), 'success', 2800);
    } catch (err) {
      this.state.snowEnabled = prev;
      if (el) el.checked = prev;
      UI.toast(err.message || 'Qishki qor sozlamasini saqlab bo‘lmadi', 'error');
    }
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

  formatPremiereVipPreview(localInputVal) {
    const raw = String(localInputVal || '').trim();
    if (!raw) return 'VIP erta kirish: ochilish sanasi kiritilmagan (24 soat oldin avtomatik ochiladi)';
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return 'VIP erta kirish: aniq sanani tanlang';
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+05:00`;
    const publicMs = Date.parse(iso);
    if (!Number.isFinite(publicMs)) return 'VIP erta kirish: aniq sanani tanlang';
    const vipMs = publicMs - 24 * 60 * 60 * 1000;
    const d = new Date(vipMs + 5 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const formatted = `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} (Toshkent)`;
    return `VIP erta kirish: ${formatted}`;
  },

  updatePremiereVipPreview() {
    const inp = document.getElementById('setPremiereOpenAt');
    const out = document.getElementById('premiereVipPreviewText');
    if (out) {
      out.textContent = this.formatPremiereVipPreview(inp ? inp.value : '');
    }
  },

  async savePremiereSettings(e, enable = true) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const title = (document.getElementById('setPremiereTitle')?.value || '').trim();
    const openAt = (document.getElementById('setPremiereOpenAt')?.value || '').trim();
    if (enable && !openAt) {
      UI.toast('Ochilish sanasi va vaqtini tanlang!', 'warning');
      return;
    }
    const btn = document.getElementById('btnSavePremiereEnable');
    if (btn) btn.disabled = true;
    try {
      const res = await API.adminSavePremiere({
        enabled: Boolean(enable),
        open_at: openAt,
        title: title || '2-Mavsum (2027) Premyerasi'
      });
      if (res.premiere) this.state.premiere = res.premiere;
      try { window.UISound?.success(); } catch (err) {}
      UI.toast(res.message || 'Premyera sozlamalari saqlandi', 'success');
      await this.loadAdminData(true, { forceRefresh: true });
    } catch (err) {
      UI.toast(err.message || 'Premyerani saqlashda xatolik', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async openPremiereNow() {
    const ok = await UI.confirm(
      "Yangi mavsumni hoziroq barcha o'yinchilar uchun ochmoqchimisiz?",
      { title: 'Hoziroq ochish', confirmText: 'Ochish' }
    );
    if (!ok) return;
    try {
      const title = (document.getElementById('setPremiereTitle')?.value || this.state.premiere?.title || '').trim();
      const res = await API.adminSavePremiere({ openNow: true, title });
      if (res.premiere) this.state.premiere = res.premiere;
      try { window.UISound?.success(); } catch (e) {}
      UI.toast(res.message || 'Yangi mavsum hoziroq ochildi!', 'success');
      await this.loadAdminData(true, { forceRefresh: true });
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async disablePremiere() {
    try {
      const title = (document.getElementById('setPremiereTitle')?.value || this.state.premiere?.title || '').trim();
      const openAt = (document.getElementById('setPremiereOpenAt')?.value || '').trim();
      const res = await API.adminSavePremiere({ enabled: false, open_at: openAt, title });
      if (res.premiere) this.state.premiere = res.premiere;
      UI.toast(res.message || "Premyera rejimi o'chirildi.", 'info');
      await this.loadAdminData(true, { forceRefresh: true });
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async completeSeason(force = false) {
    const code = this.state.activeLeagueCode || 'A';
    if (!force) {
      const ok = await UI.confirm(
        `${code} Liga mavsumini rasman yakunlamoqchimisiz? Final jadval, g'olib nishoni va barcha o'yinlar arxivga saqlanadi.`,
        { title: 'Mavsumni yakunlash', confirmText: 'Yakunlash' }
      );
      if (!ok) return;
    }
    try {
      const res = await API.adminCompleteSeason(code, force);
      this.closeAdminModal('adminCompleteSeasonBlockedModal');
      try { window.UISound?.success(); } catch (e) { }
      UI.toast(res.message || 'Mavsum yakunlandi va arxivga saqlandi!', 'success', 4500);
      await this.loadAdminData(true, { forceRefresh: true });
    } catch (err) {
      const blocking = err?.data?.blockingMatches;
      if (Array.isArray(blocking) && blocking.length > 0 && !force) {
        this.openCompleteSeasonBlockedModal(code, blocking, err.message);
        return;
      }
      UI.toast(err.message || 'Xatolik yuz berdi', 'error', 4200);
    }
  },

  openCompleteSeasonBlockedModal(leagueCode, blockingMatches, message = '') {
    const listHtml = blockingMatches.map(bm => `
      <div class="admin-blocking-item">
        <span class="admin-blocking-dot" aria-hidden="true"></span>
        <span>${this.escape(bm.label || `${bm.round}-tur: ${bm.home_club} vs ${bm.away_club} — tasdiqlanmagan`)}</span>
      </div>
    `).join('');

    UI.modal('adminCompleteSeasonBlockedModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-warn">${UI.icon('alert-triangle', 13)} <span>${this.escape(leagueCode)} LIGA • ${blockingMatches.length} TA O'YIN</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('adminCompleteSeasonBlockedModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin:6px 0 6px;">Yakunlanmagan o'yinlar topildi</h3>
      <p style="text-align:left;margin:0 0 10px;font-size:12.5px;color:var(--text-secondary);line-height:1.45;">
        ${this.escape(message || `${leagueCode} Ligada quyidagi faol o'yinlar hali tasdiqlanmagan. Ularni yopishingiz yoki mavsumni baribir majburiy yakunlashingiz mumkin.`)}
      </p>
      <div class="admin-blocking-list" id="adminBlockingMatchesList">
        ${listHtml}
      </div>
      <div class="ui-dialog-actions" style="margin-top:14px;flex-direction:column;gap:8px;">
        <button type="button" id="btnForceCompleteSeason" class="pill on" style="width:100%;min-height:42px;background:linear-gradient(90deg, #f59e0b, #ef4444);" onclick="AdminView.forceCompleteSeason()">
          ${UI.icon('zap', 14)}
          <span>Baribir majburiy yakunlash</span>
        </button>
        <button type="button" class="pill" style="width:100%;min-height:38px;" onclick="UI.closeModal('adminCompleteSeasonBlockedModal')">
          Yopish
        </button>
      </div>
    `, { maxWidth: '450px' });
  },

  async forceCompleteSeason() {
    const btn = document.getElementById('btnForceCompleteSeason');
    if (btn) btn.disabled = true;
    try {
      await this.completeSeason(true);
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async grantSeasonPassFromForm(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const inp = document.getElementById('adminGrantPassUsername');
    const raw = (inp?.value || '').trim();
    if (!raw) {
      UI.toast("Iltimos, o'yinchining @username ini kiriting.", 'warning');
      return;
    }
    const btn = document.getElementById('btnAdminGrantPass');
    if (btn) btn.disabled = true;
    try {
      const payload = /^\d+$/.test(raw)
        ? { telegram_id: raw, source: 'admin_grant', amount: 25000 }
        : { username: raw.replace(/^@+/, ''), source: 'admin_grant', amount: 25000 };
      const res = await API.adminGrantSeasonPass(payload);
      if (Array.isArray(res.passes)) this.state.seasonPasses = res.passes;
      if (inp) inp.value = '';
      try { window.UISound?.success(); } catch (err) {}
      UI.toast(res.message || '2-Mavsum chiptasi berildi!', 'success');
      this.renderDashboardBody(false);
    } catch (err) {
      UI.toast(err.message || 'Chipta berishda xatolik', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async removeSeasonPass(id) {
    const ok = await UI.confirm("Ushbu 2-mavsum chiptasini o'chirmoqchimisiz?", {
      title: "Chiptani o'chirish",
      confirmText: "O'chirish",
      danger: true
    });
    if (!ok) return;
    try {
      const res = await API.adminDeleteSeasonPass(id);
      if (Array.isArray(res.passes)) this.state.seasonPasses = res.passes;
      UI.toast(res.message || "Chipta o'chirildi.", 'info');
      this.renderDashboardBody(false);
    } catch (err) {
      UI.toast(err.message || "O'chirishda xatolik", 'error');
    }
  },

  async startNewSeason() {
    const ok = await UI.confirm(
      "Yangi mavsum boshlashni tasdiqlaysizmi? Barcha A–D ligalar, o'yinlar, ChL va Chellenj setkalari tozalanadi. Arxivlar, Chempionlar zali, faol VIP'lar va 2-Mavsum chiptalari (to'laganlar) 100% saqlanib qoladi!",
      { title: 'Yangi mavsum boshlash', confirmText: 'Tozalash va boshlash', danger: true }
    );
    if (!ok) return;
    try {
      const res = await API.adminStartNewSeason();
      try { window.UISound?.success(); } catch (e) { }
      UI.toast(res.message || 'Yangi mavsum boshlandi!', 'success', 5000);
      await this.loadAdminData(true, { forceRefresh: true });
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

  async triggerAiHealthCheck(btnEl = null) {
    const btn = btnEl || document.getElementById('btnRunAiHealthCheck') || document.getElementById('adminHubAiCheckBtn');
    const prevHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${UI.icon('refresh-cw', 14)} <span>Tahlil qilinmoqda...</span>`;
    }
    try {
      const res = await API.adminRunAiHealthCheck(12);
      if (!res || res.success === false) {
        UI.toast(res?.message || 'AI tekshiruvni bajarib bo‘lmadi.', 'warning');
      } else {
        UI.toast(res.message || 'AI tekshiruv hisoboti Telegramga yuborildi!', res.hasIssues ? 'warning' : 'success', 4500);
        const box = document.getElementById('adminAiHealthResultBox');
        if (box) {
          const badgeCls = res.hasIssues ? 'badge-loss' : 'badge-win';
          const statusTxt = res.hasIssues
            ? `${res.errorTotal || 0} ta xato / ${(res.systemIssues || []).length} ta ogohlantirish`
            : 'Muammo topilmadi';
          box.innerHTML = `
            <div style="padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); font-size: 12px; line-height: 1.5;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
                <span class="admin-badge ${badgeCls}">${this.escape(statusTxt)}</span>
                <span style="color:var(--text-secondary);">RAM: ${res.memory?.rssMb || 0} MB • ${this.escape(res.uptimeHuman || '')}</span>
              </div>
              <div style="color:var(--text-secondary);">
                Frontend: ${res.errorCountsBySource?.frontend || 0} • Backend: ${res.errorCountsBySource?.backend || 0} • Bot: ${res.errorCountsBySource?.bot || 0}
              </div>
            </div>
          `;
        }
      }
    } catch (err) {
      UI.toast(err.message || 'AI tekshiruvda xatolik yuz berdi.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
      }
    }
  },

  async triggerAiLearningRun(btnEl = null) {
    const btn = btnEl || document.getElementById('btnRunAiLearning');
    const prevHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${UI.icon('refresh-cw', 14)} <span>O'rganilmoqda...</span>`;
    }
    try {
      const res = await API.adminRunAiLearning();
      if (!res || res.success === false) {
        UI.toast(res?.message || "AI bilimini yangilab bo'lmadi.", 'warning');
      } else {
        UI.toast(res.message || 'AI bilim bazasi yangilandi!', 'success', 4500);
        const box = document.getElementById('adminAiLearningResultBox');
        if (box) {
          box.innerHTML = `
            <div style="padding: 10px 12px; border-radius: 10px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); font-size: 12px; line-height: 1.5;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
                <span class="admin-badge badge-win">+${res.addedCount || 0} yangi • ${res.totalFacts || 0} jami</span>
                <span style="color:var(--text-secondary);">${this.escape(res.dateKey || '')}</span>
              </div>
              <div style="color:var(--text-secondary);">
                Kanal: ${res.chCount || 0} • Guruh: ${res.grCount || 0} • Support: ${res.supCount || 0}
              </div>
            </div>
          `;
        }
      }
    } catch (err) {
      UI.toast(err.message || 'AI bilim yangilashda xatolik.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
      }
    }
  },

  async openAiKnowledgeModal() {
    UI.modal('adminAiKnowledgeModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('brain', 13)} <span>AI BILIM BAZASI</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('adminAiKnowledgeModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '470px' });

    try {
      const data = await API.adminGetAiKnowledge();
      this.renderAiKnowledgeModalBody(data);
    } catch (err) {
      UI.closeModal('adminAiKnowledgeModal');
      UI.toast(err.message || "Bilim bazasini yuklab bo'lmadi.", 'error');
    }
  },

  renderAiKnowledgeModalBody(data) {
    const facts = data?.facts || [];
    const counts = data?.todayCounts || { channel: 0, group: 0, support: 0 };

    UI.modal('adminAiKnowledgeModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('brain', 13)} <span>AI BILIM BAZASI (${facts.length})</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('adminAiKnowledgeModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.04);font-size:11.5px;color:var(--text-secondary);">
        <span>Bugungi xabarlar (${this.escape(data?.dateKey || '')}):</span>
        <strong style="color:#fff;">Kanal ${counts.channel} • Guruh ${counts.group} • Support ${counts.support}</strong>
      </div>

      <form onsubmit="AdminView.submitManualAiKnowledge(event)" style="display:flex;gap:6px;margin-bottom:12px;">
        <select id="aiKnowledgeCat" class="form-control" style="width:110px;padding:8px 6px;font-size:12px;">
          <option value="announcement">E'lon</option>
          <option value="rule">Qoida</option>
          <option value="faq">Savol-javob</option>
          <option value="general">Umumiy</option>
        </select>
        <input type="text" id="aiKnowledgeInput" class="form-control" placeholder="Yangi fakt qo'shish..." style="flex:1;padding:8px 10px;font-size:12.5px;" minlength="6" maxlength="400" required />
        <button type="submit" class="pill on" style="padding:0 12px;min-height:36px;flex-shrink:0;" aria-label="Qo'shish">${UI.icon('plus', 14)}</button>
      </form>

      <div style="max-height:52vh;overflow-y:auto;display:flex;flex-direction:column;gap:8px;text-align:left;">
        ${facts.length === 0 ? `
          <div style="padding:18px;text-align:center;color:var(--text-secondary);font-size:12.5px;">
            Hozircha saqlangan faol AI bilimlari yo'q. Har kuni 22:00 da avtomatik to'planadi yoki yuqoridan qo'lda qo'shishingiz mumkin.
          </div>
        ` : facts.map(f => `
          <div id="adminAiFactCard_${f.id}" style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:10px 11px;border-radius:11px;background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.07);">
            <div style="flex:1;min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
                <span class="admin-badge badge-muted" style="font-size:10px;padding:2px 6px;">${this.escape(f.category)}</span>
                <small style="color:var(--text-secondary);font-size:10.5px;">#${f.id} • ${this.escape(f.source || 'channel')}</small>
              </div>
              <div style="font-size:12.5px;color:#e2e8f0;line-height:1.45;word-break:break-word;">${this.escape(f.fact_text)}</div>
            </div>
            <button type="button" class="admin-mini-btn btn-danger-outline" style="flex-shrink:0;padding:5px 7px;" onclick="AdminView.deleteAiKnowledgeFact(${f.id})" title="O'chirish" aria-label="O'chirish">
              ${UI.icon('trash-2', 13)}
            </button>
          </div>
        `).join('')}
      </div>

      <div style="display:flex;gap:8px;margin-top:12px;">
        <button type="button" class="pill on" style="flex:1;" onclick="AdminView.triggerAiLearningFromModal(this)">
          ${UI.icon('brain', 14)}
          <span>AI Bilimini yangilash</span>
        </button>
        <button type="button" class="pill" onclick="UI.closeModal('adminAiKnowledgeModal')">Yopish</button>
      </div>
    `, { maxWidth: '470px' });
  },

  async submitManualAiKnowledge(e) {
    e.preventDefault();
    const cat = document.getElementById('aiKnowledgeCat')?.value || 'general';
    const input = document.getElementById('aiKnowledgeInput');
    const txt = (input?.value || '').trim();
    if (txt.length < 6) return;
    try {
      await API.adminAddAiKnowledge(cat, txt);
      UI.toast("Yangi bilim bazaga qo'shildi!", 'success');
      const fresh = await API.adminGetAiKnowledge();
      this.renderAiKnowledgeModalBody(fresh);
    } catch (err) {
      UI.toast(err.message || "Qo'shishda xatolik", 'error');
    }
  },

  async deleteAiKnowledgeFact(id) {
    const ok = await UI.confirm("Ushbu AI bilimini bazadan o'chirmoqchimisiz?", {
      title: "Bilimni o'chirish",
      confirmText: "O'chirish",
      danger: true
    });
    if (!ok) return;
    try {
      await API.adminDeleteAiKnowledge(id);
      if (window.Motion?.collapseAndRemove) {
        await Motion.collapseAndRemove(`adminAiFactCard_${id}`);
      }
      UI.toast("Bilim bazadan o'chirildi.", 'info');
      const fresh = await API.adminGetAiKnowledge();
      this.renderAiKnowledgeModalBody(fresh);
    } catch (err) {
      UI.toast(err.message || "O'chirishda xatolik", 'error');
    }
  },

  async triggerAiLearningFromModal(btn) {
    await this.triggerAiLearningRun(btn);
    try {
      const fresh = await API.adminGetAiKnowledge();
      this.renderAiKnowledgeModalBody(fresh);
    } catch (e) {}
  },

  // =========================================================================
  // ADMIN PLAYOFF ROUND MANAGER (ChL & Chellenj Liga — 1/8, 1/4, 1/2, Final)
  // =========================================================================
  toTashkentDatetimeLocal(isoStr) {
    const dt = isoStr ? new Date(isoStr) : null;
    let ms;
    if (dt && Number.isFinite(dt.getTime())) {
      ms = dt.getTime() + 5 * 3600 * 1000;
    } else {
      // Default to tomorrow 23:30 Asia/Tashkent
      const nowUz = new Date(Date.now() + 5 * 3600 * 1000);
      nowUz.setUTCDate(nowUz.getUTCDate() + 1);
      nowUz.setUTCHours(23, 30, 0, 0);
      ms = nowUz.getTime();
    }
    const u = new Date(ms);
    const y = u.getUTCFullYear();
    const m = String(u.getUTCMonth() + 1).padStart(2, '0');
    const d = String(u.getUTCDate()).padStart(2, '0');
    const hh = String(u.getUTCHours()).padStart(2, '0');
    const mi = String(u.getUTCMinutes()).padStart(2, '0');
    return `${y}-${m}-${d}T${hh}:${mi}`;
  },

  async loadPlayoffAdminRounds(type = 'UCL', forceRefresh = false) {
    const norm = type === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    const bodyArea = document.getElementById('adminBodyArea');
    if (!bodyArea) return;
    const reqId = ++this.state.playoffRoundsReqId;

    const leagueSelect = document.getElementById('adminLeagueDropdown');
    if (leagueSelect && leagueSelect.value !== norm) {
      leagueSelect.value = norm;
    }

    const title = norm === 'CHALLENGE' ? 'Chellenj Liga' : 'ChL (Chempionlar Ligasi)';
    const topName = document.getElementById('adminTopLeagueName');
    if (topName) topName.textContent = `${title} • Bosqichlar boshqaruvi`;

    bodyArea.innerHTML = `
      <div class="state-box" style="margin-top: 24px;">
        <div class="spinner"></div>
        <div class="loading-status-text" style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">
          ${this.escape(title)} bosqichlari yuklanmoqda...
        </div>
      </div>
    `;

    try {
      const auth = await API.checkAdminAuth(forceRefresh ? { forceRefresh: true } : {}).catch(() => ({ isAdmin: false }));
      if (!auth || !auth.isAdmin) {
        this.state.authorized = false;
        bodyArea.innerHTML = `<div class="state-box"><h3 style="color:var(--loss);">Kirish taqiqlangan</h3></div>`;
        return;
      }
      this.state.authorized = true;

      const data = await API.adminGetPlayoffRounds(norm, { forceRefresh: true });
      if (reqId !== this.state.playoffRoundsReqId || this.state.activeLeagueCode !== norm) return;

      this.state.playoffRoundsType = norm;
      this.state.playoffRoundsData = data;
      this.renderPlayoffRoundsManager(bodyArea, data);
    } catch (err) {
      if (reqId !== this.state.playoffRoundsReqId) return;
      bodyArea.innerHTML = `
        <div class="state-box" style="margin-top: 20px;">
          <h3 style="color: var(--loss);">Bosqichlarni yuklab bo'lmadi</h3>
          <p>${this.escape(err.message || 'Server xatosi')}</p>
          <button type="button" class="pill on" onclick="AdminView.loadPlayoffAdminRounds('${norm}', true)">Qayta urinish</button>
        </div>
      `;
    }
  },

  renderPlayoffRoundsManager(container, data) {
    if (!container || !data) return;
    const type = data.type === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    const isCh = type === 'CHALLENGE';
    const title = isCh ? 'Chellenj Liga' : 'ChL (Chempionlar Ligasi)';
    const rounds = Array.isArray(data.rounds) ? data.rounds : [];

    const cardsHtml = rounds.map((r) => {
      const isLocked = r.status === 'locked';
      const isCompleted = r.status === 'completed';
      const isOpen = r.status === 'open';

      let badgeHtml = '';
      if (isLocked) {
        badgeHtml = `<span class="admin-pf-status-badge is-locked">${UI.icon('lock', 12)} <span>Ochilmagan (Yopiq)</span></span>`;
      } else if (isCompleted) {
        badgeHtml = `<span class="admin-pf-status-badge is-completed">${UI.icon('check-circle', 12)} <span>Yakunlangan</span></span>`;
      } else {
        const dlPart = r.deadline_formatted ? ` • Deadline: ${this.escape(r.deadline_formatted)}` : '';
        badgeHtml = `<span class="admin-pf-status-badge is-open">${UI.icon('clock', 12)} <span>Ochiq${dlPart}</span></span>`;
      }

      const pct = r.totalMatches > 0 ? Math.min(100, Math.round((r.finishedCount / r.totalMatches) * 100)) : 0;
      const inputVal = this.toTashkentDatetimeLocal(r.deadline_at);

      return `
        <div class="admin-pf-round-card ${isOpen ? 'is-open' : (isCompleted ? 'is-completed' : 'is-locked')}" id="adminPfRoundCard_${this.escape(r.round_key)}">
          <div class="admin-pf-round-head">
            <div class="admin-pf-round-title-wrap">
              <strong>${this.escape(r.label)}</strong>
              <span class="admin-pf-round-progress-txt">${r.finishedCount}/${r.totalMatches} tasdiqlangan • ${r.readyCount}/${r.totalMatches} juftlik tayyor</span>
            </div>
            ${badgeHtml}
          </div>

          <div class="admin-pf-progress-bar" aria-hidden="true">
            <div class="admin-pf-progress-fill" style="width:${pct}%;"></div>
          </div>

          <div class="admin-pf-deadline-row">
            <label class="admin-pf-input-label" for="pfDeadlineInput_${this.escape(r.round_key)}">
              ${UI.icon('calendar', 13)}
              <span>Deadline (Toshkent vaqti)</span>
            </label>
            <input
              type="datetime-local"
              class="form-control admin-pf-deadline-input"
              id="pfDeadlineInput_${this.escape(r.round_key)}"
              value="${this.escape(inputVal)}"
            />
          </div>

          ${isOpen ? `
            <label class="admin-pf-notify-check">
              <input type="checkbox" id="pfNotifyDeadline_${this.escape(r.round_key)}" />
              <span>O‘yinchilarga yangilangan vaqt haqida SMS yuborish</span>
            </label>
          ` : ''}

          <div class="admin-pf-round-actions">
            ${isLocked ? `
              <button
                type="button"
                class="pill on admin-pf-btn-primary"
                id="btnStartPfRound_${this.escape(r.round_key)}"
                onclick="AdminView.startPlayoffRound('${type}', '${this.escape(r.round_key)}', ${r.previousUnfinishedCount || 0}, '${this.escape(r.previousLabel || '')}', this)"
              >
                ${UI.icon('send', 14)}
                <span>Start berish va SMS yuborish</span>
              </button>
            ` : `
              <button
                type="button"
                class="pill on admin-pf-btn-primary"
                id="btnDeadlinePfRound_${this.escape(r.round_key)}"
                onclick="AdminView.updatePlayoffRoundDeadline('${type}', '${this.escape(r.round_key)}', this)"
              >
                ${UI.icon('clock', 14)}
                <span>Deadline yangilash</span>
              </button>
              <button
                type="button"
                class="pill admin-pf-btn-secondary"
                onclick="AdminView.startPlayoffRound('${type}', '${this.escape(r.round_key)}', 0, '', this, true)"
              >
                ${UI.icon('send', 13)}
                <span>SMS yuborish</span>
              </button>
              <button
                type="button"
                class="pill admin-pf-btn-danger"
                id="btnClosePfRound_${this.escape(r.round_key)}"
                onclick="AdminView.closePlayoffRound('${type}', '${this.escape(r.round_key)}', this)"
              >
                ${UI.icon('lock', 13)}
                <span>Bosqichni yopish</span>
              </button>
            `}
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div class="admin-pf-manager-wrap motion-view-enter" id="adminPlayoffManagerRoot">
        <div class="admin-hub-hero admin-pf-hero ${isCh ? 'is-challenge' : 'is-ucl'}">
          <div class="admin-hub-hero-info">
            <span class="admin-eyebrow">PLEY-OFF BOSHQARUVI</span>
            <h2>${this.escape(title)}</h2>
            <div class="admin-hub-meta-pills">
              <span class="admin-hub-pill">${this.escape(data.season || '1-Mavsum (2026)')}</span>
              <span class="admin-hub-pill is-accent">15 min • Extra/Pen</span>
              ${data.champion ? `<span class="admin-hub-pill">${this.escape(data.champion.club_name)}</span>` : ''}
            </div>
          </div>
          <div class="admin-pf-hero-badge" aria-hidden="true">${UI.icon(isCh ? 'shield' : 'trophy', 26)}</div>
        </div>

        <div class="admin-quick-tools-row">
          <button type="button" class="admin-quick-tool-btn is-preview" onclick="if(window.PlayoffBracketView) PlayoffBracketView.openFullScreenOverlay('${type}')">
            ${UI.icon('git-branch', 15)}
            <span>Setkani ko‘rish</span>
          </button>
          <button type="button" class="admin-quick-tool-btn is-ai" onclick="if(window.Celebration) Celebration.preview('${type}')">
            ${UI.icon('award', 15)}
            <span>Taqdirlash (Test)</span>
          </button>
        </div>

        ${!data.exists ? `
          <div class="admin-card" style="margin-top:10px;text-align:center;">
            <p style="margin:0 0 10px;color:var(--text-secondary);font-size:13px;">
              Ushbu turnir uchun pley-off setkasi hali yaratilmagan. Avval A/B/C/D ligadan "Taqvim va Import" bo‘limi orqali setkani yarating.
            </p>
          </div>
        ` : ''}

        <div class="admin-pf-rounds-list" id="adminPlayoffRoundsList">
          ${cardsHtml}
        </div>
      </div>
    `;
  },

  async startPlayoffRound(type, roundKey, prevUnfinishedCount = 0, prevLabel = '', btnEl = null, forceSkipWarn = false) {
    let force = Boolean(forceSkipWarn);
    if (!force && prevUnfinishedCount > 0 && prevLabel) {
      const ok = await UI.confirm(
        `${prevLabel}da ${prevUnfinishedCount} ta o‘yin tugamagan. Baribir boshlaysizmi?`,
        { title: 'Ketma-ketlik ogohlantirishi', confirmText: 'Baribir boshlash', cancelText: 'Bekor qilish' }
      );
      if (!ok) return;
      force = true;
    }

    const inputEl = document.getElementById(`pfDeadlineInput_${roundKey}`);
    const deadline_at = inputEl?.value ? inputEl.value.trim() : null;
    if (btnEl) btnEl.disabled = true;

    try {
      const res = await API.adminStartPlayoffRound(type, roundKey, {
        deadline_at,
        send_sms: true,
        force
      });
      try { window.UISound?.success(); } catch (e) {}
      UI.toast(res.message || 'Bosqich ochildi!', 'success', 4200);
      await this.loadPlayoffAdminRounds(type, true);
    } catch (err) {
      if (err.status === 409 || err.data?.requiresConfirm) {
        const msg = err.message || `${prevLabel || 'Oldingi bosqich'}da tugamagan o‘yinlar bor. Baribir boshlaysizmi?`;
        const ok = await UI.confirm(msg, { title: 'Ketma-ketlik ogohlantirishi', confirmText: 'Baribir boshlash', cancelText: 'Bekor qilish' });
        if (ok) {
          return this.startPlayoffRound(type, roundKey, 0, '', btnEl, true);
        }
      } else {
        UI.toast(err.message || 'Bosqichni ochishda xatolik', 'error');
      }
      if (btnEl) btnEl.disabled = false;
    }
  },

  async updatePlayoffRoundDeadline(type, roundKey, btnEl = null) {
    const inputEl = document.getElementById(`pfDeadlineInput_${roundKey}`);
    const notifyEl = document.getElementById(`pfNotifyDeadline_${roundKey}`);
    const deadline_at = inputEl?.value ? inputEl.value.trim() : '';
    if (!deadline_at) {
      UI.toast('Deadline vaqtini tanlang.', 'error');
      return;
    }
    const notify_players = Boolean(notifyEl?.checked);
    if (btnEl) btnEl.disabled = true;
    try {
      const res = await API.adminUpdatePlayoffDeadline(type, roundKey, { deadline_at, notify_players });
      try { window.UISound?.success(); } catch (e) {}
      UI.toast(res.message || 'Deadline yangilandi!', 'success', 3800);
      await this.loadPlayoffAdminRounds(type, true);
    } catch (err) {
      UI.toast(err.message || 'Deadlineni yangilashda xatolik', 'error');
      if (btnEl) btnEl.disabled = false;
    }
  },

  async closePlayoffRound(type, roundKey, btnEl = null) {
    const ok = await UI.confirm(
      'Ushbu bosqichni yopasizmi? Yopiq bosqichga o‘yinchilar natija kirita olmaydi.',
      { title: 'Bosqichni yopish', confirmText: 'Yopish', cancelText: 'Bekor qilish', danger: true }
    );
    if (!ok) return;
    if (btnEl) btnEl.disabled = true;
    try {
      const res = await API.adminClosePlayoffRound(type, roundKey);
      try { window.UISound?.tap(); } catch (e) {}
      UI.toast(res.message || 'Bosqich yopildi.', 'info', 3500);
      await this.loadPlayoffAdminRounds(type, true);
    } catch (err) {
      UI.toast(err.message || 'Bosqichni yopishda xatolik', 'error');
      if (btnEl) btnEl.disabled = false;
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.AdminView = AdminView;
