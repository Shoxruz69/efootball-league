/**
 * ExtrasView: Chempionlar Ligasi / Chellenj Liga, VIP Tizimi (protect_content + watermark + postpone),
 * va Puskas (max 20s eng chiroyli gollar) modallari.
 * To'liq dark-mode, 100% O'zbekcha, native alert/confirm/prompt'siz.
 */
const ExtrasView = {
  _vipReceiptFile: null,
  _vipReceiptUrl: null,
  _vipPlan: 'tournament',
  _vipData: null,

  _puskasVideoFile: null,
  _puskasVideoDuration: 0,
  _puskasVideoUrl: null,

  _cupsData: null,
  _activeCupTab: 'ucl',

  revokeVipUrl() {
    if (this._vipReceiptUrl) {
      try { URL.revokeObjectURL(this._vipReceiptUrl); } catch (e) {}
      this._vipReceiptUrl = null;
    }
  },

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
        <span class="admin-badge badge-cyan">${UI.icon('trophy', 13)} <span>XALQARO KUBOKLAR</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('cupsModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:8px;">ChL va Chellenj Liga</h3>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '460px' });

    try {
      const data = await API.getCups();
      this._cupsData = data;
      this.renderCupsModalBody();
    } catch (err) {
      UI.closeModal('cupsModal');
      UI.toast(err.message || "Kubok ma'lumotlarini yuklab bo'lmadi", 'error');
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
      group: 'Guruh bosqichi',
      quarter: 'Chorak final',
      semi: 'Yarim final',
      final: 'FINAL'
    };

    let contentHtml = '';
    if (!cup) {
      contentHtml = `
        <div class="cup-empty-box">
          <div style="color:var(--cyan);margin-bottom:8px;">${UI.icon(this._activeCupTab === 'ucl' ? 'trophy' : 'shield', 30)}</div>
          <strong>${this._activeCupTab === 'ucl' ? 'Chempionlar Ligasi' : 'Chellenj Liga'} hali boshlanmagan</strong>
          <p>${this._activeCupTab === 'ucl'
            ? "A, B, C, D ligalarning Top 1–4 jamoalaridan Admin 1 bosishda Chempionlar Ligasini yaratadi."
            : "A, B, C, D ligalarning 5–8-o'rin jamoalaridan Admin 1 bosishda Chellenj Ligani yaratadi."
          }</p>
        </div>
      `;
    } else {
      const groupKeys = Object.keys(cup.groups || {}).sort();
      const groupsHtml = groupKeys.map(gName => {
        const rows = cup.groups[gName] || [];
        return `
          <div class="cup-group-card">
            <div class="cup-group-title">${this.escape(gName)}-guruh</div>
            <div class="cup-mini-table">
              <div class="cup-mini-head">
                <span>#</span>
                <span style="text-align:left;">Klub</span>
                <span>O'</span>
                <span>+/-</span>
                <span>O</span>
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
              const stLbl = m.stage === 'group' ? `${m.group_name || 'A'}-guruh` : (stageLabels[m.stage] || m.stage);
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
          <span class="admin-badge badge-win">${this.escape(cup.season || '1-Mavsum')}</span>
        </div>
        ${groupsHtml}
        ${renderCupMatchList(cup.playoffMatches, 'Pley-off bosqichi')}
        ${renderCupMatchList(cup.groupMatches, "Guruh o'yinlari")}
      `;
    }

    UI.modal('cupsModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('trophy', 13)} <span>XALQARO KUBOKLAR</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('cupsModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <div class="cup-tab-bar">
        <button type="button" class="cup-tab-btn ${this._activeCupTab === 'ucl' ? 'active' : ''}" onclick="ExtrasView.switchCupTab('ucl')">
          Chempionlar Ligasi
        </button>
        <button type="button" class="cup-tab-btn ${this._activeCupTab === 'challenge' ? 'active' : ''}" onclick="ExtrasView.switchCupTab('challenge')">
          Chellenj Liga
        </button>
      </div>
      <div class="cup-scroll-body">
        ${contentHtml}
      </div>
      <button type="button" class="pill" style="width:100%;margin-top:12px;" onclick="UI.closeModal('cupsModal')">Yopish</button>
    `, { maxWidth: '460px' });
  },

  // =========================================================================
  // 2. VIP TIZIMI (10 000 so'm Yarim mavsum / 20 000 so'm 1 mavsum) + KUBOK MUKOFOTLARI
  // =========================================================================
  async openVipModal() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.revokeVipUrl();
    this._vipReceiptFile = null;

    UI.modal('vipModal', `
      <div class="pp-modal-head">
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>VIP STATUS</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closeVipModal()" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '450px' });

    try {
      const data = await API.getVipInfo();
      this._vipData = data;
      this.renderVipModalBody();
    } catch (err) {
      this.closeVipModal();
      UI.toast(err.message || "VIP ma'lumotlarini yuklash uchun Telegram bot orqali kiring", 'warning');
    }
  },

  closeVipModal() {
    this.revokeVipUrl();
    this._vipReceiptFile = null;
    UI.closeModal('vipModal');
  },

  selectVipPlan(plan) {
    this._vipPlan = plan === 'permanent' ? 'permanent' : 'tournament';
    this.renderVipModalBody();
  },

  onVipReceiptSelect(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      UI.toast("Chek rasmi 5 MB dan kichik bo'lishi kerak.", 'error');
      event.target.value = '';
      return;
    }
    this.revokeVipUrl();
    this._vipReceiptFile = file;
    this._vipReceiptUrl = URL.createObjectURL(file);
    const img = document.getElementById('vipReceiptPreview');
    const ph = document.getElementById('vipReceiptPlaceholder');
    if (img) { img.src = this._vipReceiptUrl; img.style.display = 'block'; }
    if (ph) ph.style.display = 'none';
  },

  async copyVipCard(cardNum) {
    const clean = String(cardNum || '').replace(/\s+/g, '');
    if (!clean) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(clean);
      UI.toast(`Karta nusxalandi: ${cardNum}`, 'success');
    } catch (e) {
      UI.toast(`Karta: ${cardNum}`, 'info');
    }
  },

  renderVipModalBody() {
    const d = this._vipData || {};
    const isVip = Boolean(d.isVip);
    const req = d.latestRequest;
    const cardNum = d.card?.uzs_card_number || '';
    const cardOwner = d.card?.uzs_card_owner || 'Liga Admini';
    const tr = (k, f, v) => (window.I18n ? I18n.t(k, v || {}, f) : f);
    const selectedAmount = this._vipPlan === 'permanent'
      ? tr('ui.vip.planSeasonPrice', "20 000 so'm")
      : tr('ui.vip.planHalfPrice', "10 000 so'm");
    const vipTypeText = d.vipType === 'permanent'
      ? tr('ui.vip.planSeasonName', '1 mavsum VIP')
      : tr('ui.vip.planHalfName', 'Yarim mavsum VIP (1 davra / 13 tur)');

    UI.modal('vipModal', `
      <div class="pp-modal-head">
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>${this.escape(tr('ui.vip.badge', 'VIP STATUS'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closeVipModal()" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>

      <h3 style="text-align:left;margin-bottom:4px;">${this.escape(isVip ? tr('ui.vip.activeHeading', `Sizda ${vipTypeText} faol!`, { plan: vipTypeText }) : tr('ui.vip.heading', 'VIP imkoniyatlarini oching'))}</h3>
      <p style="text-align:left;margin-bottom:10px;">
        ${this.escape(tr('ui.vip.desc', "Barcha kelajak turlarni oldindan ko'ring (botdan skrinshot himoyasi bilan) va kerak bo'lsa o'yiningizni qoldirish so'rovini yuboring."))}
      </p>

      <div class="vip-perks-box">
        <div>${UI.icon('check', 13)} <b>Kelajak turlar:</b> Telegram botdan <code>protect_content</code> (skrinshot bloklangan) jadval + watermark ko'rinish</div>
        <div>${UI.icon('check', 13)} <b>O'yinni ko'chirish:</b> Yarim mavsumda <b>2 marta</b> / 1 mavsumda <b>4 marta</b> ko'chirish kvotasi</div>
        <div>${UI.icon('check', 13)} <b>1-tanlash huquqi:</b> Mavsumlararo liga va klubni birinchi bo'lib tanlash</div>
        <div>${UI.icon('check', 13)} <b>Oltin VIP ramka:</b> Turnir jadvali, profil va statistika kartasida oltin VIP bezagi</div>
      </div>

      ${isVip && d.postponeQuota && d.postponeQuota.limit > 0 ? `
        <div class="vip-quota-bar" style="margin-bottom:10px;">
          <span class="vip-quota-label">${UI.icon('clock', 12)} <span>Mavsumiy kvota:</span></span>
          <strong class="vip-quota-val ${d.postponeQuota.remaining === 0 ? 'is-empty' : ''}">O'yin ko'chirish: ${d.postponeQuota.remaining} / ${d.postponeQuota.limit} qoldi</strong>
        </div>
      ` : ''}

      <!-- Free VIP Champion Rewards & Rotating Titles -->
      <div class="vip-rewards-box" id="vipCupRewardsBox">
        <div class="vip-rewards-head">
          ${UI.icon('award', 15)}
          <strong>${this.escape(tr('ui.vip.rewardsTitle', "Chempionlarga bepul VIP va ko'chma nishonlar"))}</strong>
        </div>
        <div class="vip-reward-line">
          ${UI.icon('trophy', 13)}
          <span>${this.escape(tr('ui.vip.rewardUcl', "Chempionlar Ligasi (ChL) g'olibi — 1 mavsum bepul VIP + Amaldagi ChL Chempioni"))}</span>
        </div>
        <div class="vip-reward-line">
          ${UI.icon('award', 13)}
          <span>${this.escape(tr('ui.vip.rewardLeague', "Liga chempioni (A, B, C, D) — Yarim mavsum bepul VIP + Amaldagi Liga Chempioni"))}</span>
        </div>
        <div class="vip-reward-line">
          ${UI.icon('shield', 13)}
          <span>${this.escape(tr('ui.vip.rewardChallenge', "Chellenj Liga g'olibi — Yarim mavsum bepul VIP + Chellenj G'olibi + ChL yo'llanmasi"))}</span>
        </div>
        <div style="font-size:11px;color:var(--text-secondary);margin-top:6px;line-height:1.4;border-top:1px solid rgba(255,255,255,0.06);padding-top:6px;">
          ${this.escape(tr('ui.vip.rotatingRuleNote', "Barcha chempionlik nishonlari ko'chma bo'lib, keyingi mavsum yangi chempionga o'tadi."))}
        </div>
      </div>

      ${isVip ? `
        <button type="button" class="pill on" style="width:100%;margin-bottom:10px;" onclick="ExtrasView.closeVipModal(); ExtrasView.openVipFutureRoundsModal();">
          ${UI.icon('crown', 15)}
          <span>${this.escape(tr('ui.profile.vipFutureBtn', 'Kelajak turlar'))}</span>
        </button>
      ` : ''}

      ${req && req.status === 'pending' ? `
        <div class="pg-alert-warn" style="margin-bottom:10px;">
          <strong>${this.escape(tr('ui.vip.pendingTitle', "VIP to'lov cheki tekshiruvda"))}</strong>
          <p>${this.escape(tr('ui.vip.pendingSub', 'Admin tasdiqlashi bilan VIP avtomatik faollashadi.'))}</p>
        </div>
      ` : ''}

      ${req && req.status === 'rejected' && req.reject_reason ? `
        <div class="pg-alert-danger" style="margin-bottom:10px;">
          <strong>Oldingi VIP chek rad etilgan</strong>
          <p>${this.escape(req.reject_reason)}</p>
        </div>
      ` : ''}

      ${(!isVip || d.vipType !== 'permanent') && (!req || req.status !== 'pending') ? `
        <div class="vip-plans-grid">
          <button type="button" class="vip-plan-card ${this._vipPlan === 'tournament' ? 'selected' : ''}" onclick="ExtrasView.selectVipPlan('tournament')">
            <small>${this.escape(tr('ui.vip.planHalfLabel', 'YARIM MAVSUM'))}</small>
            <strong>${this.escape(tr('ui.vip.planHalfPrice', "10 000 so'm"))}</strong>
            <span>${this.escape(tr('ui.vip.planHalfSub', '1 davra / 13 tur uchun'))}</span>
          </button>
          <button type="button" class="vip-plan-card ${this._vipPlan === 'permanent' ? 'selected' : ''}" onclick="ExtrasView.selectVipPlan('permanent')">
            <small>${this.escape(tr('ui.vip.planSeasonLabel', '1 MAVSUM'))}</small>
            <strong>${this.escape(tr('ui.vip.planSeasonPrice', "20 000 so'm"))}</strong>
            <span>${this.escape(tr('ui.vip.planSeasonSub', "To'liq 1 mavsum uchun"))}</span>
          </button>
        </div>

        <div class="vip-card-box">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div>
              <small style="color:var(--text-secondary);font-size:10.5px;">${this.escape(tr('ui.vip.paymentCard', "TO'LOV KARTASI"))} (${this.escape(cardOwner)})</small>
              <div style="font-size:15px;font-weight:700;color:#fff;margin-top:2px;">${this.escape(cardNum || 'Admin bilan bog‘laning')}</div>
            </div>
            ${cardNum ? `<button type="button" class="pg-copy-btn" onclick="ExtrasView.copyVipCard('${this.escape(cardNum)}')">${this.escape(tr('ui.common.copy', 'Nusxalash'))}</button>` : ''}
          </div>
          <div style="font-size:12px;color:var(--cyan);margin-top:6px;">${this.escape(tr('ui.vip.paymentAmount', "To'lov summasi"))}: <b>${this.escape(selectedAmount)}</b></div>
        </div>

        <form onsubmit="ExtrasView.submitVipPayment(event)" style="text-align:left;">
          <div class="pg-upload-zone" style="padding:12px;margin-bottom:10px;" onclick="document.getElementById('vipReceiptInput').click()">
            <input type="file" id="vipReceiptInput" accept="image/jpeg,image/png,image/webp" style="display:none;" onchange="ExtrasView.onVipReceiptSelect(event)" />
            <div id="vipReceiptPlaceholder" style="${this._vipReceiptUrl ? 'display:none;' : ''}">
              <div class="pg-upload-title" style="font-size:13px;">${this.escape(tr('ui.vip.uploadReceipt', "VIP to'lov chekini yuklang"))}</div>
              <div class="pg-upload-sub">JPG, PNG / WebP • 5 MB</div>
            </div>
            <img id="vipReceiptPreview" class="pg-receipt-preview" src="${this._vipReceiptUrl ? this.escape(this._vipReceiptUrl) : ''}" style="${this._vipReceiptUrl ? 'display:block;max-height:140px;' : 'display:none;max-height:140px;'}" alt="VIP chek" />
          </div>
          <button type="submit" id="vipSubmitBtn" class="pill on" style="width:100%;">${this.escape(tr('ui.vip.submitReceipt', 'VIP chekni yuborish'))}</button>
        </form>
      ` : ''}

      <button type="button" class="pill" style="width:100%;margin-top:10px;" onclick="ExtrasView.closeVipModal()">${this.escape(tr('ui.common.close', 'Yopish'))}</button>
    `, { maxWidth: '450px' });
  },

  async submitVipPayment(e) {
    e.preventDefault();
    if (!this._vipReceiptFile) {
      UI.toast("Iltimos, avval VIP to'lov cheki rasmini tanlang.", 'warning');
      return;
    }
    const btn = document.getElementById('vipSubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Yuborilmoqda...'; }
    try {
      const fd = new FormData();
      fd.append('plan', this._vipPlan);
      fd.append('receipt', this._vipReceiptFile);
      const res = await API.submitVipRequest(fd);
      UI.toast(res.message || 'VIP chek yuborildi!', 'success', 4200);
      this.closeVipModal();
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'VIP chekni yuborish'; }
      UI.toast(err.message || 'VIP chekni yuborishda xatolik', 'error');
    }
  },

  /**
   * VIP Future Rounds: triggers Bot protect_content:true DM + renders diagonal @username watermarked modal!
   */
  async openVipFutureRoundsModal(leagueCode = null) {
    const code = leagueCode || window.App?.activeLeagueCode || 'A';
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    UI.modal('vipFutureModal', `
      <div class="pp-modal-head">
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>VIP KELAJAK TURLAR</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('vipFutureModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '450px' });

    try {
      const res = await API.getVipFutureRounds(code);
      const rawWm = String(res.watermark || '@vip').trim();
      const wm = rawWm.includes('VIP') ? rawWm : `${rawWm} • VIP`;
      const matches = res.futureMatches || [];

      UI.toast(res.message || "Kelajak turlar botga himoyalangan (protect_content) holda yuborildi!", 'success', 4000);

      // Build diagonal watermark tile items ("@username • VIP")
      const wmItems = Array.from({ length: 18 }).map(() => `<span>${this.escape(wm)}</span>`).join('');

      UI.modal('vipFutureModal', `
        <div class="pp-modal-head">
          <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('crown', 13)} <span>VIP • ${this.escape(res.leagueCode || code)} LIGA</span></span>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('vipFutureModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
        </div>

        <div class="vip-protect-banner" style="display:flex;align-items:center;gap:7px;">
          ${UI.icon('lock', 14)}
          <span>Telegram botga <b>skrinshot va forward bloklangan</b> (<code>protect_content</code>) nusxa yuborildi.</span>
        </div>

        <div class="vip-protected-sheet" id="vipProtectedSheet">
          <div class="vip-watermark-overlay" aria-hidden="true">${wmItems}</div>
          <div class="vip-protected-content">
            ${matches.length === 0 ? `
              <div class="admin-empty-text">Hozircha ${res.currentRound || 1}-turdan keyingi kelajak turlar yo'q.</div>
            ` : matches.map(m => `
              <div class="vip-future-row">
                <span class="vip-future-round">${m.round}-tur</span>
                <div class="vip-future-teams">
                  <span>${UI.clubLogoHtml(m.home_club_logo, m.home_club_name, '#19c9ff', 18)} <b>${this.escape(m.home_club_name)}</b></span>
                  <small>vs</small>
                  <span>${UI.clubLogoHtml(m.away_club_logo, m.away_club_name, '#19c9ff', 18)} <b>${this.escape(m.away_club_name)}</b></span>
                </div>
              </div>
            `).join('')}
          </div>
        </div>

        <button type="button" class="pill on" style="width:100%;margin-top:12px;" onclick="UI.closeModal('vipFutureModal')">Yopish</button>
      `, { maxWidth: '450px' });
    } catch (err) {
      UI.closeModal('vipFutureModal');
      if (err.status === 403) {
        UI.toast(err.message || 'Kelajak turlar faqat VIP o‘yinchilar uchun!', 'warning', 3800);
        this.openVipModal();
      } else {
        UI.toast(err.message || "Kelajak turlarni yuklab bo'lmadi", 'error');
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
        <span class="tag-vip" style="font-size:11px;padding:3px 9px;display:inline-flex;align-items:center;gap:5px;">${UI.icon('clock', 13)} <span>VIP O'YIN KO'CHIRISH</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('vipPostponeModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:4px;">O'yinni qoldirish so'rovi</h3>
      <p style="text-align:left;margin-bottom:12px;">${this.escape(matchTitle || 'Joriy tur uchrashuvi')}</p>

      <form onsubmit="ExtrasView.submitPostpone(event, ${matchId})" style="text-align:left;">
        <div class="form-group">
          <label class="form-label" for="postponeReason">Sabab (majburiy):</label>
          <textarea id="postponeReason" class="form-control" rows="3" placeholder="Masalan: Ish / safardaman, kechqurun o'ynayman..." minlength="3" maxlength="300" required></textarea>
        </div>
        <div class="form-group">
          <label class="form-label" for="postponeProposed">Taklif qilinayotgan vaqt (ixtiyoriy):</label>
          <input type="text" id="postponeProposed" class="form-control" placeholder="Masalan: Ertaga soat 21:00" maxlength="100" />
        </div>
        <div style="display:flex;gap:10px;">
          <button type="submit" id="postponeSubmitBtn" class="pill on" style="flex:1;">Adminga yuborish</button>
          <button type="button" class="pill" onclick="UI.closeModal('vipPostponeModal')">Bekor qilish</button>
        </div>
      </form>
    `);
  },

  async submitPostpone(e, matchId) {
    e.preventDefault();
    const reason = (document.getElementById('postponeReason')?.value || '').trim();
    const proposed_time = (document.getElementById('postponeProposed')?.value || '').trim();
    if (reason.length < 3) {
      UI.toast('Sabab kamida 3 ta belgidan iborat bo‘lishi kerak.', 'warning');
      return;
    }
    const btn = document.getElementById('postponeSubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Yuborilmoqda...'; }
    try {
      const res = await API.submitPostpone({ match_id: matchId, reason, proposed_time });
      UI.toast(res.message || "O'yinni ko'chirish so'rovi yuborildi!", 'success', 4200);
      UI.closeModal('vipPostponeModal');
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Adminga yuborish'; }
      if (err.status === 403) {
        UI.closeModal('vipPostponeModal');
        UI.toast(err.message || "Bu funksiya faqat VIP o'yinchilar uchun.", 'warning');
        this.openVipModal();
      } else {
        UI.toast(err.message || 'So‘rov yuborishda xatolik', 'error');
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
        <span class="admin-badge badge-cyan">${UI.icon('video', 13)} <span>PUSKAS SOVRINI</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closePuskasModal()" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:24px;text-align:center;"><div class="spinner"></div></div>
    `, { maxWidth: '460px' });

    try {
      const data = await API.getPuskas();
      this.renderPuskasList(data);
    } catch (err) {
      this.closePuskasModal();
      UI.toast(err.message || "Puskas bo'limini yuklab bo'lmadi", 'error');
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
        <span class="admin-badge badge-cyan">${UI.icon('video', 13)} <span>PUSKAS SOVRINI</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closePuskasModal()" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
        <p style="margin:0;text-align:left;font-size:12.5px;">Takroriy efirdan (Replay) olingan max 20 soniyalik gollar.</p>
        <button type="button" class="pill on" style="padding:7px 12px;font-size:12px;min-height:34px;flex-shrink:0;" onclick="ExtrasView.openPuskasUploadModal()">
          ${UI.icon('plus', 13)}
          <span>Gol yuklash</span>
        </button>
      </div>

      ${pending.length > 0 ? `
        <div class="pg-alert-warn" style="margin-bottom:10px;padding:8px 10px;font-size:12px;display:flex;align-items:center;gap:6px;">
          ${UI.icon('clock', 14)}
          <span>Sizning <b>${pending.length} ta</b> Puskas golingiz admin tasdiqlashini kutmoqda.</span>
        </div>
      ` : ''}

      <div class="puskas-list-scroll">
        ${goals.length === 0 ? `
          <div class="cup-empty-box">
            <div style="color:var(--cyan);margin-bottom:8px;">${UI.icon('video', 30)}</div>
            <strong>Hali tasdiqlangan Puskas goli yo'q</strong>
            <p>Eng chiroyli golingiz takroriy efirini (max 20s) birinchi bo'lib yuklang!</p>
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
              <div class="puskas-card-foot">
                <span style="font-size:12px;color:var(--text-secondary);">Ovozlar: <b style="color:#fff;" id="puskasVotes_${g.id}">${g.votes_count || 0}</b></span>
                <button type="button" class="pill ${g.has_voted ? 'on' : ''}" id="puskasVoteBtn_${g.id}" style="min-height:32px;padding:4px 12px;font-size:12px;" onclick="ExtrasView.votePuskas(${g.id})">
                  ${UI.icon('star', 13)}
                  <span>${g.has_voted ? 'Ovoz berildi' : 'Ovoz berish'}</span>
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      <button type="button" class="pill" style="width:100%;margin-top:12px;" onclick="ExtrasView.closePuskasModal()">Yopish</button>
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
        btn.innerHTML = `${UI.icon('star', 13)} <span>${res.voted ? 'Ovoz berildi' : 'Ovoz berish'}</span>`;
      }
      UI.toast(res.message || 'Ovoz yangilandi', 'success', 2000);
    } catch (err) {
      UI.toast(err.message || 'Ovoz berish uchun Telegram orqali kiring', 'warning');
    }
  },

  openPuskasUploadModal() {
    this.revokePuskasUrl();
    this._puskasVideoFile = null;
    this._puskasVideoDuration = 0;

    UI.modal('puskasUploadModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('video', 13)} <span>PUSKAS GOL YUKLASH</span></span>
        <button type="button" class="pp-close-btn" onclick="ExtrasView.closePuskasUploadModal()" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:4px;">Gol videosini yuklang</h3>
      <p style="text-align:left;margin-bottom:12px;">Faqat takroriy efirdan olingan, davomiyligi maksimal <b>20 soniya</b> bo'lgan video (MP4/WebM).</p>

      <form onsubmit="ExtrasView.submitPuskas(event)" style="text-align:left;">
        <div class="form-group">
          <label class="form-label" for="puskasTitleInput">Gol sarlavhasi (3–80 belgi):</label>
          <input type="text" id="puskasTitleInput" class="form-control" placeholder="Masalan: 35 metrdan super jarima zarbasi!" minlength="3" maxlength="80" required />
        </div>
        <div class="form-group">
          <label class="form-label">Video fayl (max 20 soniya, max 20 MB):</label>
          <div class="pg-upload-zone" style="padding:14px;" onclick="document.getElementById('puskasVideoInput').click()">
            <input type="file" id="puskasVideoInput" accept="video/mp4,video/webm,video/quicktime" style="display:none;" onchange="ExtrasView.onPuskasVideoSelect(event)" />
            <div id="puskasVideoStatus">
              <div class="pg-upload-title" style="font-size:13px;">Gol videosini tanlang</div>
              <div class="pg-upload-sub">MP4 / WebM / MOV • Maksimal 20 soniya</div>
            </div>
          </div>
        </div>
        <div style="display:flex;gap:10px;">
          <button type="submit" id="puskasUploadSubmitBtn" class="pill on" style="flex:1;">Yuklash</button>
          <button type="button" class="pill" onclick="ExtrasView.closePuskasUploadModal()">Bekor qilish</button>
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
      UI.toast("Video hajmi 20 MB dan kichik bo'lishi kerak.", 'error');
      event.target.value = '';
      return;
    }

    this.revokePuskasUrl();
    const url = URL.createObjectURL(file);
    this._puskasVideoUrl = url;
    const statusEl = document.getElementById('puskasVideoStatus');
    if (statusEl) {
      statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--cyan);">Video tekshirilmoqda...</div>`;
    }

    const tempVid = document.createElement('video');
    tempVid.preload = 'metadata';
    tempVid.onloadedmetadata = () => {
      const dur = Math.ceil(tempVid.duration || 0);
      this.revokePuskasUrl();
      if (dur > 20) {
        this._puskasVideoFile = null;
        this._puskasVideoDuration = 0;
        event.target.value = '';
        if (statusEl) {
          statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--loss);">Video ${dur} soniya — maksimal 20 soniya ruxsat etiladi!</div>`;
        }
        UI.toast(`Video ${dur} soniya! Maksimal 20 soniyalik gol yuklash mumkin.`, 'error', 4000);
        return;
      }
      this._puskasVideoFile = file;
      this._puskasVideoDuration = Math.max(1, dur || 15);
      if (statusEl) {
        statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--win);font-weight:600;display:inline-flex;align-items:center;gap:5px;">${UI.icon('check-circle', 14)} <span>${this.escape(file.name)} (${this._puskasVideoDuration}s)</span></div>`;
      }
    };
    tempVid.onerror = () => {
      // Allow upload with fallback duration 15s if browser can't decode codec metadata
      this.revokePuskasUrl();
      this._puskasVideoFile = file;
      this._puskasVideoDuration = 15;
      if (statusEl) {
        statusEl.innerHTML = `<div style="font-size:12.5px;color:var(--win);font-weight:600;display:inline-flex;align-items:center;gap:5px;">${UI.icon('check-circle', 14)} <span>${this.escape(file.name)} (tayyor)</span></div>`;
      }
    };
    tempVid.src = url;
  },

  async submitPuskas(e) {
    e.preventDefault();
    const title = (document.getElementById('puskasTitleInput')?.value || '').trim();
    if (title.length < 3) {
      UI.toast("Sarlavha kamida 3 ta belgidan iborat bo'lishi kerak.", 'warning');
      return;
    }
    if (!this._puskasVideoFile) {
      UI.toast("Iltimos, avval 20 soniyagacha bo'lgan gol videosini tanlang.", 'warning');
      return;
    }
    const btn = document.getElementById('puskasUploadSubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Yuklanmoqda...'; }

    try {
      const fd = new FormData();
      fd.append('title', title);
      fd.append('duration_sec', String(this._puskasVideoDuration || 15));
      fd.append('video', this._puskasVideoFile);
      const res = await API.submitPuskas(fd);
      UI.toast(res.message || 'Puskas goli yuklandi!', 'success', 4200);
      this.closePuskasUploadModal();
      this.openPuskasModal();
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Yuklash'; }
      UI.toast(err.message || 'Videoni yuklashda xatolik', 'error');
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.ExtrasView = ExtrasView;
