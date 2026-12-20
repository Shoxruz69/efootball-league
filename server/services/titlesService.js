const db = require('../db');

const TITLE_META = {
  ucl: {
    key: 'ucl',
    kind: 'ucl',
    order: 1,
    emoji: '🏆',
    label: 'Amaldagi ChL Chempioni',
    shortLabel: 'ChL',
    vipTier: 'permanent',
    vipDurationDays: 120,
    vipRewardText: '1 mavsum bepul VIP',
    grantsUclTicket: false
  },
  challenge: {
    key: 'challenge',
    kind: 'challenge',
    order: 2,
    emoji: '🥈',
    label: "Amaldagi Chellenj G'olibi",
    shortLabel: 'Chellenj',
    vipTier: 'tournament',
    vipDurationDays: 45,
    vipRewardText: 'Yarim mavsum bepul VIP',
    grantsUclTicket: true
  },
  league_A: {
    key: 'league_A',
    kind: 'league',
    leagueCode: 'A',
    order: 3,
    emoji: '🥇',
    label: 'A Liga Chempioni',
    shortLabel: 'A Liga',
    vipTier: 'tournament',
    vipDurationDays: 45,
    vipRewardText: 'Yarim mavsum bepul VIP',
    grantsUclTicket: false
  },
  league_B: {
    key: 'league_B',
    kind: 'league',
    leagueCode: 'B',
    order: 4,
    emoji: '🥇',
    label: 'B Liga Chempioni',
    shortLabel: 'B Liga',
    vipTier: 'tournament',
    vipDurationDays: 45,
    vipRewardText: 'Yarim mavsum bepul VIP',
    grantsUclTicket: false
  },
  league_C: {
    key: 'league_C',
    kind: 'league',
    leagueCode: 'C',
    order: 5,
    emoji: '🥇',
    label: 'C Liga Chempioni',
    shortLabel: 'C Liga',
    vipTier: 'tournament',
    vipDurationDays: 45,
    vipRewardText: 'Yarim mavsum bepul VIP',
    grantsUclTicket: false
  },
  league_D: {
    key: 'league_D',
    kind: 'league',
    leagueCode: 'D',
    order: 6,
    emoji: '🥇',
    label: 'D Liga Chempioni',
    shortLabel: 'D Liga',
    vipTier: 'tournament',
    vipDurationDays: 45,
    vipRewardText: 'Yarim mavsum bepul VIP',
    grantsUclTicket: false
  }
};

const VALID_TITLE_KEYS = Object.keys(TITLE_META);

const VIP_REWARDS_TEXT = {
  ucl: '1 mavsum bepul VIP + 🏆 Amaldagi ChL Chempioni',
  league: 'Yarim mavsum bepul VIP + 🥇 Amaldagi Liga Chempioni',
  challenge: "Yarim mavsum bepul VIP + 🥈 Amaldagi Chellenj G'olibi + ChL yo'llanmasi",
  rotatingRule: "Barcha chempionlik nishonlari ko'chma bo'lib, keyingi mavsum yangi chempionga o'tadi."
};

const VIP_REWARDS_TEXT_EN = {
  ucl: '1 season free VIP + 🏆 Reigning UCL Champion',
  league: 'Half-season free VIP + 🥇 Reigning League Champion',
  challenge: 'Half-season free VIP + 🥈 Reigning Challenge Winner + direct UCL ticket',
  rotatingRule: 'All champion badges are rotating and transfer automatically to next season\'s new champion.'
};

const VIP_REWARDS_TEXT_PT = {
  ucl: '1 temporada VIP grátis + 🏆 Campeão Atual da ChL',
  league: 'Meia temporada VIP grátis + 🥇 Campeão Atual da Liga',
  challenge: 'Meia temporada VIP grátis + 🥈 Campeão Atual da Challenge + vaga direta na ChL',
  rotatingRule: 'Todas as insígnias de campeão são rotativas e passam automaticamente para o novo campeão na próxima temporada.'
};

function formatTitleRow(row, includeTelegramId = false) {
  if (!row) return null;
  const meta = TITLE_META[row.title_key] || {
    key: row.title_key,
    kind: 'league',
    order: 99,
    emoji: '🥇',
    label: row.title_key,
    shortLabel: row.title_key
  };
  const base = {
    title_key: row.title_key,
    kind: meta.kind,
    league_code: meta.leagueCode || null,
    emoji: meta.emoji,
    label: meta.label,
    short_label: meta.shortLabel,
    participant_id: row.participant_id || null,
    club_name: row.club_name || '',
    player_name: row.player_name || '',
    season_label: row.season_label || '',
    awarded_at: row.awarded_at || null
  };
  if (includeTelegramId) {
    base.telegram_id = row.telegram_id || null;
  }
  return base;
}

function listReigningTitles({ includeTelegramId = false } = {}) {
  const rows = db.prepare('SELECT * FROM reigning_titles').all();
  return rows
    .sort((a, b) => (TITLE_META[a.title_key]?.order || 99) - (TITLE_META[b.title_key]?.order || 99))
    .map(r => formatTitleRow(r, includeTelegramId));
}

function getTitlesForParticipant(telegramId, participantId = null) {
  const tg = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  const pid = Number.isFinite(Number(participantId)) ? Number(participantId) : null;
  if (!tg && !pid) return [];

  const rows = db.prepare('SELECT * FROM reigning_titles').all();
  const matched = rows.filter(r => {
    const tgMatch = tg && !tg.startsWith('vacant_') && !tg.startsWith('seed_') && String(r.telegram_id || '').trim() === tg;
    const pidMatch = pid !== null && Number(r.participant_id) === pid;
    return tgMatch || pidMatch;
  });

  return matched
    .sort((a, b) => (TITLE_META[a.title_key]?.order || 99) - (TITLE_META[b.title_key]?.order || 99))
    .map(r => formatTitleRow(r, false));
}

function attachTitlesToStandings(standingsRows = []) {
  if (!Array.isArray(standingsRows) || standingsRows.length === 0) return [];
  const allTitles = db.prepare('SELECT * FROM reigning_titles').all();

  return standingsRows.map((row) => {
    const tg = row.telegram_id !== undefined && row.telegram_id !== null ? String(row.telegram_id).trim() : '';
    const pid = Number(row.participant_id || row.id);
    const matched = allTitles
      .filter(r => {
        const tgMatch = tg && !tg.startsWith('vacant_') && !tg.startsWith('seed_') && String(r.telegram_id || '').trim() === tg;
        const pidMatch = Number.isFinite(pid) && Number(r.participant_id) === pid;
        return tgMatch || pidMatch;
      })
      .sort((a, b) => (TITLE_META[a.title_key]?.order || 99) - (TITLE_META[b.title_key]?.order || 99))
      .map(r => formatTitleRow(r, false));

    return {
      ...row,
      reigning_titles: matched,
      ucl_direct_qualified: Boolean(Number(row.ucl_direct_qualified) === 1)
    };
  });
}

function getVipPostponeLimit(vipType) {
  if (vipType === 'permanent') return 4;
  if (vipType === 'tournament') return 2;
  return 0;
}

function getVipPostponeQuota(telegramId, vipType, leagueId = null) {
  const limit = getVipPostponeLimit(vipType);
  const tg = telegramId !== undefined && telegramId !== null ? String(telegramId).trim() : '';
  if (!tg || limit === 0) {
    return { used: 0, limit, remaining: 0 };
  }

  let usedRow;
  if (Number.isFinite(Number(leagueId))) {
    usedRow = db.prepare(`
      SELECT COUNT(*) as c
      FROM postpone_requests
      WHERE telegram_id = ? AND league_id = ? AND status != 'rejected'
    `).get(tg, Number(leagueId));
  } else {
    usedRow = db.prepare(`
      SELECT COUNT(*) as c
      FROM postpone_requests pr
      JOIN leagues l ON pr.league_id = l.id
      WHERE pr.telegram_id = ? AND l.status != 'completed' AND pr.status != 'rejected'
    `).get(tg);
  }

  const used = Number(usedRow?.c) || 0;
  return {
    used,
    limit,
    remaining: Math.max(0, limit - used)
  };
}

/**
 * Award a rotating reigning champion title to a participant:
 * - Rotates title_key cleanly from previous holder to new winner (INSERT ... ON CONFLICT DO UPDATE)
 * - Activates / cumulatively extends free VIP (UCL -> permanent 1 season; Challenge/League -> tournament half-season, never downgrading permanent)
 * - For Challenge League winner: sets ucl_direct_qualified = 1 and resets previous holder to 0
 */
function awardReigningTitle({ titleKey, participantId, seasonLabel = '' }) {
  const cleanKey = String(titleKey || '').trim();
  const meta = TITLE_META[cleanKey];
  if (!meta) {
    const err = new Error("Noto'g'ri musobaqa turi. Ruxsat etilgan: ucl, challenge, league_A, league_B, league_C, league_D.");
    err.status = 400;
    throw err;
  }

  const pid = parseInt(participantId, 10);
  if (!Number.isFinite(pid)) {
    const err = new Error("G'olib o'yinchi (participantId) tanlanishi shart.");
    err.status = 400;
    throw err;
  }

  const participant = db.prepare(`
    SELECT p.*, l.code as league_code, l.name as league_name, l.season as league_season
    FROM participants p
    JOIN leagues l ON p.league_id = l.id
    WHERE p.id = ? AND p.status NOT IN ('removed', 'vacant')
    LIMIT 1
  `).get(pid);

  if (!participant) {
    const err = new Error("Tanlangan o'yinchi topilmadi.");
    err.status = 404;
    throw err;
  }

  const finalSeasonLabel = String(seasonLabel || '').trim().slice(0, 64)
    || String(participant.league_season || '1-Mavsum (2026)');
  const tgId = String(participant.telegram_id || `p_${participant.id}`).trim();
  const isRealTg = /^\d+$/.test(tgId);

  const tx = db.transaction(() => {
    const previousHolder = db.prepare('SELECT * FROM reigning_titles WHERE title_key = ?').get(cleanKey) || null;

    // 1. Upsert rotating reigning title (transfers automatically from previous holder)
    db.prepare(`
      INSERT INTO reigning_titles (title_key, telegram_id, participant_id, club_name, player_name, season_label, awarded_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(title_key) DO UPDATE SET
        telegram_id = excluded.telegram_id,
        participant_id = excluded.participant_id,
        club_name = excluded.club_name,
        player_name = excluded.player_name,
        season_label = excluded.season_label,
        awarded_at = CURRENT_TIMESTAMP
    `).run(
      cleanKey,
      tgId,
      participant.id,
      participant.club_name || '',
      participant.player_name || '',
      finalSeasonLabel
    );

    // 2. Grant / cumulatively extend free VIP (never downgrade permanent to tournament)
    const nowMs = Date.now();
    const existingType = participant.vip_type || 'none';
    const existingExpMs = participant.vip_expires_at ? new Date(participant.vip_expires_at).getTime() : 0;
    const hasActiveFiniteExp = Number.isFinite(existingExpMs) && existingExpMs > nowMs;
    const addMs = meta.vipDurationDays * 24 * 60 * 60 * 1000;

    let nextVipType;
    if (meta.vipTier === 'permanent' || existingType === 'permanent') {
      nextVipType = 'permanent';
    } else {
      nextVipType = 'tournament';
    }

    let nextExpiresAt;
    if (existingType === 'permanent' && !participant.vip_expires_at) {
      // Already has indefinite permanent VIP -> never shorten it
      nextExpiresAt = null;
    } else {
      const baseMs = (existingType !== 'none' && hasActiveFiniteExp) ? existingExpMs : nowMs;
      nextExpiresAt = new Date(baseMs + addMs).toISOString();
    }

    db.prepare('UPDATE participants SET vip_type = ?, vip_expires_at = ? WHERE id = ?')
      .run(nextVipType, nextExpiresAt, participant.id);

    if (isRealTg) {
      db.prepare("UPDATE participants SET vip_type = ?, vip_expires_at = ? WHERE telegram_id = ? AND status != 'removed'")
        .run(nextVipType, nextExpiresAt, tgId);
    }

    // 3. Challenge League winner gets direct ChL ticket (reset previous Challenge winner to 0)
    if (cleanKey === 'challenge') {
      db.prepare('UPDATE participants SET ucl_direct_qualified = 0 WHERE ucl_direct_qualified = 1').run();
      db.prepare('UPDATE participants SET ucl_direct_qualified = 1 WHERE id = ?').run(participant.id);
      if (isRealTg) {
        db.prepare("UPDATE participants SET ucl_direct_qualified = 1 WHERE telegram_id = ? AND status = 'active'").run(tgId);
      }
    }

    const updatedTitle = db.prepare('SELECT * FROM reigning_titles WHERE title_key = ?').get(cleanKey);
    const updatedParticipant = db.prepare('SELECT * FROM participants WHERE id = ?').get(participant.id);

    return {
      title: formatTitleRow(updatedTitle, true),
      previousHolder: previousHolder ? formatTitleRow(previousHolder, true) : null,
      participant: updatedParticipant,
      meta,
      seasonLabel: finalSeasonLabel,
      vipType: nextVipType,
      vipExpiresAt: nextExpiresAt,
      uclDirectQualified: cleanKey === 'challenge'
    };
  });

  return tx();
}

module.exports = {
  TITLE_META,
  VALID_TITLE_KEYS,
  VIP_REWARDS_TEXT,
  VIP_REWARDS_TEXT_EN,
  VIP_REWARDS_TEXT_PT,
  formatTitleRow,
  listReigningTitles,
  getTitlesForParticipant,
  attachTitlesToStandings,
  getVipPostponeLimit,
  getVipPostponeQuota,
  awardReigningTitle
};
