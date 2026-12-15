/**
 * Profil (Profile View)
 * eFootball 2026 Mobile UI
 * Features:
 * - NIKNEYM & HOZIRGI HOLAT (#X o'rin • Y ochko)
 * - 2x2 grid (O'ynagan mavsumlar, Eng yaxshi mavsum, W-D-L, GF/GA) with count-up animations
 * - "Tur natijalari" (Round Results) bo'limi:
 *   - Round selector chips
 *   - Matches, real scores, and attached screenshots with lightbox preview
 * - "Mavsumlar tarixi" (Season History) bo'limi:
 *   - Past archived seasons list
 *   - Final standings table & user's historical performance
 * - Admin panel shortcut for authorized admins
 */
const ProfileView = {
  selectedRound: 1,
  allRounds: [],
  _lastProfileSnapshot: null,

  async render(container) {
    const tr = (k, f, v) => (window.I18n ? I18n.t(k, v || {}, f) : f);
    container.innerHTML = `
      <section class="view-section">
        <div class="view-header">
          <div class="view-title-row">
            <svg class="i" viewBox="0 0 24 24">
              <circle cx="12" cy="8" r="4"/>
              <path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>
            </svg>
            <h1>${this.escape(tr('ui.profile.title', 'Profil'))}</h1>
          </div>
          <p class="view-subtitle">${this.escape(tr('ui.profile.subtitle', 'Turnirdagi ishtirokingiz va natijalar tarixi'))}</p>
        </div>

        <div id="profileCardsArea">
          <div style="padding: 32px 16px; text-align: center;">
            <div class="spinner"></div>
            <div class="loading-status-text" style="color: var(--muted); font-size: 13px; font-weight: 500; margin-top: 8px;">
              Profil yuklanmoqda...
            </div>
          </div>
        </div>
      </section>
    `;

    await this.loadProfile();
  },

  async loadProfile() {
    const area = document.getElementById('profileCardsArea');
    if (!area) return;

    const hasAuthCreds = Boolean(
      window.TelegramService?.getInitData() ||
      localStorage.getItem('efootball_admin_token')
    );

    if (!hasAuthCreds) {
      area.innerHTML = `
        <div class="state-box">
          <svg class="i" viewBox="0 0 24 24">
            <circle cx="12" cy="8" r="4"/>
            <path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>
          </svg>
          <h3>Telegram orqali kiring</h3>
          <p>Shaxsiy profil va statistikani ko'rish uchun ilovani Telegram bot ichidan oching yoki ro'yxatdan o'ting.</p>
          <button class="pill on" onclick="App.showRegisterModal()" type="button">
            Ro'yxatdan o'tish
          </button>
          <button class="pill" style="margin-top: 8px;" onclick="UI.openRulesModal()" type="button">
            ${UI.icon('file-text', 14)}
            <span>Qoidalar bilan tanishish</span>
          </button>
        </div>
      `;
      return;
    }

    try {
      const data = await API.getMyProfile();
      const p = data.participant;
      const vip = data.vip || {
        isVip: Boolean(data.isVip),
        vipType: data.vipType || 'none',
        vipExpiresAt: data.vipExpiresAt || null,
        postponeQuota: data.postponeQuota || { used: 0, limit: 0, remaining: 0 }
      };
      const isVip = Boolean(vip.isVip || data.isVip || data.isAdmin);
      const effectiveVipType = (vip.vipType && vip.vipType !== 'none')
        ? vip.vipType
        : ((data.vipType && data.vipType !== 'none') ? data.vipType : (data.isAdmin ? 'permanent' : 'none'));
      const postponeQuota = data.postponeQuota || vip.postponeQuota || {
        used: 0,
        limit: effectiveVipType === 'permanent' ? 4 : (effectiveVipType === 'tournament' ? 2 : 0),
        remaining: effectiveVipType === 'permanent' ? 4 : (effectiveVipType === 'tournament' ? 2 : 0)
      };
      const reigningTitles = Array.isArray(data.reigning_titles)
        ? data.reigning_titles
        : (Array.isArray(p?.reigning_titles) ? p.reigning_titles : []);
      const uclDirectQualified = Boolean(data.ucl_direct_qualified || p?.ucl_direct_qualified);
      if (window.App) {
        window.App.currentUser = p || null;
        window.App.isAdmin = Boolean(data.isAdmin);
        if (typeof data.paidEntryEnabled === 'boolean') {
          window.App.paidEntryEnabled = data.paidEntryEnabled;
        }
        try {
          localStorage.setItem('efootball_current_user', JSON.stringify(p || null));
          localStorage.setItem('efootball_is_admin', window.App.isAdmin ? '1' : '0');
        } catch(e) {}
        window.App.renderHeaderUser();
      }
      const stats = data.stats || {
        total_seasons: 1,
        best_season: '—',
        won: 0,
        drawn: 0,
        lost: 0,
        goals_for: 0,
        goals_against: 0,
        current_points: 0,
        current_rank: '—'
      };

      const tr = (k, f, v) => (window.I18n ? I18n.t(k, v || {}, f) : f);
      const curLang = window.I18n ? I18n.lang : 'uz';
      const langCardHtml = `
        <div class="white-card profile-lang-card" id="profileLangCard">
          <div style="flex:1;min-width:0;">
            <small style="color:var(--cyan);font-weight:700;letter-spacing:0.6px;display:inline-flex;align-items:center;gap:5px;">
              ${UI.icon('settings', 13)}
              <span>${this.escape(tr('ui.profile.languageTitle', 'ILOVA TILI'))}</span>
            </small>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-top:2px;">
              ${this.escape(tr('ui.profile.languageSub', 'Interfeys va Telegram bot xabarlari tili'))}
            </div>
          </div>
          <div class="lang-switch-group">
            <button type="button" class="lang-pill-btn ${curLang === 'uz' ? 'active' : ''}" data-lang-btn="uz" onclick="I18n.setLanguage('uz')">UZ</button>
            <button type="button" class="lang-pill-btn ${curLang === 'pt' ? 'active' : ''}" data-lang-btn="pt" onclick="I18n.setLanguage('pt')">PT</button>
          </div>
        </div>
      `;

      const adminEntryCardHtml = data.isAdmin ? `
        <!-- Admin Panel Navigation Card (Visible ONLY to verified admins) -->
        <div class="white-card admin-entry-card" id="profileAdminCard">
          <div>
            <small style="color: var(--cyan); font-weight: 700; letter-spacing: 0.8px; display:inline-flex; align-items:center; gap:5px;">
              ${UI.icon('shield-check', 13)}
              <span>ADMIN BOSHQARUVI</span>
            </small>
            <b style="font-size: 15px; color: var(--text); display: block; margin-top: 2px;">Liga boshqaruv paneli</b>
          </div>
          <button class="pill on" id="openAdminPanelBtn" style="padding: 8px 14px; font-size: 13px; min-height: 38px;" onclick="App.navigateTo('admin')" type="button">
            ${UI.icon('settings', 14)}
            <span>Admin Panel</span>
          </button>
        </div>
      ` : '';

      const puskasCardHtml = `
        <div class="white-card" id="profilePuskasCard" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div style="flex:1;min-width:0;">
            <small style="color:var(--cyan);font-weight:700;letter-spacing:0.6px;display:inline-flex;align-items:center;gap:5px;">
              ${UI.icon('video', 13)}
              <span>PUSKAS SOVRINI</span>
            </small>
            <b style="font-size:14px;color:#fff;margin-top:2px;display:block;">Eng chiroyli gol (Replay)</b>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-top:2px;">
              Takroriy efirdan maksimal 20 soniyalik gol videosini yuklang
            </div>
          </div>
          <button type="button" class="pill on" id="btnProfilePuskas" style="padding:7px 12px;font-size:12px;min-height:36px;flex-shrink:0;" onclick="if(window.ExtrasView) ExtrasView.openPuskasModal()">
            ${UI.icon('upload', 13)}
            <span>Yuklash</span>
          </button>
        </div>
      `;

      const quickShortcutsHtml = `
        <div class="quick-tools-row" style="margin: 12px 0;">
          <button type="button" class="quick-tool-chip" onclick="if(window.StandingsView) StandingsView.openContactsModal('${this.escape(p?.league_code || App.activeLeagueCode || 'A')}')">
            ${UI.icon('message-circle', 15)}
            <span>Lichkalar</span>
          </button>
          <button type="button" class="quick-tool-chip" onclick="if(window.PlayoffBracketView) PlayoffBracketView.openFullScreenOverlay('UCL')">
            ${UI.icon('trophy', 15)}
            <span>ChL Setka</span>
          </button>
          <button type="button" class="quick-tool-chip" onclick="if(window.ExtrasView) ExtrasView.openPuskasModal()">
            ${UI.icon('video', 15)}
            <span>Puskas</span>
          </button>
        </div>
        <button type="button" class="rules-cta-card" id="btnReadRulesProfile" onclick="UI.openRulesModal()">
          <span class="rules-cta-icon">${UI.icon('file-text', 16)}</span>
          <span class="rules-cta-text">
            <strong>Qoidalar bilan tanishish</strong>
            <small>Rasmiy reglament, o'yin sozlamalari va deadline shartlari</small>
          </span>
          <span class="rules-cta-arrow">${UI.icon('arrow-right', 15)}</span>
        </button>
      `;

      if (!p) {
        area.innerHTML = `
          <div class="state-box">
            <svg class="i" viewBox="0 0 24 24">
              <circle cx="12" cy="8" r="4"/>
              <path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>
            </svg>
            <h3>${this.escape(tr('ui.profile.notRegistered', "Siz hali ro'yxatdan o'tmadingiz"))}</h3>
            <p>${this.escape(tr('ui.profile.notRegisteredSub', 'Turnirda qatnashish uchun liga va klub tanlang.'))}</p>
            <button class="pill on" onclick="App.showRegisterModal()" type="button">
              ${this.escape(tr('ui.profile.registerBtn', "Ro'yxatdan o'tish"))}
            </button>
          </div>
          ${langCardHtml}
          ${puskasCardHtml}
          ${quickShortcutsHtml}
          ${adminEntryCardHtml}
        `;
        return;
      }

      // Check W, D, L opacity classes
      const wClass = stats.won === 0 ? 'wdl-w dimmed-zero' : 'wdl-w';
      const dClass = stats.drawn === 0 ? 'wdl-d dimmed-zero' : 'wdl-d';
      const lClass = stats.lost === 0 ? 'wdl-l dimmed-zero' : 'wdl-l';
      const bestSeasonText = stats.best_season || '—';
      const clubLogoHtml = UI.clubLogoHtml(p.club_logo, p.club_name || p.player_name, p.club_badge_color, 52);
      const divCode = p.league_code || 'A';
      const titlesStripHtml = UI.reigningTitleBadgesHtml(reigningTitles, uclDirectQualified, { compact: false });
      this._lastProfileSnapshot = {
        participant: p,
        stats,
        isVip,
        vipType: effectiveVipType,
        postponeQuota,
        reigningTitles,
        uclDirectQualified,
        leagueCode: divCode
      };

      area.innerHTML = `
        <!-- Card 1: CLUB & NIKNEYM (+ Ko'chma chempionlik nishonlari + Oltin VIP ramka) -->
        <div class="white-card profile-hero-card ${isVip ? 'vip-hero-gold' : ''}">
          <div style="display:flex;align-items:center;gap:12px;width:100%;">
            ${clubLogoHtml}
            <div style="flex:1;min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="admin-badge badge-cyan">${this.escape(divCode)} Liga</span>
                ${isVip ? `<span class="tag-vip tag-vip-crown">${UI.icon('crown', 11)}<span>VIP</span></span>` : ''}
              </div>
              <b class="big" style="margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${this.escape(p.club_name || p.player_name || "Noma'lum")}</b>
              <div style="font-size:12.5px;color:var(--text-secondary);margin-top:2px;">
                ${this.escape(p.player_name || '')}${p.username && p.player_name !== '@' + p.username ? ` • @${this.escape(p.username)}` : ''}
              </div>
            </div>
            <button
              type="button"
              class="profile-card-share-btn ${isVip ? 'is-vip-gold' : ''}"
              id="btnOpenMyStatsCard"
              title="Statistika kartasini yaratish"
              onclick="ProfileView.openMyStatsCard()"
            >
              ${UI.icon('image', 15)}
            </button>
          </div>
          ${titlesStripHtml ? `
            <div class="profile-titles-strip" id="profileReigningTitlesStrip">
              ${titlesStripHtml}
            </div>
          ` : ''}
        </div>

        <!-- VIP Card (Kvota + Barcha imkoniyatlar) -->
        <div class="white-card vip-profile-card vip-profile-card-extended ${isVip ? 'is-vip-active' : ''}">
          <div class="vip-profile-head-row">
            <div style="flex:1;min-width:0;">
              <small style="color:#ffd166;font-weight:700;letter-spacing:0.6px;display:inline-flex;align-items:center;gap:5px;">
                ${UI.icon('crown', 13)}
                <span>${this.escape(tr('ui.profile.vipCardTitle', 'VIP STATUS'))}</span>
              </small>
              <b style="font-size:14px;color:#fff;margin-top:2px;display:block;">
                ${this.escape(isVip ? (effectiveVipType === 'permanent' ? tr('ui.profile.vipActiveSeason', '1 mavsum VIP faol') : tr('ui.profile.vipActiveHalf', 'Yarim mavsum VIP faol')) : tr('ui.profile.vipInactiveTitle', "Kelajak turlar + O'yin ko'chirish"))}
              </b>
              <div style="font-size:11.5px;color:var(--text-secondary);margin-top:2px;">
                ${this.escape(isVip ? "Barcha VIP imtiyozlaringiz faollashtirilgan" : tr('ui.profile.vipInactiveSub', "10 000 so'm / Yarim mavsum • 20 000 so'm / 1 mavsum"))}
              </div>
            </div>
            ${isVip ? `
              <button type="button" class="pill on" style="padding:7px 12px;font-size:12px;min-height:36px;flex-shrink:0;" onclick="if(window.ExtrasView) ExtrasView.openVipFutureRoundsModal('${this.escape(divCode)}')">
                ${this.escape(tr('ui.profile.vipFutureBtn', 'Kelajak turlar'))}
              </button>
            ` : `
              <button type="button" class="pill vip-chip-btn" style="padding:7px 12px;font-size:12px;min-height:36px;flex-shrink:0;" onclick="if(window.ExtrasView) ExtrasView.openVipModal()">
                ${this.escape(tr('ui.profile.vipGetBtn', 'VIP olish'))}
              </button>
            `}
          </div>

          ${isVip && postponeQuota.limit > 0 ? `
            <div class="vip-quota-bar" id="profileVipPostponeQuota">
              <span class="vip-quota-label">${UI.icon('clock', 12)} <span>O'yin ko'chirish kvotasi:</span></span>
              <strong class="vip-quota-val ${postponeQuota.remaining === 0 ? 'is-empty' : ''}">O'yin ko'chirish: ${postponeQuota.remaining} / ${postponeQuota.limit} qoldi</strong>
            </div>
          ` : ''}

          <div class="vip-profile-perks-mini">
            <span>${UI.icon('check', 11)} Kelajak turlar (skrinshot bloklangan)</span>
            <span>${UI.icon('check', 11)} O'yin ko'chirish (2 / 4 marta)</span>
            <span>${UI.icon('check', 11)} Mavsumlararo liga va klubni 1-tanlash</span>
            <span>${UI.icon('check', 11)} Oltin VIP ramka va statistika kartasi</span>
          </div>
        </div>

        ${langCardHtml}
        ${puskasCardHtml}
        ${quickShortcutsHtml}

        <!-- Card 2: HOZIRGI HOLAT -->
        <div class="white-card">
          <div>
            <small>${this.escape(tr('ui.profile.currentStatus', 'HOZIRGI HOLAT'))}</small>
            <b class="sub-big">
              #<span id="cntRank">${stats.current_rank}</span> ${this.escape(tr('ui.profile.rankWord', "o'rin"))} • <span id="cntPts">${stats.current_points}</span> ${this.escape(tr('ui.common.points', 'ochko'))}
            </b>
            ${Number(stats.penalty_points) > 0 ? `
              <div style="margin-top:4px;font-size:11.5px;font-weight:700;color:var(--loss);">
                ${this.escape(tr('ui.profile.penaltyTag', `Jarima: -${stats.penalty_points} ochko`, { pts: stats.penalty_points }))}
              </div>
            ` : ''}
          </div>
        </div>

        <!-- 2x2 Grid -->
        <div class="grid-2col">
          <!-- Card 3: O'YNAGAN MAVSUMLAR -->
          <div class="white-card">
            <small>O'YNAGAN MAVSUMLAR</small>
            <b><span id="cntSeasons">${stats.total_seasons || 1}</span> ta</b>
          </div>

          <!-- Card 4: ENG YAXSHI MAVSUM -->
          <div class="white-card">
            <small>ENG YAXSHI MAVSUM</small>
            <b>${this.escape(bestSeasonText)}</b>
          </div>

          <!-- Card 5: G'ALABA • DURANG • MAG'LUBIYAT -->
          <div class="white-card">
            <small>G'ALABA • DURANG • MAG'LUBIYAT</small>
            <b class="wdl-stat-row">
              <span class="${wClass}" id="cntWon">${stats.won || 0}</span>
              <span style="color: var(--muted); font-weight: 400;">•</span>
              <span class="${dClass}" id="cntDrawn">${stats.drawn || 0}</span>
              <span style="color: var(--muted); font-weight: 400;">•</span>
              <span class="${lClass}" id="cntLost">${stats.lost || 0}</span>
            </b>
          </div>

          <!-- Card 6: URGAN / O'TKAZGAN -->
          <div class="white-card">
            <small>URGAN / O'TKAZGAN</small>
            <b>
              <span id="cntGf">${stats.goals_for || 0}</span>
              <span style="color: var(--muted); font-weight: 400;"> / </span>
              <span id="cntGa">${stats.goals_against || 0}</span>
            </b>
          </div>
        </div>

        <!-- SECTION: TUR NATIJALARI (ROUND RESULTS) -->
        <div class="profile-section-card" id="profileRoundResultsSection">
          <div class="profile-section-title">
            <h4>
              <svg class="i" viewBox="0 0 24 24" style="width: 16px; height: 16px; color: var(--cyan);">
                <rect x="4" y="3" width="16" height="18" rx="2"/>
                <path d="M8 8h8M8 12h8M8 16h5"/>
              </svg>
              Tur natijalari
            </h4>
            <span style="font-size: 11.5px; color: var(--muted);" id="currentRoundIndicator">Yuklanmoqda...</span>
          </div>

          <!-- Round Chips Scroll -->
          <div class="round-chips-scroll" id="profileRoundChips">
            <div style="font-size: 12px; color: var(--muted); padding: 4px;">Turlar yuklanmoqda...</div>
          </div>

          <!-- Matches for Selected Round -->
          <div id="profileRoundMatchesList">
            <div style="padding: 16px; text-align: center;">
              <div class="spinner"></div>
            </div>
          </div>
        </div>

        <!-- SECTION: MAVSUMLAR TARIXI (SEASON ARCHIVES) -->
        <div class="profile-section-card" id="profileSeasonHistorySection">
          <div class="profile-section-title">
            <h4>
              <svg class="i" viewBox="0 0 24 24" style="width: 16px; height: 16px; color: #ffbb00;">
                <circle cx="12" cy="8" r="7"/>
                <polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/>
              </svg>
              Mavsumlar tarixi
            </h4>
            <span style="font-size: 11.5px; color: var(--muted);">Arxiv natijalar</span>
          </div>

          <div id="profileSeasonHistoryList">
            <div style="padding: 16px; text-align: center;">
              <div class="spinner"></div>
            </div>
          </div>
        </div>

        ${adminEntryCardHtml}
      `;

      // Trigger count-up animation for numerical fields
      this.animateCountUp('cntPts', 0, stats.current_points || 0, 500);
      this.animateCountUp('cntWon', 0, stats.won || 0, 500);
      this.animateCountUp('cntDrawn', 0, stats.drawn || 0, 500);
      this.animateCountUp('cntLost', 0, stats.lost || 0, 500);
      this.animateCountUp('cntGf', 0, stats.goals_for || 0, 500);
      this.animateCountUp('cntGa', 0, stats.goals_against || 0, 500);

      // Load Round Results & Season History asynchronously
      await Promise.all([
        this.initRoundResults(),
        this.loadSeasonHistory()
      ]);

    } catch (err) {
      console.error('Profile loading error:', err);
      if (area) {
        area.innerHTML = `
          <div class="state-box">
            <h3 style="color: var(--loss);">Profilni yuklab bo'lmadi</h3>
            <p>${this.escape(err.message || 'Serverga ulanish xatosi')}</p>
            <button class="pill" onclick="ProfileView.loadProfile()" type="button">
              Qayta urinish
            </button>
          </div>
        `;
      }
    }
  },

  async initRoundResults() {
    const chipsContainer = document.getElementById('profileRoundChips');
    const indicator = document.getElementById('currentRoundIndicator');
    const divCode = window.App?.currentUser?.league_code || window.App?.activeLeagueCode || 'A';
    try {
      const matchData = await API.getLeagueMatches(divCode);
      const rounds = (matchData && Array.isArray(matchData.rounds)) ? matchData.rounds : [];
      const currentRound = parseInt(matchData.currentRound, 10) || 1;

      this.allRounds = rounds;
      this.selectedRound = rounds.includes(currentRound) ? currentRound : (rounds[0] || 1);
      this._cachedMatches = Array.isArray(matchData.matches) ? matchData.matches : [];
      this._restrictedMatches = Boolean(matchData.restrictedView);

      if (indicator) {
        indicator.textContent = `${matchData.leagueCode || divCode} Liga • ${currentRound}-tur`;
      }

      if (rounds.length === 0) {
        if (chipsContainer) chipsContainer.innerHTML = '';
        const list = document.getElementById('profileRoundMatchesList');
        if (list) {
          list.innerHTML = `
            <div style="padding: 16px; text-align: center; color: var(--muted); font-size: 13px;">
              Ushbu mavsum uchun hali o'yinlar taqvimi tuzilmagan.
            </div>
          `;
        }
        return;
      }

      if (chipsContainer) {
        chipsContainer.innerHTML = rounds.map(r => `
          <button 
            class="round-chip-btn ${parseInt(r, 10) === parseInt(this.selectedRound, 10) ? 'active' : ''}" 
            onclick="ProfileView.selectRound(${r})" 
            type="button"
          >
            ${r}-tur
          </button>
        `).join('');
      }

      this.renderRoundMatchesList(this.selectedRound);
    } catch (err) {
      console.error('Init round results error:', err);
      const list = document.getElementById('profileRoundMatchesList');
      if (list) {
        list.innerHTML = `<div style="color: var(--loss); font-size: 12px; padding: 10px;">Tur natijalarini yuklab bo'lmadi: ${this.escape(err.message)}</div>`;
      }
    }
  },

  async selectRound(roundNum) {
    this.selectedRound = parseInt(roundNum, 10);
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    const chips = document.querySelectorAll('#profileRoundChips .round-chip-btn');
    chips.forEach(btn => {
      btn.classList.toggle('active', btn.textContent.trim() === `${roundNum}-tur`);
    });

    this.renderRoundMatchesList(this.selectedRound);
  },

  renderRoundMatchesList(roundNum) {
    const list = document.getElementById('profileRoundMatchesList');
    if (!list) return;

    const matches = (this._cachedMatches || []).filter(m => parseInt(m.round, 10) === parseInt(roundNum, 10));

    if (matches.length === 0) {
      list.innerHTML = `
        <div style="padding: 16px; text-align: center; color: var(--muted); font-size: 13px;">
          ${roundNum}-turda o'yin topilmadi.
        </div>
      `;
      return;
    }

    list.innerHTML = matches.map(m => {
      const isConfirmed = m.status === 'finished';
      const isSubmitted = m.status === 'submitted';
      const isDisputed = m.status === 'disputed';

      let statusBadge = '<span style="color: var(--cyan); background: rgba(25, 201, 255, 0.1); padding: 2px 8px; border-radius: 4px; font-weight: 600;">Kutilmoqda</span>';
      if (isConfirmed) {
        statusBadge = '<span style="color: var(--win); background: rgba(45, 224, 138, 0.1); padding: 2px 8px; border-radius: 4px; font-weight: 600;">Tasdiqlangan</span>';
      } else if (isSubmitted) {
        statusBadge = '<span style="color: #ffbb00; background: rgba(255, 187, 0, 0.1); padding: 2px 8px; border-radius: 4px; font-weight: 600;">Kiritildi</span>';
      } else if (isDisputed) {
        statusBadge = '<span style="color: var(--loss); background: rgba(255, 77, 109, 0.1); padding: 2px 8px; border-radius: 4px; font-weight: 600;">E\'tirozli</span>';
      }

      const scoreText = (isConfirmed || isSubmitted) && m.home_score !== null && m.away_score !== null
        ? `${m.home_score} : ${m.away_score}`
        : '- : -';
      const hasScreenshot = Boolean(m.screenshot_url);
      const homeLabel = m.home_club_name || m.home_player_name || 'Mezbon';
      const awayLabel = m.away_club_name || m.away_player_name || 'Mehmon';

      return `
        <div class="round-match-row" style="cursor: pointer;" onclick="if(window.MatchesView) MatchesView.openMatchModal(${m.id})">
          <div class="round-match-header">
            <span style="color: var(--muted); font-weight: 500;">${m.round}-tur uchrashuvi</span>
            ${statusBadge}
          </div>

          <div class="round-match-content">
            <div class="round-match-team" style="text-align: right;">
              <div style="color: var(--white); font-weight: 600;">${this.escape(homeLabel)}</div>
            </div>

            <div class="round-match-score">${scoreText}</div>

            <div class="round-match-team" style="text-align: left;">
              <div style="color: var(--white); font-weight: 600;">${this.escape(awayLabel)}</div>
            </div>
          </div>

          ${hasScreenshot ? `
            <div style="margin-top: 4px; display: flex; align-items: center; justify-content: space-between;">
              <button 
                class="round-screenshot-link" 
                type="button"
                data-url="${this.escape(m.screenshot_url)}"
                data-title="${this.escape(homeLabel + ' vs ' + awayLabel)}"
                onclick="event.stopPropagation(); ProfileView.openScreenshotFromBtn(this)"
              >
                <svg class="i" viewBox="0 0 24 24" style="width: 14px; height: 14px;">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                  <circle cx="8.5" cy="8.5" r="1.5"/>
                  <polyline points="21 15 16 10 5 21"/>
                </svg>
                Skrinshotni ko'rish
              </button>
              <span style="font-size: 11px; color: var(--muted);">Tasdiqlangan rasm</span>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  },

  async loadSeasonHistory() {
    const list = document.getElementById('profileSeasonHistoryList');
    if (!list) return;

    try {
      const data = await API.getSeasonsHistory();
      const archives = (data && Array.isArray(data.archives)) ? data.archives : [];

      if (archives.length === 0) {
        list.innerHTML = `
          <div style="padding: 14px; text-align: center; color: var(--muted); font-size: 13px; line-height: 1.5;">
            Hozircha yakunlangan avvalgi mavsumlar mavjud emas.<br>
            <span style="font-size: 12px; color: var(--cyan);">Joriy mavsum davom etmoqda.</span>
          </div>
        `;
        return;
      }

      list.innerHTML = archives.map(a => {
        const completedDate = a.completed_at ? new Date(a.completed_at).toLocaleDateString('uz-UZ') : '';
        return `
          <div class="season-archive-card" onclick="ProfileView.openArchiveModal(${a.id})">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
              <b style="font-size: 14px; color: var(--white);">${this.escape(a.league_name)}</b>
              <span style="font-size: 11px; color: var(--muted);">${completedDate}</span>
            </div>
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: 12px;">
              <span style="color: #ffbb00; display: inline-flex; align-items: center; gap: 5px;">
                ${UI.icon('trophy', 13)}
                <span>Chempion: <b>${this.escape(a.winner_name || 'Noma\'lum')}</b></span>
              </span>
              <span style="color: var(--cyan); font-weight: 600;">Jadval</span>
            </div>
          </div>
        `;
      }).join('');

    } catch (err) {
      console.error('Load season history error:', err);
      list.innerHTML = `
        <div style="padding: 12px; text-align: center; color: var(--loss); font-size: 12px;">
          Mavsumlar tarixini yuklab bo'lmadi: ${this.escape(err.message)}
        </div>
      `;
    }
  },

  async openArchiveModal(archiveId) {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    try {
      const data = await API.getSeasonArchive(archiveId);
      const archive = data.archive;
      if (!archive) return;

      const rawStandings = Array.isArray(archive.standings) ? archive.standings : [];
      // Only keep real, non-empty archived participants
      const standings = rawStandings.filter(s => s && s.player_name && String(s.player_name).trim().length > 0);

      const currentUser = window.App?.currentUser;
      const myParticipantId = currentUser?.id;
      const myName = currentUser?.player_name;

      // Find current user's performance in this archived season (without exposing telegram_id)
      const isMeStanding = (s) => Boolean(
        (myParticipantId && (s.participant_id === myParticipantId || s.id === myParticipantId)) ||
        (myName && s.player_name && s.player_name.toLowerCase() === myName.toLowerCase())
      );
      const myArchivedStat = standings.find(isMeStanding);

      const tableRows = standings.map((s, idx) => {
        const isMe = isMeStanding(s);
        const rowBg = isMe ? 'background: rgba(25, 201, 255, 0.16);' : (idx % 2 === 1 ? 'background: rgba(255, 255, 255, 0.02);' : '');
        const rankColor = idx === 0 ? 'color: #ffbb00; font-weight: 700;' : (idx === 1 ? 'color: #c0c0c0; font-weight: 700;' : (idx === 2 ? 'color: #cd7f32; font-weight: 700;' : 'color: var(--muted);'));

        return `
          <tr style="border-bottom: 1px solid rgba(255,255,255,0.06); ${rowBg}">
            <td style="padding: 10px 4px; text-align: center; ${rankColor}">#${idx + 1}</td>
            <td style="padding: 10px 6px; text-align: left; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
              <span style="color: ${isMe ? 'var(--cyan)' : '#ffffff'}; font-weight: ${isMe ? '700' : '600'}; font-size: 13px;">${this.escape(s.player_name)}</span>
            </td>
            <td style="padding: 10px 4px; text-align: center; color: var(--muted); font-size: 12.5px;">${s.played || (s.won + s.drawn + s.lost) || 0}</td>
            <td style="padding: 10px 4px; text-align: center; color: var(--win); font-weight: 600; font-size: 12.5px;">${s.won || 0}</td>
            <td style="padding: 10px 4px; text-align: center; color: var(--draw); font-size: 12.5px;">${s.drawn || 0}</td>
            <td style="padding: 10px 4px; text-align: center; color: var(--loss); font-size: 12.5px;">${s.lost || 0}</td>
            <td style="padding: 10px 4px; text-align: center; color: var(--muted); font-size: 12px;">${s.goals_for || 0}:${s.goals_against || 0}</td>
            <td style="padding: 10px 6px; text-align: center; font-weight: 700; color: #ffffff; font-size: 13.5px;">${s.points || 0}</td>
          </tr>
        `;
      }).join('');

      const modalHtml = `
        <div class="modal-overlay" id="seasonArchiveModal" onclick="if(event.target===this) ProfileView.closeModal('seasonArchiveModal')">
          <div class="modal-dialog" style="max-width: 440px; width: 92%; padding: 20px 16px;">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 14px;">
              <div>
                <span style="font-size: 11px; color: var(--cyan); font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Arxiv Mavsum</span>
                <h3 style="font-size: 18px; color: #ffffff; margin: 2px 0 0;">${this.escape(archive.league_name)}</h3>
                <div style="font-size: 12px; color: var(--muted); margin-top: 2px;">Tugallangan: ${archive.completed_at ? new Date(archive.completed_at).toLocaleDateString('uz-UZ') : ''}</div>
              </div>
              <button 
                onclick="ProfileView.closeModal('seasonArchiveModal')" 
                style="background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.12); color: var(--muted); width: 32px; height: 32px; border-radius: 50%; cursor: pointer; display: flex; align-items: center; justify-content: center;"
                type="button"
                aria-label="Yopish"
              >
                ${UI.icon('x', 15)}
              </button>
            </div>

            <!-- Winner Highlight (Only player nickname, no club) -->
            <div style="background: rgba(255, 187, 0, 0.08); border: 1px solid rgba(255, 187, 0, 0.25); border-radius: 12px; padding: 12px 14px; margin-bottom: 14px; display: flex; align-items: center; gap: 12px; text-align: left;">
              <span style="color:#ffbb00;display:inline-flex;">${UI.icon('trophy', 26)}</span>
              <div>
                <div style="font-size: 11px; color: #ffbb00; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Mavsum Chempioni</div>
                <div style="font-size: 16px; font-weight: 700; color: #ffffff; margin-top: 2px;">${this.escape(archive.winner_name || 'Noma\'lum')}</div>
              </div>
            </div>

            ${myArchivedStat ? `
              <!-- User Performance in this season -->
              <div style="background: rgba(25, 201, 255, 0.08); border: 1px solid rgba(25, 201, 255, 0.25); border-radius: 12px; padding: 12px 14px; margin-bottom: 14px; text-align: left;">
                <div style="font-size: 11px; color: var(--cyan); font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Sizning ushbu mavsumdagi natijangiz:</div>
                <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 6px; font-size: 13.5px; font-weight: 600; color: #ffffff;">
                  <span>O'rin: <b style="color: var(--cyan);">#${standings.indexOf(myArchivedStat) + 1}</b></span>
                  <span>Ochko: <b>${myArchivedStat.points || 0}</b></span>
                  <span>G': <b style="color:var(--win);">${myArchivedStat.won || 0}</b> D: <b style="color:var(--draw);">${myArchivedStat.drawn || 0}</b> M: <b style="color:var(--loss);">${myArchivedStat.lost || 0}</b></span>
                </div>
              </div>
            ` : ''}

            <!-- Standings Table -->
            <div style="overflow-x: auto; margin-bottom: 16px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.08); background: rgba(0,0,0,0.25);">
              <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
                <thead>
                  <tr style="background: rgba(255,255,255,0.06); color: var(--muted); text-transform: uppercase; font-size: 10.5px; letter-spacing: 0.3px;">
                    <th style="padding: 8px 4px; text-align: center;">#</th>
                    <th style="padding: 8px 6px; text-align: left;">O'yinchi</th>
                    <th style="padding: 8px 4px; text-align: center;">O'</th>
                    <th style="padding: 8px 4px; text-align: center;">G'</th>
                    <th style="padding: 8px 4px; text-align: center;">D</th>
                    <th style="padding: 8px 4px; text-align: center;">M</th>
                    <th style="padding: 8px 4px; text-align: center;">Gol</th>
                    <th style="padding: 8px 6px; text-align: center;">Ochko</th>
                  </tr>
                </thead>
                <tbody>
                  ${tableRows || '<tr><td colspan="8" style="padding: 16px; text-align: center; color: var(--muted);">Jadval ma\'lumoti mavjud emas</td></tr>'}
                </tbody>
              </table>
            </div>

            <button class="pill on" onclick="ProfileView.closeModal('seasonArchiveModal')" type="button" style="width: 100%; min-height: 44px; font-size: 14px; font-weight: 600;">
              Yopish
            </button>
          </div>
        </div>
      `;

      this.closeModal('seasonArchiveModal');
      document.body.insertAdjacentHTML('beforeend', modalHtml);

    } catch (err) {
      UI.toast("Mavsum arxivini yuklab bo'lmadi: " + (err.message || 'Xatolik'), 'error');
    }
  },

  openScreenshotFromBtn(btn) {
    if (!btn) return;
    const url = btn.getAttribute('data-url') || '';
    const title = btn.getAttribute('data-title') || "O'yin skrinshoti";
    this.openScreenshotModal(url, title);
  },

  openScreenshotModal(imageUrl, title = 'O\'yin skrinshoti') {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    const modalHtml = `
      <div class="modal-overlay" id="screenshotPreviewModal" onclick="if(event.target===this) ProfileView.closeModal('screenshotPreviewModal')">
        <div class="modal-dialog" style="max-width: 440px; width: 92%; padding: 18px 16px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; text-align: left;">
            <div>
              <span style="font-size: 11px; color: var(--cyan); font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">O'yin skrinshoti</span>
              <h3 style="font-size: 15px; font-weight: 700; color: #ffffff; margin: 2px 0 0;">${this.escape(title)}</h3>
            </div>
            <button 
              onclick="ProfileView.closeModal('screenshotPreviewModal')" 
              style="background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.12); color: var(--muted); width: 32px; height: 32px; border-radius: 50%; cursor: pointer; display: flex; align-items: center; justify-content: center;"
              type="button"
              aria-label="Yopish"
            >
              ${UI.icon('x', 15)}
            </button>
          </div>

          <div style="border-radius: 12px; overflow: hidden; background: #000000; border: 1px solid rgba(255,255,255,0.1); margin-bottom: 14px; display: flex; align-items: center; justify-content: center; min-height: 200px; max-height: 68vh;">
            <img 
              src="${this.escape(imageUrl)}" 
              style="width: 100%; height: auto; max-height: 65vh; object-fit: contain; display: block; border-radius: 10px;" 
              alt="O'yin skrinshoti" 
              onload="this.style.display='block'; var err = document.getElementById('screenshotErrorBox'); if(err) err.style.display='none';"
              onerror="this.style.display='none'; var err = document.getElementById('screenshotErrorBox'); if(err) err.style.display='flex';"
            />
            <div id="screenshotErrorBox" style="display: none; flex-direction: column; align-items: center; justify-content: center; padding: 36px 16px; text-align: center; gap: 8px;">
              <svg class="i" viewBox="0 0 24 24" style="width: 36px; height: 36px; color: var(--loss);">
                <circle cx="12" cy="12" r="10"/>
                <line x1="12" y1="8" x2="12" y2="12"/>
                <line x1="12" y1="16" x2="12.01" y2="16"/>
              </svg>
              <div style="font-size: 14px; font-weight: 700; color: #ffffff;">Skrinshot yuklanmadi</div>
              <div style="font-size: 12px; color: var(--muted); line-height: 1.4; max-width: 260px;">Ushbu o'yin skrinshoti serverda topilmadi yoki yuklashda xatolik yuz berdi.</div>
            </div>
          </div>

          <button class="pill on" onclick="ProfileView.closeModal('screenshotPreviewModal')" type="button" style="width: 100%; min-height: 44px; font-size: 14px; font-weight: 600;">
            Yopish
          </button>
        </div>
      </div>
    `;

    this.closeModal('screenshotPreviewModal');
    document.body.insertAdjacentHTML('beforeend', modalHtml);
  },

  closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
      modal.classList.add('closing');
      setTimeout(() => modal.remove(), 180);
    }
  },

  animateCountUp(id, start, end, duration) {
    const el = document.getElementById(id);
    if (!el || isNaN(end) || end <= 0) return;

    const startTime = performance.now();

    function step(currentTime) {
      const elapsed = currentTime - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const current = Math.floor(start + (end - start) * (progress * (2 - progress)));
      el.textContent = current;

      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        el.textContent = end;
      }
    }

    requestAnimationFrame(step);
  },

  openMyStatsCard() {
    if (!this._lastProfileSnapshot) {
      UI.toast("Avval profil ma'lumotlari yuklansin.", 'info');
      return;
    }
    if (window.CardGenerator && typeof CardGenerator.showPlayerStatsModal === 'function') {
      CardGenerator.showPlayerStatsModal(this._lastProfileSnapshot);
    } else {
      UI.toast("Statistika kartasi moduli yuklanmadi.", 'warning');
    }
  },

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.ProfileView = ProfileView;
