/**
 * AI Media, Channel Journalist, Post-Match Interview & League Records Service
 *
 * 1. generateMatchOfTheWeekPost(leagueId, roundNumber)
 *    - Picks top intriguing clash (lowest combined rank sum)
 *    - Combines aiAnalyticsService.analyzeMatchup() (Win/Draw/Lose % + predicted score)
 *    - Writes exciting Uzbek post for @efootballleagueuz (NEVER auto-publishes — admin approval only!)
 * 2. generateRoundRecapPost(leagueId, roundNumber)
 *    - Summarizes biggest score, biggest upset (lower rank beating higher rank), & current leader
 * 3. Post-Match Press Conference Interview (5+ goal matches or ChL Playoffs)
 *    - Sends winner 1 short question in private DM (15 min TTL), transforms quote into UEFA post
 * 4. getLeagueRecords(leagueId)
 *    - Season biggest win, longest win streak, top scoring club, highest-scoring match
 */
const db = require('../db');
const config = require('../config');
const { calculateStandings } = require('./fixtureGenerator');
const { analyzeMatchup } = require('./aiAnalyticsService');
const { callGeminiGenerateContent } = require('./geminiClient');
const { scheduleNeonSync } = require('./neonSync');
const { escapeHtml, sendTelegramNotification, getBotInstance } = require('./botNotifier');

const INTERVIEW_TTL_MS = 15 * 60 * 1000;
const interviewSessions = new Map(); // winnerTgId -> session

function getChannelTargetHandle() {
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'sub_channel_id'").get();
    if (row && String(row.value || '').trim()) {
      return String(row.value).trim();
    }
  } catch (e) {}
  return config.requiredChannel || '@efootballleagueuz';
}

function getChannelDisplayHandle() {
  const raw = getChannelTargetHandle();
  if (raw.startsWith('@')) return raw.toLowerCase();
  return '@efootballleagueuz';
}

function getLeagueDeadlineHHMM(league) {
  const raw = league?.round_deadline_at;
  if (raw) {
    const str = String(raw).trim();
    const hm = str.match(/^(\d{1,2}):(\d{2})$/);
    if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`;
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      const uz = new Date(d.getTime() + 5 * 60 * 60 * 1000);
      return `${String(uz.getUTCHours()).padStart(2, '0')}:${String(uz.getUTCMinutes()).padStart(2, '0')}`;
    }
  }
  return '23:30';
}

function stripHtmlTags(html) {
  return String(html || '').replace(/<[^>]+>/g, '').trim();
}

const FORBIDDEN_FLUFF_RE = /\b(hurmatli\s+do['‘’`]?stlar|assalomu\s+alaykum|aziz\s+muxlislar|salom\s+do['‘’`]?stlar|qadrli\s+do['‘’`]?stlar)\b/i;

function validateConcisePost(candidateHtml, fallbackHtml, { maxChars = 450, maxLines = 9, requiredTokens = [] } = {}) {
  const clean = String(candidateHtml || '').trim();
  const plain = stripHtmlTags(clean);
  if (!plain || plain.length < 40 || plain.length > maxChars) {
    return { html: fallbackHtml, keptCandidate: false };
  }
  if (FORBIDDEN_FLUFF_RE.test(plain)) {
    return { html: fallbackHtml, keptCandidate: false };
  }
  const nonEmptyLines = plain.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (nonEmptyLines.length > maxLines) {
    return { html: fallbackHtml, keptCandidate: false };
  }
  const lowerPlain = plain.toLowerCase();
  for (const tok of requiredTokens) {
    const t = String(tok || '').trim().toLowerCase();
    if (t && !lowerPlain.includes(t)) {
      return { html: fallbackHtml, keptCandidate: false };
    }
  }
  return { html: clean, keptCandidate: true };
}

function saveChannelDraft({ draftType, leagueId = null, round = null, title = '', postHtml, dbRef = null, skipSync = false }) {
  const database = dbRef || db;
  const info = database.prepare(`
    INSERT INTO ai_channel_drafts (draft_type, league_id, round, title, post_html, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'pending', CURRENT_TIMESTAMP)
  `).run(
    String(draftType || 'motw'),
    leagueId !== null ? Number(leagueId) : null,
    round !== null ? Number(round) : null,
    String(title || '').slice(0, 160),
    String(postHtml || '').trim().slice(0, 3900)
  );
  if (!skipSync && !dbRef) {
    scheduleNeonSync('ai_channel_draft');
  }
  return database.prepare('SELECT * FROM ai_channel_drafts WHERE id = ?').get(info.lastInsertRowid);
}

/**
 * Send an admin-only preview of a channel post draft with `📤 Kanalga chiqarish` / `🗑 Bekor qilish`.
 */
async function sendChannelDraftToAdmins(draft, { headerLabel = 'AI KANAL POSTI (TASDIQLASH)' } = {}) {
  if (!draft || !draft.post_html) return { sent: 0 };
  const previewText =
    `📝 <b>${escapeHtml(headerLabel)} (#${draft.id})</b>\n` +
    `<i>Kanalga chiqarishdan oldin ko'rib chiqing:</i>\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `${draft.post_html}`;

  const replyMarkup = {
    inline_keyboard: [
      [
        { text: '📤 Kanalga chiqarish', callback_data: `ai_pub_draft:${draft.id}` },
        { text: '🗑 Bekor qilish', callback_data: `ai_del_draft:${draft.id}` }
      ]
    ]
  };

  let sent = 0;
  for (const adminId of (config.adminId || [])) {
    const aId = String(adminId || '').trim();
    if (!/^\d+$/.test(aId)) continue;
    const res = await sendTelegramNotification(aId, previewText, replyMarkup).catch(() => ({ sent: false }));
    if (res?.sent || res?.simulated) sent++;
  }
  return { sent, draftId: draft.id };
}

/**
 * Publish an approved draft to the official Telegram channel (@efootballleagueuz).
 */
async function publishChannelDraft(draftId) {
  const did = parseInt(draftId, 10);
  const draft = db.prepare('SELECT * FROM ai_channel_drafts WHERE id = ?').get(did);
  if (!draft) return { ok: false, message: 'Post qoralamasi topilmadi.' };
  if (draft.status === 'published') return { ok: false, message: 'Bu post allaqachon kanalga chiqarilgan.' };
  if (draft.status === 'cancelled') return { ok: false, message: 'Bu post bekor qilingan.' };

  const bot = getBotInstance();
  const channelChat = getChannelTargetHandle();
  if (!bot || !bot.telegram) {
    return { ok: false, message: 'Telegram bot ulanmagan.' };
  }

  try {
    await bot.telegram.sendMessage(channelChat, draft.post_html, {
      parse_mode: 'HTML',
      disable_web_page_preview: true
    });
  } catch (err) {
    // Retry as plain text if HTML ever fails
    if (String(err.message || '').toLowerCase().includes('parse')) {
      await bot.telegram.sendMessage(channelChat, draft.post_html.replace(/<[^>]+>/g, ''), {
        disable_web_page_preview: true
      });
    } else {
      throw err;
    }
  }

  db.prepare("UPDATE ai_channel_drafts SET status = 'published', published_at = CURRENT_TIMESTAMP WHERE id = ?").run(did);
  scheduleNeonSync('ai_channel_draft_published');
  return { ok: true, channel: channelChat, draftId: did };
}

function cancelChannelDraft(draftId) {
  const did = parseInt(draftId, 10);
  const draft = db.prepare('SELECT * FROM ai_channel_drafts WHERE id = ?').get(did);
  if (!draft) return { ok: false, message: 'Post topilmadi.' };
  db.prepare("UPDATE ai_channel_drafts SET status = 'cancelled' WHERE id = ?").run(did);
  scheduleNeonSync('ai_channel_draft_cancelled');
  return { ok: true, draftId: did };
}

async function polishPostWithGemini(promptText, fallbackHtml, options = {}) {
  const apiKey = options.apiKey !== undefined ? options.apiKey : config.geminiApiKey;
  const maxChars = Number(options.maxChars) || 450;
  const maxLines = Number(options.maxLines) || 9;
  const requiredTokens = Array.isArray(options.requiredTokens) ? options.requiredTokens : [];

  if (!apiKey || options.skipGemini === true) {
    return { html: fallbackHtml, usedAi: false };
  }
  const styleProfile = typeof db.getChannelStyleProfile === 'function'
    ? db.getChannelStyleProfile(options.dbRef || null)
    : '';
  try {
    const payload = {
      systemInstruction: {
        parts: [{
          text: [
            `Sen @efootballleagueuz (EFOOTBALL SUPERLIGA) Telegram kanalining tezkor sport muharririsan.`,
            styleProfile ? `KANAL EGASI (ILYOS) YOZISH USLUBI (OHANGNI SHUNGA MOSLA):\n${styleProfile}` : '',
            `QAT'IY QOIDALAR:`,
            `1) Maksimal uzunlik: ${maxChars} belgi (bo'sh joylar bilan). 5–8 qatordan oshmasin.`,
            `2) Ortiqcha kirish gaplari ("Hurmatli do'stlar", "Assalomu alaykum", uzun falsafiy tahlillar) QAT'IYAN TAQIQLANADI.`,
            `3) Faqat berilgan real baza faktlarini (liga, tur, klub nomi, forma, hisob, muddat) ishlat — o'zingdan hech qanday raqam yoki statistika to'qima.`,
            `4) Berilgan shablon tuzilishini saqla. Faqat Telegram HTML (<b>, <i>) ishlat; Markdown (** yoki ###) ISHLATMA.`,
            `5) VIP narxlarini HECH QACHON yozma. Oxirida @efootballleagueuz imzosini saqla.`
          ].filter(Boolean).join('\n')
        }]
      },
      contents: [{ role: 'user', parts: [{ text: promptText }] }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 512
      }
    };
    const res = await callGeminiGenerateContent(payload, {
      apiKey,
      thinkingBudget: 128,
      timeoutMs: 12000,
      recoveryRetries: 1,
      tag: 'AIMedia',
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      silent: Boolean(options.silent)
    });
    const clean = String(res.text || '')
      .trim()
      .replace(/^```(?:html)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .trim();

    const checked = validateConcisePost(clean, fallbackHtml, { maxChars, maxLines, requiredTokens });
    if (checked.keptCandidate) {
      return { html: checked.html, usedAi: true, modelUsed: res.modelUsed };
    }
  } catch (err) {
    if (!options.silent) {
      console.warn('⚠️ [AIMedia] Gemini polish failed (using deterministic template):', err.message);
    }
  }
  return { html: fallbackHtml, usedAi: false };
}

// ============================================================================
// 1A. MATCH OF THE WEEK (TUR MARKAZIY O'YINI ANONSI)
// ============================================================================
async function generateMatchOfTheWeekPost(leagueId, roundNumber = null, options = {}) {
  const database = options.dbRef || db;
  const lid = parseInt(leagueId, 10);
  const league = database.prepare('SELECT * FROM leagues WHERE id = ?').get(lid);
  if (!league) throw new Error('Liga topilmadi.');

  const targetRound = Number.isFinite(Number(roundNumber)) && Number(roundNumber) > 0
    ? Number(roundNumber)
    : (Number(league.current_round) || 1);
  const leagueCode = String(league.code || 'A').toUpperCase();
  const leagueName = league.name || `${leagueCode} Liga`;

  const participants = database.prepare(
    "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant', 'archived')"
  ).all(lid);
  const allMatches = database.prepare('SELECT * FROM matches WHERE league_id = ?').all(lid);
  const standings = calculateStandings(participants, allMatches);
  const rankById = new Map(standings.map((s) => [Number(s.participant_id || s.id), Number(s.rank) || 99]));
  const activeIds = new Set(participants.filter((p) => p.status === 'active').map((p) => Number(p.id)));

  const roundMatches = allMatches.filter(
    (m) => Number(m.round) === targetRound &&
      activeIds.has(Number(m.home_participant_id)) &&
      activeIds.has(Number(m.away_participant_id)) &&
      m.status !== 'cancelled'
  );
  if (roundMatches.length === 0) {
    throw new Error(`${leagueName} ${targetRound}-turida faol o'yinlar topilmadi.`);
  }

  // Prefer unplayed matches in the round; if all played, pick top clash among all round matches
  const unplayedPool = roundMatches.filter((m) => m.status !== 'finished');
  const candidates = unplayedPool.length > 0 ? unplayedPool : roundMatches;

  const scored = candidates.map((m) => {
    const hRank = rankById.get(Number(m.home_participant_id)) || 99;
    const aRank = rankById.get(Number(m.away_participant_id)) || 99;
    return {
      match: m,
      homeRank: hRank,
      awayRank: aRank,
      rankSum: hRank + aRank,
      rankDiff: Math.abs(hRank - aRank)
    };
  });
  scored.sort((a, b) => (a.rankSum - b.rankSum) || (a.rankDiff - b.rankDiff) || (a.match.id - b.match.id));

  const best = scored[0];
  const matchup = analyzeMatchup(lid, best.match.home_participant_id, best.match.away_participant_id, { dbRef: database });
  const channelHandle = getChannelDisplayHandle();
  const deadlineHHMM = getLeagueDeadlineHHMM(league);

  const hClub = escapeHtml(matchup.home.clubName);
  const aClub = escapeHtml(matchup.away.clubName);
  const hForm = escapeHtml(matchup.home.formStr || '—');
  const aForm = escapeHtml(matchup.away.formStr || '—');
  const predScore = escapeHtml(matchup.predictedScore.formatted);

  const fallbackHtml =
    `🔥 <b>MARKAZIY O‘YIN • ${escapeHtml(leagueName)} | ${targetRound}-tur</b>\n\n` +
    `⚔️ <b>${hClub}</b> vs <b>${aClub}</b>\n\n` +
    `📊 Form: ${hForm} — ${aForm}\n` +
    `🎯 Taxmin: <b>${predScore}</b>\n` +
    `⏰ Muddat: ${escapeHtml(deadlineHHMM)} gacha\n\n` +
    `👇 Kim yutadi? Ovoz bering!\n` +
    `${channelHandle}`;

  const promptText = [
    `Quyidagi qat'iy shablon asosida maksimal 450 belgilik qisqa anons tuz (hech qanday kirish gapi yoki o'ylab topilgan statistika qo'shma):`,
    ``,
    `🔥 <b>MARKAZIY O‘YIN • ${leagueName} | ${targetRound}-tur</b>`,
    ``,
    `⚔️ <b>${matchup.home.clubName}</b> vs <b>${matchup.away.clubName}</b>`,
    ``,
    `📊 Form: ${matchup.home.formStr || '—'} — ${matchup.away.formStr || '—'}`,
    `🎯 Taxmin: <b>${matchup.predictedScore.formatted}</b>`,
    `⏰ Muddat: ${deadlineHHMM} gacha`,
    ``,
    `👇 Kim yutadi? Ovoz bering!`,
    `${channelHandle}`
  ].join('\n');

  const polished = await polishPostWithGemini(promptText, fallbackHtml, {
    ...options,
    maxChars: 450,
    maxLines: 8,
    requiredTokens: [matchup.home.clubName, matchup.away.clubName, channelHandle]
  });
  let draft = null;
  if (options.saveDraft !== false) {
    draft = saveChannelDraft({
      draftType: 'motw',
      leagueId: lid,
      round: targetRound,
      title: `${leagueCode} Liga ${targetRound}-tur: ${matchup.home.clubName} vs ${matchup.away.clubName}`,
      postHtml: polished.html,
      dbRef: database,
      skipSync: Boolean(options.skipSync || options.dbRef)
    });
  }

  if (options.sendToAdmins === true && draft) {
    await sendChannelDraftToAdmins(draft, { headerLabel: `🔥 MARKAZIY O'YIN ANONSI (${leagueCode} Liga • ${targetRound}-tur)` });
  }

  return {
    leagueId: lid,
    leagueCode,
    leagueName,
    roundNumber: targetRound,
    match: best.match,
    rankSum: best.rankSum,
    matchup,
    draftId: draft?.id || null,
    postHtml: polished.html,
    usedAi: polished.usedAi
  };
}

// ============================================================================
// 1B. ROUND RECAP POST (TUR SHARHI)
// ============================================================================
async function generateRoundRecapPost(leagueId, roundNumber = null, options = {}) {
  const database = options.dbRef || db;
  const lid = parseInt(leagueId, 10);
  const league = database.prepare('SELECT * FROM leagues WHERE id = ?').get(lid);
  if (!league) throw new Error('Liga topilmadi.');

  const targetRound = Number.isFinite(Number(roundNumber)) && Number(roundNumber) > 0
    ? Number(roundNumber)
    : (Number(league.current_round) || 1);
  const leagueCode = String(league.code || 'A').toUpperCase();
  const leagueName = league.name || `${leagueCode} Liga`;

  const participants = database.prepare(
    "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant', 'archived')"
  ).all(lid);
  const allMatches = database.prepare('SELECT * FROM matches WHERE league_id = ?').all(lid);
  const standings = calculateStandings(participants, allMatches);
  const pById = new Map(participants.map((p) => [Number(p.id), p]));
  const rankById = new Map(standings.map((s) => [Number(s.participant_id || s.id), Number(s.rank) || 99]));

  const roundFinished = allMatches.filter(
    (m) => Number(m.round) === targetRound && m.status === 'finished' && m.home_score !== null && m.away_score !== null
  );
  if (roundFinished.length === 0) {
    throw new Error(`${leagueName} ${targetRound}-turida yakunlangan o'yinlar topilmadi.`);
  }

  let totalGoals = 0;
  let biggestScoreMatch = null;
  let biggestUpset = null;
  let centralMatch = null;

  for (const m of roundFinished) {
    const hs = Number(m.home_score);
    const as = Number(m.away_score);
    const margin = Math.abs(hs - as);
    const sum = hs + as;
    totalGoals += sum;

    const hP = pById.get(Number(m.home_participant_id)) || {};
    const aP = pById.get(Number(m.away_participant_id)) || {};
    const hClub = hP.club_name || hP.player_name || 'Mezbon';
    const aClub = aP.club_name || aP.player_name || 'Mehmon';
    const hRank = rankById.get(Number(m.home_participant_id)) || 99;
    const aRank = rankById.get(Number(m.away_participant_id)) || 99;
    const rankSum = hRank + aRank;

    if (!centralMatch || rankSum < centralMatch.rankSum || (rankSum === centralMatch.rankSum && m.id < centralMatch.matchId)) {
      centralMatch = { matchId: m.id, homeClub: hClub, awayClub: aClub, score: `${hs}:${as}`, rankSum };
    }

    if (!biggestScoreMatch || margin > biggestScoreMatch.margin || (margin === biggestScoreMatch.margin && sum > biggestScoreMatch.sum)) {
      biggestScoreMatch = { matchId: m.id, homeClub: hClub, awayClub: aClub, score: `${hs}:${as}`, margin, sum };
    }

    // Upset check: lower-ranked team beat higher-ranked team (winnerRank > loserRank)
    if (hs !== as) {
      const winnerId = hs > as ? Number(m.home_participant_id) : Number(m.away_participant_id);
      const loserId = hs > as ? Number(m.away_participant_id) : Number(m.home_participant_id);
      const wRank = rankById.get(winnerId) || 99;
      const lRank = rankById.get(loserId) || 99;
      const rankGap = wRank - lRank;
      if (rankGap >= 2 && (!biggestUpset || rankGap > biggestUpset.rankGap)) {
        const wP = pById.get(winnerId) || {};
        const lP = pById.get(loserId) || {};
        biggestUpset = {
          matchId: m.id,
          winnerClub: wP.club_name || wP.player_name || "G'olib",
          loserClub: lP.club_name || lP.player_name || 'Raqib',
          winnerRank: wRank,
          loserRank: lRank,
          rankGap,
          score: `${hs}:${as}`,
          homeClub: hClub,
          awayClub: aClub
        };
      }
    }
  }

  const leader = standings[0] || null;
  const channelHandle = getChannelDisplayHandle();

  const recapLines = [
    `📰 <b>TUR SHARHI • ${escapeHtml(leagueName)} | ${targetRound}-tur</b>`,
    ``,
    `💥 Eng yirik: <b>${escapeHtml(biggestScoreMatch.homeClub)} ${biggestScoreMatch.score} ${escapeHtml(biggestScoreMatch.awayClub)}</b>`
  ];

  if (biggestUpset) {
    recapLines.push(`⚡ Sensatsiya: <b>${escapeHtml(biggestUpset.homeClub)} ${biggestUpset.score} ${escapeHtml(biggestUpset.awayClub)}</b>`);
  } else if (centralMatch && centralMatch.matchId !== biggestScoreMatch.matchId) {
    recapLines.push(`⚔️ Markaziy o‘yin: <b>${escapeHtml(centralMatch.homeClub)} ${centralMatch.score} ${escapeHtml(centralMatch.awayClub)}</b>`);
  }

  if (leader) {
    recapLines.push(`👑 Peshqadam: <b>${escapeHtml(leader.club_name || leader.player_name)}</b> (${leader.points} ochko)`);
  }

  recapLines.push(`⚽ Jami: ${roundFinished.length} o‘yin • ${totalGoals} gol`);
  recapLines.push(``);
  recapLines.push(channelHandle);

  const fallbackHtml = recapLines.join('\n');

  const promptText = [
    `Maksimal 450 belgilik, 5–7 qatorlik lo'nda tur yakuni sharhini tuz (ortiqcha kirish gapi yo'q, faqat berilgan real faktlar):`,
    ``,
    stripHtmlTags(fallbackHtml)
  ].join('\n');

  const polished = await polishPostWithGemini(promptText, fallbackHtml, {
    ...options,
    maxChars: 450,
    maxLines: 7,
    requiredTokens: [biggestScoreMatch.homeClub, leader ? (leader.club_name || leader.player_name) : '', channelHandle].filter(Boolean)
  });
  let draft = null;
  if (options.saveDraft !== false) {
    draft = saveChannelDraft({
      draftType: 'round_recap',
      leagueId: lid,
      round: targetRound,
      title: `${leagueCode} Liga ${targetRound}-tur sharhi`,
      postHtml: polished.html,
      dbRef: database,
      skipSync: Boolean(options.skipSync || options.dbRef)
    });
  }

  if (options.sendToAdmins === true && draft) {
    await sendChannelDraftToAdmins(draft, { headerLabel: `📰 TUR SHARHI (${leagueCode} Liga • ${targetRound}-tur)` });
  }

  return {
    leagueId: lid,
    leagueCode,
    leagueName,
    roundNumber: targetRound,
    matchesCount: roundFinished.length,
    totalGoals,
    biggestScoreMatch,
    biggestUpset,
    leader,
    draftId: draft?.id || null,
    postHtml: polished.html,
    usedAi: polished.usedAi
  };
}

// ============================================================================
// 2A. POST-MATCH PRESS CONFERENCE INTERVIEW (5+ GOALS OR ChL PLAYOFF)
// ============================================================================
async function maybeRequestPostMatchInterview({
  match = null,
  leagueId = null,
  leagueCode = 'A',
  round = 1,
  homeClub = '',
  awayClub = '',
  homeTg = '',
  awayTg = '',
  homeScore = 0,
  awayScore = 0,
  isPlayoff = false,
  playoffLabel = ''
} = {}) {
  try {
    const hs = Number(homeScore);
    const as = Number(awayScore);
    if (!Number.isFinite(hs) || !Number.isFinite(as)) return { triggered: false };

    const totalGoals = hs + as;
    const qualifies = isPlayoff || totalGoals >= 5;
    if (!qualifies || hs === as) {
      return { triggered: false, reason: hs === as ? 'draw' : 'below_threshold' };
    }

    const homeWon = hs > as;
    const winnerTg = String(homeWon ? (homeTg || match?.home_tg || '') : (awayTg || match?.away_tg || '')).trim();
    if (!/^\d+$/.test(winnerTg)) return { triggered: false, reason: 'no_winner_tg' };

    const hClub = String(homeClub || match?.home_club || match?.home_name || 'Mezbon').trim();
    const aClub = String(awayClub || match?.away_club || match?.away_name || 'Mehmon').trim();
    const winnerClub = homeWon ? hClub : aClub;
    const loserClub = homeWon ? aClub : hClub;
    const scoreStr = `${hs}:${as}`;

    interviewSessions.set(winnerTg, {
      matchId: match?.id || null,
      leagueId: leagueId || match?.league_id || null,
      leagueCode: String(leagueCode || match?.league_code || 'A').toUpperCase(),
      round: round || match?.round || 1,
      homeClub: hClub,
      awayClub: aClub,
      winnerClub,
      loserClub,
      score: scoreStr,
      isPlayoff: Boolean(isPlayoff),
      playoffLabel: String(playoffLabel || ''),
      expiresAt: Date.now() + INTERVIEW_TTL_MS
    });

    const contextTitle = isPlayoff
      ? `${playoffLabel || 'Chempionlar Ligasi Pley-off'}`
      : `${String(leagueCode || match?.league_code || 'A').toUpperCase()} Liga • ${round || match?.round || 1}-tur`;

    const msg =
      `🎙️ <b>Ajoyib g'alaba!</b> (${escapeHtml(contextTitle)})\n` +
      `⚽ <b>${escapeHtml(hClub)} ${scoreStr} ${escapeHtml(aClub)}</b>\n\n` +
      `Kanaldagi matbuot anjumani uchun 1–2 og'iz fikringizni yozing (15 daqiqa ichida, xohlasangiz o'tkazib yuboring):`;

    await sendTelegramNotification(winnerTg, msg, {
      inline_keyboard: [[{ text: "⏭ O'tkazib yuborish", callback_data: 'skip_interview' }]]
    });

    return { triggered: true, winnerTg };
  } catch (err) {
    console.warn('⚠️ [Interview] Request warning:', err.message);
    return { triggered: false };
  }
}

async function handleInterviewResponse(winnerTgId, rawQuote, options = {}) {
  const tgId = String(winnerTgId || '').trim();
  const sess = interviewSessions.get(tgId);
  if (!sess) return null;
  if (Date.now() > sess.expiresAt) {
    interviewSessions.delete(tgId);
    return null;
  }

  interviewSessions.delete(tgId);
  const quote = String(rawQuote || '').trim().slice(0, 600);
  if (!quote) return null;

  const channelHandle = getChannelDisplayHandle();
  const stageTag = sess.isPlayoff
    ? (sess.playoffLabel || 'CHEMPIONLAR LIGASI PLEY-OFF')
    : `${sess.leagueCode} LIGA • ${sess.round}-TUR`;

  const fallbackHtml =
    `🎙️ <b>O'YINDAN KEYINGI MATBUOT ANJUMANI</b>\n` +
    `🏆 ${escapeHtml(stageTag)}\n` +
    `⚽ <b>${escapeHtml(sess.homeClub)} ${escapeHtml(sess.score)} ${escapeHtml(sess.awayClub)}</b>\n\n` +
    `💬 <b>${escapeHtml(sess.winnerClub)}</b> murabbiyi g'alabadan so'ng shunday dedi:\n` +
    `<i>“${escapeHtml(quote)}”</i>\n\n` +
    `${channelHandle}`;

  const promptText = [
    `UEFA uslubidagi o'yindan keyingi qisqa matbuot anjumani posti yoz.`,
    `Bosqich: ${stageTag}`,
    `Natija: ${sess.homeClub} ${sess.score} ${sess.awayClub} (G'olib: ${sess.winnerClub})`,
    `G'olibning asl fikri (ma'nosini buzmasdan, imlo/uslubini chiroyli tozalab iqtibos qil): "${quote}"`,
    `Kanal: ${channelHandle}`
  ].join('\n');

  const polished = await polishPostWithGemini(promptText, fallbackHtml, {
    ...options,
    maxChars: 450,
    maxLines: 8,
    requiredTokens: [sess.winnerClub, channelHandle]
  });
  const draft = saveChannelDraft({
    draftType: 'press_conference',
    leagueId: sess.leagueId,
    round: sess.round,
    title: `Intervyu: ${sess.winnerClub} (${sess.score})`,
    postHtml: polished.html,
    dbRef: options.dbRef || null,
    skipSync: Boolean(options.skipSync || options.dbRef)
  });

  if (options.sendToAdmins !== false) {
    await sendChannelDraftToAdmins(draft, { headerLabel: `🎙️ MATBUOT ANJUMANI (${sess.winnerClub})` });
  }

  return { draft, postHtml: polished.html, session: sess };
}

// ============================================================================
// 2B. LEAGUE RECORDS BOOK (LIGA REKORDLAR KITOBI)
// ============================================================================
function getLeagueRecords(leagueId, options = {}) {
  const database = options.dbRef || db;
  const lid = parseInt(leagueId, 10);
  if (!Number.isFinite(lid)) {
    return { leagueId: null, biggestWin: null, longestWinStreak: null, topScoringClub: null, highestScoringMatch: null, summaryText: '' };
  }

  const league = database.prepare('SELECT id, code, name, season FROM leagues WHERE id = ?').get(lid);
  const participants = database.prepare(
    "SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant', 'archived')"
  ).all(lid);
  const matches = database.prepare('SELECT * FROM matches WHERE league_id = ?').all(lid);
  const finished = matches
    .filter((m) => m.status === 'finished' && m.home_score !== null && m.away_score !== null)
    .sort((a, b) => (Number(a.round) - Number(b.round)) || (Number(a.id) - Number(b.id)));

  const pById = new Map(participants.map((p) => [Number(p.id), p]));
  const standings = calculateStandings(participants, matches);

  // 1. Biggest win & highest scoring match
  let biggestWin = null;
  let highestScoringMatch = null;
  for (const m of finished) {
    const hs = Number(m.home_score);
    const as = Number(m.away_score);
    const hP = pById.get(Number(m.home_participant_id)) || {};
    const aP = pById.get(Number(m.away_participant_id)) || {};
    const hClub = hP.club_name || hP.player_name || 'Mezbon';
    const aClub = aP.club_name || aP.player_name || 'Mehmon';
    const margin = Math.abs(hs - as);
    const total = hs + as;

    if (margin > 0) {
      if (!biggestWin || margin > biggestWin.margin || (margin === biggestWin.margin && total > biggestWin.totalGoals)) {
        const homeWon = hs > as;
        biggestWin = {
          matchId: m.id,
          round: m.round,
          winnerClub: homeWon ? hClub : aClub,
          loserClub: homeWon ? aClub : hClub,
          score: `${hs}:${as}`,
          homeClub: hClub,
          awayClub: aClub,
          margin,
          totalGoals: total
        };
      }
    }

    if (!highestScoringMatch || total > highestScoringMatch.totalGoals) {
      highestScoringMatch = {
        matchId: m.id,
        round: m.round,
        homeClub: hClub,
        awayClub: aClub,
        score: `${hs}:${as}`,
        totalGoals: total
      };
    }
  }

  // 2. Longest winning streak across season
  const curStreak = new Map();
  const maxStreak = new Map();
  for (const m of finished) {
    const hs = Number(m.home_score);
    const as = Number(m.away_score);
    const hid = Number(m.home_participant_id);
    const aid = Number(m.away_participant_id);

    if (hs > as) {
      const next = (curStreak.get(hid) || 0) + 1;
      curStreak.set(hid, next);
      if (next > (maxStreak.get(hid) || 0)) maxStreak.set(hid, next);
      curStreak.set(aid, 0);
    } else if (as > hs) {
      const next = (curStreak.get(aid) || 0) + 1;
      curStreak.set(aid, next);
      if (next > (maxStreak.get(aid) || 0)) maxStreak.set(aid, next);
      curStreak.set(hid, 0);
    } else {
      curStreak.set(hid, 0);
      curStreak.set(aid, 0);
    }
  }

  let longestWinStreak = null;
  for (const [pid, streak] of maxStreak.entries()) {
    if (streak <= 0) continue;
    if (!longestWinStreak || streak > longestWinStreak.streak) {
      const p = pById.get(pid) || {};
      longestWinStreak = {
        participantId: pid,
        clubName: p.club_name || p.player_name || `Klub #${pid}`,
        playerName: p.player_name || '',
        streak
      };
    }
  }

  // 3. Top scoring attacking club
  let topScoringClub = null;
  for (const s of standings) {
    const gf = Number(s.goals_for) || 0;
    if (gf <= 0) continue;
    if (!topScoringClub || gf > topScoringClub.goalsFor || (gf === topScoringClub.goalsFor && (Number(s.played) || 99) < topScoringClub.played)) {
      const played = Number(s.played) || 0;
      topScoringClub = {
        participantId: Number(s.participant_id || s.id),
        clubName: s.club_name || s.player_name,
        playerName: s.player_name,
        goalsFor: gf,
        played,
        avgGF: played > 0 ? Number((gf / played).toFixed(2)) : 0
      };
    }
  }

  const leagueLabel = league?.name || `${String(league?.code || 'A').toUpperCase()} Liga`;
  const parts = [];
  if (biggestWin) {
    parts.push(`Eng yirik g'alaba: ${biggestWin.homeClub} ${biggestWin.score} ${biggestWin.awayClub} (${biggestWin.round}-tur, +${biggestWin.margin} farq)`);
  }
  if (longestWinStreak) {
    parts.push(`Eng uzun g'alabali seriya: ${longestWinStreak.clubName} (${longestWinStreak.streak} ta ketma-ket g'alaba)`);
  }
  if (topScoringClub) {
    parts.push(`Eng sermahsul hujumchi klub: ${topScoringClub.clubName} (${topScoringClub.goalsFor} ta gol, o'rtacha ${topScoringClub.avgGF}/o'yin)`);
  }
  if (highestScoringMatch) {
    parts.push(`Eng sergol o'yin: ${highestScoringMatch.homeClub} ${highestScoringMatch.score} ${highestScoringMatch.awayClub} (${highestScoringMatch.totalGoals} gol)`);
  }

  return {
    leagueId: lid,
    leagueCode: String(league?.code || 'A').toUpperCase(),
    leagueName: leagueLabel,
    finishedMatchesCount: finished.length,
    biggestWin,
    longestWinStreak,
    topScoringClub,
    highestScoringMatch,
    summaryText: parts.length > 0 ? `${leagueLabel} rekordlari: ${parts.join(' | ')}` : `${leagueLabel} da hali tugagan o'yinlar yo'q.`
  };
}

module.exports = {
  INTERVIEW_TTL_MS,
  interviewSessions,
  stripHtmlTags,
  validateConcisePost,
  saveChannelDraft,
  sendChannelDraftToAdmins,
  publishChannelDraft,
  cancelChannelDraft,
  generateMatchOfTheWeekPost,
  generateRoundRecapPost,
  maybeRequestPostMatchInterview,
  handleInterviewResponse,
  getLeagueRecords
};
