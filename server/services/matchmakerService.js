/**
 * AI Matchmaker Service (Automatic Mutual Time Agreement + 15-Minute Reminder)
 *
 * Allows both players in a scheduled match to multi-select preferred start times
 * (`20:00`, `21:00`, `22:00`, `22:30`). The instant both players overlap on a time slot:
 * - Saves `matches.agreed_time` + `agreed_at` in SQLite & syncs Neon
 * - Notifies both players: "✅ Vaqt kelishildi: 22:00!"
 * - `checkAgreedTimeReminders()` wakes both players 15 minutes before the agreed kickoff
 */
const db = require('../db');
const config = require('../config');
const { scheduleNeonSync } = require('./neonSync');
const { broadcast, broadcastMatchEvent } = require('./websocket');
const { escapeHtml, sendTelegramNotification, createAppButton } = require('./botNotifier');
const { getUserLang } = require('./i18n');

const MATCHMAKER_SLOTS = ['20:00', '21:00', '22:00', '22:30'];
const VOTE_TTL_MS = 24 * 60 * 60 * 1000;

// matchId (string) -> { home: Set<string>, away: Set<string>, updatedAt: number }
const matchmakerVotes = new Map();

function pruneOldMatchmakerVotes() {
  const now = Date.now();
  for (const [k, v] of matchmakerVotes.entries()) {
    if (now - (v.updatedAt || 0) > VOTE_TTL_MS) {
      matchmakerVotes.delete(k);
    }
  }
}

function getMatchmakerState(matchId) {
  const key = String(matchId);
  let state = matchmakerVotes.get(key);
  if (!state) {
    state = { home: new Set(), away: new Set(), updatedAt: Date.now() };
    matchmakerVotes.set(key, state);
  }
  return state;
}

function clearMatchmakerState(matchId) {
  matchmakerVotes.delete(String(matchId));
}

function buildMatchmakerKeyboard(matchId, selectedSlots = []) {
  const sel = new Set(selectedSlots);
  const btn = (slot) => ({
    text: sel.has(slot) ? `✅ ${slot}` : `⏰ ${slot}`,
    callback_data: `mm_slot:${matchId}:${slot}`
  });
  return {
    inline_keyboard: [
      [btn('20:00'), btn('21:00')],
      [btn('22:00'), btn('22:30')]
    ]
  };
}

/**
 * Record/toggle a player's preferred slot (`side`: 'home' | 'away').
 * If both players' selected slots overlap, atomically saves `matches.agreed_time`
 * and returns `{ matched: true, agreedTime }`.
 */
function recordMatchmakerVote(matchId, side, slot, options = {}) {
  pruneOldMatchmakerVotes();
  const mid = parseInt(matchId, 10);
  const cleanSide = side === 'away' ? 'away' : 'home';
  const cleanSlot = String(slot || '').trim();

  if (!Number.isFinite(mid) || !MATCHMAKER_SLOTS.includes(cleanSlot)) {
    throw new Error("Noto'g'ri matchId yoki vaqt sloti.");
  }

  const state = getMatchmakerState(mid);
  const mySet = state[cleanSide];
  if (mySet.has(cleanSlot)) {
    mySet.delete(cleanSlot);
  } else {
    mySet.add(cleanSlot);
  }
  state.updatedAt = Date.now();

  // Check chronological overlap across MATCHMAKER_SLOTS
  let agreedTime = null;
  for (const s of MATCHMAKER_SLOTS) {
    if (state.home.has(s) && state.away.has(s)) {
      agreedTime = s;
      break;
    }
  }

  const homeSlots = MATCHMAKER_SLOTS.filter((s) => state.home.has(s));
  const awaySlots = MATCHMAKER_SLOTS.filter((s) => state.away.has(s));

  if (agreedTime) {
    const database = options.dbRef || db;
    database.prepare(`
      UPDATE matches
      SET agreed_time = ?,
          agreed_at = CURRENT_TIMESTAMP,
          reminded_agreed_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(agreedTime, mid);

    clearMatchmakerState(mid);

    if (!options.skipSync && !options.dbRef) {
      scheduleNeonSync('matchmaker_agreed_time');
      try {
        broadcast({ type: 'match_event', matchId: mid, reason: 'matchmaker_agreed', agreed_time: agreedTime });
        if (typeof broadcastMatchEvent === 'function') {
          broadcastMatchEvent(mid, { agreed_time: agreedTime, agreed_at: new Date().toISOString() });
        }
      } catch (e) {}
    }

    return {
      matched: true,
      matchId: mid,
      agreedTime,
      homeSlots,
      awaySlots
    };
  }

  return {
    matched: false,
    matchId: mid,
    agreedTime: null,
    homeSlots,
    awaySlots
  };
}

/**
 * Send interactive Matchmaker time buttons to BOTH players of an active scheduled match.
 */
async function sendMatchmakerInvites(match, { initiatorTgId = '' } = {}) {
  if (!match) return { sentCount: 0 };
  const hClub = escapeHtml(match.home_club || match.home_name || 'Mezbon');
  const aClub = escapeHtml(match.away_club || match.away_name || 'Mehmon');
  const state = getMatchmakerState(match.id);

  const pairs = [
    { tg: String(match.home_tg || '').trim(), side: 'home', oppClub: aClub },
    { tg: String(match.away_tg || '').trim(), side: 'away', oppClub: hClub }
  ];

  let sentCount = 0;
  for (const p of pairs) {
    if (!/^\d+$/.test(p.tg)) continue;
    const lang = getUserLang(db, p.tg);
    const intro = lang === 'pt'
      ? `🤝 <b>Combinar horário — Rodada ${match.round}</b>\n\n⚔️ <b>${hClub}</b> vs <b>${aClub}</b>\n\nToque nos horários em que você pode jogar hoje (pode escolher vários). Assim que coincidir com <b>${p.oppClub}</b>, confirmaremos automaticamente!`
      : (lang === 'en'
        ? `🤝 <b>Matchmaker — Round ${match.round}</b>\n\n⚔️ <b>${hClub}</b> vs <b>${aClub}</b>\n\nSelect all kickoff times that work for you today. As soon as your choice overlaps with <b>${p.oppClub}</b>, the match time is locked in automatically!`
        : `🤝 <b>Vaqt kelishish — ${match.round}-tur</b>\n\n⚔️ <b>${hClub}</b> vs <b>${aClub}</b>\n\nBugun o'ynay oladigan barcha qulay vaqtlaringizni belgilang (bir nechta tanlash mumkin). <b>${p.oppClub}</b> bilan tanlovingiz mos tushishi bilan vaqt avtomatik tasdiqlanadi!`);

    const kb = buildMatchmakerKeyboard(match.id, Array.from(state[p.side]));
    const res = await sendTelegramNotification(p.tg, intro, kb).catch(() => ({ sent: false }));
    if (res?.sent || res?.simulated) sentCount++;
  }

  return { sentCount, matchId: match.id };
}

/**
 * 15-Minute Pre-Match Reminder for `matches.agreed_time` (Asia/Tashkent UTC+5).
 * Runs inside the 60s scheduler — zero Neon queries when no match is within 15 min of kickoff!
 */
async function checkAgreedTimeReminders(nowDate = new Date(), options = {}) {
  try {
    const database = options.dbRef || db;
    const shifted = new Date(nowDate.getTime() + 5 * 60 * 60 * 1000);
    const y = shifted.getUTCFullYear();
    const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    const dateKey = `${y}-${mo}-${d}`;
    const nowMinutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();

    const rows = database.prepare(`
      SELECT
        m.id, m.league_id, m.round, m.agreed_time, m.reminded_agreed_at,
        l.code as league_code, l.name as league_name,
        h.club_name as home_club, h.player_name as home_name, h.username as home_username, h.telegram_id as home_tg,
        a.club_name as away_club, a.player_name as away_name, a.username as away_username, a.telegram_id as away_tg
      FROM matches m
      JOIN leagues l ON m.league_id = l.id
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE l.status = 'active'
        AND m.status = 'scheduled'
        AND m.agreed_time IS NOT NULL
        AND TRIM(m.agreed_time) != ''
        AND h.status = 'active' AND a.status = 'active'
    `).all();

    let remindedMatches = 0;
    const sender = typeof options.sendFn === 'function' ? options.sendFn : sendTelegramNotification;

    for (const m of rows) {
      if (m.reminded_agreed_at && String(m.reminded_agreed_at).startsWith(dateKey)) continue;
      const tm = String(m.agreed_time || '').trim().match(/^(\d{1,2}):(\d{2})$/);
      if (!tm) continue;
      const targetMinutes = parseInt(tm[1], 10) * 60 + parseInt(tm[2], 10);
      const diffMin = targetMinutes - nowMinutes;

      // Wake both players 1..15 minutes before agreed kickoff!
      if (diffMin > 0 && diffMin <= 15) {
        const hClub = escapeHtml(m.home_club || m.home_name || 'Mezbon');
        const aClub = escapeHtml(m.away_club || m.away_name || 'Mehmon');
        const targets = [
          { tg: String(m.home_tg || '').trim(), oppUser: m.away_username, oppTg: m.away_tg },
          { tg: String(m.away_tg || '').trim(), oppUser: m.home_username, oppTg: m.home_tg }
        ];

        for (const rec of targets) {
          if (!/^\d+$/.test(rec.tg)) continue;
          const lang = options.dbRef ? 'uz' : getUserLang(database, rec.tg);
          const msg = lang === 'pt'
            ? `⏰ <b>Faltam ${diffMin} minutos para sua partida (${escapeHtml(m.agreed_time)})!</b>\n\n⚔️ <b>${hClub}</b> vs <b>${aClub}</b> (${m.round}ª rodada)\nPrepare-se e entre em contato com seu adversário!`
            : (lang === 'en'
              ? `⏰ <b>${diffMin} minutes until kickoff (${escapeHtml(m.agreed_time)})!</b>\n\n⚔️ <b>${hClub}</b> vs <b>${aClub}</b> (Round ${m.round})\nGet ready and message your opponent now!`
              : `⏰ <b>O'yiningiz boshlanishiga ${diffMin} daqiqa qoldi (${escapeHtml(m.agreed_time)})!</b>\n\n⚔️ <b>${hClub}</b> vs <b>${aClub}</b> (${m.round}-tur)\nTayyorlaning va raqibingiz bilan xona oching!`);

          const kb = [];
          const cleanU = rec.oppUser ? String(rec.oppUser).replace(/^@+/, '') : '';
          if (cleanU) kb.push([{ text: '💬 Raqibga yozish', url: `https://t.me/${cleanU}` }]);
          if (config.miniAppUrl && config.miniAppUrl.startsWith('https://')) {
            kb.push([createAppButton('📱 O‘yinni ochish', `${config.miniAppUrl}?match_id=${m.id}&view=matches`)]);
          }
          await sender(rec.tg, msg, kb.length > 0 ? { inline_keyboard: kb } : null).catch(() => {});
        }

        database.prepare('UPDATE matches SET reminded_agreed_at = ? WHERE id = ?').run(`${dateKey}T${m.agreed_time}`, m.id);
        remindedMatches++;
      }
    }

    if (remindedMatches > 0 && !options.skipSync && !options.dbRef) {
      scheduleNeonSync('agreed_time_15m_reminder');
    }
    return { remindedMatches, dateKey };
  } catch (err) {
    console.warn('⚠️ [Matchmaker] 15m reminder warning:', err.message);
    return { remindedMatches: 0 };
  }
}

module.exports = {
  MATCHMAKER_SLOTS,
  matchmakerVotes,
  getMatchmakerState,
  clearMatchmakerState,
  buildMatchmakerKeyboard,
  recordMatchmakerVote,
  sendMatchmakerInvites,
  checkAgreedTimeReminders
};
