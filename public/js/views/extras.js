/**
 * ExtrasView: Chempionlar Ligasi / Chellenj Liga, VIP Tizimi (protect_content + watermark + postpone),
 * va Puskas (max 20s eng chiroyli gollar) modallari.
 * To'liq dark-mode, i18n (UZ / PT-BR), VIP narxlarisiz, native alert/confirm/prompt'siz.
 */
const ExtrasView = {
  _vipData: null,

  _puskasVideoFile: null,
  _puskasVideoDuration: 0,
  _puskasVideoUrl: null,

  _cupsData: null,
  _activeCupTab: 'ucl',

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  revokeVipUrl() {},

  revokePuskasUrl() {
    if (this._puskasVideoUrl) {
      try { URL.revokeObjectURL(this._puskasVideoUrl); } catch (e) {}
      this._puskasVideoUrl = null;
    }
  },

  // =========================================================================
  // 1. CHEMPIONLAR LIGASI (ChL) & CHELLENJ LIGA
  // =========================================================================
  async openCupsModal(initialTab = 'ucl') {
    this._activeCupTab = initialTab === 'challenge' ? 'challenge' : 'ucl';
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    UI.modal('cupsModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('trophy', 13)} <span>${this.escape(this.tr('ui.cups.badge', 'XALQARO KUBOKLAR'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('cupsModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:8px;">${this.escape(this.tr('ui.cups.title', 'ChL va Chellenj Liga'))}</h3>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '460px' });

    try {
      const data = await API.getCups();
      this._cupsData = data;
      this.renderCupsModalBody();
    } catch (err) {
      UI.closeModal('cupsModal');
      UI.toast(err.message || this.tr('ui.cups.loadError', "Kubok ma'lumotlarini yuklab bo'lmadi"), 'error');
    }
  },

  switchCupTab(tab) {
    this._activeCupTab = tab === 'challenge' ? 'challenge' : 'ucl';
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.renderCupsModalBody();
  },

  renderCupsModalBody() {
    const cup = this._activeCupTab === 'challenge' ? this._cupsData?.challenge : this._cupsData?.ucl;
    const stageLabels = {
      group: this.tr('ui.cups.stageGroup', 'Guruh bosqichi'),
      quarter: this.tr('ui.cups.stageQuarter', 'Chorak final'),
      semi: this.tr('ui.cups.stageSemi', 'Yarim final'),
      final: this.tr('ui.cups.stageFinal', 'FINAL')
    };
    const uclName = this.tr('ui.cups.uclTab', 'Chempionlar Ligasi');
    const chalName = this.tr('ui.cups.challengeTab', 'Chellenj Liga');

    let contentHtml = '';
    if (!cup) {
      const cupLabel = this._activeCupTab === 'ucl' ? uclName : chalName;
      contentHtml = `
        <div class="cup-empty-box">
          <div style="color:var(--cyan);margin-bottom:8px;">${UI.icon(this._activeCupTab === 'ucl' ? 'trophy' : 'shield', 30)}</div>
          <strong>${this.escape(this.tr('ui.cups.emptyTitle', `${cupLabel} hali boshlanmagan`, { cup: cupLabel }))}</strong>
          <p>${this.escape(this._activeCupTab === 'ucl'
            ? this.tr('ui.cups.emptyUclDesc', "A, B, C, D ligalarning Top 1–4 jamoalaridan Admin 1 bosishda Chempionlar Ligasini yaratadi.")
            : this.tr('ui.cups.emptyChallengeDesc', "A, B, C, D ligalarning 5–8-o'rin jamoalaridan Admin 1 bosishda Chellenj Ligani yaratadi.")
          )}</p>
        </div>
      `;
    } else {
      const groupKeys = Object.keys(cup.groups || {}).sort();
      const groupsHtml = groupKeys.map(gName => {
        const rows = cup.groups[gName] || [];
        return `
          <div class="cup-group-card">
            <div class="cup-group-title">${this.escape(this.tr('ui.cups.groupTitle', `${gName}-guruh`, { group: gName }))}</div>
            <div class="cup-mini-table">
              <div class="cup-mini-head">
                <span>${this.escape(this.tr('ui.standings.colRank', '#'))}</span>
                <span style="text-align:left;">${this.escape(this.tr('ui.common.club', 'Klub'))}</span>
                <span>${this.escape(this.tr('ui.standings.colPlayed', "O'"))}</span>
                <span>${this.escape(this.tr('ui.standings.colGd', '+/-'))}</span>
                <span>${this.escape(this.tr('ui.standings.colPts', 'O'))}</span>
              </div>
              ${rows.map(r => {
                const gd = r.goal_diff > 0 ? `+${r.goal_diff}` : String(r.goal_diff || 0);
                return `
                  <div class="cup-mini-row ${r.rank <= 2 ? 'cup-qualify' : ''}">
                    <span>${r.rank}</span>
                    <span class="cup-mini-team">
                      ${UI.clubLogoHtml(r.club_logo, r.club_name || r.player_name, r.club_badge_color, 20)}
                      <span>${this.escape(r.club_name || r.player_name)}</span>
                    </span>
                    <span>${r.played || 0}</span>
                    <span>${gd}</span>
                    <strong class="text-cyan">${r.points || 0}</strong>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }).join('');

      const renderCupMatchList = (list, label) => {
        if (!list || list.length === 0) return '';
        return `
          <div class="cup-matches-block">
            <div class="cup-section-label">${this.escape(label)}</div>
            ${list.map(m => {
              const score = m.status === 'finished' && m.home_score !== null && m.away_score !== null
                ? `${m.home_score} : ${m.away_score}`
                : 'vs';
              const stLbl = m.stage === 'group'
                ? this.tr('ui.cups.groupTitle', `${m.group_name || 'A'}-guruh`, { group: m.group_name || 'A' })
                : (stageLabels[m.stage] || m.stage);
              return `
                <div class="cup-match-item">
                  <div class="cup-match-stage">${this.escape(stLbl)}</div>
                  <div class="cup-match-teams">
                    <span class="cup-m-side">
                      ${UI.clubLogoHtml(m.home_club_logo, m.home_club_name || m.home_player_name, m.home_badge_color, 20)}
                      <b>${this.escape(m.home_club_name || m.home_player_name)}</b>
                    </span>
                    <span class="cup-m-score ${m.status === 'finished' ? 'done' : ''}">${score}</span>
                    <span class="cup-m-side right">
                      <b>${this.escape(m.away_club_name || m.away_player_name)}</b>
                      ${UI.clubLogoHtml(m.away_club_logo, m.away_club_name || m.away_player_name, m.away_badge_color, 20)}
                    </span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      };

      contentHtml = `
        <div class="cup-header-info">
          <strong>${this.escape(cup.name)}</strong>
          <span class="admin-badge badge-win">${this.escape(cup.season || this.tr('ui.common.seasonDefault', '1-Mavsum'))}</span>
        </div>
        ${groupsHtml}
        ${renderCupMatchList(cup.playoffMatches, this.tr('ui.cups.playoffStage', 'Pley-off bosqichi'))}
        ${renderCupMatchList(cup.groupMatches, this.tr('ui.cups.groupMatches', "Guruh o'yinlari"))}
      `;
    }

    UI.modal('cupsModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('trophy', 13)} <span>${this.escape(this.tr('ui.cups.badge', 'XALQARO KUBOKLAR'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('cupsModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <div class="cup-tab-bar">
        <button type="button" class="cup-tab-btn ${this._activeCupTab === 'ucl' ? 'active' : ''}" onclick="ExtrasView.switchCupTab('ucl')">
          ${this.escape(uclName)}
        </button>
        <button type="button" class="cup-tab-btn ${this._activeCupTab === 'challenge' ? 'active' : ''}" onclick="ExtrasView.switchCupTab('challenge')">
          ${this.escape(chalName)}
        </button>
      </div>
      <div class="cup-scroll-body">
        ${contentHtml}
      </div>
      <button type="button" class="pill" style="width:100%;margin-top:12px;" onclick="UI.closeModal('cupsModal')">${this.escape(this.tr('ui.common.close', 'Yopish'))}</button>
    `, { maxWidth: '460px' });
  },

  // =========================================================================
  // 2. VIP TIZIMI (NARXLARSIZ — IMKONIYATLAR VA BEPUL CHEMPION MUKOFOTLARI)
  // =========================================================================
  async openVipModal() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    UI.modal('vipModal', `
      <div class="pp-modal-head">
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>${this.escape(this.tr('ui.vip.badge', 'VIP STATUS'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closeVipModal()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '450px' });

    try {
      const data = await API.getVipInfo();
      this._vipData = data;
      this.renderVipModalBody();
    } catch (err) {
      this.closeVipModal();
      UI.toast(err.message || this.tr('ui.vip.loadError', "VIP ma'lumotlarini yuklash uchun Telegram bot orqali kiring"), 'warning');
    }
  },

  closeVipModal() {
    UI.closeModal('vipModal');
  },

  renderVipModalBody() {
    const d = this._vipData || {};
    const isVip = Boolean(d.isVip);
    const vipTypeText = d.vipType === 'permanent'
      ? this.tr('ui.vip.planSeasonName', '1 mavsum VIP')
      : this.tr('ui.vip.planHalfName', 'Yarim mavsum VIP (1 davra / 13 tur)');

    UI.modal('vipModal', `
      <div class="pp-modal-head">
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>${this.escape(this.tr('ui.vip.badge', 'VIP STATUS'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closeVipModal()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>

      <h3 style="text-align:left;margin-bottom:4px;">${this.escape(isVip ? this.tr('ui.vip.activeHeading', `Sizda ${vipTypeText} faol!`, { plan: vipTypeText }) : this.tr('ui.vip.heading', 'VIP imkoniyatlari va mukofotlar'))}</h3>
      <p style="text-align:left;margin-bottom:10px;">
        ${this.escape(this.tr('ui.vip.desc', "Kelajak turlarni skrinshot himoyasi bilan oldindan ko'ring, o'yinni ko'chirish kvotasidan foydalaning va oltin VIP ramkasiga ega bo'ling."))}
      </p>

      <div class="vip-perks-box">
        <div>${UI.icon('check', 13)} <b>${this.escape(this.tr('ui.vip.perkFutureTitle', 'Kelajak turlar:'))}</b> ${this.escape(this.tr('ui.vip.perkFutureDesc', "Telegram botdan skrinshot bloklangan (protect_content) jadval + watermark ko'rinish"))}</div>
        <div>${UI.icon('check', 13)} <b>${this.escape(this.tr('ui.vip.perkPostponeTitle', "O'yinni ko'chirish:"))}</b> ${this.escape(this.tr('ui.vip.perkPostponeDesc', "Yarim mavsumda 2 marta / 1 mavsumda 4 marta ko'chirish kvotasi"))}</div>
        <div>${UI.icon('check', 13)} <b>${this.escape(this.tr('ui.vip.perkPriorityTitle', '1-tanlash huquqi:'))}</b> ${this.escape(this.tr('ui.vip.perkPriorityDesc', "Mavsumlararo liga va klubni birinchi bo'lib tanlash"))}</div>
        <div>${UI.icon('check', 13)} <b>${this.escape(this.tr('ui.vip.perkGoldTitle', 'Oltin VIP ramka:'))}</b> ${this.escape(this.tr('ui.vip.perkGoldDesc', 'Turnir jadvali, profil va statistika kartasida oltin VIP bezagi'))}</div>
      </div>

      ${isVip && d.postponeQuota && d.postponeQuota.limit > 0 ? `
        <div class="vip-quota-bar" style="margin-bottom:10px;">
          <span class="vip-quota-label">${UI.icon('clock', 12)} <span>${this.escape(this.tr('ui.vip.quotaLabel', 'Mavsumiy kvota:'))}</span></span>
          <strong class="vip-quota-val ${d.postponeQuota.remaining === 0 ? 'is-empty' : ''}">${this.escape(this.tr('ui.vip.quotaLeft', `O'yin ko'chirish: ${d.postponeQuota.remaining} / ${d.postponeQuota.limit} qoldi`, { remaining: d.postponeQuota.remaining, limit: d.postponeQuota.limit }))}</strong>
        </div>
      ` : ''}

      <!-- Free VIP Champion Rewards & Rotating Titles (Price-free) -->
      <div class="vip-rewards-box" id="vipCupRewardsBox">
        <div class="vip-rewards-head">
          ${UI.icon('award', 15)}
          <strong>${this.escape(this.tr('ui.vip.rewardsTitle', "Chempionlarga bepul VIP va ko'chma nishonlar"))}</strong>
        </div>
        <div class="vip-reward-line">
          ${UI.icon('trophy', 13)}
          <span>${this.escape(this.tr('ui.vip.rewardUcl', "Chempionlar Ligasi (ChL) g'olibi — 1 mavsum bepul VIP + Amaldagi ChL Chempioni"))}</span>
        </div>
        <div class="vip-reward-line">
          ${UI.icon('award', 13)}
          <span>${this.escape(this.tr('ui.vip.rewardLeague', "Liga chempioni (A, B, C, D) — Yarim mavsum bepul VIP + Amaldagi Liga Chempioni"))}</span>
        </div>
        <div class="vip-reward-line">
          ${UI.icon('shield', 13)}
          <span>${this.escape(this.tr('ui.vip.rewardChallenge', "Chellenj Liga g'olibi — Yarim mavsum bepul VIP + Amaldagi Chellenj G'olibi + ChL yo'llanmasi"))}</span>
        </div>
        <div style="font-size:11px;color:var(--text-secondary);margin-top:6px;line-height:1.4;border-top:1px solid rgba(255,255,255,0.06);padding-top:6px;">
          ${this.escape(this.tr('ui.vip.rotatingRuleNote', "Barcha chempionlik nishonlari ko'chma bo'lib, keyingi mavsum yangi chempionga o'tadi."))}
        </div>
      </div>

      ${isVip ? `
        <button type="button" class="pill on" style="width:100%;margin-bottom:10px;" onclick="ExtrasView.closeVipModal(); ExtrasView.openVipFutureRoundsModal();">
          ${UI.icon('crown', 15)}
          <span>${this.escape(this.tr('ui.profile.vipFutureBtn', 'Kelajak turlar'))}</span>
        </button>
      ` : `
        <div class="vip-card-box" id="vipContactAdminInfo" style="margin-bottom:10px;text-align:left;">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;color:var(--cyan);">
            ${UI.icon('shield-check', 15)}
            <strong style="font-size:13px;color:#fff;">${this.escape(this.tr('ui.vip.contactAdminTitle', 'VIP statusni faollashtirish'))}</strong>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);line-height:1.45;">
            ${this.escape(this.tr('ui.vip.contactAdminDesc', "VIP olish uchun admin bilan bog'laning yoki liga / kubok chempioni bo'lib bepul VIP yutib oling."))}
          </div>
        </div>
      `}

      <button type="button" class="pill" style="width:100%;margin-top:4px;" onclick="ExtrasView.closeVipModal()">${this.escape(this.tr('ui.common.close', 'Yopish'))}</button>
    `, { maxWidth: '450px' });
  },

  /**
   * VIP Future Rounds: triggers Bot protect_content:true DM + renders diagonal @username watermarked modal!
   */
  async openVipFutureRoundsModal(leagueCode = null) {
    const code = leagueCode || window.App?.activeLeagueCode || 'A';
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    UI.modal('vipFutureModal', `
      <div class="pp-modal-head">
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>${this.escape(this.tr('ui.vip.futureTitle', 'VIP KELAJAK TURLAR'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('vipFutureModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '450px' });

    try {
      const res = await API.getVipFutureRounds(code);
      const rawWm = String(res.watermark || '@vip').trim();
      const wm = rawWm.includes('VIP') ? rawWm : `${rawWm} • VIP`;
      const matches = res.futureMatches || [];
      const leagueLbl = window.I18n?.formatLeague ? I18n.formatLeague(res.leagueCode || code) : `${res.leagueCode || code} Liga`;

      UI.toast(res.message || this.tr('ui.vip.futureToast', "Kelajak turlar botga himoyalangan (protect_content) holda yuborildi!"), 'success', 4000);

      // Build diagonal watermark tile items ("@username • VIP")
      const wmItems = Array.from({ length: 18 }).map(() => `<span>${this.escape(wm)}</span>`).join('');

      UI.modal('vipFutureModal', `
        <div class="pp-modal-head">
          <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>VIP • ${this.escape(leagueLbl.toUpperCase())}</span></span>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('vipFutureModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
        </div>

        <div class="vip-protect-banner" style="display:flex;align-items:center;gap:7px;">
          ${UI.icon('lock', 14)}
          <span>${this.escape(this.tr('ui.vip.futureProtectNotice', 'Telegram botga skrinshot va forward bloklangan (protect_content) nusxa yuborildi.'))}</span>
        </div>

        <div class="vip-protected-sheet" id="vipProtectedSheet">
          <div class="vip-watermark-overlay" aria-hidden="true">${wmItems}</div>
          <div class="vip-protected-content">
            ${matches.length === 0 ? `
              <div class="admin-empty-text">${this.escape(this.tr('ui.vip.futureEmpty', `Hozircha ${res.currentRound || 1}-turdan keyingi kelajak turlar yo'q.`, { round: res.currentRound || 1 }))}</div>
            ` : matches.map(m => `
              <div class="vip-future-row">
                <span class="vip-future-round">${this.escape(window.I18n?.formatRound ? I18n.formatRound(m.round) : `${m.round}-tur`)}</span>
                <div class="vip-future-teams">
                  <span>${UI.clubLogoHtml(m.home_club_logo, m.home_club_name, '#19c9ff', 18)} <b>${this.escape(m.home_club_name)}</b></span>
                  <small>vs</small>
                  <span>${UI.clubLogoHtml(m.away_club_logo, m.away_club_name, '#19c9ff', 18)} <b>${this.escape(m.away_club_name)}</b></span>
                </div>
              </div>
            `).join('')}
          </div>
        </div>

        <button type="button" class="pill on" style="width:100%;margin-top:12px;" onclick="UI.closeModal('vipFutureModal')">${this.escape(this.tr('ui.common.close', 'Yopish'))}</button>
      `, { maxWidth: '450px' });
    } catch (err) {
      UI.closeModal('vipFutureModal');
      if (err.status === 403) {
        UI.toast(err.message || this.tr('ui.vip.futureOnlyVip', "Kelajak turlar faqat VIP o'yinchilar uchun!"), 'warning', 3800);
        this.openVipModal();
      } else {
        UI.toast(err.message || this.tr('ui.vip.futureLoadError', "Kelajak turlarni yuklab bo'lmadi"), 'error');
      }
    }
  },

  /**
   * VIP Match Postpone / Reschedule Request Modal
   */
  openPostponeModal(matchId, matchTitle = '') {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    UI.modal('vipPostponeModal', `
      <div class="pp-modal-head">
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('clock', 13)} <span>${this.escape(this.tr('ui.vip.postponeBadge', "VIP O'YIN KO'CHIRISH"))}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('vipPostponeModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:4px;">${this.escape(this.tr('ui.vip.postponeTitle', "O'yinni qoldirish so'rovi"))}</h3>
      <p style="text-align:left;margin-bottom:12px;">${this.escape(matchTitle || this.tr('ui.vip.postponeDefaultMatch', 'Joriy tur uchrashuvi'))}</p>

      <form onsubmit="ExtrasView.submitPostpone(event, ${matchId})" style="text-align:left;">
        <div class="form-group">
          <label class="form-label" for="postponeReason">${this.escape(this.tr('ui.vip.postponeReasonLabel', 'Sabab (majburiy):'))}</label>
          <textarea id="postponeReason" class="form-control" rows="3" placeholder="${this.escape(this.tr('ui.vip.postponeReasonPlaceholder', "Masalan: Ish / safardaman, kechqurun o'ynayman..."))}" minlength="3" maxlength="300" required></textarea>
        </div>
        <div class="form-group">
          <label class="form-label" for="postponeProposed">${this.escape(this.tr('ui.vip.postponeTimeLabel', 'Taklif qilinayotgan vaqt (ixtiyoriy):'))}</label>
          <input type="text" id="postponeProposed" class="form-control" placeholder="${this.escape(this.tr('ui.vip.postponeTimePlaceholder', 'Masalan: Ertaga soat 21:00'))}" maxlength="100" />
        </div>
        <div style="display:flex;gap:10px;">
          <button type="submit" id="postponeSubmitBtn" class="pill on" style="flex:1;">${this.escape(this.tr('ui.vip.postponeSubmitBtn', 'Adminga yuborish'))}</button>
          <button type="button" class="pill" onclick="UI.closeModal('vipPostponeModal')">${this.escape(this.tr('ui.common.cancel', 'Bekor qilish'))}</button>
        </div>
      </form>
    `);
  },

  async submitPostpone(e, matchId) {
    e.preventDefault();
    const reason = (document.getElementById('postponeReason')?.value || '').trim();
    const proposed_time = (document.getElementById('postponeProposed')?.value || '').trim();
    if (reason.length < 3) {
      UI.toast(this.tr('ui.vip.postponeReasonShort', "Sabab kamida 3 ta belgidan iborat bo'lishi kerak."), 'warning');
      return;
    }
    const btn = document.getElementById('postponeSubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = this.tr('ui.common.sending', 'Yuborilmoqda...'); }
    try {
      const res = await API.submitPostpone({ match_id: matchId, reason, proposed_time });
      UI.toast(res.message || this.tr('ui.vip.postponeSentToast', "O'yinni ko'chirish so'rovi yuborildi!"), 'success', 4200);
      UI.closeModal('vipPostponeModal');
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = this.tr('ui.vip.postponeSubmitBtn', 'Adminga yuborish'); }
      if (err.status === 403) {
        UI.closeModal('vipPostponeModal');
        UI.toast(err.message || this.tr('ui.vip.postponeOnlyVip', "Bu funksiya faqat VIP o'yinchilar uchun."), 'warning');
        this.openVipModal();
      } else {
        UI.toast(err.message || this.tr('ui.vip.postponeError', "So'rov yuborishda xatolik"), 'error');
      }
    }
  },

  // =========================================================================
  // 3. PUSKAS BO'LIMI (MAX 20 SONIYALIK ENG CHIROYLI GOL VIDEOLARI)
  // =========================================================================
  async openPuskasModal() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.revokePuskasUrl();
    this._puskasVideoFile = null;
    this._puskasVideoDuration = 0;

    UI.modal('puskasModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('video', 13)} <span>${this.escape(this.tr('ui.puskas.badge', 'PUSKAS SOVRINI'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closePuskasModal()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '460px' });

    try {
      const data = await API.getPuskas();
      this.renderPuskasList(data);
    } catch (err) {
      this.closePuskasModal();
      UI.toast(err.message || this.tr('ui.puskas.loadError', "Puskas bo'limini yuklab bo'lmadi"), 'error');
    }
  },

  closePuskasModal() {
    this.revokePuskasUrl();
    this._puskasVideoFile = null;
    UI.closeModal('puskasModal');
  },

  renderPuskasList(data) {
    const goals = data?.goals || [];
    const pending = data?.myPending || [];

    UI.modal('puskasModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('video', 13)} <span>${this.escape(this.tr('ui.puskas.badge', 'PUSKAS SOVRINI'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closePuskasModal()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
        <p style="margin:0;text-align:left;font-size:12.5px;">${this.escape(this.tr('ui.puskas.desc', 'Takroriy efirdan (Replay) olingan max 20 soniyalik gollar.'))}</p>
        <button type="button" class="pill on" style="padding:7px 12px;font-size:12px;min-height:34px;flex-shrink:0;" onclick="ExtrasView.openPuskasUploadModal()">
          ${UI.icon('plus', 13)}
          <span>${this.escape(this.tr('ui.puskas.uploadBtn', 'Gol yuklash'))}</span>
        </button>
      </div>

      ${pending.length > 0 ? `
        <div class="pg-alert-warn" style="margin-bottom:10px;padding:8px 10px;font-size:12px;display:flex;align-items:center;gap:6px;">
          ${UI.icon('clock', 14)}
          <span>${this.escape(this.tr('ui.puskas.pendingNotice', `Sizning ${pending.length} ta Puskas golingiz admin tasdiqlashini kutmoqda.`, { count: pending.length }))}</span>
        </div>
      ` : ''}

      <div class="puskas-list-scroll">
        ${goals.length === 0 ? `
          <div class="cup-empty-box">
            <div style="color:var(--cyan);margin-bottom:8px;">${UI.icon('video', 30)}</div>
            <strong>${this.escape(this.tr('ui.puskas.emptyTitle', "Hali tasdiqlangan Puskas goli yo'q"))}</strong>
            <p>${this.escape(this.tr('ui.puskas.emptyDesc', "Eng chiroyli golingiz takroriy efirini (max 20s) birinchi bo'lib yuklang!"))}</p>
          </div>
        ` : goals.map(g => {
          const safeVid = (g.video_url && (g.video_url.startsWith('/uploads/') || g.video_url.startsWith('/api/media/'))) ? g.video_url : '';
          return `
            <div class="puskas-card">
              <div class="puskas-card-head">
                <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                  ${UI.clubLogoHtml(g.club_logo, g.club_name || g.player_name, g.club_badge_color, 26)}
                  <div style="min-width:0;text-align:left;">
                    <strong style="display:block;font-size:13.5px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${this.escape(g.title)}</strong>
                    <small style="color:var(--text-secondary);font-size:11.5px;">${this.escape(g.player_name)}${g.club_name ? ' • ' + this.escape(g.club_name) : ''}</small>
                  </div>
                </div>
                <span class="admin-badge badge-muted">${g.duration_sec || 15}s</span>
              </div>
              ${safeVid ? `
                <video class="puskas-video" controls playsinline preload="metadata" src="${this.escape(safeVid)}"></video>
              ` : ''}
              ${(g.ai_rating || g.ai_comment) ? `
                <div style="display:flex;align-items:flex-start;gap:6px;padding:7px 10px;border-radius:10px;background:rgba(25,201,255,0.08);border:1px solid rgba(25,201,255,0.20);color:#9eeaff;font-size:11.5px;line-height:1.4;margin:8px 0 2px;text-align:left;">
                  <span style="flex-shrink:0;margin-top:1px;color:#fbbf24;">${UI.icon('star', 13)}</span>
                  <span><b>AI Ekspert bahosi: ${this.escape(g.ai_rating || '')}</b>${g.ai_comment ? ' — ' + this.escape(g.ai_comment) : ''}</span>
                </div>
              ` : ''}
              <div class="puskas-card-foot">
                <span style="font-size:12px;color:var(--text-secondary);">${this.escape(this.tr('ui.puskas.votesLabel', 'Ovozlar:'))} <b style="color:#fff;" id="puskasVotes_${g.id}">${g.votes_count || 0}</b></span>
                <button type="button" class="pill ${g.has_voted ? 'on' : ''}" id="puskasVoteBtn_${g.id}" style="min-height:32px;padding:4px 12px;font-size:12px;" onclick="ExtrasView.votePuskas(${g.id})">
                  ${UI.icon('star', 13)}
                  <span>${this.escape(g.has_voted ? this.tr('ui.puskas.votedBtn', 'Ovoz berildi') : this.tr('ui.puskas.voteBtn', 'Ovoz berish'))}</span>
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      <button type="button" class="pill" style="width:100%;margin-top:12px;" onclick="ExtrasView.closePuskasModal()">${this.escape(this.tr('ui.common.close', 'Yopish'))}</button>
    `, { maxWidth: '460px' });
  },

  async votePuskas(goalId) {
    try {
      const res = await API.votePuskas(goalId);
      const cntEl = document.getElementById(`puskasVotes_${goalId}`);
      const btn = document.getElementById(`puskasVoteBtn_${goalId}`);
      if (cntEl) cntEl.textContent = String(res.votes_count ?? 0);
      if (btn) {
        btn.classList.toggle('on', Boolean(res.voted));
        btn.innerHTML = `${UI.icon('star', 13)} <span>${this.escape(res.voted ? this.tr('ui.puskas.votedBtn', 'Ovoz berildi') : this.tr('ui.puskas.voteBtn', 'Ovoz berish'))}</span>`;
      }
      UI.toast(this.tr('ui.puskas.voteUpdated', res.message || 'Ovoz yangilandi'), 'success', 2000);
    } catch (err) {
      UI.toast(err.message || this.tr('ui.puskas.voteLoginRequired', 'Ovoz berish uchun Telegram orqali kiring'), 'warning');
    }
  },

  openPuskasUploadModal() {
    this.revokePuskasUrl();
    this._puskasVideoFile = null;
    this._puskasVideoDuration = 0;

    UI.modal('puskasUploadModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('video', 13)} <span>${this.escape(this.tr('ui.puskas.uploadBadge', 'PUSKAS GOL YUKLASH'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closePuskasUploadModal()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:4px;">${this.escape(this.tr('ui.puskas.uploadTitle', 'Gol videosini yuklang'))}</h3>
      <p style="text-align:left;margin-bottom:12px;">${this.escape(this.tr('ui.puskas.uploadDesc', "Faqat takroriy efirdan olingan, davomiyligi maksimal 20 soniya bo'lgan video (MP4/WebM)."))}</p>

      <form onsubmit="ExtrasView.submitPuskas(event)" style="text-align:left;">
        <div class="form-group">
          <label class="form-label" for="puskasTitleInput">${this.escape(this.tr('ui.puskas.titleLabel', 'Gol sarlavhasi (3–80 belgi):'))}</label>
          <input type="text" id="puskasTitleInput" class="form-control" placeholder="${this.escape(this.tr('ui.puskas.titlePlaceholder', 'Masalan: 35 metrdan super jarima zarbasi!'))}" minlength="3" maxlength="80" required />
        </div>
        <div class="form-group">
          <label class="form-label">${this.escape(this.tr('ui.puskas.fileLabel', 'Video fayl (max 20 soniya, max 20 MB):'))}</label>
          <div class="pg-upload-zone" style="padding:14px;" onclick="document.getElementById('puskasVideoInput').click()">
            <input type="file" id="puskasVideoInput" accept="video/mp4,video/webm,video/quicktime" style="display:none;" onchange="ExtrasView.onPuskasVideoSelect(event)" />
            <div id="puskasVideoStatus">
              <div class="pg-upload-title" style="font-size:13px;">${this.escape(this.tr('ui.puskas.pickVideo', 'Gol videosini tanlang'))}</div>
              <div class="pg-upload-sub">${this.escape(this.tr('ui.puskas.fileFormats', 'MP4 / WebM / MOV • Maksimal 20 soniya'))}</div>
            </div>
          </div>
        </div>
        <div style="display:flex;gap:10px;">
          <button type="submit" id="puskasUploadSubmitBtn" class="pill on" style="flex:1;">${this.escape(this.tr('ui.profile.puskasUploadBtn', 'Yuklash'))}</button>
          <button type="button" class="pill" onclick="ExtrasView.closePuskasUploadModal()">${this.escape(this.tr('ui.common.cancel', 'Bekor qilish'))}</button>
        </div>
      </form>
    `);
  },

  closePuskasUploadModal() {
    this.revokePuskasUrl();
    this._puskasVideoFile = null;
    UI.closeModal('puskasUploadModal');
  },

  onPuskasVideoSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      UI.toast(this.tr('ui.puskas.fileTooBig', "Video hajmi 20 MB dan kichik bo'lishi kerak."), 'error');
      event.target.value = '';
      return;
    }

    this.revokePuskasUrl();
    this._puskasVideoFile = null;
    this._puskasVideoDuration = 0;

    const url = URL.createObjectURL(file);
    this._puskasVideoUrl = url;
    const statusEl = document.getElementById('puskasVideoStatus');
    if (statusEl) {
      statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--cyan);">${this.escape(this.tr('ui.puskas.checkingVideo', 'Video tekshirilmoqda...'))}</div>`;
    }

    let settled = false;
    const tempVid = document.createElement('video');
    tempVid.preload = 'metadata';
    tempVid.muted = true;
    tempVid.playsInline = true;

    const rejectInvalid = (msgText) => {
      if (settled) return;
      settled = true;
      clearTimeout(metaTimeout);
      this.revokePuskasUrl();
      this._puskasVideoFile = null;
      this._puskasVideoDuration = 0;
      if (event?.target) event.target.value = '';
      if (statusEl) {
        statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--loss);display:inline-flex;align-items:center;gap:5px;">${UI.icon('alert-circle', 14)} <span>${this.escape(msgText)}</span></div>`;
      }
      UI.toast(msgText, 'error', 4500);
    };

    const metaTimeout = setTimeout(() => {
      rejectInvalid(this.tr('ui.puskas.metadataError', "Video davomiyligini aniqlab bo'lmadi. Iltimos, boshqa MP4/WebM fayl tanlang."));
    }, 8000);

    tempVid.onloadedmetadata = () => {
      if (settled) return;
      settled = true;
      clearTimeout(metaTimeout);
      const rawDuration = Number(tempVid.duration);
      this.revokePuskasUrl();

      if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
        this._puskasVideoFile = null;
        this._puskasVideoDuration = 0;
        if (event?.target) event.target.value = '';
        const errMsg = this.tr('ui.puskas.metadataError', "Video davomiyligini aniqlab bo'lmadi. Iltimos, boshqa MP4/WebM fayl tanlang.");
        if (statusEl) {
          statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--loss);display:inline-flex;align-items:center;gap:5px;">${UI.icon('alert-circle', 14)} <span>${this.escape(errMsg)}</span></div>`;
        }
        UI.toast(errMsg, 'error', 4200);
        return;
      }

      if (rawDuration > 20.5) {
        this._puskasVideoFile = null;
        this._puskasVideoDuration = 0;
        if (event?.target) event.target.value = '';
        const sec = Math.round(rawDuration);
        const errMsg = this.tr(
          'ui.puskas.tooLongToast',
          `Gol videosi 20 soniyadan oshmasligi shart! Sizning videongiz ${sec} soniya — qisqartirib qayta yuklang.`,
          { sec, dur: sec }
        );
        if (statusEl) {
          statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--loss);display:inline-flex;align-items:center;gap:5px;">${UI.icon('alert-circle', 14)} <span>${this.escape(errMsg)}</span></div>`;
        }
        UI.toast(errMsg, 'error', 4800);
        return;
      }

      const measuredSec = Math.min(20, Math.max(1, Math.ceil(rawDuration)));
      this._puskasVideoFile = file;
      this._puskasVideoDuration = measuredSec;
      if (statusEl) {
        statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--win);font-weight:600;display:inline-flex;align-items:center;gap:5px;">${UI.icon('check-circle', 14)} <span>${this.escape(file.name)} (${measuredSec}s)</span></div>`;
      }
    };

    tempVid.onerror = () => {
      rejectInvalid(this.tr('ui.puskas.metadataError', "Video davomiyligini aniqlab bo'lmadi. Iltimos, boshqa MP4/WebM fayl tanlang."));
    };

    tempVid.src = url;
  },

  async submitPuskas(e) {
    e.preventDefault();
    const title = (document.getElementById('puskasTitleInput')?.value || '').trim();
    if (title.length < 3) {
      UI.toast(this.tr('ui.puskas.titleTooShort', "Sarlavha kamida 3 ta belgidan iborat bo'lishi kerak."), 'warning');
      return;
    }
    if (!this._puskasVideoFile || !this._puskasVideoDuration || this._puskasVideoDuration > 20) {
      UI.toast(this.tr('ui.puskas.pickVideoFirst', "Iltimos, avval 20 soniyagacha bo'lgan gol videosini tanlang."), 'warning');
      return;
    }
    const btn = document.getElementById('puskasUploadSubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = this.tr('ui.puskas.uploading', 'Yuklanmoqda...'); }

    try {
      const fd = new FormData();
      fd.append('title', title);
      fd.append('duration_sec', String(this._puskasVideoDuration));
      fd.append('video', this._puskasVideoFile);
      const res = await API.submitPuskas(fd);
      UI.toast(this.tr('ui.puskas.uploadedToast', res.message || 'Puskas goli yuklandi!'), 'success', 4200);
      this.closePuskasUploadModal();
      this.openPuskasModal();
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = this.tr('ui.profile.puskasUploadBtn', 'Yuklash'); }
      UI.toast(err.message || this.tr('ui.puskas.uploadError', 'Gol yuklashda xatolik'), 'error');
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.ExtrasView = ExtrasView;
