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
const { sendTelegramNotification, createAppButton, escapeHtml } = require('./botNotifier');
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
function buildOpponentDmButton({ username, telegramId } = {}) {
  const cleanU = username ? String(username).trim().replace(/^@+/, '') : '';
  if (cleanU && cleanU.toLowerCase() !== 'undefined') {
    return { text: '💬 Raqibga yozish', url: `https://t.me/${cleanU}` };
  }
  const cleanId = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (/^\d+$/.test(cleanId)) {
    return { text: '💬 Raqibga yozish', url: `tg://user?id=${cleanId}` };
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

function buildOpenAppRow(urlSuffix = '') {
  const targetUrl = urlSuffix
    ? `${config.miniAppUrl}${config.miniAppUrl.includes('?') ? '&' : '?'}${urlSuffix}`
    : config.miniAppUrl;
  return [createAppButton('🏆 Turnirni ochish', targetUrl)];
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

    const playerMsg =
      `🏁 <b>${escapeHtml(leagueName)} — ${roundNumber}-tur rasman yakunlandi!</b>\n\n` +
      `Barcha natijalar jadvalga kiritildi. Keyingi tur ochilishi bilan sizga xabar beramiz.`;
    const playerMarkup = {
      inline_keyboard: [buildOpenAppRow('view=standings')]
    };

    const batch = [];
    for (const p of players) {
      const tg = String(p.telegram_id || '').trim();
      if (!/^\d+$/.test(tg)) continue;
      if (hasEventLog(league.id, roundNumber, 0, tg, 'round_completed')) continue;
      batch.push({ telegramId: tg, text: playerMsg, replyMarkup: playerMarkup });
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

        const oppTag = formatClubWithUserHtml(rec.opp);
        const text =
          `⚽ <b>${escapeHtml(leagueName)} — ${roundNumber}-tur ochildi!</b>\n\n` +
          `Sizning raqibingiz: ${oppTag}\n` +
          `Muddat: <b>${escapeHtml(dlText)}</b> gacha o'ynab hisobni kiriting!`;

        const rows = [];
        const dmBtn = buildOpponentDmButton(rec.opp);
        if (dmBtn) rows.push([dmBtn]);
        rows.push(buildOpenAppRow(`match_id=${m.id}&view=matches`));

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
// 4C. O'YNAMAGAN O'YINCHILARGA AVTO-ESLATMA (16:00 va 21:00 — Asia/Tashkent)
// ============================================================================
async function checkDailyTashkentReminders(nowDate = new Date()) {
  try {
    const settings = db.getNotificationSettings();
    if (!settings.reminders_enabled) return { totalSent: 0, skippedByToggle: true };

    const t = getTashkentNow(nowDate);
    let slot = null;
    if (t.hour === 16) slot = '16';
    else if (t.hour === 21) slot = '21';
    if (!slot) return { totalSent: 0, hour: t.hour };

    const col = slot === '16' ? 'reminded16_at' : 'reminded21_at';
    const stampValue = `${t.dateKey}T${slot}:00:00+05:00`;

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
          m.id, m.round, m.${col} as reminded_at,
          h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
          a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg
        FROM matches m
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.league_id = ? AND m.round = ? AND m.status = 'scheduled'
          AND h.status = 'active' AND a.status = 'active'
      `).all(league.id, curRound);

      for (const m of unplayed) {
        if (m.reminded_at && String(m.reminded_at).startsWith(t.dateKey)) {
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
          const oppTag = formatClubWithUserHtml(rec.opp);

          const text = slot === '16'
            ? `⏰ <b>Eslatma!</b> ${escapeHtml(leagueName)} ${curRound}-tur o'yiningiz hali o'ynalmadi.\n` +
              `Raqib: ${oppTag}.\n` +
              `Muddat: <b>bugun 23:30 gacha</b>.`
            : `🚨 <b>Shoshilinch eslatma!</b> ${escapeHtml(leagueName)} ${curRound}-tur yakunlanishiga <b>2 soat 30 daqiqa</b> qoldi (23:30 gacha).\n` +
              `Raqib: ${oppTag}.\n` +
              `O'ynalmasa texnik mag'lubiyat (0:3) yozilishi mumkin!`;

          const rows = [];
          const dmBtn = buildOpponentDmButton(rec.opp);
          if (dmBtn) rows.push([dmBtn]);
          rows.push(buildOpenAppRow(`match_id=${m.id}&view=matches`));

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
        const oppTag = formatClubWithUserHtml(rec.opp);
        const text =
          `🎲 <b>${escapeHtml(leagueName)} qur'asi tashlandi!</b>\n\n` +
          `1-turdagi raqibingiz: ${oppTag}\n` +
          `Muddat: <b>${escapeHtml(dlText)}</b> gacha o'ynab natijani kiriting!`;

        const rows = [];
        const dmBtn = buildOpponentDmButton(rec.opp);
        if (dmBtn) rows.push([dmBtn]);
        rows.push(buildOpenAppRow(`match_id=${m.id}&view=matches`));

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
          const rivals = allTeams
            .filter(t => t.id !== team.id)
            .map(t => formatClubWithUserHtml(t))
            .join(', ');
          const first = firstMatchMap.get(team.id);
          const firstOppStr = first ? formatClubWithUserHtml(first.opp) : '—';

          const text =
            `🏆 <b>${escapeHtml(cupTitle)} qur'asi tashlandi!</b>\n\n` +
            `Siz <b>${escapeHtml(gName)}-guruhga</b> tushdingiz.\n` +
            `Guruhdagi raqiblaringiz: ${rivals}\n` +
            `1-tur raqibi: ${firstOppStr}, muddat: <b>${escapeHtml(dlText)}</b> gacha.`;

          const rows = [];
          if (first?.opp) {
            const dmBtn = buildOpponentDmButton(first.opp);
            if (dmBtn) rows.push([dmBtn]);
          }
          rows.push(buildOpenAppRow());
          batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
        }
      }
    } else {
      const stageNames = { r16: '1/8 Final', qf: 'Chorak final', semi: 'Yarim final', final: 'Final' };
      for (const m of cupMatches) {
        const stageLabel = stageNames[m.stage] || 'Pley-off';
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
          const text =
            `🏆 <b>${escapeHtml(cupTitle)} — ${escapeHtml(stageLabel)} qur'asi!</b>\n\n` +
            `Raqibingiz: ${formatClubWithUserHtml(rec.opp)}\n` +
            `Muddat: <b>${escapeHtml(dlText)}</b> gacha.`;
          const rows = [];
          const dmBtn = buildOpponentDmButton(rec.opp);
          if (dmBtn) rows.push([dmBtn]);
          rows.push(buildOpenAppRow());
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

    const title = bracket.title || (bracket.type === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi');
    const dlText = deadlineLabel || computeDefaultDeadline().label;
    const stages = [
      { key: 'R16', label: '1/8 Final' },
      { key: 'QF', label: 'Chorak final' },
      { key: 'SF', label: 'Yarim final' },
      { key: 'FINAL', label: 'Final' }
    ];

    // Pick the first populated knockout round
    let activeStage = null;
    let activeMatches = [];
    for (const st of stages) {
      const list = Array.isArray(bracket[st.key]) ? bracket[st.key] : [];
      const paired = list.filter(m => m && m.home && m.away && !m.winner);
      if (paired.length > 0) {
        activeStage = st;
        activeMatches = paired;
        break;
      }
    }
    if (!activeStage || activeMatches.length === 0) return { sent: 0 };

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
        const text =
          `🏆 <b>${escapeHtml(title)} — ${escapeHtml(activeStage.label)} qur'asi!</b>\n\n` +
          `Raqibingiz: ${formatClubWithUserHtml(rec.opp)}\n` +
          `Muddat: <b>${escapeHtml(dlText)}</b> gacha.`;
        const rows = [];
        const dmBtn = buildOpponentDmButton(rec.opp);
        if (dmBtn) rows.push([dmBtn]);
        rows.push(buildOpenAppRow());
        batch.push({ telegramId: tg, text, replyMarkup: { inline_keyboard: rows } });
      }
    }

    return await sendPacedBatch(batch);
  } catch (err) {
    console.warn('[Notifications] notifyPlayoffBracketDraw xatoligi:', err.message);
    return { sent: 0 };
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

      let qualLine = '';
      if (row.rank >= 1 && row.rank <= 4) {
        qualLine = `\n\nTabriklaymiz! Siz <b>Chempionlar Ligasiga</b> yo'llanma oldingiz!`;
      } else if (row.rank >= 5 && row.rank <= 8) {
        qualLine = `\n\nSiz <b>Chellenj Ligaga</b> yo'llanma oldingiz!`;
      }

      const text =
        `🏆 <b>${escapeHtml(leagueName)} mavsumi yakunlandi!</b>\n\n` +
        `Chempion: ${champTag}\n` +
        `Sizning yakuniy o'rningiz: <b>${row.rank}-o'rin</b> (<b>${row.points || 0}</b> ochko)${qualLine}`;

      batch.push({
        telegramId: tg,
        text,
        replyMarkup: { inline_keyboard: [buildOpenAppRow('view=standings')] }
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

    const msgText =
      `⚠️ <b>Natija rad etildi (Bahsli o'yin)</b>\n\n` +
      `Liga: <b>${escapeHtml(leagueName)}</b> | <b>${match.round}-tur</b>\n` +
      `Juftlik: ${homeTag} vs ${awayTag}\n` +
      `Kiritilgan hisob: <b>${escapeHtml(scoreStr)}</b>\n` +
      `Holat: Natija rad etildi (Bahsli o'yin)\n` +
      `Rad etgan tomon: ${disputerTag}` +
      (reasonText ? `\nSabab: <i>${escapeHtml(reasonText)}</i>` : '');

    const adminMarkup = {
      inline_keyboard: [[createAppButton('⚙️ Admin Panelda ko‘rish', `${config.miniAppUrl}?tab=admin`)]]
    };
    const playerMarkup = {
      inline_keyboard: [buildOpenAppRow(`match_id=${match.id}&view=matches`)]
    };

    // Notify all admins
    for (const aId of (config.adminId || [])) {
      await safeSendDm(aId, msgText, adminMarkup);
    }

    // Notify the other player whose submitted score was rejected
    const otherTg = disputerIsHome ? match.away_tg : match.home_tg;
    if (otherTg && /^\d+$/.test(String(otherTg))) {
      await safeSendDm(otherTg, msgText, playerMarkup);
    }
  } catch (err) {
    console.warn('[Notifications] notifyMatchDisputed xatoligi:', err.message);
  }
}

async function notifyTechnicalLoss({ telegramId, roundNumber, techLossesTotal }) {
  try {
    const tg = String(telegramId || '').trim();
    if (!/^\d+$/.test(tg)) return;
    const total = Math.max(1, Number(techLossesTotal) || 1);
    let extra = '';
    if (total === 2) {
      extra = `\n\n⚠️ <b>Diqqat! Yana 1 ta texnik mag'lubiyat olsangiz turnirdan chetlatilasiz!</b>`;
    } else if (total >= 3) {
      extra = `\n\n🚫 <b>3 ta texnik mag'lubiyat sabab turnirdan chetlatildingiz.</b>`;
    }
    const text = `⚠️ Sizga <b>${roundNumber}-tur</b> uchun texnik mag'lubiyat (<b>0:3</b>) yozildi (Jami: <b>${total}/3</b>).${extra}`;
    await safeSendDm(tg, text, { inline_keyboard: [buildOpenAppRow('view=standings')] });
  } catch (err) {
    console.warn('[Notifications] notifyTechnicalLoss xatoligi:', err.message);
  }
}

async function notifyAdminPostponedMatch(match) {
  try {
    const homeClub = escapeHtml(match.home_club || match.home_club_name || match.home_name || 'Mezbon');
    const awayClub = escapeHtml(match.away_club || match.away_club_name || match.away_name || 'Mehmon');
    const text = `⏸️ Sizning <b>${match.round}-turdagi</b> <b>${homeClub}</b> vs <b>${awayClub}</b> o'yiningiz admin tomonidan <b>QOLDIRILDI</b>.`;
    const markup = { inline_keyboard: [buildOpenAppRow('view=matches')] };
    if (match.home_tg) await safeSendDm(match.home_tg, text, markup);
    if (match.away_tg) await safeSendDm(match.away_tg, text, markup);
  } catch (err) {
    console.warn('[Notifications] notifyAdminPostponedMatch xatoligi:', err.message);
  }
}

// ============================================================================
// SCHEDULER (Checks Asia/Tashkent 16:00 & 21:00 every 60 seconds)
// ============================================================================
function startNotificationsScheduler() {
  if (schedulerTimer) return;
  // Lightweight 60s clock check (0 Neon queries when outside 16:00/21:00 or already reminded!)
  schedulerTimer = setInterval(() => {
    checkDailyTashkentReminders().catch(() => {});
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
  notifySeasonCompleted,
  notifyMatchDisputed,
  notifyTechnicalLoss,
  notifyAdminPostponedMatch,
  startNotificationsScheduler
};
