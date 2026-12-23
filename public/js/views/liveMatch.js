/**
 * Live Match Interactive Scoreboard & Goal Logger
 */
const LiveMatch = {
  currentMatchId: null,
  liveData: null,
  pollTimer: null,

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  async openModal(matchId) {
    this.currentMatchId = matchId;

    try {
      const res = await API.startLive(matchId);
      this.liveData = res.liveState;
    } catch (e) {
      console.warn('Live start error:', e);
    }

    await this.renderModal();
    this.startPolling();
  },

  async renderModal() {
    let match = null;
    try {
      const res = await API.getMatch(this.currentMatchId);
      match = res.match;
    } catch (e) {
      UI.toast(this.tr('ui.live.loadError', 'Uchrashuv yuklanmadi'), 'error');
      return;
    }

    const myTgId = String(window.TelegramService?.getUser()?.id || '');
    const isHome = String(match.home_telegram_id) === myTgId;
    const isAway = String(match.away_telegram_id) === myTgId;
    const isParticipant = isHome || isAway;

    const liveState = match.live_state || { homeScore: match.home_score || 0, awayScore: match.away_score || 0, events: [] };
    const events = liveState.events || [];

    const pendingGoal = events.find(e => e.status === 'pending_confirmation');
    const isMyTurnToConfirm = pendingGoal && ((pendingGoal.proposedBy === 'home' && isAway) || (pendingGoal.proposedBy === 'away' && isHome));
    const pendingMinPart = pendingGoal?.minute
      ? this.tr('ui.live.minuteSuffix', `${pendingGoal.minute}-daqiqada `, { min: pendingGoal.minute })
      : '';

    const modalHtml = `
      <div class="modal-overlay" id="liveMatchModal">
        <div class="modal-dialog live-match-dialog">
          <div class="modal-header">
            <div class="d-flex align-items-center gap-2">
              <span class="live-dot-pulse"></span>
              <h3>${this.escape(this.tr('ui.live.title', 'Jonli Hisob (Live Match)'))}</h3>
            </div>
            <button class="close-btn" onclick="LiveMatch.close()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 16)}</button>
          </div>

          <div class="modal-body">
            <div class="live-scoreboard-box mb-3">
              <div class="live-teams-row">
                <div class="live-team-side text-center">
                  <div class="mb-1 d-flex justify-content-center">
                    ${renderClubBadgeHtml(match.home_club_name, 48, match.home_badge_color)}
                  </div>
                  <div class="live-player-name font-bold">${this.escape(match.home_player_name)}</div>
                  <div class="live-club-name text-xs text-cyan">${this.escape(match.home_club_name)}</div>
                </div>

                <div class="live-digits-wrap">
                  <span class="live-digit">${liveState.homeScore}</span>
                  <span class="live-sep">:</span>
                  <span class="live-digit">${liveState.awayScore}</span>
                </div>

                <div class="live-team-side text-center">
                  <div class="mb-1 d-flex justify-content-center">
                    ${renderClubBadgeHtml(match.away_club_name, 48, match.away_badge_color)}
                  </div>
                  <div class="live-player-name font-bold">${this.escape(match.away_player_name)}</div>
                  <div class="live-club-name text-xs text-red">${this.escape(match.away_club_name)}</div>
                </div>
              </div>
            </div>

            ${isMyTurnToConfirm ? `
              <div class="live-confirm-alert p-3 mb-3">
                <div class="font-bold text-cyan">${this.escape(this.tr('ui.live.goalScored', 'Gol kiritildi!'))}</div>
                <div class="text-sm mt-1">
                  ${this.escape(this.tr('ui.live.confirmPrompt', '', { minute: pendingMinPart, scorer: pendingGoal.scorer }))}
                </div>
                <div class="d-flex gap-2 mt-2">
                  <button class="btn btn-sm btn-success flex-1" onclick="LiveMatch.confirmGoal(${pendingGoal.id}, true)">
                    ${this.escape(this.tr('ui.live.confirmYes', "Ha, gol bo'ldi (+1)"))}
                  </button>
                  <button class="btn btn-sm btn-danger flex-1" onclick="LiveMatch.confirmGoal(${pendingGoal.id}, false)">
                    ${this.escape(this.tr('ui.common.cancel', 'Bekor qilish'))}
                  </button>
                </div>
              </div>
            ` : ''}

            ${pendingGoal && !isMyTurnToConfirm ? `
              <div class="alert-info p-2 mb-3 text-center text-sm">
                ${this.escape(this.tr('ui.live.waitingConfirm', `Gol kiritildi (${pendingGoal.scorer}). Raqib tasdiqlashi kutilmoqda...`, { scorer: pendingGoal.scorer }))}
              </div>
            ` : ''}

            ${isParticipant ? `
              <div class="live-actions-bar mb-3">
                <button class="btn btn-primary w-100 py-2 font-bold" onclick="LiveMatch.showGoalInputModal('${isHome ? 'home' : 'away'}')">
                  ${this.escape(this.tr('ui.live.logGoalBtn', 'Gol kiritish'))}
                </button>
              </div>
            ` : `
              <div class="text-center text-muted text-xs mb-3">
                ${this.escape(this.tr('ui.live.spectatorNote', "Siz kuzatuvchisiz. Hisob ikkala o'yinchi tomonidan jonli yangilanmoqda."))}
              </div>
            `}

            <div class="match-events-timeline">
              <div class="events-header text-xs text-muted font-bold mb-2">${this.escape(this.tr('ui.live.eventsHeader', "O'YIN HODISALARI:"))}</div>
              ${events.length === 0 ? `
                <div class="text-center text-muted text-xs py-3">${this.escape(this.tr('ui.live.noGoalsYet', "Hozircha gollar yo'q"))}</div>
              ` : `
                <div class="events-list">
                  ${events.map(e => `
                    <div class="timeline-event-item ${e.status === 'confirmed' ? 'confirmed' : 'pending'}">
                      <span class="event-icon">${e.status === 'confirmed' ? UI.icon('check-circle', 14) : UI.icon('clock', 14)}</span>
                      <span class="event-min">${e.minute ? e.minute + "'" : '•'}</span>
                      <span class="event-scorer font-bold">${this.escape(e.scorer)}</span>
                      <span class="event-team text-xs text-muted">(${this.escape(e.team === 'home' ? match.home_club_name : match.away_club_name)})</span>
                      ${e.status === 'confirmed' ? `<span class="badge-confirmed">${this.escape(this.tr('ui.results.verified', 'Tasdiqlangan'))}</span>` : `<span class="badge-pending">${this.escape(this.tr('ui.live.pendingBadge', 'Kutilmoqda'))}</span>`}
                    </div>
                  `).join('')}
                </div>
              `}
            </div>

            <div class="live-finish-box mt-3 pt-3 border-top">
              <button class="btn btn-outline-cyan w-100" onclick="LiveMatch.proceedToUpload()">
                ${this.escape(this.tr('ui.live.finishUploadBtn', "O'yin tugadi — Skrinshot yuklash"))}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    const existing = document.getElementById('liveMatchModal');
    if (existing) existing.remove();

    document.body.insertAdjacentHTML('beforeend', modalHtml);
  },

  async showGoalInputModal(defaultTeam) {
    const minute = await UI.prompt(this.tr('ui.live.minutePrompt', 'Gol qaysi daqiqada urildi? (masalan: 34):'), '35', { title: this.tr('ui.live.minuteTitle', 'Gol daqiqasi'), inputType: 'number' });
    if (minute === null) return;

    const scorer = await UI.prompt(this.tr('ui.live.scorerPrompt', "Gol muallifi (o'yinchi ismi):"), '', { title: this.tr('ui.live.scorerTitle', 'Gol muallifi') });
    if (!scorer || !scorer.trim()) {
      UI.toast(this.tr('ui.live.scorerRequired', 'Iltimos, gol muallifini kiriting.'), 'warning');
      return;
    }

    this.submitGoal(defaultTeam, parseInt(minute, 10) || null, scorer.trim());
  },

  async submitGoal(team, minute, scorer) {
    try {
      await API.proposeGoal(this.currentMatchId, { team, minute, scorer });
      window.TelegramService?.haptic('success');
      await this.renderModal();
    } catch (err) {
      UI.toast(err.message || this.tr('ui.common.errorOccurred', 'Xatolik yuz berdi'), 'error');
    }
  },

  async confirmGoal(eventId, approved) {
    try {
      await API.confirmGoal(this.currentMatchId, eventId, approved);
      window.TelegramService?.haptic(approved ? 'success' : 'warning');
      if (approved) {
        try { window.Motion?.burstSuccess(document.querySelector('.live-scoreboard-box')); } catch (e) {}
      }
      await this.renderModal();
    } catch (err) {
      UI.toast(err.message || this.tr('ui.common.errorOccurred', 'Xatolik yuz berdi'), 'error');
    }
  },

  proceedToUpload() {
    const matchId = this.currentMatchId;
    this.close();
    UploadModal.openModal(matchId);
  },

  startPolling() {
    this.stopPolling();
    this.pollTimer = setInterval(async () => {
      const modal = document.getElementById('liveMatchModal');
      if (!modal) {
        this.stopPolling();
        return;
      }
      await this.renderModal();
    }, 4000);
  },

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  },

  close() {
    this.stopPolling();
    const modal = document.getElementById('liveMatchModal');
    if (modal) modal.remove();
  },

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.LiveMatch = LiveMatch;
