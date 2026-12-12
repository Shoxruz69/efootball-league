/**
 * Telegram WebApp SDK Wrapper & Local-Only Simulation Layer
 */
const tgApp = window.Telegram?.WebApp || null;

const TelegramService = {
  isLocalDev() {
    const host = window.location?.hostname || '';
    return host === 'localhost' || host === '127.0.0.1';
  },

  isTelegram() {
    return Boolean(tgApp && typeof tgApp.initData === 'string' && tgApp.initData.length > 0);
  },

  get isAvailable() {
    return this.isTelegram();
  },

  init() {
    if (tgApp) {
      tgApp.ready();
      tgApp.expand();

      // Match solid dark theme (#000000) in Telegram header & background
      try {
        tgApp.setHeaderColor('#000000');
        tgApp.setBackgroundColor('#000000');
      } catch (e) {}
    }
  },

  getUser() {
    if (tgApp && tgApp.initDataUnsafe && tgApp.initDataUnsafe.user) {
      return tgApp.initDataUnsafe.user;
    }

    // Simulation fallback is strictly restricted to localhost / 127.0.0.1
    if (this.isLocalDev()) {
      const saved = localStorage.getItem('efootball_sim_user');
      if (saved) {
        try { return JSON.parse(saved); } catch (e) {}
      }

      return {
        id: 10001,
        first_name: 'Shox',
        username: 'shox_pro',
        photo_url: ''
      };
    }

    return null;
  },

  setSimulationUser(user) {
    if (!this.isLocalDev()) return;
    localStorage.setItem('efootball_sim_user', JSON.stringify(user));
  },

  getInitData() {
    return (tgApp && typeof tgApp.initData === 'string') ? tgApp.initData : '';
  },

  haptic(type = 'medium') {
    try {
      if (!tgApp || !tgApp.HapticFeedback) return;
      if (type === 'selection') {
        if (typeof tgApp.HapticFeedback.selectionChanged === 'function') {
          tgApp.HapticFeedback.selectionChanged();
        }
      } else if (type === 'success' || type === 'error' || type === 'warning') {
        if (typeof tgApp.HapticFeedback.notificationOccurred === 'function') {
          tgApp.HapticFeedback.notificationOccurred(type);
        }
      } else {
        const allowedStyles = ['light', 'medium', 'heavy', 'rigid', 'soft'];
        const style = allowedStyles.includes(type) ? type : 'light';
        if (typeof tgApp.HapticFeedback.impactOccurred === 'function') {
          tgApp.HapticFeedback.impactOccurred(style);
        }
      }
    } catch (e) {
      // Never allow haptic feedback failure to interrupt execution
    }
  },

  close() {
    if (tgApp) tgApp.close();
  },

  openTelegramLink(url) {
    if (!url || (!url.startsWith('https://t.me/') && !url.startsWith('tg://user?id='))) return;
    // Telegram WebApp SDK openTelegramLink accepts https://t.me/*; for tg://user?id=* navigate natively
    if (url.startsWith('tg://')) {
      try {
        window.location.href = url;
        return;
      } catch (e) {}
    }
    if (tgApp && typeof tgApp.openTelegramLink === 'function') {
      try {
        tgApp.openTelegramLink(url);
        return;
      } catch (e) {
        // Fallback if client rejects link format
      }
    }
    if (url.startsWith('tg://')) {
      window.location.href = url;
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
};

window.TelegramService = TelegramService;
