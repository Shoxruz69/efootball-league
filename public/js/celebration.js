/**
 * eFootball Superliga — 60fps Championship Celebration Ceremony (`window.Celebration`)
 * - Pure vector metallic SVG trophies (`UCL_TROPHY_SVG` & `CHALLENGE_TROPHY_SVG`) + linear SVG icons (ZERO emojis!)
 * - Pure GPU `transform` & `opacity` animations (ZERO blur, ZERO vibration)
 * - Lightweight `<canvas>` confetti: `dpr = 1`, `65` particles launched from both sides,
 *   auto-stops `requestAnimationFrame` once all particles leave screen (0% idle CPU)
 * - Web Audio fanfare via `UISound.celebrationFanfare(type)` (obeys UISound ON/OFF)
 * - Strictly 2 reward chips per tournament (clean VIP & badge/qualification chips only)
 * - Sequential queue, deduplication by ID, 15s visibility debounce, and Admin Preview mode
 */
(function () {
  const CHECK_DEBOUNCE_MS = 15000;
  const CONFETTI_COUNT = 65;

  // Realistic Multi-Stop Metallic Gold UEFA Champions League Trophy SVG (zero emojis)
  const UCL_TROPHY_SVG = `
    <svg class="ceremony-trophy-svg" viewBox="0 0 180 180" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="uclGoldBody" x1="28%" y1="8%" x2="78%" y2="92%">
          <stop offset="0%" stop-color="#fff8d6"/>
          <stop offset="22%" stop-color="#f8d262"/>
          <stop offset="48%" stop-color="#d49617"/>
          <stop offset="72%" stop-color="#ffe896"/>
          <stop offset="100%" stop-color="#8f5f08"/>
        </linearGradient>
        <linearGradient id="uclGoldRim" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#a8720e"/>
          <stop offset="30%" stop-color="#fff4bf"/>
          <stop offset="58%" stop-color="#f2be35"/>
          <stop offset="82%" stop-color="#fff6cc"/>
          <stop offset="100%" stop-color="#8c5b07"/>
        </linearGradient>
        <linearGradient id="uclGoldHandleL" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#fff6c7"/>
          <stop offset="45%" stop-color="#eab326"/>
          <stop offset="100%" stop-color="#8a5a08"/>
        </linearGradient>
        <linearGradient id="uclGoldHandleR" x1="100%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#fff6c7"/>
          <stop offset="45%" stop-color="#eab326"/>
          <stop offset="100%" stop-color="#8a5a08"/>
        </linearGradient>
        <linearGradient id="uclBaseDark" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#2a2212"/>
          <stop offset="50%" stop-color="#111420"/>
          <stop offset="100%" stop-color="#221b0f"/>
        </linearGradient>
        <linearGradient id="uclSpecular" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.72"/>
          <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
        </linearGradient>
      </defs>

      <!-- Twin iconic sweeping handles -->
      <path d="M56 36 C26 24, 18 68, 44 90 C50 95, 57 96, 61 93" stroke="url(#uclGoldHandleL)" stroke-width="8.5" stroke-linecap="round"/>
      <path d="M54 44 C33 38, 29 66, 48 82" stroke="#fff7d1" stroke-width="2" stroke-linecap="round" opacity="0.65"/>

      <path d="M124 36 C154 24, 162 68, 136 90 C130 95, 123 96, 119 93" stroke="url(#uclGoldHandleR)" stroke-width="8.5" stroke-linecap="round"/>
      <path d="M126 44 C147 38, 151 66, 132 82" stroke="#fff7d1" stroke-width="2" stroke-linecap="round" opacity="0.65"/>

      <!-- Main Chalice Cup Body -->
      <path d="M52 28 H128 L121 76 C118 99, 106 113, 90 116 C74 113, 62 99, 59 76 Z" fill="url(#uclGoldBody)" stroke="#fff4bf" stroke-width="1.2"/>

      <!-- Upper Metallic Lip Rim -->
      <rect x="48" y="22" width="84" height="9" rx="4.5" fill="url(#uclGoldRim)" stroke="#fff7cf" stroke-width="0.9"/>

      <!-- Vertical Specular Reflection Highlight -->
      <path d="M68 33 H80 L76 98 C72 95, 67 86, 65 74 Z" fill="url(#uclSpecular)"/>

      <!-- Engraved Metallic Star Emblem on Cup -->
      <polygon points="90,48 94.4,57.4 104.6,58.6 97,65.6 99,75.8 90,70.7 81,75.8 83,65.6 75.4,58.6 85.6,57.4" fill="#fff8d6" stroke="#b3780c" stroke-width="1.1"/>

      <!-- Sculpted Neck & Collar Rings -->
      <ellipse cx="90" cy="117" rx="18" ry="5" fill="url(#uclGoldRim)"/>
      <path d="M77 119 H103 L100 137 H80 Z" fill="url(#uclGoldBody)"/>
      <rect x="72" y="135" width="36" height="6" rx="3" fill="url(#uclGoldRim)"/>

      <!-- Tiered Pedestal Base -->
      <path d="M61 141 H119 L126 153 H54 Z" fill="url(#uclGoldRim)" stroke="#fff4bf" stroke-width="0.8"/>
      <rect x="46" y="153" width="88" height="14" rx="4" fill="url(#uclBaseDark)" stroke="#d49617" stroke-width="1.3"/>
      <rect x="66" y="157.5" width="48" height="5" rx="2.5" fill="url(#uclGoldRim)"/>
    </svg>
  `;

  // Realistic Multi-Stop Metallic Cyan-Silver Challenge Shield-Star Trophy SVG (zero emojis)
  const CHALLENGE_TROPHY_SVG = `
    <svg class="ceremony-trophy-svg" viewBox="0 0 180 180" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="chSilverRim" x1="15%" y1="6%" x2="88%" y2="94%">
          <stop offset="0%" stop-color="#f0fcff"/>
          <stop offset="28%" stop-color="#67e8f9"/>
          <stop offset="56%" stop-color="#0284c7"/>
          <stop offset="82%" stop-color="#bae6fd"/>
          <stop offset="100%" stop-color="#075985"/>
        </linearGradient>
        <linearGradient id="chShieldCore" x1="20%" y1="10%" x2="80%" y2="95%">
          <stop offset="0%" stop-color="#0f294a"/>
          <stop offset="50%" stop-color="#09162e"/>
          <stop offset="100%" stop-color="#062238"/>
        </linearGradient>
        <linearGradient id="chStarMetal" x1="25%" y1="8%" x2="75%" y2="92%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="35%" stop-color="#7dd3fc"/>
          <stop offset="68%" stop-color="#19c9ff"/>
          <stop offset="100%" stop-color="#0284c7"/>
        </linearGradient>
        <linearGradient id="chWingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#e0f7ff"/>
          <stop offset="50%" stop-color="#38bdf8"/>
          <stop offset="100%" stop-color="#0369a1"/>
        </linearGradient>
      </defs>

      <!-- Twin Metallic Side Wings -->
      <path d="M36 52 C20 60, 18 82, 34 94 L44 86 C34 78, 35 66, 44 58 Z" fill="url(#chWingGrad)" opacity="0.9"/>
      <path d="M144 52 C160 60, 162 82, 146 94 L136 86 C146 78, 145 66, 136 58 Z" fill="url(#chWingGrad)" opacity="0.9"/>

      <!-- Crown Crest atop Shield -->
      <path d="M68 29 L75 18 L90 25 L105 18 L112 29 Z" fill="url(#chSilverRim)" stroke="#e0f9ff" stroke-width="1"/>

      <!-- Outer Bevelled Metallic Shield -->
      <path d="M90 26 L138 42 V84 C138 119, 117 143, 90 155 C63 143, 42 119, 42 84 V42 Z" fill="url(#chSilverRim)" stroke="#e6fbff" stroke-width="1.4"/>

      <!-- Inner Faceted Deep Midnight Shield -->
      <path d="M90 34 L130 47.5 V83 C130 113, 112 134, 90 144.5 C68 134, 50 113, 50 83 V47.5 Z" fill="url(#chShieldCore)" stroke="#38bdf8" stroke-width="1.2"/>

      <!-- Subtle Specular Diagonal Sheen inside Shield -->
      <path d="M90 34 L130 47.5 V70 L50 105 V47.5 Z" fill="#38bdf8" opacity="0.09"/>

      <!-- Radiant Metallic 5-Point Star Centerpiece -->
      <polygon points="90,56 98.5,74.2 118.4,76.6 103.6,90.2 107.6,109.8 90,100 72.4,109.8 76.4,90.2 61.6,76.6 81.5,74.2" fill="url(#chStarMetal)" stroke="#f0fcff" stroke-width="1.3" stroke-linejoin="round"/>

      <!-- Pedestal Stand -->
      <path d="M68 156 H112 L118 165 H62 Z" fill="url(#chSilverRim)"/>
      <rect x="52" y="165" width="76" height="8" rx="3" fill="#0b182c" stroke="#38bdf8" stroke-width="1.2"/>
    </svg>
  `;

  // Clean linear SVG icons (stroke-width="2", zero emojis)
  const ICON_TROPHY_LINE =
    '<svg class="i" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/>' +
    '<path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/>' +
    '<path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/>' +
    '<path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>';

  const ICON_CROWN_LINE =
    '<svg class="i" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7z"/><path d="M5 20h14"/></svg>';

  const ICON_AWARD_LINE =
    '<svg class="i" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>';

  const ICON_SHIELD_LINE =
    '<svg class="i" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>' +
    '<path d="m9 12 2 2 4-4"/></svg>';

  const ICON_CLOSE_LINE =
    '<svg class="i" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }

  function makeClubCode(clubName, providedCode) {
    const clean = String(providedCode || '').trim().toUpperCase();
    if (clean) return clean.slice(0, 4);
    const words = String(clubName || 'EFL')
      .replace(/['’`-]/g, ' ')
      .split(/\s+/)
      .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
      .filter((w) => w.length > 0 && !['fc', 'ac', 'cf'].includes(w.toLowerCase()));
    if (words.length >= 2) return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
    return (words[0] || 'EFL').slice(0, 3).toUpperCase();
  }

  const Celebration = {
    _queue: [],
    _active: null,
    _overlayEl: null,
    _confettiRaf: null,
    _seenIds: new Set(),
    _ackedIds: new Set(),
    _lastCheckAt: 0,
    _checking: false,
    _keyHandler: null,

    /**
     * Fetch unseen celebrations from GET /api/celebrations/pending (15s debounce unless forced).
     */
    async checkPending(force = false) {
      if (!window.API || typeof API.getPendingCelebrations !== 'function') return [];
      const now = Date.now();
      if (!force && now - this._lastCheckAt < CHECK_DEBOUNCE_MS) return [];
      if (this._checking) return [];

      this._checking = true;
      this._lastCheckAt = now;
      try {
        const res = await API.getPendingCelebrations();
        const list = Array.isArray(res?.celebrations) ? res.celebrations : [];
        // Queue oldest-to-newest OR newest-first cleanly without duplicates
        for (let i = 0; i < list.length; i++) {
          this.show(list[i], { preview: false });
        }
        return list;
      } catch (e) {
        return [];
      } finally {
        this._checking = false;
      }
    },

    /**
     * Admin Test Preview mode (never writes to DB, never calls /ack).
     */
    preview(rawType = 'UCL') {
      const type = String(rawType || 'UCL').toUpperCase() === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
      const sample = type === 'CHALLENGE'
        ? {
            id: null,
            tournament_type: 'CHALLENGE',
            season: '1-Mavsum (2026)',
            club_name: 'Borussia Dortmund',
            club_code: 'BVB',
            username: 'player_bvb'
          }
        : {
            id: null,
            tournament_type: 'UCL',
            season: '1-Mavsum (2026)',
            club_name: 'Real Madrid',
            club_code: 'RM',
            username: 'woxruz16'
          };
      this.show(sample, { preview: true });
    },

    /**
     * Enqueue and display a championship celebration ceremony.
     * Deduplicates by database `id` so WS + confirm-result never double-show the same trophy!
     */
    show(payload, { preview = false } = {}) {
      if (!payload || typeof payload !== 'object') return false;
      const type = String(payload.tournament_type || payload.type || 'UCL').toUpperCase() === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
      const id = (!preview && payload.id !== undefined && payload.id !== null) ? Number(payload.id) : null;

      if (!preview && Number.isFinite(id) && id > 0) {
        if (this._ackedIds.has(id) || this._seenIds.has(id)) {
          return false;
        }
        this._seenIds.add(id);
      }

      const item = {
        id,
        preview: Boolean(preview),
        tournament_type: type,
        season: String(payload.season || '1-Mavsum (2026)'),
        club_name: String(payload.club_name || 'Champion'),
        club_code: makeClubCode(payload.club_name, payload.club_code),
        username: String(payload.username || '').replace(/^@+/, '')
      };

      // Preview interrupts cleanly if another preview is open; real items queue sequentially
      if (item.preview && this._active && this._active.preview) {
        this._destroyOverlay();
        this._active = null;
      }

      this._queue.push(item);
      if (!this._active) {
        this._presentNext();
      }
      return true;
    },

    _presentNext() {
      if (this._active || this._queue.length === 0) return;
      const item = this._queue.shift();
      this._active = item;
      this._renderOverlay(item);
    },

    _renderOverlay(item) {
      this._destroyOverlay();

      const isChallenge = item.tournament_type === 'CHALLENGE';
      const themeClass = isChallenge ? 'is-challenge' : 'is-ucl';
      const eyebrow = isChallenge ? 'CHELLENJ LIGA • G‘OLIB' : 'CHEMPIONLAR LIGASI • CHEMPION';
      const titleText = isChallenge ? 'CHELLENJ LIGA G‘OLIBI!' : 'CHEMPIONLAR LIGASI CHEMPIONI!';
      const trophySvg = isChallenge ? CHALLENGE_TROPHY_SVG : UCL_TROPHY_SVG;
      const userLine = item.username ? `@${item.username}` : 'EFOOTBALL SUPERLIGA';

      // Strictly 2 reward chips per tournament
      const chipsHtml = isChallenge
        ? `
          <div class="ceremony-chip">
            <span class="ceremony-chip-icon">${ICON_CROWN_LINE}</span>
            <div class="ceremony-chip-text">
              <strong>Yarim mavsum</strong>
              <span>bepul VIP</span>
            </div>
          </div>
          <div class="ceremony-chip">
            <span class="ceremony-chip-icon">${ICON_SHIELD_LINE}</span>
            <div class="ceremony-chip-text">
              <strong>ChL yo‘llanma</strong>
              <span>keyingi mavsum</span>
            </div>
          </div>
        `
        : `
          <div class="ceremony-chip">
            <span class="ceremony-chip-icon">${ICON_CROWN_LINE}</span>
            <div class="ceremony-chip-text">
              <strong>1 mavsum</strong>
              <span>bepul VIP</span>
            </div>
          </div>
          <div class="ceremony-chip">
            <span class="ceremony-chip-icon">${ICON_AWARD_LINE}</span>
            <div class="ceremony-chip-text">
              <strong>Chempionlik</strong>
              <span>nishoni va zal</span>
            </div>
          </div>
        `;

      const overlay = document.createElement('div');
      overlay.className = `ceremony-overlay ${themeClass}`;
      overlay.id = 'championCeremonyOverlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', titleText);

      overlay.innerHTML = `
        <div class="ceremony-rays" aria-hidden="true"></div>
        <canvas class="ceremony-confetti-canvas" id="ceremonyConfettiCanvas" aria-hidden="true"></canvas>

        <div class="ceremony-stage">
          ${item.preview ? '<span class="ceremony-preview-tag">TEST KO‘RINISHI</span>' : ''}

          <div class="ceremony-trophy-wrap">
            <div class="ceremony-trophy-halo" aria-hidden="true"></div>
            ${trophySvg}
          </div>

          <div class="ceremony-card">
            <div class="ceremony-card-sheen" aria-hidden="true"></div>

            <div class="ceremony-eyebrow">${escapeHtml(eyebrow)}</div>
            <h2 class="ceremony-title">${escapeHtml(titleText)}</h2>
            <div class="ceremony-season">${escapeHtml(item.season)}</div>

            <div class="ceremony-winner-box">
              <div class="ceremony-crest" aria-hidden="true">
                <span>${escapeHtml(item.club_code)}</span>
              </div>
              <div class="ceremony-winner-meta">
                <strong class="ceremony-club-name">${escapeHtml(item.club_name)}</strong>
                <span class="ceremony-username">${escapeHtml(userLine)}</span>
              </div>
            </div>

            <div class="ceremony-chips">
              ${chipsHtml}
            </div>
          </div>

          <div class="ceremony-actions">
            <button type="button" class="ceremony-btn-primary" id="btnCeremonyHall">
              ${ICON_TROPHY_LINE}
              <span>Chempionlar zaliga o‘tish</span>
            </button>
            <button type="button" class="ceremony-btn-secondary" id="btnCeremonyClose">
              ${ICON_CLOSE_LINE}
              <span>Yopish</span>
            </button>
          </div>
        </div>
      `;

      document.body.appendChild(overlay);
      this._overlayEl = overlay;

      // Trigger GPU entrance transition on next frame
      requestAnimationFrame(() => {
        if (this._overlayEl === overlay) {
          overlay.classList.add('is-open');
        }
      });

      // Play Web Audio fanfare (obeys UISound ON/OFF)
      try {
        window.UISound?.celebrationFanfare?.(item.tournament_type);
      } catch (e) {}

      // Start lightweight 65-particle confetti burst (auto-stops when off-screen!)
      const canvas = overlay.querySelector('#ceremonyConfettiCanvas');
      if (canvas) {
        this._startConfetti(canvas, item.tournament_type);
      }

      // Wire action buttons
      const hallBtn = overlay.querySelector('#btnCeremonyHall');
      const closeBtn = overlay.querySelector('#btnCeremonyClose');
      if (hallBtn) {
        hallBtn.addEventListener('click', () => this._handleDismiss(true));
      }
      if (closeBtn) {
        closeBtn.addEventListener('click', () => this._handleDismiss(false));
      }

      this._keyHandler = (ev) => {
        if (ev.key === 'Escape') this._handleDismiss(false);
      };
      document.addEventListener('keydown', this._keyHandler);
    },

    _handleDismiss(openHallOfChampions) {
      const current = this._active;
      if (!current) return;

      // Mark locally & close overlay immediately (0ms response even on slow mobile networks!)
      this._destroyOverlay();
      this._active = null;

      // Acknowledge in backend strictly for non-preview ceremonies so it never shows twice
      if (!current.preview && Number.isFinite(current.id) && current.id > 0) {
        this._ackedIds.add(current.id);
        try {
          if (window.API?.ackCelebration) {
            Promise.resolve(API.ackCelebration(current.id)).catch(() => {});
          }
        } catch (e) {}
      }

      if (openHallOfChampions) {
        try {
          if (window.App?.openHallOfChampions) {
            App.openHallOfChampions();
          }
        } catch (e) {}
      }

      if (this._queue.length > 0 && !openHallOfChampions) {
        setTimeout(() => this._presentNext(), 240);
      }
    },

    _destroyOverlay() {
      if (this._confettiRaf) {
        cancelAnimationFrame(this._confettiRaf);
        this._confettiRaf = null;
      }
      if (this._keyHandler) {
        document.removeEventListener('keydown', this._keyHandler);
        this._keyHandler = null;
      }
      if (this._overlayEl) {
        try {
          this._overlayEl.remove();
        } catch (e) {}
        this._overlayEl = null;
      }
    },

    /**
     * Ultra-light 65-particle side-cannon confetti (`dpr = 1`, zero GC per frame,
     * auto-stops rAF as soon as all particles exit below viewport).
     */
    _startConfetti(canvas, tournamentType) {
      try {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          return;
        }
        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx) return;

        const vw = Math.max(window.innerWidth || 360, 1);
        const vh = Math.max(window.innerHeight || 640, 1);
        // Strictly dpr = 1 for silky 60fps on low-end Android phones
        canvas.width = vw;
        canvas.height = vh;

        const palette = tournamentType === 'CHALLENGE'
          ? ['#ffffff', '#bae6fd', '#38bdf8', '#19c9ff', '#5eead4', '#0284c7']
          : ['#ffffff', '#fff3b0', '#facc15', '#f5c542', '#d49617', '#60a5fa'];

        const particles = [];
        for (let i = 0; i < CONFETTI_COUNT; i++) {
          const fromLeft = (i & 1) === 0;
          const speedX = 2.6 + Math.random() * 5.8;
          particles.push({
            x: fromLeft ? -8 : vw + 8,
            y: vh * (0.28 + Math.random() * 0.36),
            vx: fromLeft ? speedX : -speedX,
            vy: -(4.2 + Math.random() * 5.8),
            w: 5 + Math.random() * 5,
            h: 3 + Math.random() * 3.5,
            rot: Math.random() * 6.283,
            vRot: (Math.random() - 0.5) * 0.22,
            color: palette[i % palette.length],
            alive: true
          });
        }

        let lastTs = performance.now();
        const step = (now) => {
          if (!this._overlayEl) {
            this._confettiRaf = null;
            return;
          }
          const dt = Math.min(Math.max((now - lastTs) / 16.67, 0.3), 2.5);
          lastTs = now;

          ctx.clearRect(0, 0, vw, vh);
          let aliveCount = 0;

          for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            if (!p.alive) continue;

            p.vy += 0.16 * dt;
            p.vx *= Math.pow(0.988, dt);
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.rot += p.vRot * dt;

            if (p.y > vh + 24 || p.x < -40 || p.x > vw + 40) {
              p.alive = false;
              continue;
            }

            aliveCount++;
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.fillStyle = p.color;
            ctx.fillRect(-p.w * 0.5, -p.h * 0.5, p.w, p.h);
            ctx.restore();
          }

          if (aliveCount > 0) {
            this._confettiRaf = requestAnimationFrame(step);
          } else {
            // Auto-stop rAF once all confetti particles exit -> 0% CPU!
            ctx.clearRect(0, 0, vw, vh);
            this._confettiRaf = null;
          }
        };

        this._confettiRaf = requestAnimationFrame(step);
      } catch (e) {}
    }
  };

  window.Celebration = Celebration;
})();
