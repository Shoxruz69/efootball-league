/**
 * Lightweight Frontend i18n Engine (uz + pt-BR)
 * - Loads /locales/uz.json and /locales/pt.json
 * - Default language: 'uz' (preserves existing users unchanged)
 * - Persists choice in localStorage + syncs with backend PUT /api/user/language
 */
const I18n = {
  lang: 'uz',
  dicts: { uz: null, pt: null },
  _loaded: false,

  normalize(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return (s === 'pt' || s.startsWith('pt-') || s.startsWith('pt_')) ? 'pt' : 'uz';
  },

  async loadDict(code) {
    const norm = this.normalize(code);
    if (this.dicts[norm]) return this.dicts[norm];
    try {
      const res = await fetch(`/locales/${norm}.json?v=20261214_18`, { cache: 'no-cache' });
      if (res.ok) {
        this.dicts[norm] = await res.json();
        return this.dicts[norm];
      }
    } catch (e) {
      console.warn(`[I18n] Could not load /locales/${norm}.json:`, e.message);
    }
    return this.dicts[norm] || {};
  },

  async init(preferredLang = null) {
    let saved = null;
    try { saved = localStorage.getItem('efootball_lang'); } catch (e) {}
    this.lang = this.normalize(preferredLang || saved || 'uz');
    await Promise.all([this.loadDict('uz'), this.loadDict('pt')]);
    this._loaded = true;
    this.applyStaticChrome();
    return this.lang;
  },

  applyServerLanguage(serverLang) {
    if (!serverLang) return;
    const norm = this.normalize(serverLang);
    let localSaved = null;
    try { localSaved = localStorage.getItem('efootball_lang'); } catch (e) {}
    // Respect server language if user hasn't explicitly overridden locally, or sync if matching
    if (!localSaved || localSaved !== norm) {
      this.lang = norm;
      try { localStorage.setItem('efootball_lang', norm); } catch (e) {}
      this.applyStaticChrome();
    }
  },

  t(key, vars = {}, fallback = null) {
    const resolve = (dict) => {
      if (!dict || typeof key !== 'string') return undefined;
      return key.split('.').reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), dict);
    };
    let val = resolve(this.dicts[this.lang]);
    if (val === undefined) val = resolve(this.dicts.uz);
    if (typeof val !== 'string') val = fallback !== null ? String(fallback) : key;
    return val.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
  },

  applyStaticChrome() {
    document.documentElement.lang = this.lang;

    const tabStandings = document.querySelector('#tabStandings span');
    const tabMatches = document.querySelector('#tabMatches span');
    const tabProfile = document.querySelector('#tabProfile span');
    if (tabStandings) tabStandings.textContent = this.t('ui.nav.standings', {}, 'Jadval');
    if (tabMatches) tabMatches.textContent = this.t('ui.nav.matches', {}, "O'yinlar");
    if (tabProfile) tabProfile.textContent = this.t('ui.nav.profile', {}, 'Profil');

    // Sync header UZ / PT toggle pills
    document.querySelectorAll('[data-lang-btn]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-lang-btn') === this.lang);
    });
  },

  async setLanguage(newLang, syncServer = true) {
    const norm = this.normalize(newLang);
    if (!this.dicts[norm]) {
      await this.loadDict(norm);
    }
    this.lang = norm;
    try { localStorage.setItem('efootball_lang', norm); } catch (e) {}
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    this.applyStaticChrome();

    if (syncServer && window.API && typeof API.setUserLanguage === 'function') {
      const hasAuth = Boolean(window.TelegramService?.getInitData() || localStorage.getItem('efootball_admin_token'));
      if (hasAuth) {
        API.setUserLanguage(norm).catch(() => {});
      }
    }

    // Re-render active view cleanly
    if (window.App) {
      App.renderHeaderUser();
      if (App._subGateActive && window.SubscriptionGate) {
        SubscriptionGate.render(document.getElementById('mainContent'), App._lastSubStatus);
      } else if (App.currentView && App.currentView !== 'admin') {
        App.navigateTo(App.currentView);
      }
    }

    if (window.UI) {
      UI.toast(this.t('ui.common.languageSaved'), 'success', 2200);
    }
  }
};

window.I18n = I18n;
