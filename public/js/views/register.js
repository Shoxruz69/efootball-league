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
    vacantSlots: [],
    claimState: null,
    premiere: null,
    serverOffsetMs: 0,
    categoriesList: [
      "O'zbekiston", 'Angliya', 'Ispaniya', 'Italiya', 'Germaniya',
      'Fransiya', 'Portugaliya/NL', 'Turkiya', 'Saudiya', 'Amerika', 'Boshqa'
    ]
  },

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  fmtLeague(code) {
    return window.I18n?.formatLeague ? I18n.formatLeague(code) : `${code} Liga`;
  },

  fmtRound(round) {
    return window.I18n?.formatRound ? I18n.formatRound(round) : `${round}-tur`;
  },

  locCat(cat) {
    return window.I18n?.localizeCategory ? I18n.localizeCategory(cat) : cat;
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
      <div class="reg-wizard-overlay" id="registerModal" role="dialog" aria-modal="true" aria-label="${this.escape(this.tr('ui.profile.registerBtn', "Ro'yxatdan o'tish"))}">
        <div class="reg-wizard-shell" id="regWizardShell"></div>
      </div>
    `);

    this.renderCurrentStep();
    await this.loadDivisions();
  },

  _premiereTimer: null,
  _unlockingPremiere: false,

  clearPremiereTimer() {
    if (this._premiereTimer) {
      clearInterval(this._premiereTimer);
      this._premiereTimer = null;
    }
  },

  async loadDivisions(forceRefresh = false) {
    try {
      const opts = forceRefresh ? { forceRefresh: true } : {};
      const [res, wl, vs, pr] = await Promise.all([
        API.getLeagues(opts).catch(() => null),
        API.getWaitlistStatus(opts).catch(() => null),
        API.getVacantSlots().catch(() => null),
        window.API?.getPremiereStatus ? API.getPremiereStatus(opts).catch(() => null) : Promise.resolve(null)
      ]);
      if (res && Array.isArray(res.leagues) && res.leagues.length > 0) {
        this.state.divisions = res.leagues;
        const curDiv = res.leagues.find(d => d.code === this.state.leagueCode);
        if (curDiv && (curDiv.status === 'completed' || curDiv.is_completed)) {
          const firstOpen = res.leagues.find(d => d.status !== 'completed' && !d.is_completed);
          if (firstOpen) this.state.leagueCode = firstOpen.code;
        }
      }
      this.state.waitlistState = wl || null;
      this.state.vacantSlots = (vs && Array.isArray(vs.slots)) ? vs.slots : [];
      this.state.premiere = pr || null;
      if (pr && Number.isFinite(Number(pr.serverNowMs))) {
        this.state.serverOffsetMs = Number(pr.serverNowMs) - Date.now();
      } else {
        this.state.serverOffsetMs = 0;
      }
      if (this.state.step === 1) {
        this.renderCurrentStep();
      }
    } catch (err) {
      // Keep default division counts if offline
    }
  },

  startPremiereCountdown() {
    this.clearPremiereTimer();
    const pr = this.state.premiere;
    if (!pr || !pr.enabled || pr.canRegister) return;
    const targetMs = (pr.phase === 'countdown' && (pr.isVip || pr.isReigningChampion) && Number.isFinite(Number(pr.vipOpenMs)))
      ? Number(pr.vipOpenMs)
      : Number(pr.publicOpenMs);
    if (!Number.isFinite(targetMs)) return;

    const tick = () => {
      const now = Date.now() + (this.state.serverOffsetMs || 0);
      const diff = Math.max(0, targetMs - now);
      const totalSec = Math.floor(diff / 1000);
      const pad = (n) => String(n).padStart(2, '0');
      const dEl = document.getElementById('regCdDays');
      const hEl = document.getElementById('regCdHours');
      const mEl = document.getElementById('regCdMins');
      const sEl = document.getElementById('regCdSecs');
      if (dEl) dEl.textContent = pad(Math.floor(totalSec / 86400));
      if (hEl) hEl.textContent = pad(Math.floor((totalSec % 86400) / 3600));
      if (mEl) mEl.textContent = pad(Math.floor((totalSec % 3600) / 60));
      if (sEl) sEl.textContent = pad(totalSec % 60);

      if (diff <= 0 && !this._unlockingPremiere) {
        this._unlockingPremiere = true;
        this.clearPremiereTimer();
        try { window.API?.invalidateCache('/api/premiere'); } catch (e) {}
        this.loadDivisions(true).finally(() => {
          this._unlockingPremiere = false;
        });
      }
    };

    tick();
    this._premiereTimer = setInterval(tick, 1000);
  },

  renderVacantSlotsBlockHtml(slots, compact = false) {
    if (!Array.isArray(slots) || slots.length === 0) return '';
    const emptySlotLbl = this.tr('ui.register.vacantEmptySlot', "Bo'sh o'rin");
    return `
      <div class="vacant-slots-box ${compact ? 'is-compact' : ''}" id="vacantSlotsBlock">
        <div class="vacant-slots-head">
          <span class="vacant-slots-head-icon">${UI.icon('flame', 16)}</span>
          <div>
            <strong>${this.escape(this.tr('ui.register.vacantTitle', "Bo'shagan o'rinlar (Darhol o'ynash)"))}</strong>
            <small>${this.escape(this.tr('ui.register.vacantSub', "Joriy turdan darhol kirib davom ettiring — kirishda klubni 1 marta o'zgartirish mumkin"))}</small>
          </div>
        </div>
        <div class="vacant-slots-list">
          ${slots.map(v => {
      const statsParts = [
        this.tr('ui.register.vacantStatsPoints', `${Number(v.points) || 0} ochko`, { n: Number(v.points) || 0 }),
        this.tr('ui.register.vacantStatsLosses', `${Number(v.lost) || 0} mag'lubiyat`, { n: Number(v.lost) || 0 })
      ];
      if (Number(v.tech_losses) > 0) statsParts.push(this.tr('ui.register.vacantStatsTech', `${v.tech_losses} texnik`, { n: v.tech_losses }));
      statsParts.push(this.tr('ui.register.vacantStatsRemaining', `${Number(v.remainingMatches) || 0} ta o'yin qolgan`, { n: Number(v.remainingMatches) || 0 }));
      return `
              <div class="vacant-slot-card">
                <div class="vacant-slot-left">
                  ${UI.clubLogoHtml(v.club_logo, v.club_name || emptySlotLbl, v.club_badge_color, 34, v.club_short)}
                  <div class="vacant-slot-meta">
                    <div class="vacant-slot-title-row">
                      <span class="vacant-league-pill">${this.escape(this.fmtLeague(v.leagueCode))} • ${this.escape(this.fmtRound(v.currentRound || 1))}</span>
                      <strong>${this.escape(v.club_name || emptySlotLbl)}</strong>
                    </div>
                    <small>${this.escape(statsParts.join(' · '))}</small>
                  </div>
                </div>
                <button
                  type="button"
                  class="pill on vacant-claim-btn"
                  onclick="RegisterModal.openClaimVacantModal(${v.slotId})"
                >
                  ${this.escape(this.tr('ui.register.vacantClaimBtn', 'Slotni egallash'))}
                </button>
              </div>
            `;
    }).join('')}
        </div>
      </div>
    `;
  },

  async openClaimVacantModal(slotId, cachedSlotObj = null) {
    const existingEl = document.getElementById('claimVacantSlotModal');
    if (existingEl) existingEl.remove();

    let slot = cachedSlotObj || (this.state.vacantSlots || []).find(s => Number(s.slotId) === Number(slotId));
    if (!slot) {
      try {
        const vs = await API.getVacantSlots();
        this.state.vacantSlots = (vs && Array.isArray(vs.slots)) ? vs.slots : [];
        slot = this.state.vacantSlots.find(s => Number(s.slotId) === Number(slotId));
      } catch (e) { }
    }
    if (!slot) {
      UI.toast(this.tr('ui.register.vacantNotFound', "Bu bo'sh o'rin topilmadi yoki allaqachon band qilingan."), 'warning');
      return;
    }

    this.state.claimState = {
      slot,
      changingClub: false,
      loadingClubs: false,
      clubs: [],
      search: '',
      selectedClubId: slot.club_id || null,
      selectedClub: {
        id: slot.club_id,
        name: slot.club_name,
        logo: slot.club_logo,
        color: slot.club_badge_color,
        shortName: slot.club_short
      },
      submitting: false
    };

    const html = `
      <div class="modal-overlay ui-dialog-overlay" id="claimVacantSlotModal" onclick="if(event.target===this) RegisterModal.closeClaimModal()">
        <div class="modal-dialog claim-vacant-dialog" id="claimVacantDialogBody" style="max-width:440px;"></div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
    this.renderClaimVacantDialog();
  },

  closeClaimModal() {
    const el = document.getElementById('claimVacantSlotModal');
    if (el) el.remove();
    this.state.claimState = null;
  },

  renderClaimVacantDialog() {
    const box = document.getElementById('claimVacantDialogBody');
    const st = this.state.claimState;
    if (!box || !st || !st.slot) return;
    const v = st.slot;
    const chosen = st.selectedClub || { id: v.club_id, name: v.club_name, logo: v.club_logo, color: v.club_badge_color, shortName: v.club_short };
    const clubChanged = Boolean(st.selectedClubId && st.selectedClubId !== v.club_id);
    const emptySlotLbl = this.tr('ui.register.vacantEmptySlot', "Bo'sh o'rin");

    let clubPickerHtml = '';
    if (st.changingClub) {
      const q = String(st.search || '').trim();
      const filtered = (st.clubs || []).filter(c => {
        if (q && !UI.matchesClubSearch(c, q)) return false;
        return true;
      });
      clubPickerHtml = `
        <div class="claim-club-picker-wrap">
          <input
            type="search"
            id="claimClubSearchInput"
            class="form-control"
            placeholder="${this.escape(this.tr('ui.register.searchClubPlaceholder', 'Klub nomini yozing...'))}"
            value="${this.escape(st.search || '')}"
            autocomplete="off"
            oninput="RegisterModal.onClaimClubSearch(this.value)"
            style="margin-bottom:8px;"
          />
          <div class="claim-club-grid" id="claimClubGrid">
            ${st.loadingClubs ? `
              <div style="grid-column:1/-1;text-align:center;padding:20px;"><div class="spinner"></div></div>
            ` : filtered.length === 0 ? `
              <div style="grid-column:1/-1;text-align:center;padding:16px;color:var(--text-secondary);font-size:12px;">${this.escape(this.tr('ui.register.noClubFound', 'Mos klub topilmadi.'))}</div>
            ` : filtered.map(c => {
        const isOwnOld = c.id === v.club_id;
        const takenByOther = c.is_taken && !isOwnOld && c.taken_by_participant_id !== v.slotId;
        const isSelected = st.selectedClubId === c.id && !takenByOther;
        return `
                <button
                  type="button"
                  class="admin-club-item ${takenByOther ? 'is-taken' : (isSelected ? 'is-selected' : '')}"
                  id="claimClubItem_${this.escape(c.id)}"
                  onclick="RegisterModal.selectClaimClub('${this.escape(c.id)}')"
                >
                  ${UI.clubLogoHtml(c.logo, c.name, c.color, 24, c.shortName)}
                  <span class="admin-club-item-meta">
                    <strong class="admin-club-item-name">${this.escape(c.name)}</strong>
                    ${takenByOther
            ? `<small class="admin-club-item-band">${this.escape(this.tr('ui.register.takenBadge', 'BAND'))}${c.taken_in_league ? ` (${c.taken_in_league})` : ''}</small>`
            : `<small class="admin-club-item-sub">${this.escape(isOwnOld ? this.tr('ui.register.vacantOldClubTag', 'Eski klub') : this.locCat(c.category || c.league))}</small>`}
                  </span>
                </button>
              `;
      }).join('')}
          </div>
        </div>
      `;
    }

    const techPart = v.tech_losses > 0 ? `, ${this.tr('ui.register.vacantStatsTech', `${v.tech_losses} texnik`, { n: v.tech_losses })}` : '';
    const warnBody = this.tr('ui.register.vacantWarnText', '', {
      points: v.points,
      played: v.played,
      lost: v.lost,
      tech: techPart,
      remaining: v.remainingMatches
    });

    box.innerHTML = `
      <span class="admin-eyebrow">${this.escape(this.fmtLeague(v.leagueCode).toUpperCase())} • ${this.escape(this.fmtRound(v.currentRound || 1).toUpperCase())}</span>
      <h3 style="margin-bottom:8px;">${this.escape(this.tr('ui.register.vacantModalTitle', "Bo'sh o'rinni egallash"))}</h3>

      <div class="claim-inherit-warning">
        <span class="claim-warn-icon">${UI.icon('alert-triangle', 16)}</span>
        <div>
          <strong>${this.escape(this.tr('ui.register.vacantWarnBold', 'Diqqat!'))}</strong> ${this.escape(warnBody)}
        </div>
      </div>

      <div class="claim-selected-club-card">
        <div class="claim-selected-club-left">
          ${UI.clubLogoHtml(chosen.logo, chosen.name || emptySlotLbl, chosen.color, 34, chosen.shortName)}
          <div>
            <strong>${this.escape(chosen.name || emptySlotLbl)}</strong>
            <small>${this.escape(clubChanged ? this.tr('ui.register.vacantNewClubChosen', `Yangi klub tanlandi (oldingi: ${v.club_name})`, { oldClub: v.club_name }) : this.tr('ui.register.vacantOldClubKept', 'Eski klub saqlanadi'))}</small>
          </div>
        </div>
        <button
          type="button"
          class="admin-mini-btn btn-accent"
          onclick="RegisterModal.toggleClaimClubPicker()"
        >
          ${this.escape(st.changingClub ? this.tr('ui.common.close', 'Yopish') : this.tr('ui.register.vacantChangeClubBtn', "Klubni o'zgartirish"))}
        </button>
      </div>

      ${!st.changingClub ? `
        <button
          type="button"
          class="claim-change-club-link"
          onclick="RegisterModal.toggleClaimClubPicker()"
        >
          ${UI.icon('refresh-cw', 13)}
          <span>${this.escape(this.tr('ui.register.vacantChangeClubLink', "Klubni o'zgartirish (faqat kirishda 1 marta)"))}</span>
        </button>
      ` : ''}

      ${clubPickerHtml}

      <div class="claim-lock-note">
        ${UI.icon('lock', 13)}
        <span>${this.escape(this.tr('ui.register.vacantLockNote', "Kirgandan keyin klubni o'zgartirib bo'lmaydi!"))}</span>
      </div>

      <div class="ui-dialog-actions" style="margin-top:14px;">
        <button type="button" class="pill ui-dialog-btn" onclick="RegisterModal.closeClaimModal()" ${st.submitting ? 'disabled' : ''}>${this.escape(this.tr('ui.common.cancel', 'Bekor qilish'))}</button>
        <button type="button" id="btnConfirmClaimVacant" class="pill on ui-dialog-btn" onclick="RegisterModal.submitClaimVacantSlot()" ${st.submitting ? 'disabled' : ''}>
          ${this.escape(st.submitting ? this.tr('ui.register.vacantJoining', 'Kirilmoqda...') : this.tr('ui.register.vacantClaimBtn', 'Slotni egallash'))}
        </button>
      </div>
    `;
  },

  async toggleClaimClubPicker() {
    const st = this.state.claimState;
    if (!st) return;
    st.changingClub = !st.changingClub;
    if (st.changingClub && (!st.clubs || st.clubs.length === 0)) {
      st.loadingClubs = true;
      this.renderClaimVacantDialog();
      try {
        const res = await API.getLeagueClubs(st.slot.leagueCode);
        st.clubs = res.clubs || [];
      } catch (err) {
        UI.toast(err.message || this.tr('ui.register.clubsLoadError', "Klublarni yuklab bo'lmadi."), 'error');
      } finally {
        st.loadingClubs = false;
      }
    }
    this.renderClaimVacantDialog();
  },

  onClaimClubSearch(val) {
    const st = this.state.claimState;
    if (!st) return;
    st.search = String(val || '');
    const grid = document.getElementById('claimClubGrid');
    if (!grid) {
      this.renderClaimVacantDialog();
      return;
    }
    const v = st.slot;
    const q = st.search.trim();
    const filtered = (st.clubs || []).filter(c => !q || UI.matchesClubSearch(c, q));
    if (filtered.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:16px;color:var(--text-secondary);font-size:12px;">${this.escape(this.tr('ui.register.noClubFound', 'Mos klub topilmadi.'))}</div>`;
      return;
    }
    grid.innerHTML = filtered.map(c => {
      const isOwnOld = c.id === v.club_id;
      const takenByOther = c.is_taken && !isOwnOld && c.taken_by_participant_id !== v.slotId;
      const isSelected = st.selectedClubId === c.id && !takenByOther;
      return `
        <button
          type="button"
          class="admin-club-item ${takenByOther ? 'is-taken' : (isSelected ? 'is-selected' : '')}"
          id="claimClubItem_${this.escape(c.id)}"
          onclick="RegisterModal.selectClaimClub('${this.escape(c.id)}')"
        >
          ${UI.clubLogoHtml(c.logo, c.name, c.color, 24, c.shortName)}
          <span class="admin-club-item-meta">
            <strong class="admin-club-item-name">${this.escape(c.name)}</strong>
            ${takenByOther
          ? `<small class="admin-club-item-band">${this.escape(this.tr('ui.register.takenBadge', 'BAND'))}${c.taken_in_league ? ` (${c.taken_in_league})` : ''}</small>`
          : `<small class="admin-club-item-sub">${this.escape(isOwnOld ? this.tr('ui.register.vacantOldClubTag', 'Eski klub') : this.locCat(c.category || c.league))}</small>`}
          </span>
        </button>
      `;
    }).join('');
  },

  selectClaimClub(clubId) {
    const st = this.state.claimState;
    if (!st) return;
    const v = st.slot;
    const club = (st.clubs || []).find(c => c.id === clubId);
    if (!club) return;
    const isOwnOld = club.id === v.club_id;
    const takenByOther = club.is_taken && !isOwnOld && club.taken_by_participant_id !== v.slotId;
    if (takenByOther) {
      const el = document.getElementById(`claimClubItem_${clubId}`);
      if (el) {
        el.classList.remove('club-shake');
        void el.offsetWidth;
        el.classList.add('club-shake');
      }
      const lgTag = club.taken_in_league ? ` (${this.fmtLeague(club.taken_in_league)})` : '';
      UI.toast(this.tr('ui.register.vacantTakenToast', `Bu klub band${lgTag}! Boshqa klub tanlang.`, { league: lgTag }), 'error');
      return;
    }
    st.selectedClubId = club.id;
    st.selectedClub = club;
    st.changingClub = false;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    this.renderClaimVacantDialog();
  },

  async submitClaimVacantSlot() {
    const st = this.state.claimState;
    if (!st || st.submitting) return;
    st.submitting = true;
    this.renderClaimVacantDialog();

    try {
      const newClubId = (st.selectedClubId && st.selectedClubId !== st.slot.club_id)
        ? st.selectedClubId
        : null;
      const res = await API.claimVacantSlot(st.slot.slotId, newClubId);
      try { window.TelegramService?.haptic('success'); } catch (e) { }

      this.closeClaimModal();
      this.closeImmediate();

      if (window.App) {
        if (res.league?.code) App.setActiveLeague(res.league.code, false);
        if (res.participant) {
          App.currentUser = res.participant;
          try { localStorage.setItem('efootball_current_user', JSON.stringify(res.participant)); } catch (e) { }
          App.renderHeaderUser();
        }
        await App.checkUserRegistration();
        App.navigateTo('matches');
      }

      UI.toast(this.tr('ui.register.vacantSuccess', res.message || "Bo'sh o'rin muvaffaqiyatli egallandi!"), 'success', 4500);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) { }
      st.submitting = false;
      UI.toast(err.message || this.tr('ui.register.vacantError', "Slotni egallashda xatolik yuz berdi."), 'error', 4200);
      this.renderClaimVacantDialog();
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
      if (allChip) allChip.textContent = this.tr('ui.register.allClubs', `Barchasi (${this.state.clubs.length})`, { count: this.state.clubs.length });
    } catch (err) {
      UI.toast(err.message || this.tr('ui.register.clubsLoadError', "Klublarni yuklab bo'lmadi"), 'error');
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
    this.clearPremiereTimer();
    const shell = document.getElementById('regWizardShell');
    if (!shell) return;
    const pr = this.state.premiere;
    const premiereLocked = Boolean(pr && pr.enabled && !pr.canRegister);
    if (this.state.step === 1 || premiereLocked) {
      shell.innerHTML = this.renderStep1Html();
      if (premiereLocked) {
        this.startPremiereCountdown();
      }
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
      const isCompleted = d.status === 'completed' || d.is_completed === true;
      const active = Number(d.active_count) || 0;
      const limit = Number(d.participant_limit) || (code === 'A' ? 14 : 10);
      const freeSlots = isCompleted ? 0 : Math.max(0, limit - active);
      const isSelected = selectedCode === code && !isCompleted;
      const isFull = isCompleted || freeSlots === 0;

      return `
        <button
          type="button"
          class="reg-div-card ${isSelected ? 'selected' : ''} ${isCompleted ? 'is-completed' : ''}"
          id="regDivCard_${code}"
          data-div-code="${code}"
          ${isCompleted ? 'disabled' : ''}
          onclick="RegisterModal.selectDivision('${code}')"
        >
          <div class="reg-div-card-top">
            <span class="reg-div-letter">${code}</span>
            <span class="reg-div-count">${active}/${limit}</span>
          </div>
          <strong class="reg-div-title">${this.escape(this.fmtLeague(code))}</strong>
          <span class="reg-div-slots ${isFull ? 'is-full' : ''}">
            ${isCompleted
              ? `${UI.icon('flag', 11)} ${this.escape(this.tr('ui.standings.completedShort', 'Yakunlangan'))}`
              : this.escape(isFull ? this.tr('ui.register.leagueFull', "Joy to'lgan") : this.tr('ui.register.freeSlots', `${freeSlots} ta bo‘sh o‘rin`, { count: freeSlots }))}
          </span>
        </button>
      `;
    }).join('');

    const allDivsFull = (this.state.divisions || []).length > 0 && (this.state.divisions || []).every(d => {
      const lim = Number(d.participant_limit) || (d.code === 'A' ? 14 : 10);
      const act = Number(d.active_count) || 0;
      return d.status === 'completed' || d.is_completed === true || act >= lim || d.registration_open === false;
    });
    const wl = this.state.waitlistState;
    const wlCount = Number(wl?.count) || 0;
    const wlLimit = Number(wl?.limit) || 50;
    const wlPos = wl?.myEntry?.position || null;
    const tr = (k, f, v) => (window.I18n ? I18n.t(k, v || {}, f) : f);
    const pr = this.state.premiere;
    const premiereLocked = Boolean(pr && pr.enabled && !pr.canRegister);

    if (premiereLocked) {
      const targetMs = (pr.phase === 'countdown' && (pr.isVip || pr.isReigningChampion) && Number.isFinite(Number(pr.vipOpenMs)))
        ? Number(pr.vipOpenMs)
        : Number(pr.publicOpenMs);
      const diff = Math.max(0, Number(targetMs || 0) - (Date.now() + (this.state.serverOffsetMs || 0)));
      const totalSec = Math.floor(diff / 1000);
      const pad = (n) => String(n).padStart(2, '0');
      const isVipEarlyNotice = pr.phase === 'vip_early';
      const subtitle = isVipEarlyNotice
        ? tr('ui.premiere.vipPickingNow', "VIP o'yinchilar hozir klub tanlashmoqda — umumiy ochilishgacha:")
        : (pr.phase === 'countdown' && (pr.isVip || pr.isReigningChampion)
          ? tr('ui.premiere.vipEarlyCountdown', 'VIP erta kirish ochilishigacha:')
          : tr('ui.premiere.publicCountdown', 'Yangi mavsum ochilishigacha:'));

      return `
        <div class="reg-wiz-header">
          <div class="reg-wiz-head-row">
            <button type="button" class="reg-wiz-icon-btn" onclick="RegisterModal.close()" aria-label="${this.escape(tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 16)}</button>
            <span class="reg-wiz-step-pill">${this.escape(tr('ui.premiere.comingSoon', 'TEZ KUNDA'))}</span>
          </div>
        </div>
        <div class="reg-wiz-body">
          <div class="pg-premiere-card" id="regPremiereCountdownCard">
            <div class="pg-premiere-head">
              <span class="pg-premiere-pill">
                ${UI.icon('sparkles', 13)}
                <span>${this.escape(pr.title || tr('ui.premiere.defaultTitle', 'Yangi Mavsum Premyerasi'))}</span>
              </span>
              <span class="pg-premiere-lock-tag">
                ${UI.icon('lock', 12)}
                <span>${this.escape(tr('ui.premiere.comingSoon', 'TEZ KUNDA'))}</span>
              </span>
            </div>
            <div class="pg-premiere-sub ${isVipEarlyNotice ? 'is-gold' : ''}">
              ${isVipEarlyNotice ? UI.icon('crown', 14) : UI.icon('clock', 14)}
              <span>${this.escape(subtitle)}</span>
            </div>
            <div class="pg-countdown-grid" role="timer" aria-live="off">
              <div class="pg-cd-box">
                <strong id="regCdDays">${pad(Math.floor(totalSec / 86400))}</strong>
                <span>${this.escape(tr('ui.premiere.days', 'KUN'))}</span>
              </div>
              <span class="pg-cd-sep" aria-hidden="true">:</span>
              <div class="pg-cd-box">
                <strong id="regCdHours">${pad(Math.floor((totalSec % 86400) / 3600))}</strong>
                <span>${this.escape(tr('ui.premiere.hours', 'SOAT'))}</span>
              </div>
              <span class="pg-cd-sep" aria-hidden="true">:</span>
              <div class="pg-cd-box">
                <strong id="regCdMins">${pad(Math.floor((totalSec % 3600) / 60))}</strong>
                <span>${this.escape(tr('ui.premiere.mins', 'DAQ'))}</span>
              </div>
              <span class="pg-cd-sep" aria-hidden="true">:</span>
              <div class="pg-cd-box">
                <strong id="regCdSecs">${pad(totalSec % 60)}</strong>
                <span>${this.escape(tr('ui.premiere.secs', 'SON'))}</span>
              </div>
            </div>
            <div class="pg-premiere-hint">
              ${UI.icon('info', 13)}
              <span>${this.escape(tr('ui.premiere.autoUnlockHint', "Sanoq tugashi bilan klub tanlash va ro'yxatdan o'tish avtomatik ochiladi."))}</span>
            </div>
          </div>
        </div>
        <div class="reg-wiz-footer">
          <button type="button" class="pill reg-wiz-cta" onclick="RegisterModal.close()">
            ${UI.icon('eye', 15)}
            <span>${this.escape(tr('ui.paymentGate.watchTitle', 'Faqat tomosha qilaman'))}</span>
          </button>
        </div>
      `;
    }

    const accessBannerHtml = pr?.isFreeChampion
      ? `
        <div class="pg-champ-free-banner" style="margin-bottom:10px;">
          <span class="pg-access-banner-ic">${UI.icon('trophy', 15)}</span>
          <div class="pg-access-banner-text">
            <strong>${this.escape(tr('ui.premiere.champFreeTitle', 'AMALDAGI CHEMPION — BEPUL KIRISH'))}</strong>
            <small>${this.escape(tr('ui.premiere.champFreeSub', "Chempionlik nishoningiz tufayli to'lovsiz (0 so'm) to'g'ridan-to'g'ri klub tanlaysiz."))}</small>
          </div>
        </div>
      `
      : (pr?.enabled && pr.phase === 'vip_early' && pr.isVip
        ? `
          <div class="pg-vip-early-banner" style="margin-bottom:10px;">
            <span class="pg-access-banner-ic">${UI.icon('crown', 15)}</span>
            <div class="pg-access-banner-text">
              <strong>${this.escape(tr('ui.premiere.vipEarlyActiveTitle', 'VIP ERTA KIRISH FAOL — 24 SOAT OLDIN TANLASH'))}</strong>
              <small>${this.escape(tr('ui.premiere.vipEarlyActiveSub', "Hammadan oldin kirib sevimli klubingizni tanlang."))}</small>
            </div>
          </div>
        `
        : '');

    return `
      <div class="reg-wiz-header">
        <div class="reg-wiz-head-row">
          <button type="button" class="reg-wiz-icon-btn" onclick="RegisterModal.close()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 16)}</button>
          <span class="reg-wiz-step-pill">${this.escape(this.tr('ui.register.step1Pill', '1 / 2-Qadam • Liga'))}</span>
        </div>
        <div class="reg-wiz-progress"><span style="width: 50%;"></span></div>
      </div>

      <div class="reg-wiz-body">
        ${accessBannerHtml}
        ${!tg.hasUsername ? `
          <div class="reg-no-username-banner" id="regNoUsernameBanner" role="alert">
            <span class="reg-no-username-icon">${UI.icon('alert-triangle', 16)}</span>
            <div class="reg-no-username-text">
              <strong>${this.escape(this.tr('ui.register.noUsernameTitle', "Sizda Telegram @username yo'q."))}</strong>
              <span>${this.escape(this.tr('ui.register.noUsernameDesc', "Raqiblar sizni topa olishi uchun Telegram Sozlamalaridan @username qo'ying."))}</span>
            </div>
          </div>
        ` : ''}

        <!-- Auto-detected Telegram Identity Card -->
        ${this.renderVacantSlotsBlockHtml(this.state.vacantSlots, false)}

        <div class="reg-tg-card" id="regTgAutoCard">
          <div class="reg-tg-card-top">
            <span class="reg-tg-check" style="display:inline-flex;align-items:center;gap:5px;">${UI.icon('check-circle', 14)} <span>${this.escape(this.tr('ui.register.tgDetected', 'Telegram avtomatik aniqlandi'))}</span></span>
            <span class="reg-tg-ready-badge ${tg.hasUsername ? '' : 'is-warn'}">${this.escape(tg.hasUsername ? this.tr('ui.register.dmReady', 'Lichka tayyor') : this.tr('ui.register.noUsernameBadge', "@username yo'q"))}</span>
          </div>

          <div class="reg-tg-user-row">
            <div class="reg-tg-avatar" aria-hidden="true">${this.escape(tg.initial)}</div>
            <div class="reg-tg-user-meta">
              ${tg.hasUsername ? `
                <strong>@${this.escape(tg.username)}${tg.firstName ? ` • ${this.escape(tg.firstName)}` : ''}</strong>
                <small>${this.escape(this.tr('ui.register.tgAutoDesc', `Jadvalda @${tg.username} ko'rinadi va lichkangiz avtomatik ulanadi.`, { username: tg.username }))}</small>
              ` : `
                <strong>${this.escape(tg.firstName || this.tr('ui.register.tgUserFallback', 'Telegram foydalanuvchi'))} ${tg.id ? `• ID: ${this.escape(tg.id)}` : ''}</strong>
                <div class="reg-tg-warn-note">
                  ${this.escape(this.tr('ui.register.tgNoUsernameHint', "Username yo'q — o'yinchilar sizga bot orqali chaqiruv yuborishadi. Keyinchalik @username qo'ysangiz avtomatik yangilanadi."))}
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
    const div = (this.state.divisions || []).find(d => d.code === code);
    if (div && (div.status === 'completed' || div.is_completed)) {
      UI.toast(this.tr('ui.standings.seasonCompletedBanner', 'Mavsum yakunlangan (Final jadval)'), 'warning');
      return;
    }
    this.state.leagueCode = code;
    this.state.selectedClubId = null;
    try { window.UISound?.tap(); } catch (e) { }

    document.querySelectorAll('#regDivGrid .reg-div-card').forEach(btn => {
      btn.classList.toggle('selected', btn.getAttribute('data-div-code') === code);
    });
    const nextBtn = document.getElementById('regStep1NextBtn');
    if (nextBtn) {
      nextBtn.innerHTML = `<span>${this.escape(this.tr('ui.register.chooseClubBtn', `${code} Ligada klub tanlash`, { code }))}</span> ${UI.icon('arrow-right', 15)}`;
    }
  },

  async goToStep2() {
    const div = (this.state.divisions || []).find(d => d.code === this.state.leagueCode);
    if (div && (div.status === 'completed' || div.is_completed)) {
      UI.toast(this.tr('ui.standings.seasonCompletedBanner', 'Mavsum yakunlangan (Final jadval)'), 'warning');
      return;
    }
    try { window.UISound?.tap(); } catch (e) { }
    this.state.step = 2;
    this.state.clubFilter = 'ALL';
    this.state.clubSearch = '';
    this.state.selectedClubId = null;
    this.renderCurrentStep();
    await this.loadClubsForLeague();
  },

  goToStep1() {
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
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
            <span>${this.escape(this.fmtLeague(code))}</span>
          </button>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="reg-wiz-step-pill">${this.escape(this.tr('ui.register.step2Pill', '2 / 2-Qadam • Klub'))}</span>
            <button type="button" class="reg-wiz-icon-btn" onclick="RegisterModal.close()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 16)}</button>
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
            placeholder="${this.escape(this.tr('ui.register.searchClubPlaceholder', 'Klub nomini yozing...'))}"
            value="${this.escape(this.state.clubSearch)}"
            autocomplete="off"
            oninput="RegisterModal.onClubSearch(this.value)"
          />
        </div>

        <div class="club-filter-chips" id="regClubFilterChips">
          <button type="button" class="club-filter-chip ${this.state.clubFilter === 'ALL' ? 'active' : ''}" data-filter="ALL" onclick="RegisterModal.setFilter('ALL')">
            ${this.escape(this.tr('ui.register.allClubs', `Barchasi (${(this.state.clubs || []).length || 98})`, { count: (this.state.clubs || []).length || 98 }))}
          </button>
          ${this.state.categoriesList.map(cat => `
            <button type="button" class="club-filter-chip ${this.state.clubFilter === cat ? 'active' : ''}" data-filter="${this.escape(cat)}" onclick="RegisterModal.setFilter(this.getAttribute('data-filter'))">
              ${this.escape(this.locCat(cat))}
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
          ${this.escape(this.tr('ui.register.selectClubPrompt', 'Klubni tanlang'))}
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
      grid.innerHTML = `<div style="grid-column: 1 / -1; text-align:center; padding:28px 12px; color:var(--text-secondary); font-size:13px;">${this.escape(this.tr('ui.register.noClubFound', 'Mos klub topilmadi.'))}</div>`;
      return;
    }

    grid.innerHTML = list.map(c => {
      const isSelected = this.state.selectedClubId === c.id && !c.is_taken;
      const cls = c.is_taken ? 'is-taken' : (isSelected ? 'is-selected' : '');
      const bandLabel = c.taken_in_league
        ? this.tr('ui.register.takenBadgeLeague', `BAND (${c.taken_in_league} Liga)`, { code: c.taken_in_league })
        : this.tr('ui.register.takenBadge', 'BAND');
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
      try { window.TelegramService?.haptic('error'); } catch (e) { }
      const cardEl = document.getElementById(`clubCard_${clubId}`);
      if (cardEl) {
        cardEl.classList.remove('club-shake');
        void cardEl.offsetWidth;
        cardEl.classList.add('club-shake');
      }
      const leagueTag = club.taken_in_league ? ` (${this.fmtLeague(club.taken_in_league)})` : '';
      UI.toast(this.tr('ui.register.clubTakenToast', `Bu klub band${leagueTag}! Uni ${club.taken_by_name || ''} tanlagan.`, {
        league: leagueTag,
        owner: club.taken_by_name || this.tr('ui.common.player', "o'yinchi")
      }), 'error', 3600);
      return;
    }

    try { window.TelegramService?.haptic('selection'); } catch (e) { }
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
      btn.textContent = this.tr('ui.register.selectClubPrompt', 'Klubni tanlang');
    } else if (this.state.submitting) {
      btn.disabled = true;
      btn.textContent = this.tr('ui.register.joiningClub', "Qo'shilmoqda...");
    } else {
      btn.disabled = false;
      btn.textContent = this.tr('ui.register.joinWithClubBtn', `${club.name} bilan qo'shilish`, { club: club.name });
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

      try { window.TelegramService?.haptic('success'); } catch (e) { }

      if (window.App) {
        App.setActiveLeague(this.state.leagueCode);
        if (res.participant) {
          App.currentUser = res.participant;
          try { localStorage.setItem('efootball_current_user', JSON.stringify(res.participant)); } catch (err) { }
          App.renderHeaderUser();
        }
      }

      this.close();

      if (window.App) {
        await App.checkUserRegistration();
        App.navigateTo('standings');
      }

      UI.toast(this.tr('ui.register.joinSuccessToast', res.message || "Muvaffaqiyatli ro'yxatdan o'tdingiz!"), 'success', 4200);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) { }
      this.state.submitting = false;

      if (err.status === 409) {
        UI.toast(err.message || this.tr('ui.register.vacantTakenToast', 'Bu klub band! Boshqa klub tanlang.', { league: '' }), 'error', 4000);
        this.state.selectedClubId = null;
        await this.loadClubsForLeague();
      } else {
        UI.toast(err.message || this.tr('ui.register.joinErrorToast', "Ro'yxatdan o'tishda xatolik yuz berdi"), 'error', 4000);
        this.updateStep2Footer();
      }
    }
  },

  closeImmediate() {
    this.clearPremiereTimer();
    const m = document.getElementById('registerModal');
    if (m) m.remove();
  },

  close() {
    this.clearPremiereTimer();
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
