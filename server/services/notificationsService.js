/**
 * Centralized Automatic Telegram Bot Notifications Service & Asia/Tashkent (UTC+5) Scheduler
 *
 * Covers all events cleanly with:
 * - 45ms pacing between bulk deliveries (stays well below Telegram 30 msg/sec limit)
 * - try/catch isolation + automatic bot_users.is_blocked=1 marking on 403/chat-not-found
 * - Safe HTML player mentions: @username or <a href="tg://user?id=ID">Name</a> (NEVER @undefined!)
 * - Mini App inline button ("Turnirni ochish") on every notification
 * - Admin Settings toggles: notif_reminders_enabled (16:00 & 21:00) and notif_events_enabled (rounds/draws/seasons)
 */
const db = require('../db');
const config = require('../config');
const { sendTelegramNotification, getBotInstance, createAppButton, escapeHtml } = require('./botNotifier');
const { t, getUserLang } = require('./i18n');
const { scheduleNeonSync } = require('./neonSync');
const { calculateStandings } = require('./fixtureGenerator');

const PACE_MS = 45;
let schedulerTimer = null;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Format a Telegram user handle safely in HTML mode:
 * - If username exists -> @username
 * - Else if numeric telegram_id exists -> <a href="tg://user?id=ID">FirstName</a>
 * - Else -> plain escaped name (NEVER @undefined!)
 */
function formatPlayerMentionHtml({ username, firstName, playerName, telegramId } = {}) {
  const cleanU = username ? String(username).trim().replace(/^@+/, '') : '';
  if (cleanU && cleanU.toLowerCase() !== 'undefined' && cleanU.toLowerCase() !== 'null') {
    return `@${escapeHtml(cleanU)}`;
  }
  const rawName = String(firstName || playerName || "O'yinchi").trim();
  const safeName = escapeHtml(rawName || "O'yinchi");
  const cleanId = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (/^\d+$/.test(cleanId)) {
    return `<a href="tg://user?id=${cleanId}">${safeName}</a>`;
  }
  return safeName;
}

/**
 * Format "[Club Name] (@username or tg:// link)" in HTML mode.
 */
function formatClubWithUserHtml({ clubName, username, firstName, playerName, telegramId } = {}) {
  const club = escapeHtml(String(clubName || playerName || 'Klub').trim());
  const mention = formatPlayerMentionHtml({ username, firstName, playerName, telegramId });
  return `<b>${club}</b> (${mention})`;
}

/**
 * Build opponent DM button (t.me/username or tg://user?id=ID) when available.
 */
function buildOpponentDmButton({ username, telegramId } = {}, lang = 'uz') {
  const cleanU = username ? String(username).trim().replace(/^@+/, '') : '';
  const btnText = t(lang, 'bot.dmOpponentBtn');
  if (cleanU && cleanU.toLowerCase() !== 'undefined') {
    return { text: btnText, url: `https://t.me/${cleanU}` };
  }
  const cleanId = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (/^\d+$/.test(cleanId)) {
    return { text: btnText, url: `tg://user?id=${cleanId}` };
  }
  return null;
}

function getLeagueDisplayName(league) {
  if (!league) return 'EFOOTBALL SUPERLIGA';
  const code = (league.code || '').toUpperCase();
  const name = String(league.name || '').trim();
  if (code && !name.toUpperCase().includes(`${code} LIGA`)) {
    return `${code} Liga`;
  }
  return name || `${code || 'A'} Liga`;
}

/**
 * Current Asia/Tashkent (UTC+5) wall-clock parts.
 */
function getTashkentNow(nowDate = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tashkent',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const parts = {};
  for (const p of fmt.formatToParts(nowDate)) {
    parts[p.type] = p.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`
  };
}

/**
 * Compute default next-day 23:30 Asia/Tashkent deadline ISO + human Uzbek label.
 */
function computeDefaultDeadline(rawDeadline = null) {
  const cleanRaw = rawDeadline ? String(rawDeadline).trim() : '';
  // Default: tomorrow 23:30 Asia/Tashkent (+05:00)
  const tomorrowMs = Date.now() + 24 * 60 * 60 * 1000;
  const t = getTashkentNow(new Date(tomorrowMs));
  const pad = (n) => String(n).padStart(2, '0');
  const defaultDateStr = `${t.year}-${pad(t.month)}-${pad(t.day)}`;

  if (!cleanRaw) {
    const iso = new Date(`${defaultDateStr}T23:30:00+05:00`).toISOString();
    return { iso, label: `${pad(t.day)}.${pad(t.month)} / 23:30`, timeText: '23:30' };
  }

  // Time only like "23:30" or "22:00"
  if (/^\d{1,2}:\d{2}$/.test(cleanRaw)) {
    const [hh, mm] = cleanRaw.split(':').map(x => pad(parseInt(x, 10) || 0));
    const iso = new Date(`${defaultDateStr}T${hh}:${mm}:00+05:00`).toISOString();
    return { iso, label: `${pad(t.day)}.${pad(t.month)} / ${hh}:${mm}`, timeText: `${hh}:${mm}` };
  }

  // Parse full date or ISO string
  const parsed = new Date(cleanRaw.includes('T') || cleanRaw.includes('+') ? cleanRaw : `${cleanRaw.replace(' ', 'T')}:00+05:00`);
  if (!isNaN(parsed.getTime())) {
    const pt = getTashkentNow(parsed);
    const timeText = `${pad(pt.hour)}:${pad(pt.minute)}`;
    return {
      iso: parsed.toISOString(),
      label: `${pad(pt.day)}.${pad(pt.month)} / ${timeText}`,
      timeText
    };
  }

  // Custom human text fallback
  const iso = new Date(`${defaultDateStr}T23:30:00+05:00`).toISOString();
  return { iso, label: cleanRaw, timeText: '23:30' };
}

function formatDeadlineLabel(isoOrRaw) {
  if (!isoOrRaw) return '23:30';
  const d = new Date(isoOrRaw);
  if (isNaN(d.getTime())) return String(isoOrRaw);
  const pt = getTashkentNow(d);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(pt.day)}.${pad(pt.month)} / ${pad(pt.hour)}:${pad(pt.minute)}`;
}

function isBlockedErr(errMsg = '') {
  const s = String(errMsg || '').toLowerCase();
  return s.includes('403') || s.includes('blocked') || s.includes('chat not found') || s.includes('deactivated') || s.includes('forbidden');
}

function buildOpenAppRow(urlSuffix = '', lang = 'uz') {
  const targetUrl = urlSuffix
    ? `${config.miniAppUrl}${config.miniAppUrl.includes('?') ? '&' : '?'}${urlSuffix}`
    : config.miniAppUrl;
  return [createAppButton(t(lang, 'bot.openAppBtn'), targetUrl)];
}

/**
 * Send a single notification safely, marking bot_users.is_blocked=1 if user blocked the bot.
 */
async function safeSendDm(telegramId, htmlText, replyMarkup = null) {
  const tgId = String(telegramId || '').trim();
  if (!/^\d+$/.test(tgId)) return { sent: false, skipped: true };
  try {
    const markup = replyMarkup || { inline_keyboard: [buildOpenAppRow()] };
    const res = await sendTelegramNotification(tgId, htmlText, markup);
    if (!res.sent && !res.simulated && isBlockedErr(res.error)) {
      try { db.markBotUserBlocked(tgId); } catch (e) {}
    }
    return res;
  } catch (err) {
    if (isBlockedErr(err?.message)) {
      try { db.markBotUserBlocked(tgId); } catch (e) {}
    }
    return { sent: false, error: err?.message || 'send_error' };
  }
}

/**
 * Send paced bulk notifications (45ms delay between sends, isolated try/catch).
 */
async function sendPacedBatch(items, paceMs = PACE_MS) {
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const res = await safeSendDm(item.telegramId, item.text, item.replyMarkup);
    if (res.sent || res.simulated) sent++;
    else if (!res.skipped) failed++;
    if (paceMs > 0 && i < items.length - 1) {
      await sleep(paceMs);
    }
  }
  return { total: items.length, sent, failed };
}

function hasEventLog(leagueId, round, matchId, telegramId, reminderType) {
  try {
    const row = db.prepare(`
      SELECT id FROM reminder_logs
      WHERE league_id = ? AND round = ? AND match_id = ? AND telegram_id = ? AND reminder_type = ?
      LIMIT 1
    `).get(leagueId, round, matchId, String(telegramId), reminderType);
    return Boolean(row);
  } catch (e) {
    return false;
  }
}

function recordEventLog(leagueId, round, matchId, telegramId, reminderType) {
  try {
    db.prepare(`
      INSERT OR IGNORE INTO reminder_logs (league_id, round, match_id, telegram_id, reminder_type)
      VALUES (?, ?, ?, ?, ?)
    `).run(leagueId, round, matchId, String(telegramId), reminderType);
  } catch (e) {}
}

// ============================================================================
// 4A. TUR TUGAGANDA -> Liga o'yinchilariga + Adminlarga
// ============================================================================
async function notifyRoundCompleted(leagueId, roundNumber) {
  try {
    const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(leagueId);
    if (!league) return { sent: 0 };

    const leagueName = getLeagueDisplayName(league);
    const settings = db.getNotificationSettings();

    // 1. Always notify Admins so they know they can manually open the next round
    const adminText =
      `🏁 <b>${escapeHtml(leagueName)} — ${roundNumber}-tur yakunlandi!</b>\n\n` +
      `Ushbu turdagi barcha o'yinlar yakunlandi.\n` +
      `Keyingi turni Admin Paneldan ochishingiz mumkin.`;
    const adminMarkup = {
      inline_keyboard: [[createAppButton('⚙️ Admin Panelni ochish', `${config.miniAppUrl}?tab=admin`)]]
    };
    for (const aId of (config.adminId || [])) {
      if (!/^\d+$/.test(String(aId))) continue;
      if (hasEventLog(league.id, roundNumber, 0, aId, 'admin_round_completed')) continue;
      await safeSendDm(aId, adminText, adminMarkup);
      recordEventLog(league.id, roundNumber, 0, aId, 'admin_round_completed');
    }

    if (!settings.events_enabled) {
      return { sent: 0, skippedByToggle: true };
    }

    // 2. Notify active players of this league
    const players = db.prepare(`
      SELECT id, telegram_id FROM participants
      WHERE league_id = ? AND status = 'active' AND telegram_id IS NOT NULL
    `).all(league.id);

    const batch = [];
    for (const p of players) {
      const tg = String(p.telegram_id || '').trim();
      if (!/^\d+$/.test(tg)) continue;
      if (hasEventLog(league.id, roundNumber, 0, tg, 'round_completed')) continue;
      const lang = getUserLang(db, tg);
      const playerMsg = t(lang, 'bot.roundCompleted', {
        league: escapeHtml(leagueName),
        round: roundNumber
      });
      batch.push({
        telegramId: tg,
        text: playerMsg,
        replyMarkup: { inline_keyboard: [buildOpenAppRow('view=standings', lang)] }
      });
      recordEventLog(league.id, roundNumber, 0, tg, 'round_completed');
    }

    const res = await sendPacedBatch(batch);
    if (res.sent > 0) scheduleNeonSync('notif_round_completed');
    return res;
  } catch (err) {
    console.warn('[Notifications] notifyRoundCompleted xatoligi:', err.message);
    return { sent: 0 };
  }
}

// ============================================================================
// 4B. YANGI TUR OCHILGANDA (Admin "Keyingi turni ochish" bosganda)
// ============================================================================
async function notifyNewRoundOpened(leagueId, roundNumber, deadlineLabel = null) {
  try {
    const settings = db.getNotificationSettings();
    if (!settings.events_enabled) return { sent: 0, skippedByToggle: true };

    const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(leagueId);
    if (!league || league.status === 'completed') return { sent: 0 };

    const leagueName = getLeagueDisplayName(league);
    const dlText = deadlineLabel || formatDeadlineLabel(league.round_deadline_at) || '23:30';

    const matches = db.prepare(`
      SELECT
        m.id, m.round, m.status,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ? AND m.round = ?
        AND m.status NOT IN ('finished', 'cancelled', 'postponed')
        AND h.status = 'active' AND a.status = 'active'
    `).all(league.id, roundNumber);

    const batch = [];
    for (const m of matches) {
      const pairs = [
        {
          tg: m.home_tg,
          opp: { clubName: m.away_club || m.away_name, username: m.away_username, firstName: m.away_first_name, playerName: m.away_name, telegramId: m.away_tg }
        },
        {
          tg: m.away_tg,
          opp: { clubName: m.home_club || m.home_name, username: m.home_username, firstName: m.home_first_name, playerName: m.home_name, telegramId: m.home_tg }
        }
      ];

      for (const rec of pairs) {
        const tg = String(rec.tg || '').trim();
        if (!/^\d+$/.test(tg)) continue;
        if (hasEventLog(league.id, roundNumber, m.id, tg, 'round_open')) continue;

        const lang = getUserLang(db, tg);
        const oppTag = formatClubWithUserHtml(rec.opp);
        const text = t(lang, 'bot.newRoundOpened', {
          league: escapeHtml(leagueName),
          round: roundNumber,
          opponent: oppTag,
          deadline: escapeHtml(dlText)
        });

        const rows = [];
        const dmBtn = buildOpponentDmButton(rec.opp, lang);
        if (dmBtn) rows.push([dmBtn]);
        rows.push(buildOpenAppRow(`match_id=${m.id}&view=matches`, lang));

        batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
        recordEventLog(league.id, roundNumber, m.id, tg, 'round_open');
      }
    }

    const res = await sendPacedBatch(batch);
    if (res.sent > 0) scheduleNeonSync('notif_round_opened');
    return res;
  } catch (err) {
    console.warn('[Notifications] notifyNewRoundOpened xatoligi:', err.message);
    return { sent: 0 };
  }
}

// ============================================================================
// 4C. O'YNAMAGAN O'YINCHILARGA AVTO-ESLATMA (18:00 va 21:00 — Asia/Tashkent)
// ============================================================================
async function checkDailyTashkentReminders(nowDate = new Date()) {
  try {
    const settings = db.getNotificationSettings();
    if (!settings.reminders_enabled) return { totalSent: 0, skippedByToggle: true };

    const tNow = getTashkentNow(nowDate);
    let slot = null;
    if (tNow.hour === 18) slot = '18';
    else if (tNow.hour === 21) slot = '21';
    if (!slot) return { totalSent: 0, hour: tNow.hour };

    const col = slot === '18' ? 'reminded18_at' : 'reminded21_at';
    const stampValue = `${tNow.dateKey}T${slot}:00:00+05:00`;

    const activeLeagues = db.prepare(`
      SELECT * FROM leagues
      WHERE status = 'active' AND COALESCE(round_completed, 0) = 0
    `).all();

    const batch = [];
    const remindedMatchIds = [];

    for (const league of activeLeagues) {
      const curRound = league.current_round || 1;
      const leagueName = getLeagueDisplayName(league);

      const unplayed = db.prepare(`
        SELECT
          m.id, m.round, m.${col} as reminded_at, m.agreed_time,
          h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
          a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg
        FROM matches m
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.league_id = ? AND m.round = ? AND m.status = 'scheduled'
          AND h.status = 'active' AND a.status = 'active'
      `).all(league.id, curRound);

      for (const m of unplayed) {
        if (m.reminded_at && String(m.reminded_at).startsWith(tNow.dateKey)) {
          continue; // Already reminded today in this slot!
        }

        const pairs = [
          {
            tg: m.home_tg,
            opp: { clubName: m.away_club || m.away_name, username: m.away_username, firstName: m.away_first_name, playerName: m.away_name, telegramId: m.away_tg }
          },
          {
            tg: m.away_tg,
            opp: { clubName: m.home_club || m.home_name, username: m.home_username, firstName: m.home_first_name, playerName: m.home_name, telegramId: m.home_tg }
          }
        ];

        for (const rec of pairs) {
          const tg = String(rec.tg || '').trim();
          if (!/^\d+$/.test(tg)) continue;
          const lang = getUserLang(db, tg);
          const oppTag = formatClubWithUserHtml(rec.opp);
          const agreedVal = m.agreed_time
            ? (m.agreed_time === 'now' ? (lang === 'pt' ? 'Agora' : (lang === 'en' ? 'Now' : 'Hozir')) : String(m.agreed_time))
            : '';
          const agreedLine = agreedVal
            ? t(lang, 'bot.reminderAgreedLine', { time: escapeHtml(agreedVal) })
            : '';

          const text = t(lang, slot === '18' ? 'bot.reminder18' : 'bot.reminder21', {
            league: escapeHtml(leagueName),
            round: curRound,
            opponent: oppTag,
            agreedLine
          });

          const rows = [];
          const dmBtn = buildOpponentDmButton(rec.opp, lang);
          if (dmBtn) rows.push([dmBtn]);
          rows.push(buildOpenAppRow(`match_id=${m.id}&view=matches`, lang));

          batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
        }

        remindedMatchIds.push(m.id);
      }
    }

    if (remindedMatchIds.length > 0) {
      const updStmt = db.prepare(`UPDATE matches SET ${col} = ? WHERE id = ?`);
      const markTx = db.transaction((ids) => {
        for (const id of ids) updStmt.run(stampValue, id);
      });
      markTx(remindedMatchIds);
    }

    const res = await sendPacedBatch(batch);
    if (remindedMatchIds.length > 0) {
      scheduleNeonSync(`tashkent_reminder_${slot}`);
    }
    return { totalSent: res.sent, slot, matchesCount: remindedMatchIds.length };
  } catch (err) {
    console.warn('[Notifications] checkDailyTashkentReminders xatoligi:', err.message);
    return { totalSent: 0 };
  }
}

// ============================================================================
// 4D. LIGAGA QUR'A TASHLANGANDA (Taqvim generatsiya qilinganda)
// ============================================================================
async function notifyLeagueDrawGenerated(leagueId, deadlineLabel = null) {
  try {
    const settings = db.getNotificationSettings();
    if (!settings.events_enabled) return { sent: 0, skippedByToggle: true };

    const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(leagueId);
    if (!league) return { sent: 0 };

    const leagueName = getLeagueDisplayName(league);
    const dlText = deadlineLabel || formatDeadlineLabel(league.round_deadline_at) || '23:30';

    const round1Matches = db.prepare(`
      SELECT
        m.id, m.round,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ? AND m.round = 1 AND h.status = 'active' AND a.status = 'active'
    `).all(league.id);

    const batch = [];
    for (const m of round1Matches) {
      const pairs = [
        {
          tg: m.home_tg,
          opp: { clubName: m.away_club || m.away_name, username: m.away_username, firstName: m.away_first_name, playerName: m.away_name, telegramId: m.away_tg }
        },
        {
          tg: m.away_tg,
          opp: { clubName: m.home_club || m.home_name, username: m.home_username, firstName: m.home_first_name, playerName: m.home_name, telegramId: m.home_tg }
        }
      ];

      for (const rec of pairs) {
        const tg = String(rec.tg || '').trim();
        if (!/^\d+$/.test(tg)) continue;
        const lang = getUserLang(db, tg);
        const oppTag = formatClubWithUserHtml(rec.opp);
        const text = t(lang, 'bot.drawGenerated', {
          league: escapeHtml(leagueName),
          opponent: oppTag,
          deadline: escapeHtml(dlText)
        });

        const rows = [];
        const dmBtn = buildOpponentDmButton(rec.opp, lang);
        if (dmBtn) rows.push([dmBtn]);
        rows.push(buildOpenAppRow(`match_id=${m.id}&view=matches`, lang));

        batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
      }
    }

    return await sendPacedBatch(batch);
  } catch (err) {
    console.warn('[Notifications] notifyLeagueDrawGenerated xatoligi:', err.message);
    return { sent: 0 };
  }
}

// ============================================================================
// 4E. CHEMPIONLAR LIGASI (ChL) VA CHELLENJ LIGA QUR'ASI
// ============================================================================
async function notifyCupDraw(cupId, deadlineLabel = null) {
  try {
    const settings = db.getNotificationSettings();
    if (!settings.events_enabled) return { sent: 0, skippedByToggle: true };

    const cup = db.prepare('SELECT * FROM cup_tournaments WHERE id = ?').get(cupId);
    if (!cup) return { sent: 0 };

    const cupTitle = cup.type === 'ucl' ? 'Chempionlar Ligasi' : 'Chellenj Liga';
    const dlText = deadlineLabel || computeDefaultDeadline().label;

    const cupMatches = db.prepare(`
      SELECT
        cm.*,
        h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg
      FROM cup_matches cm
      JOIN participants h ON cm.home_participant_id = h.id
      JOIN participants a ON cm.away_participant_id = a.id
      WHERE cm.cup_id = ?
      ORDER BY cm.match_order ASC, cm.id ASC
    `).all(cup.id);

    if (!cupMatches.length) return { sent: 0 };

    const isGroupStage = cupMatches.some(m => m.stage === 'group');
    const batch = [];

    if (isGroupStage) {
      // Collect group members & first opponent per participant
      const groupsMap = new Map(); // groupName -> Map<participantId, teamObj>
      const firstMatchMap = new Map(); // participantId -> { groupName, opp }

      for (const m of cupMatches) {
        if (m.stage !== 'group') continue;
        const gName = m.group_name || 'A';
        if (!groupsMap.has(gName)) groupsMap.set(gName, new Map());
        const gMap = groupsMap.get(gName);
        const hTeam = { id: m.home_participant_id, clubName: m.home_club || m.home_name, username: m.home_username, firstName: m.home_first_name, playerName: m.home_name, telegramId: m.home_tg };
        const aTeam = { id: m.away_participant_id, clubName: m.away_club || m.away_name, username: m.away_username, firstName: m.away_first_name, playerName: m.away_name, telegramId: m.away_tg };
        gMap.set(hTeam.id, hTeam);
        gMap.set(aTeam.id, aTeam);

        if (!firstMatchMap.has(hTeam.id)) firstMatchMap.set(hTeam.id, { groupName: gName, opp: aTeam });
        if (!firstMatchMap.has(aTeam.id)) firstMatchMap.set(aTeam.id, { groupName: gName, opp: hTeam });
      }

      for (const [gName, gMap] of groupsMap.entries()) {
        const allTeams = Array.from(gMap.values());
        for (const team of allTeams) {
          const tg = String(team.telegramId || '').trim();
          if (!/^\d+$/.test(tg)) continue;
          const lang = getUserLang(db, tg);
          const localizedCup = t(lang, cup.type === 'ucl' ? 'bot.cupUcl' : 'bot.cupChallenge');
          const rivals = allTeams
            .filter(tm => tm.id !== team.id)
            .map(tm => formatClubWithUserHtml(tm))
            .join(', ');
          const first = firstMatchMap.get(team.id);
          const firstOppStr = first ? formatClubWithUserHtml(first.opp) : '—';

          const text = t(lang, 'bot.cupDrawGroup', {
            cup: escapeHtml(localizedCup),
            group: escapeHtml(gName),
            rivals,
            firstOpp: firstOppStr,
            deadline: escapeHtml(dlText)
          });

          const rows = [];
          if (first?.opp) {
            const dmBtn = buildOpponentDmButton(first.opp, lang);
            if (dmBtn) rows.push([dmBtn]);
          }
          rows.push(buildOpenAppRow('', lang));
          batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
        }
      }
    } else {
      const stageKeys = { r16: 'bot.stageR16', qf: 'bot.stageQF', semi: 'bot.stageSF', final: 'bot.stageFinal' };
      for (const m of cupMatches) {
        const pairs = [
          {
            tg: m.home_tg,
            opp: { clubName: m.away_club || m.away_name, username: m.away_username, firstName: m.away_first_name, playerName: m.away_name, telegramId: m.away_tg }
          },
          {
            tg: m.away_tg,
            opp: { clubName: m.home_club || m.home_name, username: m.home_username, firstName: m.home_first_name, playerName: m.home_name, telegramId: m.home_tg }
          }
        ];
        for (const rec of pairs) {
          const tg = String(rec.tg || '').trim();
          if (!/^\d+$/.test(tg)) continue;
          const lang = getUserLang(db, tg);
          const localizedCup = t(lang, cup.type === 'ucl' ? 'bot.cupUcl' : 'bot.cupChallenge');
          const localizedStage = stageKeys[m.stage] ? t(lang, stageKeys[m.stage]) : 'Playoff';
          const text = t(lang, 'bot.cupDrawKnockout', {
            cup: escapeHtml(localizedCup),
            stage: escapeHtml(localizedStage),
            opponent: formatClubWithUserHtml(rec.opp),
            deadline: escapeHtml(dlText)
          });
          const rows = [];
          const dmBtn = buildOpponentDmButton(rec.opp, lang);
          if (dmBtn) rows.push([dmBtn]);
          rows.push(buildOpenAppRow('', lang));
          batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
        }
      }
    }

    return await sendPacedBatch(batch);
  } catch (err) {
    console.warn('[Notifications] notifyCupDraw xatoligi:', err.message);
    return { sent: 0 };
  }
}

async function notifyPlayoffBracketDraw(bracket, deadlineLabel = null) {
  try {
    const settings = db.getNotificationSettings();
    if (!settings.events_enabled) return { sent: 0, skippedByToggle: true };
    if (!bracket) return { sent: 0 };

    const playoffType = String(bracket.type || 'UCL').trim().toUpperCase();
    const dlText = deadlineLabel || computeDefaultDeadline().label;
    const stages = [
      { key: 'R16', label: '1/8 Final' },
      { key: 'QF', label: 'Chorak final' },
      { key: 'SF', label: 'Yarim final' },
      { key: 'FINAL', label: 'Final' }
    ];

    // Pick the first populated knockout round — STRICTLY skipping any TBD/empty slots!
    let activeStage = null;
    let activeMatches = [];
    for (const st of stages) {
      const list = Array.isArray(bracket[st.key]) ? bracket[st.key] : [];
      const paired = list.filter(m =>
        m &&
        m.home && m.away &&
        !m.home.is_tbd && !m.away.is_tbd &&
        m.home.participant_id && m.away.participant_id &&
        !m.winner
      );
      if (paired.length > 0) {
        activeStage = st;
        activeMatches = paired;
        break;
      }
    }
    if (!activeStage || activeMatches.length === 0) return { sent: 0, tracked: 0 };

    // Resolve telegram_id + first_name from participants table
    const pLookup = db.prepare('SELECT id, telegram_id, username, first_name, player_name, club_name FROM participants WHERE id = ?');
    const batch = [];
    const seenTg = new Set();

    for (const m of activeMatches) {
      const hRow = m.home?.participant_id ? pLookup.get(m.home.participant_id) : null;
      const aRow = m.away?.participant_id ? pLookup.get(m.away.participant_id) : null;
      const hObj = {
        clubName: m.home.club_name || hRow?.club_name || hRow?.player_name,
        username: m.home.username || hRow?.username,
        firstName: hRow?.first_name,
        playerName: hRow?.player_name || m.home.player_name,
        telegramId: hRow?.telegram_id
      };
      const aObj = {
        clubName: m.away.club_name || aRow?.club_name || aRow?.player_name,
        username: m.away.username || aRow?.username,
        firstName: aRow?.first_name,
        playerName: aRow?.player_name || m.away.player_name,
        telegramId: aRow?.telegram_id
      };

      const pairs = [
        { tg: hObj.telegramId, opp: aObj },
        { tg: aObj.telegramId, opp: hObj }
      ];
      for (const rec of pairs) {
        const tg = String(rec.tg || '').trim();
        if (!/^\d+$/.test(tg) || seenTg.has(tg)) continue;
        seenTg.add(tg);
        const lang = getUserLang(db, tg);
        const localizedTitle = t(lang, playoffType === 'CHALLENGE' ? 'bot.cupChallenge' : 'bot.cupUcl');
        const stageKeyMap = { R16: 'bot.stageR16', QF: 'bot.stageQF', SF: 'bot.stageSF', FINAL: 'bot.stageFinal' };
        const localizedStage = stageKeyMap[activeStage.key] ? t(lang, stageKeyMap[activeStage.key]) : activeStage.label;
        const text = t(lang, 'bot.cupDrawKnockout', {
          cup: escapeHtml(localizedTitle),
          stage: escapeHtml(localizedStage),
          opponent: formatClubWithUserHtml(rec.opp),
          deadline: escapeHtml(dlText)
        });
        const rows = [];
        const dmBtn = buildOpponentDmButton(rec.opp, lang);
        if (dmBtn) rows.push([dmBtn]);
        rows.push(buildOpenAppRow('', lang));
        batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
      }
    }

    // Send paced messages and persist every sent (chat_id, message_id) into `playoff_sent_messages`
    const insertSent = db.prepare(`
      INSERT INTO playoff_sent_messages (playoff_type, chat_id, message_id, created_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    `);
    let sent = 0;
    let failed = 0;
    let tracked = 0;

    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      const res = await safeSendDm(item.telegramId, item.text, item.replyMarkup);
      if (res.sent || res.simulated) {
        sent++;
        if (res.sent && res.messageId) {
          try {
            insertSent.run(playoffType, String(res.chatId || item.telegramId), Number(res.messageId));
            tracked++;
          } catch (e) {}
        }
      } else if (!res.skipped) {
        failed++;
      }
      if (PACE_MS > 0 && i < batch.length - 1) {
        await sleep(PACE_MS);
      }
    }

    if (tracked > 0) {
      scheduleNeonSync('playoff_sent_messages');
    }

    return { total: batch.length, sent, failed, tracked };
  } catch (err) {
    console.warn('[Notifications] notifyPlayoffBracketDraw xatoligi:', err.message);
    return { sent: 0, tracked: 0 };
  }
}

/**
 * Delete all previously tracked Telegram draw messages for `playoffType` ('UCL' | 'CHALLENGE')
 * across all players/chats, then clear those rows from `playoff_sent_messages`.
 */
async function deletePlayoffDrawMessages(playoffType, options = {}) {
  const database = options.dbRef || db;
  const skipSync = Boolean(options.skipSync || options.dbRef);
  const type = String(playoffType || 'UCL').trim().toUpperCase();
  const telegram = options.telegramRef !== undefined
    ? options.telegramRef
    : (getBotInstance()?.telegram || null);

  let rows = [];
  try {
    rows = database.prepare(
      'SELECT id, chat_id, message_id FROM playoff_sent_messages WHERE UPPER(playoff_type) = ? ORDER BY id ASC'
    ).all(type);
  } catch (e) {
    return { total: 0, deletedCount: 0, failedCount: 0 };
  }

  let deletedCount = 0;
  let failedCount = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (telegram && typeof telegram.deleteMessage === 'function') {
      try {
        await telegram.deleteMessage(row.chat_id, Number(row.message_id));
        deletedCount++;
      } catch (err) {
        failedCount++;
      }
      if (!options.noDelay && i < rows.length - 1) {
        await sleep(35);
      }
    } else {
      failedCount++;
    }
  }

  try {
    database.prepare('DELETE FROM playoff_sent_messages WHERE UPPER(playoff_type) = ?').run(type);
    if (!skipSync && rows.length > 0) {
      scheduleNeonSync('playoff_sent_messages');
    }
  } catch (e) {}

  return {
    total: rows.length,
    deletedCount,
    failedCount
  };
}

/**
 * Optional one-time notice for previously sent (untracked) draw messages when admin cancels/resets a draw.
 */
async function notifyPlayoffDrawCancelled(playoffType) {
  try {
    const type = String(playoffType || 'UCL').trim().toUpperCase();
    const minRank = type === 'CHALLENGE' ? 5 : 1;
    const maxRank = type === 'CHALLENGE' ? 8 : 4;

    const leagues = db.prepare('SELECT * FROM leagues ORDER BY id DESC').all();
    const latestByCode = new Map();
    for (const l of leagues) {
      const code = String(l.code || 'A').toUpperCase();
      if (!latestByCode.has(code)) latestByCode.set(code, l);
    }

    const recipients = new Set();
    for (const league of latestByCode.values()) {
      const parts = db.prepare(
        "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'archived')"
      ).all(league.id);
      const ms = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);
      const standings = calculateStandings(parts, ms);
      const slice = standings.filter(s => s.rank >= minRank && s.rank <= maxRank);
      const byId = new Map(parts.map(p => [p.id, p]));
      for (const s of slice) {
        const tg = String(byId.get(s.participant_id)?.telegram_id || s.telegram_id || '').trim();
        if (/^\d+$/.test(tg)) recipients.add(tg);
      }
    }

    const batch = [];
    for (const tg of recipients) {
      const lang = getUserLang(db, tg);
      const cupName = t(lang, type === 'CHALLENGE' ? 'bot.cupChallenge' : 'bot.cupUcl');
      const text = lang === 'pt'
        ? `⚠️ <b>Por motivo técnico, o sorteio anterior da ${escapeHtml(cupName)} foi cancelado.</b>\nUm novo sorteio será anunciado separadamente.`
        : (lang === 'en'
          ? `⚠️ <b>Due to a technical issue, the previous ${escapeHtml(cupName)} draw has been cancelled.</b>\nThe new draw will be announced separately.`
          : `⚠️ <b>Texnik sabab tufayli oldingi ${escapeHtml(cupName)} qur'asi bekor qilindi.</b>\nYangi qur'a alohida e'lon qilinadi.`);
      batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: [buildOpenAppRow('', lang)] } });
    }

    if (batch.length === 0) return { total: 0, sent: 0, failed: 0 };
    return await sendPacedBatch(batch);
  } catch (err) {
    console.warn('[Notifications] notifyPlayoffDrawCancelled xatoligi:', err.message);
    return { total: 0, sent: 0, failed: 0 };
  }
}

// ============================================================================
// 4F. MAVSUM TUGAGANDA
// ============================================================================
async function notifySeasonCompleted(leagueId, precomputedStandings = null) {
  try {
    const settings = db.getNotificationSettings();
    if (!settings.events_enabled) return { sent: 0, skippedByToggle: true };

    const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(leagueId);
    if (!league) return { sent: 0 };

    const leagueName = getLeagueDisplayName(league);
    const participants = db.prepare(
      "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'archived')"
    ).all(league.id);
    const matches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);
    const standings = Array.isArray(precomputedStandings) && precomputedStandings.length > 0
      ? precomputedStandings
      : calculateStandings(participants, matches);

    if (!standings.length) return { sent: 0 };

    const pById = new Map(participants.map(p => [p.id, p]));
    const champ = standings[0];
    const champFull = pById.get(champ.participant_id) || {};
    const champTag = formatClubWithUserHtml({
      clubName: champ.club_name || champ.player_name,
      username: champ.username || champFull.username,
      firstName: champFull.first_name,
      playerName: champ.player_name,
      telegramId: champFull.telegram_id
    });

    const batch = [];
    for (const row of standings) {
      const full = pById.get(row.participant_id) || {};
      const tg = String(full.telegram_id || row.telegram_id || '').trim();
      if (!/^\d+$/.test(tg)) continue;
      if (hasEventLog(league.id, 0, 0, tg, 'season_completed')) continue;

      const lang = getUserLang(db, tg);
      let qualLine = '';
      if (row.rank >= 1 && row.rank <= 4) {
        qualLine = t(lang, 'bot.qualUcl');
      } else if (row.rank >= 5 && row.rank <= 8) {
        qualLine = t(lang, 'bot.qualChallenge');
      }

      const text = t(lang, 'bot.seasonCompleted', {
        league: escapeHtml(leagueName),
        champion: champTag,
        rank: row.rank,
        points: row.points || 0,
        qualLine
      });

      batch.push({
        telegramId: tg,
        text,
        replyMarkup: { inline_keyboard: [buildOpenAppRow('view=standings', lang)] }
      });
      recordEventLog(league.id, 0, 0, tg, 'season_completed');
    }

    const res = await sendPacedBatch(batch);
    if (res.sent > 0) scheduleNeonSync('notif_season_completed');
    return res;
  } catch (err) {
    console.warn('[Notifications] notifySeasonCompleted xatoligi:', err.message);
    return { sent: 0 };
  }
}

// ============================================================================
// 4G. QO'SHIMCHA AVTO-XABARLAR (Bahs/Dispute, Texnik 0:3, Admin Postpone)
// ============================================================================
async function notifyMatchDisputed(match, disputerIsHome, reasonText = '') {
  try {
    const league = db.prepare('SELECT id, code, name FROM leagues WHERE id = ?').get(match.league_id);
    const leagueName = getLeagueDisplayName(league);
    const homeTag = formatClubWithUserHtml({
      clubName: match.home_club || match.home_club_name || match.home_name,
      username: match.home_username,
      firstName: match.home_first_name,
      playerName: match.home_name,
      telegramId: match.home_tg
    });
    const awayTag = formatClubWithUserHtml({
      clubName: match.away_club || match.away_club_name || match.away_name,
      username: match.away_username,
      firstName: match.away_first_name,
      playerName: match.away_name,
      telegramId: match.away_tg
    });
    const disputerTag = disputerIsHome ? homeTag : awayTag;
    const scoreStr = (match.home_score !== null && match.away_score !== null)
      ? `${match.home_score} : ${match.away_score}`
      : '— : —';

    const reasonLine = reasonText ? `\nSabab: <i>${escapeHtml(reasonText)}</i>` : '';
    const adminMsgText = t('uz', 'bot.scoreDisputed', {
      league: escapeHtml(leagueName),
      round: match.round,
      home: homeTag,
      away: awayTag,
      score: escapeHtml(scoreStr),
      disputer: disputerTag,
      reasonLine
    });

    const adminMarkup = {
      inline_keyboard: [[createAppButton('⚙️ Admin Panelda ko‘rish', `${config.miniAppUrl}?tab=admin`)]]
    };

    // Notify all admins
    for (const aId of (config.adminId || [])) {
      await safeSendDm(aId, adminMsgText, adminMarkup);
    }

    // Notify the other player whose submitted score was rejected (in their own language)
    const otherTg = disputerIsHome ? match.away_tg : match.home_tg;
    if (otherTg && /^\d+$/.test(String(otherTg))) {
      const otherLang = getUserLang(db, otherTg);
      const otherReasonLine = reasonText
        ? t(otherLang, 'bot.reasonLabel', { reason: escapeHtml(reasonText) })
        : '';
      const otherMsgText = t(otherLang, 'bot.scoreDisputed', {
        league: escapeHtml(leagueName),
        round: match.round,
        home: homeTag,
        away: awayTag,
        score: escapeHtml(scoreStr),
        disputer: disputerTag,
        reasonLine: otherReasonLine
      });
      await safeSendDm(otherTg, otherMsgText, {
        inline_keyboard: [buildOpenAppRow(`match_id=${match.id}&view=matches`, otherLang)]
      });
    }
  } catch (err) {
    console.warn('[Notifications] notifyMatchDisputed xatoligi:', err.message);
  }
}

async function notifyTechnicalLoss({ telegramId, roundNumber, techLossesTotal }) {
  try {
    const tg = String(telegramId || '').trim();
    if (!/^\d+$/.test(tg)) return;
    const lang = getUserLang(db, tg);
    const total = Math.max(1, Number(techLossesTotal) || 1);
    let extra = '';
    if (total === 2) {
      extra = t(lang, 'bot.techLossWarn2');
    } else if (total >= 3) {
      extra = t(lang, 'bot.techLossExpel');
    }
    const text = t(lang, 'bot.techLoss', { round: roundNumber, total, extra });
    await safeSendDm(tg, text, { inline_keyboard: [buildOpenAppRow('view=standings', lang)] });
  } catch (err) {
    console.warn('[Notifications] notifyTechnicalLoss xatoligi:', err.message);
  }
}

async function notifyAdminPostponedMatch(match) {
  try {
    const homeClub = escapeHtml(match.home_club || match.home_club_name || match.home_name || 'Mezbon');
    const awayClub = escapeHtml(match.away_club || match.away_club_name || match.away_name || 'Mehmon');
    for (const tgId of [match.home_tg, match.away_tg]) {
      if (!tgId || !/^\d+$/.test(String(tgId))) continue;
      const lang = getUserLang(db, tgId);
      const text = t(lang, 'bot.adminPostponed', { round: match.round, home: homeClub, away: awayClub });
      await safeSendDm(tgId, text, { inline_keyboard: [buildOpenAppRow('view=matches', lang)] });
    }
  } catch (err) {
    console.warn('[Notifications] notifyAdminPostponedMatch xatoligi:', err.message);
  }
}

// ============================================================================
// SCHEDULER (Checks Asia/Tashkent 18:00/21:00 reminders & 23:30 Night Referee every 60s)
// ============================================================================
function startNotificationsScheduler() {
  if (schedulerTimer) return;
  // Lightweight 60s clock check (0 Neon queries when outside scheduled windows or already run!)
  schedulerTimer = setInterval(() => {
    checkDailyTashkentReminders().catch(() => {});
    try {
      const { runNightlyRefereeAndInactiveChecks } = require('./aiAnalyticsService');
      runNightlyRefereeAndInactiveChecks().catch(() => {});
    } catch (e) {}
    try {
      const { checkAgreedTimeReminders } = require('./matchmakerService');
      checkAgreedTimeReminders().catch(() => {});
    } catch (e) {}
  }, 60 * 1000);
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

module.exports = {
  PACE_MS,
  formatPlayerMentionHtml,
  formatClubWithUserHtml,
  buildOpponentDmButton,
  getLeagueDisplayName,
  getTashkentNow,
  computeDefaultDeadline,
  formatDeadlineLabel,
  safeSendDm,
  sendPacedBatch,
  notifyRoundCompleted,
  notifyNewRoundOpened,
  checkDailyTashkentReminders,
  notifyLeagueDrawGenerated,
  notifyCupDraw,
  notifyPlayoffBracketDraw,
  deletePlayoffDrawMessages,
  notifyPlayoffDrawCancelled,
  notifySeasonCompleted,
  notifyMatchDisputed,
  notifyTechnicalLoss,
  notifyAdminPostponedMatch,
  startNotificationsScheduler
};
