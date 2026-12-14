/**
 * 2-Qadamli To'liq Ro'yxatdan O'tish Ekrani (1-Variant)
 * - Nickname inputi yo'q: Telegram @username / ID avtomatik aniqlanadi
 * - 1 / 2-Qadam: Telegram tasdiqlash kartasi + 2x2 Liga kartalari (A, B, C, D)
 * - 2 / 2-Qadam: 3 ustunli 40x40px katta klub logolari + qidiruv + BAND shake/Toast + sticky CTA
 */
const RegisterModal = {
  state: {
    step: 1, // 1 | 2
    leagueCode: 'A',
    divisions: [
      { code: 'A', name: 'A Liga', active_count: 0, participant_limit: 14 },
      { code: 'B', name: 'B Liga', active_count: 0, participant_limit: 10 },
      { code: 'C', name: 'C Liga', active_count: 0, participant_limit: 10 },
      { code: 'D', name: 'D Liga', active_count: 0, participant_limit: 10 }
    ],
    clubFilter: 'ALL',
    clubSearch: '',
    selectedClubId: null,
    clubs: [],
    loadingClubs: false,
    submitting: false,
    categoriesList: [
      "O'zbekiston", 'Angliya', 'Ispaniya', 'Italiya', 'Germaniya',
      'Fransiya', 'Portugaliya/NL', 'Turkiya', 'Saudiya', 'Amerika', 'Boshqa'
    ]
  },

  async show(initialLeagueCode = null) {
    this.closeImmediate();
    this.state.step = 1;
    this.state.leagueCode = (initialLeagueCode && ['A', 'B', 'C', 'D'].includes(initialLeagueCode))
      ? initialLeagueCode
      : (window.App?.activeLeagueCode || 'A');
    this.state.clubFilter = 'ALL';
    this.state.clubSearch = '';
    this.state.selectedClubId = null;
    this.state.submitting = false;

    document.body.insertAdjacentHTML('beforeend', `
      <div class="reg-wizard-overlay" id="registerModal" role="dialog" aria-modal="true" aria-label="Ro'yxatdan o'tish">
        <div class="reg-wizard-shell" id="regWizardShell"></div>
      </div>
    `);

    this.renderCurrentStep();
    await this.loadDivisions();
  },

  async loadDivisions() {
    try {
      const [res, wl] = await Promise.all([
        API.getLeagues().catch(() => null),
        API.getWaitlistStatus().catch(() => null)
      ]);
      if (res && Array.isArray(res.leagues) && res.leagues.length > 0) {
        this.state.divisions = res.leagues;
      }
      this.state.waitlistState = wl || null;
      if (this.state.step === 1) {
        this.renderCurrentStep();
      }
    } catch (err) {
      // Keep default division counts if offline
    }
  },

  async loadClubsForLeague() {
    this.state.loadingClubs = true;
    this.renderClubGrid();
    try {
      const res = await API.getLeagueClubs(this.state.leagueCode);
      this.state.clubs = res.clubs || [];
      if (Array.isArray(res.categoriesList) && res.categoriesList.length > 0) {
        this.state.categoriesList = res.categoriesList;
      }
      const allChip = document.querySelector('#regClubFilterChips [data-filter="ALL"]');
      if (allChip) allChip.textContent = `Barchasi (${this.state.clubs.length})`;
    } catch (err) {
      UI.toast(err.message || "Klublarni yuklab bo'lmadi", 'error');
    } finally {
      this.state.loadingClubs = false;
      this.renderClubGrid();
      this.updateStep2Footer();
    }
  },

  getTelegramIdentity() {
    const user = window.TelegramService?.getUser() || {};
    const cleanUsername = user.username ? String(user.username).trim().replace(/^@+/, '') : '';
    const firstName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
    const idStr = user.id ? String(user.id) : '';
    const initialSource = firstName || cleanUsername || 'T';
    const initial = initialSource.charAt(0).toUpperCase();

    return {
      hasUsername: Boolean(cleanUsername),
      username: cleanUsername,
      firstName,
      id: idStr,
      initial,
      displayHandle: cleanUsername ? `@${cleanUsername}` : (firstName || (idStr ? `ID_${idStr}` : 'Telegram'))
    };
  },

  renderCurrentStep() {
    const shell = document.getElementById('regWizardShell');
    if (!shell) return;
    if (this.state.step === 1) {
      shell.innerHTML = this.renderStep1Html();
    } else {
      shell.innerHTML = this.renderStep2Html();
      this.renderClubGrid();
      this.updateStep2Footer();
    }
  },

  // =========================================================================
  // STEP 1 / 2: TELEGRAM AUTO-IDENTITY + 2x2 LIGA KARTALARI
  // =========================================================================
  renderStep1Html() {
    const tg = this.getTelegramIdentity();
    const selectedCode = this.state.leagueCode || 'A';

    const divCardsHtml = ['A', 'B', 'C', 'D'].map(code => {
      const d = (this.state.divisions || []).find(x => x.code === code) || {
        code,
        name: `${code} Liga`,
        active_count: 0,
        participant_limit: code === 'A' ? 14 : 10
      };
      const active = Number(d.active_count) || 0;
      const limit = Number(d.participant_limit) || (code === 'A' ? 14 : 10);
      const freeSlots = Math.max(0, limit - active);
      const isSelected = selectedCode === code;
      const isFull = freeSlots === 0;

      return `
        <button
          type="button"
          class="reg-div-card ${isSelected ? 'selected' : ''}"
          id="regDivCard_${code}"
          data-div-code="${code}"
          onclick="RegisterModal.selectDivision('${code}')"
        >
          <div class="reg-div-card-top">
            <span class="reg-div-letter">${code}</span>
            <span class="reg-div-count">${active}/${limit}</span>
          </div>
          <strong class="reg-div-title">${code} Liga</strong>
          <span class="reg-div-slots ${isFull ? 'is-full' : ''}">
            ${isFull ? (window.I18n ? I18n.t('ui.register.leagueFull', {}, "Joy to'lgan") : "Joy to'lgan") : (window.I18n ? I18n.t('ui.register.freeSlots', { count: freeSlots }, `${freeSlots} ta bo‘sh o‘rin`) : `${freeSlots} ta bo‘sh o‘rin`)}
          </span>
        </button>
      `;
    }).join('');

    const allDivsFull = (this.state.divisions || []).length > 0 && (this.state.divisions || []).every(d => {
      const lim = Number(d.participant_limit) || (d.code === 'A' ? 14 : 10);
      const act = Number(d.active_count) || 0;
      return act >= lim || d.registration_open === false;
    });
    const wl = this.state.waitlistState;
    const wlCount = Number(wl?.count) || 0;
    const wlLimit = Number(wl?.limit) || 50;
    const wlPos = wl?.myEntry?.position || null;
    const tr = (k, f, v) => (window.I18n ? I18n.t(k, v || {}, f) : f);

    return `
      <div class="reg-wiz-header">
        <div class="reg-wiz-head-row">
          <button type="button" class="reg-wiz-icon-btn" onclick="RegisterModal.close()" aria-label="Yopish">${UI.icon('x', 16)}</button>
          <span class="reg-wiz-step-pill">1 / 2-Qadam • Liga</span>
        </div>
        <div class="reg-wiz-progress"><span style="width: 50%;"></span></div>
      </div>

      <div class="reg-wiz-body">
        ${!tg.hasUsername ? `
          <div class="reg-no-username-banner" id="regNoUsernameBanner" role="alert">
            <span class="reg-no-username-icon">${UI.icon('alert-triangle', 16)}</span>
            <div class="reg-no-username-text">
              <strong>Sizda Telegram @username yo'q.</strong>
              <span>Raqiblar sizni topa olishi uchun Telegram Sozlamalaridan @username qo'ying.</span>
            </div>
          </div>
        ` : ''}

        <!-- Auto-detected Telegram Identity Card -->
        <div class="reg-tg-card" id="regTgAutoCard">
          <div class="reg-tg-card-top">
            <span class="reg-tg-check" style="display:inline-flex;align-items:center;gap:5px;">${UI.icon('check-circle', 14)} <span>Telegram avtomatik aniqlandi</span></span>
            <span class="reg-tg-ready-badge ${tg.hasUsername ? '' : 'is-warn'}">${tg.hasUsername ? 'Lichka tayyor' : '@username yo‘q'}</span>
          </div>

          <div class="reg-tg-user-row">
            <div class="reg-tg-avatar" aria-hidden="true">${this.escape(tg.initial)}</div>
            <div class="reg-tg-user-meta">
              ${tg.hasUsername ? `
                <strong>@${this.escape(tg.username)}${tg.firstName ? ` • ${this.escape(tg.firstName)}` : ''}</strong>
                <small>Jadvalda <b>@${this.escape(tg.username)}</b> ko'rinadi va lichkangiz avtomatik ulanadi.</small>
              ` : `
                <strong>${this.escape(tg.firstName || 'Telegram foydalanuvchi')} ${tg.id ? `• ID: ${this.escape(tg.id)}` : ''}</strong>
                <div class="reg-tg-warn-note">
                  Username yo'q — o'yinchilar sizga bot orqali chaqiruv yuborishadi. Keyinchalik @username qo'ysangiz avtomatik yangilanadi.
                </div>
              `}
            </div>
          </div>
        </div>

        <div class="reg-wiz-section-head">
          <h2>${this.escape(tr('ui.register.chooseLeague', 'Ligani tanlang'))}</h2>
          <p>${this.escape(tr('ui.register.chooseLeagueSub', "O'zingiz ishtirok etmoqchi bo'lgan divizionni tanlang"))}</p>
        </div>

        ${allDivsFull ? `
          <div class="waitlist-reg-banner" id="regWaitlistBanner">
            <div style="flex:1;min-width:0;">
              <strong>${this.escape(tr('ui.waitlist.title', 'Kutuv zali'))} • ${wlCount} / ${wlLimit}</strong>
              <small>${this.escape(wlPos ? tr('ui.waitlist.yourPosition', `Sizning navbatingiz: #${wlPos}`, { pos: wlPos }) : tr('ui.waitlist.desc', "Barcha ligalar to'lgan. Navbatga yoziling!"))}</small>
            </div>
            <button type="button" class="pill on" style="padding:8px 13px;font-size:12px;min-height:36px;" onclick="RegisterModal.close(); if(window.WaitingRoomView) WaitingRoomView.openModal();">
              ${this.escape(wlPos ? `#${wlPos}` : tr('ui.waitlist.joinBtn', 'Navbatga yozilish'))}
            </button>
          </div>
        ` : ''}

        <!-- 2x2 Division Grid -->
        <div class="reg-div-grid-2x2" id="regDivGrid">
          ${divCardsHtml}
        </div>
      </div>

      <div class="reg-wiz-footer">
        ${allDivsFull ? `
          <button
            type="button"
            class="pill on reg-wiz-cta"
            id="regOpenWaitlistCta"
            onclick="RegisterModal.close(); if(window.WaitingRoomView) WaitingRoomView.openModal();"
          >
            ${UI.icon('users', 16)}
            <span>${this.escape(wlPos ? tr('ui.waitlist.yourPosition', `Sizning navbatingiz: #${wlPos}`, { pos: wlPos }) : tr('ui.register.allFullOpenWaitlist', "Barcha ligalar to'lgan — Kutuv zaliga yozilish"))}</span>
          </button>
        ` : `
          <button
            type="button"
            class="pill on reg-wiz-cta"
            id="regStep1NextBtn"
            onclick="RegisterModal.goToStep2()"
          >
            <span>${this.escape(tr('ui.register.chooseClubBtn', `${selectedCode} Ligada klub tanlash`, { code: selectedCode }))}</span>
            ${UI.icon('arrow-right', 15)}
          </button>
        `}
      </div>
    `;
  },

  selectDivision(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.state.leagueCode = code;
    this.state.selectedClubId = null;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    document.querySelectorAll('#regDivGrid .reg-div-card').forEach(btn => {
      btn.classList.toggle('selected', btn.getAttribute('data-div-code') === code);
    });
    const nextBtn = document.getElementById('regStep1NextBtn');
    if (nextBtn) {
      nextBtn.innerHTML = `<span>${code} Ligada klub tanlash</span> ${UI.icon('arrow-right', 15)}`;
    }
  },

  async goToStep2() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.state.step = 2;
    this.state.clubFilter = 'ALL';
    this.state.clubSearch = '';
    this.state.selectedClubId = null;
    this.renderCurrentStep();
    await this.loadClubsForLeague();
  },

  goToStep1() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.state.step = 1;
    this.state.selectedClubId = null;
    this.renderCurrentStep();
  },

  // =========================================================================
  // STEP 2 / 2: 3-USTUNLI KATTA LOGOLAR (32 TOP-5 KLUB) + STICKY CTA
  // =========================================================================
  renderStep2Html() {
    const code = this.state.leagueCode || 'A';

    return `
      <div class="reg-wiz-header">
        <div class="reg-wiz-head-row">
          <button type="button" class="reg-wiz-back-btn" id="regStep2BackBtn" onclick="RegisterModal.goToStep1()" style="display:inline-flex;align-items:center;gap:5px;">
            ${UI.icon('arrow-left', 14)}
            <span>${this.escape(code)} Liga</span>
          </button>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="reg-wiz-step-pill">2 / 2-Qadam • Klub</span>
            <button type="button" class="reg-wiz-icon-btn" onclick="RegisterModal.close()" aria-label="Yopish">${UI.icon('x', 16)}</button>
          </div>
        </div>
        <div class="reg-wiz-progress"><span style="width: 100%;"></span></div>
      </div>

      <div class="reg-wiz-body reg-wiz-body-clubs">
        <div class="reg-club-search-wrap">
          <input
            type="search"
            id="regClubSearch"
            class="form-control reg-club-search-input"
            placeholder="Klub nomini yozing..."
            value="${this.escape(this.state.clubSearch)}"
            autocomplete="off"
            oninput="RegisterModal.onClubSearch(this.value)"
          />
        </div>

        <div class="club-filter-chips" id="regClubFilterChips">
          <button type="button" class="club-filter-chip ${this.state.clubFilter === 'ALL' ? 'active' : ''}" data-filter="ALL" onclick="RegisterModal.setFilter('ALL')">
            Barchasi (${(this.state.clubs || []).length || 98})
          </button>
          ${this.state.categoriesList.map(cat => `
            <button type="button" class="club-filter-chip ${this.state.clubFilter === cat ? 'active' : ''}" data-filter="${this.escape(cat)}" onclick="RegisterModal.setFilter(this.getAttribute('data-filter'))">
              ${this.escape(cat)}
            </button>
          `).join('')}
        </div>

        <div class="reg-club-grid-3col" id="regClubGrid">
          <div style="grid-column: 1 / -1; padding: 32px 12px; text-align: center;">
            <div class="spinner"></div>
          </div>
        </div>
      </div>

      <div class="reg-wiz-footer">
        <button
          type="button"
          class="pill on reg-wiz-cta"
          id="regSubmitBtn"
          disabled
          onclick="RegisterModal.submitRegistration()"
        >
          Klubni tanlang
        </button>
      </div>
    `;
  },

  setFilter(leagueFilter) {
    this.state.clubFilter = leagueFilter;
    document.querySelectorAll('#regClubFilterChips .club-filter-chip').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-filter') === leagueFilter);
    });
    this.renderClubGrid();
  },

  onClubSearch(val) {
    this.state.clubSearch = String(val || '').trim().toLowerCase();
    this.renderClubGrid();
  },

  renderClubGrid() {
    const grid = document.getElementById('regClubGrid');
    if (!grid) return;

    if (this.state.loadingClubs && (!this.state.clubs || this.state.clubs.length === 0)) {
      grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 32px 12px; text-align: center;"><div class="spinner"></div></div>`;
      return;
    }

    const filter = this.state.clubFilter;
    const q = this.state.clubSearch;
    const list = (this.state.clubs || []).filter(c => {
      if (filter !== 'ALL' && (c.category || 'Boshqa') !== filter) return false;
      if (q && !UI.matchesClubSearch(c, q)) return false;
      return true;
    });

    if (list.length === 0) {
      grid.innerHTML = `<div style="grid-column: 1 / -1; text-align:center; padding:28px 12px; color:var(--text-secondary); font-size:13px;">Mos klub topilmadi.</div>`;
      return;
    }

    grid.innerHTML = list.map(c => {
      const isSelected = this.state.selectedClubId === c.id && !c.is_taken;
      const cls = c.is_taken ? 'is-taken' : (isSelected ? 'is-selected' : '');
      const bandLabel = c.taken_in_league ? `BAND (${c.taken_in_league} Liga)` : 'BAND';
      return `
        <button
          type="button"
          class="reg-club-tile ${cls}"
          id="clubCard_${this.escape(c.id)}"
          data-club-id="${this.escape(c.id)}"
          onclick="RegisterModal.onClickClub('${this.escape(c.id)}')"
        >
          ${c.is_taken ? `<span class="reg-club-band-badge">${this.escape(bandLabel)}</span>` : ''}
          ${isSelected ? `<span class="reg-club-check-badge">${UI.icon('check', 11)}</span>` : ''}
          <div class="reg-club-logo-box">
            ${UI.clubLogoHtml(c.logo, c.name, c.color, 40, c.shortName)}
          </div>
          <span class="reg-club-tile-name">${this.escape(c.name)}</span>
          ${c.is_taken && c.taken_by_name
            ? `<small class="reg-club-tile-owner">${this.escape(c.taken_by_name)}</small>`
            : (c.city ? `<small class="reg-club-tile-city">${this.escape(c.city)}</small>` : '')}
        </button>
      `;
    }).join('');
  },

  onClickClub(clubId) {
    const club = (this.state.clubs || []).find(c => c.id === clubId);
    if (!club) return;

    if (club.is_taken) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      const cardEl = document.getElementById(`clubCard_${clubId}`);
      if (cardEl) {
        cardEl.classList.remove('club-shake');
        void cardEl.offsetWidth;
        cardEl.classList.add('club-shake');
      }
      const leagueTag = club.taken_in_league ? ` (${club.taken_in_league} Liga)` : '';
      UI.toast(`Bu klub band${leagueTag}! Uni ${club.taken_by_name || 'boshqa o‘yinchi'} tanlagan.`, 'error', 3600);
      return;
    }

    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.state.selectedClubId = club.id;
    this.renderClubGrid();
    this.updateStep2Footer();
  },

  updateStep2Footer() {
    const btn = document.getElementById('regSubmitBtn');
    if (!btn) return;
    const club = (this.state.clubs || []).find(c => c.id === this.state.selectedClubId && !c.is_taken);
    if (!club) {
      btn.disabled = true;
      btn.textContent = 'Klubni tanlang';
    } else if (this.state.submitting) {
      btn.disabled = true;
      btn.textContent = "Qo'shilmoqda...";
    } else {
      btn.disabled = false;
      btn.textContent = `${club.name} bilan qo'shilish`;
    }
  },

  async submitRegistration() {
    if (this.state.submitting || !this.state.selectedClubId) return;
    this.state.submitting = true;
    this.updateStep2Footer();

    try {
      const res = await API.register({
        league_code: this.state.leagueCode,
        club_id: this.state.selectedClubId
      });

      try { window.TelegramService?.haptic('success'); } catch (e) {}

      if (window.App) {
        App.setActiveLeague(this.state.leagueCode);
        if (res.participant) {
          App.currentUser = res.participant;
          try { localStorage.setItem('efootball_current_user', JSON.stringify(res.participant)); } catch (err) {}
          App.renderHeaderUser();
        }
      }

      this.close();

      if (window.App) {
        await App.checkUserRegistration();
        App.navigateTo('standings');
      }

      UI.toast(res.message || "Muvaffaqiyatli ro'yxatdan o'tdingiz!", 'success', 4200);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      this.state.submitting = false;

      if (err.status === 409) {
        UI.toast(err.message || "Bu klub band! Boshqa klub tanlang.", 'error', 4000);
        this.state.selectedClubId = null;
        await this.loadClubsForLeague();
      } else {
        UI.toast(err.message || "Ro'yxatdan o'tishda xatolik yuz berdi", 'error', 4000);
        this.updateStep2Footer();
      }
    }
  },

  closeImmediate() {
    const m = document.getElementById('registerModal');
    if (m) m.remove();
  },

  close() {
    const m = document.getElementById('registerModal');
    if (m) {
      m.classList.add('closing');
      setTimeout(() => m.remove(), 180);
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.RegisterModal = RegisterModal;
