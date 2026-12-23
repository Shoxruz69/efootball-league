/**
 * Hall of Champions ("Chempionlar zali") — Variant 1: "Kuboklar Galereyasi"
 * - Zero emojis in DOM (strictly Lucide SVG icons via UI.icon)
 * - Pure Dark Mode tokens (#050508, #10131e, #171b2b, #1569ff, #19c9ff, #ffb703, #2de08a)
 * - Zero VIP prices anywhere
 * - GPU-accelerated (transform/opacity only) animations respecting prefers-reduced-motion
 * - Mobile-first (360px - 430px), zero horizontal overflow
 */
const HallOfChampionsView = {
  activeTab: 'current', // 'current' | 'history'
  data: null,
  loading: false,
  error: null,
  expandedSeasons: new Set(),
  _championIndex: new Map(),
  _backBtnHandler: null,
  _container: null,

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  escape(str) {
    return window.UI ? UI.escape(str) : String(str || '');
  },

  hapticLight() {
    try {
      if (window.Telegram?.WebApp?.HapticFeedback?.impactOccurred) {
        window.Telegram.WebApp.HapticFeedback.impactOccurred('light');
      } else if (window.TelegramService?.haptic) {
        window.TelegramService.haptic('selection');
      }
    } catch (e) {}
  },

  bindBackButton() {
    this.unbindBackButton();
    const bb = window.Telegram?.WebApp?.BackButton;
    if (!bb) return;
    this._backBtnHandler = () => this.goBack();
    try {
      bb.onClick(this._backBtnHandler);
      bb.show();
    } catch (e) {}
  },

  unbindBackButton() {
    const bb = window.Telegram?.WebApp?.BackButton;
    if (!bb) return;
    try {
      if (this._backBtnHandler) {
        bb.offClick(this._backBtnHandler);
        this._backBtnHandler = null;
      }
      bb.hide();
    } catch (e) {}
  },

  unmount() {
    this.unbindBackButton();
  },

  goBack() {
    this.hapticLight();
    this.unbindBackButton();
    if (window.App) {
      App.navigateTo('standings');
    }
  },

  formatSeasonShort(raw) {
    const str = String(raw || '').trim();
    if (!str) return '1-mavsum';
    // Keep clean compact form inside topbar pill
    return str.length > 22 ? `${str.slice(0, 21)}...` : str;
  },

  formatDateShort(raw) {
    if (!raw) return '';
    try {
      const d = new Date(raw);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleDateString(window.I18n?.getLang?.() === 'en' ? 'en-US' : (window.I18n?.getLang?.() === 'pt' ? 'pt-BR' : 'uz-UZ'), {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    } catch (e) {
      return '';
    }
  },

  formatHandle(champ) {
    if (!champ) return '';
    if (champ.username) return `@${String(champ.username).replace(/^@+/, '')}`;
    const pname = String(champ.player_name || '').trim();
    if (pname && pname !== champ.club_name) return pname;
    return '';
  },

  registerChampionForTap(champ) {
    if (!champ) return '';
    const key = `c_${this._championIndex.size + 1}`;
    this._championIndex.set(key, champ);
    return key;
  },

  async render(container) {
    this._container = container;
    this.bindBackButton();
    this.loading = true;
    this.error = null;

    container.innerHTML = this.renderShellHtml(true);
    await this.loadData();
  },

  async loadData() {
    this.loading = true;
    this.error = null;
    try {
      const res = await API.getHallOfChampions();
      this.data = res && res.success ? res : {
        success: true,
        current_season: '1-mavsum',
        current: { ucl: null, challenge: null, leagues: [] },
        history: []
      };
      // Expand most recent archived season by default if history exists
      if (Array.isArray(this.data.history) && this.data.history.length > 0 && this.expandedSeasons.size === 0) {
        this.expandedSeasons.add(String(this.data.history[0].season || '0'));
      }
    } catch (err) {
      console.error('[HallOfChampionsView] Load error:', err);
      this.error = err.message || this.tr('ui.hall.loadError', "Chempionlar zalini yuklab bo'lmadi");
    } finally {
      this.loading = false;
      this.paint();
    }
  },

  paint() {
    if (!this._container) return;
    this._championIndex.clear();
    this._container.innerHTML = this.renderShellHtml(false);
    this.enhanceHeroMotion();
  },

  enhanceHeroMotion() {
    if (!window.Motion || typeof Motion.attachTilt !== 'function') return;
    const heroEl = document.querySelector('#hocPanelContainer .hoc-hero-card');
    if (heroEl) {
      Motion.attachTilt(heroEl, 6);
    }
  },

  renderGoldSparksHtml() {
    const specs = [
      { sx: '12%', sz: '2.5px', dur: '5.4s', del: '0s', drift: '8px' },
      { sx: '24%', sz: '3px', dur: '6.2s', del: '-1.8s', drift: '-10px' },
      { sx: '36%', sz: '2px', dur: '4.9s', del: '-3.1s', drift: '12px' },
      { sx: '48%', sz: '3.5px', dur: '6.8s', del: '-0.9s', drift: '-7px' },
      { sx: '60%', sz: '2.5px', dur: '5.7s', del: '-2.4s', drift: '9px' },
      { sx: '71%', sz: '3px', dur: '6.1s', del: '-4.2s', drift: '-11px' },
      { sx: '82%', sz: '2px', dur: '5.2s', del: '-1.3s', drift: '6px' },
      { sx: '90%', sz: '3px', dur: '6.5s', del: '-3.7s', drift: '-8px' },
      { sx: '18%', sz: '2px', dur: '5.9s', del: '-2.9s', drift: '10px' }
    ];
    return `
      <div class="hoc-gold-sparks" aria-hidden="true">
        ${specs.map(s => `<span class="hoc-gold-spark" style="--sx:${s.sx};--sz:${s.sz};--dur:${s.dur};--del:${s.del};--drift:${s.drift};"></span>`).join('')}
      </div>
    `;
  },

  switchTab(tab) {
    const next = tab === 'history' ? 'history' : 'current';
    if (next === this.activeTab && !this.loading) return;
    this.hapticLight();
    this.activeTab = next;

    const indicator = document.getElementById('hocTabIndicator');
    if (indicator) {
      indicator.style.transform = next === 'history' ? 'translate3d(100%, 0, 0)' : 'translate3d(0, 0, 0)';
    }
    document.querySelectorAll('.hoc-tab-btn').forEach((btn) => {
      const isAct = btn.getAttribute('data-hoc-tab') === next;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });

    const panel = document.getElementById('hocPanelContainer');
    if (panel) {
      this._championIndex.clear();
      panel.classList.remove('hoc-panel-enter');
      panel.innerHTML = next === 'history' ? this.renderHistoryTabHtml() : this.renderCurrentTabHtml();
      // Trigger GPU cross-fade + 8px slide cleanly
      void panel.offsetWidth;
      panel.classList.add('hoc-panel-enter');
      if (next === 'current') {
        this.enhanceHeroMotion();
      }
    }
  },

  toggleSeason(seasonKey) {
    this.hapticLight();
    const k = String(seasonKey || '');
    if (this.expandedSeasons.has(k)) {
      this.expandedSeasons.delete(k);
    } else {
      this.expandedSeasons.add(k);
    }
    const card = document.querySelector(`[data-hoc-season="${CSS.escape ? CSS.escape(k) : k.replace(/"/g, '\\"')}"]`);
    if (card) {
      card.classList.toggle('is-open', this.expandedSeasons.has(k));
    } else {
      const panel = document.getElementById('hocPanelContainer');
      if (panel) {
        this._championIndex.clear();
        panel.innerHTML = this.renderHistoryTabHtml();
      }
    }
  },

  renderShellHtml(isSkeleton) {
    const seasonLabel = this.formatSeasonShort(this.data?.current_season || '1-mavsum');
    const historyCount = Array.isArray(this.data?.history) ? this.data.history.length : 0;
    const isHistory = this.activeTab === 'history';

    return `
      <section class="view-section hoc-section" id="hallOfChampionsSection">
        <!-- 1. Top Bar: Back + Current Season Pill -->
        <div class="hoc-topbar">
          <button type="button" class="hoc-back-btn hoc-pressable" id="btnHocBack" onclick="HallOfChampionsView.goBack()">
            ${UI.icon('arrow-left', 15)}
            <span>${this.escape(this.tr('ui.hall.back', 'Orqaga'))}</span>
          </button>

          <span class="hoc-season-pill" id="hocSeasonPill">
            ${UI.icon('trophy', 13)}
            <span>${this.escape(seasonLabel)}</span>
          </span>
        </div>

        <!-- 2. Gallery Heading -->
        <div class="hoc-heading-block">
          <h1 class="hoc-title">${this.escape(this.tr('ui.hall.title', 'Chempionlar zali'))}</h1>
          <p class="hoc-subtitle">${this.escape(this.tr('ui.hall.subtitle', 'Kuboklar galereyasi va rasmiy chempionlar'))}</p>
        </div>

        <!-- 3. Sliding-Pill Tab Bar (Amaldagi | Tarix) -->
        <div class="hoc-tabs" role="tablist" aria-label="${this.escape(this.tr('ui.hall.title', 'Chempionlar zali'))}">
          <div class="hoc-tab-indicator" id="hocTabIndicator" style="transform: ${isHistory ? 'translate3d(100%, 0, 0)' : 'translate3d(0, 0, 0)'};"></div>
          <button
            type="button"
            class="hoc-tab-btn ${!isHistory ? 'is-active' : ''}"
            data-hoc-tab="current"
            role="tab"
            aria-selected="${!isHistory ? 'true' : 'false'}"
            onclick="HallOfChampionsView.switchTab('current')"
          >
            ${UI.icon('trophy', 14)}
            <span>${this.escape(this.tr('ui.hall.tabCurrent', 'Amaldagi'))}</span>
          </button>
          <button
            type="button"
            class="hoc-tab-btn ${isHistory ? 'is-active' : ''}"
            data-hoc-tab="history"
            role="tab"
            aria-selected="${isHistory ? 'true' : 'false'}"
            onclick="HallOfChampionsView.switchTab('history')"
          >
            ${UI.icon('history', 14)}
            <span>${this.escape(this.tr('ui.hall.tabHistory', 'Tarix'))}</span>
            ${historyCount > 0 ? `<span class="hoc-tab-count">${historyCount}</span>` : ''}
          </button>
        </div>

        <!-- 4. Active Panel / Skeleton / Error -->
        <div class="hoc-panel hoc-panel-enter" id="hocPanelContainer">
          ${isSkeleton ? this.renderSkeletonHtml() : (this.error ? this.renderErrorHtml() : (isHistory ? this.renderHistoryTabHtml() : this.renderCurrentTabHtml()))}
        </div>
      </section>
    `;
  },

  renderSkeletonHtml() {
    return `
      <div class="hoc-skeleton" aria-busy="true" aria-label="${this.escape(this.tr('ui.common.loading', 'Yuklanmoqda...'))}">
        <div class="hoc-skel-box hoc-skel-hero"></div>
        <div class="hoc-skel-box hoc-skel-challenge"></div>
        <div class="hoc-skel-grid">
          <div class="hoc-skel-box hoc-skel-league"></div>
          <div class="hoc-skel-box hoc-skel-league"></div>
          <div class="hoc-skel-box hoc-skel-league"></div>
          <div class="hoc-skel-box hoc-skel-league"></div>
        </div>
      </div>
    `;
  },

  renderErrorHtml() {
    return `
      <div class="state-box hoc-empty-card">
        <div class="hoc-empty-icon is-error">${UI.icon('alert-circle', 24)}</div>
        <h3>${this.escape(this.tr('ui.hall.loadError', "Chempionlar zalini yuklab bo'lmadi"))}</h3>
        <p>${this.escape(this.error || '')}</p>
        <button type="button" class="pill on" onclick="HallOfChampionsView.loadData()">
          ${UI.icon('refresh-cw', 14)}
          <span>${this.escape(this.tr('ui.common.retry', 'Qayta urinish'))}</span>
        </button>
      </div>
    `;
  },

  renderCurrentTabHtml() {
    const current = this.data?.current || { ucl: null, challenge: null, leagues: [] };
    const leagues = Array.isArray(current.leagues) ? current.leagues : [];

    return `
      <div class="hoc-current-stack">
        ${this.renderHeroUclCardHtml(current.ucl)}
        ${this.renderChallengeCardHtml(current.challenge)}
        ${this.renderLeagueChampionsGridHtml(leagues)}
      </div>
    `;
  },

  renderHeroUclCardHtml(ucl) {
    const badgeLbl = this.escape(this.tr('ui.hall.uclBadge', 'ChL Chempioni'));
    const vipRewardLbl = this.escape(this.tr('ui.hall.rewardVipSeason', '1 mavsum bepul VIP'));
    const seasonText = this.escape(this.formatSeasonShort(ucl?.season_label || this.data?.current_season || '1-mavsum'));

    const silhouetteSvg = `
      <svg class="hoc-hero-silhouette" viewBox="0 0 120 120" aria-hidden="true">
        <path d="M36 20 H84 L79 58 C77 77 69 89 60 91 C51 89 43 77 41 58 Z" fill="currentColor" opacity="0.22"/>
        <path d="M37 26 C15 20 14 60 35 71" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" opacity="0.28"/>
        <path d="M83 26 C105 20 106 60 85 71" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" opacity="0.28"/>
        <path d="M52 90 H68 L66 106 H54 Z" fill="currentColor" opacity="0.25"/>
        <path d="M38 106 H82 L87 116 H33 Z" fill="currentColor" opacity="0.28"/>
      </svg>
    `;

    if (!ucl) {
      return `
        <div class="hoc-hero-card hoc-stagger is-pending" style="--delay: 0ms;">
          <div class="hoc-hero-border-glow" aria-hidden="true"></div>
          ${this.renderGoldSparksHtml()}
          ${silhouetteSvg}
          <div class="hoc-hero-top">
            <span class="hoc-gold-pill">
              <span class="hoc-breathe-icon">${UI.icon('trophy', 13)}</span>
              <span>${badgeLbl}</span>
            </span>
            <span class="hoc-mini-season">${seasonText}</span>
          </div>
          <div class="hoc-hero-center">
            <div class="hoc-hero-crest-ring is-pending">
              <span class="hoc-breathe-icon">${UI.icon('trophy', 26)}</span>
            </div>
            <div class="hoc-hero-identity">
              <strong class="hoc-hero-club is-pending-text">${this.escape(this.tr('ui.hall.pendingTitle', 'Kutilmoqda...'))}</strong>
              <span class="hoc-hero-pending-sub">${this.escape(this.tr('ui.hall.pendingUclSub', "Mavsum yakunida Chempionlar Ligasi g'olibi shu yerda e'lon qilinadi"))}</span>
            </div>
          </div>
          <div class="hoc-hero-chips">
            <span class="hoc-chip is-gold">${UI.icon('crown', 11)}<span>${vipRewardLbl}</span></span>
            <span class="hoc-chip">${UI.icon('calendar-days', 11)}<span>${seasonText}</span></span>
          </div>
        </div>
      `;
    }

    const tapKey = this.registerChampionForTap(ucl);
    const handle = this.formatHandle(ucl);
    const statChip = ucl.stats
      ? `<span class="hoc-chip is-cyan">${UI.icon('bar-chart-2', 11)}<span>${this.escape(this.tr('ui.hall.statPts', `${ucl.stats.points} ochko`, { pts: ucl.stats.points }))} • ${this.escape(this.tr('ui.hall.statPlayed', `${ucl.stats.played} o'yin`, { played: ucl.stats.played }))}</span></span>`
      : '';

    return `
      <button
        type="button"
        class="hoc-hero-card hoc-stagger hoc-pressable"
        style="--delay: 0ms;"
        onclick="HallOfChampionsView.openChampionModal('${tapKey}')"
      >
        <div class="hoc-hero-border-glow" aria-hidden="true"></div>
        ${this.renderGoldSparksHtml()}
        ${silhouetteSvg}
        <div class="hoc-hero-top">
          <span class="hoc-gold-pill">
            <span class="hoc-breathe-icon">${UI.icon('trophy', 13)}</span>
            <span>${badgeLbl}</span>
          </span>
          <span class="hoc-mini-season">${seasonText}</span>
        </div>

        <div class="hoc-hero-center">
          <div class="hoc-hero-crest-ring">
            ${UI.clubLogoHtml(ucl.club_logo, ucl.club_name, ucl.club_badge_color, 52, ucl.club_short)}
          </div>
          <div class="hoc-hero-identity">
            <strong class="hoc-hero-club">${this.escape(ucl.club_name)}</strong>
            ${handle ? `<span class="hoc-hero-handle">${this.escape(handle)}</span>` : ''}
          </div>
          <span class="hoc-card-chevron">${UI.icon('chevron-right', 16)}</span>
        </div>

        <div class="hoc-hero-chips">
          <span class="hoc-chip is-gold">${UI.icon('crown', 11)}<span>${vipRewardLbl}</span></span>
          <span class="hoc-chip">${UI.icon('calendar-days', 11)}<span>${seasonText}</span></span>
          ${statChip}
        </div>
      </button>
    `;
  },

  renderChallengeCardHtml(ch) {
    const chBadge = this.escape(this.tr('ui.hall.challengeBadge', "CHELLENJ G'OLIBI"));
    const ticketBadge = this.escape(this.tr('ui.hall.chlTicketBadge', "ChL yo'llanma"));

    if (!ch) {
      return `
        <div class="hoc-challenge-card hoc-stagger is-pending" style="--delay: 55ms;">
          <div class="hoc-ch-left">
            <div class="hoc-ch-crest is-pending">
              ${UI.icon('shield', 20)}
            </div>
            <div class="hoc-ch-info">
              <span class="hoc-ch-eyebrow">${UI.icon('award', 11)}<span>${chBadge}</span></span>
              <strong class="hoc-ch-club is-pending-text">${this.escape(this.tr('ui.hall.pendingTitle', 'Kutilmoqda...'))}</strong>
              <span class="hoc-ch-sub">${this.escape(this.tr('ui.hall.pendingChallengeSub', "Chellenj Liga g'olibi keyingi mavsum ChL yo'llanmasini oladi"))}</span>
            </div>
          </div>
          <span class="hoc-ticket-pill">
            ${UI.icon('ticket', 11)}
            <span>${ticketBadge}</span>
          </span>
        </div>
      `;
    }

    const tapKey = this.registerChampionForTap(ch);
    const handle = this.formatHandle(ch);

    return `
      <button
        type="button"
        class="hoc-challenge-card hoc-stagger hoc-pressable"
        style="--delay: 55ms;"
        onclick="HallOfChampionsView.openChampionModal('${tapKey}')"
      >
        <div class="hoc-ch-left">
          <div class="hoc-ch-crest">
            ${UI.clubLogoHtml(ch.club_logo, ch.club_name, ch.club_badge_color, 40, ch.club_short)}
          </div>
          <div class="hoc-ch-info">
            <span class="hoc-ch-eyebrow">${UI.icon('award', 11)}<span>${chBadge}</span></span>
            <strong class="hoc-ch-club">${this.escape(ch.club_name)}</strong>
            ${handle ? `<span class="hoc-ch-handle">${this.escape(handle)}</span>` : ''}
          </div>
        </div>
        <span class="hoc-ticket-pill">
          ${UI.icon('ticket', 11)}
          <span>${ticketBadge}</span>
        </span>
      </button>
    `;
  },

  renderLeagueChampionsGridHtml(leagues) {
    const items = leagues.length > 0 ? leagues : ['A', 'B', 'C', 'D'].map((code) => ({
      title_key: `league_${code}`,
      league_code: code,
      league_name: window.I18n?.formatLeague ? I18n.formatLeague(code) : `${code} Liga`,
      is_pending: true
    }));

    const cardsHtml = items.map((item, idx) => {
      const delayMs = 110 + idx * 55;
      const lgLabel = window.I18n?.formatLeague && item.league_code
        ? I18n.formatLeague(item.league_code)
        : (item.league_name || `${item.league_code || ''} Liga`);

      if (item.is_pending || !item.club_name) {
        return `
          <div class="hoc-league-card hoc-stagger is-pending" style="--delay: ${delayMs}ms;">
            <div class="hoc-lg-top">
              <span class="hoc-lg-tag">${this.escape(lgLabel)}</span>
              <span class="hoc-lg-medal is-muted">${UI.icon('award', 14)}</span>
            </div>
            <div class="hoc-lg-body">
              <div class="hoc-lg-crest is-pending">${UI.icon('clock', 18)}</div>
              <strong class="hoc-lg-club is-pending-text">${this.escape(this.tr('ui.hall.pendingLeagueSub', 'Kutilmoqda...'))}</strong>
              <span class="hoc-lg-handle">&nbsp;</span>
            </div>
            <div class="hoc-lg-foot is-muted">
              <span>${this.escape(this.tr('ui.hall.rewardVipHalf', 'Yarim mavsum bepul VIP'))}</span>
            </div>
          </div>
        `;
      }

      const tapKey = this.registerChampionForTap(item);
      const handle = this.formatHandle(item);
      const footText = item.stats
        ? `${this.tr('ui.hall.statPts', `${item.stats.points} ochko`, { pts: item.stats.points })} • ${this.tr('ui.hall.statPlayed', `${item.stats.played} o'yin`, { played: item.stats.played })}`
        : this.tr('ui.hall.rewardVipHalf', 'Yarim mavsum bepul VIP');

      return `
        <button
          type="button"
          class="hoc-league-card hoc-stagger hoc-pressable"
          style="--delay: ${delayMs}ms;"
          onclick="HallOfChampionsView.openChampionModal('${tapKey}')"
        >
          <div class="hoc-lg-top">
            <span class="hoc-lg-tag is-won">${this.escape(lgLabel)}</span>
            <span class="hoc-lg-medal">${UI.icon('award', 14)}</span>
          </div>
          <div class="hoc-lg-body">
            <div class="hoc-lg-crest">
              ${UI.clubLogoHtml(item.club_logo, item.club_name, item.club_badge_color, 38, item.club_short)}
            </div>
            <strong class="hoc-lg-club">${this.escape(item.club_name)}</strong>
            <span class="hoc-lg-handle">${this.escape(handle || item.player_name || '')}</span>
          </div>
          <div class="hoc-lg-foot">
            <span>${this.escape(footText)}</span>
          </div>
        </button>
      `;
    }).join('');

    return `
      <div class="hoc-leagues-block">
        <div class="hoc-section-head hoc-stagger" style="--delay: 90ms;">
          <h2>${this.escape(this.tr('ui.hall.leaguesHeading', 'Liga chempionlari'))}</h2>
          <span class="hoc-section-note">${this.escape(this.tr('ui.hall.rotatingNote', "Ko'chma chempionlik nishonlari"))}</span>
        </div>
        <div class="hoc-leagues-grid">
          ${cardsHtml}
        </div>
      </div>
    `;
  },

  renderHistoryTabHtml() {
    const history = Array.isArray(this.data?.history) ? this.data.history : [];
    if (history.length === 0) {
      return `
        <div class="hoc-empty-card hoc-stagger" style="--delay: 0ms;">
          <div class="hoc-empty-icon">
            ${UI.icon('history', 26)}
          </div>
          <h3>${this.escape(this.tr('ui.hall.historyEmptyTitle', "Tarix hali bo'sh"))}</h3>
          <p>${this.escape(this.tr('ui.hall.historyEmptyDesc', 'Birinchi mavsum yakunlangach tarix shu yerda saqlanadi'))}</p>
        </div>
      `;
    }

    return `
      <div class="hoc-history-list">
        ${history.map((seasonGrp, sIdx) => {
          const sKey = String(seasonGrp.season || sIdx);
          const isOpen = this.expandedSeasons.has(sKey);
          const winners = Array.isArray(seasonGrp.winners) ? seasonGrp.winners : [];
          const dateLabel = this.formatDateShort(seasonGrp.completed_at);

          const rowsHtml = winners.map((w) => {
            const tapKey = this.registerChampionForTap({ ...w, season_label: seasonGrp.season });
            const handle = this.formatHandle(w);
            const kindIcon = w.kind === 'ucl' ? 'trophy' : (w.kind === 'challenge' ? 'shield' : 'award');
            const kindCls = w.kind === 'ucl' ? 'is-gold' : (w.kind === 'challenge' ? 'is-cyan' : 'is-league');
            const tagLabel = w.league_code && window.I18n?.formatLeague
              ? I18n.formatLeague(w.league_code)
              : (w.league_name || w.label);
            const rightStat = w.stats
              ? this.tr('ui.hall.statPts', `${w.stats.points} ochko`, { pts: w.stats.points })
              : (w.total_rounds ? `${w.total_rounds} tur` : '');

            return `
              <button
                type="button"
                class="hoc-hist-row hoc-pressable"
                onclick="HallOfChampionsView.openChampionModal('${tapKey}')"
              >
                <div class="hoc-hist-row-left">
                  <span class="hoc-hist-kind-icon ${kindCls}">${UI.icon(kindIcon, 14)}</span>
                  ${UI.clubLogoHtml(w.club_logo, w.club_name, w.club_badge_color, 32, w.club_short)}
                  <div class="hoc-hist-row-info">
                    <span class="hoc-hist-row-tag">${this.escape(tagLabel)}</span>
                    <strong>${this.escape(w.club_name)}</strong>
                    ${handle ? `<small>${this.escape(handle)}</small>` : ''}
                  </div>
                </div>
                <div class="hoc-hist-row-right">
                  ${rightStat ? `<span class="hoc-hist-pts">${this.escape(rightStat)}</span>` : ''}
                  ${UI.icon('chevron-right', 14)}
                </div>
              </button>
            `;
          }).join('');

          return `
            <div class="hoc-season-acc hoc-stagger ${isOpen ? 'is-open' : ''}" style="--delay: ${sIdx * 55}ms;" data-hoc-season="${this.escape(sKey)}">
              <button type="button" class="hoc-season-acc-head" onclick="HallOfChampionsView.toggleSeason('${this.escape(sKey)}')">
                <div class="hoc-season-acc-title">
                  <span class="hoc-season-acc-icon">${UI.icon('trophy', 15)}</span>
                  <div class="hoc-season-acc-text">
                    <strong>${this.escape(seasonGrp.season)}</strong>
                    <small>${this.escape(this.tr('ui.hall.winnersCount', `${winners.length} ta g'olib`, { count: winners.length }))}${dateLabel ? ` • ${this.escape(dateLabel)}` : ''}</small>
                  </div>
                </div>
                <span class="hoc-season-chevron">${UI.icon('chevron-down', 16)}</span>
              </button>
              <div class="hoc-season-acc-body">
                <div class="hoc-season-acc-inner">
                  ${rowsHtml}
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  },

  openChampionModal(tapKey) {
    const champ = this._championIndex.get(tapKey);
    if (!champ) return;
    this.hapticLight();

    const kind = champ.kind || 'league';
    const handle = this.formatHandle(champ);
    const localizedTitle = window.I18n?.localizeTitle
      ? I18n.localizeTitle(champ, false)
      : (champ.label || champ.league_name || this.tr('ui.hall.modalChampionEyebrow', 'RASMIY CHEMPION'));
    const closeLbl = this.escape(this.tr('ui.common.close', 'Yopish'));
    const rewardText = kind === 'ucl'
      ? this.tr('ui.hall.rewardVipSeason', '1 mavsum bepul VIP')
      : this.tr('ui.hall.rewardVipHalf', 'Yarim mavsum bepul VIP');

    const st = champ.stats || null;
    const gd = st ? Number(st.goal_diff || 0) : 0;
    const gdTxt = gd > 0 ? `+${gd}` : String(gd);

    const statsBlock = st ? `
      <div class="pp-stats-grid" style="margin-top: 12px;">
        <div class="pp-stat-box">
          <small>${this.escape(this.tr('ui.standings.statRank', "O'RIN"))}</small>
          <strong>#${st.rank ?? 1}</strong>
        </div>
        <div class="pp-stat-box">
          <small>${this.escape(this.tr('ui.standings.statPoints', 'OCHKO'))}</small>
          <strong class="text-cyan">${st.points ?? 0}</strong>
        </div>
        <div class="pp-stat-box">
          <small>${this.escape(this.tr('ui.standings.statWdl', "G' - D - M"))}</small>
          <strong><span class="text-win">${st.won ?? 0}</span>-<span class="text-muted">${st.drawn ?? 0}</span>-<span class="text-loss">${st.lost ?? 0}</span></strong>
        </div>
        <div class="pp-stat-box">
          <small>${this.escape(this.tr('ui.standings.statGoals', 'GOLLAR (+/-)'))}</small>
          <strong>${st.goals_for ?? 0}:${st.goals_against ?? 0} <span style="font-size:11px;color:var(--text-secondary);">(${gdTxt})</span></strong>
        </div>
      </div>
    ` : `
      <div class="hoc-modal-nostats">${this.escape(this.tr('ui.hall.modalNoStats', "Ushbu chempion uchun batafsil o'yin statistikasi arxivda saqlanmagan."))}</div>
    `;

    const badgeCls = kind === 'ucl' ? 'hoc-gold-pill' : (kind === 'challenge' ? 'admin-badge badge-cyan' : 'hoc-lg-tag is-won');
    const iconName = kind === 'ucl' ? 'trophy' : (kind === 'challenge' ? 'shield' : 'award');

    UI.modal('hocChampionModal', `
      <div class="pp-modal-head">
        <span class="${badgeCls}">
          ${UI.icon(iconName, 12)}
          <span>${this.escape(localizedTitle)}</span>
        </span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('hocChampionModal')" aria-label="${closeLbl}">
          ${UI.icon('x', 15)}
        </button>
      </div>

      <div class="pp-hero" style="margin-top:6px;">
        <div class="pp-logo-ring ${kind === 'ucl' ? 'is-vip-gold' : ''}">
          ${UI.clubLogoHtml(champ.club_logo, champ.club_name, champ.club_badge_color, 60, champ.club_short)}
        </div>
        <h3 class="pp-club-name">${this.escape(champ.club_name)}</h3>
        ${handle ? `<div class="pp-player-name"><span class="pp-username">${this.escape(handle)}</span></div>` : ''}
        <div class="hoc-modal-meta-row">
          <span class="hoc-chip">${UI.icon('calendar-days', 11)}<span>${this.escape(champ.season_label || this.data?.current_season || '1-mavsum')}</span></span>
          <span class="hoc-chip is-gold">${UI.icon('crown', 11)}<span>${this.escape(rewardText)}</span></span>
          ${champ.grants_ucl_ticket ? `<span class="hoc-chip is-cyan">${UI.icon('ticket', 11)}<span>${this.escape(this.tr('ui.hall.chlTicketBadge', "ChL yo'llanma"))}</span></span>` : ''}
        </div>
      </div>

      ${statsBlock}

      <div style="display:flex;gap:8px;margin-top:14px;">
        ${champ.participant_id && window.StandingsView?.openPlayerProfile ? `
          <button
            type="button"
            class="pill on"
            style="flex:1;min-height:42px;"
            onclick="UI.closeModal('hocChampionModal'); StandingsView.openPlayerProfile(${Number(champ.participant_id)})"
          >
            ${UI.icon('user', 14)}
            <span>${this.escape(this.tr('ui.nav.profile', 'Profil'))}</span>
          </button>
        ` : ''}
        <button type="button" class="pill" style="flex:1;min-height:42px;" onclick="UI.closeModal('hocChampionModal')">
          ${closeLbl}
        </button>
      </div>
    `, { maxWidth: '420px' });
  }
};

window.HallOfChampionsView = HallOfChampionsView;
