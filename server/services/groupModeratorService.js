/**
 * Group Auto-Moderator Service (Anti-Spam Foreign Links + Anti-Profanity)
 *
 * Rules:
 * - Admins (`isAdmin === true`) are NEVER restricted!
 * - Official links (`@efootballleagueuz`, `@Efootbal_League_bot`, `@efootuzz`) are strictly ALLOWED.
 * - Any foreign `t.me/...` / `telegram.me/...` / invite link or betting/crypto spam -> delete + 10s self-deleting warning.
 * - Severe Uzbek / Russian profanity -> delete + increment `group_moderation_warnings.warn_count`;
 *   at 3 warnings notify live admins!
 */
const db = require('../db');
const { scheduleNeonSync } = require('./neonSync');

const ALLOWED_TELEGRAM_HANDLES = new Set([
  'efootballleagueuz',
  'efootbal_league_bot',
  'efootuzz'
]);

// Foreign Telegram link extractor (matches t.me/..., telegram.me/..., telegram.dog/..., t.me/+invite)
const TG_LINK_REGEX = /(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/([^\s<>"'()[\]]+)/gi;

// Obvious gambling / spam promo patterns
const SPAM_PROMO_REGEX = /\b(1xbet|melbet|mostbet|linebet|betwinner|pin-?up|kazino|online\s*casino|pul\s*ishlash|kuniga\s*\d+\s*(?:ming|dollar|\$)|kanalga\s*obuna\s*bo['’]?ling|tekin\s*pul|kripto\s*signal|daromad\s*olish)\b/i;

// Strict Uzbek & Russian profanity / severe slur list (Unicode \p{L}-aware so Cyrillic & Latin suffixes match cleanly)
const PROFANITY_PATTERNS = [
  // Uzbek severe profanity
  /(?:^|[^\p{L}])(qo['’`]?toq\p{L}*|qotoq\p{L}*|sikay\p{L}*|sikey\p{L}*|siktir\p{L}*|sikish\p{L}*|jalab\p{L}*|jalap\p{L}*|fohisha\p{L}*|haromi\p{L}*|xaromi\p{L}*|dalbayob\p{L}*|dolbayob\p{L}*|ambosh\p{L}*|kotvach\p{L}*|ko['’`]?tvach\p{L}*|gandon\p{L}*|pidaraz\p{L}*|pidoras\p{L}*|onasini\s+sik\p{L}*|onangni\s+sik\p{L}*|enangni\s+sik\p{L}*)(?=$|[^\p{L}])/iu,
  // Russian severe profanity (Latin + Cyrillic)
  /(?:^|[^\p{L}])(blyat\p{L}*|blyad\p{L}*|suka|cyka|nahuy\p{L}*|naxuy\p{L}*|poshel\s+na\s+xuy|pizdec\p{L}*|pizdets\p{L}*|pizda\p{L}*|yeban\p{L}*|eblan\p{L}*|xuy\p{L}*|huynya\p{L}*|хуй\p{L}*|хуя\p{L}*|хуе\p{L}*|пизд\p{L}*|блят\p{L}*|бляд\p{L}*|ебан\p{L}*|еблан\p{L}*|ёбан\p{L}*|сука|нахуй\p{L}*|пидорас\p{L}*|пидарас\p{L}*|гандон\p{L}*|долбо[её]б\p{L}*)(?=$|[^\p{L}])/iu
];

function extractUrlsFromEntities(entities = []) {
  const urls = [];
  if (!Array.isArray(entities)) return urls;
  for (const e of entities) {
    if (e && e.type === 'text_link' && e.url) {
      urls.push(String(e.url));
    }
  }
  return urls;
}

/**
 * Inspect a group message text (+ optional Telegram entities) for foreign links, spam, or profanity.
 */
function inspectGroupMessage(rawText = '', options = {}) {
  if (options.isAdmin === true) {
    return { violation: false, type: null, reason: null };
  }
  if (options.moderationEnabled === false) {
    return { violation: false, type: null, reason: null };
  }

  const text = String(rawText || '').trim();
  const entityUrls = extractUrlsFromEntities(options.entities);
  const fullScan = [text, ...entityUrls].filter(Boolean).join(' ');
  if (!fullScan) {
    return { violation: false, type: null, reason: null };
  }

  // 1. Check Telegram links (t.me / telegram.me / telegram.dog)
  TG_LINK_REGEX.lastIndex = 0;
  let match;
  while ((match = TG_LINK_REGEX.exec(fullScan)) !== null) {
    const pathPart = String(match[1] || '').trim();
    // Private invite link (+hash or joinchat/hash) -> always foreign unless explicitly ours
    if (pathPart.startsWith('+') || /^joinchat\//i.test(pathPart)) {
      return {
        violation: true,
        type: 'spam_link',
        reason: 'Begona Telegram havolasi (reklama/spam taqiqlangan)',
        matched: match[0]
      };
    }
    const handle = pathPart.split(/[/?#]/)[0].replace(/^@+/, '').toLowerCase();
    if (handle && !ALLOWED_TELEGRAM_HANDLES.has(handle)) {
      return {
        violation: true,
        type: 'spam_link',
        reason: 'Begona Telegram kanal/guruh/bot havolasi taqiqlangan',
        matched: match[0]
      };
    }
  }

  // 2. Check obvious gambling / promo spam
  if (SPAM_PROMO_REGEX.test(fullScan)) {
    return {
      violation: true,
      type: 'spam_link',
      reason: 'Reklama / spam xabar taqiqlangan'
    };
  }

  // 3. Check strict profanity filter (Uzbek + Russian)
  for (const re of PROFANITY_PATTERNS) {
    if (re.test(text)) {
      return {
        violation: true,
        type: 'profanity',
        reason: "Guruhda haqorat va so'kinish qat'iyan taqiqlangan"
      };
    }
  }

  return { violation: false, type: null, reason: null };
}

/**
 * Increment a user's group warning counter (`warn_count`) in SQLite.
 * Triggers `shouldNotifyAdmins = true` when `warnCount >= 3`.
 */
function recordGroupWarning(tgUser, reason = '', options = {}) {
  const database = options.dbRef || db;
  const tgId = String(tgUser?.id || tgUser || '').trim();
  if (!tgId) return { warnCount: 0, shouldNotifyAdmins: false };

  const cleanUser = tgUser?.username ? String(tgUser.username).trim().replace(/^@+/, '') : null;
  const cleanFirst = tgUser?.first_name ? String(tgUser.first_name).trim().slice(0, 64) : '';

  database.prepare(`
    INSERT INTO group_moderation_warnings (telegram_id, username, first_name, warn_count, last_reason, updated_at)
    VALUES (?, ?, ?, 1, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username = COALESCE(excluded.username, group_moderation_warnings.username),
      first_name = COALESCE(NULLIF(excluded.first_name, ''), group_moderation_warnings.first_name),
      warn_count = group_moderation_warnings.warn_count + 1,
      last_reason = excluded.last_reason,
      updated_at = CURRENT_TIMESTAMP
  `).run(tgId, cleanUser, cleanFirst, String(reason || '').slice(0, 200));

  const row = database.prepare('SELECT warn_count FROM group_moderation_warnings WHERE telegram_id = ?').get(tgId);
  const warnCount = Number(row?.warn_count) || 1;

  if (!options.skipSync && !options.dbRef) {
    scheduleNeonSync('group_moderation_warn');
  }

  return {
    telegramId: tgId,
    warnCount,
    shouldNotifyAdmins: warnCount >= 3 && warnCount % 3 === 0
  };
}

module.exports = {
  ALLOWED_TELEGRAM_HANDLES,
  inspectGroupMessage,
  recordGroupWarning
};
