/**
 * Kengaytirilgan Dark-Mode Admin Panel
 * - Faqat Profil -> Admin Panel tugmasi orqali ochiladi (server-side API.checkAdminAuth() bilan himoyalangan)
 * - 4 ta ichki pastki tab: Turlar, O'yinchilar, O'yinlar (qizil nizo badge), Sozlamalar
 * - Yuqorida doimiy "← Orqaga" tugmasi + 4 ta KPI karta
 * - Barcha tasdiqlash/kiritish oynalari custom dark-mode modal va UI.toast() orqali
 */
const AdminView = {
  state: {
    authorized: false,
    activeTab: 'rounds', // 'rounds' | 'players' | 'payments' | 'matches' | 'settings'
    league: null,
    active: [],
    waitlist: [],
    standings: [],
    matches: [],
    roundsInfo: [],
    disputes: [],
    payments: [],
    pendingPaymentsCount: 0,
    // Draw generator state
    drawRounds: 5,
    drawShuffle: true,
    drawBalance: true,
    drawUserEdited: false,
    // Filters
    playerSearch: '',
    matchRoundFilter: 'all'
  },

  async render(container) {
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
    ['adminAddPlayerModal', 'adminEditPlayerModal', 'adminKickModal', 'adminMatchEditModal'].forEach(id => {
      const m = document.getElementById(id);
      if (m) m.remove();
    });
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
        if (topName) topName.textContent = 'Ruxsat yo‘q';
        bodyArea.innerHTML = `
          <div class="state-box" style="margin-top: 24px; padding: 36px 20px;">
            <div class="modal-icon-wrap ui-icon-danger" style="margin-bottom: 14px;">
              <svg class="i" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10"/>
                <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>
              </svg>
            </div>
            <h3 style="color: var(--loss);">Kirish taqiqlangan</h3>
            <p>Ushbu Admin Panel faqat tasdiqlangan liga adminlari uchun mo‘ljallangan.</p>
            <button class="pill on" onclick="AdminView.exitAdmin()" type="button" style="width: 100%;">
              Profilga qaytish
            </button>
          </div>
        `;
        return;
      }

      this.state.authorized = true;

      // 2. Fetch full admin overview in a single authenticated request
      const overview = await API.adminGetOverview();
      this.state.league = overview.league || null;
      this.state.active = overview.active || [];
      this.state.waitlist = overview.waitlist || [];
      this.state.standings = overview.standings || [];
      this.state.matches = overview.matches || [];
      this.state.roundsInfo = overview.roundsInfo || [];
      this.state.disputes = overview.disputes || [];
      this.state.payments = overview.payments || [];
      this.state.pendingPaymentsCount = overview.pendingPaymentsCount !== undefined
        ? overview.pendingPaymentsCount
        : this.state.payments.filter(p => p.status === 'pending').length;

      if (!this.state.drawUserEdited) {
        const n = this.state.active.length;
        const oneCycle = n >= 2 ? (n % 2 === 0 ? n - 1 : n) : 5;
        this.state.drawRounds = Math.min(Math.max(oneCycle, 1), 30);
      }

      const topName = document.getElementById('adminTopLeagueName');
      if (topName) {
        topName.textContent = this.state.league
          ? `${this.state.league.name} • ${this.state.league.season}`
          : 'Faol liga topilmadi';
      }

      this.renderAdminBottomNav();
      this.renderDashboardBody();
    } catch (err) {
      console.error('Admin panel yuklash xatosi:', err);
      if (!silent && bodyArea) {
        bodyArea.innerHTML = `
          <div class="state-box" style="margin-top: 20px;">
            <h3 style="color: var(--loss);">Admin paneliga ulanib bo‘lmadi</h3>
            <p>${this.escape(err.message || 'Server xatosi')}</p>
            <button class="pill on" onclick="AdminView.loadAdminData()" type="button">Qayta urinish</button>
          </div>
        `;
      }
    }
  },

  renderAdminBottomNav() {
    const appContainer = document.getElementById('appContainer');
    if (!appContainer) return;

    const disputesCount = this.state.disputes.length;
    const pendingPayments = this.state.pendingPaymentsCount || 0;
    const activeTab = this.state.activeTab;

    let nav = document.getElementById('adminBottomNav');
    if (!nav) {
      nav = document.createElement('nav');
      nav.id = 'adminBottomNav';
      nav.className = 'admin-bottom-nav admin-bottom-nav-5';
      nav.setAttribute('aria-label', 'Admin Panel navigatsiyasi');
      appContainer.appendChild(nav);
    } else {
      nav.className = 'admin-bottom-nav admin-bottom-nav-5';
    }

    nav.innerHTML = `
      <button class="admin-nav-btn ${activeTab === 'rounds' ? 'on' : ''}" data-admin-tab="rounds" onclick="AdminView.switchTab('rounds')" type="button">
        <svg class="i" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        <span>Turlar</span>
      </button>

      <button class="admin-nav-btn ${activeTab === 'players' ? 'on' : ''}" data-admin-tab="players" onclick="AdminView.switchTab('players')" type="button">
        <svg class="i" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        <span>O'yinchilar</span>
      </button>

      <button class="admin-nav-btn ${activeTab === 'payments' ? 'on' : ''}" data-admin-tab="payments" onclick="AdminView.switchTab('payments')" type="button">
        <span class="admin-nav-icon-wrap">
          <svg class="i" viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>
          ${pendingPayments > 0 ? `<em class="admin-nav-badge" id="adminPaymentsBadge">${pendingPayments}</em>` : ''}
        </span>
        <span>To'lovlar</span>
      </button>

      <button class="admin-nav-btn ${activeTab === 'matches' ? 'on' : ''}" data-admin-tab="matches" onclick="AdminView.switchTab('matches')" type="button">
        <span class="admin-nav-icon-wrap">
          <svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8"/></svg>
          ${disputesCount > 0 ? `<em class="admin-nav-badge" id="adminDisputeBadge">${disputesCount}</em>` : ''}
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
    if (!['rounds', 'players', 'payments', 'matches', 'settings'].includes(tabName)) return;
    this.state.activeTab = tabName;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.renderAdminBottomNav();
    this.renderTabContent();
  },

  renderDashboardBody() {
    const bodyArea = document.getElementById('adminBodyArea');
    if (!bodyArea) return;

    const l = this.state.league;
    const activeCount = this.state.active.length;
    const limit = l?.participant_limit || 12;
    const curRound = l?.current_round || 1;
    const totRounds = this.state.roundsInfo.length || l?.total_rounds || 0;
    const totalMatches = this.state.matches.length;
    const finishedMatches = this.state.matches.filter(m => m.status === 'finished').length;
    const disputesCount = this.state.disputes.length;
    const pendingPayments = this.state.pendingPaymentsCount || 0;

    bodyArea.innerHTML = `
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
        <div class="admin-kpi-card ${pendingPayments > 0 ? 'is-alert' : ''}" onclick="AdminView.switchTab('payments')" style="cursor: pointer;">
          <span class="admin-kpi-label">Cheklar</span>
          <strong class="admin-kpi-val ${pendingPayments > 0 ? 'text-loss' : ''}">${pendingPayments}</strong>
        </div>
        <div class="admin-kpi-card ${disputesCount > 0 ? 'is-alert' : ''}" onclick="AdminView.switchTab('matches')" style="cursor: pointer;">
          <span class="admin-kpi-label">Nizolar</span>
          <strong class="admin-kpi-val ${disputesCount > 0 ? 'text-loss' : ''}">${disputesCount}</strong>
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
    } else if (this.state.activeTab === 'payments') {
      this.renderPaymentsTab(panel);
    } else if (this.state.activeTab === 'matches') {
      this.renderMatchesTab(panel);
    } else if (this.state.activeTab === 'settings') {
      this.renderSettingsTab(panel);
    }
  },

  // =========================================================================
  // TAB 1: TURLAR (Auto-Taqvim Generator + Existing Rounds Management)
  // =========================================================================
  renderRoundsTab(panel) {
    const n = this.state.active.length;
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

    panel.innerHTML = `
      <!-- Auto-Schedule Generator Card -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">AVTO-TAQVIM (BERGER)</span>
            <h3>Ixtiyoriy turlar bilan qur'a</h3>
          </div>
        </div>

        <!-- Stepper + Number Input -->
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

        <!-- Quick Chips -->
        <div class="admin-quick-chips">
          ${(() => {
            let matched = false;
            return quickChips.map(c => {
              const isActive = !matched && roundsVal === c.val;
              if (isActive) matched = true;
              return `
                <button
                  type="button"
                  class="admin-chip ${isActive ? 'active' : ''}"
                  onclick="AdminView.setDrawRounds(${c.val})"
                >
                  ${c.label}
                </button>
              `;
            }).join('');
          })()}
        </div>

        <!-- Switches -->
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

        <!-- Live Calculation Preview -->
        <div class="admin-preview-banner" id="adminDrawPreview">
          ${n < 2
            ? `<span class="text-loss">Taqvim tuzish uchun kamida 2 ta faol o‘yinchi kerak (hozir: ${n}).</span>`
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
            <span class="admin-eyebrow">MAVJUD TURLAR</span>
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
                  ${!r.isCurrent ? `
                    <button type="button" class="admin-mini-btn btn-accent" onclick="AdminView.setCurrentRound(${r.round})">
                      Faol qilish
                    </button>
                  ` : ''}
                  <button type="button" class="admin-mini-btn" onclick="AdminView.toggleRoundLock(${r.round}, ${!r.isLocked})">
                    ${r.isLocked ? 'Ochish' : 'Yopish'}
                  </button>
                  <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.deleteRound(${r.round})" title="Turni o'chirish" aria-label="${r.round}-turni o'chirish">
                    ✕
                  </button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    `;
  },

  stepDrawRounds(delta) {
    const next = Math.min(Math.max((parseInt(this.state.drawRounds, 10) || 1) + delta, 1), 30);
    this.setDrawRounds(next);
  },

  setDrawRounds(val) {
    const clamped = Math.min(Math.max(parseInt(val, 10) || 1, 1), 30);
    this.state.drawRounds = clamped;
    this.state.drawUserEdited = true;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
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
        `Mavjud ${this.state.matches.length} ta uchrashuv va ularning natijalari o‘chirilib, yangi ${this.state.drawRounds} turlik taqvim tuziladi. Davom etasizmi?`,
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
        rounds_count: this.state.drawRounds,
        shuffle: this.state.drawShuffle,
        balance_home_away: this.state.drawBalance,
        force
      });
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(res.message || 'Taqvim tuzildi!', 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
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
        balance_home_away: this.state.drawBalance
      });
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(res.message || '+1 tur qo‘shildi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      UI.toast(err.message || 'Tur qo‘shishda xatolik', 'error');
    }
  },

  async setCurrentRound(roundNum) {
    try {
      const res = await API.adminUpdateRound(roundNum, { set_current: true });
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(res.message || `${roundNum}-tur faol qilindi`, 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async toggleRoundLock(roundNum, shouldLock) {
    try {
      const res = await API.adminUpdateRound(roundNum, { locked: shouldLock });
      try { window.TelegramService?.haptic('selection'); } catch (e) {}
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
      const res = await API.adminDeleteRound(roundNum);
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(res.message || `${roundNum}-tur o‘chirildi`, 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Turni o‘chirishda xatolik', 'error');
    }
  },

  // =========================================================================
  // TAB 2: O'YINCHILAR (Search, +Add, Edit, 2-Mode Kick, Waitlist)
  // =========================================================================
  renderPlayersTab(panel) {
    const active = this.state.active || [];
    const waitlist = this.state.waitlist || [];
    const standingsMap = new Map();
    (this.state.standings || []).forEach(s => standingsMap.set(s.participant_id || s.id, s));

    const q = (this.state.playerSearch || '').trim().toLowerCase();
    const filteredActive = q
      ? active.filter(p =>
          (p.player_name || '').toLowerCase().includes(q) ||
          (p.username || '').toLowerCase().includes(q) ||
          String(p.telegram_id || '').includes(q)
        )
      : active;

    panel.innerHTML = `
      <!-- Search & Add Bar -->
      <div class="admin-search-bar">
        <input
          type="search"
          id="adminPlayerSearch"
          class="form-control admin-search-input"
          placeholder="O'yinchi qidirish..."
          value="${this.escape(this.state.playerSearch)}"
          oninput="AdminView.onPlayerSearch(this.value)"
        />
        <button type="button" class="pill on admin-add-btn" onclick="AdminView.openAddPlayerModal()">
          + Qo'shish
        </button>
      </div>

      <!-- Active Players List -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">ASOSIY TARKIB</span>
            <h3>O'yinchilar (${active.length}/${this.state.league?.participant_limit || 12})</h3>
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
                    ${w.username ? '@' + this.escape(w.username) : this.escape(w.telegram_id || 'Qo‘lda qo‘shilgan')}
                  </div>
                </div>
                <div class="admin-player-actions">
                  <button type="button" class="admin-mini-btn btn-win-outline" onclick="AdminView.promoteWaitlist(${w.id})">Qabul</button>
                  <button type="button" class="admin-mini-btn btn-danger-outline" onclick="AdminView.deleteWaitlist(${w.id})" aria-label="O'chirish">✕</button>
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
      return `
        <div class="admin-player-card">
          <div class="admin-player-info">
            <div class="admin-player-name-row">
              <span class="admin-rank-pill">#${st.rank}</span>
              <strong>${this.escape(p.player_name)}</strong>
            </div>
            <div class="admin-player-meta">${handle}</div>
            <div class="admin-player-stats">
              <span class="text-win">${st.won} G'</span>
              <span class="dot-sep">•</span>
              <span class="text-muted">${st.drawn} D</span>
              <span class="dot-sep">•</span>
              <span class="text-loss">${st.lost} M</span>
              <span class="dot-sep">•</span>
              <strong class="text-white">${st.points} ochko</strong>
            </div>
          </div>
          <div class="admin-player-actions">
            <button type="button" class="admin-mini-btn" onclick="AdminView.openEditPlayerModal(${p.id})">Tahrir</button>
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
          (p.username || '').toLowerCase().includes(q) ||
          String(p.telegram_id || '').includes(q)
        )
      : this.state.active;
    listEl.innerHTML = this.renderActivePlayersHtml(filtered, standingsMap);
  },

  openAddPlayerModal() {
    this.closeAdminModal('adminAddPlayerModal');
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminAddPlayerModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminAddPlayerModal')">
        <div class="modal-dialog">
          <div class="modal-icon-wrap">
            <svg class="i" viewBox="0 0 24 24"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>
          </div>
          <h3>Yangi o'yinchi qo'shish</h3>
          <p>O'yinchini qo'lda turnirga kiriting.</p>
          <form onsubmit="AdminView.submitAddPlayer(event)">
            <div class="form-group">
              <label class="form-label" for="addPlayerName">Nickname (Majburiy)</label>
              <input type="text" id="addPlayerName" class="form-control" placeholder="Masalan: Jasur_eF" minlength="2" maxlength="32" required autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="addPlayerUsername">Telegram username (Ixtiyoriy)</label>
              <input type="text" id="addPlayerUsername" class="form-control" placeholder="@username" maxlength="32" autocomplete="off" />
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
    const name = document.getElementById('addPlayerName')?.value?.trim();
    const username = document.getElementById('addPlayerUsername')?.value?.trim() || '';
    const btn = document.getElementById('btnSubmitAddPlayer');
    if (!name || name.length < 2) {
      UI.toast("Nickname kamida 2 ta belgi bo'lishi kerak.", 'warning');
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = "Qo'shilmoqda..."; }
    try {
      const res = await API.adminAddParticipant({ player_name: name, username });
      try { window.TelegramService?.haptic('success'); } catch (err) {}
      this.closeAdminModal('adminAddPlayerModal');
      UI.toast(res.message || "O'yinchi qo'shildi!", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "Qo'shishda xatolik", 'error');
      if (btn) { btn.disabled = false; btn.textContent = "Qo'shish"; }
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
          <p>Jadvalda ko'rinadigan ism va username'ni yangilang.</p>
          <form onsubmit="AdminView.submitEditPlayer(event, ${p.id})">
            <div class="form-group">
              <label class="form-label" for="editPlayerName">Nickname</label>
              <input type="text" id="editPlayerName" class="form-control" value="${this.escape(p.player_name)}" minlength="2" maxlength="32" required autocomplete="off" />
            </div>
            <div class="form-group">
              <label class="form-label" for="editPlayerUsername">Telegram username</label>
              <input type="text" id="editPlayerUsername" class="form-control" value="${this.escape(p.username || '')}" placeholder="username" maxlength="32" autocomplete="off" />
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
    const btn = document.getElementById('btnSubmitEditPlayer');
    if (btn) { btn.disabled = true; btn.textContent = 'Saqlanmoqda...'; }
    try {
      const res = await API.adminUpdateParticipant(participantId, { player_name, username });
      try { window.TelegramService?.haptic('success'); } catch (err) {}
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
      try { window.TelegramService?.haptic('success'); } catch (e) {}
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
      try { window.TelegramService?.haptic('success'); } catch (e) {}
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
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(res.message || "Kutish ro'yxatidan o'chirildi", 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  // =========================================================================
  // TAB 3: TO'LOVLAR (Pending Receipts Queue + History + Approve/Reject)
  // =========================================================================
  formatMoney(amount, currency) {
    const num = Number(amount) || 0;
    const spaced = num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return currency === 'KGS' ? `${spaced} KGS` : `${spaced} so'm`;
  },

  renderPaymentsTab(panel) {
    const allPayments = this.state.payments || [];
    const pendingList = allPayments.filter(p => p.status === 'pending');
    const historyList = allPayments.filter(p => p.status !== 'pending');

    panel.innerHTML = `
      <!-- Pending Payment Requests -->
      <div class="admin-card ${pendingList.length > 0 ? 'admin-card-alert' : ''}">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow ${pendingList.length > 0 ? 'text-loss' : ''}">KUTILAYOTGAN CHEKLAR</span>
            <h3>Tasdiqlash navbati (${pendingList.length})</h3>
          </div>
          <button type="button" class="pill admin-sm-pill" onclick="AdminView.loadAdminData()">
            Yangilash
          </button>
        </div>

        ${pendingList.length === 0 ? `
          <div class="admin-empty-text">Hozirda tekshiruv kutilayotgan cheklar yo‘q.</div>
        ` : `
          <div class="admin-list-stack">
            ${pendingList.map(p => this.renderPaymentCardHtml(p, true)).join('')}
          </div>
        `}
      </div>

      <!-- Recent Reviewed Payments -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">TO'LOVLAR TARIXI</span>
            <h3>Ko'rib chiqilgan cheklar (${historyList.length})</h3>
          </div>
        </div>

        ${historyList.length === 0 ? `
          <div class="admin-empty-text">Hali ko‘rib chiqilgan to‘lov cheklari yo‘q.</div>
        ` : `
          <div class="admin-list-stack">
            ${historyList.map(p => this.renderPaymentCardHtml(p, false)).join('')}
          </div>
        `}
      </div>
    `;
  },

  formatShortDate(raw) {
    if (!raw) return '';
    const d = new Date(raw);
    if (isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  },

  renderPaymentCardHtml(p, isPending) {
    const safeUrl = (p.receipt_url && String(p.receipt_url).startsWith('/uploads/')) ? p.receipt_url : '';
    const amountTxt = this.formatMoney(p.amount, p.currency);
    const handle = p.username ? `@${this.escape(p.username)}` : `ID: ${this.escape(p.telegram_id)}`;
    const dateTxt = this.formatShortDate(p.created_at);

    let statusBadge = '<span class="admin-badge badge-warn">Kutilmoqda</span>';
    if (p.status === 'approved') {
      statusBadge = '<span class="admin-badge badge-win">Tasdiqlangan</span>';
    } else if (p.status === 'rejected') {
      statusBadge = '<span class="admin-badge badge-loss">Rad etilgan</span>';
    }

    return `
      <div class="admin-payment-card" id="adminPaymentCard_${p.id}">
        <div class="admin-payment-top">
          <div class="admin-payment-info">
            <div class="admin-player-name-row">
              <strong>${this.escape(p.nickname)}</strong>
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
          <div class="admin-dispute-reason" style="margin-top: 8px;">
            Sabab: ${this.escape(p.reject_reason)}
          </div>
        ` : ''}

        ${isPending ? `
          <div class="admin-payment-actions">
            <button type="button" class="admin-pay-approve-btn" id="btnApprovePay_${p.id}" onclick="AdminView.approvePayment(${p.id})">
              ✓ Tasdiqlash
            </button>
            <button type="button" class="admin-pay-reject-btn" id="btnRejectPay_${p.id}" onclick="AdminView.rejectPayment(${p.id})">
              ✕ Rad etish
            </button>
          </div>
        ` : ''}
      </div>
    `;
  },

  async approvePayment(paymentId) {
    const p = (this.state.payments || []).find(x => x.id === paymentId);
    const ok = await UI.confirm(
      `${p ? `"${p.nickname}" (${this.formatMoney(p.amount, p.currency)})` : `#${paymentId}`} to‘lovini tasdiqlaysizmi? Foydalanuvchi avtomatik turnirga qo‘shiladi.`,
      { title: "To'lovni tasdiqlash", confirmText: '✓ Tasdiqlash' }
    );
    if (!ok) return;

    const btn = document.getElementById(`btnApprovePay_${paymentId}`);
    if (btn) { btn.disabled = true; btn.textContent = 'Tasdiqlanmoqda...'; }

    try {
      const res = await API.adminApprovePayment(paymentId);
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(res.message || "To'lov tasdiqlandi!", 'success', 4200);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || "Tasdiqlashda xatolik", 'error');
      if (btn) { btn.disabled = false; btn.textContent = '✓ Tasdiqlash'; }
    }
  },

  async rejectPayment(paymentId) {
    const p = (this.state.payments || []).find(x => x.id === paymentId);
    const reason = await UI.prompt(
      `${p ? `"${p.nickname}"` : `#${paymentId}`} to‘lovini rad etish sababini yozing (foydalanuvchiga Telegram bot orqali yuboriladi):`,
      '',
      {
        title: "To'lovni rad etish",
        placeholder: "Masalan: Chek rasmi xira / summa to'liq emas",
        confirmText: '✕ Rad etish'
      }
    );
    if (reason === null) return;

    const btn = document.getElementById(`btnRejectPay_${paymentId}`);
    if (btn) { btn.disabled = true; btn.textContent = 'Rad etilmoqda...'; }

    try {
      const res = await API.adminRejectPayment(paymentId, reason.trim());
      try { window.TelegramService?.haptic('warning'); } catch (e) {}
      UI.toast(res.message || "To'lov rad etildi.", 'info', 4000);
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Rad etishda xatolik', 'error');
      if (btn) { btn.disabled = false; btn.textContent = '✕ Rad etish'; }
    }
  },

  // =========================================================================
  // TAB 4: O'YINLAR (Disputes Queue + Round Filter + Score/Tech-Win Modal)
  // =========================================================================
  renderMatchesTab(panel) {
    const disputes = this.state.disputes || [];
    const matches = this.state.matches || [];
    const rounds = Array.from(new Set(matches.map(m => m.round))).sort((a, b) => a - b);
    const selectedRound = this.state.matchRoundFilter;

    const filteredMatches = selectedRound === 'all'
      ? matches
      : matches.filter(m => String(m.round) === String(selectedRound));

    panel.innerHTML = `
      <!-- Disputes Queue -->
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
                  <strong class="text-white">${d.round}-tur: ${this.escape(d.home_name)} vs ${this.escape(d.away_name)}</strong>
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

      <!-- All Matches by Round Chips -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">TAQVIM VA HISOBLAR</span>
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
                    <span class="team-left">${this.escape(m.home_player_name || 'Mezbon')}</span>
                    <strong class="score-pill">${scoreTxt}</strong>
                    <span class="team-right">${this.escape(m.away_player_name || 'Mehmon')}</span>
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

  setMatchRoundFilter(val) {
    this.state.matchRoundFilter = val;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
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
      try { window.TelegramService?.haptic('success'); } catch (e) {}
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
    const homeName = m.home_player_name || 'Mezbon';
    const awayName = m.away_player_name || 'Mehmon';

    this.closeAdminModal('adminMatchEditModal');
    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="adminMatchEditModal" onclick="if(event.target===this) AdminView.closeAdminModal('adminMatchEditModal')">
        <div class="modal-dialog">
          <span class="admin-eyebrow">${m.round}-TUR UCHRASHUVI</span>
          <h3>Hisobni tahrirlash</h3>
          <p>${this.escape(homeName)} vs ${this.escape(awayName)}</p>

          <!-- One-tap Technical Result Buttons -->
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
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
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
      try { window.TelegramService?.haptic('success'); } catch (err) {}
      this.closeAdminModal('adminMatchEditModal');
      UI.toast(res.message || 'Hisob saqlandi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Saqlashda xatolik', 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Saqlash'; }
    }
  },

  // =========================================================================
  // TAB 4: SOZLAMALAR (League Settings + Season Lifecycle)
  // =========================================================================
  renderSettingsTab(panel) {
    const l = this.state.league || {};
    const regOpen = l.registration_open !== false && l.registration_open !== 0;

    panel.innerHTML = `
      <!-- League Configuration Form -->
      <div class="admin-card">
        <div class="admin-card-head">
          <div>
            <span class="admin-eyebrow">LIGA SOZLAMALARI</span>
            <h3>Asosiy parametrlar</h3>
          </div>
        </div>

        <form id="adminSettingsForm" onsubmit="AdminView.saveLeagueSettings(event)">
          <div class="form-group">
            <label class="form-label" for="setLeagueName">Liga nomi</label>
            <input type="text" id="setLeagueName" class="form-control" value="${this.escape(l.name || '')}" required maxlength="80" />
          </div>

          <div style="display: grid; grid-template-columns: 1fr 110px; gap: 10px;">
            <div class="form-group">
              <label class="form-label" for="setLeagueSeason">Mavsum nomi</label>
              <input type="text" id="setLeagueSeason" class="form-control" value="${this.escape(l.season || '')}" required maxlength="50" />
            </div>
            <div class="form-group">
              <label class="form-label" for="setParticipantLimit">Max o'yinchi</label>
              <input type="number" id="setParticipantLimit" class="form-control" min="2" max="64" value="${l.participant_limit || 12}" required />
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
          </div>

          <div class="form-group">
            <label class="form-label" for="setLeagueRules">Turnir qoidalari</label>
            <textarea id="setLeagueRules" class="form-control admin-textarea" rows="4">${this.escape(l.rules || '')}</textarea>
          </div>

          <!-- Payment Fees & Card Settings -->
          <div class="admin-settings-divider">
            <span class="admin-eyebrow">KIRISH TO'LOVI VA KARTALAR</span>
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

  async saveLeagueSettings(e) {
    e.preventDefault();
    const btn = document.getElementById('btnSaveSettings');
    const payload = {
      id: this.state.league?.id,
      name: document.getElementById('setLeagueName')?.value?.trim(),
      season: document.getElementById('setLeagueSeason')?.value?.trim(),
      participant_limit: parseInt(document.getElementById('setParticipantLimit')?.value || '12', 10),
      registration_open: Boolean(document.getElementById('setRegOpen')?.checked),
      rules: document.getElementById('setLeagueRules')?.value || '',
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
      try { window.TelegramService?.haptic('success'); } catch (err) {}
      UI.toast(res.message || 'Sozlamalar saqlandi!', 'success');
      await this.loadAdminData(true);
    } catch (err) {
      UI.toast(err.message || 'Sozlamalarni saqlashda xatolik', 'error');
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
      try { window.TelegramService?.haptic('success'); } catch (e) {}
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
      try { window.TelegramService?.haptic('success'); } catch (e) {}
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
