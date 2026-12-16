/**
 * 1) Mandatory Subscription Gate (Official Channel + Group)
 * 2) 50-Seat Global Waiting Room ("Kutuv zali")
 * - Pure Dark Mode (#050508 / #10131e), Accent (#1569ff -> #19c9ff)
 * - ZERO emojis (Lucide SVG icons only), fully i18n (uz / pt)
 */
const SubscriptionGate = {
  _checking: false,

  t(key, vars = {}, fallback = '') {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  escape(str) {
    return window.UI ? UI.escape(str) : String(str || '');
  },

  openLink(url) {
    if (!url) return;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    if (window.TelegramService && typeof TelegramService.openTelegramLink === 'function' && /t\.me\//i.test(url)) {
      TelegramService.openTelegramLink(url);
      return;
    }
    if (window.Telegram?.WebApp?.openLink) {
      window.Telegram.WebApp.openLink(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  },

  render(container, subStatus) {
    if (!container) return;
    const st = subStatus || {};
    const chan = st.channel || {};
    const grp = st.group || {};

    const nav = document.getElementById('bottomNav');
    if (nav) nav.style.display = 'none';

    const items = [];
    if (chan.configured && chan.url) {
      items.push({
        type: 'channel',
        icon: 'bell',
        title: this.t('ui.subscription.channelBtn', {}, "Kanalga obuna bo'lish"),
        sub: chan.id || '@efootballleagueuz',
        url: chan.url,
        subscribed: Boolean(chan.subscribed)
      });
    }
    if (grp.configured && grp.url) {
      items.push({
        type: 'group',
        icon: 'users',
        title: this.t('ui.subscription.groupBtn', {}, "Guruhga qo'shilish"),
        sub: grp.id || this.t('ui.subscription.officialGroup', {}, 'Rasmiy guruh'),
        url: grp.url,
        subscribed: Boolean(grp.subscribed)
      });
    }

    container.innerHTML = `
      <section class="view-section sub-gate-wrap" id="subscriptionGateRoot">
        <div class="sub-gate-card">
          <div class="sub-gate-icon">${UI.icon('shield-check', 26)}</div>
          <span class="admin-eyebrow">${this.escape(this.t('ui.subscription.eyebrow', {}, 'MAJBURIY OBUNA'))}</span>
          <h2>${this.escape(this.t('ui.subscription.title', {}, "Davom etish uchun obuna bo'ling"))}</h2>
          <p>${this.escape(this.t('ui.subscription.desc', {}, "EFOOTBALL SUPERLIGA ilovasidan foydalanish uchun rasmiy kanal va guruhimizga a'zo bo'lishingiz shart."))}</p>

          <div class="sub-gate-list">
            ${items.map(it => `
              <button type="button" class="sub-gate-item ${it.subscribed ? 'is-ok' : ''}" onclick="SubscriptionGate.openLink('${this.escape(it.url)}')">
                <span class="sub-gate-item-icon">${UI.icon(it.subscribed ? 'check-circle' : it.icon, 18)}</span>
                <span class="sub-gate-item-meta">
                  <strong>${this.escape(it.title)}</strong>
                  <small>${this.escape(it.sub)}</small>
                </span>
                <span class="sub-gate-status-pill ${it.subscribed ? 'is-ok' : ''}">
                  ${this.escape(it.subscribed
                    ? this.t('ui.subscription.subscribedTag', {}, "Obuna bo'lingan")
                    : this.t('ui.subscription.requiredTag', {}, 'Majburiy'))}
                </span>
              </button>
            `).join('')}
          </div>

          <button type="button" class="pill on sub-gate-check-btn" id="btnVerifySubscription" onclick="SubscriptionGate.verifyNow()">
            ${UI.icon('refresh-cw', 15)}
            <span>${this.escape(this.t('ui.subscription.checkBtn', {}, 'Obunani tekshirish'))}</span>
          </button>
        </div>
      </section>
    `;
  },

  async verifyNow() {
    if (this._checking) return;
    this._checking = true;
    const btn = document.getElementById('btnVerifySubscription');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `${UI.icon('refresh-cw', 15)}<span>${this.escape(this.t('ui.subscription.checkingBtn', {}, 'Tekshirilmoqda...'))}</span>`;
    }
    try {
      const res = await API.getSubscriptionStatus(true);
      if (window.App) App._lastSubStatus = res;
      if (res && res.subscribed) {
        try { window.TelegramService?.haptic('success'); } catch (e) {}
        UI.toast(this.t('ui.subscription.verifiedToast', {}, 'Obuna tasdiqlandi! Xush kelibsiz!'), 'success');
        if (window.App) {
          App._subGateActive = false;
          App.finishPostSubscriptionBoot();
        }
        return;
      }
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      this.render(document.getElementById('mainContent'), res);
      UI.toast(this.t('ui.subscription.notSubscribedToast', {}, "Hali barcha kanal/guruhga obuna bo'lmadingiz."), 'warning', 3600);
    } catch (err) {
      UI.toast(err.message || this.t('ui.subscription.checkError', {}, 'Tekshiruvda xatolik'), 'error');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${UI.icon('refresh-cw', 15)}<span>${this.escape(this.t('ui.subscription.checkBtn', {}, 'Obunani tekshirish'))}</span>`;
      }
    } finally {
      this._checking = false;
    }
  }
};

const WaitingRoomView = {
  state: null,
  _busy: false,

  t(key, vars = {}, fallback = '') {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
  },

  escape(str) {
    return window.UI ? UI.escape(str) : String(str || '');
  },

  async fetchStatus() {
    try {
      const res = await API.getWaitlistStatus();
      if (res && res.success) {
        this.state = res;
      }
      return this.state;
    } catch (e) {
      return this.state;
    }
  },

  async openModal() {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    UI.modal('waitingRoomModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('users', 13)} <span>${this.escape(this.t('ui.waitlist.eyebrow', {}, 'KUTUV ZALI • NAVBAT'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('waitingRoomModal')" aria-label="${this.escape(this.t('ui.common.close', {}, 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:28px 12px;text-align:center;">
        <div class="spinner"></div>
        <div style="color:var(--text-secondary);font-size:13px;margin-top:8px;">${this.escape(this.t('ui.common.loading', {}, 'Yuklanmoqda...'))}</div>
      </div>
    `, { maxWidth: '450px' });

    const st = await this.fetchStatus();
    if (!st) {
      UI.closeModal('waitingRoomModal');
      UI.toast(this.t('ui.waitlist.loadError', {}, "Kutuv zali ma'lumotlarini yuklab bo'lmadi."), 'error');
      return;
    }
    this.renderModalBody(st);
  },

  renderModalBody(st) {
    const count = Number(st.count) || 0;
    const limit = Number(st.limit) || 50;
    const seatsLeft = Math.max(0, limit - count);
    const pct = Math.min(100, Math.round((count / Math.max(limit, 1)) * 100));
    const my = st.myEntry || null;

    UI.modal('waitingRoomModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${UI.icon('users', 13)} <span>${this.escape(this.t('ui.waitlist.eyebrow', {}, 'KUTUV ZALI • NAVBAT'))}</span></span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('waitingRoomModal')" aria-label="${this.escape(this.t('ui.common.close', {}, 'Yopish'))}">${UI.icon('x', 15)}</button>
      </div>

      <h3 style="text-align:left;margin:4px 0 4px;">${this.escape(this.t('ui.waitlist.title', {}, 'Kutuv zali'))}</h3>
      <p style="text-align:left;margin:0 0 12px;font-size:12.5px;color:var(--text-secondary);line-height:1.45;">
        ${this.escape(this.t('ui.waitlist.desc'))}
      </p>

      <div class="waitlist-counter-box">
        <div class="waitlist-counter-row">
          <strong>${this.escape(this.t('ui.waitlist.counter', { count, limit }, `${count} / ${limit} joy band`))}</strong>
          <span>${this.escape(this.t('ui.waitlist.seatsLeft', { left: seatsLeft }, `${seatsLeft} ta bo'sh o'rin`))}</span>
        </div>
        <div class="waitlist-progress-track">
          <div class="waitlist-progress-fill" style="width:${pct}%;"></div>
        </div>
      </div>

      ${my ? `
        <div class="waitlist-enrolled-box">
          <div class="waitlist-pos-badge">${UI.icon('check-circle', 18)} <strong>${this.escape(this.t('ui.waitlist.yourPosition', { pos: my.position }, `Sizning navbatingiz: #${my.position}`))}</strong></div>
          ${my.favorite_club ? `<div class="waitlist-fav-note">${this.escape(this.t('ui.waitlist.favClubLabel', {}, 'Sevimli klub'))}: <b>${this.escape(my.favorite_club)}</b></div>` : ''}
          <p>${this.escape(this.t('ui.waitlist.enrolledDesc'))}</p>
          <button type="button" class="pill" id="btnLeaveWaitlist" style="width:100%;color:var(--loss);border-color:rgba(255,77,109,0.35);" onclick="WaitingRoomView.leaveQueue(${my.position})">
            ${UI.icon('x', 14)}
            <span>${this.escape(this.t('ui.waitlist.leaveBtn', {}, 'Navbatdan chiqish'))}</span>
          </button>
        </div>
      ` : (st.isFull ? `
        <div class="admin-next-round-warn" style="margin-top:12px;">
          <div class="admin-next-round-warn-head">${UI.icon('alert-triangle', 15)} <strong>${this.escape(this.t('ui.waitlist.fullBanner', { limit }))}</strong></div>
        </div>
      ` : `
        <form onsubmit="WaitingRoomView.joinQueue(event)" style="text-align:left;margin-top:12px;">
          <div class="form-group">
            <label class="form-label" for="waitlistFavClubInput">${this.escape(this.t('ui.waitlist.favClubLabel', {}, 'Sevimli klubingiz (ixtiyoriy)'))}</label>
            <input
              type="text"
              id="waitlistFavClubInput"
              class="form-control"
              maxlength="60"
              placeholder="${this.escape(this.t('ui.waitlist.favClubPlaceholder', {}, 'Masalan: Real Madrid, Paxtakor...'))}"
              autocomplete="off"
            />
          </div>
          <button type="submit" class="pill on" id="btnJoinWaitlist" style="width:100%;min-height:44px;">
            ${UI.icon('plus', 15)}
            <span>${this.escape(this.t('ui.waitlist.joinBtn', {}, 'Navbatga yozilish'))}</span>
          </button>
        </form>
      `)}

      <button type="button" class="pill" style="width:100%;margin-top:10px;" onclick="UI.closeModal('waitingRoomModal')">
        ${this.escape(this.t('ui.common.close', {}, 'Yopish'))}
      </button>
    `, { maxWidth: '450px' });
  },

  async joinQueue(e) {
    e.preventDefault();
    if (this._busy) return;
    this._busy = true;
    const fav = (document.getElementById('waitlistFavClubInput')?.value || '').trim();
    const btn = document.getElementById('btnJoinWaitlist');
    if (btn) {
      btn.disabled = true;
      btn.textContent = this.t('ui.waitlist.joiningBtn', {}, 'Yozilmoqda...');
    }
    try {
      const res = await API.joinWaitlist(fav);
      this.state = res;
      try { window.TelegramService?.haptic('success'); } catch (e2) {}
      UI.toast(this.t('ui.waitlist.joinedToast', { pos: res.position || res.myEntry?.position || 1 }, res.message), 'success', 4000);
      this.renderModalBody(res);
      if (window.StandingsView && App.currentView === 'standings') StandingsView.loadData();
    } catch (err) {
      UI.toast(err.message || this.t('ui.waitlist.joinError', {}, 'Navbatga yozilishda xatolik'), 'error');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${UI.icon('plus', 15)}<span>${this.escape(this.t('ui.waitlist.joinBtn', {}, 'Navbatga yozilish'))}</span>`;
      }
    } finally {
      this._busy = false;
    }
  },

  async leaveQueue(pos) {
    if (this._busy) return;
    const ok = await UI.confirm(
      this.t('ui.waitlist.leaveConfirm', { pos }, `Kutuv zalidagi #${pos}-navbatingizdan chiqmoqchimisiz?`),
      { title: this.t('ui.waitlist.leaveBtn', {}, 'Navbatdan chiqish'), confirmText: this.t('ui.waitlist.leaveBtn', {}, 'Chiqish'), danger: true }
    );
    if (!ok) return;
    this._busy = true;
    try {
      const res = await API.leaveWaitlist();
      this.state = res;
      try { window.TelegramService?.haptic('selection'); } catch (e2) {}
      UI.toast(this.t('ui.waitlist.leftToast', {}, 'Kutuv zalidan chiqdingiz.'), 'info');
      this.renderModalBody(res);
      if (window.StandingsView && App.currentView === 'standings') StandingsView.loadData();
    } catch (err) {
      UI.toast(err.message || this.t('ui.common.errorOccurred', {}, 'Xatolik yuz berdi'), 'error');
    } finally {
      this._busy = false;
    }
  }
};

window.SubscriptionGate = SubscriptionGate;
window.WaitingRoomView = WaitingRoomView;
