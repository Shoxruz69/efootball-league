/**
 * eFootball Superliga — Ultra-Light 60fps Motion Engine (window.Motion)
 * - Zero device vibration (audio feedback handled by window.UISound)
 * - Zero heavy 3D tilt, zero floating particle loops, zero absolute bottom-nav pill
 * - GPU-only helpers: countUp, observeStagger (max 8 @ 20ms), burstSuccess,
 *   updateSlidingTabs, animateProgressBars, collapseAndRemove, subtle tap feedback
 */
(function () {
  const Motion = {
    _tapBound: false,

    prefersReducedMotion() {
      try {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      } catch (e) {
        return false;
      }
    },

    /**
     * Smooth numeric Count-Up using requestAnimationFrame (380ms default)
     * @param {HTMLElement|string} elOrId
     * @param {number} target
     * @param {{ duration?: number, prefix?: string, suffix?: string, signed?: boolean, from?: number }} [opts]
     */
    countUp(elOrId, target, opts = {}) {
      const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
      if (!el) return;

      const end = Number(target);
      if (!Number.isFinite(end)) return;

      const duration = Number(opts.duration) > 0 ? Number(opts.duration) : 380;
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
     * Disabled 3D tilt (kept as safe no-op for API compatibility)
     */
    attachTilt() {},

    /**
     * Disabled absolute sliding pill on bottom nav (clean CSS transitions used instead)
     */
    updateLiquidNav() {
      const nav = document.getElementById('bottomNav');
      if (!nav) return;
      nav.classList.remove('has-liquid-pill');
      const oldPill = nav.querySelector('.bnav-liquid-pill');
      if (oldPill) oldPill.remove();
    },

    /**
     * Visible waterfall stagger for first 10 elements (35ms interval, 260ms GPU-only)
     * @param {HTMLElement|null} container
     * @param {string} selector
     * @param {{ stepMs?: number, maxItems?: number, className?: string }} [opts]
     */
    observeStagger(container, selector, opts = {}) {
      if (!container) return;
      const nodes = Array.from(container.querySelectorAll(selector));
      if (!nodes.length) return;

      const stepMs = Number(opts.stepMs) > 0 ? Number(opts.stepMs) : 35;
      const maxItems = Number(opts.maxItems) > 0 ? Math.min(Number(opts.maxItems), 10) : 10;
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
     * Emit 8 lightweight green-gold micro-confetti dots on match result success (620ms)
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
        const palette = ['#2de08a', '#ffb703', '#19c9ff', '#ffd166'];

        for (let i = 0; i < 8; i++) {
          const dot = document.createElement('span');
          dot.className = 'motion-confetti-dot';
          const angle = ((Math.PI * 2) / 8) * i + (Math.random() * 0.25 - 0.12);
          const dist = 42 + Math.random() * 34;
          const dx = Math.round(Math.cos(angle) * dist);
          const dy = Math.round(Math.sin(angle) * dist - 10);
          dot.style.left = `${Math.round(cx)}px`;
          dot.style.top = `${Math.round(cy)}px`;
          dot.style.background = palette[i % palette.length];
          dot.style.setProperty('--dx', `${dx}px`);
          dot.style.setProperty('--dy', `${dy}px`);
          layer.appendChild(dot);
        }

        document.body.appendChild(layer);
        setTimeout(() => layer.remove(), 660);
      } catch (e) {}
    },

    /**
     * Slide active indicator inside horizontal Admin sub-tab strip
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
          activeBtn.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'auto' });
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
     * Lightweight visual press feedback + subtle tap sound ONLY on primary CTA/action buttons
     */
    bindGlobalTapFeedback() {
      if (this._tapBound) return;
      this._tapBound = true;

      const primarySoundSel = '.pill.on, .admin-bento-card, .cup-banner-card, .hoc-entry-banner, .spectator-cta-btn, .admin-pay-approve-btn, .admin-pay-reject-btn, .admin-preview-pill-btn, .quick-tool-chip, .rules-cta-card';

      document.addEventListener('click', (e) => {
        const btn = e.target?.closest?.(primarySoundSel);
        if (!btn || btn.disabled || btn.closest('#bottomNav')) return;
        try { window.UISound?.tap(); } catch (err) {}
      }, { passive: true });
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
