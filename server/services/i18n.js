const fs = require('fs');
const path = require('path');

const LOCALES_DIR = path.join(__dirname, '..', '..', 'locales');
const SUPPORTED_LANGS = ['uz', 'en', 'pt'];
const DEFAULT_LANG = 'uz';

const cache = {};

function loadLocale(lang) {
  const code = normalizeLang(lang);
  if (cache[code]) return cache[code];
  const filePath = path.join(LOCALES_DIR, `${code}.json`);
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    cache[code] = JSON.parse(raw);
    return cache[code];
  } catch (err) {
    console.warn(`[i18n] Failed to load locale "${code}":`, err.message);
    return {};
  }
}

function normalizeLang(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'pt' || s.startsWith('pt-') || s.startsWith('pt_')) return 'pt';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  return DEFAULT_LANG;
}

function getByPath(obj, dottedKey) {
  if (!obj || typeof dottedKey !== 'string') return undefined;
  return dottedKey.split('.').reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), obj);
}

function interpolate(str, vars = {}) {
  if (typeof str !== 'string') return '';
  return str.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

function t(lang, key, vars = {}) {
  const code = normalizeLang(lang);
  let val = getByPath(loadLocale(code), key);
  if (val === undefined && code !== DEFAULT_LANG) {
    val = getByPath(loadLocale(DEFAULT_LANG), key);
  }
  if (typeof val !== 'string') return key;
  return interpolate(val, vars);
}

function getUserLang(db, telegramId) {
  if (!db || !telegramId) return DEFAULT_LANG;
  try {
    if (typeof db.getUserLanguage === 'function') {
      return normalizeLang(db.getUserLanguage(telegramId));
    }
  } catch (e) {}
  return DEFAULT_LANG;
}

module.exports = {
  SUPPORTED_LANGS,
  DEFAULT_LANG,
  normalizeLang,
  t,
  getUserLang,
  loadLocale
};
