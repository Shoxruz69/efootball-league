/**
 * eFootball Superliga — Interactive 60fps Winter Snow Physics Engine (`window.WinterSnow`)
 * - Single lightweight fixed <canvas id="winterSnowCanvas"> (zero per-flake DOM nodes)
 * - Strictly `pointer-events: none` + passive pointer listeners (0% scroll/tap interference)
 * - Pure 2D canvas fill (zero CSS blur, zero shadow animation, zero vibration)
 * - Respects `@media (prefers-reduced-motion: reduce)` and pauses RAF on `document.hidden`
 * - Claude-style Physics:
 *   1) Per-frame live `getBoundingClientRect()` on cached 3-6 ledge DOM elements -> 1:1 scroll-locked!
 *   2) Persistent `ledgeStateMap` keyed by stable ID (`nav`, `chl`, `challenge`, `hall`, `vip`, `premiere`)
 *      preserving swept `bins` & `restingBalls` across tab switches (`Jadval -> O'yinlar -> Jadval`)
 *   3) Resting snowballs stay on ledges on release, can be re-grabbed, and merge on contact
 *      (`r = Math.min(24, Math.sqrt(r1*r1 + r2*r2))`)
 *   4) Snowballs fall ONLY when pushed past a ledge's left/right edge (`x < left - 2 || x > right + 2`)
 *   5) Soft, graceful winter fall (`vy += 0.14`, `maxVy = 4.2`, air drag `vx *= 0.985`) + 8-12 sparks + `UISound.snowDrop()`
 *   6) Cleared snow patches gradually refill naturally (`+0.012 px/frame`, max `11px`) + falling flakes (max `13px`)
 */
(function () {
  const STORAGE_KEY = 'ef_winter_snow';
  const BIN_SIZE = 6;
  const MAX_DRIFT_PX = 13;
  const NATURAL_FILL_MAX = 11;
  const NATURAL_FILL_RATE = 0.012;
  const MAX_BALL_R = 24;
  const LEDGE_HIT_BAND = 22;
  const GRAVITY = 0.14;
  const MAX_VY = 4.2;
  const AIR_DRAG = 0.985;
  const BURST_LIFE_MS = 550;

  // Persistent across all view/tab changes: id -> { id, bins: Float32Array, restingBalls: [{ relX, r, angle }] }
  const ledgeStateMap = new Map();

  function resolveCanonicalLedgeKey(el, fallbackIdx) {
    if (!el) return `ledge-${fallbackIdx}`;
    const elId = String(el.id || '');
    const attr = String(el.getAttribute ? (el.getAttribute('data-snow-ledge') || '') : '');
    if (elId === 'bottomNav' || attr === 'nav' || attr === 'bottom-nav') return 'nav';
    if (elId === 'cupBannerUcl' || attr === 'cup-ucl' || attr === 'chl') return 'chl';
    if (elId === 'cupBannerChallenge' || attr === 'cup-challenge' || attr === 'challenge') return 'challenge';
    if (elId === 'hallOfChampionsEntryBanner' || attr === 'hall-of-champions' || attr === 'hall') return 'hall';
    if (attr === 'profile-vip' || attr === 'vip' || (el.classList && el.classList.contains('vip-profile-card'))) return 'vip';
    if (elId === 'pgPremiereCountdownCard' || attr === 'premiere-countdown' || attr === 'premiere') return 'premiere';
    return attr || elId || `ledge-${fallbackIdx}`;
  }

  function ballRadiusToMass(r) {
    const base = Math.max(0, r - 3.0) / 1.15;
    return base * base;
  }

  const WinterSnow = {
    _canvas: null,
    _ctx: null,
    _rafId: null,
    _observer: null,
    _rescanTimers: [],
    _initialized: false,
    _bound: false,
    _domDirty: true,
    _pausedHidden: false,
    _reducedMotion: false,
    _globalEnabled: true,
    _userEnabled: true,
    _vw: 0,
    _vh: 0,
    _dpr: 1,
    _lastFrameTs: 0,
    _frameCount: 0,

    // Persistent state map (exposed for diagnostics/QA)
    ledgeStateMap,

    // Cached DOM ledge element refs (3-6 items, queried only when DOM changes!)
    _domTargets: [], // [{ id, el, persistent }]

    // Per-frame live visible ledges with exact current getBoundingClientRect()
    _visibleLedges: new Map(), // id -> { id, el, persistent, left, right, top, width, state }

    // Entities
    _flakes: [],
    _activeBall: null,  // { ledgeId, x, y, r, mass, vx, angle }
    _fallingBalls: [],  // [{ x, y, r, vx, vy, angle }]
    _bursts: [],        // [{ x, y, r, vx, vy, lifeMs, maxLifeMs, alpha }]
    _drag: null,        // { pointerId, ledgeId, startX, startY, lastX, lastY, active, vx, grabbedBallIdx }

    isUserEnabled() {
      try {
        return localStorage.getItem(STORAGE_KEY) !== 'off';
      } catch (e) {
        return true;
      }
    },

    isGlobalEnabled() {
      return Boolean(this._globalEnabled);
    },

    isEnabled() {
      return Boolean(this._globalEnabled && this._userEnabled && !this._reducedMotion);
    },

    getState() {
      let totalRestingBalls = 0;
      for (const st of ledgeStateMap.values()) {
        totalRestingBalls += (st.restingBalls ? st.restingBalls.length : 0);
      }
      return {
        enabled: this.isEnabled(),
        globalEnabled: this._globalEnabled,
        userEnabled: this._userEnabled,
        reducedMotion: this._reducedMotion,
        running: Boolean(this._rafId),
        flakeCount: this._flakes.length,
        ledgeCount: this._visibleLedges.size,
        persistedLedges: ledgeStateMap.size,
        restingBallCount: totalRestingBalls,
        hasActiveBall: Boolean(this._activeBall),
        fallingCount: this._fallingBalls.length,
        burstCount: this._bursts.length
      };
    },

    init() {
      if (this._initialized) return;
      this._initialized = true;

      this._userEnabled = this.isUserEnabled();
      this._detectReducedMotion();
      this._ensureCanvas();
      this._resizeCanvas();
      this._seedFlakes();
      this._bindEvents();
      this._bindDomObserver();
      this.refreshLedges();

      if (this.isEnabled() && !document.hidden) {
        this._startLoop();
      } else {
        this._clearCanvas();
      }
    },

    setEnabled(enabled) {
      this._userEnabled = Boolean(enabled);
      try {
        localStorage.setItem(STORAGE_KEY, this._userEnabled ? 'on' : 'off');
      } catch (e) {}
      this._syncRunState();
      return this.isEnabled();
    },

    toggle() {
      return this.setEnabled(!this._userEnabled);
    },

    setGlobalEnabled(enabled) {
      const next = Boolean(enabled);
      if (this._globalEnabled === next) return this.isEnabled();
      this._globalEnabled = next;
      this._syncRunState();
      return this.isEnabled();
    },

    /**
     * Called on tab/view changes (`App.navigateTo`, `openPaymentGate`):
     * NEVER wipes `ledgeStateMap`! Preserves swept `bins` & `restingBalls` for every card ledge
     * so returning to `Jadval` or `Profil` restores the exact snow state & snowballs!
     */
    onViewChange() {
      if (this._activeBall) {
        this._parkBallOnLedge(this._activeBall);
        this._activeBall = null;
      }
      this._drag = null;
      this._domDirty = true;
      this._refreshDomTargets();
      this._syncVisibleLedgesPerFrame();
      this._scheduleDomRescans();
    },

    refreshLedges() {
      this._domDirty = true;
      this._refreshDomTargets();
      this._syncVisibleLedgesPerFrame();
    },

    _scheduleDomRescans() {
      for (const tid of this._rescanTimers) clearTimeout(tid);
      this._rescanTimers = [];
      if (!this.isEnabled()) return;
      this._rescanTimers.push(setTimeout(() => this.refreshLedges(), 80));
      this._rescanTimers.push(setTimeout(() => this.refreshLedges(), 280));
      this._rescanTimers.push(setTimeout(() => this.refreshLedges(), 650));
    },

    _bindDomObserver() {
      if (this._observer || typeof MutationObserver === 'undefined') return;
      try {
        const root = document.getElementById('mainContent') || document.body;
        if (!root) return;
        this._observer = new MutationObserver(() => {
          this._domDirty = true;
        });
        this._observer.observe(root, { childList: true, subtree: true });
      } catch (e) {}
    },

    _detectReducedMotion() {
      try {
        if (!window.matchMedia) return;
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        this._reducedMotion = Boolean(mq.matches);
        const onChange = (ev) => {
          this._reducedMotion = Boolean(ev.matches);
          this._syncRunState();
        };
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', onChange);
        } else if (typeof mq.addListener === 'function') {
          mq.addListener(onChange);
        }
      } catch (e) {}
    },

    _ensureCanvas() {
      if (this._canvas && document.body.contains(this._canvas)) return;
      let canvas = document.getElementById('winterSnowCanvas');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = 'winterSnowCanvas';
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.position = 'fixed';
        canvas.style.inset = '0';
        canvas.style.width = '100vw';
        canvas.style.height = '100vh';
        canvas.style.pointerEvents = 'none';
        canvas.style.zIndex = '45';
        document.body.appendChild(canvas);
      }
      this._canvas = canvas;
      this._ctx = canvas.getContext('2d', { alpha: true });
    },

    _resizeCanvas() {
      if (!this._canvas || !this._ctx) return;
      const vw = Math.max(window.innerWidth || 360, 1);
      const vh = Math.max(window.innerHeight || 640, 1);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      if (vw === this._vw && vh === this._vh && dpr === this._dpr) return;
      this._vw = vw;
      this._vh = vh;
      this._dpr = dpr;

      this._canvas.width = Math.round(vw * dpr);
      this._canvas.height = Math.round(vh * dpr);
      this._ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      this._seedFlakes(true);
    },

    _targetFlakeCount() {
      const w = this._vw || window.innerWidth || 390;
      return Math.max(35, Math.min(50, Math.round(w / 8.5)));
    },

    _createFlake(randomY = false) {
      const vw = this._vw || window.innerWidth || 390;
      const vh = this._vh || window.innerHeight || 720;
      const r = 1.2 + Math.random() * 2.2;
      return {
        x: Math.random() * vw,
        y: randomY ? Math.random() * vh : (-6 - Math.random() * 48),
        r,
        vy: 0.45 + Math.random() * 0.9,
        vx: (Math.random() - 0.45) * 0.36,
        phase: Math.random() * Math.PI * 2,
        freq: 0.012 + Math.random() * 0.02,
        amp: 0.18 + Math.random() * 0.38,
        alpha: 0.35 + Math.random() * 0.5
      };
    },

    _seedFlakes(preserveExisting = false) {
      const target = this._targetFlakeCount();
      if (!preserveExisting || this._flakes.length === 0) {
        this._flakes = [];
        for (let i = 0; i < target; i++) {
          this._flakes.push(this._createFlake(true));
        }
        return;
      }
      while (this._flakes.length < target) {
        this._flakes.push(this._createFlake(true));
      }
      if (this._flakes.length > target) {
        this._flakes.length = target;
      }
    },

    _syncRunState() {
      if (this.isEnabled() && !document.hidden) {
        this._ensureCanvas();
        this._resizeCanvas();
        if (this._flakes.length === 0) this._seedFlakes();
        this.refreshLedges();
        this._startLoop();
      } else {
        this._stopLoop();
        if (this._activeBall) {
          this._parkBallOnLedge(this._activeBall);
          this._activeBall = null;
        }
        this._fallingBalls = [];
        this._bursts = [];
        this._drag = null;
        this._clearCanvas();
      }
    },

    _startLoop() {
      if (this._rafId) return;
      this._lastFrameTs = performance.now();
      const tick = (now) => {
        if (!this.isEnabled() || document.hidden) {
          this._rafId = null;
          if (!this.isEnabled()) this._clearCanvas();
          return;
        }
        const rawDt = now - (this._lastFrameTs || now);
        this._lastFrameTs = now;
        const dtMs = Math.min(Math.max(rawDt, 4), 50);
        const dtScale = dtMs / 16.6667;

        // 1. Live 1:1 scroll-locked rect sync BEFORE updating & drawing!
        if (this._domDirty) {
          this._refreshDomTargets();
        }
        this._syncVisibleLedgesPerFrame();

        // 2. Physics step + render
        this._update(dtMs, dtScale);
        this._draw();
        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);
    },

    _stopLoop() {
      if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    },

    _clearCanvas() {
      if (!this._ctx || !this._canvas) return;
      this._ctx.clearRect(0, 0, this._vw || this._canvas.width, this._vh || this._canvas.height);
    },

    /**
     * Refresh the tiny cached list of DOM ledge elements (3-6 nodes max).
     * Runs ONLY on init, view change, or DOM mutation (never on scroll!).
     */
    _refreshDomTargets() {
      this._domDirty = false;
      const seenEls = new Set();
      const seenKeys = new Set();
      const targets = [];

      const nav = document.getElementById('bottomNav');
      if (nav) {
        seenEls.add(nav);
        seenKeys.add('nav');
        targets.push({ id: 'nav', el: nav, persistent: true });
      }

      const nodes = document.querySelectorAll('[data-snow-ledge], .cup-banner-card, .hoc-entry-banner, .vip-profile-card, #pgPremiereCountdownCard');
      nodes.forEach((el, idx) => {
        if (!el || seenEls.has(el)) return;
        seenEls.add(el);
        const id = resolveCanonicalLedgeKey(el, idx);
        if (seenKeys.has(id)) return;
        seenKeys.add(id);
        targets.push({ id, el, persistent: false });
      });

      this._domTargets = targets;
    },

    /**
     * Get or initialize persistent `{ bins, restingBalls }` state for a ledge ID in `ledgeStateMap`.
     */
    _getOrCreateLedgeState(id, width, persistent) {
      const binCount = Math.max(4, Math.ceil(width / BIN_SIZE));
      let st = ledgeStateMap.get(id);
      if (st) {
        // Resample bins smoothly ONLY if ledge width changed noticeably (e.g. viewport orientation change)
        if (Math.abs(st.bins.length - binCount) > 2) {
          const nextBins = new Float32Array(binCount);
          const oldLen = st.bins.length;
          const oldWidth = Math.max(1, st.lastWidth || (oldLen * BIN_SIZE));
          for (let i = 0; i < binCount; i++) {
            const srcIdx = Math.min(oldLen - 1, Math.floor((i / binCount) * oldLen));
            nextBins[i] = st.bins[srcIdx];
          }
          st.bins = nextBins;
          // Proportionally preserve resting snowball positions on width resize
          const ratio = width / oldWidth;
          for (const b of st.restingBalls) {
            b.relX = Math.max(2, Math.min(width - 2, b.relX * ratio));
          }
        }
        st.lastWidth = width;
        return st;
      }

      // First-ever creation for this ledge ID -> soft natural undulating starter snow layer
      const bins = new Float32Array(binCount);
      const baseMin = persistent ? 2.6 : 1.8;
      const baseVar = persistent ? 2.6 : 1.9;
      const phaseA = Math.random() * 6.28;
      for (let i = 0; i < binCount; i++) {
        const t = i / Math.max(1, binCount - 1);
        const edgeFade = Math.sin(t * Math.PI);
        const wave = 0.55 + 0.45 * Math.sin(t * 7.5 + phaseA);
        bins[i] = Math.min(NATURAL_FILL_MAX, (baseMin + baseVar * wave) * Math.pow(edgeFade, 0.45));
      }
      st = { id, bins, restingBalls: [], lastWidth: width };
      ledgeStateMap.set(id, st);
      return st;
    },

    /**
     * Runs at the start of EVERY `requestAnimationFrame` (< 0.05ms for 3-5 elements).
     * Guarantees 1:1 scroll-locked coordinates for every card snowdrift & resting snowball!
     */
    _syncVisibleLedgesPerFrame() {
      const vw = this._vw || window.innerWidth || 390;
      const vh = this._vh || window.innerHeight || 720;
      const nextVisible = new Map();
      let foundDisconnected = false;

      for (let i = 0; i < this._domTargets.length; i++) {
        const target = this._domTargets[i];
        const el = target.el;
        if (!el || el.isConnected === false) {
          foundDisconnected = true;
          continue;
        }

        const rect = el.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 16) continue;
        // Hide smoothly once card top scrolls above sticky header (54px) or below viewport
        if (rect.top < 54 || rect.top > vh - 2 || rect.right <= 8 || rect.left >= vw - 8) continue;

        if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) continue;

        const inset = target.persistent ? 10 : 12;
        const left = Math.max(2, rect.left + inset);
        const right = Math.min(vw - 2, rect.right - inset);
        const width = right - left;
        if (width < 32) continue;

        const state = this._getOrCreateLedgeState(target.id, width, target.persistent);
        nextVisible.set(target.id, {
          id: target.id,
          el,
          persistent: target.persistent,
          left,
          right,
          top: rect.top,
          width,
          state
        });
      }

      if (foundDisconnected) {
        this._domDirty = true;
      }
      this._visibleLedges = nextVisible;

      // Keep active snowball vertically glued to its ledge even if page scrolls mid-drag
      if (this._activeBall) {
        const ledge = this._visibleLedges.get(this._activeBall.ledgeId);
        if (ledge) {
          this._activeBall.y = ledge.top - this._activeBall.r * 0.85;
        }
      }
    },

    _addSnowToLedge(ledge, hitX, flakeR) {
      const bins = ledge.state.bins;
      const len = bins.length;
      if (len === 0) return;
      const idx = Math.floor((hitX - ledge.left) / BIN_SIZE);
      if (idx < 0 || idx >= len) return;

      const weight = 0.36 + flakeR * 0.22;
      const spread = [
        { offset: -2, factor: 0.25 },
        { offset: -1, factor: 0.65 },
        { offset: 0, factor: 1.15 },
        { offset: 1, factor: 0.65 },
        { offset: 2, factor: 0.25 }
      ];
      for (const sp of spread) {
        const k = idx + sp.offset;
        if (k >= 0 && k < len) {
          const edgeCap = (k === 0 || k === len - 1) ? MAX_DRIFT_PX * 0.45 : MAX_DRIFT_PX;
          bins[k] = Math.min(edgeCap, bins[k] + weight * sp.factor);
        }
      }

      const lo = Math.max(1, idx - 3);
      const hi = Math.min(len - 2, idx + 3);
      for (let i = lo; i <= hi; i++) {
        const avg = (bins[i - 1] + bins[i] * 2 + bins[i + 1]) * 0.25;
        bins[i] = bins[i] * 0.72 + avg * 0.28;
      }
    },

    _findLedgeAndBallNearPoint(clientX, clientY) {
      let bestLedge = null;
      let bestDist = LEDGE_HIT_BAND + 1;
      let grabbedBallIdx = -1;

      // 1. First check direct touch on any existing resting snowball (even tall 24px snowballs!)
      for (const ledge of this._visibleLedges.values()) {
        const balls = ledge.state.restingBalls;
        for (let i = balls.length - 1; i >= 0; i--) {
          const b = balls[i];
          const bx = ledge.left + b.relX;
          const by = ledge.top - b.r * 0.85;
          const d = Math.hypot(clientX - bx, clientY - by);
          if (d <= Math.max(b.r + 14, 24)) {
            return { ledge, grabbedBallIdx: i };
          }
        }
      }

      // 2. Otherwise check within ±22px vertical band of any visible ledge top edge
      for (const ledge of this._visibleLedges.values()) {
        if (clientX < ledge.left - 16 || clientX > ledge.right + 16) continue;
        const dist = Math.abs(clientY - ledge.top);
        if (dist <= LEDGE_HIT_BAND && dist < bestDist) {
          bestLedge = ledge;
          bestDist = dist;
        }
      }
      return bestLedge ? { ledge: bestLedge, grabbedBallIdx } : null;
    },

    /**
     * Merge any overlapping resting snowballs on a ledge into a single larger ball.
     */
    _mergeRestingBallsOnState(state, width) {
      const balls = state.restingBalls;
      if (!balls || balls.length < 2) return;
      let mergedAny = true;
      while (mergedAny) {
        mergedAny = false;
        for (let i = 0; i < balls.length && !mergedAny; i++) {
          for (let j = i + 1; j < balls.length; j++) {
            const a = balls[i];
            const b = balls[j];
            if (Math.abs(a.relX - b.relX) <= (a.r + b.r) * 0.88) {
              const wA = a.r * a.r;
              const wB = b.r * b.r;
              const newR = Math.min(MAX_BALL_R, Math.sqrt(wA + wB));
              const newRelX = (a.relX * wA + b.relX * wB) / Math.max(1, wA + wB);
              a.r = newR;
              a.relX = Math.max(2, Math.min((width || state.lastWidth || 200) - 2, newRelX));
              balls.splice(j, 1);
              mergedAny = true;
              break;
            }
          }
        }
      }
    },

    /**
     * Park an active snowball onto its ledge's persistent `restingBalls` list (never disappears!).
     */
    _parkBallOnLedge(ball) {
      if (!ball) return;
      const ledge = this._visibleLedges.get(ball.ledgeId);
      const state = ledge ? ledge.state : ledgeStateMap.get(ball.ledgeId);
      if (!state) return;

      const width = ledge ? ledge.width : (state.lastWidth || 200);
      const relX = ledge
        ? Math.max(2, Math.min(width - 2, ball.x - ledge.left))
        : Math.max(2, Math.min(width - 2, width * 0.5));

      state.restingBalls.push({
        relX,
        r: Math.max(3.2, Math.min(MAX_BALL_R, ball.r)),
        angle: ball.angle || 0
      });
      this._mergeRestingBallsOnState(state, width);
    },

    /**
     * Launch snowball into gravity-driven slow fall ONLY when pushed past left/right edge!
     */
    _releaseActiveBall(rawVx, edgeDir) {
      const ball = this._activeBall;
      if (!ball) return;
      this._activeBall = null;

      let vx = Math.max(-2.6, Math.min(2.6, (Number.isFinite(rawVx) ? rawVx : ball.vx) * 0.45));
      if (edgeDir < 0 && vx > -0.65) vx = -0.65;
      if (edgeDir > 0 && vx < 0.65) vx = 0.65;

      this._fallingBalls.push({
        x: ball.x,
        y: ball.y,
        r: ball.r,
        vx,
        vy: -0.45, // Gentle little roll-off hop before soft gravity
        angle: ball.angle || 0
      });
    },

    _spawnBurst(x, y, ballRadius) {
      const count = 8 + Math.floor(Math.random() * 5); // 8 .. 12 sparks
      for (let i = 0; i < count; i++) {
        const spreadAngle = -Math.PI + (Math.PI * (i + 0.5)) / count + (Math.random() - 0.5) * 0.35;
        const speed = 1.3 + Math.random() * (1.9 + ballRadius * 0.1);
        this._bursts.push({
          x: x + (Math.random() - 0.5) * ballRadius * 0.7,
          y: y - 2,
          r: 1.4 + Math.random() * 2.2,
          vx: Math.cos(spreadAngle) * speed,
          vy: Math.sin(spreadAngle) * speed - 0.5,
          lifeMs: BURST_LIFE_MS,
          maxLifeMs: BURST_LIFE_MS,
          alpha: 0.75 + Math.random() * 0.25
        });
      }
      try {
        window.UISound?.snowDrop?.();
      } catch (e) {}
    },

    _bindEvents() {
      if (this._bound) return;
      this._bound = true;

      let resizeTimer = null;
      const onResize = () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          this._resizeCanvas();
          if (this.isEnabled()) this.refreshLedges();
        }, 120);
      };
      window.addEventListener('resize', onResize, { passive: true });
      window.addEventListener('orientationchange', onResize, { passive: true });

      document.addEventListener('visibilitychange', () => {
        this._pausedHidden = Boolean(document.hidden);
        if (document.hidden) {
          this._stopLoop();
        } else if (this.isEnabled()) {
          this._lastFrameTs = performance.now();
          this.refreshLedges();
          this._startLoop();
        }
      });

      // Non-blocking passive pointer listeners (ZERO scroll blocking or tap blocking!)
      document.addEventListener('pointerdown', (ev) => {
        if (!this.isEnabled() || ev.isPrimary === false) return;
        if (document.querySelector('.modal-overlay.show')) return;
        this._syncVisibleLedgesPerFrame();
        const hit = this._findLedgeAndBallNearPoint(ev.clientX, ev.clientY);
        if (!hit) return;

        this._drag = {
          pointerId: ev.pointerId,
          ledgeId: hit.ledge.id,
          startX: ev.clientX,
          startY: ev.clientY,
          lastX: ev.clientX,
          lastY: ev.clientY,
          active: false,
          vx: 0,
          grabbedBallIdx: hit.grabbedBallIdx
        };
      }, { passive: true });

      document.addEventListener('pointermove', (ev) => {
        if (!this._drag || ev.pointerId !== this._drag.pointerId) return;
        if (!this.isEnabled()) {
          this._drag = null;
          this._activeBall = null;
          return;
        }

        const ledge = this._visibleLedges.get(this._drag.ledgeId);
        if (!ledge) {
          if (this._activeBall) {
            this._parkBallOnLedge(this._activeBall);
            this._activeBall = null;
          }
          this._drag = null;
          return;
        }

        const totalDx = ev.clientX - this._drag.startX;
        const totalDy = ev.clientY - this._drag.startY;
        const stepX = ev.clientX - this._drag.lastX;

        if (!this._drag.active) {
          const grabbedExisting = this._drag.grabbedBallIdx >= 0;
          // Vertical scroll -> yield immediately without interfering!
          const isVerticalScroll = grabbedExisting
            ? (Math.abs(totalDy) > 18 && Math.abs(totalDy) > Math.abs(totalDx) * 1.4)
            : (Math.abs(totalDy) > 10 && Math.abs(totalDy) >= Math.abs(totalDx));
          if (isVerticalScroll) {
            this._drag = null;
            return;
          }
          // Horizontal sweep along ledge -> lift existing resting ball OR start new ball!
          const horizReady = grabbedExisting
            ? (Math.abs(totalDx) >= 5)
            : (Math.abs(totalDx) >= 6 && Math.abs(totalDx) > Math.abs(totalDy));
          if (horizReady) {
            this._drag.active = true;
            const balls = ledge.state.restingBalls;
            if (this._drag.grabbedBallIdx >= 0 && this._drag.grabbedBallIdx < balls.length) {
              const grabbed = balls.splice(this._drag.grabbedBallIdx, 1)[0];
              this._activeBall = {
                ledgeId: ledge.id,
                x: ev.clientX,
                y: ledge.top - grabbed.r * 0.85,
                r: grabbed.r,
                mass: ballRadiusToMass(grabbed.r),
                vx: 0,
                angle: grabbed.angle || 0
              };
            } else {
              this._activeBall = {
                ledgeId: ledge.id,
                x: ev.clientX,
                y: ledge.top - 4,
                r: 3.2,
                mass: ballRadiusToMass(3.2),
                vx: 0,
                angle: 0
              };
            }
          } else {
            return;
          }
        }

        if (this._activeBall && Math.abs(stepX) > 0.15) {
          const prevX = this._drag.lastX;
          const currX = ev.clientX;
          const xMin = Math.min(prevX, currX);
          const xMax = Math.max(prevX, currX);
          const bins = ledge.state.bins;

          // 1. Scoop snow bins along swept path
          const bStart = Math.max(0, Math.floor((xMin - ledge.left) / BIN_SIZE));
          const bEnd = Math.min(bins.length - 1, Math.floor((xMax - ledge.left) / BIN_SIZE));
          let scooped = 0;
          for (let b = bStart; b <= bEnd; b++) {
            const h = bins[b];
            if (h > 0.05) {
              const take = h * 0.94;
              bins[b] = Math.max(0, h - take);
              scooped += take;
            }
          }

          if (scooped > 0) {
            this._activeBall.mass += scooped * 0.92;
            const grownR = Math.min(MAX_BALL_R, 3.0 + Math.sqrt(this._activeBall.mass) * 1.15);
            if (grownR > this._activeBall.r) {
              this._activeBall.r = grownR;
            }
          }

          this._activeBall.x = currX;
          this._activeBall.y = ledge.top - this._activeBall.r * 0.85;
          this._activeBall.vx = this._activeBall.vx * 0.55 + stepX * 0.45;
          this._activeBall.angle += stepX / Math.max(4, this._activeBall.r);
          this._drag.vx = this._activeBall.vx;

          // 2. Merge with any resting snowballs touched along this ledge!
          const rest = ledge.state.restingBalls;
          for (let i = rest.length - 1; i >= 0; i--) {
            const other = rest[i];
            const otherX = ledge.left + other.relX;
            const crossed = (otherX >= xMin - other.r && otherX <= xMax + other.r);
            const touching = Math.abs(this._activeBall.x - otherX) <= (this._activeBall.r + other.r) * 0.92;
            if (crossed || touching) {
              const mergedR = Math.min(
                MAX_BALL_R,
                Math.sqrt(this._activeBall.r * this._activeBall.r + other.r * other.r)
              );
              this._activeBall.r = mergedR;
              this._activeBall.mass = ballRadiusToMass(mergedR);
              this._activeBall.y = ledge.top - mergedR * 0.85;
              rest.splice(i, 1);
            }
          }

          // 3. Drop ONLY when pushed past left or right edge of the ledge!
          if (currX < ledge.left - 2) {
            this._releaseActiveBall(this._activeBall.vx, -1);
            this._drag = null;
            return;
          }
          if (currX > ledge.right + 2) {
            this._releaseActiveBall(this._activeBall.vx, 1);
            this._drag = null;
            return;
          }
        }

        this._drag.lastX = ev.clientX;
        this._drag.lastY = ev.clientY;
      }, { passive: true });

      const finishPointer = (ev) => {
        if (!this._drag || ev.pointerId !== this._drag.pointerId) return;
        const ball = this._activeBall;
        const vx = this._drag.vx || 0;
        this._drag = null;

        if (ball) {
          const ledge = this._visibleLedges.get(ball.ledgeId);
          if (ledge && ball.x < ledge.left - 2) {
            this._releaseActiveBall(vx, -1);
          } else if (ledge && ball.x > ledge.right + 2) {
            this._releaseActiveBall(vx, 1);
          } else {
            // Stay right on the ledge in persistent `restingBalls` (never disappears!)
            this._activeBall = null;
            this._parkBallOnLedge(ball);
          }
        }
      };

      document.addEventListener('pointerup', finishPointer, { passive: true });
      document.addEventListener('pointercancel', finishPointer, { passive: true });
    },

    _update(dtMs, dtScale) {
      const vw = this._vw || 390;
      const vh = this._vh || 720;
      this._frameCount++;

      // 1. Update falling snowflakes & accumulate on visible ledges
      for (let i = 0; i < this._flakes.length; i++) {
        const f = this._flakes[i];
        const prevY = f.y;
        f.phase += f.freq * dtScale;
        f.x += (f.vx + Math.sin(f.phase) * f.amp) * dtScale;
        f.y += f.vy * dtScale;

        if (f.x < -8) f.x = vw + 6;
        else if (f.x > vw + 8) f.x = -6;

        let landed = false;
        if (f.y > 54 && f.y < vh) {
          for (const ledge of this._visibleLedges.values()) {
            if (f.x >= ledge.left && f.x <= ledge.right && prevY <= ledge.top + 2 && f.y >= ledge.top - 1) {
              this._addSnowToLedge(ledge, f.x, f.r);
              landed = true;
              break;
            }
          }
        }

        if (landed || f.y > vh + 8) {
          f.x = Math.random() * vw;
          f.y = -6 - Math.random() * 28;
        }
      }

      // 2. Gradual natural snow refill on cleared spots (+0.012 px/frame, max 11px)
      const activeDragLedgeId = this._activeBall ? this._activeBall.ledgeId : null;
      const activeDragX = this._activeBall ? this._activeBall.x : -9999;
      const doSmooth = (this._frameCount % 6) === 0;

      for (const ledge of this._visibleLedges.values()) {
        const bins = ledge.state.bins;
        const len = bins.length;
        for (let b = 0; b < len; b++) {
          const edgeCap = (b === 0 || b === len - 1) ? NATURAL_FILL_MAX * 0.45 : NATURAL_FILL_MAX;
          if (bins[b] < edgeCap) {
            if (ledge.id === activeDragLedgeId) {
              const bx = ledge.left + (b + 0.5) * BIN_SIZE;
              if (Math.abs(bx - activeDragX) < 16) continue;
            }
            bins[b] = Math.min(edgeCap, bins[b] + NATURAL_FILL_RATE * dtScale);
          }
        }
        // Subtle organic slope smoothing every few frames
        if (doSmooth && len >= 3) {
          for (let b = 1; b < len - 1; b++) {
            const avg = (bins[b - 1] + bins[b] * 2 + bins[b + 1]) * 0.25;
            bins[b] = bins[b] * 0.92 + avg * 0.08;
          }
        }
      }

      // 3. Soft, graceful gravity-falling snowballs (vy += 0.14, maxVy = 4.2, vx *= 0.985)
      const dragPow = Math.pow(AIR_DRAG, dtScale);
      for (let i = this._fallingBalls.length - 1; i >= 0; i--) {
        const b = this._fallingBalls[i];
        b.vy = Math.min(MAX_VY, b.vy + GRAVITY * dtScale);
        b.vx *= dragPow;
        b.x += b.vx * dtScale;
        b.y += b.vy * dtScale;
        b.angle += (b.vx * 0.045 + 0.025) * dtScale;

        if (b.y + b.r >= vh - 2) {
          this._spawnBurst(b.x, vh - 2, b.r);
          this._fallingBalls.splice(i, 1);
        } else if (b.x < -50 || b.x > vw + 50) {
          this._fallingBalls.splice(i, 1);
        }
      }

      // 4. Bottom spark bursts (550ms gentle fade)
      for (let i = this._bursts.length - 1; i >= 0; i--) {
        const p = this._bursts[i];
        p.lifeMs -= dtMs;
        if (p.lifeMs <= 0) {
          this._bursts.splice(i, 1);
          continue;
        }
        p.vy += 0.11 * dtScale;
        p.x += p.vx * dtScale;
        p.y += p.vy * dtScale;
      }
    },

    _drawSnowball(ctx, x, y, r, angle) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle || 0);

      // Soft 3D spherical snow gradient (pure GPU-fast 2D fill)
      const grad = ctx.createRadialGradient(-r * 0.3, -r * 0.32, r * 0.12, 0, 0, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.68, '#eaf5ff');
      grad.addColorStop(1, 'rgba(186, 224, 255, 0.94)');

      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();

      // Subtle highlight + rolling texture specks
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.beginPath();
      ctx.arc(-r * 0.28, -r * 0.28, Math.max(1, r * 0.22), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(165, 208, 245, 0.55)';
      ctx.beginPath();
      ctx.arc(r * 0.25, r * 0.22, Math.max(0.9, r * 0.16), 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    },

    _drawLedgeDrift(ctx, ledge) {
      const bins = ledge.state.bins;
      const len = bins.length;
      if (len < 2) return;

      let i = 0;
      while (i < len) {
        while (i < len && bins[i] < 0.25) i++;
        if (i >= len) break;
        const segStart = i;
        while (i < len && bins[i] >= 0.25) i++;
        const segEnd = i - 1;

        const pts = [];
        const startX = ledge.left + Math.max(0, segStart - 0.5) * BIN_SIZE;
        pts.push({ x: startX, y: ledge.top + 1 });

        for (let k = segStart; k <= segEnd; k++) {
          const px = ledge.left + (k + 0.5) * BIN_SIZE;
          const py = ledge.top - Math.min(MAX_DRIFT_PX, bins[k]);
          pts.push({ x: px, y: py });
        }

        const endX = Math.min(ledge.right, ledge.left + (segEnd + 1.5) * BIN_SIZE);
        pts.push({ x: endX, y: ledge.top + 1 });

        if (pts.length < 3) continue;

        ctx.beginPath();
        ctx.moveTo(pts[0].x, ledge.top + 1.5);
        for (let p = 1; p < pts.length - 1; p++) {
          const xc = (pts[p].x + pts[p + 1].x) * 0.5;
          const yc = (pts[p].y + pts[p + 1].y) * 0.5;
          ctx.quadraticCurveTo(pts[p].x, pts[p].y, xc, yc);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x, ledge.top + 1.5);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, ledge.top - MAX_DRIFT_PX, 0, ledge.top + 2);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.55, 'rgba(238, 248, 255, 0.95)');
        grad.addColorStop(1, 'rgba(220, 238, 255, 0.85)');
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(pts[0].x, ledge.top + 0.5);
        for (let p = 1; p < pts.length - 1; p++) {
          const xc = (pts[p].x + pts[p + 1].x) * 0.5;
          const yc = (pts[p].y + pts[p + 1].y) * 0.5;
          ctx.quadraticCurveTo(pts[p].x, pts[p].y, xc, yc);
        }
        ctx.lineTo(last.x, ledge.top + 0.5);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    },

    _draw() {
      const ctx = this._ctx;
      if (!ctx) return;
      ctx.clearRect(0, 0, this._vw, this._vh);

      // 1. Falling snowflakes
      for (let i = 0; i < this._flakes.length; i++) {
        const f = this._flakes[i];
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(240, 249, 255, ${f.alpha.toFixed(2)})`;
        ctx.fill();
      }

      // 2. Scroll-locked snowdrifts + resting snowballs on every visible ledge
      for (const ledge of this._visibleLedges.values()) {
        this._drawLedgeDrift(ctx, ledge);
        const resting = ledge.state.restingBalls;
        for (let j = 0; j < resting.length; j++) {
          const rb = resting[j];
          this._drawSnowball(ctx, ledge.left + rb.relX, ledge.top - rb.r * 0.85, rb.r, rb.angle);
        }
      }

      // 3. Active finger-swept snowball
      if (this._activeBall) {
        const ab = this._activeBall;
        this._drawSnowball(ctx, ab.x, ab.y, ab.r, ab.angle);
      }

      // 4. Falling snowballs under soft gravity
      for (let i = 0; i < this._fallingBalls.length; i++) {
        const fb = this._fallingBalls[i];
        this._drawSnowball(ctx, fb.x, fb.y, fb.r, fb.angle);
      }

      // 5. Snow spark bursts at bottom of screen
      for (let i = 0; i < this._bursts.length; i++) {
        const p = this._bursts[i];
        const ratio = Math.max(0, p.lifeMs / p.maxLifeMs);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * (0.45 + 0.55 * ratio), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(245, 251, 255, ${(p.alpha * ratio).toFixed(2)})`;
        ctx.fill();
      }
    }
  };

  window.WinterSnow = WinterSnow;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => WinterSnow.init());
  } else {
    WinterSnow.init();
  }
})();
