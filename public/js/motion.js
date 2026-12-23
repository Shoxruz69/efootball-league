/**
 * eFootball Superliga — Global 60fps Motion Engine (window.Motion)
 * GPU-only utilities: countUp, 3D tilt, staggered observer, confetti burst,
 * liquid bottom nav indicator, admin sliding tab indicator, smooth collapse,
 * and zero-latency pointerdown haptic & ripple feedback.
 */
(function () {
  const Motion = {
    _tapBound: false,
    _navResizeBound: false,
    _lastHapticTs: 0,
    _activeNavView: 'standings',

    prefersReducedMotion() {
      try {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch (e) {
        return false;
      }
    },

    hapticLight() {
      const now = Date.now();
      if (now - this._lastHapticTs < 45) return;
      this._lastHapticTs = now;
      try {
        if (window.Telegram?.WebApp?.HapticFeedback?.impactOccurred) {
          window.Telegram.WebApp.HapticFeedback.impactOccurred('light');
        }
      } catch (e) {}
    },

    /**
     * Smooth numeric Count-Up using requestAnimationFrame (450ms default)
     * @param {HTMLElement|string} elOrId
     * @param {number} target
     * @param {{ duration?: number, prefix?: string, suffix?: string, signed?: boolean, from?: number }} [opts]
     */
    countUp(elOrId, target, opts = {}) {
      const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
      if (!el) return;

      const end = Number(target);
      if (!Number.isFinite(end)) return;

      const duration = Number(opts.duration) > 0 ? Number(opts.duration) : 450;
      const prefix = opts.prefix || '';
      const suffix = opts.suffix || '';
      const signed = Boolean(opts.signed);
      const start = Number.isFinite(Number(opts.from)) ? Number(opts.from) : 0;

      const formatNum = (val) => {
        const rounded = Math.round(val);
        if (signed && rounded > 0) return `${prefix}+${rounded}${suffix}`;
        return `${prefix}${rounded}${suffix}`;
      };

      if (this.prefersReducedMotion() || end === start) {
        el.textContent = formatNum(end);
        return;
      }

      const token = (Number(el.dataset.motionCountToken) || 0) + 1;
      el.dataset.motionCountToken = String(token);
      const startTime = performance.now();

      const step = (now) => {
        if (el.dataset.motionCountToken !== String(token) || !el.isConnected) return;
        const progress = Math.min((now - startTime) / duration, 1);
        const eased = 1 - Math.pow(1 - progress, 3);
        const current = start + (end - start) * eased;
        el.textContent = formatNum(current);
        if (progress < 1) {
          requestAnimationFrame(step);
        } else {
          el.textContent = formatNum(end);
        }
      };

      requestAnimationFrame(step);
    },

    /**
     * Pointer/touch 3D tilt + metallic foil highlight (maxDeg default 6deg)
     * @param {HTMLElement|null} el
     * @param {number} [maxDeg=6]
     */
    attachTilt(el, maxDeg = 6) {
      if (!el || this.prefersReducedMotion()) return;
      if (el.dataset.motionTiltBound === '1') return;
      el.dataset.motionTiltBound = '1';
      el.classList.add('motion-tilt-card');

      let foil = el.querySelector('.hoc-foil-sheen');
      if (!foil) {
        foil = document.createElement('div');
        foil.className = 'hoc-foil-sheen';
        foil.setAttribute('aria-hidden', 'true');
        el.appendChild(foil);
      }

      let rafId = null;
      let latestX = 0.5;
      let latestY = 0.5;

      const applyFrame = () => {
        rafId = null;
        const rx = (0.5 - latestY) * (maxDeg * 2);
        const ry = (latestX - 0.5) * (maxDeg * 2);
        el.style.transform = `perspective(820px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) scale3d(1.01, 1.01, 1)`;
        el.style.setProperty('--foil-x', `${Math.round(latestX * 100)}%`);
        el.style.setProperty('--foil-y', `${Math.round(latestY * 100)}%`);
      };

      const onMove = (ev) => {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const clientX = ev.touches ? ev.touches[0].clientX : ev.clientX;
        const clientY = ev.touches ? ev.touches[0].clientY : ev.clientY;
        latestX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        latestY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
        el.classList.add('is-tilting');
        if (!rafId) rafId = requestAnimationFrame(applyFrame);
      };

      const onReset = () => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        el.classList.remove('is-tilting');
        el.style.transform = '';
      };

      el.addEventListener('pointerdown', onMove, { passive: true });
      el.addEventListener('pointermove', onMove, { passive: true });
      el.addEventListener('pointerup', onReset, { passive: true });
      el.addEventListener('pointercancel', onReset, { passive: true });
      el.addEventListener('pointerleave', onReset, { passive: true });
    },

    /**
     * Progressive staggered entrance for lists, table rows, and cards
     * @param {HTMLElement|null} container
     * @param {string} selector
     * @param {{ stepMs?: number, maxItems?: number, className?: string }} [opts]
     */
    observeStagger(container, selector, opts = {}) {
      if (!container) return;
      const nodes = Array.from(container.querySelectorAll(selector));
      if (!nodes.length) return;

      const stepMs = Number(opts.stepMs) > 0 ? Number(opts.stepMs) : 28;
      const maxItems = Number(opts.maxItems) > 0 ? Number(opts.maxItems) : 12;
      const cls = opts.className || 'motion-stagger-in';

      if (this.prefersReducedMotion()) {
        nodes.forEach((n) => n.classList.remove(cls));
        return;
      }

      nodes.forEach((node, idx) => {
        if (idx < maxItems) {
          node.style.setProperty('--stagger-delay', `${idx * stepMs}ms`);
          node.classList.remove(cls);
          node.classList.add(cls);
        }
      });
    },

    /**
     * Emit 10 lightweight green-gold micro-confetti dots on match result success (700ms)
     * @param {HTMLElement|null} [anchorEl=null]
     */
    burstSuccess(anchorEl = null) {
      if (this.prefersReducedMotion()) return;
      try {
        let cx = window.innerWidth / 2;
        let cy = window.innerHeight * 0.42;
        if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
          const r = anchorEl.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            cx = r.left + r.width / 2;
            cy = r.top + r.height / 2;
          }
        }

        const layer = document.createElement('div');
        layer.className = 'motion-confetti-layer';
        const palette = ['#2de08a', '#ffb703', '#19c9ff', '#ffd166', '#34d399'];

        for (let i = 0; i < 10; i++) {
          const dot = document.createElement('span');
          dot.className = 'motion-confetti-dot';
          const angle = ((Math.PI * 2) / 10) * i + (Math.random() * 0.35 - 0.17);
          const dist = 46 + Math.random() * 44;
          const dx = Math.round(Math.cos(angle) * dist);
          const dy = Math.round(Math.sin(angle) * dist - 14);
          const rot = Math.round((Math.random() > 0.5 ? 1 : -1) * (110 + Math.random() * 140));
          dot.style.left = `${Math.round(cx)}px`;
          dot.style.top = `${Math.round(cy)}px`;
          dot.style.background = palette[i % palette.length];
          dot.style.setProperty('--dx', `${dx}px`);
          dot.style.setProperty('--dy', `${dy}px`);
          dot.style.setProperty('--rot', `${rot}deg`);
          layer.appendChild(dot);
        }

        document.body.appendChild(layer);
        setTimeout(() => layer.remove(), 760);
      } catch (e) {}
    },

    /**
     * Liquid Bottom Navigation sliding pill updater
     * @param {string} [activeView]
     */
    updateLiquidNav(activeView = null) {
      if (activeView) this._activeNavView = activeView;
      const nav = document.getElementById('bottomNav');
      if (!nav || nav.style.display === 'none') return;

      const targetBtn = nav.querySelector(`.pill[data-view="${this._activeNavView}"]`) || nav.querySelector('.pill.on');
      if (!targetBtn) return;

      let pill = nav.querySelector('.bnav-liquid-pill');
      if (!pill) {
        pill = document.createElement('div');
        pill.className = 'bnav-liquid-pill';
        pill.setAttribute('aria-hidden', 'true');
        nav.prepend(pill);
      }

      const positionPill = () => {
        if (!targetBtn.offsetWidth) return;
        nav.classList.add('has-liquid-pill');
        pill.style.width = `${targetBtn.offsetWidth}px`;
        pill.style.height = `${targetBtn.offsetHeight}px`;
        pill.style.transform = `translate3d(${targetBtn.offsetLeft}px, ${targetBtn.offsetTop}px, 0)`;
        pill.classList.add('is-ready');
      };

      requestAnimationFrame(positionPill);

      if (!this._navResizeBound) {
        this._navResizeBound = true;
        let resizeTimer = null;
        window.addEventListener('resize', () => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => this.updateLiquidNav(), 80);
        }, { passive: true });
      }
    },

    /**
     * Slide active indicator inside a horizontal tab strip (e.g. Admin quick tabs)
     * @param {HTMLElement|string} containerOrId
     * @param {string} activeSelector
     */
    updateSlidingTabs(containerOrId, activeSelector = '.is-active') {
      const wrap = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
      if (!wrap) return;
      const activeBtn = wrap.querySelector(activeSelector);
      const indicator = wrap.querySelector('.admin-sliding-indicator');
      if (!activeBtn || !indicator) return;

      requestAnimationFrame(() => {
        if (!activeBtn.offsetWidth) return;
        indicator.style.width = `${activeBtn.offsetWidth}px`;
        indicator.style.transform = `translate3d(${activeBtn.offsetLeft}px, 0, 0)`;
        indicator.classList.add('is-ready');
        try {
          activeBtn.scrollIntoView({ block: 'nearest', inline: 'center', behavior: this.prefersReducedMotion() ? 'auto' : 'smooth' });
        } catch (e) {}
      });
    },

    /**
     * Animate GPU scaleX progress bars inside a container
     * @param {HTMLElement|null} container
     */
    animateProgressBars(container) {
      if (!container) return;
      const fills = container.querySelectorAll('.profile-stat-bar-fill');
      if (!fills.length) return;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          fills.forEach((f) => f.classList.add('is-filled'));
        });
      });
    },

    /**
     * Smoothly collapse and remove a card element in 240ms
     * @param {HTMLElement|string|null} cardOrId
     * @param {Function} [onDone]
     * @returns {Promise<void>}
     */
    collapseAndRemove(cardOrId, onDone = null) {
      const el = typeof cardOrId === 'string' ? document.getElementById(cardOrId) : cardOrId;
      if (!el) {
        if (typeof onDone === 'function') onDone();
        return Promise.resolve();
      }
      if (this.prefersReducedMotion()) {
        el.remove();
        if (typeof onDone === 'function') onDone();
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        const rect = el.getBoundingClientRect();
        el.style.maxHeight = `${Math.max(rect.height, 40)}px`;
        void el.offsetHeight;
        el.classList.add('motion-collapsing');
        setTimeout(() => {
          try { el.remove(); } catch (e) {}
          if (typeof onDone === 'function') onDone();
          resolve();
        }, 240);
      });
    },

    /**
     * Delegated zero-latency tap feedback + haptic + subtle inner ripple on pointerdown
     */
    bindGlobalTapFeedback() {
      if (this._tapBound) return;
      this._tapBound = true;

      const interactiveSel = 'button, .pill, .bnav-item, .tab, .match-card, .admin-bento-card, .hoc-pressable, .cup-banner-card, .hoc-entry-banner, .table-row-clickable, .quick-tool-chip, .rules-cta-card';
      const rippleSel = '.pill, .admin-bento-card, .cup-banner-card, .hoc-entry-banner, .admin-quick-tool-btn, .admin-pay-approve-btn, .admin-pay-reject-btn, .spectator-cta-btn';
      let pressedEl = null;

      const clearPress = () => {
        if (pressedEl) {
          pressedEl.classList.remove('motion-pressing');
          pressedEl = null;
        }
      };

      document.addEventListener('pointerdown', (e) => {
        const target = e.target?.closest?.(interactiveSel);
        if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return;

        clearPress();
        pressedEl = target;
        target.classList.add('motion-pressing');
        this.hapticLight();

        if (!this.prefersReducedMotion() && target.matches(rippleSel)) {
          try {
            const rect = target.getBoundingClientRect();
            const size = Math.max(rect.width, rect.height, 44);
            target.classList.add('motion-ripple-host');
            const ripple = document.createElement('span');
            ripple.className = 'motion-tap-ripple';
            ripple.style.width = `${size}px`;
            ripple.style.height = `${size}px`;
            ripple.style.left = `${e.clientX - rect.left}px`;
            ripple.style.top = `${e.clientY - rect.top}px`;
            target.appendChild(ripple);
            setTimeout(() => ripple.remove(), 440);
          } catch (err) {}
        }
      }, { passive: true });

      document.addEventListener('pointerup', clearPress, { passive: true });
      document.addEventListener('pointercancel', clearPress, { passive: true });
      document.addEventListener('pointerleave', clearPress, { passive: true });
    }
  };

  window.Motion = Motion;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      Motion.bindGlobalTapFeedback();
      Motion.updateLiquidNav();
    });
  } else {
    Motion.bindGlobalTapFeedback();
    Motion.updateLiquidNav();
  }
})();
