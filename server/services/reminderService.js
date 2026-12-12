const db = require('../db');
const config = require('../config');
const { sendTelegramNotification, createAppButton, escapeHtml } = require('./botNotifier');
const { scheduleNeonSync } = require('./neonSync');

let reminderTimer = null;

function hasAlreadyReminded(leagueId, round, matchId, telegramId, reminderType) {
  const row = db.prepare(`
    SELECT id FROM reminder_logs
    WHERE league_id = ? AND round = ? AND match_id = ? AND telegram_id = ? AND reminder_type = ?
    LIMIT 1
  `).get(leagueId, round, matchId, String(telegramId), reminderType);
  return Boolean(row);
}

function logReminder(leagueId, round, matchId, telegramId, reminderType) {
  try {
    db.prepare(`
      INSERT OR IGNORE INTO reminder_logs (league_id, round, match_id, telegram_id, reminder_type)
      VALUES (?, ?, ?, ?, ?)
    `).run(leagueId, round, matchId, String(telegramId), reminderType);
  } catch (e) {}
}

/**
 * Send private DM reminders when a new round opens (NEVER auto-posts to any channel).
 */
async function sendRoundOpenReminders(leagueId, roundNumber) {
  try {
    const league = db.prepare('SELECT * FROM leagues WHERE id = ?').get(leagueId);
    if (!league || league.status === 'completed') return { sent: 0 };

    const matches = db.prepare(`
      SELECT
        m.id, m.round, m.status,
        h.player_name as home_name, h.club_name as home_club, h.telegram_id as home_tg,
        a.player_name as away_name, a.club_name as away_club, a.telegram_id as away_tg
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE m.league_id = ? AND m.round = ? AND m.status NOT IN ('finished', 'cancelled') AND h.status = 'active' AND a.status = 'active'
    `).all(leagueId, roundNumber);

    let sent = 0;
    const divLabel = `${(league.code || 'A').toUpperCase()} Liga`;
    const markup = {
      inline_keyboard: [[createAppButton('📱 O‘yinimni ochish', `${config.miniAppUrl}?view=matches`)]]
    };

    for (const m of matches) {
      const pairs = [
        { tg: m.home_tg, myClub: m.home_club || m.home_name, oppName: m.away_name, oppClub: m.away_club || m.away_name },
        { tg: m.away_tg, myClub: m.away_club || m.away_name, oppName: m.home_name, oppClub: m.home_club || m.home_name }
      ];
      for (const rec of pairs) {
        if (!rec.tg || !/^\d+$/.test(String(rec.tg))) continue;
        if (hasAlreadyReminded(leagueId, roundNumber, m.id, rec.tg, 'round_open')) continue;

        const msg = `🔔 <b>${escapeHtml(divLabel)} — ${roundNumber}-tur ochildi!</b>\n\n` +
          `⚔️ Sizning raqibingiz: <b>${escapeHtml(rec.oppClub)}</b> (${escapeHtml(rec.oppName)})\n` +
          `⏱ Dedlayn: <b>24 soat</b> (dedlaynga 1 soat qolganda "go" tashlash taqiqlangan).\n\n` +
          `O‘yinni o‘ynab, yakuniy skrinshotni Mini App orqali yuboring.`;

        await sendTelegramNotification(rec.tg, msg, markup).catch(() => {});
        logReminder(leagueId, roundNumber, m.id, rec.tg, 'round_open');
        sent++;
      }
    }
    if (sent > 0) scheduleNeonSync('round_open_reminders');
    return { sent };
  } catch (err) {
    console.warn('Round open reminder warning:', err.message);
    return { sent: 0 };
  }
}

/**
 * Check all active leagues' 24h round deadlines and send private DM reminders
 * at <=6h remaining and <=1h remaining to unplayed participants only.
 */
async function checkUpcomingDeadlines() {
  try {
    const activeLeagues = db.prepare(`
      SELECT * FROM leagues
      WHERE status = 'active' AND round_deadline_at IS NOT NULL AND round_deadline_at != ''
    `).all();

    const nowMs = Date.now();
    let totalSent = 0;

    for (const league of activeLeagues) {
      const deadlineMs = new Date(league.round_deadline_at).getTime();
      if (!Number.isFinite(deadlineMs)) continue;

      const remainingMs = deadlineMs - nowMs;
      if (remainingMs <= 0) continue;

      const remainingHours = remainingMs / (60 * 60 * 1000);
      let reminderType = null;
      let timeText = '';
      if (remainingHours <= 1) {
        reminderType = 'deadline_1h';
        timeText = '1 soatdan kam vaqt qoldi! (Eslatma: oxirgi 1 soat ichida "go" tashlash taqiqlangan)';
      } else if (remainingHours <= 6) {
        reminderType = 'deadline_6h';
        timeText = '6 soatdan kam vaqt qoldi!';
      }

      if (!reminderType) continue;

      const curRound = league.current_round || 1;
      const unplayed = db.prepare(`
        SELECT
          m.id, m.round,
          h.player_name as home_name, h.club_name as home_club, h.telegram_id as home_tg,
          a.player_name as away_name, a.club_name as away_club, a.telegram_id as away_tg
        FROM matches m
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.league_id = ? AND m.round = ? AND m.status = 'scheduled' AND h.status = 'active' AND a.status = 'active'
      `).all(league.id, curRound);

      const divLabel = `${(league.code || 'A').toUpperCase()} Liga`;
      const markup = {
        inline_keyboard: [[createAppButton('⚽ Natija kiritish', `${config.miniAppUrl}?view=matches`)]]
      };

      for (const m of unplayed) {
        const recipients = [
          { tg: m.home_tg, opp: m.away_club || m.away_name },
          { tg: m.away_tg, opp: m.home_club || m.home_name }
        ];
        for (const r of recipients) {
          if (!r.tg || !/^\d+$/.test(String(r.tg))) continue;
          if (hasAlreadyReminded(league.id, curRound, m.id, r.tg, reminderType)) continue;

          const msg = `⏳ <b>Dedlayn eslatmasi (${escapeHtml(divLabel)}, ${curRound}-tur)</b>\n\n` +
            `Raqib: <b>${escapeHtml(r.opp)}</b>\n` +
            `⚠️ ${timeText}\n\n` +
            `Texnik mag‘lubiyat (0:3) olmaslik uchun o‘yinni vaqtida yakunlab skrinshot yuboring.`;

          await sendTelegramNotification(r.tg, msg, markup).catch(() => {});
          logReminder(league.id, curRound, m.id, r.tg, reminderType);
          totalSent++;
        }
      }
    }

    if (totalSent > 0) scheduleNeonSync('deadline_reminders');
    return { totalSent };
  } catch (err) {
    console.warn('Deadline reminder check warning:', err.message);
    return { totalSent: 0 };
  }
}

function startReminderScheduler() {
  if (reminderTimer) return;
  // Run every 15 minutes
  reminderTimer = setInterval(() => {
    checkUpcomingDeadlines().catch(() => {});
  }, 15 * 60 * 1000);
  if (typeof reminderTimer.unref === 'function') {
    reminderTimer.unref();
  }
}

module.exports = {
  sendRoundOpenReminders,
  checkUpcomingDeadlines,
  startReminderScheduler
};
