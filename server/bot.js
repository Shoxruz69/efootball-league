const { Telegraf, Markup } = require('telegraf');
const config = require('./config');
const db = require('./db');
const { setBotInstance, createAppButton, escapeHtml } = require('./services/botNotifier');
const { t, getUserLang, normalizeLang } = require('./services/i18n');
const { checkUserSubscription } = require('./services/subscriptionService');
const { approvePaymentRequest, rejectPaymentRequest, formatCurrencyAmount } = require('./services/paymentService');
const { analyzeMatchScreenshot } = require('./services/ocrService');
const { scheduleNeonSync } = require('./services/neonSync');
const { setArchiveChatId, getArchiveInfo, archiveMediaToTelegram } = require('./services/telegramMedia');
const { autoLinkParticipantByUsername, syncParticipantTelegramProfile } = require('./middleware/auth');
const { listVacantSlots } = require('./services/slotService');
const { findUserParticipant } = require('./services/leagueHelper');
const {
  broadcastSessions,
  getTargetLabel,
  getBroadcastRecipients,
  getAudienceCounts,
  executeBroadcast
} = require('./services/broadcastService');
const {
  DAILY_LIMIT: SUPPORT_DAILY_LIMIT,
  getDailyUsage: getSupportUsage,
  formatSafeTelegramHtml,
  detectScoreSubmissionIntent,
  evaluateAiMatchSubmission,
  commitAiMatchSubmission,
  askSupportAi,
  clearHistory: clearSupportHistory,
  createSupportTicket,
  attachTicketAdminMessages,
  findTicketByAdminReply,
  markTicketAnswered
} = require('./services/supportAiService');
const path = require('path');
const fs = require('fs');
const https = require('https');

let bot = null;
const supportSessions = new Map();

const GUIDE_VIDEO_PATH = path.join(__dirname, '..', 'public', 'assets', 'efootball_superliga_qollanma.mp4');
const GUIDE_VIDEO_CAPTION = "EFOOTBALL SUPERLIGA — botdan foydalanish bo'yicha 1 daqiqalik video qo'llanma. Videoni ko'rib, quyidagi rasmiy qoidalar bilan tanishing.";

function isBotAdmin(telegramId) {
  if (telegramId === undefined || telegramId === null) return false;
  const idStr = String(telegramId).trim();
  if (!idStr) return false;
  if (Array.isArray(config.adminId) && config.adminId.includes(idStr)) return true;
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'admin_ids'").get();
    if (row && row.value) {
      const dbAdmins = String(row.value).split(',').map(s => s.trim()).filter(Boolean);
      if (dbAdmins.includes(idStr)) return true;
    }
  } catch (e) { }
  return false;
}

function buildMiniAppUrl(params = {}) {
  const base = String(config.miniAppUrl || 'http://localhost:3000').trim();
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!entries.length) return base;
  try {
    const u = new URL(base);
    for (const [k, v] of entries) {
      u.searchParams.set(k, String(v));
    }
    return u.toString();
  } catch (e) {
    const qs = entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    return `${base}${base.includes('?') ? '&' : '?'}${qs}`;
  }
}

function getCachedGuideVideoFileId() {
  try {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'guide_video_file_id'").get();
    if (row && String(row.value || '').trim()) {
      return String(row.value).trim();
    }
  } catch (e) { }
  if (config.guideVideoFileId) {
    return config.guideVideoFileId;
  }
  return '';
}

function saveGuideVideoFileId(fileId, syncReason = 'cache_guide_video_file_id') {
  const cleanId = String(fileId || '').trim();
  if (!cleanId) return;
  try {
    db.prepare(`
      INSERT INTO system_settings (key, value) VALUES ('guide_video_file_id', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(cleanId);
    scheduleNeonSync(syncReason);
  } catch (err) {
    console.warn('⚠️ [GUIDE VIDEO] file_id saqlashda xatolik:', err.message);
  }
}

async function sendRulesAndGuide(ctx) {
  const lang = getUserLang(db, ctx.from?.id);
  const videoCaption = t(lang, 'bot.guideVideoCaption');

  // 1. Send guide video first (using cached file_id or uploading local file once)
  let videoSent = false;
  const cachedFileId = getCachedGuideVideoFileId();

  if (cachedFileId) {
    try {
      await ctx.replyWithVideo(cachedFileId, {
        caption: videoCaption,
        supports_streaming: true
      });
      videoSent = true;
    } catch (err) {
      console.warn('⚠️ [GUIDE VIDEO] Keshlangan file_id orqali yuborishda xatolik, lokal fayl sinab ko\'riladi:', err.message);
    }
  }

  if (!videoSent) {
    if (fs.existsSync(GUIDE_VIDEO_PATH)) {
      try {
        const sentMsg = await ctx.replyWithVideo(
          { source: fs.createReadStream(GUIDE_VIDEO_PATH), filename: 'efootball_superliga_qollanma.mp4' },
          {
            caption: videoCaption,
            supports_streaming: true
          }
        );
        videoSent = true;
        const returnedFileId = sentMsg?.video?.file_id;
        if (returnedFileId) {
          saveGuideVideoFileId(returnedFileId, 'cache_guide_video_file_id');
          console.log('🎬 [GUIDE VIDEO] Telegram file_id bazaga muvaffaqiyatli keshlandi.');
        }
      } catch (err) {
        console.warn('⚠️ [GUIDE VIDEO] Lokal videoni yuborishda xatolik:', err.message);
      }
    } else {
      console.warn('⚠️ [GUIDE VIDEO] Lokal video fayli topilmadi va guide_video_file_id bo\'sh:', GUIDE_VIDEO_PATH);
    }
  }

  // 2. Immediately send full official rules as a separate message (avoids 1024-char caption limit)
  const rules = db.getRulesText(lang);
  const safeRulesHtml = escapeHtml(rules).slice(0, 3950);
  await ctx.reply(`${t(lang, 'bot.rulesHeader')}\n\n${safeRulesHtml}`, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [createAppButton(t(lang, 'bot.openAppBtn'), config.miniAppUrl)]
      ]
    }
  });
}

function initBot() {
  if (!config.botToken) {
    console.warn('\n⚠️ [TELEGRAM BOT]: BOT_TOKEN belgilanmagan.');
    console.warn('Telegram botni ishga tushirish uchun .env faylida BOT_TOKEN ni kiriting.');
    console.warn('Mini App veb interfeysi brauzerda http://localhost:' + config.port + ' manzilida ishlamoqda.\n');
    return null;
  }

  bot = new Telegraf(config.botToken);
  setBotInstance(bot);

  // Global bot error handler for 24/7 crash-proofing + Health Monitor telemetry
  bot.catch((err, ctx) => {
    console.error(`⚠️ [Telegraf Catch] Xatolik (${ctx?.updateType}):`, err.message);
    if (typeof db.logSystemError === 'function') {
      db.logSystemError('bot', `telegraf:${ctx?.updateType || 'unknown'}`, err?.message || String(err), err?.stack || '');
    }
  });

  // Set chat menu button to open Mini App if HTTPS
  if (config.miniAppUrl && config.miniAppUrl.startsWith('https://')) {
    bot.telegram.setChatMenuButton({
      menu_button: {
        type: 'web_app',
        text: '🏆 Turnirni ochish',
        web_app: { url: config.miniAppUrl }
      }
    }).catch(err => {
      console.warn('Chat menu button o\'rnatishda xatolik:', err.message);
    });
  }

  // Helper: Show Step 1 of Admin Broadcast (Select Target Audience)
  async function startAdminBroadcastFlow(ctx) {
    const adminId = String(ctx.from?.id || '');
    if (!isBotAdmin(adminId)) return;

    const existing = broadcastSessions.get(adminId);
    if (existing && existing.step === 'sending') {
      return ctx.reply('⏳ Hozir avvalgi rassilka yuborilmoqda. Tugashini kuting.');
    }

    const counts = getAudienceCounts();
    broadcastSessions.set(adminId, {
      step: 'choose_target',
      target: null,
      targetLabel: null,
      sourceChatId: null,
      sourceMessageId: null,
      createdAt: Date.now()
    });

    await ctx.reply(
      `📢 <b>Ommaviy xabar yuborish (Rassilka)</b>\n\n` +
      `<b>1-qadam:</b> Xabar kimlarga yuborilsin?\n` +
      `<i>Istalgan bosqichda bekor qilish uchun /cancel bosing.</i>`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: `👥 Barchaga (${counts.ALL} ta)`, callback_data: 'broadcast_target_ALL' }],
            [
              { text: `Faqat A Liga (${counts.A})`, callback_data: 'broadcast_target_A' },
              { text: `Faqat B Liga (${counts.B})`, callback_data: 'broadcast_target_B' }
            ],
            [
              { text: `Faqat C Liga (${counts.C})`, callback_data: 'broadcast_target_C' },
              { text: `Faqat D Liga (${counts.D})`, callback_data: 'broadcast_target_D' }
            ],
            [{ text: '❌ Bekor qilish', callback_data: 'broadcast_cancel' }]
          ]
        }
      }
    );
  }

  // Helper: Send Language Chooser (UZ / PT-BR)
  async function sendLanguagePicker(ctx) {
    await ctx.reply(t('uz', 'bot.chooseLanguage'), {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🇺🇿 O'zbekcha", callback_data: 'set_lang_uz' },
            { text: '🇧🇷 Português (BR)', callback_data: 'set_lang_pt' }
          ]
        ]
      }
    });
  }

  // Helper: Send Mandatory Subscription Prompt (Channel + Group + Verify callback)
  async function sendSubscriptionPrompt(ctx, lang, subStatus) {
    const rows = [];
    if (subStatus?.channel?.configured && subStatus?.channel?.url && !subStatus.channel.subscribed) {
      rows.push([{ text: t(lang, 'bot.subChannelBtn'), url: subStatus.channel.url }]);
    } else if (subStatus?.channel?.configured && subStatus?.channel?.url) {
      rows.push([{ text: `✅ ${t(lang, 'bot.subChannelBtn')}`, url: subStatus.channel.url }]);
    }
    if (subStatus?.group?.configured && subStatus?.group?.url && !subStatus.group.subscribed) {
      rows.push([{ text: t(lang, 'bot.subGroupBtn'), url: subStatus.group.url }]);
    } else if (subStatus?.group?.configured && subStatus?.group?.url) {
      rows.push([{ text: `✅ ${t(lang, 'bot.subGroupBtn')}`, url: subStatus.group.url }]);
    }
    rows.push([{ text: t(lang, 'bot.subCheckBtn'), callback_data: 'check_subscription' }]);

    await ctx.reply(t(lang, 'bot.subRequired'), {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: rows }
    });
  }

  // Helper: Send Localized Welcome Menu
  async function sendWelcomeMenu(ctx, lang) {
    const user = ctx.from;
    const miniAppUrl = config.miniAppUrl;
    const isAdmin = isBotAdmin(user?.id);
    const firstName = escapeHtml(user?.first_name || (lang === 'pt' ? 'jogador' : "do'stim"));

    if (miniAppUrl && miniAppUrl.startsWith('https://')) {
      ctx.setChatMenuButton({
        type: 'web_app',
        text: t(lang, 'bot.openAppBtn'),
        web_app: { url: miniAppUrl }
      }).catch(() => {});
    }

    const inlineKeyboard = [
      [createAppButton(t(lang, 'bot.openAppBtn'), miniAppUrl)],
      [
        { text: t(lang, 'bot.rulesBtn'), callback_data: 'rules_and_guide' },
        { text: t(lang, 'bot.changeLangBtn'), callback_data: 'open_lang_picker' }
      ],
      [
        { text: t(lang, 'bot.supportBtn'), callback_data: 'support_start' }
      ]
    ];

    if (isAdmin) {
      inlineKeyboard.push([
        createAppButton(t(lang, 'bot.adminPanelBtn'), buildMiniAppUrl({ tab: 'admin' }))
      ]);
      inlineKeyboard.push([
        { text: t(lang, 'bot.broadcastBtn'), callback_data: 'admin_broadcast' }
      ]);
    }

    let welcomeText = t(lang, 'bot.welcome', { name: firstName });

    // For unregistered users, highlight any open vacant slots they can claim immediately
    try {
      const existingPart = findUserParticipant(user?.id);
      if (!existingPart) {
        const vacant = listVacantSlots();
        if (vacant.length > 0) {
          const lines = vacant.slice(0, 5).map(v => {
            const clubTxt = escapeHtml(v.club_name || "Bo'sh o'rin");
            return lang === 'pt'
              ? `• <b>Liga ${escapeHtml(v.leagueCode)}</b> — ${clubTxt} (${v.points} pts · ${v.remainingMatches} jogos restantes)`
              : `• <b>${escapeHtml(v.leagueCode)} Liga</b> — ${clubTxt} (${v.points} ochko · ${v.remainingMatches} ta o'yin qolgan)`;
          }).join('\n');
          const header = lang === 'pt'
            ? `\n\n🔥 <b>Vagas abertas para jogar agora (${vacant.length}):</b>\n`
            : `\n\n🔥 <b>Bo'shagan o'rinlar — darhol o'ynash mumkin (${vacant.length}):</b>\n`;
          welcomeText += header + lines;
        }
      }
    } catch (e) {}

    await ctx.reply(welcomeText, {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: inlineKeyboard }
    });
  }

  // /start command (Language Selection for new users + Mandatory Subscription check + Localized Welcome)
  bot.start(async (ctx) => {
    const user = ctx.from;
    const isAdmin = isBotAdmin(user?.id);
    const isNewUser = !db.hasBotUser(user?.id);

    if (db.upsertBotUser(user)) {
      scheduleNeonSync('bot_start_upsert_user');
    }
    autoLinkParticipantByUsername(user);
    syncParticipantTelegramProfile(user);

    // Reset any stale broadcast or support session on fresh /start
    if (user?.id) {
      supportSessions.delete(String(user.id));
    }
    if (isAdmin && user?.id) {
      const sess = broadcastSessions.get(String(user.id));
      if (sess && sess.step !== 'sending') {
        broadcastSessions.delete(String(user.id));
      }
    }

    if (isNewUser && !isAdmin) {
      await sendLanguagePicker(ctx);
      return;
    }

    const lang = getUserLang(db, user?.id);
    const sub = await checkUserSubscription(user?.id, { isAdmin, forceRefresh: true });
    if (!sub.subscribed) {
      await sendSubscriptionPrompt(ctx, lang, sub);
      return;
    }

    await sendWelcomeMenu(ctx, lang);
  });

  // /lang command & language switcher callbacks
  bot.command('lang', async (ctx) => {
    if (db.upsertBotUser(ctx.from)) scheduleNeonSync('bot_lang_cmd');
    await sendLanguagePicker(ctx);
  });

  bot.action('open_lang_picker', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await sendLanguagePicker(ctx);
  });

  bot.action(/^set_lang_(uz|pt)$/, async (ctx) => {
    const chosen = normalizeLang(ctx.match[1]);
    const user = ctx.from;
    const isAdmin = isBotAdmin(user?.id);
    db.upsertBotUser(user);
    db.setUserLanguage(user?.id, chosen);
    scheduleNeonSync('bot_set_language');

    await ctx.answerCbQuery().catch(() => {});
    try {
      await ctx.editMessageText(t(chosen, 'bot.langUpdated'), { parse_mode: 'HTML' });
    } catch (e) {
      await ctx.reply(t(chosen, 'bot.langUpdated'), { parse_mode: 'HTML' }).catch(() => {});
    }

    const sub = await checkUserSubscription(user?.id, { isAdmin, forceRefresh: true });
    if (!sub.subscribed) {
      await sendSubscriptionPrompt(ctx, chosen, sub);
      return;
    }
    await sendWelcomeMenu(ctx, chosen);
  });

  bot.action('check_subscription', async (ctx) => {
    const user = ctx.from;
    const isAdmin = isBotAdmin(user?.id);
    const lang = getUserLang(db, user?.id);
    const sub = await checkUserSubscription(user?.id, { isAdmin, forceRefresh: true });

    if (!sub.subscribed) {
      await ctx.answerCbQuery(t(lang, 'bot.subNotYetAlert'), { show_alert: true }).catch(() => {});
      return;
    }

    await ctx.answerCbQuery(t(lang, 'bot.subSuccessAlert')).catch(() => {});
    try { await ctx.deleteMessage(); } catch (e) {}
    await sendWelcomeMenu(ctx, lang);
  });

  // /cancel command: clears active broadcast or support session
  bot.command('cancel', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    if (supportSessions.has(uid)) {
      supportSessions.delete(uid);
      clearSupportHistory(uid);
      const uLang = getUserLang(db, uid);
      return ctx.reply(
        uLang === 'pt'
          ? '❌ Chat de ajuda encerrado. Use /start para voltar ao menu.'
          : "❌ Yordam rejimi yopildi. Asosiy menyuga qaytish uchun /start bosing."
      );
    }
    if (!isBotAdmin(uid)) return;
    const sess = broadcastSessions.get(uid);
    if (!sess) {
      return ctx.reply('ℹ️ Hozir faol rassilka jarayoni yo‘q.');
    }
    if (sess.step === 'sending') {
      return ctx.reply('⏳ Xabar allaqachon tarqatilmoqda, yakunlanishini kuting.');
    }
    broadcastSessions.delete(uid);
    await ctx.reply('❌ Rassilka jarayoni bekor qilindi.');
  });

  // Helper: Support inline keyboard (localized UZ / PT)
  function getSupportReplyMarkup(lang = 'uz') {
    return {
      inline_keyboard: [
        [
          {
            text: lang === 'pt' ? '👨‍💻 Falar com Admin ao vivo' : '👨‍💻 Jonli adminga yozish',
            callback_data: 'support_escalate'
          }
        ],
        [
          {
            text: lang === 'pt' ? '❌ Fechar ajuda' : '❌ Yordamni yopish',
            callback_data: 'support_close'
          }
        ]
      ]
    };
  }

  // Helper: Send AI Match Score Evaluation (Step 1 prompt / Step 2 confirmation buttons / Rule A-B rejection)
  async function sendAiScoreEvaluation(ctx, sSess, evalRes, lang = 'uz') {
    const isPt = lang === 'pt';
    if (evalRes.stage === 'need_score') {
      sSess.pendingScoreFlow = { matchId: evalRes.match.id, round: evalRes.match.round, updatedAt: Date.now() };
      await ctx.reply(evalRes.htmlReply, {
        parse_mode: 'HTML',
        reply_markup: getSupportReplyMarkup(lang)
      });
      return;
    }

    if (evalRes.stage === 'confirm_score') {
      sSess.pendingScoreFlow = { matchId: evalRes.match.id, round: evalRes.match.round, updatedAt: Date.now() };
      await ctx.reply(evalRes.htmlReply, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              { text: isPt ? '✅ Sim, registrar' : '✅ Ha, kiritish', callback_data: evalRes.callbackYes },
              { text: isPt ? '❌ Cancelar' : '❌ Bekor qilish', callback_data: evalRes.callbackNo }
            ]
          ]
        }
      });
      return;
    }

    // Rejected by Rule A / Rule B / other guard
    sSess.pendingScoreFlow = null;
    await ctx.reply(evalRes.htmlReply, {
      parse_mode: 'HTML',
      reply_markup: getSupportReplyMarkup(lang)
    });
  }

  // Callbacks: AI Match Score Submission Confirmation (Step 3)
  bot.action(/^ai_submit_match_yes:(\d+):(\d+):(\d+)$/, async (ctx) => {
    try {
      const fromId = String(ctx.from?.id || '');
      const lang = getUserLang(db, fromId);
      const isPt = lang === 'pt';
      const matchId = parseInt(ctx.match[1], 10);
      const hScore = parseInt(ctx.match[2], 10);
      const aScore = parseInt(ctx.match[3], 10);

      const sSess = supportSessions.get(fromId);
      const attachedScreenshot = sSess?.pendingScreenshotUrl || null;

      const result = await commitAiMatchSubmission(fromId, matchId, hScore, aScore, {
        lang,
        screenshotUrl: attachedScreenshot
      });

      if (sSess) {
        sSess.pendingScoreFlow = null;
        sSess.pendingScreenshotUrl = null;
        supportSessions.set(fromId, sSess);
      }

      await ctx.answerCbQuery(result.ok
        ? (isPt ? '✅ Resultado registrado!' : '✅ Natija kiritildi!')
        : (isPt ? '❌ Não foi possível registrar' : '❌ Kiritib bo‘lmadi')
      ).catch(() => {});

      const replyMarkup = result.ok
        ? {
            inline_keyboard: [
              [createAppButton(t(lang, 'bot.openMatchesBtn'), `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]
            ]
          }
        : getSupportReplyMarkup(lang);

      await ctx.editMessageText(result.htmlReply, {
        parse_mode: 'HTML',
        reply_markup: replyMarkup
      }).catch(() => ctx.reply(result.htmlReply, { parse_mode: 'HTML', reply_markup: replyMarkup }));
    } catch (err) {
      console.error('ai_submit_match_yes callback xatoligi:', err);
      if (typeof db.logSystemError === 'function') {
        db.logSystemError('bot', 'ai_submit_match_yes', err.message, err.stack || '');
      }
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => {});
    }
  });

  bot.action(/^ai_submit_match_no:(\d+)$/, async (ctx) => {
    try {
      const fromId = String(ctx.from?.id || '');
      const lang = getUserLang(db, fromId);
      const isPt = lang === 'pt';
      const sSess = supportSessions.get(fromId);
      if (sSess) {
        sSess.pendingScoreFlow = null;
        sSess.pendingScreenshotUrl = null;
        supportSessions.set(fromId, sSess);
      }
      await ctx.answerCbQuery(isPt ? 'Cancelado' : 'Bekor qilindi').catch(() => {});
      const cancelMsg = isPt
        ? '❌ <b>Envio de resultado cancelado.</b>\n\nVocê pode escrever outro placar ou fazer outra pergunta.'
        : '❌ <b>Natija kiritish bekor qilindi.</b>\n\nHisobni qaytadan yozishingiz yoki boshqa savol berishingiz mumkin.';
      await ctx.editMessageText(cancelMsg, {
        parse_mode: 'HTML',
        reply_markup: getSupportReplyMarkup(lang)
      }).catch(() => ctx.reply(cancelMsg, { parse_mode: 'HTML', reply_markup: getSupportReplyMarkup(lang) }));
    } catch (err) {
      ctx.answerCbQuery('❌ Xatolik.', { show_alert: true }).catch(() => {});
    }
  });

  // Helper: Open Support AI mode
  async function openSupportMode(ctx) {
    const uid = String(ctx.from?.id || '');
    if (!uid) return;
    const lang = getUserLang(db, uid);
    const usage = getSupportUsage(uid);
    supportSessions.set(uid, {
      active: true,
      awaitingAdminMessage: false,
      lastUserMessage: '',
      lastAiSummary: '',
      escalatedTicketId: null,
      updatedAt: Date.now()
    });

    const intro = lang === 'pt'
      ? `💬 <b>Ajuda / Suporte AI — EFOOTBALL SUPERLIGA</b>\n\n` +
        `Escreva sua dúvida sobre o torneio, regras, partidas, prazos, vagas abertas ou VIP — responderei na hora.\n` +
        `📊 Limite diário: <b>${usage.count}/${usage.limit}</b>\n\n` +
        `<i>Se for uma disputa, W.O., reclamação ou pedido direto, toque em «👨‍💻 Falar com Admin ao vivo».</i>`
      : `💬 <b>Yordam / AI Admin — EFOOTBALL SUPERLIGA</b>\n\n` +
        `Turnir qoidalari, o'yiningiz, dedlayn, bo'sh o'rinlar yoki VIP imkoniyatlari haqida savolingizni yozing — darhol javob beraman.\n` +
        `📊 Bugungi limit: <b>${usage.count}/${usage.limit}</b>\n\n` +
        `<i>Nizo, 3:0 texnik natija, shikoyat yoki shaxsiy masala bo'lsa «👨‍💻 Jonli adminga yozish» tugmasini bosing.</i>`;

    await ctx.reply(intro, {
      parse_mode: 'HTML',
      reply_markup: getSupportReplyMarkup(lang)
    });
  }

  // Helper: Create ticket & alert ALL admins with Reply-to-answer support
  async function escalateToLiveAdmins(ctx, { user, userMessage, aiSummary }) {
    const uid = String(user?.id || '');
    const participant = findUserParticipant(uid);
    let leagueCode = '';
    if (participant?.league_id) {
      const l = db.prepare('SELECT code FROM leagues WHERE id = ?').get(participant.league_id);
      leagueCode = l?.code || '';
    }

    const ticket = createSupportTicket({
      telegramId: uid,
      username: user?.username || participant?.username || null,
      playerName: participant?.player_name || user?.first_name || 'Foydalanuvchi',
      clubName: participant?.club_name || '',
      leagueCode,
      userMessage,
      aiSummary
    });

    const clubLabel = ticket.club_name ? escapeHtml(ticket.club_name) : escapeHtml(ticket.player_name || 'Foydalanuvchi');
    const userHandle = ticket.username
      ? `@${escapeHtml(ticket.username)}`
      : `<a href="tg://user?id=${escapeHtml(uid)}">${escapeHtml(ticket.player_name || uid)}</a>`;
    const leagueBadge = ticket.league_code ? ` [${escapeHtml(ticket.league_code)} Liga]` : '';

    const adminAlert =
      `🚨 <b>Murojaat #${ticket.id}</b> | <b>${clubLabel}</b> (${userHandle})${leagueBadge}\n\n` +
      `🤖 <b>AI xulosasi:</b> ${escapeHtml(ticket.ai_summary || userMessage)}\n\n` +
      `💬 <b>Foydalanuvchi xabari:</b>\n${escapeHtml(ticket.user_message)}\n\n` +
      `↩️ <i>Javob yuborish uchun aynan shu xabarga <b>Reply</b> qilib yozing.</i>`;

    const refs = [];
    for (const adminId of (config.adminId || [])) {
      if (!adminId) continue;
      try {
        const sent = await ctx.telegram.sendMessage(adminId, adminAlert, {
          parse_mode: 'HTML',
          disable_web_page_preview: true
        });
        if (sent && sent.message_id) {
          refs.push({ chatId: String(adminId), messageId: sent.message_id });
        }
      } catch (err) {
        console.warn(`⚠️ [Support] Admin ${adminId} ga murojaat yuborib bo'lmadi:`, err.message);
      }
    }

    if (refs.length > 0) {
      attachTicketAdminMessages(ticket.id, refs);
    }

    return ticket;
  }

  bot.command(['yordam', 'support'], async (ctx) => {
    if (db.upsertBotUser(ctx.from)) scheduleNeonSync('bot_support_cmd');
    await openSupportMode(ctx);
  });

  bot.action('support_start', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (db.upsertBotUser(ctx.from)) scheduleNeonSync('bot_support_btn');
    await openSupportMode(ctx);
  });

  bot.action('support_close', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const lang = getUserLang(db, uid);
    supportSessions.delete(uid);
    clearSupportHistory(uid);
    await ctx.answerCbQuery(lang === 'pt' ? 'Fechado' : 'Yopildi').catch(() => {});
    await ctx.reply(
      lang === 'pt'
        ? '✅ Chat de ajuda encerrado. Para voltar ao menu principal, toque em /start.'
        : '✅ Yordam rejimi yopildi. Asosiy menyuga qaytish uchun /start bosing.'
    ).catch(() => {});
  });

  bot.action('support_escalate', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const lang = getUserLang(db, uid);
    await ctx.answerCbQuery().catch(() => {});

    const existing = supportSessions.get(uid) || {
      active: true,
      awaitingAdminMessage: false,
      lastUserMessage: '',
      lastAiSummary: '',
      escalatedTicketId: null,
      updatedAt: Date.now()
    };

    if (!existing.lastUserMessage || existing.escalatedTicketId) {
      existing.active = true;
      existing.awaitingAdminMessage = true;
      existing.updatedAt = Date.now();
      supportSessions.set(uid, existing);
      await ctx.reply(
        lang === 'pt'
          ? '👨‍💻 Escreva agora sua mensagem para o <b>Admin ao vivo</b> (descreva o problema em detalhes):'
          : '👨‍💻 <b>Jonli adminga</b> yubormoqchi bo‘lgan murojaatingizni yozib yuboring (muammoni qisqacha tushuntiring):',
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: lang === 'pt' ? '❌ Cancelar' : '❌ Bekor qilish', callback_data: 'support_close' }]]
          }
        }
      );
      return;
    }

    const ticket = await escalateToLiveAdmins(ctx, {
      user: ctx.from,
      userMessage: existing.lastUserMessage,
      aiSummary: existing.lastAiSummary || existing.lastUserMessage
    });
    existing.escalatedTicketId = ticket.id;
    existing.awaitingAdminMessage = false;
    supportSessions.set(uid, existing);

    await ctx.reply(
      lang === 'pt'
        ? `✅ <b>Sua solicitação (#${ticket.id}) foi enviada ao Admin ao vivo!</b>\nAssim que o admin responder, você receberá a resposta aqui mesmo neste chat.`
        : `✅ <b>Murojaatingiz (#${ticket.id}) jonli adminga yuborildi!</b>\nAdmin javob berishi bilan xabar shu yerda sizga keladi.`,
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: lang === 'pt' ? '❌ Fechar ajuda' : '❌ Yordamni yopish', callback_data: 'support_close' }]]
        }
      }
    );
  });

  // /send & /broadcast commands (Admin-only; completely ignored for regular users)
  bot.command(['send', 'broadcast'], async (ctx) => {
    if (!isBotAdmin(ctx.from?.id)) return;
    await startAdminBroadcastFlow(ctx);
  });

  // Callback query: admin_broadcast (Step 1 trigger from /start button)
  bot.action('admin_broadcast', async (ctx) => {
    if (!isBotAdmin(ctx.from?.id)) {
      return ctx.answerCbQuery().catch(() => { });
    }
    await ctx.answerCbQuery().catch(() => { });
    await startAdminBroadcastFlow(ctx);
  });

  // Callback query: broadcast_target_<ALL|A|B|C|D> (Step 1 -> Step 2)
  bot.action(/^broadcast_target_(ALL|A|B|C|D)$/, async (ctx) => {
    const adminId = String(ctx.from?.id || '');
    if (!isBotAdmin(adminId)) {
      return ctx.answerCbQuery().catch(() => { });
    }
    await ctx.answerCbQuery().catch(() => { });

    const existing = broadcastSessions.get(adminId);
    if (existing && existing.step === 'sending') {
      return ctx.reply('⏳ Hozir avvalgi rassilka yuborilmoqda. Tugashini kuting.');
    }

    const target = ctx.match[1];
    const targetLabel = getTargetLabel(target);
    const recipients = getBroadcastRecipients(target);

    if (recipients.length === 0) {
      broadcastSessions.delete(adminId);
      return ctx.editMessageText(
        `⚠️ <b>${escapeHtml(targetLabel)}</b> guruhida faol (botni bloklamagan) foydalanuvchi topilmadi.`,
        { parse_mode: 'HTML' }
      ).catch(() => ctx.reply(`⚠️ ${targetLabel} guruhida faol foydalanuvchi topilmadi.`));
    }

    broadcastSessions.set(adminId, {
      step: 'awaiting_message',
      target,
      targetLabel,
      sourceChatId: null,
      sourceMessageId: null,
      createdAt: Date.now()
    });

    const step2Text =
      `📝 <b>2-qadam: Xabarni yuboring</b>\n\n` +
      `🎯 Tanlangan guruh: <b>${escapeHtml(targetLabel)}</b> (${recipients.length} ta)\n\n` +
      `Yuboriladigan xabarni shu yerga yozing (matn, rasm, video, ovozli xabar yoki forward yuborishingiz mumkin). ` +
      `Bekor qilish uchun /cancel bosing.`;

    await ctx.editMessageText(step2Text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '❌ Bekor qilish', callback_data: 'broadcast_cancel' }]]
      }
    }).catch(() => ctx.reply(step2Text, { parse_mode: 'HTML' }));
  });

  // Callback query: broadcast_cancel (cancels at Step 1, 2, or 3)
  bot.action('broadcast_cancel', async (ctx) => {
    const adminId = String(ctx.from?.id || '');
    if (!isBotAdmin(adminId)) {
      return ctx.answerCbQuery().catch(() => { });
    }
    const sess = broadcastSessions.get(adminId);
    if (sess && sess.step === 'sending') {
      return ctx.answerCbQuery('Rassilka allaqachon boshlangan.', { show_alert: true }).catch(() => { });
    }
    broadcastSessions.delete(adminId);
    await ctx.answerCbQuery('Bekor qilindi').catch(() => { });
    await ctx.editMessageText('❌ Rassilka jarayoni bekor qilindi.').catch(() => { });
  });

  // Callback query: broadcast_confirm (Step 3 -> Execute copyMessage broadcast + report)
  bot.action('broadcast_confirm', async (ctx) => {
    const adminId = String(ctx.from?.id || '');
    if (!isBotAdmin(adminId)) {
      return ctx.answerCbQuery().catch(() => { });
    }

    const sess = broadcastSessions.get(adminId);
    if (!sess || sess.step !== 'confirm' || !sess.sourceChatId || !sess.sourceMessageId) {
      await ctx.answerCbQuery('Faol rassilka topilmadi.', { show_alert: true }).catch(() => { });
      return;
    }

    sess.step = 'sending';
    await ctx.answerCbQuery('Rassilka boshlandi...').catch(() => { });

    const totalExpected = getBroadcastRecipients(sess.target).length;
    await ctx.editMessageText(
      `⏳ <b>Rassilka yuborilmoqda...</b>\n\n🎯 Guruh: <b>${escapeHtml(sess.targetLabel)}</b>\n📨 Qabul qiluvchilar: <b>${totalExpected} ta</b>`,
      { parse_mode: 'HTML' }
    ).catch(() => { });

    try {
      const report = await executeBroadcast({
        telegram: ctx.telegram,
        sourceChatId: sess.sourceChatId,
        sourceMessageId: sess.sourceMessageId,
        target: sess.target
      });

      const reportText =
        `📊 <b>Rassilka yakunlandi!</b>\n\n` +
        `🎯 Guruh: <b>${escapeHtml(report.targetLabel)}</b>\n` +
        `✅ Yuborildi: <b>${report.sent} ta</b>\n` +
        `🚫 Yetib bormadi (bloklagan): <b>${report.failed} ta</b>\n` +
        `📨 Jami urinish: <b>${report.total} ta</b>`;

      await ctx.editMessageText(reportText, { parse_mode: 'HTML' })
        .catch(() => ctx.reply(reportText, { parse_mode: 'HTML' }));
    } catch (err) {
      console.error('Broadcast bajarishda xatolik:', err);
      await ctx.reply(`⚠️ Rassilka bajarishda kutilmagan xatolik yuz berdi: ${escapeHtml(err.message)}`, { parse_mode: 'HTML' }).catch(() => { });
    } finally {
      broadcastSessions.delete(adminId);
    }
  });

  // /setmedia command (Admin-only): bind current Telegram group/supergroup as permanent Media Archive
  bot.command('setmedia', async (ctx) => {
    try {
      const fromId = String(ctx.from?.id || '');
      if (!isBotAdmin(fromId)) {
        return ctx.reply('Faqat tasdiqlangan liga adminlari media arxiv guruhini ulay oladi.');
      }
      const chat = ctx.chat;
      if (!chat || !chat.id) return;
      if (chat.type === 'private') {
        const info = getArchiveInfo();
        return ctx.reply(
          `Bu buyruqni media saqlanadigan <b>Telegram guruhingiz</b> (yoki kanalingiz) ichida yuboring.\n\n` +
          `Hozirgi holat: <b>${info.configured ? `Ulangan (${escapeHtml(info.chatTitle || info.chatId)})` : 'Hali ulanmagan'}</b>`,
          { parse_mode: 'HTML' }
        );
      }
      const title = chat.title || String(chat.id);
      setArchiveChatId(chat.id, title);
      await ctx.reply(
        `✅ <b>Media arxiv guruhi muvaffaqiyatli ulandi!</b>\n\n` +
        `📌 Guruh: <b>${escapeHtml(title)}</b>\n` +
        `🆔 Chat ID: <code>${escapeHtml(String(chat.id))}</code>\n\n` +
        `Endi barcha <b>Puskas gol videolari</b> (max 20s / 20 MB) va <b>o‘yin skrinshotlari</b> to‘g‘ridan-to‘g‘ri shu guruhda abadiy saqlanadi (server diskini egallamaydi).`,
        { parse_mode: 'HTML' }
      );
    } catch (err) {
      console.error('/setmedia xatoligi:', err.message);
    }
  });

  // Helper: Check if a channel/group chat is allowed for silent AI community learning
  function isAllowedCommunityChat(chatId) {
    const idStr = String(chatId || '').trim();
    if (!idStr) return false;
    if (Array.isArray(config.communityChatIds) && config.communityChatIds.length > 0) {
      return config.communityChatIds.includes(idStr);
    }
    // Exclude private media-archive chat unless explicitly listed in COMMUNITY_CHAT_IDS
    try {
      const archive = getArchiveInfo();
      if (archive?.configured && archive.chatId && String(archive.chatId).trim() === idStr) {
        return false;
      }
    } catch (e) {}
    return true;
  }

  // Helper: Extract meaningful text/caption (>= 8 non-emoji/non-whitespace chars, skipping commands)
  function extractCleanCommunityText(msg) {
    if (!msg) return '';
    const raw = String(msg.text || msg.caption || '').trim();
    if (!raw || raw.startsWith('/')) return '';
    // Strip emojis, punctuation, and whitespace to verify at least 8 meaningful characters
    const meaningful = raw.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}\s\p{P}\p{S}]/gu, '');
    if (meaningful.length < 8) return '';
    return raw.slice(0, 2000);
  }

  // Also support /setmedia posted inside a Private Channel where the bot is Admin
  // AND silently capture meaningful channel posts for Daily AI Learning (NEVER replies in channel!)
  bot.on('channel_post', async (ctx) => {
    try {
      const post = ctx.channelPost;
      const chat = ctx.chat;
      if (!chat || !chat.id) return;

      const text = String(post?.text || '').trim();
      if (/^\/setmedia(\s|@|$)/i.test(text)) {
        const title = chat.title || String(chat.id);
        setArchiveChatId(chat.id, title);
        await ctx.telegram.sendMessage(
          chat.id,
          `✅ <b>Media arxiv kanali ulandi!</b>\n📌 Kanal: <b>${escapeHtml(title)}</b>\n🆔 Chat ID: <code>${escapeHtml(String(chat.id))}</code>`,
          { parse_mode: 'HTML' }
        ).catch(() => { });
        return;
      }

      if (!isAllowedCommunityChat(chat.id)) return;
      const cleanText = extractCleanCommunityText(post);
      if (!cleanText) return;

      if (typeof db.logCommunityMessage === 'function') {
        const saved = db.logCommunityMessage({
          chatId: String(chat.id),
          chatType: 'channel',
          chatTitle: chat.title || chat.username || String(chat.id),
          senderName: post?.author_signature || chat.title || 'Kanal',
          text: cleanText
        });
        if (saved) scheduleNeonSync('community_channel_post');
      }
    } catch (err) {
      console.error('channel_post listener xatoligi:', err.message);
    }
  });

  // /help command
  bot.help(async (ctx) => {
    const helpText = `📖 <b>Bot buyruqlari:</b>\n\n` +
      `/start - Botni ishga tushirish va Mini App'ni ochish\n` +
      `/jadval - Turnir jadvalining qisqa ko‘rinishi\n` +
      `/oyinim - Navbatdagi uchrashuvingiz haqida ma’lumot\n` +
      `/admin - Admin boshqaruv paneli (faqat adminlar uchun)\n` +
      `/help - Ushbu yo‘riqnoma\n\n` +
      `💡 <i>Mini App'ni pastdagi "Turnirni ochish" tugmasi orqali istalgan vaqt ochishingiz mumkin.</i>`;

    await ctx.reply(helpText, { parse_mode: 'HTML' });
  });

  // /jadval command
  bot.command('jadval', async (ctx) => {
    const league = db.prepare("SELECT * FROM leagues WHERE status != 'completed' ORDER BY id DESC LIMIT 1").get();
    if (!league) {
      return ctx.reply('Hozirda faol liga mavjud emas.');
    }

    const participants = db.prepare("SELECT * FROM participants WHERE league_id = ? AND status IN ('active', 'withdrawn', 'vacant')").all(league.id);
    const matches = db.prepare("SELECT * FROM matches WHERE league_id = ?").all(league.id);

    const { calculateStandings } = require('./services/fixtureGenerator');
    const standings = calculateStandings(participants, matches);

    if (standings.length === 0) {
      return ctx.reply('Jadvalda hali ishtirokchilar mavjud emas.', {
        reply_markup: {
          inline_keyboard: [[createAppButton('📱 Mini App orqali ro‘yxatdan o‘tish', config.miniAppUrl)]]
        }
      });
    }

    let msg = `🏆 <b>${league.name} — Turnir jadvali</b>\n\n`;
    msg += `<code>O'  Ishtirokchi       O' G' D M  TF  Och</code>\n`;
    msg += `<code>-----------------------------------</code>\n`;

    standings.slice(0, 14).forEach(s => {
      const rank = String(s.rank).padEnd(2, ' ');
      const name = (s.player_name + ' (' + s.club_name.substring(0, 3) + ')').padEnd(16, ' ').substring(0, 16);
      const played = String(s.played).padStart(2, ' ');
      const won = String(s.won);
      const drawn = String(s.drawn);
      const lost = String(s.lost);
      const gd = (s.goal_diff >= 0 ? '+' : '') + String(s.goal_diff);
      const pts = String(s.points).padStart(2, ' ');
      msg += `<code>${rank} ${name} ${played} ${won} ${drawn} ${lost} ${gd.padStart(3, ' ')}  ${pts}</code>\n`;
    });

    await ctx.reply(msg, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [createAppButton('📱 To‘liq jadvalni ochish', `${config.miniAppUrl}?view=standings`)]
        ]
      }
    });
  });

  // /oyinim command
  bot.command('oyinim', async (ctx) => {
    autoLinkParticipantByUsername(ctx.from);
    const telegramId = String(ctx.from.id);
    const participant = db.prepare("SELECT * FROM participants WHERE telegram_id = ? AND status = 'active' LIMIT 1").get(telegramId);

    if (!participant) {
      return ctx.reply("Siz hali ligada ro'yxatdan o'tmigansiz.", {
        reply_markup: {
          inline_keyboard: [[createAppButton('📝 Ro‘yxatdan o‘tish', config.miniAppUrl)]]
        }
      });
    }

    const nextMatch = db.prepare(`
      SELECT m.*, 
        h.player_name as home_name, h.club_name as home_club,
        a.player_name as away_name, a.club_name as away_club
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE (m.home_participant_id = ? OR m.away_participant_id = ?)
        AND m.status NOT IN ('finished', 'cancelled')
      ORDER BY m.round ASC, m.id ASC
      LIMIT 1
    `).get(participant.id, participant.id);

    if (!nextMatch) {
      return ctx.reply("Sizda barcha o'yinlar yakunlangan yoki taqvim hali tuzilmagan.");
    }

    const isHome = nextMatch.home_participant_id === participant.id;
    const opponentName = isHome ? nextMatch.away_name : nextMatch.home_name;
    const opponentClub = isHome ? nextMatch.away_club : nextMatch.home_club;

    const text = `⚔️ <b>Navbatdagi uchrashuvingiz (${nextMatch.round}-Tur):</b>\n\n` +
      `Siz: <b>${participant.player_name}</b> (${participant.club_name})\n` +
      `Raqib: <b>${opponentName}</b> (${opponentClub})\n` +
      `Holati: <b>${nextMatch.status.toUpperCase()}</b>\n\n` +
      `Uchrashuvni o'ynagach, natija skrinshotini Mini App orqali yuklang!`;

    await ctx.reply(text, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [createAppButton('📱 O‘yin kartasini ochish', `${config.miniAppUrl}?match_id=${nextMatch.id}&view=matches`)]
        ]
      }
    });
  });

  // /admin command (Admin-only)
  bot.command('admin', async (ctx) => {
    if (!isBotAdmin(ctx.from?.id)) {
      return ctx.reply('⛔ Kechirasiz, ushbu buyruq faqat liga adminlari uchun ruxsat etilgan.');
    }

    await ctx.reply(
      '👑 <b>EFOOTBALL SUPERLIGA — Admin Panel</b>\n\nQuyidagi tugma orqali Admin Panelni to‘g‘ridan-to‘g‘ri ochishingiz mumkin:',
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [createAppButton('⚙️ Admin Panelni ochish', buildMiniAppUrl({ tab: 'admin' }))]
          ]
        }
      }
    );
  });

  // /set_guide_video command (Admin-only): reply to a video to replace cached guide video without redeploy
  bot.command('set_guide_video', async (ctx) => {
    try {
      if (!isBotAdmin(ctx.from?.id)) {
        return ctx.reply('⛔ Ushbu buyruq faqat liga adminlari uchun ruxsat etilgan.');
      }

      const replied = ctx.message?.reply_to_message;
      let newFileId = replied?.video?.file_id || null;
      if (!newFileId && replied?.document && String(replied.document.mime_type || '').startsWith('video/')) {
        newFileId = replied.document.file_id;
      }

      if (!newFileId) {
        return ctx.reply(
          'ℹ️ Qo‘llanma videosini yangilash uchun avval botga <b>video</b> yuboring, so‘ng o‘sha videoga <code>/set_guide_video</code> deb reply qiling.',
          { parse_mode: 'HTML' }
        );
      }

      saveGuideVideoFileId(newFileId, 'set_guide_video');
      await ctx.reply(
        '✅ <b>Qo‘llanma videosi muvaffaqiyatli yangilandi!</b>\n\nEndi barcha foydalanuvchilar "Qoidalar va yo‘riqnoma" tugmasini bosganda yangi video yuboriladi.',
        { parse_mode: 'HTML' }
      );
    } catch (err) {
      console.error('/set_guide_video xatoligi:', err.message);
      await ctx.reply('⚠️ Videoni saqlashda xatolik yuz berdi.').catch(() => { });
    }
  });

  // Step 2 -> Step 3 Broadcast Capture + Admin Ticket Reply + User Support AI Middleware
  // (registered BEFORE video/photo handlers so broadcast & support messages are handled cleanly!)
  bot.on('message', async (ctx, next) => {
    try {
      const fromId = String(ctx.from?.id || '');
      const text = String(ctx.message?.text || '').trim();
      const chatType = ctx.chat?.type;
      const isPrivate = chatType === 'private';

      // 0. Silent Group / Supergroup listener for AI Daily Learning (NEVER replies or spams!)
      if ((chatType === 'group' || chatType === 'supergroup') && ctx.chat?.id && !ctx.from?.is_bot) {
        if (isAllowedCommunityChat(ctx.chat.id)) {
          const cleanGroupText = extractCleanCommunityText(ctx.message);
          if (cleanGroupText && typeof db.logCommunityMessage === 'function') {
            const senderLabel = ctx.from?.username
              ? `@${ctx.from.username}`
              : (ctx.from?.first_name || 'Guruh a\'zosi');
            const saved = db.logCommunityMessage({
              chatId: String(ctx.chat.id),
              chatType: 'group',
              chatTitle: ctx.chat.title || String(ctx.chat.id),
              senderName: senderLabel,
              text: cleanGroupText
            });
            if (saved) scheduleNeonSync('community_group_msg');
          }
        }
        return typeof next === 'function' ? next() : undefined;
      }

      // 1. Admin Reply to a Support Ticket alert -> Forward directly to player & mark answered
      if (isPrivate && isBotAdmin(fromId) && ctx.message?.reply_to_message && !text.startsWith('/')) {
        const replied = ctx.message.reply_to_message;
        const ticket = findTicketByAdminReply(ctx.chat.id, replied.message_id, replied.text || replied.caption || '');
        if (ticket && /^\d+$/.test(String(ticket.telegram_id))) {
          const playerLang = getUserLang(db, ticket.telegram_id);
          const header = playerLang === 'pt'
            ? `💬 <b>Resposta do Admin (#${ticket.id}):</b>`
            : `💬 <b>Admin javobi (#${ticket.id}):</b>`;

          try {
            if (text) {
              await ctx.telegram.sendMessage(
                ticket.telegram_id,
                `${header}\n\n${escapeHtml(text)}`,
                {
                  parse_mode: 'HTML',
                  reply_markup: {
                    inline_keyboard: [[createAppButton(t(playerLang, 'bot.openAppBtn'), config.miniAppUrl)]]
                  }
                }
              );
            } else {
              await ctx.telegram.sendMessage(ticket.telegram_id, header, { parse_mode: 'HTML' });
              await ctx.telegram.copyMessage(ticket.telegram_id, ctx.chat.id, ctx.message.message_id);
            }
            markTicketAnswered(ticket.id);
            await ctx.reply(
              `✅ Javobingiz <b>#${ticket.id}</b> murojaat egasiga (${escapeHtml(ticket.club_name || ticket.player_name || ticket.telegram_id)}) yuborildi.`,
              { parse_mode: 'HTML', reply_to_message_id: ctx.message.message_id }
            );
          } catch (fwdErr) {
            await ctx.reply(`⚠️ O'yinchiga javob yuborib bo'lmadi: ${escapeHtml(fwdErr.message)}`, { parse_mode: 'HTML' });
          }
          return;
        }
      }

      // 2. Admin Broadcast Step 2 Capture
      if (isPrivate && isBotAdmin(fromId)) {
        const sess = broadcastSessions.get(fromId);
        if (sess && sess.step === 'awaiting_message') {
          // Allow slash commands like /start, /cancel, /admin, /send, /broadcast to pass through
          if (text.startsWith('/')) {
            return typeof next === 'function' ? next() : undefined;
          }

          const recipients = getBroadcastRecipients(sess.target);
          sess.step = 'confirm';
          sess.sourceChatId = ctx.chat.id;
          sess.sourceMessageId = ctx.message.message_id;

          await ctx.reply(
            `✅ <b>3-qadam: Tasdiqlash</b>\n\n` +
            `Ushbu xabar <b>${escapeHtml(sess.targetLabel)}</b> — jami <b>${recipients.length} ta</b> foydalanuvchiga yuborilsinmi?`,
            {
              parse_mode: 'HTML',
              reply_to_message_id: ctx.message.message_id,
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '✅ Ha, yuborish', callback_data: 'broadcast_confirm' },
                    { text: '❌ Bekor qilish', callback_data: 'broadcast_cancel' }
                  ]
                ]
              }
            }
          );
          return; // Captured cleanly — do not trigger OCR or other message handlers
        }
      }

      // 3. Player Support AI Mode (text messages when user opened "💬 Yordam / Admin")
      if (isPrivate && text && !text.startsWith('/') && supportSessions.has(fromId)) {
        const sSess = supportSessions.get(fromId);
        // Auto-expire idle support sessions after 2 hours
        if (Date.now() - (sSess.updatedAt || 0) > 2 * 60 * 60 * 1000) {
          supportSessions.delete(fromId);
          return typeof next === 'function' ? next() : undefined;
        }
        sSess.updatedAt = Date.now();
        const lang = getUserLang(db, fromId);

        // Direct message to live admin (user tapped "Jonli adminga yozish" first)
        if (sSess.awaitingAdminMessage) {
          sSess.awaitingAdminMessage = false;
          sSess.lastUserMessage = text;
          const ticket = await escalateToLiveAdmins(ctx, {
            user: ctx.from,
            userMessage: text,
            aiSummary: text.slice(0, 180)
          });
          sSess.escalatedTicketId = ticket.id;
          supportSessions.set(fromId, sSess);

          await ctx.reply(
            lang === 'pt'
              ? `✅ <b>Mensagem enviada ao Admin ao vivo (#${ticket.id})!</b>\nVocê receberá a resposta diretamente neste chat.`
              : `✅ <b>Murojaatingiz jonli adminga yuborildi (#${ticket.id})!</b>\nAdmin javob berishi bilan shu yerda xabar olasiz.`,
            {
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [[{ text: lang === 'pt' ? '❌ Fechar ajuda' : '❌ Yordamni yopish', callback_data: 'support_close' }]]
              }
            }
          );
          return;
        }

        // AI-Assisted Match Score Submission Flow (strict 3 rules enforced deterministically!)
        const inPendingScore = Boolean(
          sSess.pendingScoreFlow &&
          Date.now() - (sSess.pendingScoreFlow.updatedAt || 0) < 20 * 60 * 1000
        );
        if (!inPendingScore && sSess.pendingScoreFlow) {
          sSess.pendingScoreFlow = null;
        }

        if (detectScoreSubmissionIntent(text, inPendingScore)) {
          autoLinkParticipantByUsername(ctx.from);
          const evalRes = evaluateAiMatchSubmission(fromId, {
            rawText: text,
            lang,
            screenshotUrl: sSess.pendingScreenshotUrl || null
          });
          sSess.lastUserMessage = text;
          sSess.lastAiSummary = `Natija kiritish (${evalRes.code}): ${text.slice(0, 120)}`;
          supportSessions.set(fromId, sSess);
          await sendAiScoreEvaluation(ctx, sSess, evalRes, lang);
          return;
        }

        // Ask Support AI (with 20/day limit)
        ctx.sendChatAction('typing').catch(() => {});
        const aiRes = await askSupportAi(fromId, text, ctx.from);
        sSess.lastUserMessage = text;
        sSess.lastAiSummary = aiRes.summary || text.slice(0, 180);
        sSess.escalatedTicketId = null;

        let replyBody = formatSafeTelegramHtml(aiRes.reply);
        if (!aiRes.limitReached) {
          const quotaNote = lang === 'pt'
            ? `\n\n<i>Uso diário de IA: ${aiRes.used}/${aiRes.limit}</i>`
            : `\n\n<i>Bugungi AI savollar: ${aiRes.used}/${aiRes.limit}</i>`;
          replyBody += quotaNote;
        }

        // Auto-escalate if AI flagged ESCALATE: true
        if (aiRes.escalate) {
          const ticket = await escalateToLiveAdmins(ctx, {
            user: ctx.from,
            userMessage: text,
            aiSummary: aiRes.summary || text.slice(0, 180)
          });
          sSess.escalatedTicketId = ticket.id;
          replyBody += lang === 'pt'
            ? `\n\n🚨 <b>Notificamos o Admin ao vivo (#${ticket.id}).</b> Aguarde a resposta aqui mesmo.`
            : `\n\n🚨 <b>Jonli admin xabardor qilindi (#${ticket.id}).</b> Tez orada shu yerda javob olasiz.`;
        }

        supportSessions.set(fromId, sSess);
        try {
          await ctx.reply(replyBody, {
            parse_mode: 'HTML',
            reply_markup: getSupportReplyMarkup(lang)
          });
        } catch (htmlErr) {
          // Graceful plain-text fallback if Telegram ever rejects HTML formatting
          const plainFallback = replyBody.replace(/<[^>]+>/g, '');
          await ctx.reply(plainFallback, {
            reply_markup: getSupportReplyMarkup(lang)
          });
        }
        return;
      }
    } catch (err) {
      console.error('Bot message middleware xatoligi:', err.message);
      if (typeof db.logSystemError === 'function') {
        db.logSystemError('bot', 'message_middleware', err.message, err.stack || '');
      }
    }
    return typeof next === 'function' ? next() : undefined;
  });

  // Also support sending a video directly with caption "/set_guide_video" (Admin-only)
  bot.on('video', async (ctx, next) => {
    try {
      const caption = String(ctx.message?.caption || '').trim();
      if (!/^\/set_guide_video(\s|@|$)/i.test(caption)) {
        return typeof next === 'function' ? next() : undefined;
      }
      if (!isBotAdmin(ctx.from?.id)) {
        return ctx.reply('⛔ Ushbu buyruq faqat liga adminlari uchun ruxsat etilgan.');
      }
      const newFileId = ctx.message?.video?.file_id;
      if (newFileId) {
        saveGuideVideoFileId(newFileId, 'set_guide_video');
        await ctx.reply(
          '✅ <b>Qo‘llanma videosi muvaffaqiyatli yangilandi!</b>\n\nEndi barcha foydalanuvchilar "Qoidalar va yo‘riqnoma" tugmasini bosganda yangi video yuboriladi.',
          { parse_mode: 'HTML' }
        );
      }
    } catch (err) {
      console.error('video /set_guide_video xatoligi:', err.message);
    }
  });

  // /qoidalar and /rules commands
  bot.command(['qoidalar', 'rules'], async (ctx) => {
    await sendRulesAndGuide(ctx);
  });

  // Callback query: rules_and_guide (and legacy view_rules for older /start messages)
  bot.action(['rules_and_guide', 'view_rules'], async (ctx) => {
    await ctx.answerCbQuery().catch(() => { });
    await sendRulesAndGuide(ctx);
  });

  // Callback query: confirm_match_<id>
  bot.action(/^confirm_match_(\d+)$/, async (ctx) => {
    try {
      const matchId = parseInt(ctx.match[1], 10);
      const telegramId = String(ctx.from.id);

      const match = db.prepare(`
        SELECT 
          m.*,
          h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
          a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg,
          l.code as league_code, l.name as league_name
        FROM matches m
        JOIN leagues l ON m.league_id = l.id
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.id = ?
      `).get(matchId);

      if (!match) {
        return ctx.answerCbQuery('❌ Uchrashuv topilmadi.', { show_alert: true });
      }

      const isHome = match.home_tg === telegramId;
      const isAway = match.away_tg === telegramId;

      if (!isHome && !isAway) {
        return ctx.answerCbQuery('⛔ Siz ushbu uchrashuv ishtirokchisi emassiz.', { show_alert: true });
      }

      if (match.status === 'finished') {
        return ctx.answerCbQuery('✅ Ushbu uchrashuv natijasi allaqachon tasdiqlangan.', { show_alert: true });
      }

      let newHomeConfirmed = match.home_confirmed || 0;
      let newAwayConfirmed = match.away_confirmed || 0;

      if (isHome) newHomeConfirmed = 1;
      if (isAway) newAwayConfirmed = 1;

      const bothConfirmed = (newHomeConfirmed === 1 && newAwayConfirmed === 1);

      if (bothConfirmed) {
        // Both confirmed! Mark finished and update standings
        db.prepare(`
          UPDATE matches
          SET status = 'finished',
              home_confirmed = 1,
              away_confirmed = 1,
              dispute_reason = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(matchId);

        try {
          const { settlePredictions } = require('./routes/results');
          if (typeof settlePredictions === 'function') {
            settlePredictions(matchId, match.home_score, match.away_score);
          }
        } catch (e) { }

        const { notifyResultConfirmed } = require('./services/botNotifier');
        const scoreText = `${match.home_score} : ${match.away_score}`;
        const homeClubLabel = match.home_club || match.home_name;
        const awayClubLabel = match.away_club || match.away_name;
        await notifyResultConfirmed(match.home_tg, match.away_tg, homeClubLabel, awayClubLabel, scoreText);

        const { broadcast, broadcastMatchEvent } = require('./services/websocket');
        broadcastMatchEvent(matchId, {
          status: 'finished',
          home_score: match.home_score,
          away_score: match.away_score,
          home_confirmed: 1,
          away_confirmed: 1
        });
        broadcast({ type: 'standings_updated', leagueId: match.league_id });

        const { checkAndAdvanceRound } = require('./services/roundManager');
        checkAndAdvanceRound(match.league_id);
        scheduleNeonSync('bot_confirm_match');

        const clickLang = getUserLang(db, telegramId);
        await ctx.answerCbQuery(t(clickLang, 'bot.matchConfirmCbOk'), { show_alert: true });
        await ctx.editMessageCaption(
          t(clickLang, 'bot.scoreConfirmed', {
            home: escapeHtml(homeClubLabel),
            score: escapeHtml(scoreText),
            away: escapeHtml(awayClubLabel)
          }),
          {
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [createAppButton(t(clickLang, 'bot.openAppBtn'), `${config.miniAppUrl}?view=standings`)]
              ]
            }
          }
        ).catch(() => { });
      } else {
        // Only one player confirmed, waiting for the opponent
        db.prepare(`
          UPDATE matches
          SET status = 'submitted',
              home_confirmed = ?,
              away_confirmed = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(newHomeConfirmed, newAwayConfirmed, matchId);

        const { broadcastMatchEvent } = require('./services/websocket');
        broadcastMatchEvent(matchId, {
          status: 'submitted',
          home_score: match.home_score,
          away_score: match.away_score,
          home_confirmed: newHomeConfirmed,
          away_confirmed: newAwayConfirmed
        });
        scheduleNeonSync('bot_partial_confirm_match');

        const pendingPlayerName = newHomeConfirmed === 0 ? match.home_name : match.away_name;
        await ctx.answerCbQuery(`✅ Siz tasdiqladingiz! ${pendingPlayerName} tasdig‘i kutilmoqda.`, { show_alert: true });
        await ctx.editMessageCaption(
          `⏳ <b>Siz natijani tasdiqladingiz!</b>\n\n` +
          `Uchrashuv: <b>${match.home_name}</b> vs <b>${match.away_name}</b>\n` +
          `Hisob: <b>${match.home_score} - ${match.away_score}</b>\n\n` +
          `⚠️ Ikkinchi o‘yinchi (<b>${pendingPlayerName}</b>) tasdiqlashi kutilmoqda. Jadval ikkala o‘yinchi ham tasdiqlagach yangilanadi.`,
          {
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [createAppButton('📱 Mini App’da ko‘rish', `${config.miniAppUrl}?match_id=${match.id}&view=matches`)]
              ]
            }
          }
        ).catch(() => { });
      }
    } catch (err) {
      console.error('confirm_match xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => { });
    }
  });

  // Callback query: dispute_match_<id>
  bot.action(/^dispute_match_(\d+)$/, async (ctx) => {
    try {
      const matchId = parseInt(ctx.match[1], 10);
      const telegramId = String(ctx.from.id);

      const match = db.prepare(`
        SELECT 
          m.*,
          h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg,
          a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg,
          l.code as league_code, l.name as league_name
        FROM matches m
        JOIN leagues l ON m.league_id = l.id
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.id = ?
      `).get(matchId);

      if (!match) {
        return ctx.answerCbQuery('❌ Uchrashuv topilmadi.', { show_alert: true });
      }

      const isHome = match.home_tg === telegramId;
      const isAway = match.away_tg === telegramId;

      if (!isHome && !isAway) {
        return ctx.answerCbQuery('⛔ Siz ushbu uchrashuv ishtirokchisi emassiz.', { show_alert: true });
      }

      const disputerClub = isHome ? (match.home_club || match.home_name) : (match.away_club || match.away_name);
      const disputeReason = `${disputerClub} Telegram bot orqali natijani rad etdi.`;

      db.prepare(`
        UPDATE matches
        SET status = 'disputed',
            dispute_reason = ?,
            home_confirmed = 0,
            away_confirmed = 0,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(disputeReason, matchId);

      const { broadcastMatchEvent } = require('./services/websocket');
      broadcastMatchEvent(matchId, {
        status: 'disputed',
        reason: disputeReason
      });
      scheduleNeonSync('bot_dispute_match');

      const { notifyMatchDisputed, formatClubWithUserHtml, getLeagueDisplayName } = require('./services/notificationsService');
      await notifyMatchDisputed(match, isHome, disputeReason);

      const leagueLabel = getLeagueDisplayName({ code: match.league_code, name: match.league_name });
      const homeTag = formatClubWithUserHtml({ clubName: match.home_club || match.home_name, username: match.home_username, firstName: match.home_first_name, playerName: match.home_name, telegramId: match.home_tg });
      const awayTag = formatClubWithUserHtml({ clubName: match.away_club || match.away_name, username: match.away_username, firstName: match.away_first_name, playerName: match.away_name, telegramId: match.away_tg });
      const disputerTag = isHome ? homeTag : awayTag;
      const scoreDisplay = (match.home_score !== null && match.away_score !== null) ? `${match.home_score} : ${match.away_score}` : '— : —';

      const clickLang = getUserLang(db, telegramId);
      await ctx.answerCbQuery(t(clickLang, 'bot.matchDisputeCbOk'), { show_alert: true });
      await ctx.editMessageCaption(
        t(clickLang, 'bot.scoreDisputed', {
          league: escapeHtml(leagueLabel),
          round: match.round,
          home: homeTag,
          away: awayTag,
          score: escapeHtml(scoreDisplay),
          disputer: disputerTag,
          reasonLine: ''
        }),
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [createAppButton(t(clickLang, 'bot.openAppBtn'), `${config.miniAppUrl}?match_id=${match.id}&view=matches`)]
            ]
          }
        }
      ).catch(() => { });
    } catch (err) {
      console.error('dispute_match xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => { });
    }
  });

  // Callback query: match_time_accept:<matchId> (1-click accept proposed match start time directly in Telegram)
  bot.action(/^match_time_accept:(\d+)$/, async (ctx) => {
    try {
      const matchId = parseInt(ctx.match[1], 10);
      const clickerTgId = String(ctx.from?.id || '').trim();

      const match = db.prepare(`
        SELECT
          m.*,
          l.code as league_code, l.name as league_name,
          h.player_name as home_name, h.first_name as home_first_name, h.username as home_username, h.club_name as home_club, h.telegram_id as home_tg, h.status as home_status,
          a.player_name as away_name, a.first_name as away_first_name, a.username as away_username, a.club_name as away_club, a.telegram_id as away_tg, a.status as away_status
        FROM matches m
        JOIN leagues l ON m.league_id = l.id
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.id = ?
      `).get(matchId);

      const clickLang = getUserLang(db, clickerTgId);
      if (!match) {
        return ctx.answerCbQuery(t(clickLang, 'bot.timeNotFoundCb'), { show_alert: true });
      }
      if (match.status !== 'scheduled') {
        return ctx.answerCbQuery(t(clickLang, 'bot.timeNotScheduledCb'), { show_alert: true });
      }
      if (!match.proposed_time || !match.proposed_by_participant_id) {
        return ctx.answerCbQuery(t(clickLang, 'bot.timeNoProposalCb'), { show_alert: true });
      }

      const isHome = String(match.home_tg) === clickerTgId && match.home_status === 'active';
      const isAway = String(match.away_tg) === clickerTgId && match.away_status === 'active';
      if (!isHome && !isAway) {
        return ctx.answerCbQuery(t(clickLang, 'bot.timeOnlyPlayersCb'), { show_alert: true });
      }

      const myParticipantId = isHome ? match.home_participant_id : match.away_participant_id;
      if (Number(match.proposed_by_participant_id) === Number(myParticipantId)) {
        return ctx.answerCbQuery(t(clickLang, 'bot.timeOwnProposalCb'), { show_alert: true });
      }

      const formatSlot = (langCode) => match.proposed_time === 'now'
        ? (langCode === 'pt' ? 'Agora' : 'Hozir')
        : String(match.proposed_time);
      const clickTimeLabel = formatSlot(clickLang);

      db.prepare(`
        UPDATE matches
        SET agreed_time = proposed_time,
            agreed_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(matchId);

      scheduleNeonSync('bot_match_time_accepted');

      const { broadcast, broadcastMatchEvent } = require('./services/websocket');
      broadcast({ type: 'match_event', leagueId: match.league_id, matchId, reason: 'time_confirmed' });
      if (typeof broadcastMatchEvent === 'function') {
        broadcastMatchEvent(matchId, {
          status: match.status,
          proposed_time: match.proposed_time,
          proposed_by_participant_id: match.proposed_by_participant_id,
          agreed_time: match.proposed_time,
          agreed_at: new Date().toISOString()
        });
      }

      const { formatClubWithUserHtml } = require('./services/notificationsService');
      const leagueCodeUpper = (match.league_code || 'A').toUpperCase();
      const formatLeagueFor = (langCode) => langCode === 'pt' ? `Liga ${leagueCodeUpper}` : `${leagueCodeUpper} Liga`;
      const homeTag = formatClubWithUserHtml({ clubName: match.home_club || match.home_name, username: match.home_username, firstName: match.home_first_name, playerName: match.home_name, telegramId: match.home_tg });
      const awayTag = formatClubWithUserHtml({ clubName: match.away_club || match.away_name, username: match.away_username, firstName: match.away_first_name, playerName: match.away_name, telegramId: match.away_tg });

      await ctx.answerCbQuery(t(clickLang, 'bot.timeConfirmedCb', { time: clickTimeLabel })).catch(() => {});

      const updatedMsgText = t(clickLang, 'bot.timeAgreed', {
        time: escapeHtml(clickTimeLabel),
        league: escapeHtml(formatLeagueFor(clickLang)),
        round: match.round,
        home: homeTag,
        away: awayTag
      });
      const appBtnMarkup = {
        inline_keyboard: [[createAppButton(t(clickLang, 'bot.openMatchBtn'), `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]]
      };

      await ctx.editMessageText(updatedMsgText, {
        parse_mode: 'HTML',
        reply_markup: appBtnMarkup
      }).catch(() => {});

      // Notify proposer that opponent accepted (in proposer's preferred language)
      const proposerTg = Number(match.proposed_by_participant_id) === Number(match.home_participant_id)
        ? String(match.home_tg || '').trim()
        : String(match.away_tg || '').trim();
      if (/^\d+$/.test(proposerTg) && proposerTg !== clickerTgId) {
        const proposerLang = getUserLang(db, proposerTg);
        const propTimeLabel = formatSlot(proposerLang);
        const { sendTelegramNotification } = require('./services/botNotifier');
        sendTelegramNotification(
          proposerTg,
          t(proposerLang, 'bot.timeAgreed', {
            time: escapeHtml(propTimeLabel),
            league: escapeHtml(formatLeagueFor(proposerLang)),
            round: match.round,
            home: homeTag,
            away: awayTag
          }),
          {
            inline_keyboard: [[createAppButton(t(proposerLang, 'bot.openMatchBtn'), `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]]
          }
        ).catch(() => {});
      }
    } catch (err) {
      console.error('match_time_accept callback xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => {});
    }
  });

  // Callback query: approve_payment_<id> (Admin-only)
  bot.action(/^approve_payment_(\d+)$/, async (ctx) => {
    try {
      const adminTgId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminTgId)) {
        return ctx.answerCbQuery('⛔ Faqat tasdiqlangan adminlar to‘lovni tasdiqlay oladi.', { show_alert: true });
      }

      const paymentId = parseInt(ctx.match[1], 10);
      const result = await approvePaymentRequest(paymentId);

      if (!result.success) {
        return ctx.answerCbQuery(`❌ ${result.message}`, { show_alert: true });
      }
      scheduleNeonSync('bot_approve_payment');

      const p = result.payment;
      const amountText = formatCurrencyAmount(p.amount, p.currency);
      const statusNote = result.assignedStatus === 'waitlist'
        ? 'Kutish ro‘yxatiga qo‘shildi'
        : 'Asosiy tarkibga qo‘shildi';

      await ctx.answerCbQuery(`✅ ${result.message}`, { show_alert: true }).catch(() => { });
      await ctx.editMessageCaption(
        `✅ <b>TO‘LOV TASDIQLANDI (#${p.id})</b>\n\n` +
        `👤 Nickname: <b>${escapeHtml(result.participant?.player_name || p.nickname)}</b>\n` +
        `💰 Summa: <b>${amountText}</b>\n` +
        `📌 Holat: <b>${statusNote}</b>\n` +
        `👮 Admin tomonidan tasdiqlandi.`,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [createAppButton('⚙️ Admin panel', buildMiniAppUrl({ tab: 'admin' }))]
            ]
          }
        }
      ).catch(() => { });
    } catch (err) {
      console.error('approve_payment callback xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => { });
    }
  });

  // Callback query: reject_payment_<id> (Admin-only)
  bot.action(/^reject_payment_(\d+)$/, async (ctx) => {
    try {
      const adminTgId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminTgId)) {
        return ctx.answerCbQuery('⛔ Faqat tasdiqlangan adminlar to‘lovni rad eta oladi.', { show_alert: true });
      }

      const paymentId = parseInt(ctx.match[1], 10);
      const result = await rejectPaymentRequest(
        paymentId,
        "To'lov cheki tasdiqlanmadi. Iltimos, aniq chek skrinshotini qayta yuboring."
      );

      if (!result.success) {
        return ctx.answerCbQuery(`❌ ${result.message}`, { show_alert: true });
      }
      scheduleNeonSync('bot_approve_payment');

      const p = result.payment;
      const amountText = formatCurrencyAmount(p.amount, p.currency);

      await ctx.answerCbQuery(`❌ ${result.message}`, { show_alert: true }).catch(() => { });
      await ctx.editMessageCaption(
        `❌ <b>TO‘LOV RAD ETILDI (#${p.id})</b>\n\n` +
        `👤 Nickname: <b>${escapeHtml(p.nickname)}</b>\n` +
        `💰 Summa: <b>${amountText}</b>\n` +
        `📝 Sabab: ${escapeHtml(p.reject_reason || '')}`,
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [
              [createAppButton('⚙️ Admin panel', buildMiniAppUrl({ tab: 'admin' }))]
            ]
          }
        }
      ).catch(() => { });
    } catch (err) {
      console.error('reject_payment callback xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => { });
    }
  });

  // Listen to photo uploads sent directly to the bot
  bot.on('photo', async (ctx) => {
    const telegramId = String(ctx.from.id);

    // If user is inside Support AI mode and uploads a match screenshot (with or without score caption),
    // archive it via telegramMedia and attach it to the AI score submission flow!
    if (ctx.chat?.type === 'private' && supportSessions.has(telegramId)) {
      const sSess = supportSessions.get(telegramId);
      const lang = getUserLang(db, telegramId);
      const caption = String(ctx.message?.caption || '').trim();

      try {
        autoLinkParticipantByUsername(ctx.from);
        const photos = ctx.message.photo || [];
        const highestPhoto = photos[photos.length - 1];
        const fileLink = await ctx.telegram.getFileLink(highestPhoto.file_id);

        if (!fs.existsSync(config.uploadDir)) {
          fs.mkdirSync(config.uploadDir, { recursive: true });
        }
        const fileName = `ai_support_${telegramId}_${Date.now()}.jpg`;
        const localFilePath = path.join(config.uploadDir, fileName);

        await new Promise((resolve, reject) => {
          const fileStream = fs.createWriteStream(localFilePath);
          https.get(fileLink.href, (response) => {
            response.pipe(fileStream);
            fileStream.on('finish', () => { fileStream.close(); resolve(); });
          }).on('error', reject);
        });

        const archived = await archiveMediaToTelegram(localFilePath, {
          type: 'photo',
          caption: `📸 <b>AI Support Skrinshot</b>\n👤 ${escapeHtml(ctx.from?.first_name || telegramId)}${caption ? `\n💬 ${escapeHtml(caption)}` : ''}`,
          fallbackUrl: `/uploads/${fileName}`
        });

        sSess.pendingScreenshotUrl = archived.url;
        sSess.updatedAt = Date.now();

        const evalRes = evaluateAiMatchSubmission(telegramId, {
          rawText: caption,
          lang,
          screenshotUrl: archived.url
        });
        supportSessions.set(telegramId, sSess);
        await sendAiScoreEvaluation(ctx, sSess, evalRes, lang);
        return;
      } catch (photoErr) {
        console.error('Support mode skrinshot yuklash xatosi:', photoErr.message);
        if (typeof db.logSystemError === 'function') {
          db.logSystemError('bot', 'support_photo_upload', photoErr.message, photoErr.stack || '');
        }
        await ctx.reply(
          lang === 'pt'
            ? '❌ Erro ao processar o print. Tente enviar novamente ou informe o placar por texto.'
            : "❌ Skrinshotni qayta ishlashda xatolik yuz berdi. Qayta yuboring yoki hisobni matn bilan yozing.",
          { reply_markup: getSupportReplyMarkup(lang) }
        );
        return;
      }
    }

    const participant = db.prepare("SELECT * FROM participants WHERE telegram_id = ? AND status = 'active' LIMIT 1").get(telegramId);

    if (!participant) {
      return ctx.reply("Skrinshot yuklash uchun avval turnirda ro'yxatdan o'tishingiz kerak.", {
        reply_markup: {
          inline_keyboard: [[createAppButton('📝 Turnirga kirish', config.miniAppUrl)]]
        }
      });
    }

    // Check for a pending match for this participant
    const pendingMatch = db.prepare(`
      SELECT m.*, 
        h.player_name as home_name, h.club_name as home_club,
        a.player_name as away_name, a.club_name as away_club
      FROM matches m
      JOIN participants h ON m.home_participant_id = h.id
      JOIN participants a ON m.away_participant_id = a.id
      WHERE (m.home_participant_id = ? OR m.away_participant_id = ?)
        AND m.status IN ('scheduled', 'live', 'submitted', 'disputed')
      ORDER BY m.round ASC, m.id ASC
      LIMIT 1
    `).get(participant.id, participant.id);

    if (!pendingMatch) {
      return ctx.reply("Sizda hozirda natija kiritish kutilayotgan faol uchrashuv topilmadi.");
    }

    const waitMsg = await ctx.reply("📸 Skrinshot qabul qilindi. AI/OCR orqali natija va statistika tahlil qilinmoqda...");

    try {
      const photos = ctx.message.photo;
      const highestPhoto = photos[photos.length - 1];
      const fileLink = await ctx.telegram.getFileLink(highestPhoto.file_id);

      const uploadDir = path.join(__dirname, '..', config.uploadDir);
      if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
      }

      const fileName = `screenshot_${Date.now()}_${highestPhoto.file_id.substring(0, 8)}.jpg`;
      const localFilePath = path.join(uploadDir, fileName);

      // Download file
      const fileStream = fs.createWriteStream(localFilePath);
      await new Promise((resolve, reject) => {
        https.get(fileLink.href, (response) => {
          response.pipe(fileStream);
          fileStream.on('finish', () => {
            fileStream.close();
            resolve();
          });
        }).on('error', reject);
      });

      // Analyze screenshot
      const analysis = await analyzeMatchScreenshot(localFilePath, {
        homePlayer: pendingMatch.home_name,
        awayPlayer: pendingMatch.away_name,
        homeClub: pendingMatch.home_club,
        awayClub: pendingMatch.away_club
      });

      const extracted = analysis.extracted || {};
      let replyText = `📊 <b>Skrinshot tahlili yakunlandi!</b>\n\n`;
      replyText += `Uchrashuv: <b>${pendingMatch.home_name}</b> vs <b>${pendingMatch.away_name}</b>\n`;

      if (extracted.homeScore !== null && extracted.awayScore !== null) {
        replyText += `Aniqlangan hisob: <b>${extracted.homeScore} - ${extracted.awayScore}</b>\n`;
      } else {
        replyText += `⚠️ <i>Hisob aniq o'qilmadi, qo'lda tasdiqlash kerak.</i>\n`;
      }

      if (analysis.aiSummary) {
        replyText += `\n💬 <b>AI xulosasi:</b> ${analysis.aiSummary}\n`;
      }

      replyText += `\nNatijani tekshirish, raqibga yuborish va yakuniy tasdiqlash uchun Mini App'ga o'ting:`;

      await ctx.telegram.deleteMessage(ctx.chat.id, waitMsg.message_id).catch(() => { });
      await ctx.reply(replyText, {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              createAppButton('✅ Natijani tasdiqlash uchun ochish', `${config.miniAppUrl}?match_id=${pendingMatch.id}&view=matches`)
            ]
          ]
        }
      });
    } catch (err) {
      console.error('Bot skrinshot tahlil xatosi:', err);
      await ctx.reply("❌ Skrinshotni yuklashda xatolik yuz berdi. Iltimos, Mini App orqali to'g'ridan-to'g'ri yuklang.", {
        reply_markup: {
          inline_keyboard: [[createAppButton('📱 Mini App’ni ochish', config.miniAppUrl)]]
        }
      });
    }
  });

  // Connect and launch bot with 409 Conflict retry for Render zero-downtime deploy overlap
  bot.telegram.getMe().then((me) => {
    bot.botInfo = me;
    console.log(`🤖 Telegram Bot muvaffaqiyatli ishga tushdi: @${me.username} (${me.first_name})`);
  }).catch((err) => {
    console.error('Telegram getMe xatoligi:', err.message);
  });

  const launchWithRetry = async (attempt = 1) => {
    try {
      await bot.launch({ dropPendingUpdates: false });
    } catch (err) {
      const msg = err?.message || String(err);
      console.error(`Telegram bot ishga tushirishda xatolik (urinish #${attempt}):`, msg);
      if (msg.includes('409') && attempt < 8) {
        const delayMs = Math.min(5000 * attempt, 20000);
        console.warn(`⏳ [Telegram Bot] 409 Conflict aniqlandi (oldingi container o'chmoqda). ${delayMs / 1000}s dan so'ng qayta ulaniladi...`);
        setTimeout(() => launchWithRetry(attempt + 1), delayMs);
      }
    }
  };
  launchWithRetry();

  // Enable graceful stop
  process.once('SIGINT', () => { try { bot && bot.stop('SIGINT'); } catch (e) { } });
  process.once('SIGTERM', () => { try { bot && bot.stop('SIGTERM'); } catch (e) { } });

  return bot;
}

module.exports = {
  initBot,
  getBot: () => bot,
  isBotAdmin,
  buildMiniAppUrl,
  getCachedGuideVideoFileId,
  saveGuideVideoFileId,
  sendRulesAndGuide,
  GUIDE_VIDEO_PATH,
  GUIDE_VIDEO_CAPTION
};
