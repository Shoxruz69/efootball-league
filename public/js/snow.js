/**
 * eFootball Superliga — Ultra-Light 60fps Interactive Winter Snow (`window.WinterSnow`)
 * - Global fixed `<canvas id="winterSnowCanvas">`: falling snow, fixed `#bottomNav` ledge,
 *   global falling snowballs (handed off from `#bottomNav` & any card ledge), and 8-spark burst pool
 * - Per-card interactive `<canvas class="card-snow-canvas" data-ledge-id="...">` mounted directly
 *   inside `ChL`, `Chellenj`, `Chempionlar zali`, `VIP`, and `Premyera` cards (`position: absolute`,
 *   0% scroll flicker, 100% identical scoop/roll/inertia/merge/refill physics as `#bottomNav`)
 * - Persistent `ledgeStateMap` preserves every card's snowdrift & snowballs across tab switches
 * - Pre-rendered offscreen sprites (`16x16` flakeSprite + `64x64` ballSprite), `isLowEnd` optimization
 *   (`dpr = 1`, `22-26` flakes, auto frame-budget guard `>26ms` -> `18`), off-screen + dirty canvas skip,
 *   ZERO getBoundingClientRect() inside requestAnimationFrame
 */
(function () {
  const STORAGE_KEY = 'ef_winter_snow';
  const BIN_SIZE = 6;
  const MAX_DRIFT_PX = 13;
  const NATURAL_FILL_MAX = 11;
  const NATURAL_FILL_RATE = 0.012;
  const MAX_NAV_BALL_R = 26;
  const MAX_CARD_BALL_R = 21;
  const CARD_CANVAS_H = 42;
  const CARD_BASELINE_Y = 32;
  const CARD_OVERHANG_X = 4;
  const GRAVITY = 0.14;
  const MAX_VY = 4.2;
  const AIR_DRAG = 0.985;
  const ROLL_FRICTION = 0.92;
  const BURST_LIFE_MS = 550;
  const BURST_POOL_SIZE = 48;

  // Low-end device detection (<= 4 CPU cores OR <= 4 GB RAM)
  const isLowEnd = Boolean(
    (typeof navigator !== 'undefined' && navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) ||
    (typeof navigator !== 'undefined' && navigator.deviceMemory && navigator.deviceMemory <= 4)
  );

  // Persistent snowdrift & resting snowballs across ALL ledges ('nav', 'chl', 'challenge', 'hall', 'vip', 'premiere')
  const ledgeStateMap = new Map();

  function resolveLedgeId(el) {
    if (!el) return 'card';
    const raw = (typeof el.getAttribute === 'function' ? el.getAttribute('data-snow-ledge') : '') || el.id || '';
    if (raw === 'cup-ucl' || raw === 'chl' || el.id === 'cupBannerUcl') return 'chl';
    if (raw === 'cup-challenge' || raw === 'challenge' || el.id === 'cupBannerChallenge') return 'challenge';
    if (raw === 'hall-of-champions' || raw === 'hall' || el.id === 'hallOfChampionsEntryBanner') return 'hall';
    if (raw === 'profile-vip' || raw === 'vip') return 'vip';
    if (raw === 'premiere-countdown' || raw === 'premiere' || el.id === 'pgPremiereCountdownCard') return 'premiere';
    return raw || 'card';
  }

  function createInitialBins(width) {
    const binCount = Math.max(4, Math.ceil(Math.max(36, width) / BIN_SIZE));
    const bins = new Float32Array(binCount);
    const phaseA = Math.random() * 6.283;
    for (let i = 0; i < binCount; i++) {
      const t = i / Math.max(1, binCount - 1);
      const edgeFade = Math.sin(t * Math.PI);
      const wave = 0.55 + 0.45 * Math.sin(t * 7.5 + phaseA);
      bins[i] = Math.min(NATURAL_FILL_MAX, (2.8 + 2.8 * wave) * Math.pow(edgeFade, 0.42));
    }
    return bins;
  }

  function getOrCreateLedgeState(ledgeId, width) {
    const safeWidth = Math.max(40, Math.round(width || 160));
    const binCount = Math.max(4, Math.ceil(safeWidth / BIN_SIZE));
    let state = ledgeStateMap.get(ledgeId);
    if (!state) {
      state = {
        bins: createInitialBins(safeWidth),
        restingBalls: [], // [{ x, r, vx, angle }] — x is relative to ledge origin (0..width)
        width: safeWidth
      };
      ledgeStateMap.set(ledgeId, state);
      return state;
    }

    if (state.bins.length === 0) {
      state.bins = createInitialBins(safeWidth);
      state.width = safeWidth;
    } else if (Math.abs(state.bins.length - binCount) > 2) {
      const nextBins = new Float32Array(binCount);
      const oldLen = state.bins.length;
      const oldW = Math.max(1, state.width || oldLen * BIN_SIZE);
      for (let i = 0; i < binCount; i++) {
        const srcIdx = Math.min(oldLen - 1, Math.floor((i / binCount) * oldLen));
        nextBins[i] = state.bins[srcIdx];
      }
      state.bins = nextBins;
      const ratio = safeWidth / oldW;
      for (let j = 0; j < state.restingBalls.length; j++) {
        const rb = state.restingBalls[j];
        rb.x = Math.max(2, Math.min(safeWidth - 2, rb.x * ratio));
      }
      state.width = safeWidth;
    } else {
      state.width = safeWidth;
    }
    return state;
  }

  function ballRadiusToMass(r) {
    const base = Math.max(0, r - 3.0) / 1.15;
    return base * base;
  }

  function cardBallCenterY(r) {
    // Keep resting/active ball naturally nestled on y=32 ridge without clipping top of 42px canvas
    return Math.max(r + 0.25, CARD_BASELINE_Y - r * 0.72);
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

      // Subtle icy highlights & dimples so rolling rotation is clearly visible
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

  // Ensure nav state exists in ledgeStateMap upfront
  const navState = getOrCreateLedgeState('nav', 340);

  const WinterSnow = {
    _canvas: null,
    _ctx: null,
    _flakeSprite: null,
    _ballSprite: null,
    _driftGrad: null,
    _rafId: null,
    _observer: null,
    _ioObserver: null,
    _syncTimer: null,
    _scrollTimer: null,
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
    _suppressClickUntil: 0,

    // Cached `#bottomNav` geometry (updated ONLY on init / resize / orientationchange / view change — NEVER inside rAF!)
    _nav: { left: 10, right: 350, top: 680, width: 340, visible: false, state: navState },

    // Mounted per-card interactive `<canvas class="card-snow-canvas">` ledges
    _cardLedges: [],

    // Exposed persistent state for diagnostics/QA
    ledgeStateMap,
    navState,

    // Pre-allocated pools (zero per-frame heap allocations!)
    _flakes: [],
    _activeBall: null, // { ledgeKind: 'nav'|'card', ledgeId, cardEntry, x, r, mass, vx, angle } — x is local to ledge (0..width)
    _fallingBalls: [], // [{ x, y, r, vx, vy, angle }] — global viewport coords on #winterSnowCanvas
    _burstPool: [],    // Fixed-size pool of 48 spark objects
    _burstCursor: 0,

    // Unified Touch + Mouse drag controller
    _drag: null,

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
      let totalResting = navState.restingBalls.length;
      for (let i = 0; i < this._cardLedges.length; i++) {
        totalResting += this._cardLedges[i].state.restingBalls.length;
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
        cardLedgeCount: this._cardLedges.length,
        restingBallCount: totalResting,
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
      this._initIntersectionObserver();
      this._measureBottomNav();
      this._syncCardLedges();
      this._syncBodySnowClass();
      this._bindEvents();
      this._bindDomObserver();

      if (this.isEnabled() && !document.hidden) {
        this._startLoop();
      } else {
        this._clearAllCanvases();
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
     * - Preserves ALL ledge `bins` & `restingBalls` inside `ledgeStateMap` 100% intact!
     * - Re-attaches interactive `<canvas class="card-snow-canvas">` to newly mounted cards.
     */
    onViewChange() {
      if (this._activeBall) {
        this._parkActiveBall(this._activeBall, 0);
        this._activeBall = null;
      }
      this._drag = null;
      this._measureBottomNav();
      this._syncCardLedges();
      clearTimeout(this._syncTimer);
      this._syncTimer = setTimeout(() => {
        this._measureBottomNav();
        this._syncCardLedges();
        this._refreshCardPositions();
      }, 140);
    },

    refreshLedges() {
      this._measureBottomNav();
      this._syncCardLedges();
      this._refreshCardPositions();
    },

    _syncBodySnowClass() {
      try {
        if (document.body && document.body.classList) {
          document.body.classList.toggle('snow-off', !this.isEnabled());
        }
      } catch (e) {}
    },

    _initIntersectionObserver() {
      if (this._ioObserver || typeof IntersectionObserver === 'undefined') return;
      try {
        const scrollRoot = document.getElementById('mainContent') || null;
        this._ioObserver = new IntersectionObserver((entries) => {
          for (let i = 0; i < entries.length; i++) {
            const ioEntry = entries[i];
            const el = ioEntry.target;
            for (let j = 0; j < this._cardLedges.length; j++) {
              if (this._cardLedges[j].el === el) {
                const nextVis = Boolean(ioEntry.isIntersecting);
                if (this._cardLedges[j].inViewport !== nextVis) {
                  this._cardLedges[j].inViewport = nextVis;
                  if (nextVis) this._cardLedges[j].dirty = true;
                }
                break;
              }
            }
          }
        }, { root: scrollRoot, rootMargin: '48px 0px 48px 0px', threshold: 0.01 });
      } catch (e) {}
    },

    /**
     * Ensure sheen/art clipping wrapper stays intact inside overflow:visible cards,
     * and mount/resize `<canvas class="card-snow-canvas" data-ledge-id="...">` inside every snow-ledge card.
     */
    _syncCardLedges() {
      try {
        // 1. Prune detached cards (while preserving their `ledgeStateMap` entry!)
        for (let i = this._cardLedges.length - 1; i >= 0; i--) {
          const entry = this._cardLedges[i];
          if (!entry.el || !document.body.contains(entry.el)) {
            if (this._ioObserver && entry.el) {
              try { this._ioObserver.unobserve(entry.el); } catch (e) {}
            }
            if (this._activeBall && this._activeBall.cardEntry === entry) {
              this._parkActiveBall(this._activeBall, 0);
              this._activeBall = null;
              this._drag = null;
            }
            this._cardLedges.splice(i, 1);
          }
        }

        // 2. Discover & attach all mounted snow-ledge cards
        const cards = document.querySelectorAll('[data-snow-ledge], .cup-banner-card, .hoc-entry-banner, .vip-profile-card, #pgPremiereCountdownCard');
        const dpr = this._dpr || 1;
        const vh = this._vh || window.innerHeight || 720;

        for (let i = 0; i < cards.length; i++) {
          const card = cards[i];
          if (!card) continue;

          // Ensure inner `.card-sheen-clip` layer exists for overflow:hidden foil sweep & `.cup-banner-art`
          this._ensureCardSheenClip(card);

          const ledgeId = resolveLedgeId(card);
          let entry = null;
          for (let j = 0; j < this._cardLedges.length; j++) {
            if (this._cardLedges[j].el === card) {
              entry = this._cardLedges[j];
              break;
            }
          }

          if (!entry) {
            let canvas = card.querySelector ? card.querySelector(':scope > .card-snow-canvas') : null;
            if (!canvas) {
              canvas = document.createElement('canvas');
              canvas.className = 'card-snow-canvas';
              canvas.setAttribute('data-ledge-id', ledgeId);
              canvas.setAttribute('aria-hidden', 'true');
              card.appendChild(canvas);
            } else {
              canvas.setAttribute('data-ledge-id', ledgeId);
            }

            const ctx = canvas.getContext('2d', { alpha: true });
            const rect = card.getBoundingClientRect();
            const cardWidth = Math.max(40, Math.round(rect.width || 160));
            const state = getOrCreateLedgeState(ledgeId, cardWidth);

            entry = {
              id: ledgeId,
              kind: 'card',
              el: card,
              canvas,
              ctx,
              driftGrad: null,
              state,
              width: cardWidth,
              canvasW: 0,
              canvasH: CARD_CANVAS_H,
              inViewport: rect.width >= 30 && rect.bottom >= -48 && rect.top <= vh + 48,
              cachedLeft: Math.round(rect.left),
              cachedRight: Math.round(rect.right),
              cachedTop: Math.round(rect.top),
              dirty: true
            };

            this._resizeCardCanvas(entry, cardWidth, dpr);
            this._cardLedges.push(entry);
            if (this._ioObserver) {
              try { this._ioObserver.observe(card); } catch (e) {}
            }
          } else {
            const rect = card.getBoundingClientRect();
            const cardWidth = Math.max(40, Math.round(rect.width || entry.width));
            entry.cachedLeft = Math.round(rect.left);
            entry.cachedRight = Math.round(rect.right);
            entry.cachedTop = Math.round(rect.top);
            entry.inViewport = rect.width >= 30 && rect.bottom >= -48 && rect.top <= vh + 48;
            if (Math.abs(cardWidth - entry.width) > 2 || entry.canvas.width !== Math.round((cardWidth + CARD_OVERHANG_X * 2) * dpr)) {
              entry.state = getOrCreateLedgeState(entry.id, cardWidth);
              this._resizeCardCanvas(entry, cardWidth, dpr);
            }
          }
        }
      } catch (e) {}
    },

    _ensureCardSheenClip(card) {
      try {
        if (!card || !card.querySelector) return;
        let clip = card.querySelector(':scope > .card-sheen-clip');
        if (!clip) {
          clip = document.createElement('span');
          clip.className = 'card-sheen-clip';
          clip.setAttribute('aria-hidden', 'true');
          if (card.firstChild && typeof card.insertBefore === 'function') {
            card.insertBefore(clip, card.firstChild);
          } else {
            card.appendChild(clip);
          }
        }
        const art = card.querySelector(':scope > .cup-banner-art');
        if (art && art.parentNode === card) {
          clip.appendChild(art);
        }
      } catch (e) {}
    },

    _resizeCardCanvas(entry, cardWidth, dpr) {
      const canvasW = cardWidth + CARD_OVERHANG_X * 2;
      const canvasH = CARD_CANVAS_H;
      entry.width = cardWidth;
      entry.canvasW = canvasW;
      entry.canvasH = canvasH;
      entry.canvas.width = Math.round(canvasW * dpr);
      entry.canvas.height = Math.round(canvasH * dpr);
      if (entry.ctx) {
        entry.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const g = entry.ctx.createLinearGradient(0, CARD_BASELINE_Y - MAX_DRIFT_PX, 0, CARD_BASELINE_Y + 2);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.55, 'rgba(238, 248, 255, 0.95)');
        g.addColorStop(1, 'rgba(220, 238, 255, 0.86)');
        entry.driftGrad = g;
      }
      entry.dirty = true;
    },

    /**
     * Refresh cached card positions ONLY on mount / resize / debounced scroll (NEVER inside rAF!).
     * Used strictly for snowflake landings & off-screen draw skip.
     */
    _refreshCardPositions() {
      const vh = this._vh || window.innerHeight || 720;
      for (let i = 0; i < this._cardLedges.length; i++) {
        const entry = this._cardLedges[i];
        if (!entry.el || !document.body.contains(entry.el)) continue;
        const rect = entry.el.getBoundingClientRect();
        entry.cachedLeft = Math.round(rect.left);
        entry.cachedRight = Math.round(rect.right);
        entry.cachedTop = Math.round(rect.top);
        const vis = rect.width >= 30 && rect.bottom >= -48 && rect.top <= vh + 48;
        if (vis && !entry.inViewport) entry.dirty = true;
        entry.inViewport = vis;
      }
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
            this._syncCardLedges();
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
      this._nav.state = getOrCreateLedgeState('nav', width);

      if (this._ctx) {
        const g = this._ctx.createLinearGradient(0, top - MAX_DRIFT_PX, 0, top + 2);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.55, 'rgba(238, 248, 255, 0.95)');
        g.addColorStop(1, 'rgba(220, 238, 255, 0.85)');
        this._driftGrad = g;
      }
    },

    _syncRunState() {
      this._syncBodySnowClass();
      if (this.isEnabled() && !document.hidden) {
        this._ensureCanvas();
        this._resizeCanvas();
        if (this._flakes.length === 0) this._seedFlakes(false);
        this._measureBottomNav();
        this._syncCardLedges();
        for (let i = 0; i < this._cardLedges.length; i++) {
          this._cardLedges[i].dirty = true;
        }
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
        this._clearAllCanvases();
      }
    },

    _startLoop() {
      if (this._rafId) return;
      this._lastTime = performance.now();
      this._slowStreak = 0;
      const tick = (now) => {
        if (!this.isEnabled() || document.hidden) {
          this._rafId = null;
          if (!this.isEnabled()) this._clearAllCanvases();
          return;
        }

        const rawDt = now - (this._lastTime || now);
        this._lastTime = now;

        // Auto Frame-Budget Guard: >26ms for 15 consecutive frames -> throttle to 18 flakes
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

    _clearAllCanvases() {
      if (this._ctx && this._canvas) {
        this._ctx.clearRect(0, 0, this._vw || this._canvas.width, this._vh || this._canvas.height);
      }
      for (let i = 0; i < this._cardLedges.length; i++) {
        const entry = this._cardLedges[i];
        if (entry.ctx) entry.ctx.clearRect(0, 0, entry.canvasW, entry.canvasH);
      }
    },

    _addSnowToState(state, localX, flakeR) {
      const bins = state.bins;
      const len = bins.length;
      if (len === 0) return false;
      const idx = Math.floor(localX / BIN_SIZE);
      if (idx < 0 || idx >= len) return false;

      const weight = 0.36 + flakeR * 0.22;
      const offsets = [-2, -1, 0, 1, 2];
      const factors = [0.25, 0.65, 1.15, 0.65, 0.25];
      let changed = false;
      for (let s = 0; s < 5; s++) {
        const k = idx + offsets[s];
        if (k >= 0 && k < len) {
          const cap = (k === 0 || k === len - 1) ? MAX_DRIFT_PX * 0.45 : MAX_DRIFT_PX;
          const nextVal = bins[k] + weight * factors[s];
          const clamped = nextVal > cap ? cap : nextVal;
          if (clamped !== bins[k]) {
            bins[k] = clamped;
            changed = true;
          }
        }
      }
      return changed;
    },

    _scoopStateRange(state, xMinLocal, xMaxLocal) {
      const bins = state.bins;
      const len = bins.length;
      if (len === 0) return 0;
      const bStart = Math.max(0, Math.floor(xMinLocal / BIN_SIZE));
      const bEnd = Math.min(len - 1, Math.floor(xMaxLocal / BIN_SIZE));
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
     * Merge any overlapping resting snowballs on a ledge into one bigger snowball.
     */
    _mergeRestingBalls(state, maxR) {
      const balls = state.restingBalls;
      if (balls.length < 2) return false;
      const width = state.width || 160;
      let anyMerged = false;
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
              a.r = Math.min(maxR, Math.sqrt(wA + wB));
              a.x = Math.max(0, Math.min(width, (a.x * wA + b.x * wB) / totalW));
              a.vx = (a.vx * wA + b.vx * wB) / totalW;
              balls.splice(j, 1);
              merged = true;
              anyMerged = true;
              break;
            }
          }
        }
      }
      return anyMerged;
    },

    _parkActiveBall(ball, releaseVx) {
      if (!ball) return;
      const isCard = ball.ledgeKind === 'card';
      const state = isCard && ball.cardEntry ? ball.cardEntry.state : navState;
      const maxR = isCard ? MAX_CARD_BALL_R : MAX_NAV_BALL_R;
      const width = state.width || (isCard && ball.cardEntry ? ball.cardEntry.width : this._nav.width) || 160;
      const relX = Math.max(0, Math.min(width, ball.x));
      const safeVx = Math.max(-4.2, Math.min(4.2, Number.isFinite(releaseVx) ? releaseVx : 0));

      state.restingBalls.push({
        x: relX,
        r: Math.max(3.2, Math.min(maxR, ball.r)),
        vx: Math.abs(safeVx) > 0.25 ? safeVx : 0,
        angle: ball.angle || 0
      });
      this._mergeRestingBalls(state, maxR);
      if (isCard && ball.cardEntry) ball.cardEntry.dirty = true;
    },

    /**
     * Launch a snowball into global `#winterSnowCanvas._fallingBalls` (soft gravity 0.14, maxVy 4.2).
     * Used by BOTH `#bottomNav` AND per-card edge handoff!
     */
    _launchFallingBall(screenX, screenY, r, rawVx, angle, edgeDir) {
      let vx = Math.max(-1.6, Math.min(1.6, (Number.isFinite(rawVx) ? rawVx : 0) * 0.32));
      if (edgeDir < 0 && vx > -0.5) vx = -0.5;
      if (edgeDir > 0 && vx < 0.5) vx = 0.5;
      const vw = this._vw || window.innerWidth || 390;
      const pad = Math.min(r, 14);
      const startX = Math.max(pad, Math.min(vw - pad, screenX));
      this._fallingBalls.push({
        x: startX,
        y: screenY,
        r,
        vx,
        vy: -0.35,
        angle: angle || 0
      });
    },

    _spawnBurst(x, y, ballR) {
      const count = 8; // Fixed 48-slot ring buffer (zero heap allocations!)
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

    /**
     * Hit-test `#bottomNav` AND all visible `.card-snow-canvas` ledges ONCE on `touchstart`/`mousedown`.
     * Reads `canvas.getBoundingClientRect()` ONLY here (NEVER inside rAF or touchmove!).
     */
    _hitTestAnyLedge(clientX, clientY) {
      // 1. Check `#bottomNav` resting balls & lip
      if (this._nav.visible) {
        const nav = this._nav;
        const balls = navState.restingBalls;
        for (let i = balls.length - 1; i >= 0; i--) {
          const b = balls[i];
          const bx = nav.left + b.x;
          const by = nav.top - b.r * 0.85;
          const dx = clientX - bx;
          const dy = clientY - by;
          const hitR = b.r + 22;
          if (dx * dx + dy * dy <= hitR * hitR) {
            return {
              kind: 'nav',
              ledgeId: 'nav',
              cardEntry: null,
              grabbedIdx: i,
              grabbedBallRef: b,
              snap: { originX: nav.left, canvasLeft: nav.left, canvasTop: nav.top, width: nav.width }
            };
          }
        }
        if (
          clientX >= nav.left - 14 &&
          clientX <= nav.right + 14 &&
          clientY >= nav.top - 36 &&
          clientY <= nav.top + 12
        ) {
          return {
            kind: 'nav',
            ledgeId: 'nav',
            cardEntry: null,
            grabbedIdx: -1,
            grabbedBallRef: null,
            snap: { originX: nav.left, canvasLeft: nav.left, canvasTop: nav.top, width: nav.width }
          };
        }
      }

      // 2. Check all mounted visible per-card `.card-snow-canvas` ledges
      const vh = this._vh || window.innerHeight || 720;
      for (let c = this._cardLedges.length - 1; c >= 0; c--) {
        const entry = this._cardLedges[c];
        if (!entry.el || !entry.canvas || !document.body.contains(entry.el)) continue;

        const cRect = entry.canvas.getBoundingClientRect();
        if (cRect.width < 30 || cRect.bottom < -10 || cRect.top > vh + 10) continue;

        const cardLeft = cRect.left + CARD_OVERHANG_X;
        const cardRight = cardLeft + entry.width;
        const cardTop = cRect.top + CARD_BASELINE_Y;

        // Refresh cached coordinates opportunistically while we already have cRect
        entry.cachedLeft = Math.round(cardLeft);
        entry.cachedRight = Math.round(cardRight);
        entry.cachedTop = Math.round(cardTop);
        entry.inViewport = true;

        // 2A. Direct touch on any resting snowball on this card (r + 22px)
        const balls = entry.state.restingBalls;
        for (let i = balls.length - 1; i >= 0; i--) {
          const b = balls[i];
          const bx = cardLeft + b.x;
          const by = cRect.top + cardBallCenterY(b.r);
          const dx = clientX - bx;
          const dy = clientY - by;
          const hitR = b.r + 22;
          if (dx * dx + dy * dy <= hitR * hitR) {
            return {
              kind: 'card',
              ledgeId: entry.id,
              cardEntry: entry,
              grabbedIdx: i,
              grabbedBallRef: b,
              snap: { originX: cardLeft, canvasLeft: cRect.left, canvasTop: cRect.top, width: entry.width }
            };
          }
        }

        // 2B. Card top snow lip (-34px above card top to +10px below card top)
        if (
          clientX >= cardLeft - 10 &&
          clientX <= cardRight + 10 &&
          clientY >= cardTop - 34 &&
          clientY <= cardTop + 10
        ) {
          return {
            kind: 'card',
            ledgeId: entry.id,
            cardEntry: entry,
            grabbedIdx: -1,
            grabbedBallRef: null,
            snap: { originX: cardLeft, canvasLeft: cRect.left, canvasTop: cRect.top, width: entry.width }
          };
        }
      }

      return null;
    },

    _beginDrag(mode, touchId, clientX, clientY) {
      if (!this.isEnabled()) return;
      if (document.querySelector('.modal-overlay.show')) return;
      const hit = this._hitTestAnyLedge(clientX, clientY);
      if (!hit) return;

      this._drag = {
        mode,
        touchId,
        kind: hit.kind,
        ledgeId: hit.ledgeId,
        cardEntry: hit.cardEntry,
        snap: hit.snap,
        startX: clientX,
        startY: clientY,
        lastX: clientX,
        lastY: clientY,
        locked: false,
        vx: 0,
        grabbedIdx: hit.grabbedIdx,
        grabbedBallRef: hit.grabbedBallRef
      };
    },

    _moveDrag(clientX, clientY, rawEvent) {
      const drag = this._drag;
      if (!drag) return;
      if (!this.isEnabled()) {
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
      const isCard = drag.kind === 'card';
      const state = isCard && drag.cardEntry ? drag.cardEntry.state : navState;
      const maxR = isCard ? MAX_CARD_BALL_R : MAX_NAV_BALL_R;
      const snap = drag.snap;

      if (!drag.locked) {
        const grabbedBall = drag.grabbedIdx >= 0;
        const absDx = Math.abs(totalDx);
        const absDy = Math.abs(totalDy);

        // First 5px horizontal drag -> lock drag immediately & block browser cancel
        if (absDx > 5 && (grabbedBall || absDx >= absDy * 0.9)) {
          drag.locked = true;
          if (rawEvent && rawEvent.cancelable) {
            rawEvent.preventDefault();
          }

          const localX = clientX - snap.originX;
          const balls = state.restingBalls;
          let resolvedIdx = -1;
          if (grabbedBall) {
            if (drag.grabbedBallRef) resolvedIdx = balls.indexOf(drag.grabbedBallRef);
            if (resolvedIdx < 0 && drag.grabbedIdx < balls.length) resolvedIdx = drag.grabbedIdx;
          }
          if (resolvedIdx >= 0) {
            const existing = balls.splice(resolvedIdx, 1)[0];
            this._activeBall = {
              ledgeKind: drag.kind,
              ledgeId: drag.ledgeId,
              cardEntry: drag.cardEntry,
              x: localX,
              r: existing.r,
              mass: ballRadiusToMass(existing.r),
              vx: 0,
              angle: existing.angle || 0
            };
          } else {
            this._activeBall = {
              ledgeKind: drag.kind,
              ledgeId: drag.ledgeId,
              cardEntry: drag.cardEntry,
              x: localX,
              r: 3.4,
              mass: ballRadiusToMass(3.4),
              vx: 0,
              angle: 0
            };
          }
          if (isCard && drag.cardEntry) drag.cardEntry.dirty = true;
        } else if (!grabbedBall && absDy > 10 && absDy > absDx) {
          // Clearly vertical scroll -> yield 100% cleanly
          this._drag = null;
          return;
        } else {
          return;
        }
      } else if (rawEvent && rawEvent.cancelable) {
        rawEvent.preventDefault();
      }

      const ball = this._activeBall;
      if (ball) {
        const prevLocalX = drag.lastX - snap.originX;
        const currLocalX = clientX - snap.originX;
        const xMin = prevLocalX < currLocalX ? prevLocalX : currLocalX;
        const xMax = prevLocalX > currLocalX ? prevLocalX : currLocalX;

        // 1. Scoop snow bins along swept span
        const scooped = this._scoopStateRange(state, xMin, xMax);
        if (scooped > 0) {
          ball.mass += scooped * 0.92;
          const grownR = Math.min(maxR, 3.0 + Math.sqrt(ball.mass) * 1.15);
          if (grownR > ball.r) ball.r = grownR;
        }

        // 2. Roll 1:1 with finger/cursor
        ball.x = currLocalX;
        ball.angle += stepX / Math.max(3, ball.r);
        ball.vx = ball.vx * 0.45 + stepX * 0.55;
        drag.vx = ball.vx;

        // 3. Merge with any resting snowball touched on this ledge
        const balls = state.restingBalls;
        for (let i = balls.length - 1; i >= 0; i--) {
          const other = balls[i];
          const crossed = other.x >= xMin - other.r && other.x <= xMax + other.r;
          const touching = Math.abs(ball.x - other.x) < (ball.r + other.r * 0.85);
          if (crossed || touching) {
            const mergedR = Math.min(maxR, Math.sqrt(ball.r * ball.r + other.r * other.r));
            ball.r = mergedR;
            ball.mass = ballRadiusToMass(mergedR);
            balls.splice(i, 1);
          }
        }

        if (isCard && drag.cardEntry) drag.cardEntry.dirty = true;

        // 4. Edge Handoff: left (`x < 0`) or right (`x > width`) edge -> global `#winterSnowCanvas` fallingBalls!
        if (currLocalX < 0 || currLocalX > snap.width) {
          const edgeDir = currLocalX < 0 ? -1 : 1;
          const screenX = isCard ? (snap.canvasLeft + CARD_OVERHANG_X + currLocalX) : (this._nav.left + currLocalX);
          const screenY = isCard ? (snap.canvasTop + cardBallCenterY(ball.r)) : (this._nav.top - ball.r * 0.85);
          this._activeBall = null;
          this._drag = null;
          this._suppressClickUntil = performance.now() + 90;
          if (isCard && drag.cardEntry) drag.cardEntry.dirty = true;
          this._launchFallingBall(screenX, screenY, ball.r, ball.vx, ball.angle, edgeDir);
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
      const wasLocked = drag.locked;
      const isCard = drag.kind === 'card';
      const snap = drag.snap;
      this._drag = null;
      this._activeBall = null;

      if (wasLocked) {
        this._suppressClickUntil = performance.now() + 90;
      }

      if (ball) {
        if (ball.x < 0 || ball.x > snap.width) {
          const edgeDir = ball.x < 0 ? -1 : 1;
          const screenX = isCard ? (snap.canvasLeft + CARD_OVERHANG_X + ball.x) : (this._nav.left + ball.x);
          const screenY = isCard ? (snap.canvasTop + cardBallCenterY(ball.r)) : (this._nav.top - ball.r * 0.85);
          if (isCard && drag.cardEntry) drag.cardEntry.dirty = true;
          this._launchFallingBall(screenX, screenY, ball.r, vx, ball.angle, edgeDir);
        } else {
          // Release with natural snow-weighted inertia onto this ledge's restingBalls
          this._parkActiveBall(ball, vx * 0.55);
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
          this._syncCardLedges();
          this._refreshCardPositions();
        }, 120);
      };
      window.addEventListener('resize', onResize, { passive: true });
      window.addEventListener('orientationchange', onResize, { passive: true });

      // Debounced scroll listener ONLY for refreshing flake-landing coordinates (zero rAF reflow!)
      const onScroll = () => {
        if (this._scrollTimer) return;
        this._scrollTimer = setTimeout(() => {
          this._scrollTimer = null;
          this._refreshCardPositions();
        }, 110);
      };
      const mainEl = document.getElementById('mainContent');
      if (mainEl) mainEl.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('scroll', onScroll, { passive: true });

      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this._stopLoop();
        } else if (this.isEnabled()) {
          this._lastTime = performance.now();
          this._measureBottomNav();
          this._syncCardLedges();
          this._refreshCardPositions();
          this._startLoop();
        }
      });

      // Suppress accidental button click right after completing a horizontal snow drag on a card
      document.addEventListener('click', (ev) => {
        if (this._suppressClickUntil && performance.now() < this._suppressClickUntil) {
          this._suppressClickUntil = 0;
          if (ev.cancelable) ev.preventDefault();
          ev.stopPropagation();
        }
      }, true);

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

    _updateLedgeRefill(state, dt, activeLocalX) {
      const bins = state.bins;
      const len = bins.length;
      if (len === 0) return false;
      let changed = false;
      for (let b = 0; b < len; b++) {
        const cap = (b === 0 || b === len - 1) ? NATURAL_FILL_MAX * 0.45 : NATURAL_FILL_MAX;
        if (bins[b] < cap) {
          if (activeLocalX > -9000) {
            const bx = (b + 0.5) * BIN_SIZE;
            if (Math.abs(bx - activeLocalX) < 16) continue;
          }
          const nextH = bins[b] + NATURAL_FILL_RATE * dt;
          bins[b] = nextH > cap ? cap : nextH;
          changed = true;
        }
      }
      if ((this._frameCount & 7) === 0 && len >= 3) {
        for (let b = 1; b < len - 1; b++) {
          const avg = (bins[b - 1] + bins[b] * 2 + bins[b + 1]) * 0.25;
          const next = bins[b] * 0.92 + avg * 0.08;
          if (Math.abs(next - bins[b]) > 0.005) {
            bins[b] = next;
            changed = true;
          }
        }
      }
      return changed;
    },

    _updateLedgeBalls(state, width, maxR, dt, onEdgeHandoff) {
      const balls = state.restingBalls;
      if (balls.length === 0) return false;
      const friction = Math.pow(ROLL_FRICTION, dt);
      let anyMoved = false;

      for (let i = balls.length - 1; i >= 0; i--) {
        const b = balls[i];
        if (Math.abs(b.vx) > 0.04) {
          anyMoved = true;
          const prevX = b.x;
          const step = b.vx * dt;
          b.x += step;
          b.angle += step / Math.max(3, b.r);
          b.vx *= friction;
          if (Math.abs(b.vx) <= 0.04) b.vx = 0;

          const scooped = this._scoopStateRange(
            state,
            prevX < b.x ? prevX : b.x,
            prevX > b.x ? prevX : b.x
          );
          if (scooped > 0) {
            const newMass = ballRadiusToMass(b.r) + scooped * 0.85;
            const grownR = Math.min(maxR, 3.0 + Math.sqrt(newMass) * 1.15);
            if (grownR > b.r) b.r = grownR;
          }

          if (b.x < 0) {
            balls.splice(i, 1);
            onEdgeHandoff(b, -1);
          } else if (b.x > width) {
            balls.splice(i, 1);
            onEdgeHandoff(b, 1);
          }
        }
      }

      if (anyMoved) {
        this._mergeRestingBalls(state, maxR);
      }
      return anyMoved;
    },

    _update(dtMs, dt) {
      const vw = this._vw || 390;
      const vh = this._vh || 720;
      const nav = this._nav;
      const cards = this._cardLedges;
      this._frameCount++;

      // 1. Update falling snowflakes (mutate in-place, land on `#bottomNav` OR visible cards!)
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

        // 1A. Check visible card ledges using cached scroll coordinates (ZERO DOM reads in rAF!)
        for (let c = 0; c < cards.length; c++) {
          const entry = cards[c];
          if (!entry.inViewport) continue;
          if (
            f.x >= entry.cachedLeft &&
            f.x <= entry.cachedRight &&
            prevY <= entry.cachedTop + 2 &&
            f.y >= entry.cachedTop - 1
          ) {
            if (this._addSnowToState(entry.state, f.x - entry.cachedLeft, f.r)) {
              entry.dirty = true;
            }
            landed = true;
            break;
          }
        }

        // 1B. Check fixed `#bottomNav` ledge
        if (!landed && nav.visible && f.x >= nav.left && f.x <= nav.right && prevY <= nav.top + 2 && f.y >= nav.top - 1) {
          this._addSnowToState(navState, f.x - nav.left, f.r);
          landed = true;
        }

        if (landed || f.y > vh + 8) {
          f.x = Math.random() * vw;
          f.y = -8 - Math.random() * 28;
        }
      }

      // 2. Natural refill (+0.012 * dt, max 11px) on `#bottomNav` AND all visible card ledges
      if (nav.visible) {
        const activeNavX = (this._activeBall && this._activeBall.ledgeKind === 'nav') ? this._activeBall.x : -9999;
        this._updateLedgeRefill(navState, dt, activeNavX);
      }
      for (let c = 0; c < cards.length; c++) {
        const entry = cards[c];
        if (!entry.inViewport) continue;
        const activeCardX = (this._activeBall && this._activeBall.cardEntry === entry) ? this._activeBall.x : -9999;
        if (this._updateLedgeRefill(entry.state, dt, activeCardX)) {
          entry.dirty = true;
        }
      }

      // 3. Inertia rolling, merging & edge handoff for `#bottomNav` AND every mounted card ledge
      if (nav.visible) {
        this._updateLedgeBalls(navState, nav.width, MAX_NAV_BALL_R, dt, (ball, dir) => {
          this._launchFallingBall(nav.left + ball.x, nav.top - ball.r * 0.85, ball.r, ball.vx, ball.angle, dir);
        });
      }
      for (let c = 0; c < cards.length; c++) {
        const entry = cards[c];
        if (!entry.inViewport && entry.state.restingBalls.length === 0) continue;
        const moved = this._updateLedgeBalls(entry.state, entry.width, MAX_CARD_BALL_R, dt, (ball, dir) => {
          // Rare edge-handoff event: read exact viewport position once for pixel-perfect drop onto global canvas
          let sx = entry.cachedLeft + ball.x;
          let sy = entry.cachedTop - ball.r * 0.72;
          try {
            if (entry.canvas) {
              const r = entry.canvas.getBoundingClientRect();
              sx = r.left + CARD_OVERHANG_X + ball.x;
              sy = r.top + cardBallCenterY(ball.r);
            }
          } catch (e) {}
          this._launchFallingBall(sx, sy, ball.r, ball.vx, ball.angle, dir);
        });
        if (moved) entry.dirty = true;
      }

      // 4. Global soft gravity fall (`vy += 0.14 * dt`, `maxVy = 4.2`, `vx *= 0.985^dt`)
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

      // 5. Pre-allocated 48-slot burst spark pool update (550ms fade, zero GC)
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

    _drawLedgeDrift(ctx, state, offsetX, baselineY, maxRightX, driftGrad) {
      const bins = state.bins;
      const len = bins.length;
      if (len < 2) return;

      let i = 0;
      while (i < len) {
        while (i < len && bins[i] < 0.25) i++;
        if (i >= len) break;
        const segStart = i;
        while (i < len && bins[i] >= 0.25) i++;
        const segEnd = i - 1;

        const startX = offsetX + Math.max(0, segStart - 0.5) * BIN_SIZE;
        const endX = Math.min(maxRightX, offsetX + (segEnd + 1.5) * BIN_SIZE);

        ctx.beginPath();
        ctx.moveTo(startX, baselineY + 1.5);
        let prevX = startX;
        let prevY = baselineY + 1;
        for (let k = segStart; k <= segEnd; k++) {
          const px = offsetX + (k + 0.5) * BIN_SIZE;
          const h = bins[k] > MAX_DRIFT_PX ? MAX_DRIFT_PX : bins[k];
          const py = baselineY - h;
          const midX = (prevX + px) * 0.5;
          const midY = (prevY + py) * 0.5;
          ctx.quadraticCurveTo(prevX, prevY, midX, midY);
          prevX = px;
          prevY = py;
        }
        ctx.quadraticCurveTo(prevX, prevY, endX, baselineY + 1.5);
        ctx.closePath();

        ctx.fillStyle = driftGrad || '#eef8ff';
        ctx.fill();

        // Crisp pure-white top ridge highlight
        ctx.beginPath();
        ctx.moveTo(startX, baselineY + 0.5);
        prevX = startX;
        prevY = baselineY + 0.5;
        for (let k = segStart; k <= segEnd; k++) {
          const px = offsetX + (k + 0.5) * BIN_SIZE;
          const h = bins[k] > MAX_DRIFT_PX ? MAX_DRIFT_PX : bins[k];
          const py = baselineY - h;
          ctx.quadraticCurveTo(prevX, prevY, (prevX + px) * 0.5, (prevY + py) * 0.5);
          prevX = px;
          prevY = py;
        }
        ctx.quadraticCurveTo(prevX, prevY, endX, baselineY + 0.5);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    },

    _drawCardLedge(entry) {
      const ctx = entry.ctx;
      if (!ctx) return;
      ctx.clearRect(0, 0, entry.canvasW, entry.canvasH);

      // 1. Card snowdrift along y = 32px ridge
      this._drawLedgeDrift(
        ctx,
        entry.state,
        CARD_OVERHANG_X,
        CARD_BASELINE_Y,
        CARD_OVERHANG_X + entry.width,
        entry.driftGrad
      );

      // 2. Resting / inertia-rolling snowballs on this card
      const balls = entry.state.restingBalls;
      for (let i = 0; i < balls.length; i++) {
        const rb = balls[i];
        this._drawBall(ctx, CARD_OVERHANG_X + rb.x, cardBallCenterY(rb.r), rb.r, rb.angle);
      }

      // 3. Active finger-glued snowball on this card
      if (this._activeBall && this._activeBall.cardEntry === entry) {
        const ab = this._activeBall;
        this._drawBall(ctx, CARD_OVERHANG_X + ab.x, cardBallCenterY(ab.r), ab.r, ab.angle);
      }

      entry.dirty = false;
    },

    _draw() {
      const ctx = this._ctx;
      if (!ctx) return;
      ctx.clearRect(0, 0, this._vw, this._vh);

      // 1. Falling snowflakes via pre-rendered 16x16 sprite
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

      // 2. `#bottomNav` snowdrift + resting/active snowballs
      if (this._nav.visible) {
        this._drawLedgeDrift(ctx, navState, this._nav.left, this._nav.top, this._nav.right, this._driftGrad);
        const balls = navState.restingBalls;
        for (let i = 0; i < balls.length; i++) {
          const rb = balls[i];
          this._drawBall(ctx, this._nav.left + rb.x, this._nav.top - rb.r * 0.85, rb.r, rb.angle);
        }
        if (this._activeBall && this._activeBall.ledgeKind === 'nav') {
          const ab = this._activeBall;
          this._drawBall(ctx, this._nav.left + ab.x, this._nav.top - ab.r * 0.85, ab.r, ab.angle);
        }
      }

      // 3. Global soft-gravity falling snowballs (handed off from `#bottomNav` & all card ledges!)
      for (let i = 0; i < this._fallingBalls.length; i++) {
        const fb = this._fallingBalls[i];
        this._drawBall(ctx, fb.x, fb.y, fb.r, fb.angle);
      }

      // 4. Pre-allocated 48-slot spark burst pool via flakeSprite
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

      // 5. Render visible & dirty per-card interactive canvases (0% scroll jitter, 0% off-screen GPU waste!)
      for (let c = 0; c < this._cardLedges.length; c++) {
        const entry = this._cardLedges[c];
        if (!entry.inViewport || !entry.dirty) continue;
        this._drawCardLedge(entry);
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
