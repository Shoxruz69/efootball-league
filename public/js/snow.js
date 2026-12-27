/**
 * eFootball Superliga — Ultra-Light 60fps Interactive Winter Snow (`window.WinterSnow`)
 * - Native GPU-anchored `.card-snow-cap` SVG caps inside scrollable cards (0% scroll flicker)
 * - Single fixed <canvas id="winterSnowCanvas"> ONLY for falling flakes + fixed `#bottomNav` ledge
 * - Pre-rendered offscreen sprites (`16x16` flakeSprite + `64x64` ballSprite) — zero per-frame gradients
 * - Auto low-end phone optimization (`dpr = 1`, `22-26` flakes) + Auto Frame-Budget Guard (`>26ms` -> 18)
 * - ZERO getBoundingClientRect() inside requestAnimationFrame (zero layout thrashing)
 * - Reliable touchstart/touchmove({passive:false})/touchend + desktop mouse drag with `dragLocked`
 * - Rolling, inertia (`0.92^dt`), snowball merging (`sqrt(r1^2 + r2^2)`, max 26px),
 *   edge-only soft gravity (`vy += 0.14*dt`, `maxVy = 4.2`, `vx *= 0.985^dt`), 8-spark burst & `UISound.snowDrop()`
 */
(function () {
  const STORAGE_KEY = 'ef_winter_snow';
  const BIN_SIZE = 6;
  const MAX_DRIFT_PX = 13;
  const NATURAL_FILL_MAX = 11;
  const NATURAL_FILL_RATE = 0.012;
  const MAX_BALL_R = 26;
  const GRAVITY = 0.14;
  const MAX_VY = 4.2;
  const AIR_DRAG = 0.985;
  const ROLL_FRICTION = 0.92;
  const BURST_LIFE_MS = 550;
  const BURST_POOL_SIZE = 48;

  // Crisp vector snow cap SVG injected inside scrollable cards (0% scroll jitter, zero duplicate <defs> IDs)
  const CARD_SNOW_CAP_SVG =
    '<svg viewBox="0 0 240 12" preserveAspectRatio="none" aria-hidden="true">' +
    '<path d="M0,12 C12,4 28,2 48,5 C68,8 84,1 108,4 C132,7 152,1 178,4 C202,7 222,3 240,12 Z" fill="#e6f4ff" fill-opacity="0.92"/>' +
    '<path d="M2,10.5 C14,3.5 29,2 48,4.6 C68,7.4 84,1.2 108,3.8 C132,6.5 152,1.2 178,3.8 C202,6.5 221,3 238,10.5 L238,11.6 C220,6.5 200,8.5 178,6.4 C152,4.4 132,8.8 108,6.2 C84,4.2 68,9.2 48,7 C29,4.8 14,6.4 2,11.6 Z" fill="#ffffff" fill-opacity="0.98"/>' +
    '</svg>';

  // Low-end device detection (<= 4 CPU cores OR <= 4 GB RAM)
  const isLowEnd = Boolean(
    (typeof navigator !== 'undefined' && navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) ||
    (typeof navigator !== 'undefined' && navigator.deviceMemory && navigator.deviceMemory <= 4)
  );

  // Persistent `#bottomNav` snowdrift & resting snowballs across ALL tabs (Jadval <-> O'yinlar <-> Profil <-> Admin)
  const navState = {
    bins: new Float32Array(0),
    restingBalls: [], // [{ x, r, vx, angle }] — x is relative to nav.left!
    lastWidth: 0
  };

  function ballRadiusToMass(r) {
    const base = Math.max(0, r - 3.0) / 1.15;
    return base * base;
  }

  function createFlakeSprite() {
    try {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 16;
      const g = c.getContext('2d');
      if (!g) return null;
      const grad = g.createRadialGradient(8, 8, 1, 8, 8, 7.5);
      grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
      grad.addColorStop(0.55, 'rgba(236, 248, 255, 0.88)');
      grad.addColorStop(1, 'rgba(220, 240, 255, 0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 16, 16);
      return c;
    } catch (e) {
      return null;
    }
  }

  function createBallSprite() {
    try {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const g = c.getContext('2d');
      if (!g) return null;
      const r = 30;
      const grad = g.createRadialGradient(32 - r * 0.3, 32 - r * 0.32, r * 0.12, 32, 32, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.68, '#eaf5ff');
      grad.addColorStop(1, 'rgba(182, 222, 255, 0.96)');

      g.beginPath();
      g.arc(32, 32, r, 0, Math.PI * 2);
      g.fillStyle = grad;
      g.fill();

      // Subtle snow highlights & dimples so rolling rotation is clearly visible
      g.fillStyle = 'rgba(255, 255, 255, 0.9)';
      g.beginPath();
      g.arc(32 - r * 0.3, 32 - r * 0.28, r * 0.22, 0, Math.PI * 2);
      g.fill();

      g.fillStyle = 'rgba(155, 202, 242, 0.55)';
      g.beginPath();
      g.arc(32 + r * 0.28, 32 + r * 0.24, r * 0.16, 0, Math.PI * 2);
      g.fill();

      g.fillStyle = 'rgba(170, 212, 246, 0.42)';
      g.beginPath();
      g.arc(32 - r * 0.14, 32 + r * 0.36, r * 0.12, 0, Math.PI * 2);
      g.fill();
      return c;
    } catch (e) {
      return null;
    }
  }

  const WinterSnow = {
    _canvas: null,
    _ctx: null,
    _flakeSprite: null,
    _ballSprite: null,
    _driftGrad: null,
    _rafId: null,
    _observer: null,
    _capTimer: null,
    _initialized: false,
    _bound: false,
    _reducedMotion: false,
    _globalEnabled: true,
    _userEnabled: true,
    _isLowEnd: isLowEnd,
    _vw: 0,
    _vh: 0,
    _dpr: 1,
    _lastTime: 0,
    _frameCount: 0,
    _slowStreak: 0,
    _throttled: false,
    _activeFlakeCount: 0,

    // Cached `#bottomNav` geometry (updated ONLY on init / resize / orientationchange / view change — NEVER inside RAF!)
    _nav: { left: 10, right: 350, top: 680, width: 340, visible: false },

    // Exposed persistent state for diagnostics/QA
    navState,

    // Pre-allocated pools (zero per-frame heap allocations!)
    _flakes: [],
    _activeBall: null, // { x, r, mass, vx, angle } — x is viewport clientX while dragging
    _fallingBalls: [], // [{ x, y, r, vx, vy, angle }]
    _burstPool: [],    // Fixed-size pool of 48 spark objects
    _burstCursor: 0,

    // Unified Touch + Mouse drag controller
    _drag: null, // { mode: 'touch'|'mouse', touchId, startX, startY, lastX, lastY, locked, vx, grabbedIdx }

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
      let activeBursts = 0;
      for (let i = 0; i < this._burstPool.length; i++) {
        if (this._burstPool[i].active) activeBursts++;
      }
      return {
        enabled: this.isEnabled(),
        globalEnabled: this._globalEnabled,
        userEnabled: this._userEnabled,
        reducedMotion: this._reducedMotion,
        isLowEnd: this._isLowEnd,
        dpr: this._dpr,
        throttled: this._throttled,
        running: Boolean(this._rafId),
        flakeCount: this._activeFlakeCount,
        navVisible: this._nav.visible,
        restingBallCount: navState.restingBalls.length,
        hasActiveBall: Boolean(this._activeBall),
        fallingCount: this._fallingBalls.length,
        burstCount: activeBursts
      };
    },

    init() {
      if (this._initialized) return;
      this._initialized = true;

      this._userEnabled = this.isUserEnabled();
      this._detectReducedMotion();
      this._initBurstPool();
      this._flakeSprite = createFlakeSprite();
      this._ballSprite = createBallSprite();
      this._ensureCanvas();
      this._resizeCanvas();
      this._seedFlakes();
      this._measureBottomNav();
      this._syncCardSnowCaps();
      this._syncBodySnowClass();
      this._bindEvents();
      this._bindDomObserver();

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
     * Called on view/tab changes (`App.navigateTo`, `openPaymentGate`):
     * - Preserves `#bottomNav` `bins` & `restingBalls` 100% intact across ALL views!
     * - Re-checks `#bottomNav` visibility (e.g. hidden in Admin Panel) & injects `.card-snow-cap` on newly mounted cards.
     */
    onViewChange() {
      if (this._activeBall) {
        this._parkActiveBall(this._activeBall, 0);
        this._activeBall = null;
      }
      this._drag = null;
      this._measureBottomNav();
      this._syncCardSnowCaps();
      clearTimeout(this._capTimer);
      this._capTimer = setTimeout(() => {
        this._measureBottomNav();
        this._syncCardSnowCaps();
      }, 140);
    },

    refreshLedges() {
      this._measureBottomNav();
      this._syncCardSnowCaps();
    },

    _syncBodySnowClass() {
      try {
        if (document.body && document.body.classList) {
          document.body.classList.toggle('snow-off', !this.isEnabled());
        }
      } catch (e) {}
    },

    /**
     * Inject ultra-light native GPU `.card-snow-cap` inside ChL, Challenge, Hall of Champions, VIP, Premiere cards.
     * Moves 1:1 with native compositor scrolling (0% flicker, 0% JS scroll cost!).
     */
    _syncCardSnowCaps() {
      try {
        const cards = document.querySelectorAll('[data-snow-ledge], .cup-banner-card, .hoc-entry-banner, .vip-profile-card, #pgPremiereCountdownCard');
        for (let i = 0; i < cards.length; i++) {
          const card = cards[i];
          if (!card || card.querySelector(':scope > .card-snow-cap')) continue;
          const cap = document.createElement('span');
          cap.className = 'card-snow-cap';
          cap.setAttribute('aria-hidden', 'true');
          cap.innerHTML = CARD_SNOW_CAP_SVG;
          card.appendChild(cap);
        }
      } catch (e) {}
    },

    _bindDomObserver() {
      if (this._observer || typeof MutationObserver === 'undefined') return;
      try {
        const root = document.getElementById('mainContent') || document.body;
        if (!root) return;
        let scheduled = false;
        this._observer = new MutationObserver(() => {
          if (scheduled) return;
          scheduled = true;
          setTimeout(() => {
            scheduled = false;
            this._syncCardSnowCaps();
          }, 80);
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

    _initBurstPool() {
      this._burstPool = [];
      for (let i = 0; i < BURST_POOL_SIZE; i++) {
        this._burstPool.push({ active: false, x: 0, y: 0, r: 2, vx: 0, vy: 0, lifeMs: 0, alpha: 1 });
      }
      this._burstCursor = 0;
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
      // Low-end phone cap: dpr = 1; mid/high-end: max 1.5
      const dpr = this._isLowEnd ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);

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
      if (this._throttled) return 18;
      if (this._isLowEnd) {
        const w = this._vw || window.innerWidth || 360;
        return Math.max(22, Math.min(26, Math.round(w / 16)));
      }
      const w = this._vw || window.innerWidth || 390;
      return Math.max(36, Math.min(44, Math.round(w / 10)));
    },

    _createFlake(randomY) {
      const vw = this._vw || window.innerWidth || 390;
      const vh = this._vh || window.innerHeight || 720;
      const r = 1.4 + Math.random() * 2.2;
      return {
        x: Math.random() * vw,
        y: randomY ? Math.random() * vh : (-8 - Math.random() * 44),
        r,
        vy: 0.45 + Math.random() * 0.85,
        vx: (Math.random() - 0.45) * 0.34,
        phase: Math.random() * 6.283,
        freq: 0.012 + Math.random() * 0.018,
        amp: 0.16 + Math.random() * 0.34,
        alpha: 0.38 + Math.random() * 0.48
      };
    },

    _seedFlakes(preserveExisting) {
      const target = this._targetFlakeCount();
      if (!preserveExisting || this._flakes.length === 0) {
        this._flakes = [];
        for (let i = 0; i < target; i++) {
          this._flakes.push(this._createFlake(true));
        }
      } else {
        while (this._flakes.length < target) {
          this._flakes.push(this._createFlake(true));
        }
      }
      this._activeFlakeCount = Math.min(target, this._flakes.length);
    },

    /**
     * Measure `#bottomNav` ONCE on init / resize / orientationchange / viewChange.
     * NEVER called inside `requestAnimationFrame`!
     */
    _measureBottomNav() {
      const nav = document.getElementById('bottomNav');
      const vw = this._vw || window.innerWidth || 390;
      const vh = this._vh || window.innerHeight || 720;

      if (!nav) {
        this._nav.visible = false;
        return;
      }

      const style = window.getComputedStyle ? window.getComputedStyle(nav) : nav.style;
      if (style && (style.display === 'none' || style.visibility === 'hidden')) {
        this._nav.visible = false;
        return;
      }

      const rect = nav.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 16 || rect.top < 54 || rect.top > vh) {
        this._nav.visible = false;
        return;
      }

      const left = Math.max(4, Math.round(rect.left + 10));
      const right = Math.min(vw - 4, Math.round(rect.right - 10));
      const width = Math.max(40, right - left);
      const top = Math.round(rect.top);

      this._nav.left = left;
      this._nav.right = right;
      this._nav.top = top;
      this._nav.width = width;
      this._nav.visible = true;

      // Rebuild cached snowdrift gradient once whenever nav.top changes
      if (this._ctx) {
        const g = this._ctx.createLinearGradient(0, top - MAX_DRIFT_PX, 0, top + 2);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.55, 'rgba(238, 248, 255, 0.95)');
        g.addColorStop(1, 'rgba(220, 238, 255, 0.85)');
        this._driftGrad = g;
      }

      // Initialize or smoothly resample persistent `#bottomNav` bins
      const binCount = Math.max(4, Math.ceil(width / BIN_SIZE));
      if (navState.bins.length === 0) {
        const bins = new Float32Array(binCount);
        const phaseA = Math.random() * 6.283;
        for (let i = 0; i < binCount; i++) {
          const t = i / Math.max(1, binCount - 1);
          const edgeFade = Math.sin(t * Math.PI);
          const wave = 0.55 + 0.45 * Math.sin(t * 7.5 + phaseA);
          bins[i] = Math.min(NATURAL_FILL_MAX, (2.6 + 2.6 * wave) * Math.pow(edgeFade, 0.45));
        }
        navState.bins = bins;
        navState.lastWidth = width;
      } else if (Math.abs(navState.bins.length - binCount) > 2) {
        const nextBins = new Float32Array(binCount);
        const oldLen = navState.bins.length;
        const oldW = Math.max(1, navState.lastWidth || (oldLen * BIN_SIZE));
        for (let i = 0; i < binCount; i++) {
          const srcIdx = Math.min(oldLen - 1, Math.floor((i / binCount) * oldLen));
          nextBins[i] = navState.bins[srcIdx];
        }
        navState.bins = nextBins;
        const ratio = width / oldW;
        for (let j = 0; j < navState.restingBalls.length; j++) {
          const rb = navState.restingBalls[j];
          rb.x = Math.max(2, Math.min(width - 2, rb.x * ratio));
        }
        navState.lastWidth = width;
      } else {
        navState.lastWidth = width;
      }
    },

    _syncRunState() {
      this._syncBodySnowClass();
      if (this.isEnabled() && !document.hidden) {
        this._ensureCanvas();
        this._resizeCanvas();
        if (this._flakes.length === 0) this._seedFlakes(false);
        this._measureBottomNav();
        this._syncCardSnowCaps();
        this._startLoop();
      } else {
        this._stopLoop();
        if (this._activeBall) {
          this._parkActiveBall(this._activeBall, 0);
          this._activeBall = null;
        }
        this._fallingBalls.length = 0;
        for (let i = 0; i < this._burstPool.length; i++) this._burstPool[i].active = false;
        this._drag = null;
        this._clearCanvas();
      }
    },

    _startLoop() {
      if (this._rafId) return;
      this._lastTime = performance.now();
      this._slowStreak = 0;
      const tick = (now) => {
        if (!this.isEnabled() || document.hidden) {
          this._rafId = null;
          if (!this.isEnabled()) this._clearCanvas();
          return;
        }

        const rawDt = now - (this._lastTime || now);
        this._lastTime = now;

        // Auto Frame-Budget Guard: >26ms for 15 consecutive frames -> throttle to 18 flakes!
        if (!this._throttled) {
          if (rawDt > 26 && rawDt < 150) {
            this._slowStreak++;
            if (this._slowStreak >= 15) {
              this._throttled = true;
              this._activeFlakeCount = Math.min(this._activeFlakeCount, 18);
            }
          } else {
            this._slowStreak = 0;
          }
        }

        const dt = Math.min(Math.max(rawDt / 16.67, 0.25), 2.5);
        const dtMs = Math.min(Math.max(rawDt, 4), 42);

        this._update(dtMs, dt);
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

    _addSnowToNav(hitX, flakeR) {
      const bins = navState.bins;
      const len = bins.length;
      if (len === 0) return;
      const idx = Math.floor((hitX - this._nav.left) / BIN_SIZE);
      if (idx < 0 || idx >= len) return;

      const weight = 0.36 + flakeR * 0.22;
      const offsets = [-2, -1, 0, 1, 2];
      const factors = [0.25, 0.65, 1.15, 0.65, 0.25];
      for (let s = 0; s < 5; s++) {
        const k = idx + offsets[s];
        if (k >= 0 && k < len) {
          const cap = (k === 0 || k === len - 1) ? MAX_DRIFT_PX * 0.45 : MAX_DRIFT_PX;
          const nextVal = bins[k] + weight * factors[s];
          bins[k] = nextVal > cap ? cap : nextVal;
        }
      }
    },

    _scoopBinsRange(xMinViewport, xMaxViewport) {
      const bins = navState.bins;
      const len = bins.length;
      if (len === 0) return 0;
      const bStart = Math.max(0, Math.floor((xMinViewport - this._nav.left) / BIN_SIZE));
      const bEnd = Math.min(len - 1, Math.floor((xMaxViewport - this._nav.left) / BIN_SIZE));
      let scooped = 0;
      for (let b = bStart; b <= bEnd; b++) {
        const h = bins[b];
        if (h > 0.05) {
          const take = h * 0.94;
          bins[b] = h - take;
          scooped += take;
        }
      }
      return scooped;
    },

    /**
     * Check if touch/click point is inside `#bottomNav` grab zone (`-36px` above to `+12px` below nav.top)
     * OR within `r + 22px` of any resting snowball on `#bottomNav`.
     */
    _hitTestNavGrab(clientX, clientY) {
      if (!this._nav.visible) return null;
      const nav = this._nav;
      const balls = navState.restingBalls;

      // 1. Direct touch on any resting snowball (generous r + 22px radius)
      for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i];
        const bx = nav.left + b.x;
        const by = nav.top - b.r * 0.85;
        const dx = clientX - bx;
        const dy = clientY - by;
        const hitR = b.r + 22;
        if (dx * dx + dy * dy <= hitR * hitR) {
          return { grabbedIdx: i };
        }
      }

      // 2. `#bottomNav` top snow lip (-36px above to +12px below nav.top)
      if (
        clientX >= nav.left - 14 &&
        clientX <= nav.right + 14 &&
        clientY >= nav.top - 36 &&
        clientY <= nav.top + 12
      ) {
        return { grabbedIdx: -1 };
      }

      return null;
    },

    /**
     * Merge any overlapping resting snowballs on `#bottomNav` into one bigger snowball (`max 26px`).
     */
    _mergeRestingBalls() {
      const balls = navState.restingBalls;
      if (balls.length < 2) return;
      const width = this._nav.width || navState.lastWidth || 300;
      let merged = true;
      while (merged) {
        merged = false;
        for (let i = 0; i < balls.length && !merged; i++) {
          for (let j = i + 1; j < balls.length; j++) {
            const a = balls[i];
            const b = balls[j];
            if (Math.abs(a.x - b.x) < a.r + b.r * 0.85) {
              const wA = a.r * a.r;
              const wB = b.r * b.r;
              const totalW = Math.max(1, wA + wB);
              a.r = Math.min(MAX_BALL_R, Math.sqrt(wA + wB));
              a.x = Math.max(0, Math.min(width, (a.x * wA + b.x * wB) / totalW));
              a.vx = (a.vx * wA + b.vx * wB) / totalW;
              balls.splice(j, 1);
              merged = true;
              break;
            }
          }
        }
      }
    },

    _parkActiveBall(ball, releaseVx) {
      if (!ball) return;
      const width = this._nav.width || navState.lastWidth || 300;
      const relX = Math.max(0, Math.min(width, ball.x - this._nav.left));
      const safeVx = Math.max(-7, Math.min(7, Number.isFinite(releaseVx) ? releaseVx : 0));
      navState.restingBalls.push({
        x: relX,
        r: Math.max(3.2, Math.min(MAX_BALL_R, ball.r)),
        vx: Math.abs(safeVx) > 0.25 ? safeVx : 0,
        angle: ball.angle || 0
      });
      this._mergeRestingBalls();
    },

    _launchFallingBall(viewportX, r, rawVx, angle, edgeDir) {
      let vx = Math.max(-1.4, Math.min(1.4, (Number.isFinite(rawVx) ? rawVx : 0) * 0.3));
      if (edgeDir < 0 && vx > -0.45) vx = -0.45;
      if (edgeDir > 0 && vx < 0.45) vx = 0.45;
      const vw = this._vw || window.innerWidth || 390;
      const startX = Math.max(Math.min(r, 14), Math.min(vw - Math.min(r, 14), viewportX));
      this._fallingBalls.push({
        x: startX,
        y: this._nav.top - r * 0.85,
        r,
        vx,
        vy: -0.35,
        angle: angle || 0
      });
    },

    _spawnBurst(x, y, ballR) {
      const count = 8; // Clean 8-spark burst using pre-allocated ring pool (zero GC!)
      const pool = this._burstPool;
      const len = pool.length;
      for (let i = 0; i < count; i++) {
        const p = pool[this._burstCursor];
        this._burstCursor = (this._burstCursor + 1) % len;
        const ang = -Math.PI + (Math.PI * (i + 0.5)) / count + (Math.random() - 0.5) * 0.3;
        const spd = 1.2 + Math.random() * (1.8 + ballR * 0.08);
        p.active = true;
        p.x = x + (Math.random() - 0.5) * ballR * 0.6;
        p.y = y - 2;
        p.r = 1.5 + Math.random() * 1.9;
        p.vx = Math.cos(ang) * spd;
        p.vy = Math.sin(ang) * spd - 0.45;
        p.lifeMs = BURST_LIFE_MS;
        p.alpha = 0.75 + Math.random() * 0.25;
      }
      try {
        window.UISound?.snowDrop?.();
      } catch (e) {}
    },

    _beginDrag(mode, touchId, clientX, clientY) {
      if (!this.isEnabled() || !this._nav.visible) return;
      if (document.querySelector('.modal-overlay.show')) return;
      const hit = this._hitTestNavGrab(clientX, clientY);
      if (!hit) return;

      this._drag = {
        mode,
        touchId,
        startX: clientX,
        startY: clientY,
        lastX: clientX,
        lastY: clientY,
        locked: false,
        vx: 0,
        grabbedIdx: hit.grabbedIdx,
        grabbedBallRef: hit.grabbedIdx >= 0 ? navState.restingBalls[hit.grabbedIdx] : null
      };
    },

    _moveDrag(clientX, clientY, rawEvent) {
      const drag = this._drag;
      if (!drag) return;
      if (!this.isEnabled() || !this._nav.visible) {
        if (this._activeBall) {
          this._parkActiveBall(this._activeBall, 0);
          this._activeBall = null;
        }
        this._drag = null;
        return;
      }

      const totalDx = clientX - drag.startX;
      const totalDy = clientY - drag.startY;
      const stepX = clientX - drag.lastX;

      if (!drag.locked) {
        const grabbedBall = drag.grabbedIdx >= 0;
        const absDx = Math.abs(totalDx);
        const absDy = Math.abs(totalDy);

        // First 5px horizontal drag -> lock drag immediately and prevent browser cancellation!
        if (absDx > 5 && (grabbedBall || absDx >= absDy * 0.9)) {
          drag.locked = true;
          if (rawEvent && rawEvent.cancelable) {
            rawEvent.preventDefault();
          }

          const balls = navState.restingBalls;
          let resolvedIdx = -1;
          if (grabbedBall) {
            if (drag.grabbedBallRef) resolvedIdx = balls.indexOf(drag.grabbedBallRef);
            if (resolvedIdx < 0 && drag.grabbedIdx < balls.length) resolvedIdx = drag.grabbedIdx;
          }
          if (resolvedIdx >= 0) {
            const existing = balls.splice(resolvedIdx, 1)[0];
            this._activeBall = {
              x: clientX,
              r: existing.r,
              mass: ballRadiusToMass(existing.r),
              vx: 0,
              angle: existing.angle || 0
            };
          } else {
            this._activeBall = {
              x: clientX,
              r: 3.4,
              mass: ballRadiusToMass(3.4),
              vx: 0,
              angle: 0
            };
          }
        } else if (!grabbedBall && absDy > 10 && absDy > absDx) {
          // Clearly vertical scroll -> yield 100% cleanly
          this._drag = null;
          return;
        } else {
          return;
        }
      } else if (rawEvent && rawEvent.cancelable) {
        // Keep browser from cancelling horizontal thumb drag (prevents pointercancel!)
        rawEvent.preventDefault();
      }

      const ball = this._activeBall;
      if (ball) {
        const prevX = drag.lastX;
        const xMin = prevX < clientX ? prevX : clientX;
        const xMax = prevX > clientX ? prevX : clientX;

        // 1. Scoop snow bins along swept span
        const scooped = this._scoopBinsRange(xMin, xMax);
        if (scooped > 0) {
          ball.mass += scooped * 0.92;
          const grownR = Math.min(MAX_BALL_R, 3.0 + Math.sqrt(ball.mass) * 1.15);
          if (grownR > ball.r) ball.r = grownR;
        }

        // 2. Roll 1:1 with finger/cursor
        ball.x = clientX;
        ball.angle += stepX / Math.max(3, ball.r);
        ball.vx = ball.vx * 0.45 + stepX * 0.55;
        drag.vx = ball.vx;

        // 3. Merge with any resting snowball touched on `#bottomNav`!
        const balls = navState.restingBalls;
        for (let i = balls.length - 1; i >= 0; i--) {
          const other = balls[i];
          const otherX = this._nav.left + other.x;
          const crossed = (otherX >= xMin - other.r && otherX <= xMax + other.r);
          const touching = Math.abs(ball.x - otherX) < (ball.r + other.r * 0.85);
          if (crossed || touching) {
            const mergedR = Math.min(MAX_BALL_R, Math.sqrt(ball.r * ball.r + other.r * other.r));
            ball.r = mergedR;
            ball.mass = ballRadiusToMass(mergedR);
            balls.splice(i, 1);
          }
        }

        // 4. Edge-only fall: left (`x < nav.left`) or right (`x > nav.right`) edge!
        if (clientX < this._nav.left) {
          this._activeBall = null;
          this._drag = null;
          this._launchFallingBall(clientX, ball.r, ball.vx, ball.angle, -1);
          return;
        }
        if (clientX > this._nav.right) {
          this._activeBall = null;
          this._drag = null;
          this._launchFallingBall(clientX, ball.r, ball.vx, ball.angle, 1);
          return;
        }
      }

      drag.lastX = clientX;
      drag.lastY = clientY;
    },

    _endDrag() {
      const drag = this._drag;
      if (!drag) return;
      const ball = this._activeBall;
      const vx = drag.vx || 0;
      this._drag = null;
      this._activeBall = null;

      if (ball) {
        if (ball.x < this._nav.left) {
          this._launchFallingBall(ball.x, ball.r, vx, ball.angle, -1);
        } else if (ball.x > this._nav.right) {
          this._launchFallingBall(ball.x, ball.r, vx, ball.angle, 1);
        } else {
          // Release with inertia onto `#bottomNav` restingBalls (never disappears!)
          this._parkActiveBall(ball, vx * 0.85);
        }
      }
    },

    _bindEvents() {
      if (this._bound) return;
      this._bound = true;

      let resizeTimer = null;
      const onResize = () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          this._resizeCanvas();
          this._measureBottomNav();
        }, 120);
      };
      window.addEventListener('resize', onResize, { passive: true });
      window.addEventListener('orientationchange', onResize, { passive: true });

      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this._stopLoop();
        } else if (this.isEnabled()) {
          this._lastTime = performance.now();
          this._measureBottomNav();
          this._startLoop();
        }
      });

      // Touch events (reliable on Android & iOS WebViews, zero pointercancel dropouts!)
      document.addEventListener('touchstart', (ev) => {
        if (!ev.touches || ev.touches.length !== 1) return;
        const t = ev.touches[0];
        this._beginDrag('touch', t.identifier, t.clientX, t.clientY);
      }, { passive: true });

      document.addEventListener('touchmove', (ev) => {
        if (!this._drag || this._drag.mode !== 'touch') return;
        let t = null;
        for (let i = 0; i < ev.touches.length; i++) {
          if (ev.touches[i].identifier === this._drag.touchId) {
            t = ev.touches[i];
            break;
          }
        }
        if (!t) return;
        this._moveDrag(t.clientX, t.clientY, ev);
      }, { passive: false });

      const onTouchEnd = (ev) => {
        if (!this._drag || this._drag.mode !== 'touch') return;
        if (ev.changedTouches) {
          for (let i = 0; i < ev.changedTouches.length; i++) {
            if (ev.changedTouches[i].identifier === this._drag.touchId) {
              this._endDrag();
              return;
            }
          }
        } else {
          this._endDrag();
        }
      };
      document.addEventListener('touchend', onTouchEnd, { passive: true });
      document.addEventListener('touchcancel', onTouchEnd, { passive: true });

      // Desktop mouse support
      document.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0) return;
        this._beginDrag('mouse', -1, ev.clientX, ev.clientY);
      }, { passive: true });

      document.addEventListener('mousemove', (ev) => {
        if (!this._drag || this._drag.mode !== 'mouse') return;
        this._moveDrag(ev.clientX, ev.clientY, ev);
      }, { passive: false });

      document.addEventListener('mouseup', () => {
        if (!this._drag || this._drag.mode !== 'mouse') return;
        this._endDrag();
      }, { passive: true });
    },

    _update(dtMs, dt) {
      const vw = this._vw || 390;
      const vh = this._vh || 720;
      const nav = this._nav;
      this._frameCount++;

      // 1. Update falling snowflakes (mutate in-place, zero allocations)
      const count = this._activeFlakeCount;
      for (let i = 0; i < count; i++) {
        const f = this._flakes[i];
        const prevY = f.y;
        f.phase += f.freq * dt;
        f.x += (f.vx + Math.sin(f.phase) * f.amp) * dt;
        f.y += f.vy * dt;

        if (f.x < -8) f.x = vw + 6;
        else if (f.x > vw + 8) f.x = -6;

        let landed = false;
        if (nav.visible && f.x >= nav.left && f.x <= nav.right && prevY <= nav.top + 2 && f.y >= nav.top - 1) {
          this._addSnowToNav(f.x, f.r);
          landed = true;
        }

        if (landed || f.y > vh + 8) {
          f.x = Math.random() * vw;
          f.y = -8 - Math.random() * 28;
        }
      }

      // 2. Gradual natural refill on `#bottomNav` cleared patches (+0.012 * dt, max 11px)
      if (nav.visible && navState.bins.length > 0) {
        const bins = navState.bins;
        const len = bins.length;
        const activeX = this._activeBall ? this._activeBall.x : -9999;
        for (let b = 0; b < len; b++) {
          const cap = (b === 0 || b === len - 1) ? NATURAL_FILL_MAX * 0.45 : NATURAL_FILL_MAX;
          if (bins[b] < cap) {
            if (activeX > -9000) {
              const bx = nav.left + (b + 0.5) * BIN_SIZE;
              if (Math.abs(bx - activeX) < 16) continue;
            }
            const nextH = bins[b] + NATURAL_FILL_RATE * dt;
            bins[b] = nextH > cap ? cap : nextH;
          }
        }
        // Subtle organic slope smoothing every 8 frames
        if ((this._frameCount & 7) === 0 && len >= 3) {
          for (let b = 1; b < len - 1; b++) {
            const avg = (bins[b - 1] + bins[b] * 2 + bins[b + 1]) * 0.25;
            bins[b] = bins[b] * 0.92 + avg * 0.08;
          }
        }
      }

      // 3. Inertia rolling & collision merging for restingBalls on `#bottomNav`
      if (nav.visible && navState.restingBalls.length > 0) {
        const balls = navState.restingBalls;
        const friction = Math.pow(ROLL_FRICTION, dt);
        let anyMoved = false;

        for (let i = balls.length - 1; i >= 0; i--) {
          const b = balls[i];
          if (Math.abs(b.vx) > 0.04) {
            anyMoved = true;
            const prevViewportX = nav.left + b.x;
            const step = b.vx * dt;
            b.x += step;
            b.angle += step / Math.max(3, b.r);
            b.vx *= friction;
            if (Math.abs(b.vx) <= 0.04) b.vx = 0;

            const currViewportX = nav.left + b.x;
            const scooped = this._scoopBinsRange(
              prevViewportX < currViewportX ? prevViewportX : currViewportX,
              prevViewportX > currViewportX ? prevViewportX : currViewportX
            );
            if (scooped > 0) {
              const newMass = ballRadiusToMass(b.r) + scooped * 0.85;
              const grownR = Math.min(MAX_BALL_R, 3.0 + Math.sqrt(newMass) * 1.15);
              if (grownR > b.r) b.r = grownR;
            }

            // If rolling inertia carries ball off `#bottomNav` left or right edge -> soft fall!
            if (b.x < 0 || currViewportX < 0) {
              balls.splice(i, 1);
              this._launchFallingBall(currViewportX, b.r, b.vx, b.angle, -1);
            } else if (b.x > nav.width || currViewportX > vw) {
              balls.splice(i, 1);
              this._launchFallingBall(currViewportX, b.r, b.vx, b.angle, 1);
            }
          }
        }

        if (anyMoved) {
          this._mergeRestingBalls();
        }
      }

      // 4. Soft, graceful gravity fall for snowballs pushed off edge (`vy += 0.14 * dt`, `maxVy = 4.2`)
      const airDrag = Math.pow(AIR_DRAG, dt);
      for (let i = this._fallingBalls.length - 1; i >= 0; i--) {
        const fb = this._fallingBalls[i];
        fb.vy += GRAVITY * dt;
        if (fb.vy > MAX_VY) fb.vy = MAX_VY;
        fb.vx *= airDrag;
        fb.x += fb.vx * dt;
        fb.y += fb.vy * dt;
        fb.angle += (fb.vx * 0.045 + 0.025) * dt;

        // Soft screen-edge cushion so snowballs stay visible and splash cleanly at the bottom
        const edgePad = Math.min(fb.r, 14);
        if (fb.x < edgePad) {
          fb.x = edgePad;
          fb.vx = Math.abs(fb.vx) * 0.25;
        } else if (fb.x > vw - edgePad) {
          fb.x = vw - edgePad;
          fb.vx = -Math.abs(fb.vx) * 0.25;
        }

        if (fb.y + fb.r >= vh - 2) {
          this._spawnBurst(fb.x, vh - 2, fb.r);
          this._fallingBalls.splice(i, 1);
        }
      }

      // 5. Pre-allocated burst pool update (550ms fade, zero splice/GC!)
      const pool = this._burstPool;
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (!p.active) continue;
        p.lifeMs -= dtMs;
        if (p.lifeMs <= 0) {
          p.active = false;
          continue;
        }
        p.vy += 0.11 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
    },

    _drawBall(ctx, x, y, r, angle) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle || 0);
      if (this._ballSprite) {
        ctx.drawImage(this._ballSprite, -r, -r, r * 2, r * 2);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = '#f0f8ff';
        ctx.fill();
      }
      ctx.restore();
    },

    _drawNavDrift(ctx) {
      const nav = this._nav;
      const bins = navState.bins;
      const len = bins.length;
      if (!nav.visible || len < 2) return;

      let i = 0;
      while (i < len) {
        while (i < len && bins[i] < 0.25) i++;
        if (i >= len) break;
        const segStart = i;
        while (i < len && bins[i] >= 0.25) i++;
        const segEnd = i - 1;

        const startX = nav.left + Math.max(0, segStart - 0.5) * BIN_SIZE;
        const endX = Math.min(nav.right, nav.left + (segEnd + 1.5) * BIN_SIZE);
        const topY = nav.top;

        // Fill smooth curved drift using quadraticCurveTo
        ctx.beginPath();
        ctx.moveTo(startX, topY + 1.5);
        let prevX = startX;
        let prevY = topY + 1;
        for (let k = segStart; k <= segEnd; k++) {
          const px = nav.left + (k + 0.5) * BIN_SIZE;
          const h = bins[k] > MAX_DRIFT_PX ? MAX_DRIFT_PX : bins[k];
          const py = topY - h;
          const midX = (prevX + px) * 0.5;
          const midY = (prevY + py) * 0.5;
          ctx.quadraticCurveTo(prevX, prevY, midX, midY);
          prevX = px;
          prevY = py;
        }
        ctx.quadraticCurveTo(prevX, prevY, endX, topY + 1.5);
        ctx.closePath();

        ctx.fillStyle = this._driftGrad || '#eef8ff';
        ctx.fill();

        // Crisp pure-white top ridge highlight
        ctx.beginPath();
        ctx.moveTo(startX, topY + 0.5);
        prevX = startX;
        prevY = topY + 0.5;
        for (let k = segStart; k <= segEnd; k++) {
          const px = nav.left + (k + 0.5) * BIN_SIZE;
          const h = bins[k] > MAX_DRIFT_PX ? MAX_DRIFT_PX : bins[k];
          const py = topY - h;
          ctx.quadraticCurveTo(prevX, prevY, (prevX + px) * 0.5, (prevY + py) * 0.5);
          prevX = px;
          prevY = py;
        }
        ctx.quadraticCurveTo(prevX, prevY, endX, topY + 0.5);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    },

    _draw() {
      const ctx = this._ctx;
      if (!ctx) return;
      ctx.clearRect(0, 0, this._vw, this._vh);

      // 1. Falling snowflakes via pre-rendered 16x16 sprite (`drawImage` = 5x faster than `arc`!)
      const count = this._activeFlakeCount;
      const sprite = this._flakeSprite;
      if (sprite) {
        for (let i = 0; i < count; i++) {
          const f = this._flakes[i];
          const size = f.r * 2.4;
          ctx.globalAlpha = f.alpha;
          ctx.drawImage(sprite, f.x - size * 0.5, f.y - size * 0.5, size, size);
        }
        ctx.globalAlpha = 1;
      } else {
        for (let i = 0; i < count; i++) {
          const f = this._flakes[i];
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(240, 249, 255, ${f.alpha.toFixed(2)})`;
          ctx.fill();
        }
      }

      // 2. `#bottomNav` snowdrift + inertia-rolling/resting snowballs
      if (this._nav.visible) {
        this._drawNavDrift(ctx);
        const balls = navState.restingBalls;
        for (let i = 0; i < balls.length; i++) {
          const rb = balls[i];
          this._drawBall(ctx, this._nav.left + rb.x, this._nav.top - rb.r * 0.85, rb.r, rb.angle);
        }
      }

      // 3. Active finger-glued snowball
      if (this._activeBall && this._nav.visible) {
        const ab = this._activeBall;
        this._drawBall(ctx, ab.x, this._nav.top - ab.r * 0.85, ab.r, ab.angle);
      }

      // 4. Soft gravity falling snowballs
      for (let i = 0; i < this._fallingBalls.length; i++) {
        const fb = this._fallingBalls[i];
        this._drawBall(ctx, fb.x, fb.y, fb.r, fb.angle);
      }

      // 5. Pre-allocated spark burst pool via flakeSprite
      const pool = this._burstPool;
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (!p.active) continue;
        const ratio = p.lifeMs / BURST_LIFE_MS;
        const s = p.r * (0.9 + 1.1 * ratio);
        if (sprite) {
          ctx.globalAlpha = p.alpha * ratio;
          ctx.drawImage(sprite, p.x - s, p.y - s, s * 2, s * 2);
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, s * 0.5, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(245, 251, 255, ${(p.alpha * ratio).toFixed(2)})`;
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }
  };

  window.WinterSnow = WinterSnow;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => WinterSnow.init());
  } else {
    WinterSnow.init();
  }
})();
