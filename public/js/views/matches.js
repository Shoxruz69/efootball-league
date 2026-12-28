/**
 * Natija Kiritish (Matches & Result Entry View)
 * eFootball 2026 Mobile UI
 * Features:
 * - Round chips horizontal scroll (1-tur, 2-tur...)
 * - Selected chip: blue gradient with white text; unselected: black with cyan text
 * - Match cards: dark #1c1c22 rounded 16px, host - score - guest, Mezbon/Mehmon captions
 * - Pending score "-  :  -", confirmed score "3 - 1" large white
 * - Status pills: "Kutilmoqda" cyan on black, "Tasdiqlangan" green on black
 * - Locked match modal for third parties with lock SVG:
 *   "Uchrashuv tafsilotlari - Ushbu natijani faqat unda qatnashuvchi ikki o'yinchi kirita oladi."
 * - Card success animation (scale pulse + green glow, 600ms)
 * - Upload flow with skeleton shimmer/progress, success, and error retry states
 */
const MatchesView = {
  currentRound: null,
  allRounds: [],
  activeTab: null, // 'A' | 'B' | 'C' | 'D' | 'UCL' | 'CHALLENGE'
  _activeRequestId: 0,
  playoffStage: 'R16',
  playoffData: null,
  playoffSelectedFile: null,
  playoffSelectedFileUrl: null,
  selectedFile: null,
  selectedFileUrl: null,
  adminSelectedFile: null,
  adminSelectedFileUrl: null,
  uploadState: 'idle', // 'idle' | 'uploading' | 'success' | 'error'
  lastConfirmedMatchId: null,

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  fmtLeague(code) {
    return window.I18n?.formatLeague ? I18n.formatLeague(code) : `${code} Liga`;
  },

  fmtRound(round) {
    return window.I18n?.formatRound ? I18n.formatRound(round) : `${round}-tur`;
  },

  revokeObjectUrls(which = 'all') {
    if ((which === 'all' || which === 'player') && this.selectedFileUrl) {
      try { URL.revokeObjectURL(this.selectedFileUrl); } catch (e) {}
      this.selectedFileUrl = null;
    }
    if ((which === 'all' || which === 'admin') && this.adminSelectedFileUrl) {
      try { URL.revokeObjectURL(this.adminSelectedFileUrl); } catch (e) {}
      this.adminSelectedFileUrl = null;
    }
    if ((which === 'all' || which === 'playoff') && this.playoffSelectedFileUrl) {
      try { URL.revokeObjectURL(this.playoffSelectedFileUrl); } catch (e) {}
      this.playoffSelectedFileUrl = null;
    }
  },

  safeUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/api/media/') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
      return trimmed;
    }
    return '';
  },

  openCurrentScreenshot() {
    const url = this.safeUrl(this.currentMatch?.screenshot_url);
    if (!url) return;
    const title = this.currentMatch
      ? `${this.currentMatch.home_player_name || this.tr('ui.common.home', 'Mezbon')} vs ${this.currentMatch.away_player_name || this.tr('ui.common.away', 'Mehmon')}`
      : this.tr('ui.matches.matchScreenshotTitle', "O'yin skrinshoti");
    if (window.ProfileView && typeof ProfileView.openScreenshotModal === 'function') {
      ProfileView.openScreenshotModal(url, title);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },

  formatDeadlineRemaining(isoStr) {
    if (!isoStr) return '';
    const diffMs = new Date(isoStr).getTime() - Date.now();
    if (!Number.isFinite(diffMs)) return '';
    if (diffMs <= 0) return this.tr('ui.matches.deadlineEnded', 'Dedlayn tugagan');
    const totalMin = Math.floor(diffMs / 60000);
    const hrs = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    if (hrs > 0) return this.tr('ui.matches.deadlineHours', `Dedlayngacha: ${hrs}s ${mins}daq`, { hrs, mins });
    return this.tr('ui.matches.deadlineMins', `Dedlayngacha: ${mins} daq`, { mins });
  },

  formatTimeSlotLabel(slot) {
    if (!slot) return '';
    return String(slot).toLowerCase() === 'now' ? this.tr('ui.matches.timeNow', 'Hozir') : String(slot);
  },

  toggleTimePicker(matchId) {
    const el = document.getElementById(`matchTimePicker_${matchId}`);
    if (!el) return;
    el.classList.toggle('is-open');
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
  },

  async submitProposeTime(matchId, timeSlot, btnEl = null) {
    if (btnEl) btnEl.disabled = true;
    try {
      await API.proposeMatchTime(matchId, timeSlot);
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(this.tr('ui.matches.timeProposedToast', `Vaqt taklif qilindi: ${this.formatTimeSlotLabel(timeSlot)}`, { time: this.formatTimeSlotLabel(timeSlot) }), 'success', 3800);
      await this.loadMatches();
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      UI.toast(err.message || this.tr('ui.matches.timeProposeError', 'Vaqt taklif qilishda xatolik yuz berdi.'), 'error', 3800);
      if (btnEl) btnEl.disabled = false;
    }
  },

  async confirmProposedTime(matchId, btnEl = null) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = this.tr('ui.matches.timeConfirming', 'Tasdiqlanmoqda...');
    }
    try {
      await API.confirmMatchTime(matchId);
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      UI.toast(this.tr('ui.matches.timeConfirmedToast', "O'yin vaqti kelishildi!"), 'success', 3800);
      await this.loadMatches();
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      UI.toast(err.message || this.tr('ui.matches.timeConfirmError', 'Vaqtni tasdiqlashda xatolik yuz berdi.'), 'error', 3800);
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = this.tr('ui.common.confirm', 'Tasdiqlash');
      }
    }
  },

  renderMatchTimeAgreementHtml(m, isMyMatch, myParticipantId) {
    if (!isMyMatch || m.status !== 'scheduled') return '';
    if (m.home_status === 'withdrawn' || m.away_status === 'withdrawn' || m.home_status === 'vacant' || m.away_status === 'vacant') {
      return '';
    }

    const agreed = m.agreed_time ? this.formatTimeSlotLabel(m.agreed_time) : '';
    const proposed = m.proposed_time ? this.formatTimeSlotLabel(m.proposed_time) : '';
    const proposedByMe = Boolean(
      m.proposed_by_participant_id &&
      myParticipantId &&
      Number(m.proposed_by_participant_id) === Number(myParticipantId)
    );

    const chips = [
      { val: 'now', label: this.tr('ui.matches.timeNow', 'Hozir'), fast: true },
      { val: '17:00', label: '17:00' },
      { val: '18:00', label: '18:00' },
      { val: '19:00', label: '19:00' },
      { val: '20:00', label: '20:00' },
      { val: '21:00', label: '21:00' },
      { val: '22:00', label: '22:00' }
    ];

    let statusRowHtml = '';
    if (agreed) {
      statusRowHtml = `
        <div class="match-time-row is-agreed">
          <span class="match-time-badge is-agreed">
            ${UI.icon('check-circle', 13)}
            <span>${this.escape(this.tr('ui.matches.timeAgreed', `Kelishildi: ${agreed}`, { time: agreed }))}</span>
          </span>
          <button type="button" class="match-time-toggle-btn" onclick="MatchesView.toggleTimePicker(${m.id})">
            ${this.escape(this.tr('ui.common.change', "O'zgartirish"))}
          </button>
        </div>
      `;
    } else if (proposed && !proposedByMe) {
      statusRowHtml = `
        <div class="match-time-row is-incoming">
          <span class="match-time-badge is-pending">
            ${UI.icon('clock', 13)}
            <span>${this.escape(this.tr('ui.matches.timeOppProposal', `Raqib taklifi: ${proposed}`, { time: proposed }))}</span>
          </span>
          <div class="match-time-inline-btns">
            <button type="button" class="match-time-accept-btn" onclick="MatchesView.confirmProposedTime(${m.id}, this)">
              ${UI.icon('check', 12)}
              <span>${this.escape(this.tr('ui.common.confirm', 'Tasdiqlash'))}</span>
            </button>
            <button type="button" class="match-time-toggle-btn" onclick="MatchesView.toggleTimePicker(${m.id})">
              ${this.escape(this.tr('ui.matches.timeOther', 'Boshqa vaqt'))}
            </button>
          </div>
        </div>
      `;
    } else if (proposed && proposedByMe) {
      statusRowHtml = `
        <div class="match-time-row is-outgoing">
          <span class="match-time-badge is-waiting">
            ${UI.icon('clock', 13)}
            <span>${this.escape(this.tr('ui.matches.timeSentWaiting', `Taklif yuborildi: ${proposed} (javob kutilmoqda)`, { time: proposed }))}</span>
          </span>
          <button type="button" class="match-time-toggle-btn" onclick="MatchesView.toggleTimePicker(${m.id})">
            ${this.escape(this.tr('ui.common.change', "O'zgartirish"))}
          </button>
        </div>
      `;
    } else {
      statusRowHtml = `
        <button type="button" class="pill match-time-trigger-btn" onclick="MatchesView.toggleTimePicker(${m.id})">
          ${UI.icon('clock', 14)}
          <span>${this.escape(this.tr('ui.matches.timeAgreeBtn', 'Vaqt kelishish'))}</span>
        </button>
      `;
    }

    return `
      <div class="match-time-box" id="matchTimeBox_${m.id}">
        ${statusRowHtml}
        <div class="match-time-chips" id="matchTimePicker_${m.id}">
          <span class="match-time-chips-label">${this.escape(this.tr('ui.matches.timePickLabel', "O'yin vaqtini tanlang (raqibga botdan xabar boradi):"))}</span>
          <div class="match-time-chips-grid">
            ${chips.map(ch => `
              <button
                type="button"
                class="match-time-chip ${ch.fast ? 'is-fast' : ''} ${m.proposed_time === ch.val ? 'is-active' : ''}"
                onclick="MatchesView.submitProposeTime(${m.id}, '${ch.val}', this)"
              >
                ${ch.fast ? UI.icon('flame', 12) : ''}
                <span>${this.escape(ch.label)}</span>
              </button>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  },

  getAllowedTabs() {
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);
    if (isAdmin) {
      return ['A', 'B', 'C', 'D', 'UCL', 'CHALLENGE'];
    }
    const tabs = [];
    const myLeagueCode = window.App?.currentUser?.league_code
      ? String(window.App.currentUser.league_code).toUpperCase()
      : null;
    if (myLeagueCode && ['A', 'B', 'C', 'D'].includes(myLeagueCode)) {
      tabs.push(myLeagueCode);
    }
    const mp = window.App?.myPlayoffs || { ucl: false, challenge: false };
    if (mp.ucl) tabs.push('UCL');
    if (mp.challenge) tabs.push('CHALLENGE');
    return tabs;
  },

  renderLeagueSwitcherTabsHtml(allowedTabs = null) {
    const tabs = Array.isArray(allowedTabs) ? allowedTabs : this.getAllowedTabs();
    if (tabs.length === 0) return '';
    return tabs.map((c) => {
      if (c === 'UCL') {
        return `
          <button type="button" class="league-tab-btn is-playoff-ucl ${this.activeTab === 'UCL' ? 'active' : ''}" data-league-code="UCL" id="matchesTabUcl" onclick="MatchesView.switchLeague('UCL')">
            ${UI.icon('trophy', 13)}
            <span>${this.escape(this.tr('ui.playoff.chlShort', 'ChL'))}</span>
          </button>
        `;
      }
      if (c === 'CHALLENGE') {
        return `
          <button type="button" class="league-tab-btn is-playoff-ch ${this.activeTab === 'CHALLENGE' ? 'active' : ''}" data-league-code="CHALLENGE" id="matchesTabChallenge" onclick="MatchesView.switchLeague('CHALLENGE')">
            ${UI.icon('shield', 13)}
            <span>${this.escape(this.tr('ui.playoff.challengeShort', 'Chellenj'))}</span>
          </button>
        `;
      }
      return `<button type="button" class="league-tab-btn ${this.activeTab === c ? 'active' : ''}" data-league-code="${c}" onclick="MatchesView.switchLeague('${c}')">${this.escape(this.fmtLeague(c))}</button>`;
    }).join('');
  },

  refreshAllowedTabsUI() {
    const bar = document.getElementById('matchesLeagueSwitcher');
    if (!bar) return;
    const allowed = this.getAllowedTabs();
    if (allowed.length > 0 && !allowed.includes(this.activeTab)) {
      this.activeTab = allowed[0];
    }
    bar.innerHTML = this.renderLeagueSwitcherTabsHtml(allowed);
    bar.style.display = allowed.length > 0 ? '' : 'none';
  },

  async render(container) {
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);
    const allowedTabs = this.getAllowedTabs();
    const myLeagueCode = window.App?.currentUser?.league_code
      ? String(window.App.currentUser.league_code).toUpperCase()
      : null;
    const defaultCode = allowedTabs.length > 0
      ? (isAdmin && window.App?.activeLeagueCode && allowedTabs.includes(App.activeLeagueCode) ? App.activeLeagueCode : allowedTabs[0])
      : (myLeagueCode || window.App?.activeLeagueCode || 'A');

    if (!this.activeTab || (allowedTabs.length > 0 && !allowedTabs.includes(this.activeTab))) {
      this.activeTab = defaultCode;
    }
    const isPlayoffTab = this.activeTab === 'UCL' || this.activeTab === 'CHALLENGE';
    const code = isPlayoffTab ? (myLeagueCode || 'A') : this.activeTab;
    const hasCached = !isPlayoffTab && allowedTabs.length > 0 && Boolean(window.API?.getCachedMatches && API.getCachedMatches(code));

    container.innerHTML = `
      <section class="view-section">
        <div class="view-header">
          <div class="view-title-row">
            ${UI.icon('swords', 20)}
            <h1>${this.escape(this.tr('ui.matches.title', "O'yinlar"))}</h1>
          </div>
          <p class="view-subtitle" id="matchesSubtitle">${this.escape(isPlayoffTab
            ? (this.activeTab === 'CHALLENGE' ? this.tr('ui.cups.challengeTab', 'Chellenj Liga') : this.tr('ui.cups.uclTab', 'Chempionlar Ligasi'))
            : `${this.fmtLeague(code)} • ${this.tr('ui.matches.subtitle', 'Joriy tur uchrashuvi va natija kiritish')}`)}</p>
        </div>

        <div class="league-switcher-bar matches-comp-tabs" id="matchesLeagueSwitcher" style="${allowedTabs.length === 0 ? 'display:none;' : ''}">
          ${this.renderLeagueSwitcherTabsHtml(allowedTabs)}
        </div>

        <!-- Round / Stage Selector Chips -->
        <div class="chips-scroll-bar" id="roundChipsBar">
          ${hasCached ? '' : `<div style="color: var(--muted); font-size: 13px; padding: 6px;">${this.escape(this.tr('ui.matches.loadingRounds', 'Turlar yuklanmoqda...'))}</div>`}
        </div>

        <!-- Matches List -->
        <div class="matches-list" id="matchesList">
          ${hasCached ? '' : `
            <div style="padding: 32px 16px; text-align: center;">
              <div class="spinner"></div>
              <div class="loading-status-text" style="color: var(--muted); font-size: 13px; font-weight: 500; margin-top: 8px;">
                ${this.escape(this.tr('ui.matches.loadingMatches', "O'yinlar yuklanmoqda..."))}
              </div>
            </div>
          `}
        </div>
      </section>
    `;

    if (!isAdmin && allowedTabs.length === 0) {
      const chipsBar = document.getElementById('roundChipsBar');
      const listContainer = document.getElementById('matchesList');
      if (chipsBar) chipsBar.innerHTML = '';
      if (listContainer) {
        listContainer.innerHTML = `
          <div class="state-box">
            ${UI.icon('lock', 26)}
            <h3>${this.escape(this.tr('ui.matches.registerFirstTitle', "Avval turnirdan ro'yxatdan o'ting"))}</h3>
            <p>${this.escape(this.tr('ui.matches.noScheduleGuestDesc', "Turnirda qatnashish va o'yinlaringizni ko'rish uchun klub tanlab ro'yxatdan o'ting."))}</p>
            <button class="pill on" onclick="App.showRegisterModal('${this.escape(code)}')" type="button">
              ${this.escape(this.tr('ui.profile.registerBtn', "Ro'yxatdan o'tish"))}
            </button>
          </div>
        `;
      }
      return;
    }

    if (isPlayoffTab) {
      await this.loadPlayoffMatches(this.activeTab, true);
    } else {
      await this.loadMatches();
    }
  },

  switchLeague(code) {
    const allowed = this.getAllowedTabs();
    if (!allowed.includes(code)) return;
    if (this.activeTab === code && this.playoffData) return;

    this.activeTab = code;
    this._activeRequestId += 1;
    this.playoffData = null;

    try { window.UISound?.tab(); } catch (e) {}
    document.querySelectorAll('#matchesLeagueSwitcher .league-tab-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-league-code') === code);
    });

    // Clear previous cards immediately before loading to eliminate stale-tab flicker & race conditions
    const listContainer = document.getElementById('matchesList');
    const chipsBar = document.getElementById('roundChipsBar');
    if (chipsBar) chipsBar.innerHTML = '';
    if (listContainer) {
      listContainer.innerHTML = `<div style="padding:32px 16px;text-align:center;"><div class="spinner"></div></div>`;
    }

    if (code === 'UCL' || code === 'CHALLENGE') {
      this.playoffStage = null;
      this.loadPlayoffMatches(code, true);
      return;
    }
    if (window.App) App.setActiveLeague(code);
    this.currentRound = null;
    this.loadMatches();
  },

  async loadPlayoffMatches(type = 'UCL', forceRefresh = false) {
    const listContainer = document.getElementById('matchesList');
    const chipsBar = document.getElementById('roundChipsBar');
    const subEl = document.getElementById('matchesSubtitle');
    const norm = type === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    const reqId = ++this._activeRequestId;
    const title = norm === 'CHALLENGE'
      ? this.tr('ui.cups.challengeTab', 'Chellenj Liga')
      : this.tr('ui.cups.uclTab', 'Chempionlar Ligasi');

    if (subEl) {
      subEl.textContent = `${title} • ${this.tr('ui.matches.playoffRulesMini', '15 minut • Extra/Pen: Yoqilgan')}`;
    }

    this.playoffData = null;
    if (listContainer) {
      listContainer.innerHTML = `<div style="padding:32px 16px;text-align:center;"><div class="spinner"></div></div>`;
    }

    try {
      const data = await (API.getPlayoffMatches
        ? API.getPlayoffMatches(norm, forceRefresh ? { forceRefresh: true } : {})
        : API.getPlayoffBracket(norm, forceRefresh ? { forceRefresh: true } : {}));
      // Strict race-condition guard: discard stale response if user switched tabs
      if (reqId !== this._activeRequestId || window.App?.currentView !== 'matches' || this.activeTab !== norm) return;
      this.playoffData = data;
      this.renderPlayoffMatchesView(data, { listContainer: document.getElementById('matchesList'), chipsBar: document.getElementById('roundChipsBar') });
    } catch (err) {
      if (reqId !== this._activeRequestId || window.App?.currentView !== 'matches' || this.activeTab !== norm) return;
      if (listContainer) {
        listContainer.innerHTML = `
          <div class="state-box">
            <h3 style="color:var(--loss);">${this.escape(this.tr('ui.playoff.loadError', "Setkani yuklab bo'lmadi"))}</h3>
            <p>${this.escape(err.message || this.tr('ui.common.serverError', 'Server xatoligi'))}</p>
            <button type="button" class="pill on" onclick="MatchesView.loadPlayoffMatches('${norm}', true)">${this.escape(this.tr('ui.common.retry', 'Qayta urinish'))}</button>
          </div>
        `;
      }
    }
  },

  selectPlayoffStage(stageKey) {
    if (!['R16', 'QF', 'SF', 'FINAL'].includes(stageKey)) return;
    this.playoffStage = stageKey;
    try { window.UISound?.tab(); } catch (e) {}
    if (this.playoffData) {
      this.renderPlayoffMatchesView(this.playoffData, {
        listContainer: document.getElementById('matchesList'),
        chipsBar: document.getElementById('roundChipsBar')
      });
    }
  },

  renderPlayoffMatchesView(data, { listContainer, chipsBar } = {}) {
    const type = data?.type === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);
    const myIds = new Set((data?.myParticipantIds || []).map(Number));
    if (window.App?.currentUser?.id) myIds.add(Number(window.App.currentUser.id));

    const roundsByKey = data?.roundsByKey || {};
    const getRoundMeta = (stageKey) => {
      const rk = stageKey === 'FINAL' ? 'F' : stageKey;
      return roundsByKey[stageKey] || roundsByKey[rk] || null;
    };

    const isMatchMine = (m) => Boolean(
      m && (
        (m.home && !m.home.is_tbd && myIds.has(Number(m.home.participant_id))) ||
        (m.away && !m.away.is_tbd && myIds.has(Number(m.away.participant_id)))
      )
    );

    const filterListForRole = (arr) => {
      const raw = Array.isArray(arr) ? arr.filter((m) => m && m.status !== 'empty') : [];
      return isAdmin ? raw : raw.filter(isMatchMine);
    };

    const stageDefs = [
      { key: 'R16', roundKey: 'R16', label: this.tr('ui.matches.stageR16', '1/8 Final'), list: filterListForRole(data?.R16) },
      { key: 'QF', roundKey: 'QF', label: this.tr('ui.matches.stageQF', '1/4 Final'), list: filterListForRole(data?.QF) },
      { key: 'SF', roundKey: 'SF', label: this.tr('ui.matches.stageSF', '1/2 Final'), list: filterListForRole(data?.SF) },
      { key: 'FINAL', roundKey: 'F', label: this.tr('ui.matches.stageFinal', 'Final'), list: filterListForRole(data?.FINAL ? [data.FINAL] : []) }
    ];

    // Pick first stage with active playable matches by default
    if (!this.playoffStage || !stageDefs.some(s => s.key === this.playoffStage)) {
      const preferred = stageDefs.find(s => s.list.some(m => m && m.home && m.away && !m.home.is_tbd && !m.away.is_tbd && m.status !== 'finished'))
        || stageDefs.find(s => s.list.length > 0)
        || stageDefs[0];
      this.playoffStage = preferred.key;
    }

    if (chipsBar) {
      chipsBar.innerHTML = `
        ${stageDefs.map(s => {
          const rMeta = getRoundMeta(s.key);
          const isLocked = Boolean(rMeta && rMeta.status === 'locked');
          return `
            <button
              type="button"
              class="pill ${this.playoffStage === s.key ? 'on' : ''} ${isLocked ? 'is-stage-locked' : ''}"
              onclick="MatchesView.selectPlayoffStage('${s.key}')"
            >
              ${isLocked ? UI.icon('lock', 12) : ''}
              <span>${this.escape(s.label)}</span>
            </button>
          `;
        }).join('')}
        <button
          type="button"
          class="pill"
          style="border-color:rgba(25,201,255,0.35);color:var(--cyan);"
          onclick="if(window.PlayoffBracketView) PlayoffBracketView.openFullScreenOverlay('${type}')"
        >
          ${UI.icon('git-branch', 13)}
          <span>${this.escape(this.tr('ui.playoff.tabBracket', 'Setka'))}</span>
        </button>
      `;
    }

    if (!listContainer) return;

    if (!data?.exists) {
      listContainer.innerHTML = `
        <div class="state-box">
          ${UI.icon(type === 'CHALLENGE' ? 'shield' : 'trophy', 28)}
          <h3>${this.escape(this.tr('ui.playoff.notStartedTitle', "Pley-off qur'asi hali tashlanmagan"))}</h3>
          <p>${this.escape(this.tr('ui.playoff.notStartedDesc', "Ligalar yakunlangach, eng kuchli jamoalar avtomatik setkaga joylanadi."))}</p>
        </div>
      `;
      return;
    }

    const activeStageObj = stageDefs.find(s => s.key === this.playoffStage) || stageDefs[0];
    const activeRoundMeta = getRoundMeta(activeStageObj.key);
    const isStageLocked = Boolean(activeRoundMeta && activeRoundMeta.status === 'locked');
    const items = activeStageObj.list;

    const rulesBarHtml = `
      <div class="playoff-rules-inline-bar">
        <span>${UI.icon('clock', 13)} ${this.escape(this.tr('ui.matches.playoffRulesBar', '15 minut • Extra/Penalti: Yoqilgan'))}</span>
        ${activeRoundMeta?.deadline_formatted && !isStageLocked
          ? `<span class="playoff-deadline-mini">${UI.icon('calendar', 12)} Deadline: ${this.escape(activeRoundMeta.deadline_formatted)}</span>`
          : ''}
        ${data.champion ? `<span class="playoff-champ-mini">${UI.icon('trophy', 13)} ${this.escape(data.champion.club_name)}</span>` : ''}
      </div>
      ${isStageLocked ? `
        <div class="playoff-stage-locked-banner">
          ${UI.icon('lock', 15)}
          <span>Admin hali boshlamagan</span>
        </div>
      ` : ''}
    `;

    if (items.length === 0) {
      listContainer.innerHTML = rulesBarHtml + `
        <div class="state-box">
          ${UI.icon(type === 'CHALLENGE' ? 'shield' : 'trophy', 24)}
          <p>${this.escape(isAdmin
            ? this.tr('ui.playoff.stageEmpty', "Ushbu bosqich juftliklari hali shakllanmagan.")
            : this.tr('ui.playoff.myStageEmpty', "Ushbu bosqichda sizning o‘yiningiz yo‘q. Boshqa juftliklarni Setka orqali kuzatishingiz mumkin."))}</p>
          <button type="button" class="pill" style="border-color:rgba(25,201,255,0.38);color:var(--cyan);" onclick="if(window.PlayoffBracketView) PlayoffBracketView.openFullScreenOverlay('${type}')">
            ${UI.icon('git-branch', 13)}
            <span>${this.escape(type === 'CHALLENGE' ? 'Chellenj Setkasi' : 'ChL Setkasi')}</span>
          </button>
        </div>
      `;
      return;
    }

    listContainer.innerHTML = rulesBarHtml + items.map(m => {
      const h = m.home;
      const a = m.away;
      const hReal = Boolean(h && !h.is_tbd && h.participant_id);
      const aReal = Boolean(a && !a.is_tbd && a.participant_id);
      const bothReal = hReal && aReal;

      const isMyHome = hReal && myIds.has(Number(h.participant_id));
      const isMyAway = aReal && myIds.has(Number(a.participant_id));
      const isParticipant = isMyHome || isMyAway;
      const mySide = isMyHome ? 'home' : (isMyAway ? 'away' : null);

      const subStatus = m.submission_status || (m.status === 'finished' || m.status === 'confirmed' ? 'confirmed' : 'none');
      const isFinished = m.status === 'finished' || m.status === 'confirmed' || subStatus === 'confirmed';
      const isAwaiting = !isFinished && subStatus === 'awaiting_confirmation';
      const isDisputed = !isFinished && subStatus === 'disputed';
      const submittedByMe = Boolean(m.submitted_by && mySide && m.submitted_by.side === mySide);
      const lockedForPlayer = isStageLocked && !isAdmin;
      const canConfirm = !lockedForPlayer && isAwaiting && ((isParticipant && !submittedByMe) || isAdmin);
      const canDispute = !lockedForPlayer && isAwaiting && isParticipant && !submittedByMe;
      const canSubmit = !lockedForPlayer && bothReal && !isFinished && (
        (isParticipant && (subStatus === 'none' || isDisputed)) ||
        isAdmin
      );
      const canAdminEdit = isAdmin && bothReal && isFinished;

      const hasMainScores = m.home_score !== null && m.home_score !== undefined && m.home_score !== '' &&
        m.away_score !== null && m.away_score !== undefined && m.away_score !== '';
      const hasSubScores = m.submitted_home_score !== null && m.submitted_home_score !== undefined && m.submitted_home_score !== '' &&
        m.submitted_away_score !== null && m.submitted_away_score !== undefined && m.submitted_away_score !== '';

      const displayMatchForPill = (isFinished || hasMainScores)
        ? {
            status: 'finished',
            submission_status: subStatus,
            winner_side: m.winner_side,
            home_score: hasMainScores ? Number(m.home_score) : (hasSubScores ? Number(m.submitted_home_score) : null),
            away_score: hasMainScores ? Number(m.away_score) : (hasSubScores ? Number(m.submitted_away_score) : null)
          }
        : (isAwaiting || isDisputed)
          ? { status: 'submitted', home_score: m.submitted_home_score, away_score: m.submitted_away_score }
          : { status: 'scheduled' };

      const penSide = isFinished ? m.penalty_winner : m.submitted_penalty_winner;
      const penClubName = penSide && m[penSide] ? m[penSide].club_name : '';

      let statusPill = `<span class="status-pill status-scheduled">${this.escape(this.tr('ui.matches.statusPending', 'Kutilmoqda'))}</span>`;
      if (isFinished) {
        statusPill = `<span class="status-pill status-finished">${this.escape(this.tr('ui.matches.statusConfirmed', 'Tasdiqlangan'))}</span>`;
      } else if (isAwaiting) {
        statusPill = `<span class="status-pill status-submitted">${this.escape(this.tr('ui.matches.statusAwaiting', 'Tasdiqlash kutilmoqda'))}</span>`;
      } else if (isDisputed) {
        statusPill = `<span class="status-pill status-disputed">${this.escape(this.tr('ui.matches.statusDisputed', 'Bahsli'))}</span>`;
      } else if (!bothReal) {
        statusPill = `<span class="status-pill status-cancelled">${this.escape(this.tr('ui.playoff.waiting', 'Kutilmoqda'))}</span>`;
      }

      const safeShot = this.safeUrl(m.screenshot_url);
      const renderSide = (team, isWinner) => {
        if (!team) {
          return `<div class="pf-team-col"><span class="pf-empty-crest">${UI.icon('shield', 18)}</span><strong>${this.escape(this.tr('ui.playoff.waiting', 'Kutilmoqda'))}</strong><small>—</small></div>`;
        }
        if (team.is_tbd) {
          return `<div class="pf-team-col"><span class="pf-empty-crest">${UI.icon('clock', 18)}</span><strong>${this.escape(team.club_name)}</strong><small>${this.escape(this.tr('ui.playoff.waiting', 'Kutilmoqda'))}</small></div>`;
        }
        return `
          <div class="pf-team-col ${isWinner ? 'is-win' : ''}">
            ${UI.clubLogoHtml(team.club_logo, team.club_name, team.club_badge_color, 34, team.club_short)}
            <strong>${this.escape(team.club_name)}</strong>
            <small>${this.escape(team.username ? `@${team.username}` : (team.player_name || ''))}</small>
          </div>
        `;
      };

      return `
        <div class="match-card playoff-match-card ${isParticipant ? 'is-my-match' : ''} ${isDisputed ? 'is-disputed' : ''}" id="pfMatchCard_${this.escape(m.id)}">
          <div class="pf-card-head">
            <span class="pf-card-label">${this.escape(m.label || activeStageObj.label)}</span>
            ${statusPill}
          </div>

          <div class="pf-card-body">
            ${renderSide(h, isFinished && m.winner_side === 'home')}
            <div class="pf-score-col">
              ${UI.scoreBoardPillHtml(displayMatchForPill)}
              ${penClubName ? `<span class="pf-pen-tag">${this.escape(this.tr('ui.playoff.penWinnerShort', `Pen: ${penClubName}`, { club: penClubName }))}</span>` : ''}
            </div>
            ${renderSide(a, isFinished && m.winner_side === 'away')}
          </div>

          ${isDisputed && m.dispute_reason ? `
            <div class="pf-dispute-box">${UI.icon('alert-triangle', 13)} <span>${this.escape(m.dispute_reason)}</span></div>
          ` : ''}

          <div class="pf-card-actions">
            ${safeShot ? `
              <button type="button" class="pill pf-action-btn" onclick="ProfileView.openScreenshotModal('${this.escape(safeShot)}', '${this.escape((h?.club_name || '') + ' vs ' + (a?.club_name || ''))}')">
                ${UI.icon('image', 13)}
                <span>${this.escape(this.tr('ui.matches.viewScreenshot', 'Skrinshot'))}</span>
              </button>
            ` : ''}
            ${canConfirm ? `
              <button type="button" class="pill on pf-action-btn is-win" onclick="MatchesView.confirmPlayoffMatch('${type}', '${this.escape(m.id)}', this)">
                ${UI.icon('check', 13)}
                <span>${this.escape(this.tr('ui.common.confirm', 'Tasdiqlash'))}</span>
              </button>
            ` : ''}
            ${canDispute ? `
              <button type="button" class="pill pf-action-btn is-danger" onclick="MatchesView.disputePlayoffMatch('${type}', '${this.escape(m.id)}')">
                ${UI.icon('alert-triangle', 13)}
                <span>${this.escape(this.tr('ui.matches.disputeBtn', "E'tiroz"))}</span>
              </button>
            ` : ''}
            ${isAwaiting && submittedByMe ? `
              <span class="pf-waiting-note">${UI.icon('clock', 13)} ${this.escape(this.tr('ui.matches.waitingOppConfirm', "Raqib tasdig'i kutilmoqda"))}</span>
            ` : ''}
            ${canSubmit && !canConfirm ? `
              <button type="button" class="pill on pf-action-btn" onclick="MatchesView.openPlayoffSubmitModal('${type}', '${this.escape(m.id)}')">
                ${UI.icon('camera', 13)}
                <span>${this.escape(this.tr('ui.matches.uploadResultBtn', 'Natija yuklash'))}</span>
              </button>
            ` : ''}
            ${canAdminEdit ? `
              <button type="button" class="pill pf-action-btn" style="border-color:rgba(25,201,255,0.36);color:var(--cyan);" onclick="MatchesView.openPlayoffSubmitModal('${type}', '${this.escape(m.id)}')">
                ${UI.icon('camera', 13)}
                <span>Tahrirlash / Skrinshot</span>
              </button>
            ` : ''}
            ${lockedForPlayer && !isFinished ? `
              <span class="pf-locked-note">${UI.icon('lock', 12)} <span>Admin hali boshlamagan</span></span>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');
  },

  openPlayoffSubmitModal(type, matchId) {
    const m = this.playoffData?.matchesById?.[matchId];
    if (!m || !m.home || !m.away) return;
    this.revokeObjectUrls('playoff');
    this.playoffSelectedFile = null;
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);
    const isEdit = m.status === 'finished' || m.status === 'confirmed';
    const preH = m.home_score !== null && m.home_score !== undefined ? m.home_score : (m.submitted_home_score !== null && m.submitted_home_score !== undefined ? m.submitted_home_score : '');
    const preA = m.away_score !== null && m.away_score !== undefined ? m.away_score : (m.submitted_away_score !== null && m.submitted_away_score !== undefined ? m.submitted_away_score : '');
    const prePen = m.penalty_winner || m.submitted_penalty_winner || '';
    const isPreDraw = preH !== '' && preA !== '' && Number(preH) === Number(preA);
    const existingShot = this.safeUrl(m.screenshot_url);

    UI.modal('playoffResultModal', `
      <div class="pp-modal-head">
        <span class="admin-badge ${type === 'CHALLENGE' ? 'badge-win' : 'badge-cyan'}">${UI.icon(type === 'CHALLENGE' ? 'shield' : 'trophy', 13)} <span>${this.escape(m.label || m.stage)}</span></span>
        <button type="button" class="pp-close-btn" onclick="MatchesView.closePlayoffResultModal()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin:6px 0 4px;">${this.escape(isEdit ? 'Tahrirlash / Skrinshot' : this.tr('ui.matches.uploadResultBtn', 'Natija yuklash'))}</h3>
      <p style="text-align:left;margin:0 0 12px;font-size:12px;color:var(--text-secondary);">
        ${this.escape(m.home.club_name)} vs ${this.escape(m.away.club_name)} • ${this.escape(this.tr('ui.matches.playoffRulesMini', '15 minut • Extra/Pen: Yoqilgan'))}
      </p>

      <form id="pfSubmitResultForm" onsubmit="MatchesView.submitPlayoffResultForm(event, '${this.escape(type)}', '${this.escape(matchId)}')">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
          <div class="form-group" style="margin:0;">
            <label class="form-label" style="font-size:11.5px;">${this.escape(m.home.club_name)}</label>
            <input type="number" id="pfSubHomeScore" class="form-control" min="0" max="99" required value="${preH}" placeholder="0" style="text-align:center;font-size:20px;font-weight:700;" oninput="MatchesView.togglePlayoffPenBox()" />
          </div>
          <div class="form-group" style="margin:0;">
            <label class="form-label" style="font-size:11.5px;">${this.escape(m.away.club_name)}</label>
            <input type="number" id="pfSubAwayScore" class="form-control" min="0" max="99" required value="${preA}" placeholder="0" style="text-align:center;font-size:20px;font-weight:700;" oninput="MatchesView.togglePlayoffPenBox()" />
          </div>
        </div>

        <div id="pfPenWinnerBox" class="playoff-pen-picker" style="display:${isPreDraw ? 'block' : 'none'};">
          <span class="form-label" style="margin-bottom:6px;display:block;color:var(--warning);">${this.escape(this.tr('ui.playoff.pickPenWinner', "Durang! Penaltilar seriyasi g'olibini tanlang:"))}</span>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label class="pf-pen-opt">
              <input type="radio" name="pfPenWinner" value="home" ${prePen === 'home' ? 'checked' : ''} />
              <span>${this.escape(m.home.club_name)}</span>
            </label>
            <label class="pf-pen-opt">
              <input type="radio" name="pfPenWinner" value="away" ${prePen === 'away' ? 'checked' : ''} />
              <span>${this.escape(m.away.club_name)}</span>
            </label>
          </div>
        </div>

        <div class="form-group" style="margin-top:10px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
            <label class="form-label" style="margin:0;">${this.escape(isAdmin ? this.tr('ui.matches.screenshotOptional', 'Skrinshot (ixtiyoriy)') : this.tr('ui.matches.screenshotRequired', "O'yin skrinshoti (Majburiy)"))}</label>
            ${existingShot ? `
              <button type="button" class="pill" style="padding:3px 9px;font-size:11px;min-height:26px;" onclick="ProfileView.openScreenshotModal('${this.escape(existingShot)}', '${this.escape(m.home.club_name + ' vs ' + m.away.club_name)}')">
                ${UI.icon('image', 12)}
                <span>Ko‘rish</span>
              </button>
            ` : ''}
          </div>
          <div class="pg-upload-zone ${existingShot ? 'has-file' : ''}" id="pfShotDropzone" onclick="document.getElementById('pfShotFileInput').click()">
            <input type="file" id="pfShotFileInput" accept="image/jpeg,image/png,image/webp" style="display:none;" onchange="MatchesView.onPlayoffShotSelect(event)" />
            <div id="pfShotPlaceholder" style="${existingShot ? 'display:none;' : ''}">
              ${UI.icon('camera', 22)}
              <div class="pg-upload-title" style="margin-top:6px;">${this.escape(this.tr('ui.matches.pickScreenshot', 'Skrinshot tanlang'))}</div>
            </div>
            <img id="pfShotPreview" class="pg-receipt-preview" src="${existingShot ? this.escape(existingShot) : ''}" style="${existingShot ? 'display:block;' : 'display:none;'}" alt="Screenshot" />
            ${existingShot ? '<div style="font-size:11px;color:var(--text-secondary);margin-top:4px;">Almashtirish uchun bosing</div>' : ''}
          </div>
        </div>

        <div class="ui-dialog-actions" style="margin-top:14px;">
          <button type="button" class="pill ui-dialog-btn" onclick="MatchesView.closePlayoffResultModal()">${this.escape(this.tr('ui.common.cancel', 'Bekor qilish'))}</button>
          <button type="submit" id="btnPfSubmitResult" class="pill on ui-dialog-btn">${this.escape(isEdit ? this.tr('ui.common.save', 'Saqlash') : this.tr('ui.common.submit', 'Yuborish'))}</button>
        </div>
      </form>
    `, { maxWidth: '430px', zIndex: 1500 });
  },

  togglePlayoffPenBox() {
    const hRaw = document.getElementById('pfSubHomeScore')?.value;
    const aRaw = document.getElementById('pfSubAwayScore')?.value;
    const box = document.getElementById('pfPenWinnerBox');
    if (!box) return;
    const isDraw = hRaw !== '' && aRaw !== '' && Number(hRaw) === Number(aRaw);
    box.style.display = isDraw ? 'block' : 'none';
  },

  onPlayoffShotSelect(e) {
    const file = e?.target?.files?.[0];
    if (!file) return;
    this.revokeObjectUrls('playoff');
    this.playoffSelectedFile = file;
    this.playoffSelectedFileUrl = URL.createObjectURL(file);
    const img = document.getElementById('pfShotPreview');
    const ph = document.getElementById('pfShotPlaceholder');
    const z = document.getElementById('pfShotDropzone');
    if (img) { img.src = this.playoffSelectedFileUrl; img.style.display = 'block'; }
    if (ph) ph.style.display = 'none';
    if (z) z.classList.add('has-file');
  },

  closePlayoffResultModal() {
    this.revokeObjectUrls('playoff');
    this.playoffSelectedFile = null;
    UI.closeModal('playoffResultModal');
  },

  async submitPlayoffResultForm(e, type, matchId) {
    e.preventDefault();
    const h = document.getElementById('pfSubHomeScore')?.value;
    const a = document.getElementById('pfSubAwayScore')?.value;
    const isDraw = Number(h) === Number(a);
    const penRadio = document.querySelector('input[name="pfPenWinner"]:checked');
    const penWinner = isDraw ? (penRadio ? penRadio.value : '') : '';
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);

    if (isDraw && !penWinner) {
      UI.toast(this.tr('ui.playoff.pickPenWinner', "Durang bo'lsa penaltilar g'olibini tanlang!"), 'warning');
      return;
    }
    if (!isAdmin && !this.playoffSelectedFile) {
      UI.toast(this.tr('ui.matches.screenshotRequired', "Iltimos, o'yin skrinshotini yuklang."), 'warning');
      return;
    }

    const btn = document.getElementById('btnPfSubmitResult');
    if (btn) { btn.disabled = true; btn.textContent = this.tr('ui.common.sending', 'Yuborilmoqda...'); }

    try {
      const fd = new FormData();
      fd.append('match_id', matchId);
      fd.append('home_score', h);
      fd.append('away_score', a);
      if (penWinner) fd.append('penalty_winner', penWinner);
      if (this.playoffSelectedFile) {
        const compressed = window.UI?.compressImage
          ? await UI.compressImage(this.playoffSelectedFile, { maxWidth: 1280, maxHeight: 1280, quality: 0.78 })
          : this.playoffSelectedFile;
        fd.append('screenshot', compressed);
      }

      const res = await API.submitPlayoffResult(type, fd);
      window.API?.invalidateCache('/api/playoffs');
      window.API?.invalidateCache('/api/brackets');
      try { window.UISound?.success(); } catch (err) {}
      this.closePlayoffResultModal();
      UI.toast(res.message || 'Natija yuborildi!', 'success', 4200);
      await this.loadPlayoffMatches(type, true);
      if (window.PlayoffBracketView?.state?.overlayOpen && PlayoffBracketView.state.type === type) {
        PlayoffBracketView.loadBracket(true);
      }
      if (res?.finalCompleted || String(matchId).toUpperCase().includes('FINAL')) {
        setTimeout(() => window.Celebration?.checkPending?.(true), 250);
      }
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = this.tr('ui.common.submit', 'Yuborish'); }
      UI.toast(err.message || 'Xatolik yuz berdi', 'error', 4200);
    }
  },

  async confirmPlayoffMatch(type, matchId, btnEl = null) {
    const ok = await UI.confirm(
      this.tr('ui.matches.confirmPlayoffMsg', "Raqib kiritgan pley-off hisobini tasdiqlaysizmi? G'olib avtomatik keyingi bosqichga o'tadi."),
      { title: this.tr('ui.common.confirm', 'Tasdiqlash'), confirmText: this.tr('ui.common.confirm', 'Tasdiqlash') }
    );
    if (!ok) return;
    if (btnEl) btnEl.disabled = true;
    try {
      const res = await API.confirmPlayoffResult(type, matchId);
      try { window.UISound?.success(); } catch (e) {}
      UI.toast(res.message || 'Natija tasdiqlandi!', 'success', 4500);
      await this.loadPlayoffMatches(type, true);
      if (res.finalCompleted || String(matchId).toUpperCase().includes('FINAL')) {
        setTimeout(() => window.Celebration?.checkPending?.(true), 250);
      }
    } catch (err) {
      if (btnEl) btnEl.disabled = false;
      UI.toast(err.message || 'Tasdiqlashda xatolik', 'error');
    }
  },

  async disputePlayoffMatch(type, matchId) {
    const reason = await UI.prompt(
      this.tr('ui.matches.modalDisputePromptMsg', "E'tiroz sababini kiriting (masalan: hisob noto'g'ri):"),
      '',
      {
        title: this.tr('ui.matches.modalDisputePromptTitle', "E'tiroz bildirish"),
        placeholder: this.tr('ui.matches.modalDisputePromptPlaceholder', 'Sababni yozing...'),
        confirmText: this.tr('ui.common.submit', 'Yuborish')
      }
    );
    if (reason === null) return;
    try {
      const res = await API.disputePlayoffResult(type, matchId, reason.trim());
      UI.toast(res.message || "E'tiroz adminga yuborildi.", 'warning', 4200);
      await this.loadPlayoffMatches(type, true);
    } catch (err) {
      UI.toast(err.message || 'Xatolik yuz berdi', 'error');
    }
  },

  async loadMatches() {
    if (this.activeTab === 'UCL' || this.activeTab === 'CHALLENGE') {
      return this.loadPlayoffMatches(this.activeTab, true);
    }
    const listContainer = document.getElementById('matchesList');
    const chipsBar = document.getElementById('roundChipsBar');
    const subEl = document.getElementById('matchesSubtitle');

    const myLeagueCode = window.App?.currentUser?.league_code;
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);
    const activeCode = (this.activeTab && ['A', 'B', 'C', 'D'].includes(this.activeTab))
      ? this.activeTab
      : (isAdmin
        ? (window.App?.activeLeagueCode || 'A')
        : (myLeagueCode || window.App?.activeLeagueCode || 'A'));
    const reqId = ++this._activeRequestId;

    // 0ms Synchronous Cache-First Render (no spinner flash on tab switch)
    const cachedData = window.API?.getCachedMatches ? API.getCachedMatches(activeCode) : null;
    if (cachedData) {
      const cachedHash = API.hashPayload(cachedData);
      this.applyMatchesPayload(cachedData, activeCode, { listContainer, chipsBar, subEl, fromCache: true });

      // Silent background revalidation; update DOM ONLY if payload changed and tab still matches
      API.getLeagueMatches(activeCode, {}, { forceRefresh: true, silent: true }).then((freshData) => {
        if (reqId !== this._activeRequestId || window.App?.currentView !== 'matches' || this.activeTab !== activeCode) return;
        const freshHash = API.hashPayload(freshData);
        if (freshHash !== cachedHash && document.getElementById('matchesList')) {
          this.applyMatchesPayload(freshData, activeCode, {
            listContainer: document.getElementById('matchesList'),
            chipsBar: document.getElementById('roundChipsBar'),
            subEl: document.getElementById('matchesSubtitle'),
            fromCache: true
          });
        }
      }).catch(() => {});
      return;
    }

    try {
      const data = await API.getLeagueMatches(activeCode);
      if (reqId !== this._activeRequestId || window.App?.currentView !== 'matches' || this.activeTab !== activeCode) return;
      this.applyMatchesPayload(data, activeCode, { listContainer, chipsBar, subEl, fromCache: false });
    } catch (err) {
      if (reqId !== this._activeRequestId || window.App?.currentView !== 'matches' || this.activeTab !== activeCode) return;
      console.error('Matches loading error:', err);
      if (listContainer) {
        listContainer.innerHTML = `
          <div class="state-box">
            <h3 style="color: var(--loss);">${this.escape(this.tr('ui.matches.loadError', "O'yinlarni yuklab bo'lmadi"))}</h3>
            <p>${this.escape(err.message || this.tr('ui.common.serverError', 'Serverga ulanish xatosi'))}</p>
            <button class="pill" onclick="MatchesView.loadMatches()" type="button">
              ${this.escape(this.tr('ui.common.retry', 'Qayta urinish'))}
            </button>
          </div>
        `;
      }
    }
  },

  applyMatchesPayload(data, activeCode, { listContainer, chipsBar, subEl, fromCache = false } = {}) {
      const matches = (data && Array.isArray(data.matches)) ? data.matches : [];
      const postponedMatches = (data && Array.isArray(data.postponedMatches)) ? data.postponedMatches : [];
      const rounds = (data && Array.isArray(data.rounds)) ? data.rounds : [];
      const restrictedView = Boolean(data?.restrictedView);
      const isVip = Boolean(data?.isVip);
      const deadlineText = this.formatDeadlineRemaining(data?.roundDeadlineAt);

      this.allRounds = rounds;
      const currentUser = window.App?.currentUser;

      const activeLgLbl = this.fmtLeague(data.leagueCode || activeCode);
      if (subEl) {
        subEl.textContent = `${activeLgLbl} • ${this.fmtRound(data.currentRound || 1)}${deadlineText ? ' • ' + deadlineText : ''}`;
      }

      if (rounds.length === 0) {
        if (chipsBar) chipsBar.innerHTML = '';
        if (listContainer) {
          if (currentUser) {
            listContainer.innerHTML = `
              <div class="state-box">
                <svg class="i" viewBox="0 0 24 24">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
                  <line x1="16" y1="2" x2="16" y2="6"/>
                  <line x1="8" y1="2" x2="8" y2="6"/>
                  <line x1="3" y1="10" x2="21" y2="10"/>
                </svg>
                <h3>${this.escape(this.tr('ui.matches.noScheduleTitle', 'Hali taqvim tuzilmagan'))}</h3>
                <p>${this.escape(this.tr('ui.matches.noSchedulePlayerDesc', `Siz ${activeLgLbl}ga muvaffaqiyatli qabul qilingansiz. Admin tomonidan taqvim/qur'a tuzilishi kutilmoqda.`, { league: activeLgLbl }))}</p>
                <button class="pill on" onclick="MatchesView.loadMatches()" type="button">
                  ${this.escape(this.tr('ui.matches.recheckBtn', 'Qayta tekshirish'))}
                </button>
              </div>
            `;
          } else {
            listContainer.innerHTML = `
              <div class="state-box">
                <svg class="i" viewBox="0 0 24 24">
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
                  <line x1="16" y1="2" x2="16" y2="6"/>
                  <line x1="8" y1="2" x2="8" y2="6"/>
                  <line x1="3" y1="10" x2="21" y2="10"/>
                </svg>
                <h3>${this.escape(this.tr('ui.matches.noScheduleTitle', 'Hali taqvim tuzilmagan'))}</h3>
                <p>${this.escape(this.tr('ui.matches.noScheduleGuestDesc', "Turnirda qatnashish va o'yinlaringizni ko'rish uchun klub tanlab ro'yxatdan o'ting."))}</p>
                <button class="pill on" onclick="App.showRegisterModal('${this.escape(activeCode)}')" type="button">
                  ${this.escape(this.tr('ui.profile.registerBtn', "Ro'yxatdan o'tish"))}
                </button>
              </div>
            `;
          }
        }
        return;
      }

      const numRounds = rounds.map(r => parseInt(r, 10));
      const curNum = parseInt(this.currentRound, 10);
      const activeRound = parseInt(data.currentRound, 10) || numRounds[0] || 1;
      this.activeCurrentRound = activeRound;
      this.allMatches = matches;
      this.roundsInfoMap = new Map();
      if (Array.isArray(data.roundsInfo)) {
        data.roundsInfo.forEach(ri => this.roundsInfoMap.set(parseInt(ri.round, 10), ri));
      }

      const isRoundLockedNum = (rNum) => {
        if (this.roundsInfoMap.has(rNum)) {
          return Boolean(this.roundsInfoMap.get(rNum).isLocked);
        }
        return rNum > activeRound;
      };

      if (!this.currentRound || !numRounds.includes(curNum)) {
        this.currentRound = activeRound;
      }

      // Render round chips (for restricted regular players, show compact current-round pill + VIP future button)
      if (chipsBar) {
        if (restrictedView) {
          chipsBar.innerHTML = `
            <span class="pill on" style="cursor:default;pointer-events:none;">${this.escape(this.tr('ui.matches.currentRoundPill', `${activeRound}-tur (Joriy)`, { round: activeRound }))}</span>
            <button type="button" class="pill vip-chip-btn" id="btnVipFutureRounds" onclick="if(window.ExtrasView) ${isVip ? `ExtrasView.openVipFutureRoundsModal('${this.escape(data.leagueCode || activeCode)}')` : 'ExtrasView.openVipModal()'}">
              ${UI.icon('crown', 14)}
              <span>${this.escape(this.tr('ui.matches.futureRoundsVip', 'Kelajak turlar (VIP)'))}</span>
            </button>
          `;
        } else {
          chipsBar.innerHTML = rounds.map(r => {
            const roundNum = parseInt(r, 10);
            const isSelected = roundNum === parseInt(this.currentRound, 10);
            const isLocked = isRoundLockedNum(roundNum);
            return `
              <button 
                class="pill ${isSelected ? 'on' : ''}" 
                onclick="MatchesView.selectRound(${r})" 
                type="button"
                style="${isLocked && !isSelected ? 'opacity: 0.75;' : ''}"
              >
                <span>${this.escape(this.fmtRound(r))}</span>
                ${isLocked ? UI.icon('lock', 12) : ''}
              </button>
            `;
          }).join('');
        }
      }

      const channelLockCardHtml = restrictedView ? `
        <div class="matches-channel-lock-card" id="matchesChannelLockCard">
          <span class="matches-channel-lock-icon">${UI.icon('lock', 16)}</span>
          <div class="matches-channel-lock-body">
            <strong>${this.escape(this.tr('ui.matches.otherMatchesClosed', "Boshqa o'yinlar yopiq — natijalarni @efootballleagueuz kanalida kuzating"))}</strong>
            <p>${this.escape(this.tr('ui.matches.channelLockDesc', "Oddiy ishtirokchi faqat joriy faol turdagi o'zining o'yinini ko'radi."))}</p>
            <button type="button" class="matches-channel-link-btn" onclick="StandingsView.openTelegramDm('https://t.me/efootballleagueuz')">
              ${UI.icon('send', 13)}
              <span>${this.escape(this.tr('ui.matches.channelOpenBtn', '@efootballleagueuz kanalini ochish'))}</span>
            </button>
          </div>
        </div>
      ` : '';

      const renderPostponedSection = (excludeIds = new Set()) => {
        const extra = postponedMatches.filter(m => !excludeIds.has(m.id));
        if (!extra.length) return '';
        return `
          <div class="postponed-matches-section" id="postponedMatchesSection">
            <div class="postponed-section-head">
              <span class="postponed-section-icon">${UI.icon('clock', 14)}</span>
              <strong>${this.escape(this.tr('ui.matches.postponedSectionTitle', `Qoldirilgan o'yinlar (${extra.length})`, { count: extra.length }))}</strong>
            </div>
            <div class="postponed-section-list">
              ${extra.map(pm => {
                const phTitle = pm.home_club_name || pm.home_player_name || this.tr('ui.common.home', 'Mezbon');
                const paTitle = pm.away_club_name || pm.away_player_name || this.tr('ui.common.away', 'Mehmon');
                return `
                  <button type="button" class="match-card is-postponed-card" onclick="MatchesView.openMatchModal(${pm.id})">
                    <div class="match-header">
                      <span class="match-round-text">${this.escape(this.fmtRound(pm.round))} • ${this.escape(activeLgLbl)}</span>
                      <span class="status-pill status-postponed">${this.escape(this.tr('ui.matches.postponedBadge', 'Qoldirilgan'))}</span>
                    </div>
                    <div class="match-body">
                      <div class="match-team match-team-with-logo" style="text-align:left;">
                        ${UI.clubLogoHtml(pm.home_club_logo, phTitle, pm.home_badge_color, 24)}
                        <div style="min-width:0;">
                          <p>${this.escape(phTitle)}</p>
                          <small>${this.escape(pm.home_player_name || '')}</small>
                        </div>
                      </div>
                      ${UI.scoreBoardPillHtml(pm, { postponedLabel: this.tr('ui.matches.postponedShort', 'QOLD.') })}
                      <div class="match-team match-team-with-logo right" style="text-align:right;">
                        <div style="min-width:0;">
                          <p>${this.escape(paTitle)}</p>
                          <small>${this.escape(pm.away_player_name || '')}</small>
                        </div>
                        ${UI.clubLogoHtml(pm.away_club_logo, paTitle, pm.away_badge_color, 24)}
                      </div>
                    </div>
                  </button>
                `;
              }).join('')}
            </div>
          </div>
        `;
      };

      // Filter matches by current selected round
      const roundMatches = matches.filter(m => parseInt(m.round, 10) === parseInt(this.currentRound, 10));

      if (roundMatches.length === 0) {
        if (listContainer) {
          const isNonUz = window.I18n?.getLang?.() && window.I18n.getLang() !== 'uz';
          listContainer.innerHTML = `
            <div class="state-box">
              <h3>${this.escape(data.isByeRound ? this.tr('ui.matches.byeTitle', `${activeRound}-turda dam olasiz (BYE)`, { round: activeRound }) : this.tr('ui.matches.noMatchThisRound', "Bu turda sizning o'yiningiz yo'q"))}</h3>
              <p>${this.escape((!isNonUz && data.notice) ? data.notice : this.tr('ui.matches.otherMatchesClosed', "Boshqa o'yinlar yopiq — natijalarni @efootballleagueuz kanalida kuzating."))}</p>
              ${!currentUser ? `
                <button class="pill on" onclick="App.showRegisterModal('${this.escape(activeCode)}')" type="button">${this.escape(this.tr('ui.profile.registerBtn', "Ro'yxatdan o'tish"))}</button>
              ` : `
                <button class="pill on" onclick="MatchesView.loadMatches()" type="button">${this.escape(this.tr('ui.common.refresh', 'Yangilash'))}</button>
              `}
            </div>
            ${renderPostponedSection(new Set())}
            ${channelLockCardHtml}
          `;
        }
        return;
      }

      const isCurrentRoundLocked = isRoundLockedNum(parseInt(this.currentRound, 10));
      const pendingInActiveRound = matches.filter(m => parseInt(m.round, 10) === activeRound && m.status !== 'finished' && m.status !== 'cancelled' && m.status !== 'postponed');

      const myTgId = String(currentUser?.telegram_id || window.TelegramService?.getUser()?.id || '');
      const myParticipantId = currentUser?.id;

      if (listContainer) {
        const isNonUz = window.I18n?.getLang?.() && window.I18n.getLang() !== 'uz';
        const restrictedBannerHtml = restrictedView ? `
          <div class="matches-restricted-notice" id="matchesRestrictedNotice">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="color:var(--cyan);font-size:12.5px;display:inline-flex;align-items:center;gap:6px;">
                ${UI.icon('swords', 14)}
                <span>${this.escape(this.tr('ui.matches.yourMatchThisRound', `${activeRound}-turdagi sizning o'yiningiz`, { round: activeRound }))}</span>
              </strong>
              ${deadlineText ? `<span class="admin-badge badge-warn">${UI.icon('clock', 11)} <span>${this.escape(deadlineText)}</span></span>` : ''}
            </div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-top:4px;line-height:1.4;">
              ${this.escape((!isNonUz && data.notice) ? data.notice : this.tr('ui.matches.defaultNotice', "Raqib bilan bog'lanib o'yinni yakunlang va hisob hamda skrinshotni yuklang."))}
            </div>
          </div>
        ` : '';

        const lockedBannerHtml = isCurrentRoundLocked ? `
          <div style="background: rgba(255, 187, 0, 0.08); border: 1px solid rgba(255, 187, 0, 0.25); border-radius: 12px; padding: 12px 14px; margin-bottom: 14px;">
            <div style="display: flex; align-items: center; gap: 6px; font-weight: 700; color: #ffbb00; font-size: 13px;">
              ${UI.icon('lock', 14)}
              <span>${this.escape(this.tr('ui.matches.roundLockedTitle', `${this.currentRound}-tur qulflangan`, { round: this.currentRound }))}</span>
            </div>
            <div style="font-size: 12px; color: var(--muted); margin-top: 4px; line-height: 1.4;">
              ${this.escape(this.tr('ui.matches.roundLockedDesc', `Hozirgi ${activeRound}-turda hali ${pendingInActiveRound.length} ta uchrashuv yakunlanmagan.`, { activeRound, pending: pendingInActiveRound.length }))}
            </div>
          </div>
        ` : '';

        const cardsHtml = roundMatches.map((m, idx) => {
          const isHome = Boolean((myParticipantId && m.home_participant_id === myParticipantId) || (myTgId && m.home_telegram_id && String(m.home_telegram_id) === myTgId));
          const isAway = Boolean((myParticipantId && m.away_participant_id === myParticipantId) || (myTgId && m.away_telegram_id && String(m.away_telegram_id) === myTgId));
          const isMyMatch = Boolean(isHome || isAway);
          const isConfirmed = m.status === 'finished';
          const isSubmitted = m.status === 'submitted';
          const isDisputed = m.status === 'disputed';
          const isCancelled = m.status === 'cancelled';
          const isPostponed = m.status === 'postponed';
          const isVsWithdrawn = !isConfirmed && !isCancelled && !isPostponed && (m.home_status === 'withdrawn' || m.away_status === 'withdrawn');
          const hasScore = isConfirmed || isSubmitted;

          let statusText = this.tr('ui.matches.statusPending', 'Kutilmoqda');
          let statusClass = '';
          if (isConfirmed) {
            statusText = this.tr('ui.matches.statusConfirmed', 'Tasdiqlangan');
            statusClass = 'status-confirmed';
          } else if (isPostponed) {
            statusText = this.tr('ui.matches.statusPostponed', 'Qoldirilgan');
            statusClass = 'status-postponed';
          } else if (isCancelled) {
            statusText = this.tr('ui.matches.statusCancelled', 'Bekor qilingan');
            statusClass = 'status-cancelled';
          } else if (isSubmitted) {
            statusText = this.tr('ui.matches.statusSubmitted', 'Kiritildi');
            statusClass = 'status-submitted';
          } else if (isDisputed) {
            statusText = this.tr('ui.matches.statusDisputed', "E'tirozli");
            statusClass = 'status-disputed';
          } else if (isVsWithdrawn) {
            statusText = this.tr('ui.matches.statusTech30', 'Texnik 3:0');
            statusClass = 'status-confirmed';
          }

          const scoreBoardHtml = UI.scoreBoardPillHtml(m, {
            postponedLabel: this.tr('ui.matches.postponedShort', 'QOLD.')
          });

          let actionHint = this.tr('ui.common.details', 'Tafsilot');
          if (isConfirmed) {
            actionHint = this.tr('ui.common.view', "Ko'rish");
          } else if (isPostponed) {
            actionHint = this.tr('ui.matches.statusPostponed', 'Qoldirilgan');
          } else if (isCancelled) {
            actionHint = this.tr('ui.matches.statusCancelled', 'Bekor qilingan');
          } else if (isVsWithdrawn) {
            actionHint = this.tr('ui.matches.hintTech30', 'Texnik 3:0 kutilmoqda');
          } else if (isCurrentRoundLocked) {
            actionHint = this.tr('ui.matches.hintLocked', 'Qulflangan');
          } else if (isMyMatch) {
            if (isSubmitted) {
              const uploaderIsHome = m.home_confirmed === 1;
              const iUploaded = (isHome && uploaderIsHome) || (isAway && !uploaderIsHome);
              actionHint = iUploaded ? this.tr('ui.matches.hintWaiting', 'Kutilmoqda') : this.tr('ui.matches.hintConfirm', 'Tasdiqlang');
            } else {
              actionHint = this.tr('ui.matches.hintUpload', 'Natija yuklash');
            }
          }

          const hasScreenshot = Boolean(m.screenshot_url);
          const isJustConfirmed = this.lastConfirmedMatchId === m.id;
          const staggerCls = idx < 10 ? 'motion-match-stagger' : '';
          const staggerStyle = idx < 10 ? `--stagger-delay: ${idx * 35}ms;` : '';

          const homeTitle = m.home_club_name || m.home_player_name || this.tr('ui.common.home', 'Mezbon');
          const awayTitle = m.away_club_name || m.away_player_name || this.tr('ui.common.away', 'Mehmon');
          const homeLogo = m.home_status === 'withdrawn'
            ? UI.withdrawnBadgeHtml(26)
            : UI.clubLogoHtml(m.home_club_logo, homeTitle, m.home_badge_color, 26);
          const awayLogo = m.away_status === 'withdrawn'
            ? UI.withdrawnBadgeHtml(26)
            : UI.clubLogoHtml(m.away_club_logo, awayTitle, m.away_badge_color, 26);

          const oppParticipantId = isHome ? m.away_participant_id : (isAway ? m.home_participant_id : null);
          const oppUsername = isHome ? m.away_username : (isAway ? m.home_username : null);
          const oppTgLink = isHome
            ? (m.away_telegram_link || (m.away_username ? `https://t.me/${String(m.away_username).replace(/^@+/, '')}` : ''))
            : (isAway
              ? (m.home_telegram_link || (m.home_username ? `https://t.me/${String(m.home_username).replace(/^@+/, '')}` : ''))
              : '');
          const oppCanPing = isHome ? Boolean(m.away_can_ping) : (isAway ? Boolean(m.home_can_ping) : false);

          const oppContactHtml = oppUsername && oppTgLink
            ? `
                <button type="button" class="pill" style="flex:1;min-height:38px;font-size:12px;" data-tg-link="${this.escape(oppTgLink)}" onclick="StandingsView.openTelegramDm(this.getAttribute('data-tg-link'))">
                  ${UI.icon('message-circle', 14)}
                  <span>${this.escape(this.tr('ui.matches.oppDmBtn', 'Raqib lichkasi'))}</span>
                </button>
              `
            : '';

          const oppFallbackRowHtml = (!oppUsername && (oppTgLink || oppCanPing))
            ? `
              <div class="match-no-username-box">
                <div class="match-no-username-label">
                  ${UI.icon('alert-triangle', 13)}
                  <span>${this.escape(this.tr('ui.matches.oppNoUsername', "Raqibda @username qo'yilmagan"))}</span>
                </div>
                <div class="match-extra-actions">
                  ${oppTgLink ? `
                    <a
                      href="${this.escape(oppTgLink)}"
                      class="pill"
                      style="flex:1;min-height:36px;font-size:12px;text-decoration:none;"
                      onclick="StandingsView.openTelegramDm(this.getAttribute('href')); return false;"
                    >
                      ${UI.icon('message-circle', 13)}
                      <span>${this.escape(this.tr('ui.standings.openDmBtn', 'Lichkani ochish'))}</span>
                    </a>
                  ` : ''}
                  ${oppCanPing && oppParticipantId ? `
                    <button
                      type="button"
                      class="pill match-ping-btn"
                      style="flex:1;min-height:36px;font-size:12px;"
                      onclick="StandingsView.pingPlayer(${oppParticipantId}, this, ${m.id})"
                    >
                      ${UI.icon('bell', 13)}
                      <span>${this.escape(this.tr('ui.standings.pingBtn', 'Chaqirish'))}</span>
                    </button>
                  ` : ''}
                </div>
              </div>
            `
            : '';

          const timeAgreeHtml = (!isCurrentRoundLocked && isMyMatch && m.status === 'scheduled')
            ? this.renderMatchTimeAgreementHtml(m, isMyMatch, myParticipantId)
            : '';

          const extrasRowHtml = (restrictedView && isMyMatch && !isConfirmed && !isCancelled) ? (
            isPostponed ? `
              <div class="match-postponed-note">
                ${UI.icon('clock', 14)}
                <span>${this.escape(this.tr('ui.matches.postponeNote', "Ushbu o'yin admin tomonidan qoldirilgan."))}</span>
              </div>
            ` : isVsWithdrawn ? `
              <div class="match-withdrawn-note">
                ${UI.icon('check-circle', 14)}
                <span>${this.escape(this.tr('ui.matches.withdrawnNote', "Raqib turnirdan chiqib ketgan — sizga 3:0 texnik g'alaba avtomatik yoziladi."))}</span>
              </div>
            ` : `
              ${timeAgreeHtml}
              <div class="match-extra-actions">
                <button type="button" class="pill on" style="flex:1;min-height:38px;font-size:12px;" onclick="MatchesView.openMatchModal(${m.id})">
                  ${UI.icon('camera', 14)}
                  <span>${this.escape(this.tr('ui.matches.hintUpload', 'Natija yuklash'))}</span>
                </button>
                ${oppContactHtml}
              </div>
              ${oppFallbackRowHtml}
            `
          ) : (timeAgreeHtml);

          const youSuffix = ` ${this.tr('ui.common.youParen', '(Siz)')}`;

          return `
            <div class="${staggerCls}" style="display:flex;flex-direction:column;gap:8px;${staggerStyle}">
              <button 
                class="match-card ${isJustConfirmed ? 'card-success-pulse' : ''}" 
                onclick="MatchesView.openMatchModal(${m.id})" 
                type="button"
              >
                <div class="match-header">
                  <span class="match-round-text">${this.escape(this.fmtRound(m.round))} • ${this.escape(activeLgLbl)}</span>
                  <span class="status-pill ${statusClass}">${this.escape(statusText)}</span>
                </div>

                <div class="match-body">
                  <div class="match-team match-team-with-logo" style="text-align: left;">
                    ${homeLogo}
                    <div style="min-width:0;">
                      <p>${this.escape(homeTitle)}</p>
                      <small>${this.escape(m.home_player_name || this.tr('ui.common.home', 'Mezbon'))}${isHome ? this.escape(youSuffix) : ''}</small>
                    </div>
                  </div>

                  ${scoreBoardHtml}

                  <div class="match-team match-team-with-logo right" style="text-align: right;">
                    <div style="min-width:0;">
                      <p>${this.escape(awayTitle)}</p>
                      <small>${this.escape(m.away_player_name || this.tr('ui.common.away', 'Mehmon'))}${isAway ? this.escape(youSuffix) : ''}</small>
                    </div>
                    ${awayLogo}
                  </div>
                </div>

                <div class="match-footer">
                  <span>${this.escape(hasScreenshot ? this.tr('ui.matches.screenshotUploaded', 'Skrinshot yuklangan') : this.tr('ui.matches.screenshotPending', 'Skrinshot kutilmoqda'))}</span>
                  <i class="match-footer-action">${this.escape(actionHint)}</i>
                </div>
              </button>
              ${extrasRowHtml}
            </div>
          `;
        }).join('');

        // Dedicated "Qoldirilgan o'yinlar" section for any postponed matches of this player (or league for admins)
        const shownIds = new Set(roundMatches.map(m => m.id));
        const postponedSectionHtml = renderPostponedSection(shownIds);

        listContainer.innerHTML = restrictedBannerHtml + lockedBannerHtml + cardsHtml + postponedSectionHtml + channelLockCardHtml;

        if (this._roundSlideDir) {
          const slideCls = this._roundSlideDir === 'right' ? 'motion-round-slide-right' : 'motion-round-slide-left';
          this._roundSlideDir = null;
          listContainer.classList.remove('motion-round-slide-right', 'motion-round-slide-left');
          void listContainer.offsetWidth;
          listContainer.classList.add(slideCls);
        }
      }
  },

  selectRound(roundNum) {
    const prev = parseInt(this.currentRound, 10) || 1;
    const next = parseInt(roundNum, 10) || 1;
    if (next !== prev) {
      this._roundSlideDir = next > prev ? 'right' : 'left';
    }
    this.currentRound = next;
    try { window.UISound?.tab(); } catch (e) {}
    this.loadMatches();
  },

  async openMatchModal(matchId) {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.revokeObjectUrls('all');
    this.selectedFile = null;
    this.uploadState = 'idle';
    this.adminSelectedFile = null;

    try {
      const res = await API.getMatch(matchId);
      const match = res.match;
      if (!match) return;
      this.currentMatch = match;

      const currentUser = window.App?.currentUser;
      const myTgId = String(currentUser?.telegram_id || window.TelegramService?.getUser()?.id || '');
      const myParticipantId = currentUser?.id;
      const isHome = Boolean((myParticipantId && match.home_participant_id === myParticipantId) || (myTgId && match.home_telegram_id && String(match.home_telegram_id) === myTgId));
      const isAway = Boolean((myParticipantId && match.away_participant_id === myParticipantId) || (myTgId && match.away_telegram_id && String(match.away_telegram_id) === myTgId));
      const isParticipant = Boolean(isHome || isAway);
      const safeScreenshotUrl = this.safeUrl(match.screenshot_url);
      const myName = isHome ? match.home_player_name : match.away_player_name;
      const activeRound = this.activeCurrentRound || 1;
      const rInfo = this.roundsInfoMap?.get(parseInt(match.round, 10));
      const isRoundLocked = match.status !== 'finished' && (rInfo ? Boolean(rInfo.isLocked) : parseInt(match.round, 10) > activeRound);

      // Cryptographically and session-verified admin check (disabled during Player Preview Mode)
      const inPreview = Boolean(window.App?.playerPreviewMode);
      let isAdmin = inPreview ? false : Boolean(window.App?.isAdmin);
      if (!isAdmin && !inPreview) {
        try {
          const auth = await API.checkAdminAuth();
          if (auth && auth.isAdmin) {
            isAdmin = true;
            if (window.App) window.App.isAdmin = true;
          }
        } catch (e) {}
      }

      let modalContent = '';

      // =========================================================================
      // CASE A: ADMIN REJIMI (Admin istalgan o'yin natijasi, skrinshoti va statistikasini tahrirlay oladi)
      // =========================================================================
      if (isAdmin) {
        const homeScoreVal = match.home_score !== null && match.home_score !== undefined ? match.home_score : 0;
        const awayScoreVal = match.away_score !== null && match.away_score !== undefined ? match.away_score : 0;
        const hasScreenshot = Boolean(match.screenshot_url);

        modalContent = `
          <div class="modal-icon-wrap" style="color: var(--cyan); background: rgba(0, 229, 255, 0.12);">
            <svg class="i" viewBox="0 0 24 24">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            </svg>
          </div>
          <div style="display: flex; align-items: center; justify-content: center; gap: 6px; margin-bottom: 4px;">
            <span style="font-size: 11px; font-weight: 700; color: var(--cyan); background: rgba(0, 229, 255, 0.15); padding: 2px 8px; border-radius: 6px; text-transform: uppercase;">
              ${this.escape(this.tr('ui.matches.adminBadge', 'Admin Huquqi'))}
            </span>
            <span style="font-size: 11px; color: var(--muted);">
              ${this.escape(this.tr('ui.profile.roundMatchLabel', `${match.round}-tur uchrashuvi`, { round: match.round }))}
            </span>
          </div>
          <h3 style="color: #ffffff; margin-bottom: 4px;">${this.escape(this.tr('ui.matches.adminEditTitle', 'Uchrashuv tafsilotlari'))}</h3>
          <p style="font-size: 13px; color: var(--muted); margin-bottom: 14px;">
            ${this.escape(this.tr('ui.matches.adminEditDesc', "Hisob, skrinshot va o'yin holatini to'g'ridan-to'g'ri tahrirlashingiz mumkin."))}
          </p>

          <form id="adminMatchForm" onsubmit="event.preventDefault(); MatchesView.saveAdminMatch(${match.id});">
            <!-- 1. Hisob kiritish -->
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; text-align: left;">
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" style="font-size: 11.5px; color: #ffffff; font-weight: 600;">
                  ${this.escape(match.home_player_name)}:
                </label>
                <input 
                  type="number" 
                  id="adminHomeScore" 
                  class="form-control" 
                  min="0" 
                  max="99" 
                  value="${homeScoreVal}" 
                  required 
                  style="text-align: center; font-size: 16px; font-weight: 700;"
                  oninput="MatchesView.updateAdminScorePreview()"
                />
              </div>

              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" style="font-size: 11.5px; color: #ffffff; font-weight: 600;">
                  ${this.escape(match.away_player_name)}:
                </label>
                <input 
                  type="number" 
                  id="adminAwayScore" 
                  class="form-control" 
                  min="0" 
                  max="99" 
                  value="${awayScoreVal}" 
                  required 
                  style="text-align: center; font-size: 16px; font-weight: 700;"
                  oninput="MatchesView.updateAdminScorePreview()"
                />
              </div>
            </div>

            <!-- Live Score Preview -->
            <div style="background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 10px; padding: 8px; margin-bottom: 12px; text-align: center;">
              <div style="font-size: 26px; font-weight: 700; color: #ffffff; letter-spacing: 2px;" id="adminScorePreview">
                ${homeScoreVal} - ${awayScoreVal}
              </div>
              <div style="font-size: 12px; color: var(--muted);" id="adminTeamsPreview">
                ${this.escape(match.home_player_name)} (${homeScoreVal}) — (${awayScoreVal}) ${this.escape(match.away_player_name)}
              </div>
            </div>

            <!-- 2. Skrinshot -->
            <div class="form-group" style="margin-bottom: 12px; text-align: left;">
              <label class="form-label" style="font-size: 12px; color: #ffffff; display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                <span>${this.escape(this.tr('ui.matches.adminShotLabel', 'Biriktirilgan skrinshot:'))}</span>
                ${hasScreenshot ? `<span style="color: var(--cyan); font-size: 11px;">${this.escape(this.tr('ui.matches.adminShotSaved', 'Mavjud rasm saqlangan'))}</span>` : `<span style="color: var(--muted); font-size: 11px;">${this.escape(this.tr('ui.matches.adminShotNone', "Rasm yo'q"))}</span>`}
              </label>

              ${safeScreenshotUrl ? `
                <div id="adminExistingScreenshotBox" style="margin-bottom: 8px;">
                  <img 
                    src="${this.escape(safeScreenshotUrl)}" 
                    id="adminCurrentImg"
                    class="screenshot-preview-thumb" 
                    alt="${this.escape(this.tr('ui.matches.matchScreenshotTitle', "O'yin skrinshoti"))}" 
                    style="max-height: 140px; width: 100%; object-fit: contain; background: #000; border-radius: 8px; border: 1px solid rgba(255,255,255,0.12); cursor: pointer; display: block;" 
                    onclick="MatchesView.openCurrentScreenshot()"
                  />
                </div>
              ` : ''}

              <div class="upload-dropzone" id="adminDropArea" onclick="document.getElementById('adminMatchFile').click()" style="padding: 10px; min-height: 48px; border: 1px dashed rgba(255,255,255,0.2); border-radius: 8px; cursor: pointer; text-align: center; background: rgba(255,255,255,0.02);">
                <input 
                  type="file" 
                  id="adminMatchFile" 
                  accept="image/jpeg,image/png,image/webp" 
                  style="display:none;" 
                  onchange="MatchesView.onAdminFileSelect(event)" 
                />
                <div id="adminDropContent">
                  <div style="font-size: 12px; font-weight: 600; color: var(--cyan);">
                    ${this.escape(hasScreenshot ? this.tr('ui.matches.adminShotReplace', 'Boshqa skrinshot tanlash (almashtirish)') : this.tr('ui.matches.adminShotNew', 'Yangi skrinshot tanlash'))}
                  </div>
                  <div style="font-size: 10.5px; color: var(--muted);">${this.escape(this.tr('ui.matches.modalShotFormats', 'JPG, PNG yoki WebP'))}</div>
                </div>
                <img id="adminFilePreviewImg" class="screenshot-preview-thumb" style="display:none; max-height: 140px; width: 100%; object-fit: contain; margin-top: 6px; background: #000; border-radius: 8px;" />
              </div>
            </div>

            <!-- 4. Uchrashuv holati (Status) -->
            <div class="form-group" style="margin-bottom: 14px; text-align: left;">
              <label class="form-label" style="font-size: 12px; color: #ffffff;">${this.escape(this.tr('ui.matches.adminStatusLabel', 'Uchrashuv holati:'))}</label>
              <select id="adminMatchStatus" class="form-control" style="background: #0d0d12; border: 1px solid rgba(255,255,255,0.15); color: #ffffff; padding: 8px 10px; border-radius: 8px;">
                <option value="scheduled" ${match.status === 'scheduled' ? 'selected' : ''}>${this.escape(this.tr('ui.matches.adminStatusScheduled', "Kutilmoqda (O'ynalmagan / Tiklash)"))}</option>
                <option value="submitted" ${match.status === 'submitted' ? 'selected' : ''}>${this.escape(this.tr('ui.matches.adminStatusSubmitted', 'Kiritilgan (Tasdiqlash kutilmoqda)'))}</option>
                <option value="finished" ${match.status === 'finished' ? 'selected' : ''}>${this.escape(this.tr('ui.matches.adminStatusFinished', 'Yakunlangan (Tasdiqlash va Jadvalga kiritish)'))}</option>
              </select>
            </div>

            <!-- Tugmalar -->
            <div style="display: flex; gap: 10px;">
              <button type="submit" id="adminSaveMatchBtn" class="pill on" style="flex: 1; background: linear-gradient(135deg, #00b4db, #0083b0); font-weight: 700;">
                ${this.escape(this.tr('ui.matches.adminSaveBtn', 'Natijani saqlash'))}
              </button>
              <button type="button" class="pill" onclick="MatchesView.closeModal()" style="padding: 0 16px;">
                ${this.escape(this.tr('ui.common.close', 'Yopish'))}
              </button>
            </div>
          </form>
        `;
      }
      // =========================================================================
      // CASE B: ODDIY O'YINCHILAR REJIMI (Faqat o'zlari qatnashgan o'yinlarni kiritish)
      // =========================================================================
      // CASE 1: MATCH IS FINISHED (Viewable by everyone)
      else if (match.status === 'finished') {
        modalContent = `
          <div class="modal-icon-wrap" style="color: var(--win); background: rgba(45, 224, 138, 0.12);">
            <svg class="i" viewBox="0 0 24 24">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
              <polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
          </div>
          <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalFinishedTitle', 'Uchrashuv yakunlangan'))}</h3>
          <div style="font-size: 13px; color: var(--muted); margin-bottom: 8px;">
            ${this.escape(this.tr('ui.matches.modalFinishedSub', `${match.round}-tur rasmiy natijasi`, { round: match.round }))}
          </div>
          <div style="font-size: 32px; font-weight: 700; color: #ffffff; letter-spacing: 2px; margin: 8px 0;">
            ${match.home_score} - ${match.away_score}
          </div>
          <p style="font-size: 14px; color: var(--muted);">
            ${this.escape(match.home_player_name)} vs ${this.escape(match.away_player_name)}
          </p>
          ${safeScreenshotUrl ? `
            <div style="text-align: left; margin: 12px 0;">
              <label class="form-label" style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalUploadedShot', 'Yuklangan skrinshot:'))}</label>
              <img src="${this.escape(safeScreenshotUrl)}" class="screenshot-preview-thumb" alt="${this.escape(this.tr('ui.matches.matchScreenshotTitle', "O'yin skrinshoti"))}" style="max-height: 180px; width: 100%; object-fit: contain; background: #000; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); cursor: pointer;" onclick="MatchesView.openCurrentScreenshot()" />
            </div>
          ` : ''}
          <button class="pill on" onclick="MatchesView.closeModal()" type="button" style="width: 100%; margin-top: 10px;">
            ${this.escape(this.tr('ui.common.close', 'Yopish'))}
          </button>
        `;
      }
      // CASE 2: ROUND IS LOCKED (Current round has unfinished matches)
      else if (isRoundLocked) {
        const pendingMatches = (this.allMatches || []).filter(m => parseInt(m.round, 10) === activeRound && m.status !== 'finished');
        modalContent = `
          <div class="modal-icon-wrap" style="color: #ffbb00; background: rgba(255, 187, 0, 0.1);">
            <svg class="i" viewBox="0 0 24 24">
              <rect x="5" y="11" width="14" height="10" rx="2"/>
              <path d="M8 11V8a4 4 0 0 1 8 0v3"/>
            </svg>
          </div>
          <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalLockedTitle', 'Ushbu tur hali ochilmagan'))}</h3>
          <p style="font-size: 13.5px; color: var(--muted); margin-bottom: 12px;">
            ${this.escape(this.tr('ui.matches.modalLockedDesc', `${match.round}-turga natija kiritish yopiq.`, { round: match.round, activeRound }))}
          </p>
          <div style="background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 10px; padding: 10px 12px; text-align: left; margin-bottom: 16px;">
            <div style="font-size: 11px; font-weight: 700; color: #ffbb00; text-transform: uppercase; margin-bottom: 6px;">
              ${this.escape(this.tr('ui.matches.modalLockedPendingList', `${activeRound}-turda kutilayotgan uchrashuvlar (${pendingMatches.length} ta):`, { activeRound, count: pendingMatches.length }))}
            </div>
            ${pendingMatches.length > 0 ? pendingMatches.map(pm => `
              <div style="font-size: 12.5px; color: #ffffff; padding: 4px 0; border-bottom: 1px dashed rgba(255,255,255,0.06); display: flex; justify-content: space-between;">
                <span>• <b>${this.escape(pm.home_player_name)}</b> vs <b>${this.escape(pm.away_player_name)}</b></span>
                <span style="font-size: 11px; color: ${pm.status === 'submitted' ? '#ffbb00' : 'var(--muted)'};">
                  ${this.escape(pm.status === 'submitted' ? this.tr('ui.matches.modalLockedPendingStatus', 'Tasdiqlash kutilmoqda') : this.tr('ui.matches.modalLockedUnplayedStatus', "O'ynalmagan"))}
                </span>
              </div>
            `).join('') : `<div style="font-size: 12px; color: var(--muted);">${this.escape(this.tr('ui.matches.modalLockedAllDone', "Barcha o'yinlar yakunlangan."))}</div>`}
          </div>
          <button class="pill on" onclick="MatchesView.closeModal()" type="button" style="width: 100%;">
            ${this.escape(this.tr('ui.common.understood', 'Tushundim'))}
          </button>
        `;
      }
      // CASE 3: USER IS NOT ONE OF THE TWO PARTICIPANTS
      else if (!isParticipant) {
        modalContent = `
          <div class="modal-icon-wrap" style="color: var(--muted); background: rgba(255, 255, 255, 0.05);">
            <svg class="i" viewBox="0 0 24 24">
              <rect x="5" y="11" width="14" height="10" rx="2"/>
              <path d="M8 11V8a4 4 0 0 1 8 0v3"/>
            </svg>
          </div>
          <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalNotParticipantTitle', 'Uchrashuv tafsilotlari'))}</h3>
          <p style="color: var(--muted);">
            ${this.escape(this.tr('ui.matches.modalNotParticipantDesc', `Ushbu natijani faqat unda qatnashuvchi ikki o'yinchi — ${match.home_player_name} yoki ${match.away_player_name} kirita oladi.`, { home: match.home_player_name, away: match.away_player_name }))}
          </p>
          <button class="pill on" onclick="MatchesView.closeModal()" type="button" style="width: 100%; margin-top: 14px;">
            ${this.escape(this.tr('ui.common.close', 'Yopish'))}
          </button>
        `;
      }
      // CASE 4: MATCH IS SUBMITTED (AWAITING DUAL CONFIRMATION)
      else if (match.status === 'submitted') {
        const hasMyConfirmed = isHome ? (match.home_confirmed === 1) : (match.away_confirmed === 1);
        const opponentName = isHome ? match.away_player_name : match.home_player_name;

        if (hasMyConfirmed) {
          modalContent = `
            <div class="modal-icon-wrap" style="color: #ff9800; background: rgba(255, 152, 0, 0.1);">
              <svg class="i" viewBox="0 0 24 24">
                <circle cx="12" cy="12" r="10"/>
                <polyline points="12 6 12 12 16 14"/>
              </svg>
            </div>
            <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.waitingOpponent', "Raqib tasdig'i kutilmoqda"))}</h3>
            <div style="font-size: 30px; font-weight: 700; color: #ffffff; margin: 6px 0;">
              ${match.home_score} - ${match.away_score}
            </div>
            <p style="color: var(--muted); font-size: 13.5px; line-height: 1.5;">
              ${this.escape(this.tr('ui.matches.modalWaitingConfirmDesc', `Siz natijani tasdiqladingiz. Raqibingiz (${opponentName}) tasdiqlashi kutilmoqda.`, { opponent: opponentName }))}<br>
              <span style="font-size: 12px; color: #ff9800;">${this.escape(this.tr('ui.matches.modalWaitingConfirmNote', "Ikkala tomon tasdiqlagach natija rasman turnir jadvaliga qo'shiladi."))}</span>
            </p>
            ${safeScreenshotUrl ? `
              <div style="text-align: left; margin: 12px 0;">
                <label class="form-label" style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalUploadedShot', 'Yuklangan skrinshot:'))}</label>
                <img src="${this.escape(safeScreenshotUrl)}" class="screenshot-preview-thumb" alt="${this.escape(this.tr('ui.matches.matchScreenshotTitle', "O'yin skrinshoti"))}" style="max-height: 180px; width: 100%; object-fit: contain; background: #000; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); cursor: pointer;" onclick="MatchesView.openCurrentScreenshot()" />
              </div>
            ` : ''}
            <button class="pill on" onclick="MatchesView.closeModal()" type="button" style="width: 100%;">
              ${this.escape(this.tr('ui.common.close', 'Yopish'))}
            </button>
          `;
        } else {
          modalContent = `
            <div class="modal-icon-wrap" style="color: var(--cyan); background: rgba(25, 201, 255, 0.1);">
              <svg class="i" viewBox="0 0 24 24">
                <rect x="4" y="3" width="16" height="18" rx="2"/>
                <path d="M8 8h8M8 12h8M8 16h5"/>
              </svg>
            </div>
            <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.confirmScore', 'Natijani tasdiqlash'))}</h3>
            <div style="background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 12px; margin: 10px 0;">
              <div style="font-size: 12px; color: var(--muted);">${this.escape(this.tr('ui.matches.enteredScore', 'Kiritilgan hisob'))}:</div>
              <div style="font-size: 32px; font-weight: 700; color: #ffffff; letter-spacing: 2px; margin: 4px 0;">
                ${match.home_score} - ${match.away_score}
              </div>
              <div style="font-size: 13px; font-weight: 500; color: var(--muted);">
                ${this.escape(match.home_player_name)} vs ${this.escape(match.away_player_name)}
              </div>
            </div>
            <div class="match-penalty-warn-box" id="matchConfirmPenaltyWarn" role="note">
              <span class="match-penalty-warn-icon">${UI.icon('alert-triangle', 16)}</span>
              <div class="match-penalty-warn-text">
                <strong>${this.escape(this.tr('ui.matches.penaltyWarningTitle', 'Muhim eslatma (-3 ochko)'))}</strong>
                <span>${this.escape(this.tr('ui.matches.penaltyWarningText', "Yutqazgan o'yinni 2 marta qasddan tasdiqlamasangiz, jadvaldan -3 ochko ayiriladi!"))}</span>
              </div>
            </div>
            ${safeScreenshotUrl ? `
              <div style="text-align: left; margin: 12px 0;">
                <label class="form-label" style="color: #ffffff;">${this.escape(this.tr('ui.matches.attachedScreenshot', 'Biriktirilgan skrinshot'))}:</label>
                <img src="${this.escape(safeScreenshotUrl)}" class="screenshot-preview-thumb" alt="${this.escape(this.tr('ui.matches.matchScreenshotTitle', "O'yin skrinshoti"))}" style="max-height: 180px; width: 100%; object-fit: contain; background: #000; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); cursor: pointer;" onclick="MatchesView.openCurrentScreenshot()" />
              </div>
            ` : ''}
            <div style="display: flex; gap: 10px; margin-top: 16px;">
              <button class="pill on" onclick="MatchesView.confirmResult(${match.id})" id="confirmBtn_${match.id}" type="button" style="flex: 1;">
                ${this.escape(this.tr('ui.matches.confirmBtn', 'Hisobni tasdiqlash'))}
              </button>
              <button class="pill" onclick="MatchesView.disputeResult(${match.id})" type="button" style="color: var(--loss); border-color: rgba(255, 77, 109, 0.3);">
                ${this.escape(this.tr('ui.matches.disputeBtn', "Rad etish / E'tiroz"))}
              </button>
            </div>
          `;
        }
      }
      // CASE 4.5: MATCH IS DISPUTED (WAITING FOR ADMIN REVIEW)
      else if (match.status === 'disputed') {
        modalContent = `
          <div class="modal-icon-wrap" style="color: var(--loss); background: rgba(255, 77, 109, 0.12);">
            <svg class="i" viewBox="0 0 24 24">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/>
              <line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
          </div>
          <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalDisputedTitle', "Admin ko'rib chiqishi kutilmoqda"))}</h3>
          <div style="font-size: 26px; font-weight: 700; color: #ffffff; margin: 6px 0;">
            ${match.home_score !== null && match.away_score !== null ? `${match.home_score} - ${match.away_score}` : this.escape(this.tr('ui.matches.modalDisputedNoScore', "E'tiroz bildirilgan"))}
          </div>
          <p style="color: var(--muted); font-size: 13.5px; line-height: 1.5;">
            ${this.escape(this.tr('ui.matches.modalDisputedDesc', "Ushbu uchrashuv natijasi rad etilgan. Hozirda liga admini natija va skrinshotni ko'rib chiqmoqda."))}<br>
            <span style="font-size: 12px; color: var(--loss);">${this.escape(this.tr('ui.matches.modalDisputedNote', "Turnir jadvali admin qaror qabul qilguncha o'zgarmaydi."))}</span>
          </p>
          ${match.dispute_reason ? `
            <div style="background: rgba(255, 77, 109, 0.08); border: 1px solid rgba(255, 77, 109, 0.2); border-radius: 8px; padding: 8px 12px; margin: 10px 0; text-align: left; font-size: 12px; color: #ff8597;">
              <b>${this.escape(this.tr('ui.matches.modalDisputedReason', 'Sabab:'))}</b> ${this.escape(match.dispute_reason)}
            </div>
          ` : ''}
          ${safeScreenshotUrl ? `
            <div style="text-align: left; margin: 12px 0;">
              <label class="form-label" style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalUploadedShot', 'Yuklangan skrinshot:'))}</label>
              <img src="${this.escape(safeScreenshotUrl)}" class="screenshot-preview-thumb" alt="${this.escape(this.tr('ui.matches.matchScreenshotTitle', "O'yin skrinshoti"))}" style="max-height: 180px; width: 100%; object-fit: contain; background: #000; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); cursor: pointer;" onclick="MatchesView.openCurrentScreenshot()" />
            </div>
          ` : ''}
          <button class="pill on" onclick="MatchesView.closeModal()" type="button" style="width: 100%;">
            ${this.escape(this.tr('ui.common.understood', 'Tushundim'))}
          </button>
        `;
      }
      // CASE 4.7: MATCH IS POSTPONED (POSTPONED BY ADMIN)
      else if (match.status === 'postponed' && !this._forceEntryForMatchId) {
        modalContent = `
          <div class="modal-icon-wrap" style="color: #fbbf24; background: rgba(251, 191, 36, 0.14);">
            ${UI.icon('clock', 24)}
          </div>
          <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalPostponedTitle', "O'yin qoldirilgan"))}</h3>
          <div style="font-size: 16px; font-weight: 700; color: #ffffff; margin: 6px 0;">
            ${this.escape(match.home_club_name || match.home_player_name)} vs ${this.escape(match.away_club_name || match.away_player_name)}
          </div>
          <p style="color: var(--muted); font-size: 13px; line-height: 1.5; margin-bottom: 14px;">
            ${this.escape(this.tr('ui.matches.modalPostponedDesc', `Ushbu ${match.round}-tur uchrashuvi admin tomonidan qoldirilgan.`, { round: match.round }))}
          </p>
          ${isParticipant ? `
            <button type="button" class="pill on" style="width:100%;margin-bottom:8px;" onclick="MatchesView.openPostponedScoreEntry(${match.id})">
              ${UI.icon('camera', 14)}
              <span>${this.escape(this.tr('ui.matches.postponedEnterBtn', "O'yinni o'ynadik — Natija kiritish"))}</span>
            </button>
          ` : ''}
          <button class="pill" onclick="MatchesView.closeModal()" type="button" style="width: 100%;">
            ${this.escape(this.tr('ui.common.close', 'Yopish'))}
          </button>
        `;
      }
      // CASE 5: SCHEDULED - SCORE ENTRY FORM
      else {
        this._forceEntryForMatchId = null;
        const mySideLbl = isHome ? this.tr('ui.common.home', 'Mezbon') : this.tr('ui.common.away', 'Mehmon');

        modalContent = `
          <div class="modal-icon-wrap" style="color: var(--cyan); background: rgba(25, 201, 255, 0.1);">
            <svg class="i" viewBox="0 0 24 24">
              <path d="M12 5v14M5 12h14"/>
            </svg>
          </div>
          <h3 style="color: #ffffff;">${this.escape(this.tr('ui.matches.submitScore', 'Natija kiritish'))}</h3>
          <p style="margin-bottom: 12px; color: var(--muted);">
            ${this.escape(match.home_player_name)} <span style="color: var(--muted); font-size: 12px;">vs</span> ${this.escape(match.away_player_name)}<br>
            <span style="font-size: 12px; color: var(--cyan); font-weight: 600;">
              ${this.escape(this.tr('ui.matches.modalEntryYou', `Siz: ${myName} (${mySideLbl})`, { name: myName, side: mySideLbl }))}
            </span>
          </p>

          <form id="matchEntryForm" onsubmit="MatchesView.submitResult(event, ${match.id}, ${isHome})">
            <!-- 1. Screenshot Upload with Dropzone / Shimmer -->
            <div class="form-group" style="text-align: left;">
              <label class="form-label" style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalShotLabel', "1. O'yin skrinshoti (Majburiy):"))}</label>
              <div class="upload-dropzone" id="uploadDropArea" onclick="document.getElementById('matchScreenshotFile').click()" style="border: 1px dashed rgba(255,255,255,0.2); border-radius: 8px; cursor: pointer; text-align: center; background: rgba(255,255,255,0.02); padding: 12px;">
                <input 
                  type="file" 
                  id="matchScreenshotFile" 
                  accept="image/jpeg,image/png,image/webp" 
                  style="display:none;" 
                  required 
                  onchange="MatchesView.onFileSelect(event)" 
                />
                <div id="dropzoneContent">
                  <svg class="i" viewBox="0 0 24 24" style="width: 28px; height: 28px; color: var(--cyan); margin-bottom: 6px;">
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                    <circle cx="8.5" cy="8.5" r="1.5"/>
                    <polyline points="21 15 16 10 5 21"/>
                  </svg>
                  <div style="font-size: 13.5px; font-weight: 600; color: #ffffff;">${this.escape(this.tr('ui.matches.modalPickShot', 'Skrinshotni tanlang'))}</div>
                  <div style="font-size: 11.5px; color: var(--muted); margin-top: 2px;">${this.escape(this.tr('ui.matches.modalShotFormats', 'JPG, PNG yoki WebP'))}</div>
                </div>
                <div id="uploadLoadingArea" style="display:none; padding: 10px 0;">
                  <div class="spinner"></div>
                  <div style="font-size: 12px; color: var(--cyan); font-weight: 600;">${this.escape(this.tr('ui.matches.modalShotUploading', 'Skrinshot yuklanmoqda...'))}</div>
                </div>
                <img id="filePreviewImg" class="screenshot-preview-thumb" style="display:none; max-height: 160px; width: 100%; object-fit: contain; background: #000; border-radius: 8px;" />
              </div>
            </div>

            <!-- 2. Goals Entry: Men urgan va Men o'tkazgan -->
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; text-align: left;">
              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalMyGoals', 'Men urgan gollar:'))}</label>
                <input 
                  type="number" 
                  id="myGoalsInput" 
                  class="form-control" 
                  min="0" 
                  max="99" 
                  value="0" 
                  required 
                  style="text-align: center; font-size: 16px; font-weight: 700;"
                  oninput="MatchesView.updateLivePreview(${isHome})"
                />
              </div>

              <div class="form-group" style="margin-bottom: 0;">
                <label class="form-label" style="color: #ffffff;">${this.escape(this.tr('ui.matches.modalOppGoals', "Men o'tkazgan:"))}</label>
                <input 
                  type="number" 
                  id="oppGoalsInput" 
                  class="form-control" 
                  min="0" 
                  max="99" 
                  value="0" 
                  required 
                  style="text-align: center; font-size: 16px; font-weight: 700;"
                  oninput="MatchesView.updateLivePreview(${isHome})"
                />
              </div>
            </div>

            <!-- 3. Live Score Preview -->
            <div style="background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 10px; margin-bottom: 14px; text-align: center;">
              <div style="font-size: 11px; font-weight: 600; color: var(--muted); text-transform: uppercase;">
                ${this.escape(this.tr('ui.matches.modalScorePreview', "Hisob ko'rinishi"))}
              </div>
              <div style="font-size: 26px; font-weight: 700; color: #ffffff; letter-spacing: 2px; margin: 2px 0;" id="liveScorePreview">
                0 - 0
              </div>
              <div style="font-size: 12px; color: var(--muted);" id="liveTeamsPreview">
                ${this.escape(match.home_player_name)} (0) — (0) ${this.escape(match.away_player_name)}
              </div>
            </div>

            <!-- Submit Button -->
            <button type="submit" id="submitResultBtn" class="pill on" style="width: 100%;">
              ${this.escape(this.tr('ui.matches.submitBtn', 'Natijani yuborish'))}
            </button>
          </form>
        `;
      }

      const modalHtml = `
        <div class="modal-overlay" id="matchDetailModal" onclick="if(event.target===this) MatchesView.closeModal()">
          <div class="modal-dialog" style="max-width: 440px; width: 92%; padding: 20px 16px;">
            ${modalContent}
          </div>
        </div>
      `;

      this.closeModal();
      document.body.insertAdjacentHTML('beforeend', modalHtml);

    } catch (err) {
      UI.toast(`${this.tr('ui.matches.modalLoadError', "Uchrashuv ma'lumotlarini yuklab bo'lmadi")}: ` + (err.message || ''), 'error');
    }
  },

  onAdminFileSelect(event) {
    const file = event.target.files[0];
    if (file) {
      this.revokeObjectUrls('admin');
      this.adminSelectedFile = file;
      const objectUrl = URL.createObjectURL(file);
      this.adminSelectedFileUrl = objectUrl;
      const previewImg = document.getElementById('adminFilePreviewImg');
      const dropContent = document.getElementById('adminDropContent');
      if (previewImg) {
        previewImg.src = objectUrl;
        previewImg.style.display = 'block';
      }
      if (dropContent) {
        dropContent.innerHTML = `<span style="font-size: 11.5px; color: #2de08a;">${this.escape(this.tr('ui.matches.adminSelectedFile', `Tanlandi: ${file.name}`, { name: file.name }))}</span>`;
      }
    }
  },

  updateAdminScorePreview() {
    const h = parseInt(document.getElementById('adminHomeScore')?.value || '0', 10);
    const a = parseInt(document.getElementById('adminAwayScore')?.value || '0', 10);
    const homeName = this.currentMatch?.home_player_name || this.tr('ui.common.home', 'Mezbon');
    const awayName = this.currentMatch?.away_player_name || this.tr('ui.common.away', 'Mehmon');
    const scoreEl = document.getElementById('adminScorePreview');
    const teamsEl = document.getElementById('adminTeamsPreview');
    if (scoreEl) scoreEl.textContent = `${h} - ${a}`;
    if (teamsEl) teamsEl.textContent = `${homeName} (${h}) — (${a}) ${awayName}`;
  },

  async saveAdminMatch(matchId) {
    const saveBtn = document.getElementById('adminSaveMatchBtn');
    const homeScoreInput = document.getElementById('adminHomeScore');
    const awayScoreInput = document.getElementById('adminAwayScore');
    const statusSelect = document.getElementById('adminMatchStatus');

    const homeScore = parseInt(homeScoreInput?.value || '0', 10);
    const awayScore = parseInt(awayScoreInput?.value || '0', 10);
    let status = statusSelect?.value || 'submitted';

    if (status === 'scheduled') {
      status = 'submitted';
    }

    if (isNaN(homeScore) || isNaN(awayScore) || homeScore < 0 || awayScore < 0) {
      UI.toast(this.tr('ui.matches.modalInvalidGoals', "Gollar sonini to'g'ri kiriting."), 'warning');
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = this.tr('ui.common.saving', 'Saqlanmoqda...');
    }

    try {
      let screenshotUrl = this.currentMatch?.screenshot_url || null;

      if (this.adminSelectedFile) {
        if (saveBtn) saveBtn.textContent = this.tr('ui.matches.modalShotUploading', 'Skrinshot yuklanmoqda...');
        const compressedAdminFile = window.UI?.compressImage
          ? await UI.compressImage(this.adminSelectedFile, { maxWidth: 1280, maxHeight: 1280, quality: 0.78 })
          : this.adminSelectedFile;
        const uploadRes = await API.uploadScreenshot(matchId, compressedAdminFile);
        if (uploadRes && uploadRes.screenshotUrl) {
          screenshotUrl = uploadRes.screenshotUrl;
        }
      }

      if (saveBtn) saveBtn.textContent = this.tr('ui.matches.adminUpdatingDb', 'Baza yangilanmoqda...');

      await API.adminUpdateMatchScore(matchId, {
        home_score: homeScore,
        away_score: awayScore,
        status,
        screenshot_url: screenshotUrl
      });

      try { window.TelegramService?.haptic('success'); } catch (e) {}

      this.closeModal();
      await this.loadMatches();
      try { window.Motion?.burstSuccess(document.getElementById('matchesList')); } catch (e) {}
      if (window.App && typeof window.App.refreshStandings === 'function') {
        window.App.refreshStandings();
      }

      if (status === 'submitted') {
        UI.toast(this.tr('ui.matches.adminSavedSubmitted', "Uchrashuv natijasi saqlandi! Tasdiqlash so'rovi yuborildi."), 'success', 4500);
      } else {
        UI.toast(this.tr('ui.matches.adminSavedFinished', "Uchrashuv ma'lumotlari saqlandi va turnir jadvali yangilandi!"), 'success');
      }

    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = this.tr('ui.matches.adminSaveBtn', 'Natijani saqlash');
      }
      UI.toast(err.message || this.tr('ui.matches.adminSaveError', 'Uchrashuvni saqlashda xatolik yuz berdi'), 'error');
    }
  },

  onFileSelect(event) {
    const file = event.target.files[0];
    if (file) {
      this.revokeObjectUrls('player');
      this.selectedFile = file;
      const objectUrl = URL.createObjectURL(file);
      this.selectedFileUrl = objectUrl;
      const previewImg = document.getElementById('filePreviewImg');
      const dropContent = document.getElementById('dropzoneContent');

      if (previewImg) {
        previewImg.src = objectUrl;
        previewImg.style.display = 'block';
      }
      if (dropContent) {
        dropContent.style.display = 'none';
      }
    }
  },

  updateLivePreview(isHome) {
    const myG = parseInt(document.getElementById('myGoalsInput')?.value || '0', 10);
    const oppG = parseInt(document.getElementById('oppGoalsInput')?.value || '0', 10);
    const homeName = this.currentMatch?.home_player_name || this.tr('ui.common.home', 'Mezbon');
    const awayName = this.currentMatch?.away_player_name || this.tr('ui.common.away', 'Mehmon');

    const homeG = isHome ? myG : oppG;
    const awayG = isHome ? oppG : myG;

    const previewEl = document.getElementById('liveScorePreview');
    const teamsEl = document.getElementById('liveTeamsPreview');

    if (previewEl) previewEl.textContent = `${homeG} - ${awayG}`;
    if (teamsEl) teamsEl.textContent = `${homeName} (${homeG}) — (${awayG}) ${awayName}`;
  },

  async submitResult(event, matchId, isHome) {
    event.preventDefault();

    const fileInput = document.getElementById('matchScreenshotFile');
    const myGoals = parseInt(document.getElementById('myGoalsInput')?.value || '0', 10);
    const oppGoals = parseInt(document.getElementById('oppGoalsInput')?.value || '0', 10);
    const submitBtn = document.getElementById('submitResultBtn');
    const loadingArea = document.getElementById('uploadLoadingArea');
    const dropContent = document.getElementById('dropzoneContent');

    if (!fileInput || !fileInput.files[0]) {
      UI.toast(this.tr('ui.matches.modalShotRequired', "Iltimos, o'yin skrinshotini tanlang (Majburiy)."), 'warning');
      return;
    }

    if (isNaN(myGoals) || isNaN(oppGoals) || myGoals < 0 || oppGoals < 0) {
      UI.toast(this.tr('ui.matches.modalInvalidGoals', "Gollar sonini to'g'ri kiriting."), 'warning');
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = this.tr('ui.matches.modalShotUploading', 'Skrinshot yuklanmoqda...');
    }
    if (loadingArea) loadingArea.style.display = 'block';
    if (dropContent) dropContent.style.display = 'none';

    const homeScore = isHome ? myGoals : oppGoals;
    const awayScore = isHome ? oppGoals : myGoals;

    try {
      const compressedFile = window.UI?.compressImage
        ? await UI.compressImage(fileInput.files[0], { maxWidth: 1280, maxHeight: 1280, quality: 0.78 })
        : fileInput.files[0];
      const uploadRes = await API.uploadScreenshot(matchId, compressedFile);
      const screenshotUrl = uploadRes.screenshotUrl;

      if (submitBtn) submitBtn.textContent = this.tr('ui.matches.modalSavingResult', 'Natija saqlanmoqda...');

      await API.submitResult(matchId, {
        home_score: homeScore,
        away_score: awayScore,
        screenshot_url: screenshotUrl
      });

      try { window.TelegramService?.haptic('success'); } catch (e) {}

      this.closeModal();
      await this.loadMatches();
      try { window.Motion?.burstSuccess(document.getElementById('matchesList')); } catch (e) {}
      UI.toast(this.tr('ui.matches.modalResultSentToast', "Natija muvaffaqiyatli kiritildi! Raqib tasdiqlashi uchun yuborildi."), 'success', 4200);

    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = this.tr('ui.matches.submitBtn', 'Natijani yuborish');
      }
      if (loadingArea) loadingArea.style.display = 'none';
      UI.toast(err.message || this.tr('ui.matches.modalResultSendError', 'Natijani yuborishda xatolik yuz berdi'), 'error');
    }
  },

  async confirmResult(matchId) {
    const btn = document.getElementById(`confirmBtn_${matchId}`);
    if (btn) {
      btn.disabled = true;
      btn.textContent = this.tr('ui.matches.timeConfirming', 'Tasdiqlanmoqda...');
    }

    try {
      await API.confirmResult(matchId);
      try { window.TelegramService?.haptic('success'); } catch (e) {}

      this.lastConfirmedMatchId = matchId;
      this.closeModal();
      await this.loadMatches();
      try { window.Motion?.burstSuccess(document.querySelector('.card-success-pulse') || document.getElementById('matchesList')); } catch (e) {}

      if (window.App) App.refreshStandings();
      UI.toast(this.tr('ui.matches.modalConfirmSuccess', 'Uchrashuv natijasi rasman tasdiqlandi!'), 'success', 4200);

      setTimeout(() => {
        this.lastConfirmedMatchId = null;
      }, 700);

    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      if (btn) {
        btn.disabled = false;
        btn.textContent = this.tr('ui.matches.confirmBtn', 'Hisobni tasdiqlash');
      }
      UI.toast(err.message || this.tr('ui.matches.modalConfirmError', 'Tasdiqlashda xatolik'), 'error');
    }
  },

  async disputeResult(matchId) {
    const reason = await UI.prompt(
      this.tr('ui.matches.modalDisputePromptMsg', "E'tiroz sababini kiriting (masalan: hisob noto'g'ri):"),
      '',
      {
        title: this.tr('ui.matches.modalDisputePromptTitle', "E'tiroz bildirish"),
        placeholder: this.tr('ui.matches.modalDisputePromptPlaceholder', 'Sababni yozing...'),
        confirmText: this.tr('ui.common.submit', 'Yuborish')
      }
    );
    if (reason === null) return;

    try {
      await API.disputeResult(matchId, reason.trim() || this.tr('ui.matches.modalDisputedNoScore', "E'tiroz bildirilgan"));
      try { window.TelegramService?.haptic('warning'); } catch (e) {}
      this.closeModal();
      await this.loadMatches();
      UI.toast(this.tr('ui.matches.modalDisputeSuccess', "E'tiroz qabul qilindi va adminga yuborildi."), 'warning', 4200);
    } catch (err) {
      UI.toast(err.message || this.tr('ui.common.errorOccurred', 'Xatolik yuz berdi'), 'error');
    }
  },

  openPostponedScoreEntry(matchId) {
    this._forceEntryForMatchId = matchId;
    this.openMatchModal(matchId);
  },

  async togglePostponeVote(matchId, cancel = false) {
    const confirmText = cancel
      ? this.tr('ui.matches.modalPostponeConfirmCancelMsg', "O'yinni qoldirish bo'yicha so'rovingizni bekor qilasizmi?")
      : this.tr('ui.matches.modalPostponeConfirmMsg', "Ushbu o'yinni qoldirishni tasdiqlaysizmi?");
    const ok = await UI.confirm(confirmText, {
      title: cancel ? this.tr('ui.matches.modalPostponeConfirmCancelTitle', "So'rovni bekor qilish") : this.tr('ui.matches.modalPostponeConfirmTitle', "O'yinni qoldirish"),
      confirmText: cancel ? this.tr('ui.common.cancel', 'Bekor qilish') : this.tr('ui.matches.postponeBtn', "O'yinni qoldirish"),
      cancelText: this.tr('ui.common.close', 'Yopish'),
      danger: !cancel
    });
    if (!ok) return;

    try {
      const res = await API.votePostponeMatch(matchId, cancel);
      try { window.TelegramService?.haptic(res.postponed ? 'warning' : 'success'); } catch (e) {}
      this.closeModal();
      await this.loadMatches();
      UI.toast(this.tr('ui.matches.modalPostponeUpdated', res.message || "O'yin holati yangilandi!"), res.postponed ? 'warning' : 'success', 4500);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      UI.toast(err.message || this.tr('ui.matches.modalPostponeError', "O'yinni qoldirishda xatolik"), 'error', 4000);
    }
  },

  closeModal() {
    this._forceEntryForMatchId = null;
    this.revokeObjectUrls('all');
    this.selectedFile = null;
    this.adminSelectedFile = null;
    const modal = document.getElementById('matchDetailModal');
    if (modal) {
      modal.classList.add('closing');
      setTimeout(() => modal.remove(), 180);
    }
  },

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.MatchesView = MatchesView;
