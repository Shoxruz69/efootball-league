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

  revokePreviewUrl() {
    if (this.state.receiptPreviewUrl) {
      try { URL.revokeObjectURL(this.state.receiptPreviewUrl); } catch (e) {}
      this.state.receiptPreviewUrl = null;
    }
  },

  unmount() {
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
            Turnir ma'lumotlari yuklanmoqda...
          </div>
        </div>
      </section>
    `;

    await this.loadInfo(options);
  },

  async loadInfo(options = {}) {
    this.state.loading = true;
    try {
      const data = await API.getPaymentInfo();
      this.state.info = data;
      if (data.fees) {
        this.state.fees = data.fees;
      }
      this.state.league = data.league || null;
      this.state.paymentStatus = data.status || 'none';
      this.state.rejectReason = data.reject_reason || null;
      this.state.payment = data.payment || null;

      if (data.payment?.nickname && !this.state.nickname) {
        this.state.nickname = data.payment.nickname;
      }
      if (data.payment?.currency && (data.payment.currency === 'UZS' || data.payment.currency === 'KGS')) {
        this.state.currency = data.payment.currency;
      }

      // If already approved/registered, immediately open standings!
      if (data.isRegistered || data.status === 'approved') {
        if (window.App) {
          await App.checkUserRegistration();
          App.spectatorMode = false;
          try { sessionStorage.removeItem('efootball_spectator'); } catch (e) {}
          App.navigateTo('standings');
        }
        return;
      }

      // If explicitly forced to a step (e.g. from "Turnirga qo'shilish" button), respect it unless pending
      if (data.status === 'rejected' && !options.forceStep) {
        this.state.step = 3;
      } else if (options.initialStep && [1, 2, 3].includes(options.initialStep)) {
        this.state.step = options.initialStep;
      }
    } catch (err) {
      // Allow Step 1/2 display gracefully if running unauthenticated on local dev
      if (err.status !== 401) {
        UI.toast(err.message || "To'lov ma'lumotlarini yuklashda xatolik", 'warning');
      }
    } finally {
      this.state.loading = false;
    }

    this.renderCurrentScreen();
    if (this.state.step === 3 && this.state.paymentStatus !== 'pending') {
      this.loadStep3Clubs();
    }
  },

  async refreshStatus() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    const btn = document.getElementById('pgRefreshStatusBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Tekshirilmoqda...';
    }
    await this.loadInfo({ forceStep: false });
    if (this.state.paymentStatus === 'pending') {
      UI.toast("To'lov hali tekshiruvda. Admin tasdiqlashi kutilmoqda.", 'info');
    }
  },

  renderCurrentScreen() {
    const root = document.getElementById('paymentGateRoot') || this.container;
    if (!root) return;

    const leagueName = this.state.league?.name || 'eFootball Uzbekistan Masters';
    const seasonName = this.state.league?.season || '1-Mavsum';

    // Pending approval screen
    if (this.state.paymentStatus === 'pending' && this.state.payment) {
      root.innerHTML = this.renderPendingScreen(leagueName, seasonName);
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

      ${this.renderStepperBar()}

      <div class="pg-step-body" id="pgStepBody">
        ${this.state.step === 1 ? this.renderStep1() : ''}
        ${this.state.step === 2 ? this.renderStep2() : ''}
        ${this.state.step === 3 ? this.renderStep3() : ''}
      </div>
    `;
  },

  renderStepperBar() {
    const current = this.state.step;
    const steps = [
      { num: 1, label: '1. Rol' },
      { num: 2, label: '2. Karta' },
      { num: 3, label: '3. Chek' }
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
    const uzsTxt = this.state.fees?.UZS?.formatted || "20 000 so'm";
    const kgsTxt = this.state.fees?.KGS?.formatted || '150 KGS';
    const regClosed = this.state.league && this.state.league.registration_open === false;
    const isFull = Boolean(this.state.league?.is_full);

    return `
      <div class="pg-heading-block">
        <h1>Qanday kirmoqchisiz?</h1>
        <p>Turnir ishtirokchisi sifatida qatnashing yoki jadval va natijalarni bepul tomosha qiling.</p>
      </div>

      ${this.state.paymentStatus === 'rejected' && this.state.rejectReason ? `
        <div class="pg-alert-danger" id="pgRejectedAlertStep1">
          <strong>Oldingi chek rad etilgan</strong>
          <p>${this.escape(this.state.rejectReason)}</p>
        </div>
      ` : ''}

      <div class="pg-role-cards">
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
            <span class="pg-badge pg-badge-cyan">${this.escape(uzsTxt)} / ${this.escape(kgsTxt)}</span>
          </div>
          <div class="pg-role-content">
            <h3>Turnirda o'ynayman</h3>
            <p>${regClosed
              ? "Hozircha ro'yxatdan o'tish admin tomonidan vaqtincha yopilgan."
              : (isFull
                ? "Asosiy joylar to'lgan — to'lov tasdiqlangach kutish ro'yxatiga qo'shilasiz."
                : "Bir martalik kirish to'lovi orqali rasmiy mavsum, jadval va sovrinli o'yinlarga qo'shiling.")
            }</p>
          </div>
          <div class="pg-role-cta">
            <span>Davom etish</span>
            <svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/><polyline points="12 5 19 12 12 19"/></svg>
          </div>
        </button>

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
            <span class="pg-badge pg-badge-win">Bepul</span>
          </div>
          <div class="pg-role-content">
            <h3>Faqat tomosha qilaman</h3>
            <p>Turnir jadvali, turlar natijalari va o'yin statistikasini to'lovsiz kuzatib boring.</p>
          </div>
          <div class="pg-role-cta pg-cta-muted">
            <span>Jadvalni ochish</span>
            <svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/><polyline points="12 5 19 12 12 19"/></svg>
          </div>
        </button>
      </div>
    `;
  },

  renderStep2() {
    const cur = this.state.currency;
    const uzs = this.state.fees?.UZS || { amount: 20000, formatted: "20 000 so'm", card_number: '', card_owner: '', methods: 'Uzcard / Humo' };
    const kgs = this.state.fees?.KGS || { amount: 150, formatted: '150 KGS', card_number: '', card_owner: '', methods: 'Mbank / Elkart' };
    const activeFee = cur === 'KGS' ? kgs : uzs;
    const cardNum = (activeFee.card_number || '').trim();
    const cardOwner = (activeFee.card_owner || '').trim();

    return `
      <div class="pg-heading-block">
        <h1>Valyuta va karta raqami</h1>
        <p>O'zingizga qulay davlat valyutasini tanlang va ko'rsatilgan kartaga aniq summani o'tkazing.</p>
      </div>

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
              <strong>O'zbekiston — ${this.escape(uzs.formatted || this.formatAmount(uzs.amount, 'UZS'))}</strong>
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
              <strong>Qirg'iziston — ${this.escape(kgs.amount || 150)} som KGS</strong>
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
            ${cardNum ? this.escape(cardNum) : '<span style="color: var(--warning); font-size: 14px;">Karta raqami hali kiritilmagan (Adminga murojaat qiling)</span>'}
          </div>
          ${cardNum ? `
            <button type="button" class="pg-copy-btn" id="pgCopyCardBtn" onclick="PaymentGateView.copyCardNumber()">
              <svg class="i" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              <span>Nusxalash</span>
            </button>
          ` : ''}
        </div>

        <div class="pg-card-meta-grid">
          <div class="pg-card-meta-item">
            <small>KARTA EGASI</small>
            <strong>${this.escape(cardOwner || 'Liga Admini')}</strong>
          </div>
          <div class="pg-card-meta-item" style="text-align: right;">
            <small>ANIQ SUMMA</small>
            <strong class="pg-amount-highlight">${this.escape(activeFee.formatted || this.formatAmount(activeFee.amount, cur))}</strong>
          </div>
        </div>
      </div>

      <div class="pg-tip-note">
        To'lovni amalga oshirgach, chek (skrinshot)ni saqlab qo'ying — keyingi bosqichda yuklaysiz.
      </div>

      <div class="pg-bottom-actions">
        <button type="button" class="pill pg-btn-back" id="pgStep2BackBtn" onclick="PaymentGateView.goToStep(1)">
          ← Orqaga
        </button>
        <button type="button" class="pill on pg-btn-next" id="pgStep2NextBtn" onclick="PaymentGateView.goToStep(3)">
          To'lov qildim, davom etish →
        </button>
      </div>
    `;
  },

  renderStep3() {
    const cur = this.state.currency;
    const fee = this.state.fees?.[cur] || { amount: cur === 'KGS' ? 150 : 20000, formatted: cur === 'KGS' ? '150 KGS' : "20 000 so'm" };
    const hasPreview = Boolean(this.state.receiptPreviewUrl);

    return `
      <div class="pg-heading-block">
        <h1>Nickname, klub va chekni yuboring</h1>
        <p>Turnir ligasini, bo'sh klubni tanlang, nickname kiriting va to'lov cheki rasmini yuklang.</p>
      </div>

      ${this.state.paymentStatus === 'rejected' && this.state.rejectReason ? `
        <div class="pg-alert-danger" id="pgRejectedAlert">
          <strong>Oldingi to'lov rad etilgan</strong>
          <p>${this.escape(this.state.rejectReason)}</p>
        </div>
      ` : ''}

      <div class="pg-summary-chip">
        <span>Tanlangan to'lov: <b>${this.escape(fee.formatted || this.formatAmount(fee.amount, cur))}</b> (${this.escape(cur)})</span>
        <button type="button" class="pg-inline-link" onclick="PaymentGateView.goToStep(2)">O'zgartirish</button>
      </div>

      <form id="pgSubmitForm" class="pg-form-card" onsubmit="PaymentGateView.submitPayment(event)">
        <div class="form-group">
          <label class="form-label">Ligani tanlang:</label>
          <div class="reg-league-pills" id="pgLeaguePills">
            ${['A', 'B', 'C', 'D'].map(code => `
              <button
                type="button"
                class="reg-div-pill ${code === this.state.leagueCode ? 'active' : ''}"
                data-div="${code}"
                onclick="PaymentGateView.selectStep3League('${code}')"
              >${code} Liga</button>
            `).join('')}
          </div>
        </div>

        <div class="form-group">
          <label class="form-label" for="pgNicknameInput">O'yinchi Nickname (2–24 belgi)</label>
          <input
            type="text"
            id="pgNicknameInput"
            class="form-control"
            placeholder="Masalan: Shox_eF"
            value="${this.escape(this.state.nickname)}"
            minlength="2"
            maxlength="24"
            required
            autocomplete="off"
            oninput="PaymentGateView.state.nickname = this.value"
          />
        </div>

        <div class="form-group">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <label class="form-label" style="margin:0;">Klubni tanlang (${(this.state.clubs || []).length || 98} klub):</label>
            <span id="pgSelectedClubBadge" style="font-size:11.5px;color:var(--cyan);font-weight:700;">${this.escape(this.getSelectedClubName())}</span>
          </div>
          <input
            type="search"
            id="pgClubSearch"
            class="form-control"
            placeholder="Klub nomini yozing..."
            value="${this.escape(this.state.clubSearch)}"
            style="margin-bottom:8px;padding:8px 11px;font-size:13px;"
            oninput="PaymentGateView.onStep3ClubSearch(this.value)"
          />
          <div class="club-filter-chips" id="pgClubFilterChips">
            <button type="button" class="club-filter-chip ${this.state.clubFilter === 'ALL' ? 'active' : ''}" data-filter="ALL" onclick="PaymentGateView.setStep3ClubFilter('ALL')">Barchasi (${(this.state.clubs || []).length || 98})</button>
            ${this.state.categoriesList.map(cat => `
              <button type="button" class="club-filter-chip ${this.state.clubFilter === cat ? 'active' : ''}" data-filter="${this.escape(cat)}" onclick="PaymentGateView.setStep3ClubFilter(this.getAttribute('data-filter'))">${this.escape(cat)}</button>
            `).join('')}
          </div>
          <div class="club-picker-grid" id="pgClubGrid">
            ${this.renderStep3ClubsHtml()}
          </div>
        </div>

        <div class="form-group" style="margin-bottom: 4px;">
          <label class="form-label">To'lov cheki rasmi (Majburiy, max 5 MB)</label>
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
              <div class="pg-upload-title">Chek rasmini tanlang</div>
              <div class="pg-upload-sub">JPG, PNG yoki WebP • 5 MB gacha</div>
            </div>
            <img
              id="pgReceiptPreview"
              class="pg-receipt-preview"
              src="${hasPreview ? this.escape(this.state.receiptPreviewUrl) : ''}"
              style="${hasPreview ? 'display: block;' : 'display: none;'}"
              alt="Chek rasmi ko'rinishi"
            />
            <div id="pgChangeReceiptHint" class="pg-change-hint" style="${hasPreview ? 'display: block;' : 'display: none;'}">
              Boshqa rasm tanlash uchun bosing
            </div>
          </div>
        </div>

        <div class="pg-bottom-actions" style="margin-top: 16px;">
          <button type="button" class="pill pg-btn-back" id="pgStep3BackBtn" onclick="PaymentGateView.goToStep(2)">
            ← Orqaga
          </button>
          <button type="submit" class="pill on pg-btn-next" id="pgSubmitBtn" ${this.state.submitting ? 'disabled' : ''}>
            ${this.state.submitting ? 'Yuborilmoqda...' : 'Chekni yuborish'}
          </button>
        </div>
      </form>

      <div style="text-align: center; margin-top: 12px;">
        <button type="button" class="pg-text-link" onclick="PaymentGateView.selectSpectatorRole()">
          Hozircha jadvalni tomosha qilib turish
        </button>
      </div>
    `;
  },

  renderPendingScreen(leagueName, seasonName) {
    const p = this.state.payment || {};
    const amountTxt = this.formatAmount(p.amount, p.currency);
    const safeUrl = (p.receipt_url && (String(p.receipt_url).startsWith('/uploads/') || String(p.receipt_url).startsWith('/api/media/'))) ? p.receipt_url : '';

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

        <span class="pg-badge pg-badge-warn">TEKSHIRUVDA</span>
        <h2>To'lov tekshiruvda</h2>
        <p class="pg-pending-desc">
          Admin tasdiqlashi kutilmoqda. Tasdiqlanishi bilan siz avtomatik turnir jadvaliga qo'shilasiz va Telegram bot orqali xabar olasiz.
        </p>

        <div class="pg-pending-summary">
          <div>
            <small>NICKNAME</small>
            <strong>${this.escape(p.nickname || this.state.nickname || '—')}</strong>
          </div>
          <div style="text-align: right;">
            <small>SUMMA</small>
            <strong class="pg-amount-highlight">${this.escape(amountTxt)}</strong>
          </div>
        </div>

        ${safeUrl ? `
          <div class="pg-pending-receipt-wrap">
            <img
              src="${this.escape(safeUrl)}"
              alt="Yuborilgan to'lov cheki"
              class="pg-pending-receipt-img"
              data-url="${this.escape(safeUrl)}"
              data-title="Yuborilgan to'lov cheki"
              onclick="ProfileView.openScreenshotFromBtn(this)"
            />
          </div>
        ` : ''}

        <div class="pg-pending-actions">
          <button type="button" class="pill on" id="pgPendingWatchBtn" style="width: 100%;" onclick="PaymentGateView.selectSpectatorRole()">
            Kutib turguncha jadvalni tomosha qilish
          </button>
          <button type="button" class="pill" id="pgRefreshStatusBtn" style="width: 100%;" onclick="PaymentGateView.refreshStatus()">
            Holatni tekshirish
          </button>
        </div>
      </div>
    `;
  },

  selectPlayRole() {
    if (this.state.league && this.state.league.registration_open === false) {
      UI.toast("Hozircha ro'yxatdan o'tish admin tomonidan yopilgan.", 'warning');
      return;
    }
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
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.state.step = stepNum;
    this.renderCurrentScreen();
    if (stepNum === 3) {
      this.loadStep3Clubs();
    }
    const content = document.getElementById('mainContent');
    if (content) content.scrollTop = 0;
  },

  getSelectedClubName() {
    const c = (this.state.clubs || []).find(item => item.id === this.state.selectedClubId);
    return c ? c.name : 'Tanlanmagan';
  },

  async selectStep3League(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.state.leagueCode = code;
    this.state.selectedClubId = null;
    document.querySelectorAll('#pgLeaguePills .reg-div-pill').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-div') === code);
    });
    const badge = document.getElementById('pgSelectedClubBadge');
    if (badge) badge.textContent = 'Tanlanmagan';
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
      if (allChip) allChip.textContent = `Barchasi (${this.state.clubs.length})`;
      if (grid) grid.innerHTML = this.renderStep3ClubsHtml();
      const badge = document.getElementById('pgSelectedClubBadge');
      if (badge) badge.textContent = this.getSelectedClubName();
    } catch (err) {
      if (grid) grid.innerHTML = `<div style="grid-column:1/-1;color:var(--loss);font-size:12px;padding:10px;">Klublarni yuklab bo'lmadi</div>`;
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
      return `<div style="grid-column:1/-1;text-align:center;padding:14px;color:var(--text-secondary);font-size:12px;">Mos klub topilmadi.</div>`;
    }
    return list.map(c => {
      const isSelected = this.state.selectedClubId === c.id && !c.is_taken;
      const cls = c.is_taken ? 'is-taken' : (isSelected ? 'is-selected' : '');
      const bandLabel = c.taken_in_league ? `BAND (${c.taken_in_league} Liga)` : 'BAND';
      return `
        <button type="button" class="club-pick-card ${cls}" id="pgClubCard_${this.escape(c.id)}" onclick="PaymentGateView.onClickStep3Club('${this.escape(c.id)}')">
          ${UI.clubLogoHtml(c.logo, c.name, c.color, 28, c.shortName)}
          <div class="club-pick-meta">
            <strong>${this.escape(c.name)}</strong>
            ${c.is_taken ? `<span class="club-taken-badge">${this.escape(bandLabel)} • ${this.escape(c.taken_by_name || 'Band')}</span>` : `<small>${this.escape(c.city || c.league)}</small>`}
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
      const leagueTag = club.taken_in_league ? ` (${club.taken_in_league} Liga)` : '';
      UI.toast(`Bu klub band${leagueTag}! Uni ${club.taken_by_name || 'boshqa o‘yinchi'} tanlagan — boshqa klub tanlang.`, 'error', 3800);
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
      UI.toast('Karta raqami topilmadi.', 'warning');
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
      copied ? `Karta raqami nusxalandi: ${cardNumber}` : `Karta raqamini qo'lda ko'chiring: ${cardNumber}`,
      copied ? 'success' : 'info'
    );
  },

  onReceiptFileSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;

    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (!allowed.includes((file.type || '').toLowerCase())) {
      UI.toast('Faqat JPG, PNG yoki WebP rasm fayllari qabul qilinadi.', 'error');
      event.target.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      UI.toast("Chek rasmi hajmi 5 MB dan kichik bo'lishi kerak.", 'error');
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
      UI.toast("Nickname 2 dan 24 tagacha belgidan iborat bo'lishi kerak.", 'warning');
      return;
    }

    if (!this.state.selectedClubId) {
      UI.toast("Iltimos, bo'sh klub tanlang.", 'warning');
      return;
    }

    if (!this.state.receiptFile) {
      UI.toast("Iltimos, avval to'lov cheki rasmini tanlang.", 'warning');
      return;
    }

    this.state.submitting = true;
    const btn = document.getElementById('pgSubmitBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Yuborilmoqda...';
    }

    try {
      const formData = new FormData();
      formData.append('nickname', nickname);
      formData.append('currency', this.state.currency);
      formData.append('league_code', this.state.leagueCode || 'A');
      formData.append('club_id', this.state.selectedClubId);
      formData.append('receipt', this.state.receiptFile);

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

      UI.toast(res.message || "Chek yuborildi! Admin tasdiqlashi kutilmoqda.", 'success', 4200);
      this.renderCurrentScreen();
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      UI.toast(err.message || 'Chekni yuborishda xatolik yuz berdi.', 'error', 4200);
      if (err.status === 409) {
        this.state.selectedClubId = null;
        await this.loadStep3Clubs();
      }
    } finally {
      this.state.submitting = false;
      const submitBtn = document.getElementById('pgSubmitBtn');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Chekni yuborish';
      }
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.PaymentGateView = PaymentGateView;
