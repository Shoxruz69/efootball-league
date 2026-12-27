/**
 * Turnir Jadvali (Standings View) — eFootball Superliga
 * 100% Emoji'siz (faqat Lucide SVG ikonkalari) • Pure Dark Mode • 100% O'zbekcha
 * Features:
 * - Tepadagi 2 ta rasmli "Xalqaro Kuboklar & Reglament" banner kartasi (ChL TOP 1–4, Chellenj 5–8)
 * - Ishtirokchi: faqat o'z ligasi + "Boshqa ligalar" bottom-sheet + "Mening ligamga qaytish"
 * - Tomoshabin: "Turnirga qo'shilish" CTA banner + ochiq A / B / C / D liga tugmalari
 * - Sub-tablar: Jadval | Lichkalar | To'purarlar
 * - 1–4 o'rinlar: #38bdf8 (ChL), 5–8 o'rinlar: #34d399 (Chellenj Liga)
 * - Klub ustiga bosilganda: O'yinchi Profili modali + 1 bosishda Telegram lichka
 */
const StandingsView = {
  showSetB: false,
  activeSubTab: 'table', // 'table' | 'contacts' | 'scorers'
  previousPositions: new Map(),
  previousScores: new Map(),
  currentStandings: [],
  currentLeague: null,
  divisions: [],
  waitlistStatus: null,
  vacantSlots: [],
  _contactsCache: [],
  _scorersCache: [],

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  fmtLeague(code) {
    return window.I18n?.formatLeague ? I18n.formatLeague(code) : `${code} Liga`;
  },

  getActiveCode() {
    return (window.App && App.activeLeagueCode) ? App.activeLeagueCode : 'A';
  },

  getOwnCode() {
    return (window.App && typeof App.getOwnLeagueCode === 'function')
      ? App.getOwnLeagueCode()
      : (window.App?.currentUser?.league_code || 'A');
  },

  isRegisteredPlayer() {
    return Boolean(window.App?.currentUser?.league_code);
  },

  renderCupBannersHtml() {
    return `
      <div class="cup-banners-grid" id="cupBannersGrid">
        <button
          type="button"
          class="cup-banner-card cup-banner-ucl"
          id="cupBannerUcl"
          data-snow-ledge="cup-ucl"
          onclick="if(window.App) App.openPlayoffs('UCL')"
        >
          <svg class="cup-banner-art" viewBox="0 0 120 120" aria-hidden="true">
            <path d="M36 22 H84 L79 58 C77 77 69 89 60 91 C51 89 43 77 41 58 Z" fill="currentColor" opacity="0.22"/>
            <path d="M37 28 C16 22 15 60 35 71" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" opacity="0.28"/>
            <path d="M83 28 C104 22 105 60 85 71" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" opacity="0.28"/>
            <path d="M52 90 H68 L66 106 H54 Z" fill="currentColor" opacity="0.25"/>
            <path d="M40 106 H80 L85 116 H35 Z" fill="currentColor" opacity="0.28"/>
          </svg>
          <div class="cup-banner-top">
            <span class="cup-banner-badge badge-ucl-pill">${this.escape(this.tr('ui.standings.uclBannerBadge', 'TOP 1–4'))}</span>
            <span class="cup-banner-icon-pill ucl">${UI.icon('trophy', 15)}</span>
          </div>
          <div class="cup-banner-body">
            <strong>${this.escape(this.tr('ui.standings.uclBannerTitle', 'CHEMPIONLAR LIGASI'))}</strong>
            <span class="cup-banner-link">
              <span>${this.escape(this.tr('ui.standings.bannerLink', 'Pley-off setkasi'))}</span>
              ${UI.icon('arrow-right', 13)}
            </span>
          </div>
        </button>

        <button
          type="button"
          class="cup-banner-card cup-banner-challenge"
          id="cupBannerChallenge"
          data-snow-ledge="cup-challenge"
          onclick="if(window.App) App.openPlayoffs('CHALLENGE')"
        >
          <svg class="cup-banner-art" viewBox="0 0 120 120" aria-hidden="true">
            <path d="M60 12 L98 26 V62 C98 88 80 107 60 115 C40 107 22 88 22 62 V26 Z" fill="currentColor" opacity="0.22"/>
            <polygon points="60,36 66,51 82,52 69,62 74,78 60,68 46,78 51,62 38,52 54,51" fill="currentColor" opacity="0.28"/>
          </svg>
          <div class="cup-banner-top">
            <span class="cup-banner-badge badge-ch-pill">${this.escape(this.tr('ui.standings.challengeBannerBadge', "5–8 O'RINLAR"))}</span>
            <span class="cup-banner-icon-pill challenge">${UI.icon('shield', 15)}</span>
          </div>
          <div class="cup-banner-body">
            <strong>${this.escape(this.tr('ui.standings.challengeBannerTitle', 'CHELLENJ LIGA'))}</strong>
            <span class="cup-banner-link">
              <span>${this.escape(this.tr('ui.standings.bannerLink', 'Pley-off setkasi'))}</span>
              ${UI.icon('arrow-right', 13)}
            </span>
          </div>
        </button>
      </div>

      <button
        type="button"
        class="hoc-entry-banner hoc-pressable"
        id="hallOfChampionsEntryBanner"
        data-snow-ledge="hall-of-champions"
        onclick="if(window.App) App.openHallOfChampions()"
      >
        <div class="hoc-entry-left">
          <span class="hoc-entry-icon">${UI.icon('trophy', 17)}</span>
          <div class="hoc-entry-text">
            <strong>${this.escape(this.tr('ui.hall.entryTitle', 'Chempionlar zali'))}</strong>
            <span>${this.escape(this.tr('ui.hall.entrySub', 'Amaldagi chempionlar va kuboklar galereyasi'))}</span>
          </div>
        </div>
        <span class="hoc-entry-arrow">${UI.icon('arrow-right', 15)}</span>
      </button>
    `;
  },

  renderLeagueFocusBarHtml() {
    const activeCode = this.getActiveCode();
    const isPlayer = this.isRegisteredPlayer();

    if (!isPlayer) {
      // Tomoshabin (ro'yxatdan o'tmagan mehmon): CTA + ochiq A/B/C/D tugmalari
      const divPills = ['A', 'B', 'C', 'D'].map(code => {
        const isActive = activeCode === code;
        return `
          <button
            type="button"
            class="spectator-div-btn ${isActive ? 'active' : ''}"
            data-div-code="${code}"
            onclick="StandingsView.switchLeague('${code}')"
          >
            <span>${this.escape(this.fmtLeague(code))}</span>
          </button>
        `;
      }).join('');

      const wl = this.waitlistStatus;
      const allFull = Boolean(wl && wl.allLeaguesFull);
      const wlCount = Number(wl?.count) || 0;
      const wlLimit = Number(wl?.limit) || 50;
      const wlPos = wl?.myEntry?.position || null;

      const vacantBlockHtml = (window.RegisterModal && Array.isArray(this.vacantSlots) && this.vacantSlots.length > 0)
        ? RegisterModal.renderVacantSlotsBlockHtml(this.vacantSlots, true)
        : '';

      return `
        ${vacantBlockHtml}
        ${allFull ? `
          <div class="spectator-cta-banner is-waitlist-cta" id="spectatorWaitlistBanner">
            <div class="spectator-cta-text">
              <strong>${this.escape(wlPos ? this.tr('ui.standings.waitlistMyPosBadge', `Sizning navbatingiz: #${wlPos}`, { pos: wlPos }) : this.tr('ui.standings.waitlistBannerTitle', "Barcha ligalar to'lgan — Kutuv zali"))}</strong>
              <span>${this.escape(this.tr('ui.standings.waitlistBannerSub', `${wlCount} / ${wlLimit} joy band • Navbatga yozilib bo'sh o'rinni band qiling`, { count: wlCount, limit: wlLimit }))}</span>
            </div>
            <button
              type="button"
              class="pill on spectator-cta-btn"
              id="btnSpectatorWaitlistCta"
              onclick="if(window.WaitingRoomView) WaitingRoomView.openModal()"
            >
              ${UI.icon('users', 14)}
              <span>${this.escape(this.tr('ui.standings.waitlistBannerBtn', 'Kutuv zali'))}</span>
            </button>
          </div>
        ` : `
          <div class="spectator-cta-banner" id="spectatorJoinBanner">
            <div class="spectator-cta-text">
              <strong>${this.escape(this.tr('ui.standings.joinBannerTitle', 'Turnirda ishtirok eting'))}</strong>
              <span>${this.escape(this.tr('ui.standings.joinBannerSub', `Klub tanlab ${this.fmtLeague(activeCode)} yoki boshqa divizionga qo'shiling`, { league: this.fmtLeague(activeCode) }))}</span>
            </div>
            <button
              type="button"
              class="pill on spectator-cta-btn"
              id="btnSpectatorJoinCta"
              onclick="if(window.App) App.showRegisterModal(StandingsView.getActiveCode())"
            >
              <span>${this.escape(this.tr('ui.standings.joinBannerBtn', "Turnirga qo'shilish"))}</span>
              ${UI.icon('arrow-right', 14)}
            </button>
          </div>
        `}

        <div class="spectator-div-bar" id="spectatorDivisionBar" role="tablist" aria-label="Ligalar">
          ${divPills}
        </div>
      `;
    }

    // Ro'yxatdan o'tgan o'yinchi: faqat o'z ligasi + "Boshqa ligalar" bottom-sheet trigger
    const ownCode = this.getOwnCode();
    const isObservingOther = activeCode !== ownCode;
    const activeLeagueLbl = this.fmtLeague(activeCode);

    if (isObservingOther) {
      return `
        <div class="league-return-bar" id="leagueReturnBar">
          <span class="league-observe-pill">
            ${UI.icon('eye', 13)}
            <span>${this.escape(this.tr('ui.standings.observeBarLabel', `${activeLeagueLbl} • Kuzatish`, { league: activeLeagueLbl }))}</span>
          </span>
          <button
            type="button"
            class="league-return-btn"
            id="btnBackToOwnLeague"
            onclick="StandingsView.switchLeague('${ownCode}')"
          >
            <span>${this.escape(this.tr('ui.standings.returnMyLeague', 'Mening ligamga qaytish'))}</span>
            ${UI.icon('arrow-right', 14)}
          </button>
        </div>
        <div class="league-focus-row">
          <div class="league-focus-left">
            <span class="league-own-title">
              <b>${this.escape(activeLeagueLbl)}</b>
              <span class="league-own-sub">${this.escape(this.tr('ui.standings.observeMode', 'Kuzatish rejimi'))}</span>
            </span>
          </div>
          <button type="button" class="other-leagues-trigger" id="btnOtherLeagues" onclick="StandingsView.openOtherLeaguesSheet()">
            <span>${this.escape(this.tr('ui.standings.otherLeagues', 'Boshqa ligalar'))}</span>
            ${UI.icon('chevron-down', 14)}
          </button>
        </div>
      `;
    }

    return `
      <div class="league-focus-row">
        <div class="league-focus-left">
          <span class="league-own-title" id="ownLeagueLabel">
            <b>${this.escape(activeLeagueLbl)}</b>
            <span class="league-own-dot"></span>
            <span class="league-own-sub">${this.escape(this.tr('ui.standings.myLeague', 'Mening ligam'))}</span>
          </span>
        </div>
        <button type="button" class="other-leagues-trigger" id="btnOtherLeagues" onclick="StandingsView.openOtherLeaguesSheet()">
          <span>${this.escape(this.tr('ui.standings.otherLeagues', 'Boshqa ligalar'))}</span>
          ${UI.icon('chevron-down', 14)}
        </button>
      </div>
    `;
  },

  renderSubTabsHtml() {
    const t = this.activeSubTab || 'table';
    return `
      <div class="standings-subtabs" id="standingsSubTabs" role="tablist" aria-label="${this.escape(this.tr('ui.standings.title', 'Turnir jadvali'))}">
        <button type="button" class="standings-subtab-btn ${t === 'table' ? 'active' : ''}" id="subTabTable" onclick="StandingsView.switchSubTab('table')">
          ${UI.icon('trophy', 14)}
          <span>${this.escape(this.tr('ui.standings.tabTable', 'Jadval'))}</span>
        </button>
        <button type="button" class="standings-subtab-btn ${t === 'contacts' ? 'active' : ''}" id="subTabContacts" onclick="StandingsView.switchSubTab('contacts')">
          ${UI.icon('message-circle', 14)}
          <span>${this.escape(this.tr('ui.standings.tabContacts', 'Lichkalar'))}</span>
        </button>
        <button type="button" class="standings-subtab-btn ${t === 'scorers' ? 'active' : ''}" id="subTabScorers" onclick="StandingsView.switchSubTab('scorers')">
          ${UI.icon('flame', 14)}
          <span>${this.escape(this.tr('ui.standings.tabScorers', "To'purarlar"))}</span>
        </button>
      </div>
    `;
  },

  async render(container) {
    const code = this.getActiveCode();
    const cachedStandings = window.API?.getCachedStandings ? API.getCachedStandings(code) : null;
    const hasCachedTable = Boolean(this.activeSubTab === 'table' && cachedStandings);

    container.innerHTML = `
      <section class="view-section">
        <!-- 1. Tepadagi Rasmli Xalqaro Kuboklar & Reglament Bannerlari -->
        ${this.renderCupBannersHtml()}

        <!-- 2. Ishtirokchi vs Tomoshabin Liga Header -->
        <div class="league-focus-wrap" id="leagueFocusBar">
          ${this.renderLeagueFocusBarHtml()}
        </div>

        <!-- 3. Sarlavha & Liga holati -->
        <div class="view-header" style="margin-top: 8px; margin-bottom: 10px;">
          <div class="view-title-row">
            ${UI.icon('trophy', 20)}
            <h1>${this.escape(this.tr('ui.standings.title', 'Turnir jadvali'))}</h1>
          </div>
          <p class="view-subtitle" id="leagueSubtitle">${hasCachedTable ? '' : this.escape(this.tr('ui.common.loading', 'Yuklanmoqda...'))}</p>
        </div>

        <!-- 4. Sub-tablar: Jadval | Lichkalar | To'purarlar -->
        <div id="standingsSubTabsWrap">
          ${this.renderSubTabsHtml()}
        </div>

        <!-- 5. Sub-tab Kontenti -->
        <div id="standingsTabContent">
          ${this.renderTablePanelShell(!hasCachedTable)}
        </div>
      </section>
    `;

    await this.loadActiveSubTab();
  },

  renderTablePanelShell(showSpinner = true) {
    return `
      <div id="leagueCompletedBannerSlot"></div>
      <div class="table-box" id="tableBoxContainer">
        <div class="table-header-row ${this.showSetB ? 'cols-b' : 'cols-a'}" id="tableHeaderRow">
          ${this.renderHeaderHtml()}
        </div>
        <div id="tableBodyRows">
          ${showSpinner ? `
            <div style="padding: 32px 16px; text-align: center;">
              <div class="spinner"></div>
              <div class="loading-status-text" style="color: var(--muted); font-size: 13px; font-weight: 500; margin-top: 8px;">
                ${this.escape(this.tr('ui.standings.loadingTable', 'Jadval yuklanmoqda...'))}
              </div>
            </div>
          ` : ''}
        </div>
      </div>

      <div class="zone-legend-bar">
        <span class="zone-legend-item"><i class="zone-dot zone-ucl"></i>${this.escape(this.tr('ui.standings.zoneUcl', '1–4: ChL'))}</span>
        <span class="zone-legend-item"><i class="zone-dot zone-challenge"></i>${this.escape(this.tr('ui.standings.zoneChallenge', '5–8: Chellenj Liga'))}</span>
        <span class="zone-legend-hint">${this.escape(this.tr('ui.standings.tapClubHint', 'Klub ustiga bosing'))}</span>
      </div>

      <div class="center-btn-row" style="gap: 8px; flex-wrap: wrap;">
        <button class="pill" id="switchInfoBtn" onclick="StandingsView.toggleInfo()" type="button">
          ${UI.icon('bar-chart-2', 14)}
          <span>${this.escape(this.showSetB ? this.tr('ui.standings.switchToMain', 'Asosiy jadval') : this.tr('ui.standings.switchToGoals', 'Gollar statistikasi'))}</span>
        </button>
        <button class="pill" id="openRulesFromStandingsBtn" onclick="UI.openRulesModal()" type="button">
          ${UI.icon('file-text', 14)}
          <span>${this.escape(this.tr('ui.standings.rulesBtnTitle', 'Qoidalar bilan tanishish'))}</span>
        </button>
      </div>
    `;
  },

  updateLeagueHeaderBar() {
    const bar = document.getElementById('leagueFocusBar');
    if (bar) {
      bar.innerHTML = this.renderLeagueFocusBarHtml();
    }
  },

  async switchSubTab(tab) {
    if (!['table', 'contacts', 'scorers'].includes(tab)) return;
    if (this.activeSubTab === tab && document.getElementById('standingsTabContent')) {
      return;
    }
    this.activeSubTab = tab;
    try { window.UISound?.tab(); } catch (e) { }

    const tabsWrap = document.getElementById('standingsSubTabsWrap');
    if (tabsWrap) tabsWrap.innerHTML = this.renderSubTabsHtml();

    await this.loadActiveSubTab();
  },

  async loadActiveSubTab() {
    const content = document.getElementById('standingsTabContent');
    if (!content) return;

    if (this.activeSubTab === 'contacts') {
      await this.renderInlineContacts(content);
      return;
    }
    if (this.activeSubTab === 'scorers') {
      await this.renderInlineScorers(content);
      return;
    }

    const code = this.getActiveCode();
    const hasCached = Boolean(window.API?.getCachedStandings && API.getCachedStandings(code));
    content.innerHTML = this.renderTablePanelShell(!hasCached);
    await this.loadData();
  },

  switchLeague(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    if (window.App) {
      App.setActiveLeague(code);
    }
    try { window.UISound?.tab(); } catch (e) { }
    this.closeOtherLeaguesSheet();
    this.updateLeagueHeaderBar();

    if (window.App && App.currentView !== 'standings') {
      App.navigateTo('standings', { force: true });
      return;
    }
    this.loadActiveSubTab();
  },

  async openOtherLeaguesSheet() {
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    this.closeOtherLeaguesSheet(true);

    let divisions = this.divisions || [];
    try {
      const res = await API.getLeagues();
      if (res && Array.isArray(res.leagues)) {
        divisions = res.leagues;
        this.divisions = divisions;
      }
    } catch (e) { }

    const ownCode = window.App?.currentUser?.league_code || null;
    const activeCode = this.getActiveCode();

    const divisionItemsHtml = ['A', 'B', 'C', 'D'].map(code => {
      const d = divisions.find(x => x.code === code) || { code, active_count: 0, participant_limit: code === 'A' ? 14 : 10 };
      const isMine = ownCode === code;
      const isCurrent = activeCode === code;
      const isDone = d.status === 'completed' || d.is_completed === true;
      const act = d.active_count || 0;
      const lim = d.participant_limit || (code === 'A' ? 14 : 10);
      return `
        <button
          type="button"
          class="bs-league-row ${isCurrent ? 'is-current' : ''}"
          data-sheet-league="${code}"
          onclick="StandingsView.switchLeague('${code}')"
        >
          <div class="bs-league-left">
            <span class="bs-league-code ${isMine ? 'is-mine' : ''}">${code}</span>
            <div class="bs-league-text">
              <strong>${this.escape(this.fmtLeague(code))}</strong>
              <small>${this.escape(this.tr('ui.standings.teamsCount', `${act} / ${lim} jamoa`, { active: act, limit: lim }))}${isDone ? ` • ${this.escape(this.tr('ui.standings.completedShort', 'Yakunlangan'))}` : ''}</small>
            </div>
          </div>
          ${isMine
          ? `<span class="bs-badge bs-badge-mine">${this.escape(this.tr('ui.standings.myLeagueBadge', 'MENING LIGAM'))}</span>`
          : (isDone
            ? `<span class="bs-badge bs-badge-done">${this.escape(this.tr('ui.standings.completedShort', 'Yakunlangan'))}</span>`
            : `<span class="bs-badge bs-badge-watch">${this.escape(this.tr('ui.standings.watchBadge', 'Kuzatish'))}</span>`)
        }
        </button>
      `;
    }).join('');

    const sheetHtml = `
      <div class="bottom-sheet-overlay" id="otherLeaguesSheet" onclick="if(event.target===this) StandingsView.closeOtherLeaguesSheet()">
        <div class="bottom-sheet-panel" role="dialog" aria-modal="true" aria-label="${this.escape(this.tr('ui.standings.otherLeagues', 'Boshqa ligalar'))}">
          <div class="bottom-sheet-handle"></div>
          <div class="bottom-sheet-head">
            <h3>${this.escape(this.tr('ui.standings.otherLeaguesSheetTitle', 'Ligalar va Xalqaro Kuboklar'))}</h3>
            <button type="button" class="pp-close-btn" onclick="StandingsView.closeOtherLeaguesSheet()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">
              ${UI.icon('x', 15)}
            </button>
          </div>

          <div class="bs-section-label">${this.escape(this.tr('ui.standings.divisionsSection', 'DIVIZIONLAR'))}</div>
          <div class="bs-list">
            ${divisionItemsHtml}
          </div>

          <div class="bs-section-label" style="margin-top: 14px;">${this.escape(this.tr('ui.standings.cupsSection', 'XALQARO KUBOKLAR'))}</div>
          <div class="bs-list">
            <button
              type="button"
              class="bs-league-row bs-row-ucl"
              id="bsOpenUclBtn"
              onclick="StandingsView.closeOtherLeaguesSheet(); if(window.PlayoffBracketView) PlayoffBracketView.openFullScreenOverlay('UCL')"
            >
              <div class="bs-league-left">
                <span class="bs-league-code bs-icon-ucl">${UI.icon('trophy', 16)}</span>
                <div class="bs-league-text">
                  <strong>${this.escape(this.tr('ui.cups.uclTab', 'Chempionlar Ligasi'))}</strong>
                  <small>${this.escape(this.tr('ui.standings.uclSheetSub', 'Top 1–4 jamoalar • UEFA Road to Final'))}</small>
                </div>
              </div>
              <span class="bs-badge bs-badge-ucl">${this.escape(this.tr('ui.standings.playoffBadge', 'PLEY-OFF'))}</span>
            </button>

            <button
              type="button"
              class="bs-league-row bs-row-challenge"
              id="bsOpenChallengeBtn"
              onclick="StandingsView.closeOtherLeaguesSheet(); if(window.PlayoffBracketView) PlayoffBracketView.openFullScreenOverlay('CHALLENGE')"
            >
              <div class="bs-league-left">
                <span class="bs-league-code bs-icon-challenge">${UI.icon('shield', 16)}</span>
                <div class="bs-league-text">
                  <strong>${this.escape(this.tr('ui.cups.challengeTab', 'Chellenj Liga'))}</strong>
                  <small>${this.escape(this.tr('ui.standings.challengeSheetSub', "5–8-o'rin jamoalar • Pley-off setkasi"))}</small>
                </div>
              </div>
              <span class="bs-badge bs-badge-challenge">${this.escape(this.tr('ui.standings.playoffBadge', 'PLEY-OFF'))}</span>
            </button>
          </div>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', sheetHtml);
  },

  closeOtherLeaguesSheet(immediate = false) {
    const el = document.getElementById('otherLeaguesSheet');
    if (!el) return;
    if (immediate) {
      el.remove();
      return;
    }
    el.classList.add('closing');
    setTimeout(() => el.remove(), 180);
  },

  renderHeaderHtml() {
    if (this.showSetB) {
      return `
        <span>${this.escape(this.tr('ui.standings.colRank', '#'))}</span>
        <span style="text-align:left;padding-left:4px;">${this.escape(this.tr('ui.standings.colClub', 'Klub'))}</span>
        <span>${this.escape(this.tr('ui.standings.colPlayed', "O'"))}</span>
        <span>${this.escape(this.tr('ui.standings.colGf', 'UG'))}</span>
        <span>${this.escape(this.tr('ui.standings.colGa', "O'G"))}</span>
        <span>${this.escape(this.tr('ui.standings.colGd', '+/-'))}</span>
        <span>${this.escape(this.tr('ui.standings.colPts', 'O'))}</span>
      `;
    }
    return `
      <span>${this.escape(this.tr('ui.standings.colRank', '#'))}</span>
      <span style="text-align:left;padding-left:4px;">${this.escape(this.tr('ui.standings.colClub', 'Klub'))}</span>
      <span>${this.escape(this.tr('ui.standings.colPlayed', "O'"))}</span>
      <span>${this.escape(this.tr('ui.standings.colWon', "G'"))}</span>
      <span>${this.escape(this.tr('ui.standings.colDrawn', 'D'))}</span>
      <span>${this.escape(this.tr('ui.standings.colLost', 'M'))}</span>
      <span>${this.escape(this.tr('ui.standings.colGd', '+/-'))}</span>
      <span>${this.escape(this.tr('ui.standings.colPts', 'O'))}</span>
    `;
  },

  toggleInfo() {
    this.showSetB = !this.showSetB;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }

    const header = document.getElementById('tableHeaderRow');
    if (header) {
      header.className = `table-header-row ${this.showSetB ? 'cols-b' : 'cols-a'} fade-col-transition`;
      header.innerHTML = this.renderHeaderHtml();
    }

    const switchBtn = document.getElementById('switchInfoBtn');
    if (switchBtn) {
      switchBtn.innerHTML = `${UI.icon('bar-chart-2', 14)}<span>${this.escape(this.showSetB ? this.tr('ui.standings.switchToMain', 'Asosiy jadval') : this.tr('ui.standings.switchToGoals', 'Gollar statistikasi'))}</span>`;
    }

    this.renderRows(this.currentStandings, false);
  },

  applyStandingsPayload(data, wlRes, vsRes, code, { fromCache = false } = {}) {
    if (wlRes && wlRes.success) {
      this.waitlistStatus = wlRes;
    }
    if (vsRes && Array.isArray(vsRes.slots)) {
      this.vacantSlots = vsRes.slots;
      if (window.RegisterModal?.state) {
        RegisterModal.state.vacantSlots = vsRes.slots;
      }
    } else if (this.isRegisteredPlayer()) {
      this.vacantSlots = [];
    }
    const rawStandings = data?.standings || [];
    const league = data?.league || {};
    this.currentLeague = league;

    this.updateLeagueHeaderBar();

    const sub = document.getElementById('leagueSubtitle');
    if (sub && league.name) {
      const lgLbl = this.fmtLeague(league.code || code);
      sub.textContent = league.status === 'completed'
        ? `${lgLbl} (${rawStandings.length}/${league.participant_limit || 10}) • ${this.tr('ui.standings.finalTableShort', 'Final jadval')}`
        : this.tr('ui.standings.subtitle', `${lgLbl} (${rawStandings.length}/${league.participant_limit || 14}) • ${league.current_round || 1}-tur`, {
          league: lgLbl,
          count: rawStandings.length,
          limit: league.participant_limit || 14,
          round: league.current_round || 1
        });
    }

    const doneSlot = document.getElementById('leagueCompletedBannerSlot');
    if (doneSlot) {
      doneSlot.innerHTML = league.status === 'completed'
        ? `
          <div class="league-completed-banner" id="leagueCompletedBanner">
            <span class="league-completed-ic">${UI.icon('flag', 15)}</span>
            <span>${this.escape(this.tr('ui.standings.seasonCompletedBanner', 'Mavsum yakunlangan (Final jadval)'))}</span>
          </div>
        `
        : '';
    }

    const topText = document.getElementById('headerLeagueText');
    if (topText && league.name) {
      topText.textContent = `${this.fmtLeague(league.code || code)} • ${league.season || this.tr('ui.common.seasonDefault', '1-Mavsum')}`;
    }

    this.recordRowPositions();

    const sorted = [...rawStandings].sort((a, b) => {
      const ptsDiff = (b.points || 0) - (a.points || 0);
      if (ptsDiff !== 0) return ptsDiff;
      const gdDiff = (b.goal_diff || 0) - (a.goal_diff || 0);
      if (gdDiff !== 0) return gdDiff;
      const fDiff = (b.goals_for || 0) - (a.goals_for || 0);
      if (fDiff !== 0) return fDiff;
      return (a.player_name || '').localeCompare(b.player_name || '');
    });

    sorted.forEach((row, idx) => {
      row.rank = idx + 1;
    });

    this.currentStandings = sorted;
    this.renderRows(sorted, !fromCache, { skipStagger: false });
  },

  async loadData() {
    const bodyContainer = document.getElementById('tableBodyRows');
    if (!bodyContainer) return;
    const code = this.getActiveCode();

    // 0ms Synchronous Cache-First Render (eliminates spinner & dark flash on tab switch)
    const cachedData = window.API?.getCachedStandings ? API.getCachedStandings(code) : null;
    if (cachedData) {
      const cachedWl = !this.isRegisteredPlayer() ? API.getCachedWaitlistStatus() : null;
      const cachedVs = !this.isRegisteredPlayer() ? API.getCachedVacantSlots() : null;
      const cachedHash = API.hashPayload([cachedData, cachedWl, cachedVs]);
      this.applyStandingsPayload(cachedData, cachedWl, cachedVs, code, { fromCache: true });

      // Silent background revalidation; update DOM ONLY if payload changed
      Promise.all([
        API.getLeagueStandings(code, { forceRefresh: true, silent: true }),
        !this.isRegisteredPlayer() ? API.getWaitlistStatus({ forceRefresh: true, silent: true }).catch(() => null) : Promise.resolve(null),
        !this.isRegisteredPlayer() ? API.getVacantSlots({ forceRefresh: true, silent: true }).catch(() => null) : Promise.resolve(null)
      ]).then(([freshData, freshWl, freshVs]) => {
        if (window.App?.currentView !== 'standings' || this.activeSubTab !== 'table' || this.getActiveCode() !== code) return;
        const freshHash = API.hashPayload([freshData, freshWl, freshVs]);
        if (freshHash !== cachedHash && document.getElementById('tableBodyRows')) {
          this.applyStandingsPayload(freshData, freshWl, freshVs, code, { fromCache: true });
        }
      }).catch(() => {});
      return;
    }

    try {
      const [data, wlRes, vsRes] = await Promise.all([
        API.getLeagueStandings(code),
        !this.isRegisteredPlayer() ? API.getWaitlistStatus().catch(() => null) : Promise.resolve(null),
        !this.isRegisteredPlayer() ? API.getVacantSlots().catch(() => null) : Promise.resolve(null)
      ]);
      if (window.App?.currentView !== 'standings' || this.activeSubTab !== 'table' || this.getActiveCode() !== code) return;
      this.applyStandingsPayload(data, wlRes, vsRes, code, { fromCache: false });
    } catch (err) {
      console.error('Standings loading error:', err);
      if (bodyContainer) {
        bodyContainer.innerHTML = `
          <div style="padding: 28px 16px; text-align: center;">
            <div style="color: var(--loss); font-weight: 600; font-size: 15px;">${this.escape(this.tr('ui.standings.tableLoadError', "Jadvalni yuklab bo'lmadi"))}</div>
            <div style="color: var(--muted); font-size: 12px; margin: 6px 0 14px;">${this.escape(err.message || this.tr('ui.common.serverError', 'Serverga ulanish xatosi'))}</div>
            <button class="pill" onclick="StandingsView.loadData()" type="button">${this.escape(this.tr('ui.common.retry', 'Qayta urinish'))}</button>
          </div>
        `;
      }
    }
  },

  renderRows(standings, animateFlip = false, { skipStagger = false } = {}) {
    const bodyContainer = document.getElementById('tableBodyRows');
    if (!bodyContainer) return;

    const code = this.getActiveCode();
    if (!standings || standings.length === 0) {
      const currentUser = window.App?.currentUser;
      const lgLbl = this.fmtLeague(code);
      bodyContainer.innerHTML = `
        <div style="padding: 34px 16px; text-align: center;">
          <div style="font-weight: 700; font-size: 16px; color: var(--white); margin-bottom: 6px;">${this.escape(this.tr('ui.standings.emptyLeagueTitle', `${lgLbl}da hali ishtirokchilar yo'q`, { league: lgLbl }))}</div>
          <div style="color: var(--muted); font-size: 13px; margin-bottom: 16px;">
            ${this.escape(currentUser ? this.tr('ui.standings.emptyLeaguePlayerSub', "Tez orada bu ligaga jamoalar qo'shiladi.") : this.tr('ui.standings.emptyLeagueGuestSub', "Klub tanlab birinchi bo'lib ro'yxatdan o'ting."))}
          </div>
          ${!currentUser ? `
            <button class="pill on" onclick="App.showRegisterModal('${code}')" type="button">
              ${this.escape(this.tr('ui.profile.registerBtn', "Ro'yxatdan o'tish"))}
            </button>
          ` : `
            <button class="pill on" onclick="StandingsView.loadData()" type="button">
              ${this.escape(this.tr('ui.common.refresh', 'Yangilash'))}
            </button>
          `}
        </div>
      `;
      return;
    }

    const currentUser = window.App?.currentUser;
    const myParticipantId = currentUser?.id;
    const colClass = this.showSetB ? 'cols-b' : 'cols-a';

    bodyContainer.innerHTML = standings.map((p, index) => {
      const pid = p.participant_id || p.id;
      const isMe = Boolean(myParticipantId && pid === myParticipantId);
      const isFirst = index === 0;
      const rowId = `row_${pid || index}`;
      const zoneClass = p.rank <= 4 ? 'zone-row-ucl' : (p.rank <= 8 ? 'zone-row-challenge' : '');

      const prevScore = this.previousScores.get(rowId);
      const scoreKey = `${p.points}_${p.won}_${p.drawn}_${p.lost}`;
      const hasChanged = prevScore && prevScore !== scoreKey;
      this.previousScores.set(rowId, scoreKey);

      const gd = p.goal_diff !== undefined ? p.goal_diff : ((p.goals_for || 0) - (p.goals_against || 0));
      let gdClass = 'col-num-gd zero dimmed-zero';
      let gdText = '0';
      if (gd > 0) {
        gdClass = 'col-num-gd positive';
        gdText = `+${gd}`;
      } else if (gd < 0) {
        gdClass = 'col-num-gd negative';
        gdText = `${gd}`;
      }

      let statCells = '';
      if (this.showSetB) {
        statCells = `
          <span class="col-num-mp ${p.played === 0 ? 'dimmed-zero' : ''}">${p.played || 0}</span>
          <span class="col-num-f ${p.goals_for === 0 ? 'dimmed-zero' : ''}">${p.goals_for || 0}</span>
          <span class="col-num-a ${p.goals_against === 0 ? 'dimmed-zero' : ''}">${p.goals_against || 0}</span>
          <span class="${gdClass}" data-count-gd="${gd}">${gdText}</span>
        `;
      } else {
        statCells = `
          <span class="col-num-mp ${p.played === 0 ? 'dimmed-zero' : ''}">${p.played || 0}</span>
          <span class="col-num-w ${p.won === 0 ? 'dimmed-zero' : ''}">${p.won || 0}</span>
          <span class="col-num-d ${p.drawn === 0 ? 'dimmed-zero' : ''}">${p.drawn || 0}</span>
          <span class="col-num-l ${p.lost === 0 ? 'dimmed-zero' : ''}">${p.lost || 0}</span>
          <span class="${gdClass}" data-count-gd="${gd}">${gdText}</span>
        `;
      }

      const isWithdrawn = p.status === 'withdrawn';
      const isVacant = p.status === 'vacant';
      const isVipRow = Boolean(!isWithdrawn && !isVacant && p.is_vip);
      const rawClubName = p.club_name || p.player_name || '';
      const isGenericWithdrawn = isWithdrawn && (!rawClubName || rawClubName.toLowerCase() === 'chetlatilgan');
      const displayClub = isGenericWithdrawn
        ? this.tr('ui.standings.withdrawnBadge', 'Chetlatilgan')
        : (rawClubName || this.tr('ui.common.unknown', "Noma'lum"));
      const showSubPlayer = Boolean(!isWithdrawn && !isVacant && p.club_name && p.player_name && p.club_name !== p.player_name);
      const logoHtml = isWithdrawn
        ? UI.withdrawnBadgeHtml(22)
        : UI.clubLogoHtml(p.club_logo, displayClub, p.club_badge_color, 22);
      const vipBadgeHtml = isVipRow
        ? `<b class="tag-vip tag-vip-crown is-micro">${UI.icon('crown', 9)}<span>VIP</span></b>`
        : '';
      const titlesHtml = (!isWithdrawn && !isVacant)
        ? UI.reigningTitleBadgesHtml(p.reigning_titles, Boolean(p.ucl_direct_qualified), { compact: true, micro: true })
        : '';
      const youBadgeHtml = `<b class="tag-siz">${this.escape(this.tr('ui.standings.youBadge', 'SIZ'))}</b>`;
      const microBadgesHtml = (!isWithdrawn && !isVacant)
        ? `${vipBadgeHtml}${titlesHtml}`
        : '';

      const waterfallCls = (!skipStagger && index < 10) ? 'motion-row-waterfall' : '';
      const waterfallStyle = (!skipStagger && index < 10) ? `style="--stagger-delay: ${index * 35}ms;"` : '';

      return `
        <div
          class="table-data-row table-row-clickable ${colClass} ${zoneClass} ${waterfallCls} ${isFirst ? 'rank-first' : ''} ${isMe ? 'is-current-user' : ''} ${isVipRow ? 'row-vip-gold' : ''} ${isWithdrawn ? 'is-withdrawn-row' : ''} ${isVacant ? 'is-vacant-row' : ''} ${hasChanged ? 'flash-update' : ''}"
          id="${rowId}"
          data-key="${rowId}"
          ${waterfallStyle}
          role="button"
          tabindex="0"
          onclick="${isVacant && !this.isRegisteredPlayer() ? `RegisterModal.openClaimVacantModal(${pid})` : `StandingsView.openPlayerProfile(${pid})`}"
          onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();${isVacant && !this.isRegisteredPlayer() ? `RegisterModal.openClaimVacantModal(${pid})` : `StandingsView.openPlayerProfile(${pid})`};}"
        >
          <span class="table-rank-cell">${p.rank}</span>
          <span class="table-club-cell">
            ${logoHtml}
            <span class="table-club-text">
              <span class="table-club-title-line">
                <em>${this.escape(displayClub)}</em>
                ${!isWithdrawn && !isVacant && isMe ? youBadgeHtml : ''}
                ${isVacant ? `<b class="tag-vacant">${this.escape(this.tr('ui.standings.vacantBadge', "BO'SH"))}</b>` : ''}
                ${isWithdrawn && !isGenericWithdrawn ? `<b class="tag-withdrawn">${this.escape(this.tr('ui.standings.withdrawnBadge', 'Chiqib ketgan'))}</b>` : ''}
              </span>
              ${isWithdrawn ? `
                <small class="table-player-sub"><span class="table-player-handle">${this.escape(this.tr('ui.standings.withdrawnSub', 'Turnirdan chetlatilgan'))}</span></small>
              ` : isVacant ? `
                <small class="table-player-sub"><span class="table-player-handle" style="color:var(--cyan);">${this.escape(this.tr('ui.standings.vacantSub', "Bo'sh o'rin — kirish mumkin"))}</span></small>
              ` : ((showSubPlayer || microBadgesHtml) ? `
                <small class="table-player-sub">
                  ${showSubPlayer ? `<span class="table-player-handle">${this.escape(p.player_name)}</span>` : ''}
                  ${microBadgesHtml}
                </small>
              ` : '')}
            </span>
          </span>
          ${statCells}
          <span class="col-num-pts" data-count-pts="${p.points || 0}">${p.points || 0}</span>
        </div>
      `;
    }).join('');

    if (animateFlip && this.previousPositions.size > 0) {
      this.applyFlipAnimation();
    }

    // Smooth Count-Up on Points (O) and Goal Diff (+/-) only on cold render (instant when cached)
    if (!skipStagger && window.Motion && typeof Motion.countUp === 'function') {
      const ptsEls = bodyContainer.querySelectorAll('.col-num-pts[data-count-pts]');
      ptsEls.forEach((el, idx) => {
        if (idx >= 8) return;
        const val = parseInt(el.getAttribute('data-count-pts') || '0', 10);
        if (val !== 0) Motion.countUp(el, val, { duration: 360 });
      });
      const gdEls = bodyContainer.querySelectorAll('.col-num-gd[data-count-gd]');
      gdEls.forEach((el, idx) => {
        if (idx >= 8) return;
        const val = parseInt(el.getAttribute('data-count-gd') || '0', 10);
        if (val !== 0) Motion.countUp(el, val, { duration: 360, signed: true });
      });
    }
  },

  /**
   * Inline Lichkalar Sub-Tab (searchable @username directory)
   */
  async renderInlineContacts(container) {
    const code = this.getActiveCode();
    const lgLbl = this.fmtLeague(code);
    container.innerHTML = `
      <div class="inline-subpanel-box">
        <div style="padding: 28px 16px; text-align: center;">
          <div class="spinner"></div>
          <div style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">${this.escape(this.tr('ui.standings.contactsLoading', 'Lichkalar yuklanmoqda...'))}</div>
        </div>
      </div>
    `;

    try {
      const res = await API.getLeagueContacts(code);
      this._contactsCache = res.contacts || [];
      if (res.league) {
        const sub = document.getElementById('leagueSubtitle');
        if (sub) sub.textContent = this.tr('ui.standings.contactsSubtitle', `${lgLbl} • ${this._contactsCache.length} ta o'yinchi lichkasi`, { league: lgLbl, count: this._contactsCache.length });
      }

      container.innerHTML = `
        <div class="inline-subpanel-box" id="inlineContactsBox">
          <div class="inline-search-wrap">
            ${UI.icon('search', 16, 'inline-search-icon')}
            <input
              type="search"
              id="inlineContactsSearch"
              class="form-control inline-search-input"
              placeholder="${this.escape(this.tr('ui.standings.contactsSearchPlaceholder', 'Klub, ism yoki @username qidirish...'))}"
              oninput="StandingsView.filterInlineContacts(this.value)"
            />
          </div>
          <div class="inline-contacts-list" id="inlineContactsList">
            ${this.renderContactsItems(this._contactsCache, false)}
          </div>
        </div>
      `;
    } catch (err) {
      container.innerHTML = `
        <div class="state-box">
          <h3 style="color: var(--loss);">${this.escape(this.tr('ui.standings.contactsLoadError', "Lichkalarni yuklab bo'lmadi"))}</h3>
          <p>${this.escape(err.message || this.tr('ui.common.serverError', 'Server xatosi'))}</p>
          <button type="button" class="pill on" onclick="StandingsView.loadActiveSubTab()">${this.escape(this.tr('ui.common.retry', 'Qayta urinish'))}</button>
        </div>
      `;
    }
  },

  filterInlineContacts(q) {
    const list = document.getElementById('inlineContactsList');
    if (!list) return;
    const query = String(q || '').trim().toLowerCase();
    const filtered = query
      ? this._contactsCache.filter(c =>
        (c.club_name || '').toLowerCase().includes(query) ||
        (c.player_name || '').toLowerCase().includes(query) ||
        (c.username || '').toLowerCase().includes(query)
      )
      : this._contactsCache;
    list.innerHTML = this.renderContactsItems(filtered, false);
  },

  /**
   * Inline To'purarlar Sub-Tab (goals leaderboard)
   */
  async renderInlineScorers(container) {
    const code = this.getActiveCode();
    const lgLbl = this.fmtLeague(code);
    container.innerHTML = `
      <div class="inline-subpanel-box">
        <div style="padding: 28px 16px; text-align: center;">
          <div class="spinner"></div>
          <div style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">${this.escape(this.tr('ui.standings.scorersLoading', "To'purarlar jadvali yuklanmoqda..."))}</div>
        </div>
      </div>
    `;

    try {
      const res = await API.getLeagueScorers(code);
      this._scorersCache = res.scorers || [];
      const sub = document.getElementById('leagueSubtitle');
      if (sub) sub.textContent = this.tr('ui.standings.scorersSubtitle', `${lgLbl} • Eng ko'p gol urgan jamoalar`, { league: lgLbl });

      if (!this._scorersCache.length) {
        container.innerHTML = `
          <div class="inline-subpanel-box" style="text-align:center;padding:30px 16px;">
            <div style="color:var(--white);font-weight:700;font-size:15px;margin-bottom:4px;">${this.escape(this.tr('ui.standings.scorersEmptyTitle', `${lgLbl}da hali gollar yo'q`, { league: lgLbl }))}</div>
            <div style="color:var(--text-secondary);font-size:12.5px;">${this.escape(this.tr('ui.standings.scorersEmptySub', "O'yinlar natijalari kiritilgach to'purarlar jadvali shu yerda chiqadi."))}</div>
          </div>
        `;
        return;
      }

      container.innerHTML = `
        <div class="inline-subpanel-box" id="inlineScorersBox">
          <div class="scorers-head-row">
            <span>${this.escape(this.tr('ui.standings.colRank', '#'))}</span>
            <span style="text-align:left;padding-left:6px;">${this.escape(this.tr('ui.standings.colClub', "Klub / O'yinchi"))}</span>
            <span>${this.escape(this.tr('ui.standings.colPlayed', "O'"))}</span>
            <span>${this.escape(this.tr('ui.standings.colAvg', "O'rt"))}</span>
            <span>${this.escape(this.tr('ui.standings.colGoals', 'Gol'))}</span>
          </div>
          <div class="scorers-list">
            ${this._scorersCache.map((s, idx) => {
        const rank = idx + 1;
        const isTop3 = rank <= 3;
        const displayClub = s.club_name || s.player_name;
        const isWithdrawnScorer = s.status === 'withdrawn' || (!s.club_logo && String(displayClub).toLowerCase() === 'chetlatilgan');
        return `
                <div
                  class="scorer-row ${isTop3 ? 'is-top3' : ''}"
                  role="button"
                  tabindex="0"
                  onclick="StandingsView.openPlayerProfile(${s.participant_id})"
                >
                  <span class="scorer-rank ${rank === 1 ? 'r1' : (rank === 2 ? 'r2' : (rank === 3 ? 'r3' : ''))}">${rank}</span>
                  <div class="scorer-club">
                    ${isWithdrawnScorer ? UI.withdrawnBadgeHtml(26) : UI.clubLogoHtml(s.club_logo, displayClub, s.club_badge_color, 26)}
                    <div class="scorer-club-meta">
                      <strong>${this.escape(displayClub)} ${s.is_vip ? '<b class="tag-vip">VIP</b>' : ''}</strong>
                      <small>${this.escape(s.player_name)}</small>
                    </div>
                  </div>
                  <span class="scorer-num">${s.played || 0}</span>
                  <span class="scorer-avg">${s.avg_goals ?? 0}</span>
                  <span class="scorer-goals">${s.goals_for || 0}</span>
                </div>
              `;
      }).join('')}
          </div>
        </div>
      `;
    } catch (err) {
      container.innerHTML = `
        <div class="state-box">
          <h3 style="color: var(--loss);">${this.escape(this.tr('ui.standings.scorersLoadError', "To'purarlarni yuklab bo'lmadi"))}</h3>
          <p>${this.escape(err.message || this.tr('ui.common.serverError', 'Server xatosi'))}</p>
          <button type="button" class="pill on" onclick="StandingsView.loadActiveSubTab()">${this.escape(this.tr('ui.common.retry', 'Qayta urinish'))}</button>
        </div>
      `;
    }
  },

  /**
   * Dark-mode Player Profile Modal when clicking a club/row
   */
  async openPlayerProfile(participantId) {
    if (!participantId) return;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }

    UI.modal('playerProfileModal', `
      <div style="padding: 24px 8px; text-align: center;">
        <div class="spinner"></div>
        <div style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">${this.escape(this.tr('ui.standings.profileModalLoading', "O'yinchi profili yuklanmoqda..."))}</div>
      </div>
    `);

    try {
      const res = await API.getPlayerProfile(participantId);
      const pr = res.profile;
      if (!pr) throw new Error(this.tr('ui.standings.profileModalLoadError', 'Profil topilmadi'));
      const st = pr.stats || {};
      const gd = st.goal_diff || 0;
      const gdTxt = gd > 0 ? `+${gd}` : String(gd);
      const logoBig = pr.status === 'withdrawn'
        ? UI.withdrawnBadgeHtml(64)
        : UI.clubLogoHtml(pr.club_logo, pr.club_name || pr.player_name, pr.club_badge_color, 64);

      UI.modal('playerProfileModal', `
        <div class="pp-modal-head">
          <span class="admin-badge badge-cyan">${this.escape(this.fmtLeague(pr.league_code || 'A'))}</span>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('playerProfileModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">
            ${UI.icon('x', 15)}
          </button>
        </div>

        <div class="pp-hero">
          <div class="pp-logo-ring ${pr.is_vip ? 'is-vip-gold' : ''}">${logoBig}</div>
          <h3 class="pp-club-name">
            ${this.escape(pr.club_name || pr.player_name)}
            ${pr.is_vip ? `<span class="tag-vip tag-vip-crown" style="margin-left:6px;vertical-align:middle;">${UI.icon('crown', 10)}<span>VIP</span></span>` : ''}
          </h3>
          ${(Array.isArray(pr.reigning_titles) && pr.reigning_titles.length > 0) || pr.ucl_direct_qualified ? `
            <div class="profile-titles-strip" style="justify-content:center;margin:6px 0 4px;">
              ${UI.reigningTitleBadgesHtml(pr.reigning_titles, Boolean(pr.ucl_direct_qualified), { compact: false })}
            </div>
          ` : ''}
          <div class="pp-player-name">
            <span>${this.escape(pr.player_name)}</span>
            ${pr.username && pr.player_name !== '@' + pr.username ? `<span class="pp-username">@${this.escape(pr.username)}</span>` : ''}
            ${!pr.username && pr.status !== 'withdrawn' ? `<span class="contact-no-username-pill">${this.escape(this.tr('ui.standings.noUsernameNote', "@username qo'yilmagan"))}</span>` : ''}
          </div>
          ${pr.club_league ? `<div class="pp-club-league">${this.escape(pr.club_league)}</div>` : ''}
        </div>

        <div class="pp-stats-grid">
          <div class="pp-stat-box">
            <small>${this.escape(this.tr('ui.standings.statRank', "O'RIN"))}</small>
            <strong>#${st.rank ?? '—'}</strong>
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

        ${pr.username && pr.telegram_link ? `
          <button
            type="button"
            class="pill on pp-tg-btn"
            id="ppWriteTelegramBtn"
            data-tg-link="${this.escape(pr.telegram_link)}"
            onclick="StandingsView.openTelegramDm(this.getAttribute('data-tg-link'))"
          >
            ${UI.icon('send', 15)}
            <span>${this.escape(this.tr('ui.standings.writeTelegramBtn', `Telegram lichkasiga yozish (@${pr.username})`, { username: pr.username }))}</span>
          </button>
        ` : (!pr.username && (pr.telegram_link || pr.can_ping)) ? `
          <div class="pp-fallback-actions">
            ${pr.telegram_link ? `
              <a
                href="${this.escape(pr.telegram_link)}"
                class="pill pp-tg-fallback-btn"
                onclick="StandingsView.openTelegramDm(this.getAttribute('href')); return false;"
              >
                ${UI.icon('message-circle', 14)}
                <span>${this.escape(this.tr('ui.standings.openDmBtn', 'Lichkani ochish'))}</span>
              </a>
            ` : ''}
            ${pr.can_ping && window.App?.currentUser?.id !== pr.id ? `
              <button
                type="button"
                class="pill on pp-ping-btn"
                onclick="StandingsView.pingPlayer(${pr.id}, this)"
              >
                ${UI.icon('bell', 14)}
                <span>${this.escape(this.tr('ui.standings.pingBotBtn', 'Bot orqali chaqirish'))}</span>
              </button>
            ` : ''}
          </div>
        ` : `
          <div class="pp-no-username">${this.escape(this.tr('ui.standings.noTelegramLink', "Ushbu o'yinchi uchun Telegram lichka havolasi mavjud emas."))}</div>
        `}

        <button type="button" class="pill" style="width: 100%; margin-top: 10px;" onclick="UI.closeModal('playerProfileModal')">
          ${this.escape(this.tr('ui.common.close', 'Yopish'))}
        </button>
      `);
    } catch (err) {
      UI.closeModal('playerProfileModal');
      UI.toast(err.message || this.tr('ui.standings.profileModalLoadError', "Profilni yuklab bo'lmadi"), 'error');
    }
  },

  openTelegramDm(url) {
    if (!url || (!url.startsWith('https://t.me/') && !url.startsWith('tg://user?id='))) return;
    try { window.TelegramService?.haptic('selection'); } catch (e) { }
    if (window.TelegramService && typeof TelegramService.openTelegramLink === 'function') {
      TelegramService.openTelegramLink(url);
    } else if (url.startsWith('tg://')) {
      window.location.href = url;
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },

  /**
   * Lichkalar Modal (backward-compatible entrypoint from Profile/other screens)
   */
  async openContactsModal(leagueCode = null) {
    const code = leagueCode || this.getActiveCode();
    const lgLbl = this.fmtLeague(code);
    try { window.TelegramService?.haptic('selection'); } catch (e) { }

    UI.modal('contactsModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('message-circle', 13)} <span>${this.escape(this.tr('ui.standings.contactsModalHeader', `${lgLbl} • Lichkalar`, { league: lgLbl }))}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('contactsModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:4px;">${this.escape(this.tr('ui.standings.contactsModalTitle', "O'yinchilar lichkalari"))}</h3>
      <p style="text-align:left;margin-bottom:10px;">${this.escape(this.tr('ui.standings.contactsModalSub', "Raqibingiz bilan o'yin vaqtini kelishish uchun to'g'ridan-to'g'ri yozing."))}</p>
      <div style="padding: 20px; text-align: center;"><div class="spinner"></div></div>
    `);

    try {
      const res = await API.getLeagueContacts(code);
      this._contactsCache = res.contacts || [];
      UI.modal('contactsModal', `
        <div class="pp-modal-head">
          <span class="admin-badge badge-cyan">${UI.icon('message-circle', 13)} <span>${this.escape(this.tr('ui.standings.contactsModalHeader', `${lgLbl} • Lichkalar`, { league: lgLbl }))} (${this._contactsCache.length})</span></span>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('contactsModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
        </div>
        <h3 style="text-align:left;margin-bottom:8px;">${this.escape(this.tr('ui.standings.contactsModalTitle', "O'yinchilar lichkalari"))}</h3>
        <input
          type="search"
          id="contactsSearchInput"
          class="form-control"
          placeholder="${this.escape(this.tr('ui.standings.contactsSearchPlaceholder', 'Klub, ism yoki @username qidirish...'))}"
          style="margin-bottom:10px;"
          oninput="StandingsView.filterContacts(this.value)"
        />
        <div class="contacts-list-scroll" id="contactsListBody">
          ${this.renderContactsItems(this._contactsCache, true)}
        </div>
        <button type="button" class="pill" style="width:100%;margin-top:12px;" onclick="UI.closeModal('contactsModal')">${this.escape(this.tr('ui.common.close', 'Yopish'))}</button>
      `);
    } catch (err) {
      UI.closeModal('contactsModal');
      UI.toast(err.message || this.tr('ui.standings.contactsLoadError', "Lichkalarni yuklab bo'lmadi"), 'error');
    }
  },

  filterContacts(q) {
    const list = document.getElementById('contactsListBody');
    if (!list) return;
    const query = String(q || '').trim().toLowerCase();
    const filtered = query
      ? this._contactsCache.filter(c =>
        (c.club_name || '').toLowerCase().includes(query) ||
        (c.player_name || '').toLowerCase().includes(query) ||
        (c.username || '').toLowerCase().includes(query)
      )
      : this._contactsCache;
    list.innerHTML = this.renderContactsItems(filtered, true);
  },

  async pingPlayer(participantId, btnEl = null, matchId = null) {
    if (!participantId) return;
    const prevHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerHTML = `${UI.icon('clock', 12)} <span>...</span>`;
    }
    try {
      const res = matchId
        ? await API.pingMatchOpponent(matchId, participantId)
        : await API.pingPlayer(participantId);
      try { window.TelegramService?.haptic('success'); } catch (e) { }
      UI.toast(res.message || this.tr('ui.standings.pingSuccessToast', 'Raqibingizga bot orqali chaqiruv yuborildi!'), 'success', 4200);
      if (btnEl) {
        btnEl.innerHTML = `${UI.icon('check', 12)} <span>${this.escape(this.tr('ui.standings.pingSent', 'Yuborildi'))}</span>`;
        setTimeout(() => {
          if (btnEl && btnEl.isConnected) {
            btnEl.disabled = false;
            btnEl.innerHTML = prevHtml;
          }
        }, 4500);
      }
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) { }
      UI.toast(err.message || this.tr('ui.standings.pingErrorToast', "Chaqiruv yuborib bo'lmadi"), err.status === 429 ? 'warning' : 'error', 4200);
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.innerHTML = prevHtml;
      }
    }
  },

  renderContactsItems(items, fromModal = false) {
    if (!items || items.length === 0) {
      return `<div class="admin-empty-text">${this.escape(this.tr('ui.standings.contactsEmpty', "Mos o'yinchi topilmadi."))}</div>`;
    }
    const myParticipantId = window.App?.currentUser?.id || null;
    return items.map(c => {
      const hasUsername = Boolean(c.username);
      const hasFallbackLink = !hasUsername && Boolean(c.telegram_link);
      const canPing = !hasUsername && Boolean(c.can_ping) && myParticipantId !== c.participant_id;
      const subtitleHtml = hasUsername
        ? `<small>${this.escape(c.player_name)}${c.player_name !== '@' + c.username ? ' • @' + this.escape(c.username) : ''}</small>`
        : `<small class="contact-no-username-note">${this.escape(this.tr('ui.standings.noUsernameNote', "@username qo'yilmagan"))}</small>`;

      let actionsHtml = `<span class="contact-no-dm">${this.escape(this.tr('ui.standings.noLink', 'Ulanmagan'))}</span>`;
      if (hasUsername && c.telegram_link) {
        actionsHtml = `
          <button
            type="button"
            class="contact-dm-btn"
            data-tg-link="${this.escape(c.telegram_link)}"
            onclick="StandingsView.openTelegramDm(this.getAttribute('data-tg-link'))"
          >
            ${UI.icon('message-circle', 13)}
            <span>${this.escape(this.tr('ui.standings.writeBtn', 'Yozish'))}</span>
          </button>
        `;
      } else if (hasFallbackLink || canPing) {
        actionsHtml = `
          <div class="contact-actions-pair">
            ${hasFallbackLink ? `
              <a
                href="${this.escape(c.telegram_link)}"
                class="contact-dm-btn contact-dm-btn-subtle"
                onclick="StandingsView.openTelegramDm(this.getAttribute('href')); return false;"
              >
                ${UI.icon('message-circle', 12)}
                <span>${this.escape(this.tr('ui.standings.dmBtn', 'Lichka'))}</span>
              </a>
            ` : ''}
            ${canPing ? `
              <button
                type="button"
                class="contact-ping-btn"
                onclick="StandingsView.pingPlayer(${c.participant_id}, this)"
              >
                ${UI.icon('bell', 12)}
                <span>${this.escape(this.tr('ui.standings.pingBtn', 'Chaqirish'))}</span>
              </button>
            ` : ''}
          </div>
        `;
      }

      return `
        <div class="contact-item-row">
          <div class="contact-item-left" onclick="${fromModal ? "UI.closeModal('contactsModal'); " : ''}StandingsView.openPlayerProfile(${c.participant_id})" style="cursor:pointer;">
            ${UI.clubLogoHtml(c.club_logo, c.club_name || c.player_name, c.club_badge_color, 30)}
            <div class="contact-item-text">
              <strong>${this.escape(c.club_name || c.player_name)} ${c.is_vip ? '<b class="tag-vip">VIP</b>' : ''}</strong>
              ${subtitleHtml}
            </div>
          </div>
          ${actionsHtml}
        </div>
      `;
    }).join('');
  },

  recordRowPositions() {
    this.previousPositions.clear();
    document.querySelectorAll('.table-data-row').forEach(r => {
      const key = r.getAttribute('data-key');
      if (key) this.previousPositions.set(key, r.getBoundingClientRect().top);
    });
  },

  applyFlipAnimation() {
    document.querySelectorAll('.table-data-row').forEach(r => {
      const key = r.getAttribute('data-key');
      if (key && this.previousPositions.has(key)) {
        const deltaY = this.previousPositions.get(key) - r.getBoundingClientRect().top;
        if (deltaY !== 0) {
          r.style.transform = `translateY(${deltaY}px)`;
          r.style.transition = 'none';
          requestAnimationFrame(() => {
            r.style.transition = 'transform 400ms cubic-bezier(0.2, 0.8, 0.2, 1)';
            r.style.transform = '';
          });
        }
      }
    });
  },

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.StandingsView = StandingsView;
