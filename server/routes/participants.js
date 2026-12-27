const express = require('express');
const router = express.Router();
const db = require('../db');
const { broadcast } = require('../services/websocket');
const { sendTelegramNotification, createAppButton, escapeHtml } = require('../services/botNotifier');
const { requireAuth, syncParticipantTelegramProfile } = require('../middleware/auth');
const config = require('../config');
const { getClubById, resolveClub } = require('../../data/clubs');
const { calculateStandings } = require('../services/fixtureGenerator');
const {
  resolveLeague,
  listActiveDivisions,
  enrichClubFields,
  findGlobalClubHolder,
  findUserParticipant,
  getUserVipStatus
} = require('../services/leagueHelper');
const {
  autoInheritOrphanedSlot,
  replaceLeagueSlot,
  listVacantSlots,
  claimVacantSlot
} = require('../services/slotService');
const { scheduleNeonSync } = require('../services/neonSync');
const { getTitlesForParticipant, getVipPostponeQuota } = require('../services/titlesService');
const { getPremiereState } = require('../services/premiereService');
const { getUserPlayoffParticipation } = require('../services/playoffService');
const { t, getUserLang } = require('../services/i18n');

// Get all participants of selected league (Public: NEVER exposes telegram_id)
router.get('/', (req, res) => {
  try {
    const league = resolveLeague(req.query.league || req.query.code);
    if (!league) {
      return res.json({ success: true, active: [], waitlist: [] });
    }

    const active = db.prepare(`
      SELECT id, username, first_name, player_name, club_id, club_name, club_badge_color, avatar_url, vip_type, vip_expires_at, club_locked, vacated_at, status, registered_at
      FROM participants
      WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')
      ORDER BY registered_at ASC
    `).all(league.id).map(enrichClubFields);

    const waitlist = db.prepare(`
      SELECT id, username, first_name, player_name, club_id, club_name, club_badge_color, vip_type, vip_expires_at, waitlist_order, registered_at
      FROM participants
      WHERE league_id = ? AND status = 'waitlist'
      ORDER BY waitlist_order ASC
    `).all(league.id).map(enrichClubFields);

    res.json({
      success: true,
      league: {
        id: league.id,
        code: (league.code || 'A').toUpperCase(),
        name: league.name
      },
      active,
      waitlist,
      slots: {
        total: active.length,
        waitlist: waitlist.length
      }
    });
  } catch (err) {
    console.error('Ishtirokchilarni olishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Public: List all open vacant slots across active leagues (with inherited stats & remaining matches)
router.get('/vacant-slots', (req, res) => {
  try {
    const slots = listVacantSlots();
    res.json({
      success: true,
      count: slots.length,
      slots
    });
  } catch (err) {
    console.error("Bo'sh slotlarni olishda xatolik:", err);
    res.status(500).json({ success: false, message: "Bo'sh o'rinlarni yuklashda xatolik." });
  }
});

// Authenticated user claims an open vacant slot in-place (optional one-time club change, then club_locked = 1)
router.post('/claim-vacant-slot', requireAuth, async (req, res) => {
  try {
    if (!req.telegramUser || !req.telegramUser.id || req.isAdminSession) {
      return res.status(401).json({ success: false, message: 'Telegram autentifikatsiyasi talab qilinadi.' });
    }

    const premiere = getPremiereState(String(req.telegramUser.id), { isAdmin: Boolean(req.isAdmin) });
    if (premiere.enabled && !premiere.canRegister) {
      return res.status(403).json({
        success: false,
        code: 'PREMIERE_LOCKED',
        phase: premiere.phase,
        serverNowMs: premiere.serverNowMs,
        vipOpenMs: premiere.vipOpenMs,
        publicOpenMs: premiere.publicOpenMs,
        message: 'Yangi mavsum hali ochilmadi. Ochilish vaqtini kuting!'
      });
    }

    const slotId = req.body?.slotId ?? req.body?.slot_id;
    const newClubId = req.body?.newClubId ?? req.body?.new_club_id ?? null;

    const result = claimVacantSlot(req.telegramUser, { slotId, newClubId });
    scheduleNeonSync('claim_vacant_slot');

    broadcast({ type: 'participants_updated', leagueId: result.league.id, leagueCode: result.league.code });
    broadcast({ type: 'standings_updated', leagueId: result.league.id, leagueCode: result.league.code });
    broadcast({ type: 'match_event', leagueId: result.league.id, leagueCode: result.league.code, reason: 'slot_claimed' });
    broadcast({ type: 'waitlist_updated' });

    const p = result.participant;
    const leagueLabel = `${result.league.code} Liga`;
    const tgStr = String(req.telegramUser.id).trim();

    // Notify claiming player via Telegram Bot (in their preferred language)
    const claimerLang = getUserLang(db, tgStr);
    if (/^\d+$/.test(tgStr)) {
      const claimerLeagueLabel = claimerLang === 'pt'
        ? `Liga ${result.league.code}`
        : (claimerLang === 'en' ? `League ${result.league.code}` : `${result.league.code} Liga`);
      const clubNote = result.clubChanged
        ? t(claimerLang, 'bot.slotClaimedClubChanged', {
          club: escapeHtml(p.club_name),
          oldClub: escapeHtml(result.previousClubName)
        })
        : t(claimerLang, 'bot.slotClaimedClubSame', { club: escapeHtml(p.club_name) });
      const userMsg = t(claimerLang, 'bot.slotClaimed', {
        league: escapeHtml(claimerLeagueLabel),
        round: result.league.currentRound,
        clubNote,
        remaining: result.remainingMatches
      });
      sendTelegramNotification(tgStr, userMsg, {
        inline_keyboard: [[createAppButton(t(claimerLang, 'bot.openMatchesBtn'), `${config.miniAppUrl}?view=matches`)]]
      }).catch(() => { });
    }

    // Notify Admins via Telegram Bot
    const adminMsg =
      `🔥 <b>Bo‘sh slot egallandi (${escapeHtml(leagueLabel)})</b>\n\n` +
      `👤 O‘yinchi: <b>${escapeHtml(p.player_name)}</b>${p.username ? ` (@${escapeHtml(p.username)})` : ''}\n` +
      `⚽ Klub: <b>${escapeHtml(p.club_name)}</b>${result.clubChanged ? ` <i>(oldingi: ${escapeHtml(result.previousClubName)})</i>` : ''}\n` +
      `📌 Slot ID: #${p.id} • Qolgan o‘yinlar: ${result.remainingMatches} ta`;
    for (const aId of (config.adminId || [])) {
      if (/^\d+$/.test(String(aId))) {
        sendTelegramNotification(String(aId), adminMsg, {
          inline_keyboard: [[createAppButton('⚙️ Admin Panel', `${config.miniAppUrl}?tab=admin`)]]
        }).catch(() => { });
      }
    }

    const { telegram_id: _tg, ...safeParticipant } = p;
    res.json({
      success: true,
      participant: {
        ...safeParticipant,
        league_code: result.league.code
      },
      league: result.league,
      clubChanged: result.clubChanged,
      remainingMatches: result.remainingMatches,
      message: `Tabriklaymiz! ${p.club_name} bilan ${leagueLabel}ga qo'shildingiz (${result.remainingMatches} ta o'yin qolgan)!`
    });
  } catch (err) {
    console.error("Bo'sh slotni egallashda xatolik:", err);
    res.status(err.statusCode || 500).json({
      success: false,
      code: err.code || undefined,
      message: err.message || "Bo'sh o'rinni egallashda xatolik yuz berdi."
    });
  }
});

// Strict guard: Regular players can NEVER change their club after joining (club_locked = 1 / status = 'active')
router.patch('/me/club', requireAuth, (req, res) => {
  if (!req.isAdmin) {
    return res.status(403).json({
      success: false,
      code: 'CLUB_LOCKED',
      message: "Kirib bo'lgandan keyin klubni o'zgartirish mumkin emas. Faqat admin o'zgartira oladi."
    });
  }
  return res.status(400).json({
    success: false,
    message: 'Admin klubni tahrirlash uchun /api/admin/participants/:id endpointidan foydalaning.'
  });
});

// Check current user status, club, VIP, league & stats (Requires verified Telegram initData or Admin session)
router.get('/me', requireAuth, (req, res) => {
  try {
    const telegramId = String(req.telegramUser?.id || '');
    if (!telegramId) {
      return res.status(401).json({ success: false, message: 'Autentifikatsiya talab qilinadi.' });
    }

    // Explicitly guarantee latest Telegram @username & first_name are synced on every /me request
    if (req.telegramUser && /^\d+$/.test(telegramId)) {
      syncParticipantTelegramProfile(req.telegramUser);
    }

    const preferredCode = req.query.league || req.query.code || null;
    const divisions = listActiveDivisions();
    const defaultLeague = resolveLeague(preferredCode || 'A');
    const paidEntryEnabled = Boolean(defaultLeague && defaultLeague.paid_entry_enabled === 1);
    const vipInfo = getUserVipStatus(telegramId);
    const myPlayoffs = req.isAdmin
      ? { ucl: true, challenge: true }
      : getUserPlayoffParticipation(telegramId);

    // Find user's participant across active leagues (preferring requested league if specified)
    let participant = findUserParticipant(telegramId, preferredCode);
    let league = participant
      ? db.prepare('SELECT * FROM leagues WHERE id = ?').get(participant.league_id)
      : defaultLeague;

    const latestPayment = league ? db.prepare(`
      SELECT id, league_id, nickname, club_id, request_type, currency, amount, receipt_url, status, reject_reason, created_at, reviewed_at
      FROM payment_requests
      WHERE telegram_id = ? AND request_type = 'entry'
      ORDER BY id DESC
      LIMIT 1
    `).get(telegramId) : null;

    const latestVipPayment = db.prepare(`
      SELECT id, request_type, currency, amount, status, reject_reason, created_at
      FROM payment_requests
      WHERE telegram_id = ? AND request_type IN ('vip_tournament', 'vip_permanent')
      ORDER BY id DESC
      LIMIT 1
    `).get(telegramId);

    if (!participant || !league) {
      const reigningTitlesUnreg = getTitlesForParticipant(telegramId, null);
      const effectiveVipTypeUnreg = vipInfo.isVip ? vipInfo.vipType : (req.isAdmin ? 'permanent' : 'none');
      const postponeQuotaUnreg = getVipPostponeQuota(telegramId, effectiveVipTypeUnreg, null);
      return res.json({
        success: true,
        participant: null,
        stats: null,
        language: db.getUserLanguage(telegramId),
        isAdmin: req.isAdmin,
        isVip: vipInfo.isVip,
        vipType: vipInfo.vipType,
        vipExpiresAt: vipInfo.vipExpiresAt || null,
        postponeQuota: postponeQuotaUnreg,
        reigning_titles: reigningTitlesUnreg,
        ucl_direct_qualified: false,
        vip: {
          isVip: vipInfo.isVip,
          vipType: vipInfo.vipType,
          vipExpiresAt: vipInfo.vipExpiresAt || null,
          postponeQuota: postponeQuotaUnreg
        },
        paidEntryEnabled,
        snowEnabled: db.getSnowEnabled(),
        myPlayoffs: { ucl: Boolean(myPlayoffs.ucl), challenge: Boolean(myPlayoffs.challenge) },
        paymentStatus: latestPayment ? latestPayment.status : 'none',
        payment: latestPayment || null,
        vipPayment: latestVipPayment || null,
        divisions
      });
    }

    // 1. Played seasons count
    const totalSeasonsRow = db.prepare(`
      SELECT COUNT(DISTINCT league_id) as count
      FROM participants
      WHERE telegram_id = ? AND status != 'removed'
    `).get(telegramId);
    const totalSeasons = Math.max(totalSeasonsRow?.count || 1, 1);

    // 2. Current season standings & stats (includes base_* imported stats + played matches)
    const activeParticipants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn')").all(league.id);
    const activeMatches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(league.id);
    const standings = calculateStandings(activeParticipants, activeMatches);
    const myStanding = standings.find(s => s.participant_id === participant.id);

    const won = myStanding ? myStanding.won : 0;
    const drawn = myStanding ? myStanding.drawn : 0;
    const lost = myStanding ? myStanding.lost : 0;
    const goalsFor = myStanding ? myStanding.goals_for : 0;
    const goalsAgainst = myStanding ? myStanding.goals_against : 0;
    const currentPoints = myStanding ? myStanding.points : 0;
    const currentRank = myStanding ? myStanding.rank : '-';

    // 3. Best archived season
    const userLang = db.getUserLanguage(telegramId);
    let bestSeason = userLang === 'pt'
      ? 'Ainda não concluída'
      : (userLang === 'en' ? 'Not completed yet' : 'Hali yakunlanmagan');
    const archives = db.prepare('SELECT * FROM season_archives ORDER BY id ASC').all();
    if (archives.length > 0) {
      let bestRank = 9999;
      let bestPts = -1;
      archives.forEach(arch => {
        try {
          const archStandings = JSON.parse(arch.standings_json || '[]');
          const myArchStanding = archStandings.find(s => String(s.telegram_id) === telegramId);
          if (myArchStanding) {
            if (myArchStanding.rank < bestRank || (myArchStanding.rank === bestRank && myArchStanding.points > bestPts)) {
              bestRank = myArchStanding.rank;
              bestPts = myArchStanding.points;
              bestSeason = userLang === 'pt'
                ? `${arch.season} (${myArchStanding.rank}º lugar, ${myArchStanding.points} pts)`
                : (userLang === 'en'
                  ? `${arch.season} (#${myArchStanding.rank}, ${myArchStanding.points} pts)`
                  : `${arch.season} (${myArchStanding.rank}-o‘rin, ${myArchStanding.points} ochko)`);
            }
          }
        } catch (e) { }
      });
    }

    const isUserVip = vipInfo.isVip || Boolean(participant.is_vip);
    const effectiveVipType = vipInfo.isVip
      ? vipInfo.vipType
      : (participant.is_vip ? (participant.vip_type || 'none') : (req.isAdmin ? 'permanent' : 'none'));
    const effectiveVipExpiresAt = vipInfo.vipExpiresAt || participant.vip_expires_at || null;
    const postponeQuota = getVipPostponeQuota(telegramId, effectiveVipType, league.id);
    const reigningTitles = getTitlesForParticipant(telegramId, participant.id);
    const uclDirectQualified = Boolean(Number(participant.ucl_direct_qualified) === 1);

    res.json({
      success: true,
      language: db.getUserLanguage(telegramId),
      participant: {
        ...participant,
        is_vip: isUserVip,
        vip_type: isUserVip ? effectiveVipType : 'none',
        ucl_direct_qualified: uclDirectQualified,
        reigning_titles: reigningTitles,
        penalty_points: Number(participant.penalty_points) || 0,
        league_code: (league.code || 'A').toUpperCase(),
        league_name: league.name
      },
      isAdmin: req.isAdmin,
      isVip: isUserVip,
      vipType: isUserVip ? effectiveVipType : 'none',
      vipExpiresAt: effectiveVipExpiresAt,
      postponeQuota,
      reigning_titles: reigningTitles,
      ucl_direct_qualified: uclDirectQualified,
      vip: {
        isVip: isUserVip,
        vipType: isUserVip ? effectiveVipType : (req.isAdmin ? 'permanent' : 'none'),
        vipExpiresAt: effectiveVipExpiresAt,
        postponeQuota
      },
      paidEntryEnabled,
      snowEnabled: db.getSnowEnabled(),
      myPlayoffs: { ucl: Boolean(myPlayoffs.ucl), challenge: Boolean(myPlayoffs.challenge) },
      paymentStatus: 'approved',
      payment: latestPayment || null,
      vipPayment: latestVipPayment || null,
      divisions,
      stats: {
        total_seasons: totalSeasons,
        best_season: bestSeason,
        played: myStanding ? myStanding.played : (won + drawn + lost),
        won,
        drawn,
        lost,
        goals_for: goalsFor,
        goals_against: goalsAgainst,
        goal_diff: goalsFor - goalsAgainst,
        current_points: currentPoints,
        current_rank: currentRank,
        tech_losses: participant.tech_losses || 0,
        penalty_points: Number(participant.penalty_points) || 0
      }
    });
  } catch (err) {
    console.error("Foydalanuvchi ma'lumotini tekshirishda xatolik:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

function buildTelegramLink(username, telegramId) {
  const cleanU = username ? String(username).trim().replace(/^@+/, '') : '';
  if (cleanU) return `https://t.me/${cleanU}`;
  const cleanId = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (/^\d+$/.test(cleanId)) return `tg://user?id=${cleanId}`;
  return null;
}

// Public Player Profile Modal endpoint (NEVER exposes raw telegram_id field)
router.get('/:id/profile', (req, res) => {
  try {
    const participantId = parseInt(req.params.id, 10);
    if (!Number.isFinite(participantId)) {
      return res.status(400).json({ success: false, message: 'Noto‘g‘ri ishtirokchi ID.' });
    }

    const row = db.prepare(`
      SELECT
        p.id, p.league_id, p.telegram_id, p.username, p.first_name, p.player_name,
        p.club_id, p.club_name, p.club_badge_color, p.avatar_url,
        p.vip_type, p.vip_expires_at, p.tech_losses, p.ucl_direct_qualified, p.status, p.registered_at,
        l.code as league_code, l.name as league_name, l.season as league_season
      FROM participants p
      JOIN leagues l ON p.league_id = l.id
      WHERE p.id = ? AND p.status != 'removed'
    `).get(participantId);

    if (!row) {
      return res.status(404).json({ success: false, message: 'O‘yinchi topilmadi.' });
    }

    const activeParticipants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn')").all(row.league_id);
    const leagueMatches = db.prepare('SELECT * FROM matches WHERE league_id = ?').all(row.league_id);
    const standings = calculateStandings(activeParticipants, leagueMatches);
    const st = standings.find(s => s.participant_id === row.id);

    const enriched = enrichClubFields(row);
    const cleanUsername = row.username ? String(row.username).trim().replace(/^@+/, '') : null;
    const hasNumericTgId = /^\d+$/.test(String(row.telegram_id || '').trim());
    const telegramLink = buildTelegramLink(cleanUsername, row.telegram_id);
    const reigningTitles = getTitlesForParticipant(row.telegram_id, row.id);
    const uclDirectQualified = Boolean(Number(row.ucl_direct_qualified) === 1);

    res.json({
      success: true,
      profile: {
        id: enriched.id,
        status: row.status || 'active',
        player_name: enriched.player_name,
        first_name: row.first_name || null,
        username: cleanUsername,
        telegram_link: telegramLink,
        has_telegram_id: hasNumericTgId,
        can_ping: hasNumericTgId && row.status === 'active',
        club_id: enriched.club_id,
        club_name: enriched.club_name,
        club_short: enriched.club_short,
        club_league: enriched.club_league,
        club_logo: enriched.club_logo,
        club_badge_color: enriched.club_badge_color,
        is_vip: enriched.is_vip,
        vip_type: enriched.vip_type,
        ucl_direct_qualified: uclDirectQualified,
        reigning_titles: reigningTitles,
        league_code: (row.league_code || 'A').toUpperCase(),
        league_name: row.league_name,
        league_season: row.league_season,
        stats: {
          rank: st ? st.rank : '—',
          points: st ? st.points : 0,
          played: st ? st.played : 0,
          won: st ? st.won : 0,
          drawn: st ? st.drawn : 0,
          lost: st ? st.lost : 0,
          goals_for: st ? st.goals_for : 0,
          goals_against: st ? st.goals_against : 0,
          goal_diff: st ? st.goal_diff : 0,
          form: st ? st.form : []
        }
      }
    });
  } catch (err) {
    console.error('O‘yinchi profilini olishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Profilni yuklashda xatolik' });
  }
});

// Register new participant: accepts { league_code, club_id } and automatically resolves Telegram @username / ID
router.post('/register', requireAuth, (req, res) => {
  try {
    const requestedLeague = req.body?.league_code || req.body?.league || 'A';
    const league = resolveLeague(requestedLeague);
    if (!league || league.status === 'completed') {
      return res.status(400).json({ success: false, message: 'Hozirda ro‘yxatdan o‘tish uchun faol liga mavjud emas.' });
    }

    if (league.registration_open === 0 && !req.isAdmin) {
      return res.status(403).json({ success: false, message: 'Hozircha ro‘yxatdan o‘tish admin tomonidan yopilgan.' });
    }

    const { club_id } = req.body || {};

    const telegramUser = req.telegramUser;
    const telegramId = String(telegramUser?.id || '');

    if (!telegramId || req.isAdminSession) {
      return res.status(401).json({ success: false, message: "Telegram foydalanuvchi ma'lumotlari tasdiqlanmadi." });
    }

    // Strict server-time Premiere gate
    const premiere = getPremiereState(telegramId, { isAdmin: Boolean(req.isAdmin) });
    if (premiere.enabled && !premiere.canRegister) {
      return res.status(403).json({
        success: false,
        code: 'PREMIERE_LOCKED',
        phase: premiere.phase,
        serverNowMs: premiere.serverNowMs,
        vipOpenMs: premiere.vipOpenMs,
        publicOpenMs: premiere.publicOpenMs,
        message: 'Yangi mavsum hali ochilmadi. Ochilish vaqtini kuting!'
      });
    }

    // Paid Entry Gate (active ONLY when Admin turns on paid_entry_enabled)
    // Reigning champions in reigning_titles (4 league winners + ChL + Challenge) enter FREE (isFreeChampion === true)
    // VIP non-champions still pay the normal entry fee via receipt upload.
    if (league.paid_entry_enabled === 1 && !req.isAdmin && !premiere.isFreeChampion) {
      const approvedPay = db.prepare(`
        SELECT id FROM payment_requests
        WHERE league_id = ? AND telegram_id = ? AND request_type = 'entry' AND status = 'approved'
        LIMIT 1
      `).get(league.id, telegramId);
      if (!approvedPay) {
        return res.status(403).json({
          success: false,
          code: 'PAYMENT_REQUIRED',
          message: 'Ushbu ligaga kirish pullik. Avval kirish to‘lovini amalga oshirib, chekni yuboring.'
        });
      }
    }

    // Derive player_name & telegram_link automatically from verified Telegram initData
    const cleanUsername = telegramUser.username ? String(telegramUser.username).trim().replace(/^@+/, '') : '';
    const cleanFirstName = telegramUser.first_name ? String(telegramUser.first_name).trim().slice(0, 28) : '';
    let autoPlayerName = cleanUsername
      ? `@${cleanUsername}`
      : (cleanFirstName || `ID_${telegramId}`);
    const telegramLink = buildTelegramLink(cleanUsername, telegramId);

    // Resolve & validate club selection (mandatory from 52 clubs catalog)
    let chosenClub = null;
    if (club_id) {
      chosenClub = getClubById(club_id);
      if (!chosenClub) {
        return res.status(400).json({ success: false, message: 'Noto‘g‘ri klub tanlandi. Iltimos, ro‘yxatdagi klublardan birini tanlang.' });
      }
    } else if (req.body?.club_name) {
      chosenClub = resolveClub(null, req.body.club_name);
    }

    if (!chosenClub) {
      return res.status(400).json({ success: false, message: 'Iltimos, klubni tanlang.' });
    }

    // 1. Check if user already registered in this league
    const existingUser = db.prepare(`
      SELECT * FROM participants
      WHERE league_id = ? AND telegram_id = ? AND status NOT IN ('removed', 'archived')
    `).get(league.id, telegramId);

    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: existingUser.status === 'active'
          ? `Siz allaqachon "${existingUser.player_name}" sifatida ushbu ligada ro‘yxatdan o‘tgansiz!`
          : `Siz allaqachon kutish ro‘yxatidasiz (Navbat: #${existingUser.waitlist_order})!`
      });
    }

    // 2. If auto-generated name (e.g. same first_name without username) collides, disambiguate cleanly
    const nameCollision = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND status NOT IN ('removed', 'archived') AND LOWER(TRIM(player_name)) = LOWER(?)
      LIMIT 1
    `).get(league.id, autoPlayerName);

    if (nameCollision) {
      autoPlayerName = `${autoPlayerName} #${String(telegramId).slice(-4)}`;
    }

    // 3. Strict GLOBAL Club Uniqueness Check across A, B, C, D -> HTTP 409 CLUB_TAKEN
    const clubHolder = findGlobalClubHolder(chosenClub.id);

    if (clubHolder) {
      return res.status(409).json({
        success: false,
        code: 'CLUB_TAKEN',
        clubId: chosenClub.id,
        clubName: chosenClub.name,
        takenBy: clubHolder.player_name,
        takenInLeague: clubHolder.league_code,
        message: `Bu klub band (${clubHolder.league_code} Liga)! Uni ${clubHolder.player_name} tanlagan.`
      });
    }

    // 4. Check slots limit
    const activeCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')").get(league.id).count;
    const isFull = activeCount >= league.participant_limit;

    let status = 'active';
    let waitlistOrder = 0;

    if (isFull) {
      const waitlistCount = db.prepare("SELECT COUNT(*) as count FROM participants WHERE league_id = ? AND status = 'waitlist'").get(league.id).count;
      status = 'waitlist';
      waitlistOrder = waitlistCount + 1;
    }

    const clubIdVal = chosenClub.id;
    const clubNameVal = chosenClub.name;
    const clubColorVal = chosenClub.color;

    const removedRow = db.prepare(`
      SELECT id FROM participants
      WHERE league_id = ? AND telegram_id = ? AND status IN ('removed', 'archived')
      LIMIT 1
    `).get(league.id, telegramId);

    let participantId;
    try {
      if (removedRow) {
        db.prepare(`
          UPDATE participants
          SET username = ?,
              first_name = ?,
              player_name = ?,
              club_id = ?,
              club_name = ?,
              club_badge_color = ?,
              club_locked = ?,
              status = ?,
              waitlist_order = ?,
              tech_losses = 0,
              penalty_points = 0,
              base_played = 0,
              base_won = 0,
              base_drawn = 0,
              base_lost = 0,
              base_gf = 0,
              base_ga = 0,
              base_points = 0,
              registered_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(
          cleanUsername || null,
          cleanFirstName || null,
          autoPlayerName,
          clubIdVal,
          clubNameVal,
          clubColorVal,
          status === 'active' ? 1 : 0,
          status,
          waitlistOrder,
          removedRow.id
        );
        participantId = removedRow.id;
      } else {
        const prevVip = db.prepare(`
          SELECT vip_type, vip_expires_at, ucl_direct_qualified
          FROM participants
          WHERE telegram_id = ? AND status != 'removed' AND vip_type != 'none'
          ORDER BY CASE vip_type WHEN 'permanent' THEN 0 ELSE 1 END, id DESC
          LIMIT 1
        `).get(telegramId);

        const result = db.prepare(`
          INSERT INTO participants (
            league_id, telegram_id, username, first_name, player_name,
            club_id, club_name, club_badge_color, avatar_url,
            vip_type, vip_expires_at, ucl_direct_qualified,
            club_locked, status, waitlist_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
        `).run(
          league.id,
          telegramId,
          cleanUsername || null,
          cleanFirstName || null,
          autoPlayerName,
          clubIdVal,
          clubNameVal,
          clubColorVal,
          prevVip?.vip_type || 'none',
          prevVip?.vip_expires_at || null,
          prevVip?.ucl_direct_qualified || 0,
          status === 'active' ? 1 : 0,
          status,
          waitlistOrder
        );
        participantId = result.lastInsertRowid;
      }
    } catch (dbErr) {
      if (String(dbErr.message || '').includes('UNIQUE constraint failed')) {
        const holder = findGlobalClubHolder(chosenClub.id);
        const leagueTag = holder?.league_code ? ` (${holder.league_code} Liga)` : '';
        return res.status(409).json({
          success: false,
          code: 'CLUB_TAKEN',
          clubId: chosenClub.id,
          clubName: chosenClub.name,
          takenBy: holder?.player_name || 'boshqa o‘yinchi',
          takenInLeague: holder?.league_code || null,
          message: `Bu klub band${leagueTag}! Uni ${holder?.player_name || 'boshqa o‘yinchi'} tanlagan.`
        });
      }
      throw dbErr;
    }

    // Auto-inherit any orphaned unplayed match slot in this league (without re-drawing)
    let inherited = { inherited: false, count: 0 };
    if (status === 'active') {
      try {
        inherited = autoInheritOrphanedSlot(league.id, participantId);
      } catch (slotErr) {
        console.warn('Auto-inherit slot warning (register):', slotErr.message);
      }
    }

    const created = enrichClubFields(db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId));
    const { telegram_id: _tg, ...safeParticipant } = created;

    broadcast({
      type: 'participants_updated',
      leagueId: league.id,
      leagueCode: (league.code || 'A').toUpperCase(),
      newParticipant: {
        id: participantId,
        player_name: autoPlayerName,
        club_id: clubIdVal,
        club_name: clubNameVal,
        status,
        waitlistOrder
      }
    });
    broadcast({ type: 'standings_updated', leagueId: league.id, leagueCode: (league.code || 'A').toUpperCase() });
    if (inherited.count > 0) {
      broadcast({ type: 'match_event', leagueId: league.id, reason: 'slot_inherited' });
    }

    const leagueLabel = `${(league.code || 'A').toUpperCase()} Liga`;
    const participantPayload = {
      ...safeParticipant,
      telegram_link: telegramLink,
      league_code: (league.code || 'A').toUpperCase()
    };

    if (status === 'waitlist') {
      return res.json({
        success: true,
        status: 'waitlist',
        message: `${leagueLabel} asosiy joylari to‘lgan. Siz kutish ro‘yxatiga #${waitlistOrder}-raqam bilan qo‘shildingiz!`,
        participantId,
        participant: participantPayload
      });
    }

    res.json({
      success: true,
      status: 'active',
      inheritedMatchesCount: inherited.count,
      message: inherited.count > 0
        ? `Tabriklaymiz! ${chosenClub.name} (${autoPlayerName}) bilan ${leagueLabel}ga qo‘shildingiz va ${inherited.count} ta o‘ynalmagan tur sizga biriktirildi!`
        : `Tabriklaymiz! ${chosenClub.name} (${autoPlayerName}) bilan ${leagueLabel}ga qo‘shildingiz!`,
      participantId,
      participant: participantPayload
    });
  } catch (err) {
    console.error('Ro‘yxatdan o‘tishda xatolik:', err);
    res.status(500).json({ success: false, message: 'Server xatosi: ' + err.message });
  }
});

// Admin remove participant or user leaves
router.post('/remove', requireAuth, (req, res) => {
  try {
    const { participant_id } = req.body;
    const telegramId = String(req.telegramUser?.id || '');

    const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(participant_id);
    if (!participant) {
      return res.status(404).json({ success: false, message: 'Ishtirokchi topilmadi.' });
    }

    if (!req.isAdmin && participant.telegram_id !== telegramId) {
      return res.status(403).json({ success: false, message: 'Ruxsat berilmadi.' });
    }

    const wasActive = participant.status === 'active';
    const leagueId = participant.league_id;

    db.prepare("UPDATE participants SET status = 'removed' WHERE id = ?").run(participant.id);

    let promoted = null;
    let reassignedMatchesCount = 0;
    if (wasActive) {
      const nextInLine = db.prepare(`
        SELECT * FROM participants
        WHERE league_id = ? AND status = 'waitlist'
        ORDER BY waitlist_order ASC
        LIMIT 1
      `).get(leagueId);

      if (nextInLine) {
        db.prepare("UPDATE participants SET status = 'active', waitlist_order = 0 WHERE id = ?").run(nextInLine.id);
        promoted = nextInLine;

        // Transfer unplayed matches from removed player to promoted player automatically
        try {
          const slotRes = replaceLeagueSlot(leagueId, participant.id, nextInLine.id, { includeCompleted: false });
          reassignedMatchesCount = slotRes.replacedMatchesCount || 0;
        } catch (slotErr) {
          console.warn('Slot transfer warning (remove):', slotErr.message);
        }

        const remainingWaitlist = db.prepare(`
          SELECT id FROM participants
          WHERE league_id = ? AND status = 'waitlist'
          ORDER BY waitlist_order ASC
        `).all(leagueId);

        const updateOrder = db.prepare('UPDATE participants SET waitlist_order = ? WHERE id = ?');
        remainingWaitlist.forEach((w, idx) => updateOrder.run(idx + 1, w.id));

        if (/^\d+$/.test(String(nextInLine.telegram_id))) {
          sendTelegramNotification(
            nextInLine.telegram_id,
            `🎉 <b>Xushxabar!</b>\n\neFootball ligasida joy bo‘shadi va siz kutish ro‘yxatidan asosiy tarkibga qabul qilindingiz!\n` +
            `O‘yinchi: <b>${nextInLine.player_name}</b>${reassignedMatchesCount > 0 ? `\nSizga ${reassignedMatchesCount} ta o‘ynalmagan uchrashuv biriktirildi.` : ''}`,
            { inline_keyboard: [[createAppButton('🏆 Turnirni ochish', config.miniAppUrl)]] }
          ).catch(() => { });
        }
      }
    }

    broadcast({ type: 'participants_updated', leagueId });
    broadcast({ type: 'standings_updated', leagueId });
    if (reassignedMatchesCount > 0) {
      broadcast({ type: 'match_event', leagueId, reason: 'slot_inherited' });
    }

    res.json({
      success: true,
      message: 'Ishtirokchi chiqarildi.',
      reassignedMatchesCount,
      promotedParticipant: promoted ? `${promoted.player_name} (${promoted.club_name})` : null
    });
  } catch (err) {
    console.error('Ishtirokchini chiqarishda xatolik:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
