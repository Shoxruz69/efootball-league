/**
 * 3-Bosqichli (Stepper) Pullik Turnirga Kirish + Bepul Tomoshabin Rejimi
 * Bosqichlar: [ 1. Rol ] — [ 2. Karta ] — [ 3. Chek ]
 * To'liq dark-mode, native alert/confirm/prompt'siz (UI.toast ishlatiladi),
 * URL.revokeObjectURL orqali xotira sizishisiz.
 */
const PaymentGateView = {
  state: {
    step: 1, // 1 | 2 | 3
    currency: 'UZS', // 'UZS' | 'KGS'
    leagueCode: 'A',
    selectedClubId: null,
    clubFilter: 'ALL',
    clubSearch: '',
    clubs: [],
    categoriesList: [
      "O'zbekiston", 'Angliya', 'Ispaniya', 'Italiya', 'Germaniya',
      'Fransiya', 'Portugaliya/NL', 'Turkiya', 'Saudiya', 'Amerika', 'Boshqa'
    ],
    nickname: '',
    receiptFile: null,
    receiptPreviewUrl: null,
    loading: false,
    submitting: false,
    info: null,
    paymentStatus: 'none', // 'none' | 'pending' | 'approved' | 'rejected'
    rejectReason: null,
    payment: null,
    league: null,
    divisions: [],
    premiere: null,
    seasonPass: null,
    hasActiveSeasonPass: false,
    isPreRegistrationMode: false,
    preRegFlow: false,
    serverOffsetMs: 0,
    fees: {
      UZS: {
        currency: 'UZS',
        amount: 20000,
        formatted: "20 000 so'm",
        card_number: '',
        card_owner: '',
        methods: 'Uzcard / Humo'
      },
      KGS: {
        currency: 'KGS',
        amount: 150,
        formatted: '150 KGS',
        card_number: '',
        card_owner: '',
        methods: 'Mbank / Elkart'
      }
    }
  },

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  fmtLeague(code) {
    return window.I18n?.formatLeague ? I18n.formatLeague(code) : `${code} Liga`;
  },

  locCat(cat) {
    return window.I18n?.localizeCategory ? I18n.localizeCategory(cat) : cat;
  },

  revokePreviewUrl() {
    if (this.state.receiptPreviewUrl) {
      try { URL.revokeObjectURL(this.state.receiptPreviewUrl); } catch (e) {}
      this.state.receiptPreviewUrl = null;
    }
  },

  _countdownTimer: null,
  _unlockingPremiere: false,

  clearPremiereTimer() {
    if (this._countdownTimer) {
      clearInterval(this._countdownTimer);
      this._countdownTimer = null;
    }
  },

  unmount() {
    this.clearPremiereTimer();
    this.revokePreviewUrl();
    this.state.receiptFile = null;
  },

  formatAmount(amount, currency) {
    const num = Number(amount) || 0;
    const formatted = num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return currency === 'KGS' ? `${formatted} KGS` : `${formatted} so'm`;
  },

  async render(container, options = {}) {
    this.container = container;
    if (options.initialStep && [1, 2, 3].includes(options.initialStep)) {
      this.state.step = options.initialStep;
    } else if (!this.state.step) {
      this.state.step = 1;
    }

    container.innerHTML = `
      <section class="view-section payment-gate-shell" id="paymentGateRoot">
        <div class="state-box" style="margin-top: 28px;">
          <div class="spinner"></div>
          <div class="loading-status-text" style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">
            ${this.escape(this.tr('ui.paymentGate.loadingInfo', "Turnir ma'lumotlari yuklanmoqda..."))}
          </div>
        </div>
      </section>
    `;

    await this.loadInfo(options);
  },

  async loadInfo(options = {}) {
    this.state.loading = true;
    try {
      const data = await API.getPaymentInfo(null, options.forceRefresh ? { forceRefresh: true } : {});
      this.state.info = data;
      if (data.fees) {
        this.state.fees = data.fees;
      }
      this.state.league = data.league || null;
      this.state.divisions = Array.isArray(data.divisions) ? data.divisions : [];
      this.state.paymentStatus = data.status || 'none';
      this.state.rejectReason = data.reject_reason || null;
      this.state.payment = data.payment || null;
      this.state.seasonPass = data.seasonPass || null;
      this.state.hasActiveSeasonPass = Boolean(data.hasActiveSeasonPass);
      this.state.isPreRegistrationMode = Boolean(data.isPreRegistrationMode);

      // Default to first non-completed division
      const curDiv = this.state.divisions.find(d => d.code === this.state.leagueCode);
      if (curDiv && (curDiv.status === 'completed' || curDiv.is_completed)) {
        const firstOpen = this.state.divisions.find(d => d.status !== 'completed' && !d.is_completed);
        if (firstOpen) this.state.leagueCode = firstOpen.code;
      }

      if (!this.state.nickname) {
        const tgUser = window.TelegramService?.getUser?.();
        if (tgUser?.username) this.state.nickname = `@${String(tgUser.username).replace(/^@+/, '')}`;
        else if (tgUser?.first_name) this.state.nickname = String(tgUser.first_name).trim().slice(0, 24);
      }

      let premiere = data.premiere || null;
      if (!premiere && window.API?.getPremiereStatus) {
        try {
          premiere = await API.getPremiereStatus(options.forceRefresh ? { forceRefresh: true } : {});
        } catch (e) {}
      }
      this.state.premiere = premiere;
      if (premiere && Number.isFinite(Number(premiere.serverNowMs))) {
        this.state.serverOffsetMs = Number(premiere.serverNowMs) - Date.now();
      } else {
        this.state.serverOffsetMs = 0;
      }

      if (data.payment?.nickname && !this.state.nickname) {
        this.state.nickname = data.payment.nickname;
      }
      if (data.payment?.currency && (data.payment.currency === 'UZS' || data.payment.currency === 'KGS')) {
        this.state.currency = data.payment.currency;
      }

      // If already registered in an active/current league, immediately open standings!
      // Note: Do NOT redirect if status === 'pass_ready' (user has a 2-mavsum ticket and needs to pick a new club or wait for Premiere)
      if (data.isRegistered || (data.status === 'approved' && !this.state.hasActiveSeasonPass)) {
        if (window.App) {
          await App.checkUserRegistration();
          App.spectatorMode = false;
          try { sessionStorage.removeItem('efootball_spectator'); } catch (e) {}
          App.navigateTo('standings');
        }
        return;
      }

      // If explicitly forced to a step (e.g. from "Turnirga qo'shilish" button), respect it unless pending
      if (this.state.premiere && this.state.premiere.enabled && !this.state.premiere.canRegister) {
        if (!this.state.preRegFlow) this.state.step = 1;
      } else if (this.state.hasActiveSeasonPass && (!this.state.premiere?.enabled || this.state.premiere?.canRegister)) {
        // Direct 2-Mavsum Season Pass club selection (skips card & receipt steps!)
        this.state.preRegFlow = false;
        this.state.step = 1;
      } else if (data.status === 'rejected' && !options.forceStep) {
        this.state.step = 3;
      } else if (options.initialStep && [1, 2, 3].includes(options.initialStep)) {
        this.state.step = options.initialStep;
      }
    } catch (err) {
      // Allow Step 1/2 display gracefully if running unauthenticated on local dev
      if (err.status !== 401) {
        UI.toast(err.message || this.tr('ui.paymentGate.loadError', "To'lov ma'lumotlarini yuklashda xatolik"), 'warning');
      }
    } finally {
      this.state.loading = false;
    }

    this.renderCurrentScreen();
    const shouldLoadClubs = (
      (this.state.hasActiveSeasonPass && !(this.state.premiere?.enabled && !this.state.premiere?.canRegister)) ||
      (this.state.step === 3 && this.state.paymentStatus !== 'pending' && !this.state.preRegFlow && !(this.state.premiere?.enabled && !this.state.premiere?.canRegister))
    );
    if (shouldLoadClubs) {
      this.loadStep3Clubs();
    }
  },

  getPremiereTargetMs() {
    const pr = this.state.premiere;
    if (!pr || !pr.enabled) return null;
    if (pr.phase === 'countdown' && (pr.isVip || pr.isReigningChampion) && Number.isFinite(Number(pr.vipOpenMs))) {
      return Number(pr.vipOpenMs);
    }
    if (Number.isFinite(Number(pr.publicOpenMs))) {
      return Number(pr.publicOpenMs);
    }
    return null;
  },

  computeCountdownParts(targetMs) {
    const serverNow = Date.now() + (this.state.serverOffsetMs || 0);
    const diff = Math.max(0, Number(targetMs || 0) - serverNow);
    const totalSec = Math.floor(diff / 1000);
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return {
      diff,
      days: pad(days),
      hours: pad(hours),
      mins: pad(mins),
      secs: pad(secs)
    };
  },

  startPremiereCountdown() {
    this.clearPremiereTimer();
    const pr = this.state.premiere;
    if (!pr || !pr.enabled || pr.canRegister) return;
    const targetMs = this.getPremiereTargetMs();
    if (!Number.isFinite(targetMs)) return;

    const updateDom = () => {
      const parts = this.computeCountdownParts(targetMs);
      const dEl = document.getElementById('pgCdDays');
      const hEl = document.getElementById('pgCdHours');
      const mEl = document.getElementById('pgCdMins');
      const sEl = document.getElementById('pgCdSecs');
      if (dEl) dEl.textContent = parts.days;
      if (hEl) hEl.textContent = parts.hours;
      if (mEl) mEl.textContent = parts.mins;
      if (sEl) sEl.textContent = parts.secs;

      if (parts.diff <= 0 && !this._unlockingPremiere) {
        this._unlockingPremiere = true;
        this.clearPremiereTimer();
        try {
          window.API?.invalidateCache('/api/payments');
          window.API?.invalidateCache('/api/premiere');
        } catch (e) {}
        this.loadInfo({ forceRefresh: true, forceStep: true }).finally(() => {
          this._unlockingPremiere = false;
        });
      }
    };

    updateDom();
    this._countdownTimer = setInterval(updateDom, 1000);
  },

  renderPremiereAccessBanner() {
    const pr = this.state.premiere;
    if (!pr) return '';

    if (pr.isFreeChampion && pr.canRegister) {
      return `
        <div class="pg-champ-free-banner" id="pgChampFreeBanner">
          <span class="pg-access-banner-ic">${UI.icon('trophy', 15)}</span>
          <div class="pg-access-banner-text">
            <strong>${this.escape(this.tr('ui.premiere.champFreeTitle', 'AMALDAGI CHEMPION — BEPUL KIRISH'))}</strong>
            <small>${this.escape(this.tr('ui.premiere.champFreeSub', "Chempionlik nishoningiz tufayli to'lovsiz (0 so'm) to'g'ridan-to'g'ri klub tanlaysiz."))}</small>
          </div>
        </div>
      `;
    }

    if (pr.enabled && pr.phase === 'vip_early' && pr.isVip && pr.canRegister) {
      return `
        <div class="pg-vip-early-banner" id="pgVipEarlyBanner">
          <span class="pg-access-banner-ic">${UI.icon('crown', 15)}</span>
          <div class="pg-access-banner-text">
            <strong>${this.escape(this.tr('ui.premiere.vipEarlyActiveTitle', 'VIP ERTA KIRISH FAOL — 24 SOAT OLDIN TANLASH'))}</strong>
            <small>${this.escape(this.tr('ui.premiere.vipEarlyActiveSub', "Hammadan oldin kirib sevimli klubingizni kirish to'lovi bilan band qiling."))}</small>
          </div>
        </div>
      `;
    }

    return '';
  },

  async refreshStatus() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    const btn = document.getElementById('pgRefreshStatusBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = this.tr('ui.paymentGate.checking', 'Tekshirilmoqda...');
    }
    await this.loadInfo({ forceStep: false });
    if (this.state.paymentStatus === 'pending') {
      UI.toast(this.tr('ui.paymentGate.stillPending', "To'lov hali tekshiruvda. Admin tasdiqlashi kutilmoqda."), 'info');
    }
  },

  renderCurrentScreen() {
    this.clearPremiereTimer();
    const root = document.getElementById('paymentGateRoot') || this.container;
    if (!root) return;

    const leagueName = this.state.league?.name || 'eFootball Uzbekistan Masters';
    const seasonName = this.state.league?.season || this.tr('ui.common.seasonDefault', '1-Mavsum');

    // Pending approval screen
    if (this.state.paymentStatus === 'pending' && this.state.payment) {
      root.innerHTML = this.renderPendingScreen(leagueName, seasonName);
      return;
    }

    const premiereLocked = Boolean(this.state.premiere?.enabled && !this.state.premiere?.canRegister);
    const hasPassReadyOpen = Boolean(this.state.hasActiveSeasonPass && !premiereLocked);
    const inPreRegSteps = Boolean(premiereLocked && this.state.preRegFlow && !this.state.hasActiveSeasonPass && (this.state.step === 2 || this.state.step === 3));

    // Direct Pass Club Selection (Premiere open + player already holds a 2-Mavsum Season Pass -> SKIP Step 2 Karta & Step 3 Chek!)
    if (hasPassReadyOpen) {
      root.innerHTML = `
        <div class="pg-brand-head">
          <div class="pg-brand-pill">
            <svg class="i" viewBox="0 0 24 24"><path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v4M8 20h8"/></svg>
            <span>${this.escape(leagueName)} • ${this.escape(seasonName)}</span>
          </div>
        </div>
        ${this.renderPremiereAccessBanner()}
        <div class="pg-step-body" id="pgStepBody">
          ${this.renderPassDirectPicker()}
        </div>
      `;
      return;
    }

    // 3-Step Stepper screen
    root.innerHTML = `
      <div class="pg-brand-head">
        <div class="pg-brand-pill">
          <svg class="i" viewBox="0 0 24 24"><path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v4M8 20h8"/></svg>
          <span>${this.escape(leagueName)} • ${this.escape(seasonName)}</span>
        </div>
      </div>

      ${premiereLocked && !inPreRegSteps ? '' : this.renderStepperBar()}
      ${this.renderPremiereAccessBanner()}

      <div class="pg-step-body" id="pgStepBody">
        ${(this.state.step === 1 || (premiereLocked && !inPreRegSteps)) ? this.renderStep1() : ''}
        ${(!premiereLocked || inPreRegSteps) && this.state.step === 2 ? this.renderStep2() : ''}
        ${(!premiereLocked || inPreRegSteps) && this.state.step === 3 ? this.renderStep3() : ''}
      </div>
    `;

    if (premiereLocked && !inPreRegSteps) {
      this.startPremiereCountdown();
    }
  },

  renderPassDirectPicker() {
    return `
      <div class="pg-pass-ready-banner" id="pgSeasonPassBanner">
        ${UI.icon('check-circle', 18)}
        <div class="pg-access-banner-text">
          <strong>${this.escape(this.tr('ui.premiere.passApprovedBanner', "2-mavsum to'lovingiz tasdiqlangan — qaytadan to'lov shart emas!"))}</strong>
          <small>${this.escape(this.tr('ui.premiere.passPickClubTitle', 'Yangi liga va klubingizni tanlang'))}</small>
        </div>
      </div>

      <form id="pgPassJoinForm" class="pg-form-card" onsubmit="PaymentGateView.submitJoinWithPass(event)">
        <div class="form-group">
          <label class="form-label">${this.escape(this.tr('ui.paymentGate.chooseLeague', 'Ligani tanlang:'))}</label>
          <div class="reg-league-pills" id="pgLeaguePills">
            ${this.renderLeaguePillsHtml()}
          </div>
        </div>

        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <label class="form-label" style="margin:0;">${this.escape(this.tr('ui.paymentGate.chooseClub', '', { count: (this.state.clubs || []).length || 98 }))}</label>
            <span id="pgSelectedClubBadge" style="font-size:11.5px;color:var(--cyan);font-weight:700;">${this.escape(this.getSelectedClubName())}</span>
          </div>
          <input
            type="search"
            id="pgClubSearch"
            class="form-control"
            placeholder="${this.escape(this.tr('ui.register.searchClubPlaceholder', 'Klub nomini yozing...'))}"
            value="${this.escape(this.state.clubSearch)}"
            style="margin-bottom:8px;padding:8px 11px;font-size:13px;"
            oninput="PaymentGateView.onStep3ClubSearch(this.value)"
          />
          <div class="club-filter-chips" id="pgClubFilterChips">
            <button type="button" class="club-filter-chip ${this.state.clubFilter === 'ALL' ? 'active' : ''}" data-filter="ALL" onclick="PaymentGateView.setStep3ClubFilter('ALL')">${this.escape(this.tr('ui.register.allClubs', '', { count: (this.state.clubs || []).length || 98 }))}</button>
            ${this.state.categoriesList.map(cat => `
              <button type="button" class="club-filter-chip ${this.state.clubFilter === cat ? 'active' : ''}" data-filter="${this.escape(cat)}" onclick="PaymentGateView.setStep3ClubFilter(this.getAttribute('data-filter'))">${this.escape(this.locCat(cat))}</button>
            `).join('')}
          </div>
          <div class="club-picker-grid" id="pgClubGrid">
            ${this.renderStep3ClubsHtml()}
          </div>
        </div>

        <button type="submit" class="pill on" id="pgPassJoinBtn" style="width:100%;min-height:44px;margin-top:12px;" ${this.state.submitting ? 'disabled' : ''}>
          ${UI.icon('check', 15)}
          <span>${this.escape(this.state.submitting ? this.tr('ui.common.sending', 'Yuborilmoqda...') : this.tr('ui.premiere.passJoinBtn', "Klubni band qilish (0 so'm)"))}</span>
        </button>
      </form>

      <div style="text-align: center; margin-top: 12px;">
        <button type="button" class="pg-text-link" onclick="PaymentGateView.selectSpectatorRole()">
          ${this.escape(this.tr('ui.paymentGate.watchMeanwhile', 'Hozircha jadvalni tomosha qilib turish'))}
        </button>
      </div>
    `;
  },

  renderLeaguePillsHtml() {
    return ['A', 'B', 'C', 'D'].map(code => {
      const div = (this.state.divisions || []).find(d => d.code === code);
      const isDone = Boolean(div && (div.status === 'completed' || div.is_completed));
      const isActive = code === this.state.leagueCode && !isDone;
      return `
        <button
          type="button"
          class="reg-div-pill ${isActive ? 'active' : ''} ${isDone ? 'is-completed' : ''}"
          data-div="${code}"
          ${isDone ? 'disabled' : ''}
          onclick="PaymentGateView.selectStep3League('${code}')"
        >${this.escape(this.fmtLeague(code))}${isDone ? ` (${this.escape(this.tr('ui.premiere.completedShort', 'Yakunlangan'))})` : ''}</button>
      `;
    }).join('');
  },

  async submitJoinWithPass(e) {
    e.preventDefault();
    if (this.state.submitting) return;
    if (!this.state.selectedClubId) {
      UI.toast(this.tr('ui.paymentGate.pickClubFirst', "Iltimos, bo'sh klub tanlang."), 'warning');
      return;
    }
    this.state.submitting = true;
    const btn = document.getElementById('pgPassJoinBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await API.joinWithSeasonPass({
        league_code: this.state.leagueCode || 'A',
        club_id: this.state.selectedClubId
      });
      try { window.UISound?.success(); } catch (err) {}
      if (window.App) {
        App.setActiveLeague(this.state.leagueCode || 'A');
        await App.checkUserRegistration();
        App.spectatorMode = false;
        try { sessionStorage.removeItem('efootball_spectator'); } catch (err) {}
        App.navigateTo('standings');
      }
      UI.toast(res.message || 'Muvaffaqiyatli qo‘shildingiz!', 'success', 4500);
    } catch (err) {
      UI.toast(err.message || 'Klub tanlashda xatolik', 'error', 4200);
      if (err.status === 409) {
        this.state.selectedClubId = null;
        await this.loadStep3Clubs();
      }
    } finally {
      this.state.submitting = false;
      if (btn) btn.disabled = false;
    }
  },

  renderStepperBar() {
    const current = this.state.step;
    const steps = [
      { num: 1, label: this.tr('ui.paymentGate.step1', '1. Rol') },
      { num: 2, label: this.tr('ui.paymentGate.step2', '2. Karta') },
      { num: 3, label: this.tr('ui.paymentGate.step3', '3. Chek') }
    ];

    return `
      <div class="pg-stepper-bar" role="navigation" aria-label="Ro'yxatdan o'tish bosqichlari">
        ${steps.map((s, idx) => {
          const isDone = current > s.num;
          const isActive = current === s.num;
          const cls = isDone ? 'done' : (isActive ? 'active' : 'upcoming');
          const clickable = isDone ? `onclick="PaymentGateView.goToStep(${s.num})"` : '';
          return `
            <button type="button" class="pg-step-pill ${cls}" ${clickable} ${isDone ? '' : 'tabindex="-1"'} aria-current="${isActive ? 'step' : 'false'}">
              ${isDone ? `<span class="pg-step-check" aria-hidden="true">${UI.icon('check', 12)}</span>` : ''}
              <span>${s.label}</span>
            </button>
            ${idx < steps.length - 1 ? `<span class="pg-step-line ${current > s.num ? 'done' : ''}" aria-hidden="true"></span>` : ''}
          `;
        }).join('')}
      </div>
    `;
  },

  renderStep1() {
    const uzsTxt = this.state.fees?.UZS?.formatted || "25 000 so'm";
    const kgsTxt = this.state.fees?.KGS?.formatted || '150 KGS';
    const regClosed = this.state.league && this.state.league.registration_open === false;
    const isFull = Boolean(this.state.league?.is_full);
    const pr = this.state.premiere;
    const premiereLocked = Boolean(pr && pr.enabled && !pr.canRegister);
    const isFreeChamp = Boolean(pr && pr.isFreeChampion && pr.canRegister);

    const prizePoolHtml = `
      <!-- Compact Gold Prize Pool Showcase (2 150 000 so'm) -->
      <div class="pg-prize-box" id="pgPrizePoolBox">
        <div class="pg-prize-pill">
          ${UI.icon('trophy', 13)}
          <span>${this.escape(this.tr('ui.paymentGate.prizePoolTitle', "SOVRIN FONDI: 2 150 000 SO'M"))}</span>
        </div>
        <div class="pg-prize-list">
          <div class="pg-prize-row">
            <span class="pg-prize-ic is-gold">${UI.icon('award', 13)}</span>
            <span>${this.escape(this.tr('ui.paymentGate.prizeLine1', "Ligada 1–8 o'rinlar pul yutadi (1-o'rin: 110 000 so'm)"))}</span>
          </div>
          <div class="pg-prize-row">
            <span class="pg-prize-ic is-cyan">${UI.icon('trophy', 13)}</span>
            <span>${this.escape(this.tr('ui.paymentGate.prizeLine2', "ChL: 300 000 so'm • Chellenj: 140 000 so'm"))}</span>
          </div>
          <div class="pg-prize-row">
            <span class="pg-prize-ic is-fire">${UI.icon('flame', 13)}</span>
            <span>${this.escape(this.tr('ui.paymentGate.prizeLine3', "Bitta o'yinchi 410 000 so'mgacha + bepul VIP yutishi mumkin"))}</span>
          </div>
        </div>
      </div>
    `;

    let playCardHtml = '';
    if (premiereLocked) {
      const targetMs = this.getPremiereTargetMs();
      const parts = this.computeCountdownParts(targetMs);
      const isVipEarlyNotice = pr.phase === 'vip_early';
      const isVipCounting = pr.phase === 'countdown' && (pr.isVip || pr.isReigningChampion);
      const subtitle = isVipEarlyNotice
        ? this.tr('ui.premiere.vipPickingNow', "VIP o'yinchilar hozir klub tanlashmoqda — umumiy ochilishgacha:")
        : (isVipCounting
          ? this.tr('ui.premiere.vipEarlyCountdown', 'VIP erta kirish ochilishigacha:')
          : this.tr('ui.premiere.publicCountdown', 'Yangi mavsum ochilishigacha:'));

      playCardHtml = `
        <div class="pg-premiere-card" id="pgPremiereCountdownCard" data-snow-ledge="premiere-countdown">
          <div class="pg-premiere-head">
            <span class="pg-premiere-pill">
              ${UI.icon('sparkles', 13)}
              <span>${this.escape(pr.title || this.tr('ui.premiere.defaultTitle', 'Yangi Mavsum Premyerasi'))}</span>
            </span>
            <span class="pg-premiere-lock-tag">
              ${UI.icon('lock', 12)}
              <span>${this.escape(this.tr('ui.premiere.comingSoon', 'TEZ KUNDA'))}</span>
            </span>
          </div>

          <div class="pg-premiere-sub ${isVipEarlyNotice ? 'is-gold' : ''}">
            ${isVipEarlyNotice ? UI.icon('crown', 14) : UI.icon('clock', 14)}
            <span>${this.escape(subtitle)}</span>
          </div>

          <div class="pg-countdown-grid" role="timer" aria-live="off">
            <div class="pg-cd-box">
              <strong id="pgCdDays">${parts.days}</strong>
              <span>${this.escape(this.tr('ui.premiere.days', 'KUN'))}</span>
            </div>
            <span class="pg-cd-sep" aria-hidden="true">:</span>
            <div class="pg-cd-box">
              <strong id="pgCdHours">${parts.hours}</strong>
              <span>${this.escape(this.tr('ui.premiere.hours', 'SOAT'))}</span>
            </div>
            <span class="pg-cd-sep" aria-hidden="true">:</span>
            <div class="pg-cd-box">
              <strong id="pgCdMins">${parts.mins}</strong>
              <span>${this.escape(this.tr('ui.premiere.mins', 'DAQ'))}</span>
            </div>
            <span class="pg-cd-sep" aria-hidden="true">:</span>
            <div class="pg-cd-box">
              <strong id="pgCdSecs">${parts.secs}</strong>
              <span>${this.escape(this.tr('ui.premiere.secs', 'SON'))}</span>
            </div>
          </div>

          <div class="pg-premiere-hint">
            ${UI.icon('info', 13)}
            <span>${this.escape(this.tr('ui.premiere.autoUnlockHint', "Sanoq tugashi bilan klub tanlash va ro'yxatdan o'tish avtomatik ochiladi."))}</span>
          </div>

          ${this.state.hasActiveSeasonPass ? `
            <div class="pg-pass-ready-banner" id="pgPassPreRegConfirmedCard" style="margin:0;">
              ${UI.icon('check-circle', 18)}
              <div class="pg-access-banner-text">
                <strong>${this.escape(this.tr('ui.premiere.passWaitingTitle', "Siz 2-mavsum ro'yxatidasiz!"))}</strong>
                <small>${this.escape(this.tr('ui.premiere.passWaitingSub', "To'lovingiz tasdiqlangan. Premyera ochilganda qaytadan to'lov qilmasdan liga va klub tanlaysiz."))}</small>
              </div>
            </div>
          ` : `
            <button
              type="button"
              class="pill on"
              id="pgChoosePreRegBtn"
              style="width:100%;min-height:44px;"
              onclick="PaymentGateView.selectPreRegRole()"
            >
              ${UI.icon('ticket', 15)}
              <span>${this.escape(this.tr('ui.premiere.preRegBtn', "Turnirda o'ynayman (2-mavsum)"))} • ${this.escape(uzsTxt)}</span>
            </button>
          `}

          ${prizePoolHtml}
        </div>
      `;
    } else {
      playCardHtml = `
        <!-- Card 1: Play in Tournament -->
        <button
          type="button"
          class="pg-role-card pg-role-play ${regClosed ? 'is-disabled' : ''}"
          id="pgChoosePlayBtn"
          onclick="PaymentGateView.selectPlayRole()"
        >
          <div class="pg-role-top">
            <div class="pg-role-icon pg-icon-cyan">
              <svg class="i" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="9"/>
                <polygon points="10 8 16 12 10 16 10 8"/>
              </svg>
            </div>
            <span class="pg-badge ${isFreeChamp ? 'pg-badge-win' : 'pg-badge-cyan'}">${this.escape(isFreeChamp ? this.tr('ui.premiere.freeChampionBadge', 'BEPUL (Chempion)') : `${uzsTxt} / ${kgsTxt}`)}</span>
          </div>
          <div class="pg-role-content">
            <h3>${this.escape(this.tr('ui.paymentGate.playTitle', "Turnirda o'ynayman"))}</h3>
            <p>${this.escape(regClosed
              ? this.tr('ui.paymentGate.playRegClosed', "Hozircha ro'yxatdan o'tish admin tomonidan vaqtincha yopilgan.")
              : (isFreeChamp
                ? this.tr('ui.premiere.champFreeCardDesc', "Amaldagi chempion sifatida kirish to'lovisiz (0 so'm) to'g'ridan-to'g'ri liga va klub tanlang.")
                : (isFull
                  ? this.tr('ui.paymentGate.playFull', "Asosiy joylar to'lgan — to'lov tasdiqlangach kutish ro'yxatiga qo'shilasiz.")
                  : this.tr('ui.paymentGate.playDesc', "Bir martalik kirish to'lovi orqali rasmiy mavsum, jadval va sovrinli o'yinlarga qo'shiling.")))
            )}</p>
          </div>

          ${prizePoolHtml}

          <div class="pg-role-cta">
            <span>${this.escape(isFreeChamp ? this.tr('ui.premiere.pickClubFreeBtn', 'Klubni bepul tanlash') : this.tr('ui.paymentGate.continueBtn', 'Davom etish'))}</span>
            <svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/><polyline points="12 5 19 12 12 19"/></svg>
          </div>
        </button>
      `;
    }

    return `
      <div class="pg-heading-block">
        <h1>${this.escape(this.tr('ui.paymentGate.howToEnter', 'Qanday kirmoqchisiz?'))}</h1>
        <p>${this.escape(this.tr('ui.paymentGate.howToEnterDesc', 'Turnir ishtirokchisi sifatida qatnashing yoki jadval va natijalarni bepul tomosha qiling.'))}</p>
      </div>

      ${this.state.paymentStatus === 'rejected' && this.state.rejectReason ? `
        <div class="pg-alert-danger" id="pgRejectedAlertStep1">
          <strong>${this.escape(this.tr('ui.paymentGate.prevRejected', 'Oldingi chek rad etilgan'))}</strong>
          <p>${this.escape(this.state.rejectReason)}</p>
        </div>
      ` : ''}

      <div class="pg-role-cards">
        ${playCardHtml}

        <!-- Card 2: Free Spectator -->
        <button
          type="button"
          class="pg-role-card pg-role-watch"
          id="pgChooseSpectatorBtn"
          onclick="PaymentGateView.selectSpectatorRole()"
        >
          <div class="pg-role-top">
            <div class="pg-role-icon pg-icon-win">
              <svg class="i" viewBox="0 0 24 24">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            </div>
            <span class="pg-badge pg-badge-win">${this.escape(this.tr('ui.paymentGate.freeBadge', 'Bepul'))}</span>
          </div>
          <div class="pg-role-content">
            <h3>${this.escape(this.tr('ui.paymentGate.watchTitle', 'Faqat tomosha qilaman'))}</h3>
            <p>${this.escape(this.tr('ui.paymentGate.watchDesc', "Turnir jadvali, turlar natijalari va o'yin statistikasini to'lovsiz kuzatib boring."))}</p>
          </div>
          <div class="pg-role-cta pg-cta-muted">
            <span>${this.escape(this.tr('ui.paymentGate.openTableBtn', 'Jadvalni ochish'))}</span>
            <svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/><polyline points="12 5 19 12 12 19"/></svg>
          </div>
        </button>
      </div>
    `;
  },

  renderStep2() {
    const cur = this.state.currency;
    const uzs = this.state.fees?.UZS || { amount: 25000, formatted: "25 000 so'm", card_number: '', card_owner: '', methods: 'Uzcard / Humo' };
    const kgs = this.state.fees?.KGS || { amount: 150, formatted: '150 KGS', card_number: '', card_owner: '', methods: 'Mbank / Elkart' };
    const activeFee = cur === 'KGS' ? kgs : uzs;
    const cardNum = (activeFee.card_number || '').trim();
    const cardOwner = (activeFee.card_owner || '').trim();
    const isPreReg = Boolean(this.state.preRegFlow || (this.state.premiere?.enabled && !this.state.premiere?.canRegister));

    return `
      <div class="pg-heading-block">
        <h1>${this.escape(this.tr('ui.paymentGate.currencyTitle', 'Valyuta va karta raqami'))}</h1>
        <p>${this.escape(this.tr('ui.paymentGate.currencyDesc', "O'zingizga qulay davlat valyutasini tanlang va ko'rsatilgan kartaga aniq summani o'tkazing."))}</p>
      </div>

      ${isPreReg ? `
        <div class="pg-prereg-notice">
          ${UI.icon('info', 16)}
          <span>${this.escape(this.tr('ui.premiere.preRegNotice', "Hozir faqat 2-mavsum uchun joy band qilasiz. Premyera ro'yxati ochilishi bilan (VIP'lar 24 soat oldin) liga va klubingizni tanlaysiz!"))}</span>
        </div>
      ` : ''}

      <!-- Currency Toggle Buttons -->
      <div class="pg-currency-list">
        <button
          type="button"
          class="pg-currency-btn ${cur === 'UZS' ? 'selected' : ''}"
          id="pgCurrencyUzsBtn"
          onclick="PaymentGateView.selectCurrency('UZS')"
        >
          <div class="pg-currency-main">
            <span class="pg-currency-flag">UZ</span>
            <div>
              <strong>${this.escape(this.tr('ui.paymentGate.uzLabel', '', { amount: uzs.formatted || this.formatAmount(uzs.amount, 'UZS') }))}</strong>
              <small>Uzcard / Humo</small>
            </div>
          </div>
          <span class="pg-radio-dot ${cur === 'UZS' ? 'on' : ''}"></span>
        </button>

        <button
          type="button"
          class="pg-currency-btn ${cur === 'KGS' ? 'selected' : ''}"
          id="pgCurrencyKgsBtn"
          onclick="PaymentGateView.selectCurrency('KGS')"
        >
          <div class="pg-currency-main">
            <span class="pg-currency-flag">KG</span>
            <div>
              <strong>${this.escape(this.tr('ui.paymentGate.kgLabel', '', { amount: kgs.amount || 150 }))}</strong>
              <small>Mbank / Elkart</small>
            </div>
          </div>
          <span class="pg-radio-dot ${cur === 'KGS' ? 'on' : ''}"></span>
        </button>
      </div>

      <!-- Card Details Box -->
      <div class="pg-card-box" id="pgCardDetailsBox">
        <div class="pg-card-head">
          <span class="pg-card-method">${this.escape(activeFee.methods || (cur === 'KGS' ? 'Mbank / Elkart' : 'Uzcard / Humo'))}</span>
          <span class="pg-card-amount-pill">${this.escape(activeFee.formatted || this.formatAmount(activeFee.amount, cur))}</span>
        </div>

        <div class="pg-card-number-row">
          <div class="pg-card-number-val" id="pgCardNumberText">
            ${cardNum ? this.escape(cardNum) : `<span style="color: var(--warning); font-size: 14px;">${this.escape(this.tr('ui.paymentGate.cardMissing', 'Karta raqami hali kiritilmagan'))}</span>`}
          </div>
          ${cardNum ? `
            <button type="button" class="pg-copy-btn" id="pgCopyCardBtn" onclick="PaymentGateView.copyCardNumber()">
              <svg class="i" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              <span>${this.escape(this.tr('ui.common.copy', 'Nusxalash'))}</span>
            </button>
          ` : ''}
        </div>

        <div class="pg-card-meta-grid">
          <div class="pg-card-meta-item">
            <small>${this.escape(this.tr('ui.paymentGate.cardOwner', 'KARTA EGASI'))}</small>
            <strong>${this.escape(cardOwner || this.tr('ui.paymentGate.cardOwnerFallback', 'Liga Admini'))}</strong>
          </div>
          <div class="pg-card-meta-item" style="text-align: right;">
            <small>${this.escape(this.tr('ui.paymentGate.exactAmount', 'ANIQ SUMMA'))}</small>
            <strong class="pg-amount-highlight">${this.escape(activeFee.formatted || this.formatAmount(activeFee.amount, cur))}</strong>
          </div>
        </div>
      </div>

      <div class="pg-tip-note">
        ${this.escape(this.tr('ui.paymentGate.tipNote', "To'lovni amalga oshirgach, chek (skrinshot)ni saqlab qo'ying — keyingi bosqichda yuklaysiz."))}
      </div>

      <div class="pg-bottom-actions">
        <button type="button" class="pill pg-btn-back" id="pgStep2BackBtn" onclick="PaymentGateView.goToStep(1)">
          ${UI.icon('arrow-left', 14)} <span>${this.escape(this.tr('ui.common.back', 'Orqaga'))}</span>
        </button>
        <button type="button" class="pill on pg-btn-next" id="pgStep2NextBtn" onclick="PaymentGateView.goToStep(3)">
          <span>${this.escape(this.tr('ui.paymentGate.paidContinue', "To'lov qildim, davom etish"))}</span> ${UI.icon('arrow-right', 14)}
        </button>
      </div>
    `;
  },

  renderStep3() {
    const cur = this.state.currency;
    const fee = this.state.fees?.[cur] || { amount: cur === 'KGS' ? 150 : 25000, formatted: cur === 'KGS' ? '150 KGS' : "25 000 so'm" };
    const hasPreview = Boolean(this.state.receiptPreviewUrl);
    const isPreReg = Boolean(this.state.preRegFlow || (this.state.premiere?.enabled && !this.state.premiere?.canRegister));

    return `
      <div class="pg-heading-block">
        <h1>${this.escape(isPreReg
          ? this.tr('ui.premiere.preRegStep3Title', '2-Mavsum chiptasi • Chekni yuklang')
          : this.tr('ui.paymentGate.step3Title', 'Nickname, klub va chekni yuboring'))}</h1>
        <p>${this.escape(isPreReg
          ? this.tr('ui.premiere.preRegStep3Desc', "Hozir liga yoki klub tanlamaysiz — chek tasdiqlangach 2-mavsum ro'yxatiga qo'shilasiz.")
          : this.tr('ui.paymentGate.step3Desc', "Turnir ligasini, bo'sh klubni tanlang, nickname kiriting va to'lov cheki rasmini yuklang."))}</p>
      </div>

      ${isPreReg ? `
        <div class="pg-prereg-notice" id="pgPreRegNotice">
          ${UI.icon('info', 16)}
          <span>${this.escape(this.tr('ui.premiere.preRegNotice', "Hozir faqat 2-mavsum uchun joy band qilasiz. Premyera ro'yxati ochilishi bilan (VIP'lar 24 soat oldin) liga va klubingizni tanlaysiz!"))}</span>
        </div>
      ` : ''}

      ${this.state.paymentStatus === 'rejected' && this.state.rejectReason ? `
        <div class="pg-alert-danger" id="pgRejectedAlert">
          <strong>${this.escape(this.tr('ui.paymentGate.prevPayRejected', "Oldingi to'lov rad etilgan"))}</strong>
          <p>${this.escape(this.state.rejectReason)}</p>
        </div>
      ` : ''}

      <div class="pg-summary-chip">
        <span>${this.escape(this.tr('ui.paymentGate.selectedPay', "Tanlangan to'lov:"))} <b>${this.escape(fee.formatted || this.formatAmount(fee.amount, cur))}</b> (${this.escape(cur)})</span>
        <button type="button" class="pg-inline-link" onclick="PaymentGateView.goToStep(2)">${this.escape(this.tr('ui.common.change', "O'zgartirish"))}</button>
      </div>

      <form id="pgSubmitForm" class="pg-form-card" onsubmit="PaymentGateView.submitPayment(event)">
        ${!isPreReg ? `
          <div class="form-group">
            <label class="form-label">${this.escape(this.tr('ui.paymentGate.chooseLeague', 'Ligani tanlang:'))}</label>
            <div class="reg-league-pills" id="pgLeaguePills">
              ${this.renderLeaguePillsHtml()}
            </div>
          </div>
        ` : ''}

        <div class="form-group">
          <label class="form-label" for="pgNicknameInput">${this.escape(this.tr('ui.paymentGate.nickLabel', "O'yinchi Nickname (2–24 belgi)"))}</label>
          <input
            type="text"
            id="pgNicknameInput"
            class="form-control"
            placeholder="${this.escape(this.tr('ui.paymentGate.nickPlaceholder', 'Masalan: Shox_eF'))}"
            value="${this.escape(this.state.nickname)}"
            minlength="2"
            maxlength="24"
            required
            autocomplete="off"
            oninput="PaymentGateView.state.nickname = this.value"
          />
        </div>

        ${!isPreReg ? `
          <div class="form-group">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <label class="form-label" style="margin:0;">${this.escape(this.tr('ui.paymentGate.chooseClub', '', { count: (this.state.clubs || []).length || 98 }))}</label>
              <span id="pgSelectedClubBadge" style="font-size:11.5px;color:var(--cyan);font-weight:700;">${this.escape(this.getSelectedClubName())}</span>
            </div>
            <input
              type="search"
              id="pgClubSearch"
              class="form-control"
              placeholder="${this.escape(this.tr('ui.register.searchClubPlaceholder', 'Klub nomini yozing...'))}"
              value="${this.escape(this.state.clubSearch)}"
              style="margin-bottom:8px;padding:8px 11px;font-size:13px;"
              oninput="PaymentGateView.onStep3ClubSearch(this.value)"
            />
            <div class="club-filter-chips" id="pgClubFilterChips">
              <button type="button" class="club-filter-chip ${this.state.clubFilter === 'ALL' ? 'active' : ''}" data-filter="ALL" onclick="PaymentGateView.setStep3ClubFilter('ALL')">${this.escape(this.tr('ui.register.allClubs', '', { count: (this.state.clubs || []).length || 98 }))}</button>
              ${this.state.categoriesList.map(cat => `
                <button type="button" class="club-filter-chip ${this.state.clubFilter === cat ? 'active' : ''}" data-filter="${this.escape(cat)}" onclick="PaymentGateView.setStep3ClubFilter(this.getAttribute('data-filter'))">${this.escape(this.locCat(cat))}</button>
              `).join('')}
            </div>
            <div class="club-picker-grid" id="pgClubGrid">
              ${this.renderStep3ClubsHtml()}
            </div>
          </div>
        ` : ''}

        <div class="form-group" style="margin-bottom: 4px;">
          <label class="form-label">${this.escape(this.tr('ui.paymentGate.receiptLabel', "To'lov cheki rasmi (Majburiy, max 5 MB)"))}</label>
          <div class="pg-upload-zone ${hasPreview ? 'has-file' : ''}" id="pgReceiptDropzone" onclick="document.getElementById('pgReceiptInput').click()">
            <input
              type="file"
              id="pgReceiptInput"
              accept="image/jpeg,image/png,image/webp"
              style="display: none;"
              onchange="PaymentGateView.onReceiptFileSelect(event)"
            />
            <div id="pgReceiptPlaceholder" style="${hasPreview ? 'display: none;' : ''}">
              <svg class="i pg-upload-icon" viewBox="0 0 24 24">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                <circle cx="8.5" cy="8.5" r="1.5"/>
                <polyline points="21 15 16 10 5 21"/>
              </svg>
              <div class="pg-upload-title">${this.escape(this.tr('ui.paymentGate.pickReceipt', 'Chek rasmini tanlang'))}</div>
              <div class="pg-upload-sub">${this.escape(this.tr('ui.paymentGate.receiptFormats', 'JPG, PNG yoki WebP • 5 MB gacha'))}</div>
            </div>
            <img
              id="pgReceiptPreview"
              class="pg-receipt-preview"
              src="${hasPreview ? this.escape(this.state.receiptPreviewUrl) : ''}"
              style="${hasPreview ? 'display: block;' : 'display: none;'}"
              alt="${this.escape(this.tr('ui.paymentGate.submittedReceiptAlt', "Yuborilgan to'lov cheki"))}"
            />
            <div id="pgChangeReceiptHint" class="pg-change-hint" style="${hasPreview ? 'display: block;' : 'display: none;'}">
              ${this.escape(this.tr('ui.paymentGate.changeReceiptHint', 'Boshqa rasm tanlash uchun bosing'))}
            </div>
          </div>
        </div>

        <div class="pg-bottom-actions" style="margin-top: 16px;">
          <button type="button" class="pill pg-btn-back" id="pgStep3BackBtn" onclick="PaymentGateView.goToStep(2)">
            ${UI.icon('arrow-left', 14)} <span>${this.escape(this.tr('ui.common.back', 'Orqaga'))}</span>
          </button>
          <button type="submit" class="pill on pg-btn-next" id="pgSubmitBtn" ${this.state.submitting ? 'disabled' : ''}>
            ${this.escape(this.state.submitting ? this.tr('ui.common.sending', 'Yuborilmoqda...') : this.tr('ui.paymentGate.submitReceipt', 'Chekni yuborish'))}
          </button>
        </div>
      </form>

      <div style="text-align: center; margin-top: 12px;">
        <button type="button" class="pg-text-link" onclick="PaymentGateView.selectSpectatorRole()">
          ${this.escape(this.tr('ui.paymentGate.watchMeanwhile', 'Hozircha jadvalni tomosha qilib turish'))}
        </button>
      </div>
    `;
  },

  renderPendingScreen(leagueName, seasonName) {
    const p = this.state.payment || {};
    const amountTxt = this.formatAmount(p.amount, p.currency);
    const safeUrl = (p.receipt_url && (String(p.receipt_url).startsWith('/uploads/') || String(p.receipt_url).startsWith('/api/media/'))) ? p.receipt_url : '';
    const altText = this.tr('ui.paymentGate.submittedReceiptAlt', "Yuborilgan to'lov cheki");

    return `
      <div class="pg-brand-head">
        <div class="pg-brand-pill">
          <svg class="i" viewBox="0 0 24 24"><path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v4M8 20h8"/></svg>
          <span>${this.escape(leagueName)} • ${this.escape(seasonName)}</span>
        </div>
      </div>

      <div class="pg-pending-card" id="pgPendingScreen">
        <div class="pg-pending-icon">
          <svg class="i" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="10"/>
            <polyline points="12 6 12 12 16 14"/>
          </svg>
        </div>

        <span class="pg-badge pg-badge-warn">${this.escape(this.tr('ui.paymentGate.underReviewBadge', 'TEKSHIRUVDA'))}</span>
        <h2>${this.escape(this.tr('ui.paymentGate.underReviewTitle', "To'lov tekshiruvda"))}</h2>
        <p class="pg-pending-desc">
          ${this.escape(this.tr('ui.paymentGate.underReviewDesc', 'Admin tasdiqlashi kutilmoqda.'))}
        </p>

        <div class="pg-pending-summary">
          <div>
            <small>NICKNAME</small>
            <strong>${this.escape(p.nickname || this.state.nickname || '—')}</strong>
          </div>
          <div style="text-align: right;">
            <small>${this.escape(this.tr('ui.paymentGate.amountLabel', 'SUMMA'))}</small>
            <strong class="pg-amount-highlight">${this.escape(amountTxt)}</strong>
          </div>
        </div>

        ${safeUrl ? `
          <div class="pg-pending-receipt-wrap">
            <img
              src="${this.escape(safeUrl)}"
              alt="${this.escape(altText)}"
              class="pg-pending-receipt-img"
              data-url="${this.escape(safeUrl)}"
              data-title="${this.escape(altText)}"
              onclick="ProfileView.openScreenshotFromBtn(this)"
            />
          </div>
        ` : ''}

        <div class="pg-pending-actions">
          <button type="button" class="pill on" id="pgPendingWatchBtn" style="width: 100%;" onclick="PaymentGateView.selectSpectatorRole()">
            ${this.escape(this.tr('ui.paymentGate.watchWhileWaiting', 'Kutib turguncha jadvalni tomosha qilish'))}
          </button>
          <button type="button" class="pill" id="pgRefreshStatusBtn" style="width: 100%;" onclick="PaymentGateView.refreshStatus()">
            ${this.escape(this.tr('ui.paymentGate.checkStatus', 'Holatni tekshirish'))}
          </button>
        </div>
      </div>
    `;
  },

  selectPreRegRole() {
    this.state.preRegFlow = true;
    try { window.UISound?.tap(); } catch (e) {}
    this.goToStep(2);
  },

  selectPlayRole() {
    if (this.state.premiere && this.state.premiere.enabled && !this.state.premiere.canRegister) {
      this.selectPreRegRole();
      return;
    }
    if (this.state.league && this.state.league.registration_open === false) {
      UI.toast(this.tr('ui.paymentGate.regClosedToast', "Hozircha ro'yxatdan o'tish admin tomonidan yopilgan."), 'warning');
      return;
    }
    if (this.state.premiere && this.state.premiere.isFreeChampion && this.state.premiere.canRegister && window.RegisterModal) {
      try { window.UISound?.tap(); } catch (e) {}
      this.unmount();
      RegisterModal.show(this.state.leagueCode || 'A');
      return;
    }
    try { window.UISound?.tap(); } catch (e) {}
    this.goToStep(2);
  },

  selectSpectatorRole() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.unmount();
    if (window.App && typeof App.enterSpectatorMode === 'function') {
      App.enterSpectatorMode();
    }
  },

  goToStep(stepNum) {
    if (![1, 2, 3].includes(stepNum)) return;
    if (stepNum === 1) this.state.preRegFlow = false;
    try { window.UISound?.tap(); } catch (e) {}
    this.state.step = stepNum;
    this.renderCurrentScreen();
    if (stepNum === 3 && !this.state.preRegFlow && !(this.state.premiere?.enabled && !this.state.premiere?.canRegister)) {
      this.loadStep3Clubs();
    }
    const content = document.getElementById('mainContent');
    if (content) content.scrollTop = 0;
  },

  getSelectedClubName() {
    const c = (this.state.clubs || []).find(item => item.id === this.state.selectedClubId);
    return c ? c.name : this.tr('ui.common.notSelected', 'Tanlanmagan');
  },

  async selectStep3League(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.state.leagueCode = code;
    this.state.selectedClubId = null;
    document.querySelectorAll('#pgLeaguePills .reg-div-pill').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-div') === code);
    });
    const badge = document.getElementById('pgSelectedClubBadge');
    if (badge) badge.textContent = this.tr('ui.common.notSelected', 'Tanlanmagan');
    await this.loadStep3Clubs();
  },

  async loadStep3Clubs() {
    const grid = document.getElementById('pgClubGrid');
    if (grid && this.state.clubs.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;padding:16px;text-align:center;"><div class="spinner"></div></div>`;
    }
    try {
      const res = await API.getLeagueClubs(this.state.leagueCode || 'A');
      this.state.clubs = res.clubs || [];
      if (Array.isArray(res.categoriesList) && res.categoriesList.length > 0) {
        this.state.categoriesList = res.categoriesList;
      }
      const allChip = document.querySelector('#pgClubFilterChips [data-filter="ALL"]');
      if (allChip) allChip.textContent = this.tr('ui.register.allClubs', `Barchasi (${this.state.clubs.length})`, { count: this.state.clubs.length });
      if (grid) grid.innerHTML = this.renderStep3ClubsHtml();
      const badge = document.getElementById('pgSelectedClubBadge');
      if (badge) badge.textContent = this.getSelectedClubName();
    } catch (err) {
      if (grid) grid.innerHTML = `<div style="grid-column:1/-1;color:var(--loss);font-size:12px;padding:10px;">${this.escape(this.tr('ui.register.clubsLoadError', "Klublarni yuklab bo'lmadi"))}</div>`;
    }
  },

  setStep3ClubFilter(cat) {
    this.state.clubFilter = cat;
    const grid = document.getElementById('pgClubGrid');
    if (grid) grid.innerHTML = this.renderStep3ClubsHtml();
    document.querySelectorAll('#pgClubFilterChips .club-filter-chip').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-filter') === cat);
    });
  },

  onStep3ClubSearch(val) {
    this.state.clubSearch = String(val || '').trim().toLowerCase();
    const grid = document.getElementById('pgClubGrid');
    if (grid) grid.innerHTML = this.renderStep3ClubsHtml();
  },

  renderStep3ClubsHtml() {
    const clubs = this.state.clubs || [];
    if (clubs.length === 0) {
      return `<div style="grid-column:1/-1;padding:16px;text-align:center;"><div class="spinner"></div></div>`;
    }
    const filter = this.state.clubFilter;
    const q = this.state.clubSearch;
    const list = clubs.filter(c => {
      if (filter !== 'ALL' && (c.category || 'Boshqa') !== filter) return false;
      if (q && !UI.matchesClubSearch(c, q)) return false;
      return true;
    });
    if (list.length === 0) {
      return `<div style="grid-column:1/-1;text-align:center;padding:14px;color:var(--text-secondary);font-size:12px;">${this.escape(this.tr('ui.register.noClubFound', 'Mos klub topilmadi.'))}</div>`;
    }
    return list.map(c => {
      const isSelected = this.state.selectedClubId === c.id && !c.is_taken;
      const cls = c.is_taken ? 'is-taken' : (isSelected ? 'is-selected' : '');
      const bandLabel = c.taken_in_league
        ? this.tr('ui.register.takenBadgeLeague', `BAND (${c.taken_in_league} Liga)`, { code: c.taken_in_league })
        : this.tr('ui.register.takenBadge', 'BAND');
      return `
        <button type="button" class="club-pick-card ${cls}" id="pgClubCard_${this.escape(c.id)}" onclick="PaymentGateView.onClickStep3Club('${this.escape(c.id)}')">
          ${UI.clubLogoHtml(c.logo, c.name, c.color, 28, c.shortName)}
          <div class="club-pick-meta">
            <strong>${this.escape(c.name)}</strong>
            ${c.is_taken ? `<span class="club-taken-badge">${this.escape(bandLabel)} • ${this.escape(c.taken_by_name || '')}</span>` : `<small>${this.escape(c.city || c.league)}</small>`}
          </div>
        </button>
      `;
    }).join('');
  },

  onClickStep3Club(clubId) {
    const club = (this.state.clubs || []).find(c => c.id === clubId);
    if (!club) return;
    if (club.is_taken) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      const el = document.getElementById(`pgClubCard_${clubId}`);
      if (el) {
        el.classList.remove('club-shake');
        void el.offsetWidth;
        el.classList.add('club-shake');
      }
      const leagueTag = club.taken_in_league ? ` (${this.fmtLeague(club.taken_in_league)})` : '';
      UI.toast(this.tr('ui.register.clubTakenToast', '', { league: leagueTag, owner: club.taken_by_name || this.tr('ui.common.player', "o'yinchi") }), 'error', 3800);
      return;
    }
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.state.selectedClubId = club.id;
    const badge = document.getElementById('pgSelectedClubBadge');
    if (badge) badge.textContent = club.name;
    const grid = document.getElementById('pgClubGrid');
    if (grid) grid.innerHTML = this.renderStep3ClubsHtml();
  },

  selectCurrency(cur) {
    if (cur !== 'UZS' && cur !== 'KGS') return;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.state.currency = cur;
    this.renderCurrentScreen();
    if (this.state.step === 3 && this.state.paymentStatus !== 'pending') {
      this.loadStep3Clubs();
    }
  },

  async copyCardNumber() {
    const fee = this.state.fees?.[this.state.currency];
    const cardNumber = (fee?.card_number || '').trim();
    if (!cardNumber) {
      UI.toast(this.tr('ui.paymentGate.cardNotFound', 'Karta raqami topilmadi.'), 'warning');
      return;
    }

    const cleanDigits = cardNumber.replace(/\s+/g, '');
    let copied = false;

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(cleanDigits);
        copied = true;
      } catch (e) {}
    }

    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = cleanDigits;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        ta.remove();
      } catch (e) {}
    }

    try { window.TelegramService?.haptic(copied ? 'success' : 'warning'); } catch (e) {}
    UI.toast(
      copied ? this.tr('ui.paymentGate.cardCopied', `Karta raqami nusxalandi: ${cardNumber}`, { card: cardNumber }) : this.tr('ui.paymentGate.cardCopyManual', `Karta raqamini qo'lda ko'chiring: ${cardNumber}`, { card: cardNumber }),
      copied ? 'success' : 'info'
    );
  },

  onReceiptFileSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;

    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (!allowed.includes((file.type || '').toLowerCase())) {
      UI.toast(this.tr('ui.paymentGate.onlyImages', 'Faqat JPG, PNG yoki WebP rasm fayllari qabul qilinadi.'), 'error');
      event.target.value = '';
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      UI.toast(this.tr('ui.paymentGate.fileTooBig', "Chek rasmi hajmi 5 MB dan kichik bo'lishi kerak."), 'error');
      event.target.value = '';
      return;
    }

    this.revokePreviewUrl();
    this.state.receiptFile = file;
    this.state.receiptPreviewUrl = URL.createObjectURL(file);

    const preview = document.getElementById('pgReceiptPreview');
    const placeholder = document.getElementById('pgReceiptPlaceholder');
    const hint = document.getElementById('pgChangeReceiptHint');
    const zone = document.getElementById('pgReceiptDropzone');

    if (preview) {
      preview.src = this.state.receiptPreviewUrl;
      preview.style.display = 'block';
    }
    if (placeholder) placeholder.style.display = 'none';
    if (hint) hint.style.display = 'block';
    if (zone) zone.classList.add('has-file');
  },

  async submitPayment(event) {
    event.preventDefault();
    if (this.state.submitting) return;

    const nickInput = document.getElementById('pgNicknameInput');
    const nickname = (nickInput ? nickInput.value : this.state.nickname).trim();
    this.state.nickname = nickname;

    if (nickname.length < 2 || nickname.length > 24) {
      UI.toast(this.tr('ui.paymentGate.nickInvalid', "Nickname 2 dan 24 tagacha belgidan iborat bo'lishi kerak."), 'warning');
      return;
    }

    const isPreReg = Boolean(this.state.preRegFlow || (this.state.premiere?.enabled && !this.state.premiere?.canRegister));

    if (!isPreReg && !this.state.selectedClubId) {
      UI.toast(this.tr('ui.paymentGate.pickClubFirst', "Iltimos, bo'sh klub tanlang."), 'warning');
      return;
    }

    if (!this.state.receiptFile) {
      UI.toast(this.tr('ui.paymentGate.pickReceiptFirst', "Iltimos, avval to'lov cheki rasmini tanlang."), 'warning');
      return;
    }

    this.state.submitting = true;
    const btn = document.getElementById('pgSubmitBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = this.tr('ui.common.sending', 'Yuborilmoqda...');
    }

    try {
      const compressedReceipt = window.UI?.compressImage
        ? await UI.compressImage(this.state.receiptFile, { maxWidth: 1280, maxHeight: 1280, quality: 0.78 })
        : this.state.receiptFile;

      const formData = new FormData();
      formData.append('nickname', nickname);
      formData.append('currency', this.state.currency);
      if (isPreReg) {
        formData.append('is_pre_registration', '1');
      } else {
        formData.append('league_code', this.state.leagueCode || 'A');
        formData.append('club_id', this.state.selectedClubId);
      }
      formData.append('receipt', compressedReceipt);

      const res = await API.submitPayment(formData);
      try { window.TelegramService?.haptic('success'); } catch (e) {}

      this.revokePreviewUrl();
      this.state.receiptFile = null;
      this.state.paymentStatus = 'pending';
      this.state.rejectReason = null;
      this.state.payment = res.payment || null;

      if (window.App) {
        App.paymentStatus = 'pending';
        App.paymentRecord = res.payment || null;
        App.renderHeaderUser();
      }

      UI.toast(this.tr('ui.paymentGate.receiptSent', res.message || 'Chek muvaffaqiyatli yuborildi!'), 'success', 4200);
      this.renderCurrentScreen();
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      UI.toast(err.message || this.tr('ui.paymentGate.submitError', 'Chekni yuborishda xatolik yuz berdi'), 'error', 4200);
      if (err.status === 409) {
        this.state.selectedClubId = null;
        await this.loadStep3Clubs();
      }
    } finally {
      this.state.submitting = false;
      const submitBtn = document.getElementById('pgSubmitBtn');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = this.tr('ui.paymentGate.submitReceipt', 'Chekni yuborish');
      }
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.PaymentGateView = PaymentGateView;
