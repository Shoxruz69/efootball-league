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
    const {
      title = 'Tasdiqlash',
      confirmText = 'Tasdiqlash',
      cancelText = 'Bekor qilish',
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
    const {
      title = "Ma'lumot kiriting",
      placeholder = '',
      confirmText = 'Saqlash',
      cancelText = 'Bekor qilish',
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
    const wakingText = "Server uyg'onmoqda, biroz kuting...";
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
        <span>Server uyg'onmoqda, biroz kuting...</span>
      `;
      document.body.appendChild(banner);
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
  modal(id, bodyHtml, { maxWidth = '440px' } = {}) {
    this.closeModal(id);
    const html = `
      <div class="modal-overlay ui-custom-modal" id="${this.escape(id)}" onclick="if(event.target===this) UI.closeModal('${this.escape(id)}')">
        <div class="modal-dialog" style="max-width: ${this.escape(maxWidth)}; width: 94%;">
          ${bodyHtml}
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', html);
  },

  closeModal(id) {
    const el = document.getElementById(id);
    if (el) {
      el.classList.add('closing');
      setTimeout(() => el.remove(), 170);
    }
  },

  /**
   * Render club logo image with automatic colored-initials fallback if image fails or club unset.
   */
  clubLogoHtml(logoUrl, clubName, color = '#19c9ff', size = 26) {
    const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(color || '')) ? color : '#19c9ff';
    const rawName = String(clubName || '').trim();
    const initials = rawName
      ? rawName.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase()
      : 'EF';
    const safeLogo = (logoUrl && (logoUrl.startsWith('/assets/') || logoUrl.startsWith('https://'))) ? logoUrl : '';
    const fontSize = Math.max(9, Math.round(size * 0.38));

    if (!safeLogo) {
      return `<span class="club-logo-fallback" style="width:${size}px;height:${size}px;background:${safeColor};font-size:${fontSize}px;">${this.escape(initials)}</span>`;
    }

    return `
      <span class="club-logo-wrap" style="width:${size}px;height:${size}px;">
        <img
          src="${this.escape(safeLogo)}"
          alt="${this.escape(rawName || 'Klub')}"
          width="${size}"
          height="${size}"
          loading="lazy"
          onerror="this.style.display='none'; if(this.nextElementSibling) this.nextElementSibling.style.display='inline-flex';"
        />
        <span class="club-logo-fallback" style="display:none;width:${size}px;height:${size}px;background:${safeColor};font-size:${fontSize}px;">${this.escape(initials)}</span>
      </span>
    `;
  }
};

window.UI = UI;
