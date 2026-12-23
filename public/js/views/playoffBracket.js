/**
 * Xalqaro Kuboklar (Chempionlar Ligasi & Chellenj Liga):
 * - Turnir & Reglament Modali (2 tab: Reglament | Pley-off Setkasi)
 * - To'liq ekranli (fixed inset-0) UEFA "Road to Final" simmetrik 16 talik Pley-off Overlay
 * - 100% Emoji'siz: faqat Lucide SVG ikonkalari va custom metallik SVG kubok/qalqon
 * - Admin bosganda PATCH /api/brackets/:type orqali g'olibni keyingi bosqichga o'tkazadi
 */
const PlayoffBracketView = {
  state: {
    type: 'UCL', // 'UCL' | 'CHALLENGE'
    data: null,
    selectedWinnerSide: null,
    overlayOpen: false
  },

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  fmtLeague(code) {
    return window.I18n?.formatLeague ? I18n.formatLeague(code) : `${code} Liga`;
  },

  // =========================================================================
  // 1. TURNIR & REGLAMENT MODALI (Banner kartalardan ochiladi)
  // =========================================================================
  openCupInfoModal(type = 'UCL') {
    const norm = String(type || 'UCL').toUpperCase() === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    this.state.type = norm;
    const isChallenge = norm === 'CHALLENGE';
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    UI.modal('cupReglamentModal', `
      <div class="pp-modal-head">
        <span class="admin-badge ${isChallenge ? 'badge-win' : 'badge-cyan'}">
          ${UI.icon(isChallenge ? 'shield' : 'trophy', 13)}
          <span>${this.escape(isChallenge ? this.tr('ui.playoff.challengeBadge', "5–8 O'RINLAR • CHELLENJ") : this.tr('ui.playoff.uclBadge', 'TOP 1–4 • CHEMPIONLAR LIGASI'))}</span>
        </span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('cupReglamentModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">
          ${UI.icon('x', 15)}
        </button>
      </div>

      <h3 style="text-align:left;margin-bottom:10px;">${this.escape(isChallenge ? this.tr('ui.playoff.challengeTitle', 'Chellenj Liga') : this.tr('ui.playoff.uclTitle', 'Chempionlar Ligasi'))}</h3>

      <!-- 2 Modal Tabs: Reglament | Pley-off Setkasi -->
      <div class="cup-tab-bar" style="margin-bottom:14px;">
        <button type="button" class="cup-tab-btn active" id="cupTabReglamentBtn">
          ${UI.icon('file-text', 14)}
          <span>${this.escape(this.tr('ui.playoff.tabReglament', 'Reglament'))}</span>
        </button>
        <button type="button" class="cup-tab-btn" id="cupTabBracketBtn" onclick="UI.closeModal('cupReglamentModal'); PlayoffBracketView.openFullScreenOverlay('${norm}')">
          ${UI.icon('git-branch', 14)}
          <span>${this.escape(this.tr('ui.playoff.tabBracket', 'Pley-off Setkasi'))}</span>
        </button>
      </div>

      <!-- Reglament Structured Cards -->
      <div class="reglament-stack">
        <div class="reglament-card">
          <div class="reglament-card-head">
            ${UI.icon('trophy', 15)}
            <strong>${this.escape(this.tr('ui.playoff.qualTitle', 'Saralash va Format'))}</strong>
          </div>
          <ul>
            <li>${this.escape(this.tr('ui.playoff.qualUclItem', "1–4 o'rinlar: Chempionlar Ligasiga yo'llanma oladi."))}</li>
            <li>${this.escape(this.tr('ui.playoff.qualChallengeItem', "5–8 o'rinlar: Chellenj Ligaga yo'llanma oladi."))}</li>
          </ul>
        </div>

        <div class="reglament-card">
          <div class="reglament-card-head">
            ${UI.icon('settings', 15)}
            <strong>${this.escape(this.tr('ui.playoff.settingsTitle', "O'yin sozlamalari"))}</strong>
          </div>
          <div class="reglament-kv-grid">
            <div><small>${this.escape(this.tr('ui.playoff.setTime', 'VAQT'))}</small><b>${this.escape(this.tr('ui.playoff.setTimeVal', '10 minut'))}</b></div>
            <div><small>${this.escape(this.tr('ui.playoff.setExtra', 'EXTRA / PEN'))}</small><b>${this.escape(this.tr('ui.playoff.setExtraVal', "Yo'q"))}</b></div>
            <div><small>${this.escape(this.tr('ui.playoff.setCond', 'KAYFIYAT'))}</small><b>${this.escape(this.tr('ui.playoff.setCondVal', 'Yuqori'))}</b></div>
            <div><small>${this.escape(this.tr('ui.playoff.setSubs', 'ZAMEN'))}</small><b>${this.escape(this.tr('ui.playoff.setSubsVal', '6 ta'))}</b></div>
          </div>
        </div>

        <div class="reglament-card">
          <div class="reglament-card-head">
            ${UI.icon('award', 15)}
            <strong>${this.escape(this.tr('ui.vip.rewardsTitle', "Chempionlarga bepul VIP va ko'chma nishonlar"))}</strong>
          </div>
          <ul>
            <li>${this.escape(this.tr('ui.vip.rewardUcl', "Chempionlar Ligasi (ChL) g'olibi — 1 mavsum bepul VIP + Amaldagi ChL Chempioni"))}</li>
            <li>${this.escape(this.tr('ui.vip.rewardLeague', "Liga chempioni (A, B, C, D) — Yarim mavsum bepul VIP + Amaldagi Liga Chempioni"))}</li>
            <li>${this.escape(this.tr('ui.vip.rewardChallenge', "Chellenj Liga g'olibi — Yarim mavsum bepul VIP + Chellenj G'olibi + ChL yo'llanmasi"))}</li>
          </ul>
        </div>

        <div class="reglament-card">
          <div class="reglament-card-head">
            ${UI.icon('clock', 15)}
            <strong>${this.escape(this.tr('ui.playoff.deadlineTitle', 'Deadline qoidalari'))}</strong>
          </div>
          <ul>
            <li>${this.escape(this.tr('ui.playoff.deadline1', 'Har bir tur uchun muddat — 24 soat.'))}</li>
            <li>${this.escape(this.tr('ui.playoff.deadline2', 'Deadline tugashiga 1 soat qolganda texnik g\'alaba talab qilib bo\'lmaydi.'))}</li>
            <li>${this.escape(this.tr('ui.playoff.deadline3', "Yutqazgan o'yinni 2 marta qasddan tasdiqlamagan o'yinchidan -3 ochko ayiriladi."))}</li>
            <li>${this.escape(this.tr('ui.playoff.deadline4', "3 ta texnik mag'lubiyat (0:3) olgan o'yinchi turnirdan chetlatiladi."))}</li>
          </ul>
        </div>
      </div>

      <button
        type="button"
        class="pill on"
        id="btnOpenFullBracketFromModal"
        style="width:100%;margin-top:14px;"
        onclick="UI.closeModal('cupReglamentModal'); PlayoffBracketView.openFullScreenOverlay('${norm}')"
      >
        <span>${this.escape(this.tr('ui.playoff.openBigBracketBtn', 'Katta Pley-off Setkasini ochish'))}</span>
        ${UI.icon('arrow-right', 16)}
      </button>

      <button
        type="button"
        class="pill"
        style="width:100%;margin-top:8px;"
        onclick="UI.closeModal('cupReglamentModal'); UI.openRulesModal()"
      >
        ${UI.icon('file-text', 14)}
        <span>${this.escape(this.tr('ui.playoff.openFullRulesBtn', "Qoidalar bilan tanishish (To'liq)"))}</span>
      </button>
    `, { maxWidth: '460px' });
  },

  // =========================================================================
  // 2. TO'LIQ EKRANLI KATTA UEFA "ROAD TO FINAL" OVERLAY (fixed inset-0)
  // =========================================================================
  async openFullScreenOverlay(type = 'UCL') {
    const norm = String(type || 'UCL').toUpperCase() === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    this.state.type = norm;
    this.state.overlayOpen = true;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    this.closeFullScreenOverlay(true);
    const isChallenge = norm === 'CHALLENGE';
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);

    document.body.insertAdjacentHTML('beforeend', `
      <div class="ucl-fullscreen-overlay" id="playoffFullscreenOverlay" role="dialog" aria-modal="true" aria-label="${this.escape(this.tr('ui.playoff.tabBracket', 'Pley-off setkasi'))}">
        <!-- Fixed Top Bar: Row 1 (Reglament | Switcher | Close) + Row 2 on mobile (Admin Qur'a & Tozalash) -->
        <div class="ucl-fs-topbar">
          <div class="ucl-fs-primary-row">
            <button type="button" class="ucl-fs-btn" id="btnBracketBackReglament" onclick="PlayoffBracketView.backToReglament()">
              ${UI.icon('arrow-left', 15)}
              <span>${this.escape(this.tr('ui.playoff.backReglament', 'Reglament'))}</span>
            </button>

            <div class="ucl-fs-switcher">
              <button type="button" class="ucl-fs-tab ${!isChallenge ? 'active' : ''}" onclick="PlayoffBracketView.openFullScreenOverlay('UCL')">
                ${UI.icon('trophy', 13)}
                <span>${this.escape(this.tr('ui.playoff.chlShort', 'ChL'))}</span>
              </button>
              <button type="button" class="ucl-fs-tab ${isChallenge ? 'active is-ch' : ''}" onclick="PlayoffBracketView.openFullScreenOverlay('CHALLENGE')">
                ${UI.icon('shield', 13)}
                <span>${this.escape(this.tr('ui.playoff.challengeShort', 'Chellenj'))}</span>
              </button>
            </div>

            <button type="button" class="ucl-fs-icon-btn" id="btnCloseBracketOverlay" onclick="PlayoffBracketView.closeFullScreenOverlay()" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">
              ${UI.icon('x', 17)}
            </button>
          </div>

          ${isAdmin ? `
            <div class="ucl-fs-admin-row">
              <button type="button" class="ucl-fs-btn is-accent" id="btnPlayoffAdminGenerate" onclick="PlayoffBracketView.adminGenerate()">
                ${UI.icon('refresh-cw', 14)}
                <span>${this.escape(this.tr('ui.playoff.drawBtn', "Qur'a"))}</span>
              </button>
              <button type="button" class="ucl-fs-btn is-danger" id="btnPlayoffAdminReset" onclick="PlayoffBracketView.openAdminResetModal()" title="Qur'ani tozalash" aria-label="Qur'ani tozalash">
                ${UI.icon('trash-2', 14)}
                <span>Tozalash</span>
              </button>
            </div>
          ` : ''}
        </div>

        <!-- Full-Height Scrollable UEFA Arena -->
        <div class="ucl-fs-body" id="playoffArenaContainer">
          <div class="ucl-arena-box ucl-arena-fullscreen" style="padding: 60px 16px; text-align: center;">
            <div class="spinner"></div>
            <div class="loading-status-text" style="color: #9cb2e8; font-size: 13px; margin-top: 10px;">
              ${this.escape(this.tr('ui.playoff.loadingBracket', 'Pley-off setkasi yuklanmoqda...'))}
            </div>
          </div>
        </div>
      </div>
    `);

    await this.loadBracket();
  },

  backToReglament() {
    const t = this.state.type || 'UCL';
    this.closeFullScreenOverlay(true);
    this.openCupInfoModal(t);
  },

  closeFullScreenOverlay(immediate = false) {
    this.state.overlayOpen = false;
    const el = document.getElementById('playoffFullscreenOverlay');
    if (!el) return;
    if (immediate) {
      el.remove();
      return;
    }
    el.classList.add('closing');
    setTimeout(() => el.remove(), 180);
  },

  async render(container, type = 'UCL') {
    await this.openFullScreenOverlay(type);
  },

  async loadBracket() {
    const arenaWrap = document.getElementById('playoffArenaContainer');
    if (!arenaWrap) return;

    try {
      const data = await API.getPlayoffBracket(this.state.type);
      this.state.data = data;
      this.renderArena(arenaWrap, data);
    } catch (err) {
      arenaWrap.innerHTML = `
        <div class="state-box" style="margin: 24px 16px;">
          <h3 style="color: var(--loss);">${this.escape(this.tr('ui.playoff.loadError', "Setkani yuklab bo'lmadi"))}</h3>
          <p>${this.escape(err.message || this.tr('ui.common.serverError', 'Server xatoligi'))}</p>
          <button type="button" class="pill on" onclick="PlayoffBracketView.loadBracket()">${this.escape(this.tr('ui.common.retry', 'Qayta urinish'))}</button>
        </div>
      `;
    }
  },

  getTrophySvg(isChallenge) {
    if (isChallenge) {
      return `
        <svg class="ucl-trophy-svg" viewBox="0 0 120 144" aria-hidden="true">
          <defs>
            <linearGradient id="chShieldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#a7f3d0"/>
              <stop offset="45%" stop-color="#34d399"/>
              <stop offset="100%" stop-color="#059669"/>
            </linearGradient>
            <linearGradient id="chRimGrad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="#e0e7ff"/>
              <stop offset="100%" stop-color="#6d28d9"/>
            </linearGradient>
          </defs>
          <path d="M60 12 L102 28 V68 C102 99 82 122 60 132 C38 122 18 99 18 68 V28 Z" fill="url(#chShieldGrad)" stroke="url(#chRimGrad)" stroke-width="4"/>
          <path d="M60 26 L88 37 V66 C88 90 74 108 60 116 C46 108 32 90 32 66 V37 Z" fill="#071058" opacity="0.55"/>
          <polygon points="60,42 66,57 82,58 69,68 74,84 60,74 46,84 51,68 38,58 54,57" fill="#d1fae5"/>
        </svg>
      `;
    }
    return `
      <svg class="ucl-trophy-svg" viewBox="0 0 120 150" aria-hidden="true">
        <defs>
          <linearGradient id="uclSilverGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="35%" stop-color="#dce4f2"/>
            <stop offset="70%" stop-color="#9aa8c2"/>
            <stop offset="100%" stop-color="#eef3fb"/>
          </linearGradient>
          <linearGradient id="uclInnerShine" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#ffffff" stop-opacity="0.9"/>
            <stop offset="100%" stop-color="#7c8db5" stop-opacity="0.25"/>
          </linearGradient>
        </defs>
        <path d="M36 26 C10 18 8 64 33 78 C39 81 43 79 44 74" fill="none" stroke="url(#uclSilverGrad)" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M84 26 C110 18 112 64 87 78 C81 81 77 79 76 74" fill="none" stroke="url(#uclSilverGrad)" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M34 22 H86 L80 62 C78 86 70 100 60 102 C50 100 42 86 40 62 Z" fill="url(#uclSilverGrad)" stroke="#ffffff" stroke-width="1.4"/>
        <path d="M44 26 H55 L53 92 C48 84 45 72 44 58 Z" fill="url(#uclInnerShine)"/>
        <polygon points="60,44 63,52 72,52 65,57 67,65 60,60 53,65 55,57 48,52 57,52" fill="#071058" opacity="0.5"/>
        <path d="M51 101 H69 L66 122 H54 Z" fill="url(#uclSilverGrad)"/>
        <path d="M38 122 H82 L88 139 H32 Z" fill="url(#uclSilverGrad)" stroke="#ffffff" stroke-width="1.2"/>
        <rect x="44" y="128" width="32" height="5" rx="2" fill="#071058" opacity="0.45"/>
      </svg>
    `;
  },

  formatTbdLabel(team) {
    const code = String(team?.league_code || 'A').toUpperCase();
    const rank = team?.seed_rank || '';
    const lang = window.I18n?.getLang?.() || 'uz';
    if (lang === 'en') {
      return `League ${code} • #${rank} (Waiting)`;
    }
    if (lang === 'pt') {
      return `Liga ${code} • ${rank}º (Aguardando)`;
    }
    return `${code} Liga • ${rank}-o'rin (Kutilmoqda)`;
  },

  renderTeamSlotHtml(team, score, isWinner, isLoser, theme) {
    const scoreTxt = (score !== null && score !== undefined) ? String(score) : '';
    if (!team) {
      return `
        <div class="ucl-team-row ucl-slot-empty theme-${theme}">
          <span class="ucl-empty-shield">${UI.icon('shield', 12)}</span>
          <span class="ucl-team-name">${this.escape(this.tr('ui.playoff.waiting', 'Kutilmoqda'))}</span>
          <span class="ucl-team-score">-</span>
        </div>
      `;
    }
    if (team.is_tbd) {
      const tbdLabel = this.formatTbdLabel(team);
      return `
        <div class="ucl-team-row ucl-slot-tbd theme-${theme}" title="${this.escape(tbdLabel)}">
          <span class="ucl-tbd-icon">${UI.icon('clock', 12)}</span>
          <span class="ucl-team-name">${this.escape(tbdLabel)}</span>
          <span class="ucl-team-score"></span>
        </div>
      `;
    }
    const logo = UI.clubLogoHtml(team.club_logo, team.club_name, team.club_badge_color, 20);
    return `
      <div class="ucl-team-row theme-${theme} ${isWinner ? 'is-winner' : ''} ${isLoser ? 'is-loser' : ''}">
        ${logo}
        <span class="ucl-team-name" title="${this.escape(team.club_name)}">${this.escape(team.club_name)}</span>
        <span class="ucl-team-score">${scoreTxt !== '' ? scoreTxt : (isWinner ? UI.icon('check', 12) : '')}</span>
      </div>
    `;
  },

  renderMatchCardHtml(match, theme, isShield = false) {
    if (!match) return '';
    const isFinished = match.status === 'finished';
    const isBye = match.status === 'bye';
    const isEmpty = match.status === 'empty';
    const isWaitingQualifier = match.status === 'waiting_qualifier' || Boolean(match.home?.is_tbd) || Boolean(match.away?.is_tbd);
    const hWin = (isFinished || isBye) && match.winner_side === 'home';
    const aWin = (isFinished || isBye) && match.winner_side === 'away';
    const hLose = isFinished && match.winner_side === 'away';
    const aLose = isFinished && match.winner_side === 'home';

    const mid = String(match.id || '');
    const stageDelay = mid.includes('R16') ? 40 : (mid.includes('QF') ? 140 : (mid.includes('SF') ? 220 : 280));
    const idxNum = parseInt(mid.slice(-1), 10) || 1;
    const delayMs = stageDelay + (idxNum - 1) * 28;

    return `
      <button
        type="button"
        class="ucl-match-card motion-bracket-reveal theme-${theme} ${isShield ? 'is-shield' : ''} ${isEmpty ? 'is-empty-match' : ''} ${isBye ? 'is-bye-match' : ''} ${isWaitingQualifier ? 'is-tbd-match' : ''}"
        style="--stagger-delay: ${delayMs}ms;"
        id="playoffMatch_${this.escape(match.id)}"
        data-match-id="${this.escape(match.id)}"
        onclick="PlayoffBracketView.openMatchModal('${this.escape(match.id)}')"
      >
        ${this.renderTeamSlotHtml(match.home, match.home_score, hWin, hLose, theme)}
        <div class="ucl-match-divider"></div>
        ${isBye && !match.away && !isWaitingQualifier
          ? `<div class="ucl-team-row ucl-slot-bye theme-${theme}"><span class="ucl-team-name">${this.escape(this.tr('ui.playoff.byeAuto', 'BYE (Avto)'))}</span></div>`
          : this.renderTeamSlotHtml(match.away, match.away_score, aWin, aLose, theme)
        }
      </button>
    `;
  },

  renderFinalistCardHtml(team, slotTitle, theme, score, isChampion) {
    const scoreTxt = (score !== null && score !== undefined) ? String(score) : '';
    return `
      <button
        type="button"
        class="ucl-finalist-card theme-${theme} ${isChampion ? 'is-champion-slot' : ''}"
        onclick="PlayoffBracketView.openMatchModal('FINAL_1')"
      >
        <span class="ucl-finalist-eyebrow">${this.escape(slotTitle)}</span>
        ${team ? `
          <div class="ucl-finalist-body">
            ${UI.clubLogoHtml(team.club_logo, team.club_name, team.club_badge_color, 26)}
            <div class="ucl-finalist-meta">
              <strong>${this.escape(team.club_name)}</strong>
              <small>${this.escape(team.player_name)}</small>
            </div>
            ${scoreTxt !== '' ? `<span class="ucl-finalist-score">${scoreTxt}</span>` : ''}
          </div>
        ` : `
          <div class="ucl-finalist-tbd">${this.escape(this.tr('ui.playoff.tbd', 'Hali aniqlanmagan'))}</div>
        `}
      </button>
    `;
  },

  renderArena(container, data) {
    const isChallenge = data.type === 'CHALLENGE';
    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);
    const m = data.matchesById || {};
    const finalMatch = m.FINAL_1 || data.FINAL || {};
    const champion = data.champion || null;

    const localizedCupTitle = isChallenge ? this.tr('ui.playoff.challengeTitle', 'Chellenj Liga') : this.tr('ui.playoff.uclTitle', 'Chempionlar Ligasi');
    const emptyNoticeHtml = !data.exists ? `
      <div class="ucl-not-started-banner bracket-empty-banner">
        <div class="ucl-empty-copy">
          <strong>${this.escape(this.tr('ui.playoff.notStartedTitle', `${localizedCupTitle} pley-off setkasi hali tuzilmagan`, { title: localizedCupTitle }))}</strong>
          <p>${this.escape(isChallenge
            ? this.tr('ui.playoff.notStartedChallenge', "A, B, C, D ligalarning 5–8-o'rin jamoalaridan qur'a orqali setka tuziladi.")
            : this.tr('ui.playoff.notStartedUcl', "A, B, C, D ligalarning Top 1–4 jamoalaridan UEFA uslubida qur'a tuziladi.")
          )}</p>
        </div>
        ${isAdmin ? `
          <button type="button" class="pill on ucl-build-bracket-btn" id="btnGenerateBracketBanner" onclick="PlayoffBracketView.adminGenerate()">
            ${this.escape(this.tr('ui.playoff.buildBracketBtn', 'Setkani tuzish'))}
          </button>
        ` : ''}
      </div>
    ` : '';

    const lblR16 = this.escape(this.tr('ui.playoff.stageR16', '1/8 FINAL'));
    const lblQF = this.escape(this.tr('ui.playoff.stageQF', '1/4 FINAL'));
    const lblSF = this.escape(this.tr('ui.playoff.stageSF', '1/2 FINAL'));
    const lblFinal = this.escape(this.tr('ui.playoff.stageFinal', 'FINAL'));

    container.innerHTML = `
      <div class="ucl-arena-box ucl-arena-fullscreen ${isChallenge ? 'arena-challenge' : 'arena-ucl'}" id="uclArenaBox">
        <div class="ucl-arena-head">
          <div class="ucl-arena-eyebrow">ROAD TO FINAL • ${this.escape(data.season || '2026')}</div>
          <h2>
            <span class="ucl-arena-title-icon">${UI.icon(isChallenge ? 'shield' : 'trophy', 20)}</span>
            <span>${this.escape(isChallenge ? this.tr('ui.playoff.arenaChallengeTitle', 'CHELLENJ LIGA PLEY-OFF SETKASI') : this.tr('ui.playoff.arenaUclTitle', 'CHEMPIONLAR LIGASI PLEY-OFF SETKASI'))}</span>
          </h2>
          <div class="ucl-scroll-hint">
            ${UI.icon('arrow-left', 12)}
            <span>${this.escape(this.tr('ui.playoff.scrollHint', "Setkani chapga-o'ngga suring • Juftlik ustiga bosing"))}</span>
            ${UI.icon('arrow-right', 12)}
          </div>
        </div>

        ${emptyNoticeHtml}

        ${champion ? `
          <div class="ucl-champion-banner" id="uclChampionBanner">
            <span class="ucl-champ-crown">${UI.icon('crown', 14)} <span>${this.escape(this.tr('ui.playoff.championBadge', 'CHEMPION'))}</span></span>
            <div class="ucl-champ-row">
              ${UI.clubLogoHtml(champion.club_logo, champion.club_name, champion.club_badge_color, 34)}
              <div>
                <strong>${this.escape(champion.club_name)}</strong>
                <small>${this.escape(champion.player_name)} • ${this.escape(this.fmtLeague(champion.league_code || 'A'))}</small>
              </div>
            </div>
          </div>
        ` : ''}

        <!-- Horizontally Scrollable Symmetric 16-Team UEFA Bracket (min-width: 960px) -->
        <div class="ucl-arena-scroll" id="uclArenaScroll">
          <div class="ucl-bracket-grid">
            <!-- COL 1: LEFT R16 (SILVER #b8c2cc) -->
            <div class="ucl-col ucl-col-r16 ucl-side-left">
              <div class="ucl-stage-label label-silver">${lblR16}</div>
              <div class="ucl-col-body">
                <div class="ucl-pair-group group-left">
                  ${this.renderMatchCardHtml(m.L_R16_1, 'silver', false)}
                  ${this.renderMatchCardHtml(m.L_R16_2, 'silver', false)}
                </div>
                <div class="ucl-pair-group group-left">
                  ${this.renderMatchCardHtml(m.L_R16_3, 'silver', false)}
                  ${this.renderMatchCardHtml(m.L_R16_4, 'silver', false)}
                </div>
              </div>
            </div>

            <!-- COL 2: LEFT QF (SILVER SHIELDS) -->
            <div class="ucl-col ucl-col-qf ucl-side-left">
              <div class="ucl-stage-label label-silver">${lblQF}</div>
              <div class="ucl-col-body">
                <div class="ucl-pair-group group-left group-tall">
                  ${this.renderMatchCardHtml(m.L_QF_1, 'silver', true)}
                  ${this.renderMatchCardHtml(m.L_QF_2, 'silver', true)}
                </div>
              </div>
            </div>

            <!-- COL 3: LEFT SF (SILVER SHIELD) -->
            <div class="ucl-col ucl-col-sf ucl-side-left">
              <div class="ucl-stage-label label-silver">${lblSF}</div>
              <div class="ucl-col-body">
                <div class="ucl-sf-slot sf-left">
                  ${this.renderMatchCardHtml(m.L_SF_1, 'silver', true)}
                </div>
              </div>
            </div>

            <!-- COL 4: CENTER TROPHY + FINALIST 1 & FINALIST 2 -->
            <div class="ucl-col ucl-col-center">
              <div class="ucl-stage-label label-center">${lblFinal}</div>
              <div class="ucl-center-stack">
                ${this.renderFinalistCardHtml(finalMatch.home, this.tr('ui.playoff.finalist1', 'FINALCHI 1'), 'silver', finalMatch.home_score, champion && finalMatch.winner_side === 'home')}

                <div class="ucl-trophy-stage" onclick="PlayoffBracketView.openMatchModal('FINAL_1')" role="button" tabindex="0">
                  <div class="ucl-trophy-glow"></div>
                  ${this.getTrophySvg(isChallenge)}
                  <span class="ucl-final-pill">
                    ${finalMatch.status === 'finished' && finalMatch.home_score !== null && finalMatch.away_score !== null
                      ? `${lblFinal} • ${finalMatch.home_score} : ${finalMatch.away_score}`
                      : lblFinal
                    }
                  </span>
                </div>

                ${this.renderFinalistCardHtml(finalMatch.away, this.tr('ui.playoff.finalist2', 'FINALCHI 2'), 'cyan', finalMatch.away_score, champion && finalMatch.winner_side === 'away')}
              </div>
            </div>

            <!-- COL 5: RIGHT SF (CYAN SHIELD) -->
            <div class="ucl-col ucl-col-sf ucl-side-right">
              <div class="ucl-stage-label label-cyan">${lblSF}</div>
              <div class="ucl-col-body">
                <div class="ucl-sf-slot sf-right">
                  ${this.renderMatchCardHtml(m.R_SF_1, 'cyan', true)}
                </div>
              </div>
            </div>

            <!-- COL 6: RIGHT QF (CYAN SHIELDS) -->
            <div class="ucl-col ucl-col-qf ucl-side-right">
              <div class="ucl-stage-label label-cyan">${lblQF}</div>
              <div class="ucl-col-body">
                <div class="ucl-pair-group group-right group-tall">
                  ${this.renderMatchCardHtml(m.R_QF_1, 'cyan', true)}
                  ${this.renderMatchCardHtml(m.R_QF_2, 'cyan', true)}
                </div>
              </div>
            </div>

            <!-- COL 7: RIGHT R16 (CYAN #00d4ff) -->
            <div class="ucl-col ucl-col-r16 ucl-side-right">
              <div class="ucl-stage-label label-cyan">${lblR16}</div>
              <div class="ucl-col-body">
                <div class="ucl-pair-group group-right">
                  ${this.renderMatchCardHtml(m.R_R16_1, 'cyan', false)}
                  ${this.renderMatchCardHtml(m.R_R16_2, 'cyan', false)}
                </div>
                <div class="ucl-pair-group group-right">
                  ${this.renderMatchCardHtml(m.R_R16_3, 'cyan', false)}
                  ${this.renderMatchCardHtml(m.R_R16_4, 'cyan', false)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    setTimeout(() => {
      const scroller = document.getElementById('uclArenaScroll');
      if (scroller && scroller.scrollWidth > scroller.clientWidth) {
        scroller.scrollLeft = Math.max(0, Math.round((scroller.scrollWidth - scroller.clientWidth) / 2));
      }
    }, 60);
  },

  async adminGenerate() {
    const isChallenge = this.state.type === 'CHALLENGE';
    const title = isChallenge ? this.tr('ui.playoff.challengeTitle', 'Chellenj Liga') : this.tr('ui.playoff.uclTitle', 'Chempionlar Ligasi');
    const zone = isChallenge ? this.tr('ui.standings.challengeBannerBadge', "5–8") : this.tr('ui.standings.uclBannerBadge', 'Top 1–4');
    const ok = await UI.confirm(
      this.tr('ui.playoff.drawConfirmMsg', '', { zone, title }),
      { title: this.tr('ui.playoff.drawConfirmTitle', `${title}`, { title }), confirmText: this.tr('ui.playoff.drawConfirmBtn', "Qur'a tashlash") }
    );
    if (!ok) return;
    try {
      const res = await API.adminGeneratePlayoff(this.state.type);
      UI.toast(res.message || this.tr('ui.playoff.drawSuccess', 'Pley-off setkasi tuzildi.'), 'success', 4000);
      await this.loadBracket();
    } catch (err) {
      UI.toast(err.message || this.tr('ui.playoff.drawError', 'Setka tuzishda xatolik'), 'error');
    }
  },

  openAdminResetModal() {
    const type = this.state.type || 'UCL';
    const title = type === 'CHALLENGE' ? this.tr('ui.playoff.challengeTitle', 'Chellenj Liga') : this.tr('ui.playoff.uclTitle', 'Chempionlar Ligasi');
    UI.modal('playoffOverlayResetModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-danger">${UI.icon('trash-2', 13)} <span>QUR'ANI TOZALASH</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('playoffOverlayResetModal')" aria-label="Yopish">${UI.icon('x', 15)}</button>
      </div>
      <h3 style="text-align:left;margin-bottom:6px;">${this.escape(title)} qur'asini tozalash</h3>
      <p style="font-size:12.5px;color:var(--text-secondary);line-height:1.45;margin-bottom:12px;">
        Setka tozalanadi va o'yinchilarga ketgan barcha qur'a SMS lari Telegram chatlaridan o'chiriladi.
      </p>
      <label style="display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:10px;background:rgba(255,77,109,0.08);border:1px solid rgba(255,77,109,0.22);cursor:pointer;margin-bottom:14px;">
        <input type="checkbox" id="chkOverlayPlayoffCancelNotice" style="margin-top:2px;accent-color:var(--loss);" />
        <span style="font-size:12px;color:var(--text);line-height:1.4;">Oldingi saqlanmagan SMS lar uchun bekor qilish xabari ham yuborilsinmi?</span>
      </label>
      <div style="display:flex;gap:8px;">
        <button type="button" class="pill btn-danger-solid" id="btnConfirmOverlayReset" style="flex:1;" onclick="PlayoffBracketView.confirmAdminReset()">
          ${UI.icon('trash-2', 14)}
          <span>Tozalash va SMSlarni o'chirish</span>
        </button>
        <button type="button" class="pill" onclick="UI.closeModal('playoffOverlayResetModal')">Bekor qilish</button>
      </div>
    `, { maxWidth: '430px' });
  },

  async confirmAdminReset() {
    const sendCancelNotice = Boolean(document.getElementById('chkOverlayPlayoffCancelNotice')?.checked);
    const btn = document.getElementById('btnConfirmOverlayReset');
    if (btn) { btn.disabled = true; btn.textContent = 'Tozalanmoqda...'; }
    try {
      const res = await API.adminResetPlayoff(this.state.type, { sendCancelNotice });
      UI.closeModal('playoffOverlayResetModal');
      UI.toast(res.message || "Qur'a tozalandi!", 'success', 4500);
      await this.loadBracket();
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = "Tozalash"; }
      UI.toast(err.message || "Qur'ani tozalashda xatolik", 'error');
    }
  },

  openMatchModal(matchId) {
    const m = this.state.data?.matchesById?.[matchId];
    if (!m) return;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    const isAdmin = Boolean(window.App?.isEffectiveAdmin ? App.isEffectiveAdmin() : window.App?.isAdmin);
    const home = m.home;
    const away = m.away;

    if (!home && !away) {
      UI.toast(this.tr('ui.playoff.notReadyToast', 'Ushbu bosqich jamoalari hali aniqlanmagan.'), 'info');
      return;
    }

    const renderPlayerDmBtn = (team) => {
      if (!team || team.is_tbd || !team.telegram_link) return '';
      const label = team.username ? `@${team.username}` : team.player_name;
      return `
        <button
          type="button"
          class="pill playoff-dm-btn"
          data-tg-link="${this.escape(team.telegram_link)}"
          onclick="StandingsView.openTelegramDm(this.getAttribute('data-tg-link'))"
        >
          ${UI.icon('message-circle', 15)}
          <span>${this.escape(team.club_name)} (${this.escape(label)})</span>
        </button>
      `;
    };

    const bothReal = Boolean(home && away && !home.is_tbd && !away.is_tbd);
    if (isAdmin && bothReal) {
      this.state.selectedWinnerSide = m.winner_side || null;
      const hVal = m.home_score !== null && m.home_score !== undefined ? m.home_score : '';
      const aVal = m.away_score !== null && m.away_score !== undefined ? m.away_score : '';

      UI.modal('playoffMatchModal', `
        <div class="pp-modal-head">
          <span class="admin-badge badge-cyan">${UI.icon('shield-check', 13)} <span>ADMIN • ${this.escape(m.label)}</span></span>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('playoffMatchModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
        </div>

        <h3 style="margin-bottom:4px;">${this.escape(this.tr('ui.playoff.adminAdvanceTitle', "G'olibni keyingi bosqichga o'tkazish"))}</h3>
        <p style="margin-bottom:12px;">${this.escape(this.tr('ui.playoff.adminAdvanceDesc', "Hisobni kiriting va g'olib jamoani tanlang:"))}</p>

        <form onsubmit="PlayoffBracketView.submitAdminAdvance(event, '${this.escape(m.id)}')">
          <div class="playoff-vs-grid">
            <button type="button" class="playoff-pick-side ${this.state.selectedWinnerSide === 'home' ? 'selected' : ''}" id="pfPickHome" onclick="PlayoffBracketView.pickWinnerSide('home')">
              ${UI.clubLogoHtml(home.club_logo, home.club_name, home.club_badge_color, 40)}
              <strong>${this.escape(home.club_name)}</strong>
              <small>${this.escape(home.player_name)}</small>
              <span class="playoff-win-tag">${this.escape(this.tr('ui.playoff.winnerTag', "G'olib"))}</span>
            </button>

            <button type="button" class="playoff-pick-side ${this.state.selectedWinnerSide === 'away' ? 'selected' : ''}" id="pfPickAway" onclick="PlayoffBracketView.pickWinnerSide('away')">
              ${UI.clubLogoHtml(away.club_logo, away.club_name, away.club_badge_color, 40)}
              <strong>${this.escape(away.club_name)}</strong>
              <small>${this.escape(away.player_name)}</small>
              <span class="playoff-win-tag">${this.escape(this.tr('ui.playoff.winnerTag', "G'olib"))}</span>
            </button>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0 14px;">
            <div class="form-group" style="margin:0;">
              <label class="form-label" style="font-size:11.5px;">${this.escape(this.tr('ui.playoff.goalsOf', `${home.club_name} goli`, { club: home.club_name }))}</label>
              <input type="number" id="pfHomeScore" class="form-control" min="0" max="99" value="${hVal}" placeholder="0" style="text-align:center;font-size:18px;font-weight:700;" oninput="PlayoffBracketView.onScoreAutoPick()" />
            </div>
            <div class="form-group" style="margin:0;">
              <label class="form-label" style="font-size:11.5px;">${this.escape(this.tr('ui.playoff.goalsOf', `${away.club_name} goli`, { club: away.club_name }))}</label>
              <input type="number" id="pfAwayScore" class="form-control" min="0" max="99" value="${aVal}" placeholder="0" style="text-align:center;font-size:18px;font-weight:700;" oninput="PlayoffBracketView.onScoreAutoPick()" />
            </div>
          </div>

          <button type="submit" id="btnPfAdvanceSubmit" class="pill on" style="width:100%;">
            <span>${this.escape(this.tr('ui.playoff.adminAdvanceBtn', "G'olibni keyingi bosqichga o'tkazish"))}</span>
            ${UI.icon('arrow-right', 15)}
          </button>
        </form>

        <div class="playoff-dm-stack" style="margin-top:10px;">
          ${renderPlayerDmBtn(home)}
          ${renderPlayerDmBtn(away)}
        </div>
      `, { maxWidth: '440px' });
      return;
    }

    const scoreLine = (m.status === 'finished' && m.home_score !== null && m.away_score !== null)
      ? `${m.home_score} : ${m.away_score}`
      : (m.status === 'bye' ? this.tr('ui.playoff.byeAuto', 'BYE (Avto)') : 'vs');

    UI.modal('playoffMatchModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${this.escape(m.label)}</span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('playoffMatchModal')" aria-label="${this.escape(this.tr('ui.common.close', 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>

      <div class="playoff-user-matchbox">
        <div class="playoff-user-side ${m.winner_side === 'home' ? 'is-win' : ''}">
          ${home && !home.is_tbd ? UI.clubLogoHtml(home.club_logo, home.club_name, home.club_badge_color, 44) : `<span class="ucl-empty-shield" style="width:44px;height:44px;">${UI.icon(home?.is_tbd ? 'clock' : 'shield', 20)}</span>`}
          <strong>${this.escape(home ? (home.is_tbd ? this.formatTbdLabel(home) : home.club_name) : this.tr('ui.playoff.waiting', 'Kutilmoqda'))}</strong>
          <small>${this.escape(home ? (home.is_tbd ? this.tr('ui.playoff.waiting', 'Kutilmoqda') : home.player_name) : '—')}</small>
        </div>

        <div class="playoff-user-score">${this.escape(scoreLine)}</div>

        <div class="playoff-user-side ${m.winner_side === 'away' ? 'is-win' : ''}">
          ${away && !away.is_tbd ? UI.clubLogoHtml(away.club_logo, away.club_name, away.club_badge_color, 44) : `<span class="ucl-empty-shield" style="width:44px;height:44px;">${UI.icon(away?.is_tbd ? 'clock' : 'shield', 20)}</span>`}
          <strong>${this.escape(away ? (away.is_tbd ? this.formatTbdLabel(away) : away.club_name) : this.tr('ui.playoff.waiting', 'Kutilmoqda'))}</strong>
          <small>${this.escape(away ? (away.is_tbd ? this.tr('ui.playoff.waiting', 'Kutilmoqda') : away.player_name) : '—')}</small>
        </div>
      </div>

      <div class="playoff-dm-stack">
        ${renderPlayerDmBtn(home)}
        ${renderPlayerDmBtn(away)}
      </div>

      <button type="button" class="pill" style="width:100%;margin-top:10px;" onclick="UI.closeModal('playoffMatchModal')">${this.escape(this.tr('ui.common.close', 'Yopish'))}</button>
    `, { maxWidth: '430px' });
  },

  pickWinnerSide(side) {
    if (side !== 'home' && side !== 'away') return;
    this.state.selectedWinnerSide = side;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    document.getElementById('pfPickHome')?.classList.toggle('selected', side === 'home');
    document.getElementById('pfPickAway')?.classList.toggle('selected', side === 'away');
  },

  onScoreAutoPick() {
    const hRaw = document.getElementById('pfHomeScore')?.value;
    const aRaw = document.getElementById('pfAwayScore')?.value;
    if (hRaw === '' || aRaw === '') return;
    const h = parseInt(hRaw, 10);
    const a = parseInt(aRaw, 10);
    if (!Number.isFinite(h) || !Number.isFinite(a)) return;
    if (h > a) this.pickWinnerSide('home');
    else if (a > h) this.pickWinnerSide('away');
  },

  async submitAdminAdvance(e, matchId) {
    e.preventDefault();
    const hRaw = document.getElementById('pfHomeScore')?.value;
    const aRaw = document.getElementById('pfAwayScore')?.value;
    const home_score = hRaw !== '' ? parseInt(hRaw, 10) : null;
    const away_score = aRaw !== '' ? parseInt(aRaw, 10) : null;

    if (!this.state.selectedWinnerSide && Number.isFinite(home_score) && Number.isFinite(away_score) && home_score !== away_score) {
      this.state.selectedWinnerSide = home_score > away_score ? 'home' : 'away';
    }
    if (!this.state.selectedWinnerSide) {
      UI.toast(this.tr('ui.playoff.pickWinnerToast', "Iltimos, g'olib jamoani tanlang."), 'warning');
      return;
    }

    const btn = document.getElementById('btnPfAdvanceSubmit');
    if (btn) { btn.disabled = true; btn.textContent = this.tr('ui.common.saving', 'Saqlanmoqda...'); }

    try {
      const res = await API.adminAdvancePlayoff(this.state.type, {
        match_id: matchId,
        winner_side: this.state.selectedWinnerSide,
        home_score,
        away_score
      });
      try { window.TelegramService?.haptic('success'); } catch (err) {}
      UI.closeModal('playoffMatchModal');
      UI.toast(res.message || this.tr('ui.playoff.advanceSuccess', "G'olib keyingi bosqichga o'tkazildi."), 'success', 4200);
      await this.loadBracket();
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = this.tr('ui.playoff.adminAdvanceBtn', "G'olibni keyingi bosqichga o'tkazish"); }
      UI.toast(err.message || this.tr('ui.common.errorOccurred', 'Saqlashda xatolik'), 'error');
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.PlayoffBracketView = PlayoffBracketView;
