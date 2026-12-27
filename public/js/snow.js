/**
 * eFootball Superliga — Interactive 60fps Winter Snow Physics Engine (`window.WinterSnow`)
 * - Single lightweight fixed <canvas id="winterSnowCanvas"> (zero per-flake DOM nodes)
 * - Strictly `pointer-events: none` + passive pointer listeners (0% scroll/tap interference)
 * - Pure 2D canvas fill (zero CSS blur, zero shadow animation, zero vibration)
 * - Respects `@media (prefers-reduced-motion: reduce)` and pauses RAF on `document.hidden`
 * - Features:
 *   1) Gentle falling snow (35-50 flakes scaled to screen width)
 *   2) 1D heightmap snowdrifts accumulating on dynamic UI ledges (`#bottomNav`, `[data-snow-ledge]`)
 *   3) Claude-style horizontal finger sweep along a ledge -> scoops snow into a growing snowball
 *      (3px -> 18px) -> rolls off edge or drops when large -> gravity (`vy += 0.42`) -> 8-12 snow
 *      sparks burst at screen bottom + subtle `UISound.snowDrop()`
 *   4) Independent Player toggle (`ef_winter_snow`) + Admin global kill-switch (`snowEnabled`)
 */
(function () {
  const STORAGE_KEY = 'ef_winter_snow';
  const BIN_SIZE = 6;
  const MAX_DRIFT_PX = 13;
  const LEDGE_HIT_BAND = 18;
  const GRAVITY = 0.42;
  const BURST_LIFE_MS = 550;

  const WinterSnow = {
    _canvas: null,
    _ctx: null,
    _rafId: null,
    _ledgeTimer: null,
    _rescanTimers: [],
    _initialized: false,
    _bound: false,
    _pausedHidden: false,
    _reducedMotion: false,
    _globalEnabled: true,
    _userEnabled: true,
    _vw: 0,
    _vh: 0,
    _dpr: 1,
    _lastFrameTs: 0,

    // Entities
    _flakes: [],
    _ledges: new Map(), // id -> { id, persistent, left, right, top, width, bins: Float32Array }
    _activeBall: null,  // { ledgeId, x, y, r, mass, vx, angle, sweptPx }
    _fallingBalls: [],  // [{ x, y, r, vx, vy, angle }]
    _bursts: [],        // [{ x, y, r, vx, vy, lifeMs, maxLifeMs, alpha }]
    _drag: null,        // { pointerId, ledgeId, startX, startY, lastX, lastY, active, vx }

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
      return {
        enabled: this.isEnabled(),
        globalEnabled: this._globalEnabled,
        userEnabled: this._userEnabled,
        reducedMotion: this._reducedMotion,
        running: Boolean(this._rafId),
        flakeCount: this._flakes.length,
        ledgeCount: this._ledges.size,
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

    onViewChange() {
      // Clear inner-card drifts while keeping persistent `#bottomNav` drift intact
      for (const [id, ledge] of this._ledges.entries()) {
        if (!ledge.persistent) {
          this._ledges.delete(id);
        }
      }
      if (this._activeBall) {
        const ledge = this._ledges.get(this._activeBall.ledgeId);
        if (!ledge) {
          this._activeBall = null;
          this._drag = null;
        }
      }
      this._scheduleLedgeRescans();
    },

    _scheduleLedgeRescans() {
      for (const tid of this._rescanTimers) clearTimeout(tid);
      this._rescanTimers = [];
      if (!this.isEnabled()) return;
      this._rescanTimers.push(setTimeout(() => this.refreshLedges(), 90));
      this._rescanTimers.push(setTimeout(() => this.refreshLedges(), 320));
      this._rescanTimers.push(setTimeout(() => this.refreshLedges(), 680));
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

      // Re-balance flake count for new width (35-50 flakes)
      this._seedFlakes(true);
    },

    _targetFlakeCount() {
      const w = this._vw || window.innerWidth || 390;
      return Math.max(35, Math.min(50, Math.round(w / 8.5)));
    },

    _createFlake(randomY = false) {
      const vw = this._vw || window.innerWidth || 390;
      const vh = this._vh || window.innerHeight || 720;
      const r = 1.2 + Math.random() * 2.2; // 1.2 .. 3.4 px
      return {
        x: Math.random() * vw,
        y: randomY ? Math.random() * vh : (-6 - Math.random() * 48),
        r,
        vy: 0.45 + Math.random() * 0.9, // 0.45 .. 1.35 px/frame
        vx: (Math.random() - 0.45) * 0.36,
        phase: Math.random() * Math.PI * 2,
        freq: 0.012 + Math.random() * 0.02,
        amp: 0.18 + Math.random() * 0.38,
        alpha: 0.35 + Math.random() * 0.5 // 0.35 .. 0.85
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
        this._activeBall = null;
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
        // Clamp delta so background tab resumes stay silky smooth
        const dtMs = Math.min(Math.max(rawDt, 4), 50);
        const dtScale = dtMs / 16.6667;

        this._update(dtMs, dtScale);
        this._draw();
        this._rafId = requestAnimationFrame(tick);
      };
      this._rafId = requestAnimationFrame(tick);

      if (!this._ledgeTimer) {
        this._ledgeTimer = setInterval(() => {
          if (this.isEnabled() && !document.hidden) {
            this.refreshLedges();
          }
        }, 450);
      }
    },

    _stopLoop() {
      if (this._rafId) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
      if (this._ledgeTimer) {
        clearInterval(this._ledgeTimer);
        this._ledgeTimer = null;
      }
    },

    _clearCanvas() {
      if (!this._ctx || !this._canvas) return;
      this._ctx.clearRect(0, 0, this._vw || this._canvas.width, this._vh || this._canvas.height);
    },

    /**
     * Scan visible UI ledges (`#bottomNav` + `[data-snow-ledge]` cards) and update their rects.
     */
    refreshLedges() {
      if (!this._initialized) return;
      const vw = this._vw || window.innerWidth || 390;
      const vh = this._vh || window.innerHeight || 720;

      // Collect candidate elements in priority order
      const seenEls = new Set();
      const candidates = [];

      const nav = document.getElementById('bottomNav');
      if (nav) {
        seenEls.add(nav);
        candidates.push({ id: 'bottom-nav', el: nav, persistent: true });
      }

      const tagged = document.querySelectorAll('[data-snow-ledge], .cup-banner-card, .hoc-entry-banner, .vip-profile-card, #pgPremiereCountdownCard');
      tagged.forEach((el, idx) => {
        if (!el || seenEls.has(el)) return;
        seenEls.add(el);
        const key = el.getAttribute('data-snow-ledge') || el.id || `ledge-${idx}`;
        candidates.push({ id: key, el, persistent: false });
      });

      const activeIds = new Set();

      for (const item of candidates) {
        const el = item.el;
        const rect = el.getBoundingClientRect();
        if (rect.width < 40 || rect.height < 16) continue;
        // Skip off-screen or tucked under sticky top header (< 56px)
        if (rect.top < 56 || rect.top > vh - 4 || rect.right <= 8 || rect.left >= vw - 8) continue;

        // Check computed visibility lightly
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.08) {
          continue;
        }

        // Inset slightly so snow hugs rounded card top corners nicely
        const inset = item.persistent ? 10 : 12;
        const left = Math.max(2, Math.round(rect.left + inset));
        const right = Math.min(vw - 2, Math.round(rect.right - inset));
        const width = right - left;
        if (width < 32) continue;

        const top = Math.round(rect.top);
        const binCount = Math.max(4, Math.ceil(width / BIN_SIZE));
        const existing = this._ledges.get(item.id);
        activeIds.add(item.id);

        if (existing) {
          existing.left = left;
          existing.right = right;
          existing.top = top;
          existing.width = width;
          if (Math.abs(existing.bins.length - binCount) > 2) {
            // Resample existing snow drift smoothly onto new bin count
            const nextBins = new Float32Array(binCount);
            const oldLen = existing.bins.length;
            for (let i = 0; i < binCount; i++) {
              const srcIdx = Math.min(oldLen - 1, Math.floor((i / binCount) * oldLen));
              nextBins[i] = existing.bins[srcIdx];
            }
            existing.bins = nextBins;
          }
        } else {
          const bins = new Float32Array(binCount);
          // Subtle natural starter snow dusting so ledges look alive & immediately sweepable
          const baseMin = item.persistent ? 2.4 : 1.4;
          const baseVar = item.persistent ? 2.4 : 1.6;
          const phaseA = Math.random() * 6.28;
          for (let i = 0; i < binCount; i++) {
            const t = i / Math.max(1, binCount - 1);
            // Taper smoothly at left/right corners
            const edgeFade = Math.sin(t * Math.PI);
            const wave = 0.55 + 0.45 * Math.sin(t * 7.5 + phaseA);
            bins[i] = Math.min(MAX_DRIFT_PX, (baseMin + baseVar * wave) * Math.pow(edgeFade, 0.45));
          }
          this._ledges.set(item.id, {
            id: item.id,
            persistent: item.persistent,
            left,
            right,
            top,
            width,
            bins
          });
        }
      }

      // Remove non-persistent ledges that are no longer visible (e.g. scrolled out or hidden)
      for (const [id, ledge] of this._ledges.entries()) {
        if (!activeIds.has(id) && !ledge.persistent) {
          this._ledges.delete(id);
        } else if (!activeIds.has(id) && ledge.persistent) {
          // Temporarily hide persistent ledge if bottomNav is hidden (e.g., Admin view)
          ledge.hidden = true;
        } else if (activeIds.has(id)) {
          ledge.hidden = false;
        }
      }
    },

    _addSnowToLedge(ledge, hitX, flakeR) {
      const bins = ledge.bins;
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
          // Edge taper on outermost bins
          const edgeCap = (k === 0 || k === len - 1) ? MAX_DRIFT_PX * 0.45 : MAX_DRIFT_PX;
          bins[k] = Math.min(edgeCap, bins[k] + weight * sp.factor);
        }
      }

      // Light slope relaxation so snow drift stays organically smooth
      const lo = Math.max(1, idx - 3);
      const hi = Math.min(len - 2, idx + 3);
      for (let i = lo; i <= hi; i++) {
        const avg = (bins[i - 1] + bins[i] * 2 + bins[i + 1]) * 0.25;
        bins[i] = bins[i] * 0.72 + avg * 0.28;
      }
    },

    _findLedgeNearPoint(clientX, clientY) {
      let best = null;
      let bestDist = LEDGE_HIT_BAND + 1;
      for (const ledge of this._ledges.values()) {
        if (ledge.hidden) continue;
        if (clientX < ledge.left - 16 || clientX > ledge.right + 16) continue;
        const dist = Math.abs(clientY - ledge.top);
        if (dist <= LEDGE_HIT_BAND && dist < bestDist) {
          best = ledge;
          bestDist = dist;
        }
      }
      return best;
    },

    _releaseActiveBall(vxOverride, vyInit) {
      const ball = this._activeBall;
      if (!ball) return;
      this._activeBall = null;
      this._fallingBalls.push({
        x: ball.x,
        y: ball.y,
        r: ball.r,
        vx: Math.max(-8, Math.min(8, Number.isFinite(vxOverride) ? vxOverride : ball.vx)),
        vy: Number.isFinite(vyInit) ? vyInit : -1.2,
        angle: ball.angle || 0
      });
    },

    _depositBallBack(ball) {
      if (!ball) return;
      const ledge = this._ledges.get(ball.ledgeId);
      if (!ledge || ledge.hidden) return;
      const cx = Math.max(ledge.left + 4, Math.min(ledge.right - 4, ball.x));
      this._addSnowToLedge(ledge, cx, Math.min(5, ball.r * 0.55));
    },

    _spawnBurst(x, y, ballRadius) {
      const count = 8 + Math.floor(Math.random() * 5); // 8 .. 12 sparks
      for (let i = 0; i < count; i++) {
        const spreadAngle = -Math.PI + (Math.PI * (i + 0.5)) / count + (Math.random() - 0.5) * 0.35;
        const speed = 1.6 + Math.random() * (2.2 + ballRadius * 0.12);
        this._bursts.push({
          x: x + (Math.random() - 0.5) * ballRadius * 0.7,
          y: y - 2,
          r: 1.4 + Math.random() * 2.2,
          vx: Math.cos(spreadAngle) * speed,
          vy: Math.sin(spreadAngle) * speed - 0.6,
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

      // Debounced ledge sync on scroll (both window and #mainContent)
      let scrollTimer = null;
      const onScroll = () => {
        if (!this.isEnabled()) return;
        if (scrollTimer) return;
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          this.refreshLedges();
        }, 110);
      };
      window.addEventListener('scroll', onScroll, { passive: true, capture: true });

      // Pause RAF when hidden to preserve CPU & battery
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

      // Non-blocking passive pointer listeners for horizontal snowball sweeping
      document.addEventListener('pointerdown', (ev) => {
        if (!this.isEnabled() || ev.isPrimary === false) return;
        // Do not interfere when a modal overlay is open on top of the canvas
        if (document.querySelector('.modal-overlay.show')) return;
        const ledge = this._findLedgeNearPoint(ev.clientX, ev.clientY);
        if (!ledge) return;
        this._drag = {
          pointerId: ev.pointerId,
          ledgeId: ledge.id,
          startX: ev.clientX,
          startY: ev.clientY,
          lastX: ev.clientX,
          lastY: ev.clientY,
          active: false,
          vx: 0
        };
      }, { passive: true });

      document.addEventListener('pointermove', (ev) => {
        if (!this._drag || ev.pointerId !== this._drag.pointerId) return;
        if (!this.isEnabled()) {
          this._drag = null;
          this._activeBall = null;
          return;
        }

        const ledge = this._ledges.get(this._drag.ledgeId);
        if (!ledge || ledge.hidden) {
          this._drag = null;
          this._activeBall = null;
          return;
        }

        const totalDx = ev.clientX - this._drag.startX;
        const totalDy = ev.clientY - this._drag.startY;
        const stepX = ev.clientX - this._drag.lastX;

        if (!this._drag.active) {
          // Vertical scroll gesture -> immediately yield without touching scroll!
          if (Math.abs(totalDy) > 10 && Math.abs(totalDy) >= Math.abs(totalDx)) {
            this._drag = null;
            return;
          }
          // Horizontal sweep along the snow ledge -> start snowball!
          if (Math.abs(totalDx) >= 7 && Math.abs(totalDx) > Math.abs(totalDy)) {
            this._drag.active = true;
            this._activeBall = {
              ledgeId: ledge.id,
              x: ev.clientX,
              y: ledge.top - 4,
              r: 3.2,
              mass: 0.4,
              vx: 0,
              angle: 0,
              sweptPx: 0
            };
          } else {
            return;
          }
        }

        if (this._activeBall && Math.abs(stepX) > 0.2) {
          const prevX = this._drag.lastX;
          const currX = ev.clientX;
          const xMin = Math.min(prevX, currX);
          const xMax = Math.max(prevX, currX);

          // Scoop snow bins passed under the finger/cursor
          const bStart = Math.max(0, Math.floor((xMin - ledge.left) / BIN_SIZE));
          const bEnd = Math.min(ledge.bins.length - 1, Math.floor((xMax - ledge.left) / BIN_SIZE));
          let scooped = 0;
          for (let b = bStart; b <= bEnd; b++) {
            const h = ledge.bins[b];
            if (h > 0.05) {
              const take = h * 0.92;
              ledge.bins[b] = Math.max(0, h - take);
              scooped += take;
            }
          }

          this._activeBall.mass += scooped * 0.9 + Math.abs(stepX) * 0.045;
          this._activeBall.sweptPx += Math.abs(stepX);
          this._activeBall.r = Math.min(18, 3.2 + Math.sqrt(this._activeBall.mass) * 1.15);
          this._activeBall.x = currX;
          this._activeBall.y = ledge.top - this._activeBall.r * 0.85;
          this._activeBall.vx = this._activeBall.vx * 0.55 + stepX * 0.45;
          this._activeBall.angle += stepX / Math.max(4, this._activeBall.r);
          this._drag.vx = this._activeBall.vx;

          // Condition 2: Pushed off left or right edge of ledge -> gravity drop!
          if (currX < ledge.left - 4 || currX > ledge.right + 4) {
            const outVx = currX < ledge.left ? Math.min(-1.8, this._activeBall.vx * 0.6) : Math.max(1.8, this._activeBall.vx * 0.6);
            this._releaseActiveBall(outVx, -1.1);
            this._drag = null;
            return;
          }

          // Condition 1b: Oversized snowball pushed further -> tumbles off naturally!
          if (this._activeBall.r >= 15.5 && this._activeBall.sweptPx >= 115) {
            this._releaseActiveBall(this._activeBall.vx * 0.55, -1.7);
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
          const ledge = this._ledges.get(ball.ledgeId);
          const offEdge = !ledge || ball.x < ledge.left - 2 || ball.x > ledge.right + 2;
          // Condition 1a: Large snowball (>= 13px) released -> falls with gravity!
          if (ball.r >= 13 || offEdge) {
            this._releaseActiveBall(vx * 0.45, -1.3);
          } else {
            this._activeBall = null;
            this._depositBallBack(ball);
          }
        }
      };

      document.addEventListener('pointerup', finishPointer, { passive: true });
      document.addEventListener('pointercancel', finishPointer, { passive: true });
    },

    _update(dtMs, dtScale) {
      const vw = this._vw || 390;
      const vh = this._vh || 720;

      // 1. Update falling snowflakes & accumulate on visible ledges
      for (let i = 0; i < this._flakes.length; i++) {
        const f = this._flakes[i];
        const prevY = f.y;
        f.phase += f.freq * dtScale;
        f.x += (f.vx + Math.sin(f.phase) * f.amp) * dtScale;
        f.y += f.vy * dtScale;

        // Horizontal wrap
        if (f.x < -8) f.x = vw + 6;
        else if (f.x > vw + 8) f.x = -6;

        // Check collision with visible ledges
        let landed = false;
        if (f.y > 56 && f.y < vh) {
          for (const ledge of this._ledges.values()) {
            if (ledge.hidden) continue;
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

      // 2. Update gravity-falling snowballs
      for (let i = this._fallingBalls.length - 1; i >= 0; i--) {
        const b = this._fallingBalls[i];
        b.vy += GRAVITY * dtScale;
        b.x += b.vx * dtScale;
        b.y += b.vy * dtScale;
        b.angle += (b.vx * 0.08 + 0.05) * dtScale;

        if (b.y + b.r >= vh - 2) {
          this._spawnBurst(b.x, vh - 2, b.r);
          this._fallingBalls.splice(i, 1);
        } else if (b.x < -40 || b.x > vw + 40) {
          this._fallingBalls.splice(i, 1);
        }
      }

      // 3. Update bottom burst sparks (550ms fade)
      for (let i = this._bursts.length - 1; i >= 0; i--) {
        const p = this._bursts[i];
        p.lifeMs -= dtMs;
        if (p.lifeMs <= 0) {
          this._bursts.splice(i, 1);
          continue;
        }
        p.vy += 0.14 * dtScale;
        p.x += p.vx * dtScale;
        p.y += p.vy * dtScale;
      }
    },

    _drawSnowball(ctx, b) {
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.angle || 0);

      // Soft 3D spherical snow gradient (pure GPU-fast fill for 60fps Android WebView)
      const grad = ctx.createRadialGradient(-b.r * 0.3, -b.r * 0.32, b.r * 0.12, 0, 0, b.r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.68, '#eaf5ff');
      grad.addColorStop(1, 'rgba(186, 224, 255, 0.92)');

      ctx.beginPath();
      ctx.arc(0, 0, b.r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();

      // Subtle inner snow texture speck so rotation is visible
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.beginPath();
      ctx.arc(-b.r * 0.28, -b.r * 0.28, Math.max(1, b.r * 0.22), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(165, 208, 245, 0.55)';
      ctx.beginPath();
      ctx.arc(b.r * 0.25, b.r * 0.22, Math.max(0.9, b.r * 0.16), 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    },

    _drawLedgeDrift(ctx, ledge) {
      if (ledge.hidden) return;
      const bins = ledge.bins;
      const len = bins.length;
      if (len < 2) return;

      // Render contiguous non-empty snow segments cleanly via quadraticCurveTo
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

        // Crisp pure-white top snow ridge stroke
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

      // 2. Accumulated snowdrifts on visible ledges
      for (const ledge of this._ledges.values()) {
        this._drawLedgeDrift(ctx, ledge);
      }

      // 3. Active finger-swept snowball
      if (this._activeBall) {
        this._drawSnowball(ctx, this._activeBall);
      }

      // 4. Falling snowballs under gravity
      for (let i = 0; i < this._fallingBalls.length; i++) {
        this._drawSnowball(ctx, this._fallingBalls[i]);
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
