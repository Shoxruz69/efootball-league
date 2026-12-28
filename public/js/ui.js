/**
 * Reusable Dark-Mode UI Feedback & Dialog Helper
 * Replaces all native alert(), confirm(), and prompt() calls.
 * Also handles Render Free Tier cold-start waking indicator.
 */
const UI = {
  _getToastContainer() {
    let container = document.getElementById('uiToastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'uiToastContainer';
      container.className = 'ui-toast-container';
      container.setAttribute('aria-live', 'polite');
      container.setAttribute('aria-atomic', 'false');
      document.body.appendChild(container);
    }
    return container;
  },

  _getIconSvg(type) {
    if (type === 'success') {
      return '<svg class="i" viewBox="0 0 24 24"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
    }
    if (type === 'error') {
      return '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
    }
    if (type === 'warning') {
      return '<svg class="i" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
    }
    return '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
  },

  /**
   * Show non-blocking dark-mode toast notification.
   * @param {string} message
   * @param {'info'|'success'|'error'|'warning'} [type='info']
   * @param {number} [duration=3600]
   */
  toast(message, type = 'info', duration = 3600) {
    if (!message) return;
    const validTypes = ['info', 'success', 'error', 'warning'];
    const safeType = validTypes.includes(type) ? type : 'info';
    const container = this._getToastContainer();

    // Limit concurrent toasts to 3
    while (container.children.length >= 3) {
      container.firstElementChild.remove();
    }

    const toastEl = document.createElement('div');
    toastEl.className = `ui-toast ui-toast-${safeType}`;
    toastEl.setAttribute('role', safeType === 'error' ? 'alert' : 'status');

    const iconWrap = document.createElement('span');
    iconWrap.className = 'ui-toast-icon';
    iconWrap.innerHTML = this._getIconSvg(safeType);

    const textEl = document.createElement('span');
    textEl.className = 'ui-toast-text';
    textEl.textContent = String(message);

    toastEl.appendChild(iconWrap);
    toastEl.appendChild(textEl);
    container.appendChild(toastEl);

    if (safeType === 'success') {
      try { window.UISound?.success(); } catch (e) {}
    }

    let dismissed = false;
    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      toastEl.classList.add('closing');
      setTimeout(() => toastEl.remove(), 220);
    };

    toastEl.addEventListener('click', dismiss);
    if (duration > 0) {
      setTimeout(dismiss, duration);
    }
  },

  /**
   * Show dark-mode confirmation modal dialog.
   * @param {string} message
   * @param {object} [options]
   * @returns {Promise<boolean>}
   */
  confirm(message, options = {}) {
    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    const {
      title = tr('ui.common.confirm', 'Tasdiqlash'),
      confirmText = tr('ui.common.confirm', 'Tasdiqlash'),
      cancelText = tr('ui.common.cancel', 'Bekor qilish'),
      danger = false
    } = options;

    return new Promise((resolve) => {
      const prevFocused = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay ui-dialog-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      const dialog = document.createElement('div');
      dialog.className = 'modal-dialog ui-dialog-card';

      const iconWrap = document.createElement('div');
      iconWrap.className = `modal-icon-wrap ${danger ? 'ui-icon-danger' : ''}`;
      iconWrap.innerHTML = this._getIconSvg(danger ? 'warning' : 'info');

      const heading = document.createElement('h3');
      heading.textContent = title;

      const body = document.createElement('p');
      body.textContent = String(message || '');

      const actions = document.createElement('div');
      actions.className = 'ui-dialog-actions';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'pill ui-dialog-btn';
      cancelBtn.textContent = cancelText;

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = danger ? 'pill ui-dialog-btn ui-btn-danger-solid' : 'pill on ui-dialog-btn';
      confirmBtn.textContent = confirmText;

      actions.appendChild(cancelBtn);
      actions.appendChild(confirmBtn);

      dialog.appendChild(iconWrap);
      dialog.appendChild(heading);
      dialog.appendChild(body);
      dialog.appendChild(actions);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKeyDown);
        overlay.classList.add('closing');
        setTimeout(() => {
          overlay.remove();
          if (prevFocused && typeof prevFocused.focus === 'function') {
            try { prevFocused.focus(); } catch (e) {}
          }
        }, 180);
        resolve(result);
      };

      const onKeyDown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        }
      };

      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) finish(false);
      });
      cancelBtn.addEventListener('click', () => finish(false));
      confirmBtn.addEventListener('click', () => finish(true));
      document.addEventListener('keydown', onKeyDown);

      setTimeout(() => confirmBtn.focus(), 30);
    });
  },

  /**
   * Show dark-mode prompt modal dialog.
   * @param {string} message
   * @param {string|number} [defaultValue='']
   * @param {object} [options]
   * @returns {Promise<string|null>}
   */
  prompt(message, defaultValue = '', options = {}) {
    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    const {
      title = tr('ui.common.enterInfo', "Ma'lumot kiriting"),
      placeholder = '',
      confirmText = tr('ui.common.save', 'Saqlash'),
      cancelText = tr('ui.common.cancel', 'Bekor qilish'),
      inputType = 'text',
      min = null,
      max = null
    } = options;

    return new Promise((resolve) => {
      const prevFocused = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay ui-dialog-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');

      const dialog = document.createElement('div');
      dialog.className = 'modal-dialog ui-dialog-card';

      const heading = document.createElement('h3');
      heading.textContent = title;

      const body = document.createElement('p');
      body.textContent = String(message || '');

      const form = document.createElement('form');

      const input = document.createElement('input');
      input.type = inputType;
      input.className = 'form-control ui-prompt-input';
      input.value = defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : '';
      input.placeholder = placeholder;
      input.autocomplete = 'off';
      if (min !== null) input.min = String(min);
      if (max !== null) input.max = String(max);

      const actions = document.createElement('div');
      actions.className = 'ui-dialog-actions';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'pill ui-dialog-btn';
      cancelBtn.textContent = cancelText;

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.className = 'pill on ui-dialog-btn';
      submitBtn.textContent = confirmText;

      actions.appendChild(cancelBtn);
      actions.appendChild(submitBtn);
      form.appendChild(input);
      form.appendChild(actions);

      dialog.appendChild(heading);
      dialog.appendChild(body);
      dialog.appendChild(form);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKeyDown);
        overlay.classList.add('closing');
        setTimeout(() => {
          overlay.remove();
          if (prevFocused && typeof prevFocused.focus === 'function') {
            try { prevFocused.focus(); } catch (e) {}
          }
        }, 180);
        resolve(val);
      };

      const onKeyDown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      };

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        finish(input.value);
      });
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) finish(null);
      });
      cancelBtn.addEventListener('click', () => finish(null));
      document.addEventListener('keydown', onKeyDown);

      setTimeout(() => {
        input.focus();
        try { input.select(); } catch (e) {}
      }, 30);
    });
  },

  /**
   * Show Render Free Tier cold-start waking message when a request takes > 4s.
   */
  showColdStartBanner() {
    const wakingText = window.I18n
      ? I18n.t('ui.common.serverWaking', {}, "Server uyg'onmoqda, biroz kuting...")
      : "Server uyg'onmoqda, biroz kuting...";
    document.querySelectorAll('.loading-status-text').forEach((el) => {
      el.textContent = wakingText;
    });

    let banner = document.getElementById('uiColdStartBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'uiColdStartBanner';
      banner.className = 'ui-cold-start-banner';
      banner.setAttribute('role', 'status');
      banner.innerHTML = `
        <span class="ui-mini-spinner" aria-hidden="true"></span>
        <span>${this.escape(wakingText)}</span>
      `;
      document.body.appendChild(banner);
    } else {
      const span = banner.querySelector('span:last-child');
      if (span) span.textContent = wakingText;
    }
    banner.classList.add('visible');
  },

  hideColdStartBanner() {
    const banner = document.getElementById('uiColdStartBanner');
    if (banner) {
      banner.classList.remove('visible');
    }
  },

  escape(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  },

  /**
   * Reusable custom dark-mode modal helper (UI.modal).
   */
  modal(id, bodyHtml, { maxWidth = '440px', zIndex = null } = {}) {
    this.closeModal(id);
    try { window.UISound?.tap(); } catch (e) {}
    const zStyle = zIndex ? `style="z-index:${Number(zIndex)};"` : '';
    const html = `
      <div class="modal-overlay ui-custom-modal" id="${this.escape(id)}" ${zStyle} onclick="if(event.target===this) UI.closeModal('${this.escape(id)}')">
        <div class="modal-dialog" style="max-width: ${this.escape(maxWidth)}; width: 94%;">
          ${bodyHtml}
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  /**
   * UEFA / Sofascore TV-Broadcast Scoreboard Capsule ([ 6 ] : [ 4 ] or [ VS ])
   * Shared by MatchesView and ProfileView round results.
   */
  scoreBoardPillHtml(match, { postponedLabel = null } = {}) {
    const m = match || {};
    const status = String(m.status || 'scheduled');
    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);

    if (status === 'postponed') {
      const lbl = postponedLabel || tr('ui.matches.postponedShort', 'QOLD.');
      return `<div class="score-board-pill is-postponed"><span class="sb-tag">${this.escape(lbl)}</span></div>`;
    }
    if (status === 'cancelled') {
      return `<div class="score-board-pill is-cancelled"><span class="sb-tag">— : —</span></div>`;
    }

    const hRaw = m.home_score;
    const aRaw = m.away_score;
    const hNum = (hRaw !== null && hRaw !== undefined && hRaw !== '') ? Number(hRaw) : NaN;
    const aNum = (aRaw !== null && aRaw !== undefined && aRaw !== '') ? Number(aRaw) : NaN;
    const hasFiniteScores = Number.isFinite(hNum) && Number.isFinite(aNum);
    const isScoredStatus = (
      status === 'finished' ||
      status === 'confirmed' ||
      status === 'completed' ||
      status === 'submitted' ||
      m.submission_status === 'confirmed' ||
      Boolean(m.winner_side)
    );

    if (hasFiniteScores && isScoredStatus) {
      let homeCls = 'is-draw';
      let awayCls = 'is-draw';
      if (hNum > aNum) {
        homeCls = 'is-win';
        awayCls = 'is-lose';
      } else if (aNum > hNum) {
        homeCls = 'is-lose';
        awayCls = 'is-win';
      }
      return `<div class="score-board-pill"><span class="sb-num ${homeCls}">${this.escape(hNum)}</span><span class="sb-sep">:</span><span class="sb-num ${awayCls}">${this.escape(aNum)}</span></div>`;
    }

    return `<div class="score-board-pill is-vs"><span class="sb-vs">VS</span></div>`;
  },

  closeModal(id) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('closing');
      setTimeout(() => el.remove(), 170);
    }
  },

  /**
   * Unified Lucide SVG icon system (stroke-width="2", zero emojis across entire app)
   */
  _lucidePaths: {
    trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
    'shield-check': '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    swords: '<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" y1="19" x2="19" y2="13"/><line x1="16" y1="16" x2="20" y2="20"/><line x1="19" y1="21" x2="21" y2="19"/><polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5"/><line x1="5" y1="14" x2="9" y2="18"/><line x1="7" y1="17" x2="4" y2="20"/><line x1="3" y1="19" x2="5" y2="21"/>',
    'calendar-days': '<rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    'message-circle': '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    crown: '<path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z"/><path d="M5 21h14"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    unlock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    video: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    'check-circle': '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/>',
    'alert-triangle': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    'alert-circle': '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    award: '<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    'refresh-cw': '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    send: '<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
    'file-text': '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
    'git-branch': '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    'bar-chart-2': '<line x1="18" x2="18" y1="20" y2="10"/><line x1="12" x2="12" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="14"/>',
    ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    'image-plus': '<path d="M16 5h6"/><path d="M19 2v6"/><path d="M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/><circle cx="9" cy="9" r="2"/>',
    'scroll-text': '<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
    'calendar-range': '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M3 10h18"/><path d="M8 2v4"/><path d="M17 14h-6"/><path d="M13 18H7"/><path d="M7 14h.01"/><path d="M17 18h.01"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    'at-sign': '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
    ticket: '<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2"/><path d="M13 17v2"/><path d="M13 11v2"/>',
    activity: '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
    cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
    brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.599 6.5a3 3 0 0 0 .399-1.375"/><path d="M6.003 5.125A3 3 0 0 0 6.401 6.5"/><path d="M3.477 10.896a4 4 0 0 1 .585-.396"/><path d="M19.938 10.5a4 4 0 0 1 .585.396"/><path d="M6 18a4 4 0 0 1-1.967-.516"/><path d="M19.967 17.484A4 4 0 0 1 18 18"/>',
    'trash-2': '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
    'share-2': '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',
    sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>',
    'volume-2': '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    'volume-x': '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
    snowflake: '<line x1="2" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="22"/><path d="m20 16-4-4 4-4"/><path d="m4 8 4 4-4 4"/><path d="m16 4-4 4-4-4"/><path d="m8 20 4-4 4 4"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
    zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>'
  },

  /**
   * Detect iOS / iPadOS / iOS Safari / Telegram iOS WebView safely.
   */
  isIOSWebView() {
    try {
      const ua = navigator.userAgent || '';
      const platform = navigator.platform || '';
      const isIOSDevice = /iPad|iPhone|iPod/i.test(ua) ||
        (platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
      const tgPlatform = String(window.Telegram?.WebApp?.platform || '').toLowerCase();
      return Boolean(isIOSDevice || tgPlatform === 'ios');
    } catch (e) {
      return false;
    }
  },

  /**
   * Client-side Canvas image compression (reduces 3-7 MB mobile screenshots to ~150-250 KB JPEG).
   * Preserves crisp text/scores for OCR & Telegram uploads; silently falls back to original file on any error.
   * @param {File} file
   * @param {{ maxWidth?: number, maxHeight?: number, quality?: number, minSizeBytes?: number }} [opts]
   * @returns {Promise<File>}
   */
  async compressImage(file, opts = {}) {
    try {
      if (!file || typeof file !== 'object') return file;
      const mime = String(file.type || '').toLowerCase();
      if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mime)) {
        return file;
      }
      const minSizeBytes = Number(opts.minSizeBytes) > 0 ? Number(opts.minSizeBytes) : 250 * 1024;
      if (Number(file.size) > 0 && file.size <= minSizeBytes) {
        return file;
      }

      const maxWidth = Number(opts.maxWidth) > 0 ? Number(opts.maxWidth) : 1280;
      const maxHeight = Number(opts.maxHeight) > 0 ? Number(opts.maxHeight) : 1280;
      const quality = (Number(opts.quality) > 0 && Number(opts.quality) <= 1) ? Number(opts.quality) : 0.78;

      const objectUrl = URL.createObjectURL(file);
      let img;
      try {
        img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load failed'));
          el.src = objectUrl;
        });
      } finally {
        try { URL.revokeObjectURL(objectUrl); } catch (e) {}
      }

      const srcW = img.naturalWidth || img.width || 0;
      const srcH = img.naturalHeight || img.height || 0;
      if (!srcW || !srcH) return file;

      const ratio = Math.min(1, maxWidth / srcW, maxHeight / srcH);
      const dstW = Math.max(1, Math.round(srcW * ratio));
      const dstH = Math.max(1, Math.round(srcH * ratio));

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;

      ctx.fillStyle = '#050508';
      ctx.fillRect(0, 0, dstW, dstH);
      ctx.drawImage(img, 0, 0, dstW, dstH);

      const blob = await new Promise((resolve) => {
        try {
          canvas.toBlob((b) => resolve(b), 'image/jpeg', quality);
        } catch (e) {
          resolve(null);
        }
      });

      if (!blob || !blob.size || blob.size >= file.size) {
        return file;
      }

      const baseName = String(file.name || 'image').replace(/\.[^.]+$/, '');
      const jpegName = `${baseName}.jpg`;
      return typeof File === 'function'
        ? new File([blob], jpegName, { type: 'image/jpeg', lastModified: Date.now() })
        : blob;
    } catch (e) {
      return file;
    }
  },

  /**
   * Convert a data:image/png;base64,... URL into a PNG File object without fetch().
   */
  dataUrlToPngFile(dataUrl, filename = 'efootball_image.png') {
    const parts = String(dataUrl || '').split(',');
    if (parts.length < 2) throw new Error('Invalid image data URL');
    const mimeMatch = parts[0].match(/data:([^;]+);/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const binStr = atob(parts[1]);
    const len = binStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mime });
    return typeof File === 'function'
      ? new File([blob], filename, { type: mime })
      : blob;
  },

  icon(name, size = 16, extraClass = '') {
    const inner = this._lucidePaths[name] || this._lucidePaths['alert-circle'];
    const cls = extraClass ? `i ${extraClass}` : 'i';
    return `<svg class="${cls}" width="${size}" height="${size}" style="width:${size}px;height:${size}px;" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  },

  /**
   * Neutral gray Lucide 'ban' SVG badge for withdrawn / expelled teams.
   */
  withdrawnBadgeHtml(size = 24) {
    const iconSize = Math.max(12, Math.round(size * 0.58));
    const ariaLbl = window.I18n ? I18n.t('ui.standings.withdrawnBadge', {}, 'Chetlatilgan') : 'Chetlatilgan';
    return `<span class="club-ban-badge" style="width:${size}px;height:${size}px;" aria-label="${this.escape(ariaLbl)}">${this.icon('ban', iconSize)}</span>`;
  },

  /**
   * Render reigning champion rotating title badges + optional direct ChL ticket badge (zero emojis, pure Lucide SVG).
   * @param {Array} titles
   * @param {boolean} uclDirectQualified
   * @param {{ compact?: boolean }} [options]
   */
  reigningTitleBadgesHtml(titles = [], uclDirectQualified = false, options = {}) {
    const compact = options.compact !== false;
    const micro = Boolean(options.micro);
    const list = Array.isArray(titles) ? titles : [];
    const parts = [];
    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);

    for (const t of list) {
      const kind = t.kind || (t.title_key === 'ucl' ? 'ucl' : (t.title_key === 'challenge' ? 'challenge' : 'league'));
      let cls = 'title-badge-league';
      let iconName = 'award';
      if (kind === 'ucl') {
        cls = 'title-badge-ucl';
        iconName = 'trophy';
      } else if (kind === 'challenge') {
        cls = 'title-badge-challenge';
        iconName = 'shield';
      }
      let text = window.I18n?.localizeTitle
        ? I18n.localizeTitle(t, compact)
        : (compact ? (t.short_label || t.label || kind) : (t.label || t.short_label || kind));
      if (micro) {
        const tk = String(t.title_key || '');
        if (tk.startsWith('league_')) {
          text = tk.replace('league_', '').toUpperCase();
        } else if (tk === 'ucl') {
          text = 'ChL';
        } else if (tk === 'challenge') {
          text = 'CH';
        }
      }
      const fullTitle = window.I18n?.localizeTitle ? I18n.localizeTitle(t, false) : (t.label || text);
      const sizeCls = micro ? 'is-compact is-micro' : (compact ? 'is-compact' : 'is-full');
      parts.push(
        `<span class="title-badge-pill ${cls} ${sizeCls}" title="${this.escape(fullTitle)}">` +
        `${this.icon(iconName, micro ? 9 : (compact ? 10 : 12))}` +
        `<span>${this.escape(text)}</span>` +
        `</span>`
      );
    }

    if (uclDirectQualified) {
      const tooltip = tr('ui.titles.chlTicketTooltip', "Keyingi mavsum Chempionlar Ligasiga to'g'ridan-to'g'ri yo'llanma");
      const label = (micro || compact) ? tr('ui.titles.chlTicketShort', 'ChL') : tr('ui.titles.chlTicket', "ChL yo'llanmasi");
      const sizeCls = micro ? 'is-compact is-micro' : (compact ? 'is-compact' : 'is-full');
      parts.push(
        `<span class="title-badge-pill title-badge-chl-ticket ${sizeCls}" title="${this.escape(tooltip)}">` +
        `${this.icon('ticket', micro ? 9 : (compact ? 10 : 12))}` +
        `<span>${this.escape(label)}</span>` +
        `</span>`
      );
    }

    return parts.join('');
  },

  /**
   * Normalize club search query (strips apostrophes, hyphens, accents) so
   * e.g. "sogdiyona" matches "So'g'diyona", "qoqon" matches "Qo'qon-1912",
   * "al hilal" matches "Al Hilol", "pakhtakor" matches "Paxtakor".
   */
  normalizeClubQuery(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/['`‘’ʻʼ\-_.]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  },

  /**
   * Check whether a club matches a user search query.
   */
  matchesClubSearch(club, rawQuery) {
    const q = this.normalizeClubQuery(rawQuery);
    if (!q) return true;
    const hay = this.normalizeClubQuery([
      club.name,
      club.city,
      club.shortName,
      club.category,
      club.league,
      club.country,
      club.id === 'hil' ? 'al hilal' : '',
      club.id === 'paxtakor' ? 'pakhtakor' : '',
      club.id === 'okmk' ? 'agmk' : '',
      club.id === 'buxoro' ? 'bukhara' : '',
      club.id === 'sogdiyona' ? 'sogdiana' : '',
      club.id === 'surxon' ? 'surkhon' : '',
      club.id === 'xorazm' ? 'khorezm' : '',
      club.id === 'qoqon_1912' ? 'kokand' : ''
    ].filter(Boolean).join(' '));
    return hay.includes(q);
  },

  /**
   * Compute crisp 3-letter monogram (e.g. PAX, NEF, NAS, RMA) for shield fallback.
   */
  clubMonogram(clubName, shortName = '') {
    const cleanShort = String(shortName || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 3);
    if (cleanShort.length >= 2) return cleanShort;
    const cleaned = String(clubName || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/['`‘’ʻʼ]/g, '')
      .trim();
    if (!cleaned) return 'EF';
    const words = cleaned.split(/[\s\-]+/).filter(Boolean);
    if (words.length >= 3) {
      return (words[0][0] + words[1][0] + words[2][0]).toUpperCase();
    }
    if (words.length === 2) {
      const a = words[0].replace(/[^a-zA-Z0-9]/g, '');
      const b = words[1].replace(/[^a-zA-Z0-9]/g, '');
      if (a.length <= 2) return (a + b).slice(0, 3).toUpperCase();
      return (a.slice(0, 2) + b.slice(0, 1)).toUpperCase();
    }
    return words[0].replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'EF';
  },

  /**
   * Render an inline SVG shield crest with 3-letter club monogram in the club's official color.
   */
  clubShieldSvgHtml(clubName, color = '#19c9ff', size = 26, shortName = '', hidden = false) {
    const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(color || '')) ? color : '#19c9ff';
    const mono = this.clubMonogram(clubName, shortName);
    const displayStyle = hidden ? 'display:none;' : 'display:inline-flex;';
    const fontSize = mono.length >= 3 ? 11.5 : 13;
    return `
      <span class="club-shield-fallback" style="${displayStyle}width:${size}px;height:${size}px;" aria-label="${this.escape(clubName || mono)}">
        <svg viewBox="0 0 40 44" width="${size}" height="${size}" aria-hidden="true">
          <path d="M20 2 L36 7.5 V21.5 C36 31.8 29.2 38.6 20 42 C10.8 38.6 4 31.8 4 21.5 V7.5 Z" fill="${safeColor}" stroke="rgba(255,255,255,0.42)" stroke-width="2" stroke-linejoin="round"/>
          <path d="M20 4.6 L33.5 9.2 V21.4 C33.5 30.2 27.6 36.1 20 39.1 C12.4 36.1 6.5 30.2 6.5 21.4 V9.2 Z" fill="rgba(5,8,20,0.34)"/>
          <text x="20" y="25.5" text-anchor="middle" fill="#ffffff" font-family="Rubik, sans-serif" font-weight="700" font-size="${fontSize}" letter-spacing="0.4">${this.escape(mono)}</text>
        </svg>
      </span>
    `;
  },

  /**
   * Double-submit protection wrapper: disables button and shows inline mini-spinner
   * while an async server action is in flight, then restores state cleanly.
   * @param {HTMLElement|null} btn
   * @param {Function} asyncFn
   * @param {string|null} [loadingText=null]
   */
  async withButtonLock(btn, asyncFn, loadingText = null) {
    if (btn && btn.dataset && btn.dataset.uiLock === '1') {
      return undefined;
    }
    const prevHtml = btn ? btn.innerHTML : '';
    const prevDisabled = btn ? Boolean(btn.disabled) : false;
    if (btn) {
      btn.dataset.uiLock = '1';
      btn.disabled = true;
      btn.classList.add('ui-btn-busy');
      const labelHtml = loadingText
        ? `<span>${this.escape(loadingText)}</span>`
        : prevHtml;
      btn.innerHTML = `<span class="ui-btn-inline-spinner" aria-hidden="true"></span>${labelHtml}`;
    }
    try {
      return await asyncFn();
    } finally {
      if (btn) {
        delete btn.dataset.uiLock;
        btn.disabled = prevDisabled;
        btn.classList.remove('ui-btn-busy');
        btn.innerHTML = prevHtml;
      }
    }
  },

  /**
   * Render club logo image with automatic colored SVG monogram shield fallback on error or missing URL.
   */
  clubLogoHtml(logoUrl, clubName, color = '#19c9ff', size = 26, shortName = '') {
    const rawName = String(clubName || '').trim();
    const safeLogo = (logoUrl && (logoUrl.startsWith('/assets/') || logoUrl.startsWith('/logos/') || logoUrl.startsWith('https://'))) ? logoUrl : '';

    if (!safeLogo) {
      return this.clubShieldSvgHtml(rawName, color, size, shortName, false);
    }

    return `
      <span class="club-logo-wrap" style="width:${size}px;height:${size}px;">
        <img
          src="${this.escape(safeLogo)}"
          alt="${this.escape(rawName || 'Klub')}"
          width="${size}"
          height="${size}"
          loading="lazy"
          decoding="async"
          onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='inline-flex';"
        />
        ${this.clubShieldSvgHtml(rawName, color, size, shortName, true)}
      </span>
    `;
  },

  /**
   * Reusable Dark-Mode Official Rules / Reglament Modal ("Qoidalar bilan tanishish")
   * Always fetches live rules_text from DB via GET /api/league/rules (zero emojis, Lucide SVG icons).
   */
  async openRulesModal() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    const titleTxt = this.escape(tr('ui.rules.title', 'Rasmiy Reglament'));
    const closeLbl = this.escape(tr('ui.common.close', 'Yopish'));

    this.modal('officialRulesModal', `
      <div class="rules-modal-head">
        <div class="rules-modal-title-wrap">
          <span class="rules-modal-icon">${this.icon('file-text', 18)}</span>
          <div>
            <span class="admin-eyebrow">EFOOTBALL SUPERLIGA</span>
            <h3>${titleTxt}</h3>
          </div>
        </div>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('officialRulesModal')" aria-label="${closeLbl}">
          ${this.icon('x', 15)}
        </button>
      </div>
      <div style="padding: 28px 12px; text-align: center;">
        <div class="spinner"></div>
        <div style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">${this.escape(tr('ui.rules.loading', 'Qoidalar yuklanmoqda...'))}</div>
      </div>
    `, { maxWidth: '460px' });

    try {
      const res = await API.getRules();
      const rulesText = (res && res.rules_text) ? String(res.rules_text).trim() : '';
      const dur = Number(res?.match_duration) || 10;
      const badges = (Array.isArray(res?.badges) && res.badges.length > 0) ? res.badges : [
        { icon: 'clock', label: `${dur} min` },
        { icon: 'shield', label: tr('ui.rules.badgeExtraPen', "Extra/Pen: Yo'q") },
        { icon: 'flame', label: tr('ui.rules.badgeCondition', 'Kayfiyat: Yuqori') },
        { icon: 'users', label: tr('ui.rules.badgeSubs', 'Zamen: 6 ta') }
      ];

      this.modal('officialRulesModal', `
        <div class="rules-modal-head">
          <div class="rules-modal-title-wrap">
            <span class="rules-modal-icon">${this.icon('file-text', 18)}</span>
            <div>
              <span class="admin-eyebrow">EFOOTBALL SUPERLIGA</span>
              <h3>${titleTxt}</h3>
            </div>
          </div>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('officialRulesModal')" aria-label="${closeLbl}">
            ${this.icon('x', 15)}
          </button>
        </div>

        <div class="rules-badges-grid" id="rulesSettingsBadges">
          ${badges.map(b => `
            <span class="rules-setting-badge">
              ${this.icon(b.icon || 'check', 13)}
              <span>${this.escape(b.label)}</span>
            </span>
          `).join('')}
        </div>

        <div class="rules-official-box" id="officialRulesTextBox">${this.escape(rulesText || tr('ui.rules.notFound', 'Qoidalar matni topilmadi.'))}</div>

        <button type="button" class="pill on" style="width:100%;margin-top:12px;min-height:42px;" onclick="UI.closeModal('officialRulesModal')">
          ${this.escape(tr('ui.rules.understood', 'Tushunarli'))}
        </button>
      `, { maxWidth: '460px' });
    } catch (err) {
      this.modal('officialRulesModal', `
        <div class="rules-modal-head">
          <div class="rules-modal-title-wrap">
            <span class="rules-modal-icon">${this.icon('file-text', 18)}</span>
            <div>
              <span class="admin-eyebrow">EFOOTBALL SUPERLIGA</span>
              <h3>${titleTxt}</h3>
            </div>
          </div>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('officialRulesModal')" aria-label="${closeLbl}">
            ${this.icon('x', 15)}
          </button>
        </div>
        <div style="padding: 18px 8px; text-align: center;">
          <p style="color: var(--loss); font-size: 13px; margin-bottom: 12px;">${this.escape(err.message || tr('ui.rules.loadError', 'Qoidalarni yuklab bo‘lmadi'))}</p>
          <button type="button" class="pill on" onclick="UI.openRulesModal()">${this.escape(tr('ui.common.retry', 'Qayta urinish'))}</button>
        </div>
      `, { maxWidth: '460px' });
    }
  }
};

window.UI = UI;
