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
const { listVacantSlots, vacateLeagueSlot, claimVacantSlot, replaceLeagueSlot } = require('./services/slotService');
const { findUserParticipant } = require('./services/leagueHelper');
const { updateTrustScore } = require('./services/aiAnalyticsService');
const {
  interviewSessions,
  publishChannelDraft,
  cancelChannelDraft,
  maybeRequestPostMatchInterview,
  handleInterviewResponse
} = require('./services/aiMediaService');
const {
  buildMatchmakerKeyboard,
  recordMatchmakerVote,
  sendMatchmakerInvites
} = require('./services/matchmakerService');
const {
  inspectGroupMessage,
  recordGroupWarning
} = require('./services/groupModeratorService');
const {
  broadcastSessions,
  getTargetLabel,
  getBroadcastRecipients,
  getAudienceCounts,
  executeBroadcast
} = require('./services/broadcastService');
const {
  DAILY_LIMIT: SUPPORT_DAILY_LIMIT,
  parsePesCommand,
  parseGroupAiTrigger,
  getDailyUsage: getSupportUsage,
  formatSafeTelegramHtml,
  detectScoreSubmissionIntent,
  evaluateAiMatchSubmission,
  commitAiMatchSubmission,
  detectLanguageFromText,
  translateTextWithGemini,
  isOffTopicOrSpamMessage,
  isGenuineLeagueIssue,
  askSupportAi,
  executeSupportAiAction,
  clearHistory: clearSupportHistory,
  createSupportTicket,
  attachTicketAdminMessages,
  findTicketByAdminReply,
  markTicketAnswered
} = require('./services/supportAiService');
const { handleLearningReportAdminReply } = require('./services/aiLearningService');
const {
  isAdminInternalTicketCommand,
  detectAdminBossIntent,
  planAdminBossAction,
  askAdminBossAi,
  executeAdminBossAction,
  cancelPendingAction
} = require('./services/adminAiService');
const path = require('path');
const fs = require('fs');
const https = require('https');

let bot = null;
const supportSessions = new Map();
const groupPesCooldowns = new Map();
const GROUP_PES_COOLDOWN_MS = 15 * 1000;

const GUIDE_VIDEO_PATH = path.join(__dirname, '..', 'public', 'assets', 'efootball_superliga_qollanma.mp4');
const GUIDE_VIDEO_CAPTION = "EFOOTBALL SUPERLIGA — botdan foydalanish bo'yicha 1 daqiqalik video qo'llanma. Videoni ko'rib, quyidagi rasmiy qoidalar bilan tanishing.";

function pickLang(lang, uz, en, pt) {
  if (lang === 'pt') return pt;
  if (lang === 'en') return en;
  return uz;
}

function downloadUrlToBuffer(urlStr, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const req = https.get(urlStr, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return downloadUrlToBuffer(res.headers.location, maxBytes).then(resolve, reject);
      }
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy(new Error('Image exceeds max size'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.setTimeout(12000, () => req.destroy(new Error('Image download timeout')));
    req.on('error', reject);
  });
}

async function downloadTelegramPhotoBase64(telegram, photoArray) {
  if (!Array.isArray(photoArray) || photoArray.length === 0) return null;
  const highestPhoto = photoArray[photoArray.length - 1];
  if (!highestPhoto || !highestPhoto.file_id) return null;
  const fileLink = await telegram.getFileLink(highestPhoto.file_id);
  const buffer = await downloadUrlToBuffer(fileLink.href);
  return {
    fileId: highestPhoto.file_id,
    buffer,
    base64: buffer.toString('base64'),
    mimeType: 'image/jpeg'
  };
}

const MAX_SUPPORT_VOICE_SECONDS = 60;

async function downloadTelegramVoiceBase64(telegram, voiceObj) {
  if (!voiceObj || !voiceObj.file_id) return null;
  const duration = Number(voiceObj.duration || 0);
  if (duration > MAX_SUPPORT_VOICE_SECONDS) {
    const err = new Error('VOICE_TOO_LONG');
    err.code = 'VOICE_TOO_LONG';
    err.duration = duration;
    throw err;
  }
  const fileLink = await telegram.getFileLink(voiceObj.file_id);
  const buffer = await downloadUrlToBuffer(fileLink.href, 6 * 1024 * 1024);
  return {
    fileId: voiceObj.file_id,
    duration,
    buffer,
    base64: buffer.toString('base64'),
    mimeType: String(voiceObj.mime_type || 'audio/ogg').trim() || 'audio/ogg'
  };
}

function createChatAppButton(ctx, text, url) {
  return createAppButton(text, url, { chatType: ctx?.chat?.type || 'private' });
}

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
        [createChatAppButton(ctx, t(lang, 'bot.openAppBtn'), config.miniAppUrl)]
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

  // Helper: Send Language Chooser (UZ / EN / PT-BR)
  async function sendLanguagePicker(ctx) {
    await ctx.reply(t('uz', 'bot.chooseLanguage'), {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: "🇺🇿 O'zbekcha", callback_data: 'set_lang_uz' },
            { text: '🇬🇧 English', callback_data: 'set_lang_en' }
          ],
          [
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
    const firstName = escapeHtml(user?.first_name || pickLang(lang, "do'stim", 'player', 'jogador'));

    if (ctx.chat?.type === 'private' && miniAppUrl && miniAppUrl.startsWith('https://')) {
      ctx.setChatMenuButton({
        type: 'web_app',
        text: t(lang, 'bot.openAppBtn'),
        web_app: { url: miniAppUrl }
      }).catch(() => {});
    }

    const inlineKeyboard = [
      [createChatAppButton(ctx, t(lang, 'bot.openAppBtn'), miniAppUrl)],
      [
        { text: t(lang, 'bot.rulesBtn'), callback_data: 'rules_and_guide' },
        { text: t(lang, 'bot.changeLangBtn'), callback_data: 'open_lang_picker' }
      ],
      [
        { text: t(lang, 'bot.supportBtn'), callback_data: 'support_start' },
        { text: pickLang(lang, '⏰ Vaqt kelishish', '⏰ Match Time', '⏰ Combinar hora'), callback_data: 'mm_start' }
      ]
    ];

    if (isAdmin && ctx.chat?.type === 'private') {
      inlineKeyboard.push([
        createChatAppButton(ctx, t(lang, 'bot.adminPanelBtn'), buildMiniAppUrl({ tab: 'admin' }))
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
            const clubTxt = escapeHtml(v.club_name || pickLang(lang, "Bo'sh o'rin", 'Open spot', 'Vaga aberta'));
            return pickLang(
              lang,
              `• <b>${escapeHtml(v.leagueCode)} Liga</b> — ${clubTxt} (${v.points} ochko · ${v.remainingMatches} ta o'yin qolgan)`,
              `• <b>League ${escapeHtml(v.leagueCode)}</b> — ${clubTxt} (${v.points} pts · ${v.remainingMatches} matches left)`,
              `• <b>Liga ${escapeHtml(v.leagueCode)}</b> — ${clubTxt} (${v.points} pts · ${v.remainingMatches} jogos restantes)`
            );
          }).join('\n');
          const header = pickLang(
            lang,
            `\n\n🔥 <b>Bo'shagan o'rinlar — darhol o'ynash mumkin (${vacant.length}):</b>\n`,
            `\n\n🔥 <b>Open slots — jump in right now (${vacant.length}):</b>\n`,
            `\n\n🔥 <b>Vagas abertas para jogar agora (${vacant.length}):</b>\n`
          );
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

    // Inside groups/supergroups, never send private onboarding or `web_app` buttons (prevents BUTTON_TYPE_INVALID)
    if (ctx.chat?.type && ctx.chat.type !== 'private') {
      const lang = getUserLang(db, user?.id);
      const botUser = bot?.botInfo?.username || 'Efootbal_League_bot';
      await ctx.reply(
        pickLang(
          lang,
          '⚽ <b>EFOOTBALL SUPERLIGA</b> botini shaxsiy chatda ochish uchun quyidagi tugmani bosing:',
          '⚽ Open the <b>EFOOTBALL SUPERLIGA</b> bot in private chat to participate:',
          '⚽ Abra o bot no chat privado para participar da <b>EFOOTBALL SUPERLIGA</b>:'
        ),
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: t(lang, 'bot.openAppBtn'), url: `https://t.me/${botUser}?start=open` }]]
          }
        }
      ).catch(() => {});
      return;
    }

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

  bot.action(/^set_lang_(uz|en|pt)$/, async (ctx) => {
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
        pickLang(
          uLang,
          "❌ Yordam rejimi yopildi. Asosiy menyuga qaytish uchun /start bosing.",
          '❌ Support chat closed. Send /start to return to the main menu.',
          '❌ Chat de ajuda encerrado. Use /start para voltar ao menu.'
        )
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

  // Helper: Support inline keyboard (localized UZ / EN / PT)
  function getSupportReplyMarkup(lang = 'uz') {
    return {
      inline_keyboard: [
        [
          {
            text: pickLang(lang, '👨‍💻 Jonli adminga yozish', '👨‍💻 Live Admin', '👨‍💻 Falar com Admin ao vivo'),
            callback_data: 'support_escalate'
          }
        ],
        [
          {
            text: pickLang(lang, '❌ Yordamni yopish', '❌ Close help', '❌ Fechar ajuda'),
            callback_data: 'support_close'
          }
        ]
      ]
    };
  }

  // Helper: Send AI Match Score Evaluation (Step 1 prompt / Step 2 confirmation buttons / Rule A-B rejection)
  async function sendAiScoreEvaluation(ctx, sSess, evalRes, lang = 'uz') {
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
              { text: pickLang(lang, '✅ Ha, kiritish', '✅ Yes, submit', '✅ Sim, registrar'), callback_data: evalRes.callbackYes },
              { text: pickLang(lang, '❌ Bekor qilish', '❌ Cancel', '❌ Cancelar'), callback_data: evalRes.callbackNo }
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
        sSess.awaitingScoreScreenshot = false;
        supportSessions.set(fromId, sSess);
      }

      await ctx.answerCbQuery(result.ok
        ? pickLang(lang, '✅ Natija kiritildi!', '✅ Result submitted!', '✅ Resultado registrado!')
        : pickLang(lang, '❌ Kiritib bo‘lmadi', '❌ Could not submit', '❌ Não foi possível registrar')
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
      const sSess = supportSessions.get(fromId);
      if (sSess) {
        sSess.pendingScoreFlow = null;
        sSess.pendingScreenshotUrl = null;
        sSess.awaitingScoreScreenshot = false;
        supportSessions.set(fromId, sSess);
      }
      await ctx.answerCbQuery(pickLang(lang, 'Bekor qilindi', 'Cancelled', 'Cancelado')).catch(() => {});
      const cancelMsg = pickLang(
        lang,
        '❌ <b>Natija kiritish bekor qilindi.</b>\n\nHisobni qaytadan yozishingiz yoki boshqa savol berishingiz mumkin.',
        '❌ <b>Score submission cancelled.</b>\n\nYou can enter another score or ask another question.',
        '❌ <b>Envio de resultado cancelado.</b>\n\nVocê pode escrever outro placar ou fazer outra pergunta.'
      );
      await ctx.editMessageText(cancelMsg, {
        parse_mode: 'HTML',
        reply_markup: getSupportReplyMarkup(lang)
      }).catch(() => ctx.reply(cancelMsg, { parse_mode: 'HTML', reply_markup: getSupportReplyMarkup(lang) }));
    } catch (err) {
      ctx.answerCbQuery('❌ Xatolik.', { show_alert: true }).catch(() => {});
    }
  });

  // Helper: Safe persistent logging of Player <-> AI chat history (`support_chat_logs`)
  function safeLogSupportChat({
    telegramId,
    username = '',
    playerName = '',
    role = 'user',
    messageType = 'text',
    text = '',
    translatedUz = '',
    mediaFileId = ''
  }) {
    try {
      const saved = db.logSupportChatMessage({
        telegramId,
        username,
        playerName,
        role,
        messageType,
        text,
        translatedUz,
        mediaFileId
      });
      if (saved) scheduleNeonSync('chat_log');
      return saved;
    } catch (e) {
      return null;
    }
  }

  async function sendMediaItemToAdminChat(ctx, mediaItem) {
    if (!mediaItem || !mediaItem.fileId) return false;
    const { type, fileId, caption } = mediaItem;
    const safeCap = String(caption || '').slice(0, 1020);
    try {
      if (type === 'photo') {
        await ctx.telegram.sendPhoto(ctx.chat.id, fileId, {
          caption: safeCap || undefined,
          parse_mode: 'HTML'
        });
      } else {
        await ctx.telegram.sendVoice(ctx.chat.id, fileId, {
          caption: safeCap || undefined,
          parse_mode: 'HTML'
        });
      }
      return true;
    } catch (mediaErr) {
      try {
        if (type === 'photo') {
          await ctx.telegram.sendPhoto(ctx.chat.id, fileId, { caption: safeCap.replace(/<[^>]+>/g, '').slice(0, 1020) });
        } else {
          await ctx.telegram.sendVoice(ctx.chat.id, fileId, { caption: safeCap.replace(/<[^>]+>/g, '').slice(0, 1020) });
        }
        return true;
      } catch (fallbackMediaErr) {
        await ctx.reply(
          `⚠️ Media faylni yuborishda xatolik: ${escapeHtml(fallbackMediaErr.message)}\n\n${safeCap}`,
          { parse_mode: 'HTML', disable_web_page_preview: true }
        ).catch(() => {});
        return false;
      }
    }
  }

  // Helper: Deliver an Admin Boss AI response (text, confirmation buttons, primary voice/photo, and extra chat media!)
  async function deliverAdminBossReply(ctx, bossRes) {
    if (!bossRes) return;
    if (bossRes.mediaToSend && bossRes.mediaToSend.fileId) {
      await sendMediaItemToAdminChat(ctx, {
        ...bossRes.mediaToSend,
        caption: bossRes.mediaToSend.caption || bossRes.htmlReply || ''
      });
      return;
    }

    const markup = bossRes.requiresConfirm && bossRes.pendingToken
      ? {
          inline_keyboard: [[
            { text: bossRes.confirmLabel || '✅ Tasdiqlash', callback_data: `boss_ok:${bossRes.pendingToken}` },
            { text: '❌ Bekor qilish', callback_data: `boss_no:${bossRes.pendingToken}` }
          ]]
        }
      : undefined;

    const replyHtml = String(bossRes.htmlReply || '✅ Tayyor.');
    try {
      await ctx.reply(replyHtml, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: markup
      });
    } catch (htmlErr) {
      await ctx.reply(replyHtml.replace(/<[^>]+>/g, ''), {
        disable_web_page_preview: true,
        reply_markup: markup
      }).catch(() => {});
    }

    // If chat history also contains voice/photo files, send each real media file right after the transcript!
    if (Array.isArray(bossRes.extraMediaToSend) && bossRes.extraMediaToSend.length > 0) {
      for (const item of bossRes.extraMediaToSend) {
        await sendMediaItemToAdminChat(ctx, item);
      }
    }
  }

  // Helper: Open Support AI mode (Admins go straight to Admin Boss AI — NEVER supportSessions!)
  async function openSupportMode(ctx) {
    const uid = String(ctx.from?.id || '');
    if (!uid) return;
    if (isBotAdmin(uid)) {
      await ctx.reply(
        `🛡️ <b>Admin Boss AI faol!</b>\n\n` +
        `Siz admin sifatida limitsiz ishlay olasiz — istalgan buyruq, ChL/Chellenj tahlili, oxirgi yozishmalar, murojaat ovoz/rasmlari yoki golos/skrinshotni to'g'ridan-to'g'ri shu chatga yuboring.\n\n` +
        `<i>Namuna: <code>ChL'ni analiz qil</code> • <code>Oxirgi yozishmalar</code> • <code>#13 ovozini tashlab ber</code></i>`,
        { parse_mode: 'HTML' }
      ).catch(() => {});
      return;
    }

    const lang = getUserLang(db, uid);
    const usage = getSupportUsage(uid);
    supportSessions.set(uid, {
      active: true,
      awaitingAdminMessage: false,
      awaitingScoreScreenshot: false,
      lastUserMessage: '',
      lastAiSummary: '',
      lastPhotoFileId: null,
      lastVoiceFileId: null,
      lastDetectedLang: lang,
      lastTranslatedUz: '',
      escalatedTicketId: null,
      updatedAt: Date.now()
    });

    const intro = pickLang(
      lang,
      `💬 <b>Yordam / AI Admin — EFOOTBALL SUPERLIGA</b>\n\n` +
        `Turnir qoidalari, o'yiningiz, dedlayn, bo'sh o'rinlar yoki VIP haqida savolingizni yozing — yoki vaziyat bo'yicha <b>skrinshot yuboring</b>, darhol aniq admin qarorini beraman.\n` +
        `📊 Bugungi limit: <b>${usage.count}/${usage.limit}</b>\n\n` +
        `<i>Nizo, 3:0 texnik natija, shikoyat yoki shaxsiy masala bo'lsa «👨‍💻 Jonli adminga yozish» tugmasini bosing.</i>`,
      `💬 <b>Help / AI Admin Judge — EFOOTBALL SUPERLIGA</b>\n\n` +
        `Ask any question about rules, your match, deadlines, open slots, or VIP — or <b>send a screenshot</b> for an immediate league admin ruling.\n` +
        `📊 Daily limit: <b>${usage.count}/${usage.limit}</b>\n\n` +
        `<i>For disputes, W.O. reviews, complaints, or direct help, tap «👨‍💻 Live Admin».</i>`,
      `💬 <b>Ajuda / Suporte AI — EFOOTBALL SUPERLIGA</b>\n\n` +
        `Escreva sua dúvida sobre o torneio, regras, partidas, prazos, vagas abertas ou VIP — ou <b>envie um print</b> para receber a decisão do admin na hora.\n` +
        `📊 Limite diário: <b>${usage.count}/${usage.limit}</b>\n\n` +
        `<i>Se for uma disputa, W.O., reclamação ou pedido direto, toque em «👨‍💻 Falar com Admin ao vivo».</i>`
    );

    await ctx.reply(intro, {
      parse_mode: 'HTML',
      reply_markup: getSupportReplyMarkup(lang)
    });
  }

  // Helper: Create ticket & alert ALL admins with Reply-to-answer support,
  // FULL voice/photo media forwarding (Section 4), and Uzbek auto-translation (Section 6)!
  async function escalateToLiveAdmins(ctx, {
    user,
    userMessage,
    aiSummary,
    photoFileId = null,
    voiceFileId = null,
    detectedLang = '',
    translatedUz = ''
  }) {
    const uid = String(user?.id || '');
    const participant = findUserParticipant(uid);
    let leagueCode = '';
    if (participant?.league_id) {
      const l = db.prepare('SELECT code FROM leagues WHERE id = ?').get(participant.league_id);
      leagueCode = l?.code || '';
    }

    const fallbackLang = getUserLang(db, uid);
    const resolvedLang = String(detectedLang || detectLanguageFromText(userMessage, fallbackLang) || 'uz').trim().toLowerCase().slice(0, 5);
    let resolvedTransUz = String(translatedUz || '').trim();
    if (!resolvedTransUz && resolvedLang !== 'uz' && userMessage && !/^\[/.test(String(userMessage).trim())) {
      try {
        const tr = await translateTextWithGemini(userMessage, 'uz', { sourceLang: resolvedLang, silent: true });
        if (tr && tr.didTranslate && tr.translated) {
          resolvedTransUz = tr.translated;
        }
      } catch (e) {}
    }

    const mediaFileId = String(voiceFileId || photoFileId || '').trim();
    const mediaType = voiceFileId ? 'voice' : (photoFileId ? 'photo' : '');

    const ticket = createSupportTicket({
      telegramId: uid,
      username: user?.username || participant?.username || null,
      playerName: participant?.player_name || user?.first_name || 'Foydalanuvchi',
      clubName: participant?.club_name || '',
      leagueCode,
      userMessage,
      aiSummary,
      mediaFileId,
      mediaType,
      detectedLang: resolvedLang,
      translatedUz: resolvedTransUz
    });

    const clubLabel = ticket.club_name ? escapeHtml(ticket.club_name) : escapeHtml(ticket.player_name || 'Foydalanuvchi');
    const userHandle = ticket.username
      ? `@${escapeHtml(ticket.username)}`
      : `<a href="tg://user?id=${escapeHtml(uid)}">${escapeHtml(ticket.player_name || uid)}</a>`;
    const leagueBadge = ticket.league_code ? ` [${escapeHtml(ticket.league_code)} Liga]` : '';
    const langBadge = resolvedLang && resolvedLang !== 'uz' ? ` 🌐 [${escapeHtml(resolvedLang.toUpperCase())}]` : '';
    const transSection = resolvedTransUz && resolvedTransUz.trim().toLowerCase() !== String(ticket.user_message || '').trim().toLowerCase()
      ? (mediaType === 'voice'
        ? `\n\n🎙️ <b>Ovozli xabar tarjimasi / matni (UZ):</b>\n${escapeHtml(resolvedTransUz)}`
        : `\n\n🇺🇿 <b>O‘zbekcha tarjima:</b>\n${escapeHtml(resolvedTransUz)}`)
      : '';
    const replyLangHint = resolvedLang && resolvedLang !== 'uz'
      ? ` (avtomatik <b>${escapeHtml(resolvedLang.toUpperCase())}</b> tiliga tarjima qilinadi)`
      : '';

    const adminAlert =
      `🚨 <b>Murojaat #${ticket.id}</b> | <b>${clubLabel}</b> (${userHandle})${leagueBadge}${langBadge}\n\n` +
      `🤖 <b>AI xulosasi:</b> ${escapeHtml(ticket.ai_summary || userMessage)}\n\n` +
      `💬 <b>Foydalanuvchi xabari:</b>\n${escapeHtml(ticket.user_message)}${transSection}\n\n` +
      `↩️ <i>Javob yuborish uchun aynan shu xabarga <b>Reply</b> qilib yozing${replyLangHint}.</i>`;

    const refs = [];
    for (const adminId of (config.adminId || [])) {
      if (!adminId) continue;
      try {
        if (photoFileId) {
          let sentPhotoWithFullAlert = false;
          if (adminAlert.length <= 1020) {
            try {
              const sentPhoto = await ctx.telegram.sendPhoto(adminId, photoFileId, {
                caption: adminAlert,
                parse_mode: 'HTML'
              });
              if (sentPhoto && sentPhoto.message_id) {
                refs.push({ chatId: String(adminId), messageId: sentPhoto.message_id });
                sentPhotoWithFullAlert = true;
              }
            } catch (photoFwdErr) {
              sentPhotoWithFullAlert = false;
            }
          }
          if (!sentPhotoWithFullAlert) {
            const sentMsg = await ctx.telegram.sendMessage(adminId, adminAlert, {
              parse_mode: 'HTML',
              disable_web_page_preview: true
            });
            if (sentMsg && sentMsg.message_id) {
              refs.push({ chatId: String(adminId), messageId: sentMsg.message_id });
            }
            try {
              const sentPhoto = await ctx.telegram.sendPhoto(adminId, photoFileId, {
                caption: `📸 Murojaat #${ticket.id} rasmi (${clubLabel})`,
                parse_mode: 'HTML'
              });
              if (sentPhoto && sentPhoto.message_id) {
                refs.push({ chatId: String(adminId), messageId: sentPhoto.message_id });
              }
            } catch (p2Err) {}
          }
        } else if (voiceFileId) {
          const sentMsg = await ctx.telegram.sendMessage(adminId, adminAlert, {
            parse_mode: 'HTML',
            disable_web_page_preview: true
          });
          if (sentMsg && sentMsg.message_id) {
            refs.push({ chatId: String(adminId), messageId: sentMsg.message_id });
          }
          try {
            const voiceCap = `🎙️ Murojaat #${ticket.id} ovozli xabari (${clubLabel})`;
            const sentVoice = await ctx.telegram.sendVoice(adminId, voiceFileId, {
              caption: voiceCap.slice(0, 1020),
              parse_mode: 'HTML'
            });
            if (sentVoice && sentVoice.message_id) {
              refs.push({ chatId: String(adminId), messageId: sentVoice.message_id });
            }
          } catch (voiceFwdErr) {
            console.warn(`⚠️ [Support] Admin ${adminId} ga ovozli xabar yuborib bo'lmadi:`, voiceFwdErr.message);
          }
        } else {
          const sent = await ctx.telegram.sendMessage(adminId, adminAlert, {
            parse_mode: 'HTML',
            disable_web_page_preview: true
          });
          if (sent && sent.message_id) {
            refs.push({ chatId: String(adminId), messageId: sent.message_id });
          }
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
    await ctx.answerCbQuery(pickLang(lang, 'Yopildi', 'Closed', 'Fechado')).catch(() => {});
    await ctx.reply(
      pickLang(
        lang,
        '✅ Yordam rejimi yopildi. Asosiy menyuga qaytish uchun /start bosing.',
        '✅ Support chat closed. Send /start to return to the main menu.',
        '✅ Chat de ajuda encerrado. Para voltar ao menu principal, toque em /start.'
      )
    ).catch(() => {});
  });

  bot.action('support_escalate', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    if (isBotAdmin(uid)) {
      await ctx.answerCbQuery('🛡️ Siz adminsiz — Admin Boss AI rejimidasiz.', { show_alert: true }).catch(() => {});
      return;
    }
    const lang = getUserLang(db, uid);
    await ctx.answerCbQuery().catch(() => {});

    const participant = findUserParticipant(uid);
    const existing = supportSessions.get(uid) || {
      active: true,
      awaitingAdminMessage: false,
      lastUserMessage: '',
      lastAiSummary: '',
      lastPhotoFileId: null,
      lastVoiceFileId: null,
      lastDetectedLang: lang,
      lastTranslatedUz: '',
      escalatedTicketId: null,
      updatedAt: Date.now()
    };

    const lastIsSpam = !existing.lastUserMessage || isOffTopicOrSpamMessage(existing.lastUserMessage);
    const canInstantEscalate = Boolean(
      existing.lastUserMessage &&
      !existing.escalatedTicketId &&
      !lastIsSpam &&
      (participant || isGenuineLeagueIssue(existing.lastUserMessage, existing.lastAiSummary))
    );

    if (!canInstantEscalate) {
      existing.active = true;
      existing.awaitingAdminMessage = true;
      existing.updatedAt = Date.now();
      supportSessions.set(uid, existing);
      await ctx.reply(
        pickLang(
          lang,
          '👨‍💻 <b>Jonli adminga</b> faqat liga, pley-off, to‘lov cheki yoki texnik muammo bo‘yicha murojaatingizni aniq yozib yuboring:',
          '👨‍💻 Write your specific issue for the <b>Live Admin</b> (league/playoff dispute, payment receipt, or technical bug):',
          '👨‍💻 Escreva sua solicitação específica para o <b>Admin ao vivo</b> (disputa, comprovante ou erro técnico):'
        ),
        {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[{ text: pickLang(lang, '❌ Bekor qilish', '❌ Cancel', '❌ Cancelar'), callback_data: 'support_close' }]]
          }
        }
      );
      return;
    }

    const ticket = await escalateToLiveAdmins(ctx, {
      user: ctx.from,
      userMessage: existing.lastUserMessage,
      aiSummary: existing.lastAiSummary || existing.lastUserMessage,
      photoFileId: existing.lastPhotoFileId || null,
      voiceFileId: existing.lastVoiceFileId || null,
      detectedLang: existing.lastDetectedLang || lang,
      translatedUz: existing.lastTranslatedUz || ''
    });
    existing.escalatedTicketId = ticket.id;
    existing.awaitingAdminMessage = false;
    supportSessions.set(uid, existing);

    await ctx.reply(
      pickLang(
        lang,
        `✅ <b>Murojaatingiz (#${ticket.id}) jonli adminga yuborildi!</b>\nAdmin javob berishi bilan xabar shu yerda sizga keladi.`,
        `✅ <b>Your ticket (#${ticket.id}) has been sent to Live Admin!</b>\nAs soon as an admin replies, you will receive their message right here.`,
        `✅ <b>Sua solicitação (#${ticket.id}) foi enviada ao Admin ao vivo!</b>\nAssim que o admin responder, você receberá a resposta aqui mesmo neste chat.`
      ),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: pickLang(lang, '❌ Yordamni yopish', '❌ Close help', '❌ Fechar ajuda'), callback_data: 'support_close' }]]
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

  // Helper: Extract meaningful text/caption (>= 6 non-emoji/non-whitespace chars, skipping commands)
  function extractCleanCommunityText(msg) {
    if (!msg) return '';
    const raw = String(msg.text || msg.caption || '').trim();
    if (!raw || raw.startsWith('/')) return '';
    // Strip emojis, punctuation, and whitespace to verify at least 6 meaningful characters
    const meaningful = raw.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}\s\p{P}\p{S}]/gu, '');
    if (meaningful.length < 6) return '';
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

  // /help command (localized UZ / EN / PT)
  bot.help(async (ctx) => {
    const lang = getUserLang(db, ctx.from?.id);
    const helpText = pickLang(
      lang,
      `📖 <b>Bot buyruqlari:</b>\n\n` +
        `/start - Botni ishga tushirish va Mini App'ni ochish\n` +
        `/pes &lt;muammo&gt; - Guruhda AI Admin yordamchidan tezkor yechim olish\n` +
        `/yordam - AI Admin / Jonli admin yordamchisi\n` +
        `/jadval - Turnir jadvalining qisqa ko‘rinishi\n` +
        `/oyinim - Navbatdagi uchrashuvingiz haqida ma’lumot\n` +
        `/qoidalar - Rasmiy reglament va video qo‘llanma\n` +
        `/lang - Tilni o‘zgartirish (UZ / EN / PT)\n` +
        `/admin - Admin boshqaruv paneli (faqat adminlar uchun)\n` +
        `/help - Ushbu yo‘riqnoma`,
      `📖 <b>Bot Commands:</b>\n\n` +
        `/start - Start bot and open Mini App\n` +
        `/pes &lt;issue&gt; - Get instant AI Admin Judge ruling in groups\n` +
        `/support - AI Admin / Live Admin support\n` +
        `/jadval - Quick league standings\n` +
        `/oyinim - Your next scheduled match\n` +
        `/rules - Official rules & video guide\n` +
        `/lang - Change language (UZ / EN / PT)\n` +
        `/help - Show this help message`,
      `📖 <b>Comandos do Bot:</b>\n\n` +
        `/start - Iniciar bot e abrir o Mini App\n` +
        `/pes &lt;dúvida&gt; - Decisão rápida do Admin AI nos grupos\n` +
        `/support - Ajuda AI / Admin ao vivo\n` +
        `/jadval - Tabela resumida da liga\n` +
        `/oyinim - Sua próxima partida\n` +
        `/rules - Regulamento oficial e vídeo guia\n` +
        `/lang - Mudar idioma (UZ / EN / PT)\n` +
        `/help - Mostrar esta ajuda`
    );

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
          inline_keyboard: [[createChatAppButton(ctx, '📱 Mini App orqali ro‘yxatdan o‘tish', config.miniAppUrl)]]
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
          [createChatAppButton(ctx, '📱 To‘liq jadvalni ochish', `${config.miniAppUrl}?view=standings`)]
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
          inline_keyboard: [[createChatAppButton(ctx, '📝 Ro‘yxatdan o‘tish', config.miniAppUrl)]]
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
          [createChatAppButton(ctx, '📱 O‘yin kartasini ochish', `${config.miniAppUrl}?match_id=${nextMatch.id}&view=matches`)],
          ...(nextMatch.status === 'scheduled' ? [[{ text: '⏰ Vaqt kelishish', callback_data: 'mm_start' }]] : [])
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
            [createChatAppButton(ctx, '⚙️ Admin Panelni ochish', buildMiniAppUrl({ tab: 'admin' }))]
          ]
        }
      }
    );
  });

  // /skill and /skills commands (Admin-only dynamic live skill loader & viewer)
  bot.command(['skill', 'skills'], async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) return;
      const rawText = String(ctx.message?.text || '').trim();
      const plan = await planAdminBossAction(adminId, rawText);
      if (!plan || !plan.handled) return;
      const markup = plan.requiresConfirm && plan.pendingToken
        ? {
            inline_keyboard: [[
              { text: plan.confirmLabel || '✅ Tasdiqlash', callback_data: `boss_ok:${plan.pendingToken}` },
              { text: '❌ Bekor qilish', callback_data: `boss_no:${plan.pendingToken}` }
            ]]
          }
        : undefined;
      await ctx.reply(plan.htmlReply, { parse_mode: 'HTML', reply_markup: markup });
    } catch (err) {
      console.error('/skill command xatoligi:', err.message);
      await ctx.reply('⚠️ Skill buyrug‘ini bajarishda xatolik yuz berdi.').catch(() => {});
    }
  });

  // Callback queries: Admin Boss AI Confirm / Cancel (`boss_ok:<token>`, `boss_no:<token>`)
  bot.action(/^boss_ok:([a-f0-9]+)$/i, async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) {
        return ctx.answerCbQuery('⛔ Faqat tasdiqlangan adminlar bajara oladi.', { show_alert: true });
      }
      const token = ctx.match[1];
      await ctx.answerCbQuery('⏳ Bajarilmoqda...').catch(() => {});
      const execRes = await executeAdminBossAction(token, adminId);
      await ctx.editMessageText(execRes.htmlReply, {
        parse_mode: 'HTML',
        disable_web_page_preview: true
      }).catch(() => ctx.reply(execRes.htmlReply, { parse_mode: 'HTML', disable_web_page_preview: true }));
    } catch (err) {
      console.error('boss_ok callback xatoligi:', err.message);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => {});
    }
  });

  bot.action(/^boss_no:([a-f0-9]+)$/i, async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) {
        return ctx.answerCbQuery('⛔ Ruxsat yo‘q.', { show_alert: true });
      }
      const token = ctx.match[1];
      cancelPendingAction(token, adminId);
      await ctx.answerCbQuery('Bekor qilindi').catch(() => {});
      await ctx.editMessageText('❌ <b>Admin Boss AI amali bekor qilindi.</b>', { parse_mode: 'HTML' }).catch(() => {});
    } catch (err) {
      ctx.answerCbQuery('❌ Xatolik.', { show_alert: true }).catch(() => {});
    }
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

      // 0. Group / Supergroup handler:
      //    (a) Group Auto-Moderator (anti-spam foreign t.me links + profanity — NEVER restricts admins!)
      //    (b) Silent AI Daily Learning logger (NEVER replies or spams on regular chat!)
      //    (c) Explicit `/pes <problem>` AI Admin Judge command (text, caption, attached photo, or reply to text/photo/voice)
      if ((chatType === 'group' || chatType === 'supergroup') && ctx.chat?.id && !ctx.from?.is_bot) {
        const rawGroupText = String(ctx.message?.text || ctx.message?.caption || '').trim();
        const groupEntities = [
          ...(Array.isArray(ctx.message?.entities) ? ctx.message.entities : []),
          ...(Array.isArray(ctx.message?.caption_entities) ? ctx.message.caption_entities : [])
        ];

        // (a) Group Auto-Moderator (skips all bot admins immediately with 0 latency)
        if (!isBotAdmin(fromId) && (rawGroupText || groupEntities.length > 0)) {
          const modEnabled = typeof db.getGroupModerationEnabled === 'function' ? db.getGroupModerationEnabled() : true;
          const modCheck = inspectGroupMessage(rawGroupText, {
            isAdmin: false,
            moderationEnabled: modEnabled,
            entities: groupEntities
          });

          if (modCheck.violation) {
            // Double-check if user is Telegram group admin/creator before deleting
            let isChatAdmin = false;
            try {
              const member = await ctx.telegram.getChatMember(ctx.chat.id, ctx.from.id);
              if (member && ['creator', 'administrator'].includes(member.status)) {
                isChatAdmin = true;
              }
            } catch (e) {}

            if (!isChatAdmin) {
              ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
              const offenderLabel = ctx.from?.username
                ? `@${escapeHtml(ctx.from.username)}`
                : `<a href="tg://user?id=${escapeHtml(fromId)}">${escapeHtml(ctx.from?.first_name || "A'zo")}</a>`;

              let warnText = '';
              if (modCheck.type === 'profanity') {
                const wRes = recordGroupWarning(ctx.from, modCheck.reason);
                warnText = `⚠️ ${offenderLabel}, guruhda so'kinish va haqorat taqiqlangan! (Ogohlantirish: <b>${wRes.warnCount}/3</b>)`;
                if (wRes.shouldNotifyAdmins) {
                  const adminNotice =
                    `🚨 <b>Guruh Moderatori: 3 ta ogohlantirish!</b>\n\n` +
                    `👤 Foydalanuvchi: ${offenderLabel} (ID: <code>${escapeHtml(fromId)}</code>)\n` +
                    `💬 Guruh: <b>${escapeHtml(ctx.chat.title || String(ctx.chat.id))}</b>\n` +
                    `📌 Ogohlantirishlar soni: <b>${wRes.warnCount}</b>\n` +
                    `📝 Oxirgi sabab: ${escapeHtml(modCheck.reason)}`;
                  for (const aId of (config.adminId || [])) {
                    if (/^\d+$/.test(String(aId))) {
                      ctx.telegram.sendMessage(String(aId), adminNotice, { parse_mode: 'HTML' }).catch(() => {});
                    }
                  }
                }
              } else {
                warnText = `🚫 ${offenderLabel}, guruhda begona havola va reklama tashlash taqiqlangan!`;
              }

              try {
                const warnMsg = await ctx.reply(warnText, { parse_mode: 'HTML', disable_web_page_preview: true });
                if (warnMsg && warnMsg.message_id) {
                  const chatIdCopy = ctx.chat.id;
                  const msgIdCopy = warnMsg.message_id;
                  const delTimer = setTimeout(() => {
                    ctx.telegram.deleteMessage(chatIdCopy, msgIdCopy).catch(() => {});
                  }, 10 * 1000);
                  if (typeof delTimer.unref === 'function') delTimer.unref();
                }
              } catch (e) {}
              return;
            }
          }
        }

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

        // Check for natural group triggers (`/pes`, `Hey pes ...`, `pes aka ...`, `@BotMention`, OR Reply to bot)
        const replied = ctx.message?.reply_to_message || null;
        const botId = bot?.botInfo?.id ? Number(bot.botInfo.id) : null;
        const botUsername = bot?.botInfo?.username || 'Efootbal_League_bot';
        const isReplyToBot = Boolean(
          replied?.from?.is_bot &&
          (!botId || Number(replied.from.id) === botId)
        );
        const grpTrigger = parseGroupAiTrigger(rawGroupText, { botUsername, isReplyToBot });
        if (grpTrigger.matched) {
          const lang = getUserLang(db, fromId);
          const repliedText = String(replied?.text || replied?.caption || '').trim();
          const photoSource = (Array.isArray(ctx.message?.photo) && ctx.message.photo.length > 0)
            ? ctx.message.photo
            : ((Array.isArray(replied?.photo) && replied.photo.length > 0) ? replied.photo : null);
          const voiceSource = ctx.message?.voice || replied?.voice || null;

          // Bare `/pes` or `Hey pes` without query, photo, voice, or replied context -> concise usage hint
          if (!grpTrigger.query && !photoSource && !voiceSource && !repliedText) {
            const usageHint = pickLang(
              lang,
              'Savolingizni <code>Hey pes</code> yoki <code>/pes</code> dan keyin yozing. Masalan: <code>Hey pes bugun kim bilan o‘ynayman?</code> (yoki skrinshot/golosga reply qiling).',
              'Write your question after <code>Hey pes</code> or <code>/pes</code>. Example: <code>Hey pes who do I play today?</code> (or reply to a screenshot/voice note).',
              'Escreva sua dúvida após <code>Hey pes</code> ou <code>/pes</code>. Exemplo: <code>Hey pes quem é meu adversário?</code>.'
            );
            await ctx.reply(usageHint, {
              parse_mode: 'HTML',
              reply_to_message_id: ctx.message.message_id
            }).catch(() => {});
            return;
          }

          if (voiceSource && Number(voiceSource.duration || 0) > MAX_SUPPORT_VOICE_SECONDS) {
            const tooLongMsg = pickLang(
              lang,
              `⏱ Ovozli xabar maksimal <b>${MAX_SUPPORT_VOICE_SECONDS} soniya</b> bo'lishi kerak.`,
              `⏱ Voice message must be at most <b>${MAX_SUPPORT_VOICE_SECONDS} seconds</b>.`,
              `⏱ A mensagem de voz deve ter no máximo <b>${MAX_SUPPORT_VOICE_SECONDS} segundos</b>.`
            );
            await ctx.reply(tooLongMsg, {
              parse_mode: 'HTML',
              reply_to_message_id: ctx.message.message_id
            }).catch(() => {});
            return;
          }

          // Anti-spam per-user 15-second cooldown inside groups (admins bypass cooldown)
          if (!isBotAdmin(fromId)) {
            const cooldownKey = `${ctx.chat.id}:${fromId}`;
            const lastUsedAt = groupPesCooldowns.get(cooldownKey) || 0;
            const elapsed = Date.now() - lastUsedAt;
            if (elapsed < GROUP_PES_COOLDOWN_MS) {
              const waitSec = Math.max(1, Math.ceil((GROUP_PES_COOLDOWN_MS - elapsed) / 1000));
              const waitMsg = pickLang(
                lang,
                `⏳ Iltimos, <b>${waitSec} soniya</b> kutib qayta so'rang.`,
                `⏳ Please wait <b>${waitSec}s</b> before asking again.`,
                `⏳ Aguarde <b>${waitSec}s</b> antes de perguntar novamente.`
              );
              await ctx.reply(waitMsg, {
                parse_mode: 'HTML',
                reply_to_message_id: ctx.message.message_id
              }).catch(() => {});
              return;
            }
            groupPesCooldowns.set(cooldownKey, Date.now());
            if (groupPesCooldowns.size > 500) {
              const nowTs = Date.now();
              for (const [k, ts] of groupPesCooldowns.entries()) {
                if (nowTs - ts > 60000) groupPesCooldowns.delete(k);
              }
            }
          }

          autoLinkParticipantByUsername(ctx.from);
          ctx.sendChatAction('typing').catch(() => {});

          let imageBase64 = '';
          let imageMimeType = 'image/jpeg';
          if (photoSource) {
            try {
              const dl = await downloadTelegramPhotoBase64(ctx.telegram, photoSource);
              if (dl && dl.base64) {
                imageBase64 = dl.base64;
                imageMimeType = dl.mimeType;
              }
            } catch (dlErr) {
              console.warn('⚠️ [GroupAI] Guruh rasmini yuklashda xatolik:', dlErr.message);
            }
          }

          let audioBase64 = '';
          let audioMimeType = 'audio/ogg';
          if (voiceSource) {
            try {
              const vdl = await downloadTelegramVoiceBase64(ctx.telegram, voiceSource);
              if (vdl && vdl.base64) {
                audioBase64 = vdl.base64;
                audioMimeType = vdl.mimeType;
              }
            } catch (vErr) {
              console.warn('⚠️ [GroupAI] Guruh golosini yuklashda xatolik:', vErr.message);
            }
          }

          const promptParts = [];
          if (repliedText && !isReplyToBot) {
            const repSender = replied?.from?.username
              ? `@${replied.from.username}`
              : (replied?.from?.first_name || 'Foydalanuvchi');
            promptParts.push(`[Reply qilingan xabar (${repSender})]: ${repliedText.slice(0, 800)}`);
          } else if (repliedText && isReplyToBot) {
            promptParts.push(`[Oldingi bot javobi]: ${repliedText.slice(0, 500)}`);
          }
          if (grpTrigger.query) {
            promptParts.push(grpTrigger.query);
          } else if (audioBase64) {
            promptParts.push(pickLang(
              lang,
              "Ushbu ovozli xabarni (golosni) tinglab, undagi savol yoki muammoga aniq va qisqa admin javobini bering.",
              'Listen to this voice message and give a clear, concise league admin ruling.',
              'Ouça esta mensagem de voz e dê a resposta oficial como admin da liga.'
            ));
          } else if (imageBase64) {
            promptParts.push(pickLang(
              lang,
              "Skrinshotni ko'rib vaziyat bo'yicha aniq admin qarorini chiqarib bering.",
              'Inspect this screenshot and give a clear league admin ruling.',
              'Analise este print e dê a decisão oficial como admin da liga.'
            ));
          }

          const aiRes = await askSupportAi(fromId, promptParts.join('\n\n'), ctx.from, {
            imageBase64: imageBase64 || undefined,
            imageMimeType,
            audioBase64: audioBase64 || undefined,
            audioMimeType,
            isGroup: true
          });

          let replyHtml = formatSafeTelegramHtml(aiRes.reply);
          if (aiRes.escalate) {
            replyHtml += pickLang(
              lang,
              `\n\n📌 Bu vaziyat jonli admin aralashuvini talab qiladi — @${escapeHtml(botUsername)} lichkasiga yozing.`,
              `\n\n📌 This situation requires live admin review — message @${escapeHtml(botUsername)} directly.`,
              `\n\n📌 Esta situação exige análise de um admin — mande mensagem para @${escapeHtml(botUsername)}.`
            );
          }

          try {
            await ctx.reply(replyHtml, {
              parse_mode: 'HTML',
              reply_to_message_id: ctx.message.message_id,
              disable_web_page_preview: true
            });
          } catch (htmlErr) {
            await ctx.reply(replyHtml.replace(/<[^>]+>/g, ''), {
              reply_to_message_id: ctx.message.message_id,
              disable_web_page_preview: true
            }).catch(() => {});
          }
          return;
        }

        // Normal group messages: NEVER reply (stays 100% silent!)
        return typeof next === 'function' ? next() : undefined;
      }

      // =========================================================================
      // STRICT 100% ADMIN PRIORITY BLOCK (Section 1 + Section 6 Auto-Translation)
      // For private DM messages from verified admins:
      //  1) Admin Reply to Support Ticket -> auto-translate Uzbek reply to player's language & send!
      //  2) Admin Reply to 21:00 AI Daily Learning Report -> delete bad knowledge facts!
      //  3) Active Admin Broadcast Session -> capture broadcast content!
      //  4) ALL OTHER PRIVATE ADMIN MESSAGES (text, voice, photo) -> 100% Admin Boss AI!
      // Admins NEVER enter `supportSessions`, NEVER get X/20 limits, NEVER get Live Admin buttons,
      // and NEVER open a `#ticket` for themselves!
      // =========================================================================
      if (isPrivate && isBotAdmin(fromId)) {
        const msgCaption = String(ctx.message?.caption || '').trim();
        const isSlashCmd = text.startsWith('/') || /^\/set_guide_video(\s|@|$)/i.test(msgCaption);
        let repliedTicketContext = null;

        // 1. Admin Reply to a Support Ticket alert:
        //    CRITICAL REPLY GUARD (Section 1.2): If admin's reply is an internal command
        //    ("ovozini tashlab ber", "rasmini ko'rsat", "yozishmalarini tashla", "tarjima qil", "blokla", etc.)
        //    NEVER send it to the player! Pass it directly to Admin Boss Media/Chat handler with `repliedTicket`!
        if (ctx.message?.reply_to_message && !isSlashCmd) {
          const replied = ctx.message.reply_to_message;
          const ticket = findTicketByAdminReply(ctx.chat.id, replied.message_id, replied.text || replied.caption || '');
          if (ticket && /^\d+$/.test(String(ticket.telegram_id))) {
            if (text && isAdminInternalTicketCommand(text)) {
              repliedTicketContext = ticket;
            } else {
              const fallbackPlayerLang = getUserLang(db, ticket.telegram_id);
              const targetLang = (ticket.detected_lang && ticket.detected_lang !== 'uz')
                ? String(ticket.detected_lang).trim().toLowerCase()
                : fallbackPlayerLang;
              const uiLang = ['uz', 'en', 'pt'].includes(targetLang) ? targetLang : 'en';
              const header = pickLang(
                uiLang,
                `💬 <b>Admin javobi (#${ticket.id}):</b>`,
                `💬 <b>Admin reply (#${ticket.id}):</b>`,
                `💬 <b>Resposta do Admin (#${ticket.id}):</b>`
              );

              try {
                let translatedOut = '';
                let didTranslate = false;
                if (text) {
                  let outgoingText = text;
                  if (targetLang && targetLang !== 'uz') {
                    const tr = await translateTextWithGemini(text, targetLang, { sourceLang: 'uz' });
                    if (tr && tr.translated) {
                      outgoingText = tr.translated;
                      translatedOut = tr.translated;
                      didTranslate = Boolean(tr.didTranslate);
                    }
                  }
                  await ctx.telegram.sendMessage(
                    ticket.telegram_id,
                    `${header}\n\n${escapeHtml(outgoingText)}`,
                    {
                      parse_mode: 'HTML',
                      reply_markup: {
                        inline_keyboard: [[createAppButton(t(uiLang, 'bot.openAppBtn'), config.miniAppUrl)]]
                      }
                    }
                  );
                  safeLogSupportChat({
                    telegramId: ticket.telegram_id,
                    username: ticket.username || '',
                    playerName: ticket.player_name || '',
                    role: 'assistant',
                    messageType: 'text',
                    text: `[Admin javobi #${ticket.id}] ${outgoingText}`,
                    translatedUz: didTranslate ? text : ''
                  });
                } else {
                  await ctx.telegram.sendMessage(ticket.telegram_id, header, { parse_mode: 'HTML' });
                  if (msgCaption && targetLang && targetLang !== 'uz') {
                    const tr = await translateTextWithGemini(msgCaption, targetLang, { sourceLang: 'uz' });
                    if (tr && tr.didTranslate && tr.translated) {
                      didTranslate = true;
                      translatedOut = tr.translated;
                      await ctx.telegram.sendMessage(ticket.telegram_id, escapeHtml(tr.translated), { parse_mode: 'HTML' }).catch(() => {});
                    }
                  }
                  await ctx.telegram.copyMessage(ticket.telegram_id, ctx.chat.id, ctx.message.message_id);
                  safeLogSupportChat({
                    telegramId: ticket.telegram_id,
                    username: ticket.username || '',
                    playerName: ticket.player_name || '',
                    role: 'assistant',
                    messageType: ctx.message?.voice ? 'voice' : (ctx.message?.photo ? 'photo' : 'text'),
                    text: `[Admin media javobi #${ticket.id}] ${msgCaption || ''}`.trim(),
                    translatedUz: msgCaption || ''
                  });
                }
                markTicketAnswered(ticket.id);
                const transConfirm = didTranslate && translatedOut
                  ? `\n🌐 <b>${escapeHtml(targetLang.toUpperCase())} tiliga avtomatik tarjima qilinib yuborildi:</b>\n<i>${escapeHtml(translatedOut.slice(0, 800))}</i>`
                  : '';
                await ctx.reply(
                  `✅ Javobingiz <b>#${ticket.id}</b> murojaat egasiga (${escapeHtml(ticket.club_name || ticket.player_name || ticket.telegram_id)}) yuborildi.${transConfirm}`,
                  { parse_mode: 'HTML', reply_to_message_id: ctx.message.message_id }
                );
              } catch (fwdErr) {
                await ctx.reply(`⚠️ O'yinchiga javob yuborib bo'lmadi: ${escapeHtml(fwdErr.message)}`, { parse_mode: 'HTML' });
              }
              return;
            }
          }

          // 2. Admin Reply to 21:00 Daily AI Learning Report -> Automatically delete unwanted facts!
          if (!repliedTicketContext && text) {
            const repDel = handleLearningReportAdminReply(text, replied.text || replied.caption || '', {
              adminChatId: String(ctx.chat.id),
              repliedMsgId: replied.message_id
            });
            if (repDel && repDel.matchedReport) {
              await ctx.reply(repDel.htmlReply, {
                parse_mode: 'HTML',
                reply_to_message_id: ctx.message.message_id
              }).catch(() => {});
              return;
            }
          }
        }

        // 3. Admin Broadcast Step 2 Capture
        const sess = broadcastSessions.get(fromId);
        if (sess && sess.step === 'awaiting_message') {
          if (isSlashCmd) {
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
          return;
        }

        // Allow explicit slash commands (/start, /admin, /send, /broadcast, /cancel, /set_guide_video, etc.)
        if (isSlashCmd) {
          return typeof next === 'function' ? next() : undefined;
        }

        // 4. ALL OTHER ADMIN DM MESSAGES (text, voice, photo) -> 100% ADMIN BOSS AI!
        ctx.sendChatAction('typing').catch(() => {});
        try {
          let imageBase64 = '';
          let imageMimeType = 'image/jpeg';
          let audioBase64 = '';
          let audioMimeType = 'audio/ogg';

          if (ctx.message?.voice) {
            if (Number(ctx.message.voice.duration || 0) > MAX_SUPPORT_VOICE_SECONDS) {
              await ctx.reply(`⏱ Ovozli xabar maksimal ${MAX_SUPPORT_VOICE_SECONDS} soniya bo‘lishi kerak.`, { parse_mode: 'HTML' });
              return;
            }
            const vdl = await downloadTelegramVoiceBase64(ctx.telegram, ctx.message.voice);
            if (vdl && vdl.base64) {
              audioBase64 = vdl.base64;
              audioMimeType = vdl.mimeType;
            }
          } else if (Array.isArray(ctx.message?.photo) && ctx.message.photo.length > 0) {
            const pdl = await downloadTelegramPhotoBase64(ctx.telegram, ctx.message.photo);
            if (pdl && pdl.base64) {
              imageBase64 = pdl.base64;
              imageMimeType = pdl.mimeType;
            }
          }

          const adminInputText = text || msgCaption;
          if (adminInputText || audioBase64 || imageBase64) {
            const bossRes = await askAdminBossAi(fromId, adminInputText, {
              imageBase64: imageBase64 || undefined,
              imageMimeType,
              audioBase64: audioBase64 || undefined,
              audioMimeType,
              repliedTicket: repliedTicketContext || undefined
            });
            await deliverAdminBossReply(ctx, bossRes);
          }
        } catch (bossErr) {
          console.error('⚠️ [AdminBossAI] DM handler error:', bossErr.message);
          await ctx.reply(`⚠️ Admin Boss AI xatoligi: ${escapeHtml(bossErr.message)}`, { parse_mode: 'HTML' }).catch(() => {});
        }
        return; // STRICT STOP: Admin NEVER falls through to player Support AI / voice / photo handlers!
      }

      // 2b. Post-Match UEFA Press Conference Interview Capture (15 min window for winner)
      if (isPrivate && text && !text.startsWith('/') && interviewSessions.has(fromId)) {
        const res = await handleInterviewResponse(fromId, text, { sendToAdmins: true });
        if (res) {
          await ctx.reply(
            `🎙️ <b>Rahmat!</b> Fikringiz UEFA matbuot anjumani formatida tayyorlandi va <b>@efootballleagueuz</b> kanaliga chiqarish uchun adminlarga yuborildi!`,
            { parse_mode: 'HTML' }
          );
          return;
        }
      }

      // 3. Always-On DM AI Mode for Players (responds immediately in private DM without needing /start or Support button!)
      if (isPrivate && text && !text.startsWith('/')) {
        if (db.upsertBotUser(ctx.from)) {
          scheduleNeonSync('dm_auto_upsert_user');
        }
        autoLinkParticipantByUsername(ctx.from);

        let sSess = supportSessions.get(fromId);
        if (!sSess || Date.now() - (sSess.updatedAt || 0) > 2 * 60 * 60 * 1000) {
          sSess = {
            active: true,
            awaitingAdminMessage: false,
            awaitingScoreScreenshot: false,
            lastUserMessage: '',
            lastAiSummary: '',
            lastPhotoFileId: null,
            lastVoiceFileId: null,
            lastDetectedLang: getUserLang(db, fromId),
            lastTranslatedUz: '',
            escalatedTicketId: null,
            updatedAt: Date.now()
          };
          supportSessions.set(fromId, sSess);
        }
        sSess.updatedAt = Date.now();
        const lang = getUserLang(db, fromId);

        // Direct message to live admin (user tapped "Jonli adminga yozish" first)
        if (sSess.awaitingAdminMessage) {
          sSess.awaitingAdminMessage = false;
          sSess.lastUserMessage = text;
          const partCheck = findUserParticipant(fromId);
          // Anti-spam guard (Section 3): reject pure spam/off-topic from unregistered users without spamming admins!
          if (!partCheck && (isOffTopicOrSpamMessage(text) || !isGenuineLeagueIssue(text))) {
            await ctx.reply(
              pickLang(
                lang,
                "ℹ️ Jonli adminga faqat <b>EFOOTBALL SUPERLIGA</b> bo'yicha haqiqiy muammo (bahsli hisob, to'lov cheki, texnik nosozlik) yuboriladi. Turnirga qo'shilish uchun Mini App'ni oching.",
                'ℹ️ Live Admin tickets are only for genuine <b>EFOOTBALL SUPERLIGA</b> issues (match disputes, payment receipts, or technical bugs).',
                'ℹ️ O suporte ao vivo é exclusivo para problemas reais da <b>EFOOTBALL SUPERLIGA</b> (disputas, comprovantes ou bugs técnicos).'
              ),
              { parse_mode: 'HTML' }
            );
            return;
          }
          const detLang = detectLanguageFromText(text, lang);
          safeLogSupportChat({
            telegramId: fromId,
            username: ctx.from?.username || '',
            playerName: ctx.from?.first_name || '',
            role: 'user',
            messageType: 'text',
            text
          });
          const ticket = await escalateToLiveAdmins(ctx, {
            user: ctx.from,
            userMessage: text,
            aiSummary: text.slice(0, 180),
            detectedLang: detLang
          });
          sSess.escalatedTicketId = ticket.id;
          supportSessions.set(fromId, sSess);

          await ctx.reply(
            pickLang(
              lang,
              `✅ <b>Murojaatingiz jonli adminga yuborildi (#${ticket.id})!</b>\nAdmin javob berishi bilan shu yerda xabar olasiz.`,
              `✅ <b>Message sent to Live Admin (#${ticket.id})!</b>\nYou will receive the admin's reply right here.`,
              `✅ <b>Mensagem enviada ao Admin ao vivo (#${ticket.id})!</b>\nVocê receberá a resposta diretamente neste chat.`
            ),
            {
              parse_mode: 'HTML',
              reply_markup: {
                inline_keyboard: [[{ text: pickLang(lang, '❌ Yordamni yopish', '❌ Close help', '❌ Fechar ajuda'), callback_data: 'support_close' }]]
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

        // Ask Support AI (0.2s Instant Fast-Path -> 1–2s Fast Flash model with 5-min RAM cache & live ai_skills)
        ctx.sendChatAction('typing').catch(() => {});
        const aiRes = await askSupportAi(fromId, text, ctx.from);
        sSess.lastUserMessage = text;
        sSess.lastAiSummary = aiRes.summary || text.slice(0, 180);
        sSess.lastPhotoFileId = null;
        sSess.lastVoiceFileId = null;
        sSess.lastDetectedLang = aiRes.detectedLang || lang;
        sSess.lastTranslatedUz = aiRes.translatedUz || '';
        sSess.escalatedTicketId = null;

        // Log Player <-> AI turn into persistent `support_chat_logs` (Section 5)
        safeLogSupportChat({
          telegramId: fromId,
          username: ctx.from?.username || '',
          playerName: ctx.from?.first_name || '',
          role: 'user',
          messageType: 'text',
          text,
          translatedUz: aiRes.translatedUz || ''
        });
        safeLogSupportChat({
          telegramId: fromId,
          username: ctx.from?.username || '',
          playerName: ctx.from?.first_name || '',
          role: 'assistant',
          messageType: 'text',
          text: aiRes.reply || ''
        });

        let replyBody = formatSafeTelegramHtml(aiRes.reply);
        let extraActionButtons = [];

        // Safe Tool-Calling Execution (`ping_opponent` | `show_match_card` | `start_matchmaker`)
        if (aiRes.action && aiRes.action.type && aiRes.action.type !== 'none') {
          try {
            const actRes = await executeSupportAiAction(fromId, aiRes.action, {
              participant: aiRes.participant,
              league: aiRes.league,
              activeMatch: aiRes.activeMatch,
              lang
            });
            if (actRes?.noticeHtml) {
              replyBody += `\n\n${actRes.noticeHtml}`;
            }
            if (Array.isArray(actRes?.extraButtons) && actRes.extraButtons.length > 0) {
              extraActionButtons = actRes.extraButtons;
            }
          } catch (actErr) {
            console.warn('⚠️ [SupportAI Action] Execution warning:', actErr.message);
          }
        }

        if (!aiRes.limitReached && !aiRes.fastPath) {
          const quotaNote = pickLang(
            lang,
            `\n\n<i>Bugungi AI savollar: ${aiRes.used}/${aiRes.limit}</i>`,
            `\n\n<i>Daily AI usage: ${aiRes.used}/${aiRes.limit}</i>`,
            `\n\n<i>Uso diário de IA: ${aiRes.used}/${aiRes.limit}</i>`
          );
          replyBody += quotaNote;
        }

        // Auto-escalate ONLY if AI flagged ESCALATE: true (after strict anti-spam guard!)
        if (aiRes.escalate) {
          const ticket = await escalateToLiveAdmins(ctx, {
            user: ctx.from,
            userMessage: text,
            aiSummary: aiRes.summary || text.slice(0, 180),
            detectedLang: aiRes.detectedLang || lang,
            translatedUz: aiRes.translatedUz || ''
          });
          sSess.escalatedTicketId = ticket.id;
          replyBody += pickLang(
            lang,
            `\n\n🚨 <b>Jonli admin xabardor qilindi (#${ticket.id}).</b> Tez orada shu yerda javob olasiz.`,
            `\n\n🚨 <b>Live Admin has been notified (#${ticket.id}).</b> Wait for their reply right here.`,
            `\n\n🚨 <b>Notificamos o Admin ao vivo (#${ticket.id}).</b> Aguarde a resposta aqui mesmo.`
          );
        }

        supportSessions.set(fromId, sSess);
        const baseMarkup = getSupportReplyMarkup(lang);
        const combinedMarkup = extraActionButtons.length > 0
          ? { inline_keyboard: [...extraActionButtons, ...baseMarkup.inline_keyboard] }
          : baseMarkup;
        try {
          await ctx.reply(replyBody, {
            parse_mode: 'HTML',
            reply_markup: combinedMarkup
          });
        } catch (htmlErr) {
          const plainFallback = replyBody.replace(/<[^>]+>/g, '');
          await ctx.reply(plainFallback, {
            reply_markup: combinedMarkup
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

  // Always-On Voice message (Golos) handler in private chat (Players only — Admins handled 100% by Admin Boss AI above!)
  bot.on('voice', async (ctx) => {
    try {
      if (ctx.chat?.type !== 'private') return;
      const fromId = String(ctx.from?.id || '');
      if (!fromId || isBotAdmin(fromId)) return;

      if (db.upsertBotUser(ctx.from)) {
        scheduleNeonSync('dm_voice_upsert_user');
      }
      let sSess = supportSessions.get(fromId);
      if (!sSess || Date.now() - (sSess.updatedAt || 0) > 2 * 60 * 60 * 1000) {
        sSess = {
          active: true,
          awaitingAdminMessage: false,
          awaitingScoreScreenshot: false,
          lastUserMessage: '',
          lastAiSummary: '',
          lastPhotoFileId: null,
          lastVoiceFileId: null,
          lastDetectedLang: getUserLang(db, fromId),
          lastTranslatedUz: '',
          escalatedTicketId: null,
          updatedAt: Date.now()
        };
        supportSessions.set(fromId, sSess);
      }

      const lang = getUserLang(db, fromId);
      const voice = ctx.message?.voice;
      if (!voice || !voice.file_id) return;

      // MANDATORY PERSISTENCE (Section 1.1): Save every player's voice `file_id` to `support_chat_logs`
      // IMMEDIATELY regardless of duration, ticket status, or Gemini availability!
      const initialVoiceLabel = `[Ovozli xabar: ${Number(voice.duration || 0)}s]`;
      const savedVoiceLog = safeLogSupportChat({
        telegramId: fromId,
        username: ctx.from?.username || '',
        playerName: ctx.from?.first_name || '',
        role: 'user',
        messageType: 'voice',
        text: initialVoiceLabel,
        translatedUz: '',
        mediaFileId: voice.file_id
      });

      if (Number(voice.duration || 0) > MAX_SUPPORT_VOICE_SECONDS) {
        await ctx.reply(
          pickLang(
            lang,
            `⏱ Ovozli xabar maksimal <b>${MAX_SUPPORT_VOICE_SECONDS} soniya</b> bo'lishi kerak. Iltimos, qisqaroq golos yuboring yoki matn bilan yozing.`,
            `⏱ Voice messages can be up to <b>${MAX_SUPPORT_VOICE_SECONDS} seconds</b> long. Please send a shorter voice note or type your message.`,
            `⏱ Mensagens de voz podem ter no máximo <b>${MAX_SUPPORT_VOICE_SECONDS} segundos</b>. Envie um áudio mais curto ou escreva por texto.`
          ),
          { parse_mode: 'HTML', reply_markup: getSupportReplyMarkup(lang) }
        );
        return;
      }

      autoLinkParticipantByUsername(ctx.from);
      ctx.sendChatAction('typing').catch(() => {});

      const vdl = await downloadTelegramVoiceBase64(ctx.telegram, voice);
      if (!vdl || !vdl.base64) {
        throw new Error('Could not download voice note');
      }

      const aiRes = await askSupportAi(fromId, '', ctx.from, {
        audioBase64: vdl.base64,
        audioMimeType: vdl.mimeType,
        isGroup: false
      });

      const voiceLabel = `[Ovozli xabar: ${vdl.duration}s]`;
      const voiceTransUz = aiRes.translatedUz || '';
      const voiceDetectedLang = aiRes.detectedLang || lang;

      sSess.lastUserMessage = voiceLabel;
      sSess.lastAiSummary = aiRes.summary || voiceTransUz || voiceLabel;
      sSess.lastVoiceFileId = voice.file_id;
      sSess.lastPhotoFileId = null;
      sSess.lastDetectedLang = voiceDetectedLang;
      sSess.lastTranslatedUz = voiceTransUz;
      sSess.escalatedTicketId = null;
      sSess.updatedAt = Date.now();

      // Update saved voice log with Gemini transcription/translation + save AI reply
      if (savedVoiceLog && savedVoiceLog.id) {
        if (voiceTransUz) {
          db.updateSupportChatLogTranslation(savedVoiceLog.id, {
            text: voiceTransUz || voiceLabel,
            translatedUz: voiceTransUz
          });
          scheduleNeonSync('chat_log');
        }
      } else {
        safeLogSupportChat({
          telegramId: fromId,
          username: ctx.from?.username || '',
          playerName: ctx.from?.first_name || '',
          role: 'user',
          messageType: 'voice',
          text: voiceTransUz || voiceLabel,
          translatedUz: voiceTransUz,
          mediaFileId: voice.file_id
        });
      }
      safeLogSupportChat({
        telegramId: fromId,
        username: ctx.from?.username || '',
        playerName: ctx.from?.first_name || '',
        role: 'assistant',
        messageType: 'text',
        text: aiRes.reply || ''
      });

      let replyBody = formatSafeTelegramHtml(aiRes.reply);
      let extraActionButtons = [];

      if (aiRes.action && aiRes.action.type && aiRes.action.type !== 'none') {
        try {
          const actRes = await executeSupportAiAction(fromId, aiRes.action, {
            participant: aiRes.participant,
            league: aiRes.league,
            activeMatch: aiRes.activeMatch,
            lang
          });
          if (actRes?.noticeHtml) {
            replyBody += `\n\n${actRes.noticeHtml}`;
          }
          if (Array.isArray(actRes?.extraButtons) && actRes.extraButtons.length > 0) {
            extraActionButtons = actRes.extraButtons;
          }
        } catch (actErr) {
          console.warn('⚠️ [SupportAI Voice Action] Warning:', actErr.message);
        }
      }

      if (!aiRes.limitReached) {
        replyBody += pickLang(
          lang,
          `\n\n<i>Bugungi AI savollar: ${aiRes.used}/${aiRes.limit}</i>`,
          `\n\n<i>Daily AI usage: ${aiRes.used}/${aiRes.limit}</i>`,
          `\n\n<i>Uso diário de IA: ${aiRes.used}/${aiRes.limit}</i>`
        );
      }

      if (aiRes.escalate) {
        const ticket = await escalateToLiveAdmins(ctx, {
          user: ctx.from,
          userMessage: voiceLabel,
          aiSummary: aiRes.summary || voiceTransUz || 'Ovozli murojaat bo‘yicha jonli admin tekshiruvi',
          voiceFileId: voice.file_id,
          detectedLang: voiceDetectedLang,
          translatedUz: voiceTransUz
        });
        sSess.escalatedTicketId = ticket.id;
        replyBody += pickLang(
          lang,
          `\n\n🚨 <b>Murojaatingiz va ovozli xabaringiz jonli adminga yuborildi (#${ticket.id}).</b> Tez orada shu yerda javob olasiz.`,
          `\n\n🚨 <b>Your voice ticket has been sent to Live Admin (#${ticket.id}).</b> Wait for their reply here.`,
          `\n\n🚨 <b>Sua solicitação de voz foi enviada ao Admin ao vivo (#${ticket.id}).</b> Aguarde a resposta aqui.`
        );
      }

      supportSessions.set(fromId, sSess);
      const baseMarkup = getSupportReplyMarkup(lang);
      const combinedMarkup = extraActionButtons.length > 0
        ? { inline_keyboard: [...extraActionButtons, ...baseMarkup.inline_keyboard] }
        : baseMarkup;

      try {
        await ctx.reply(replyBody, { parse_mode: 'HTML', reply_markup: combinedMarkup });
      } catch (htmlErr) {
        await ctx.reply(replyBody.replace(/<[^>]+>/g, ''), { reply_markup: combinedMarkup });
      }
    } catch (err) {
      console.error('Support voice handler xatoligi:', err.message);
      if (typeof db.logSystemError === 'function') {
        db.logSystemError('bot', 'support_voice', err.message, err.stack || '');
      }
      const lang = getUserLang(db, ctx.from?.id);
      await ctx.reply(
        pickLang(
          lang,
          "❌ Ovozli xabarni tushunishda xatolik yuz berdi. Qayta yuboring yoki matn bilan yozing.",
          '❌ Could not process the voice message. Please try again or send text.',
          '❌ Erro ao processar o áudio. Tente novamente ou escreva por texto.'
        ),
        { reply_markup: getSupportReplyMarkup(lang) }
      ).catch(() => {});
    }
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

        // Reward both players' Trust Score (+2, resets missed_rounds_streak)
        try {
          updateTrustScore(match.home_participant_id, 2, 'played_on_time');
          updateTrustScore(match.away_participant_id, 2, 'played_on_time');
        } catch (e) { }

        // Post-match interview prompt if 5+ goals scored
        try {
          maybeRequestPostMatchInterview({
            match,
            homeScore: match.home_score,
            awayScore: match.away_score,
            isPlayoff: false
          }).catch(() => {});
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
        ? pickLang(langCode, 'Hozir', 'Now', 'Agora')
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
      const formatLeagueFor = (langCode) => pickLang(langCode, `${leagueCodeUpper} Liga`, `League ${leagueCodeUpper}`, `Liga ${leagueCodeUpper}`);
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

  // Callback query: Skip post-match interview
  bot.action('skip_interview', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    interviewSessions.delete(uid);
    await ctx.answerCbQuery("O'tkazib yuborildi").catch(() => {});
    await ctx.editMessageText("⏭ Intervyu o'tkazib yuborildi. Keyingi o'yinlarda omad!").catch(() => {});
  });

  // Callback query: Admin approves & publishes AI Channel Draft (`📤 Kanalga chiqarish`)
  bot.action(/^ai_pub_draft:(\d+)$/, async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) {
        return ctx.answerCbQuery('⛔ Faqat tasdiqlangan adminlar kanalga chiqara oladi.', { show_alert: true });
      }
      const draftId = parseInt(ctx.match[1], 10);
      const pubRes = await publishChannelDraft(draftId);
      if (!pubRes.ok) {
        return ctx.answerCbQuery(`⚠️ ${pubRes.message}`, { show_alert: true });
      }
      await ctx.answerCbQuery('✅ Kanalga chiqarildi!').catch(() => {});
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] }).catch(() => {});
      await ctx.reply(`✅ Post (#${draftId}) <b>${escapeHtml(pubRes.channel)}</b> kanaliga muvaffaqiyatli chiqarildi!`, { parse_mode: 'HTML' }).catch(() => {});
    } catch (err) {
      console.error('ai_pub_draft xatoligi:', err);
      ctx.answerCbQuery(`❌ Kanalga chiqarishda xatolik: ${err.message}`, { show_alert: true }).catch(() => {});
    }
  });

  // Callback query: Admin cancels AI Channel Draft (`🗑 Bekor qilish`)
  bot.action(/^ai_del_draft:(\d+)$/, async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) {
        return ctx.answerCbQuery('⛔ Ruxsat yo‘q.', { show_alert: true });
      }
      const draftId = parseInt(ctx.match[1], 10);
      cancelChannelDraft(draftId);
      await ctx.answerCbQuery('🗑 Bekor qilindi').catch(() => {});
      await ctx.editMessageText(`🗑 <b>Kanal posti (#${draftId}) bekor qilindi.</b>`, { parse_mode: 'HTML' }).catch(() => {});
    } catch (err) {
      ctx.answerCbQuery('❌ Xatolik.', { show_alert: true }).catch(() => {});
    }
  });

  // Callback query: AI Matchmaker Start (`⏰ Vaqt kelishish`)
  bot.action('mm_start', async (ctx) => {
    try {
      const uid = String(ctx.from?.id || '');
      const lang = getUserLang(db, uid);
      autoLinkParticipantByUsername(ctx.from);
      const part = findUserParticipant(uid);
      if (!part) {
        return ctx.answerCbQuery(pickLang(lang, "Avval ligaga ro'yxatdan o'ting.", 'Please join a league first.', 'Inscreva-se em uma liga primeiro.'), { show_alert: true });
      }
      const league = db.prepare('SELECT id, current_round FROM leagues WHERE id = ?').get(part.league_id);
      const match = db.prepare(`
        SELECT m.*,
          h.player_name as home_name, h.club_name as home_club, h.username as home_username, h.telegram_id as home_tg,
          a.player_name as away_name, a.club_name as away_club, a.username as away_username, a.telegram_id as away_tg
        FROM matches m
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE (m.home_participant_id = ? OR m.away_participant_id = ?)
          AND m.status = 'scheduled'
        ORDER BY CASE WHEN m.round = ? THEN 0 ELSE 1 END, m.round ASC, m.id ASC
        LIMIT 1
      `).get(part.id, part.id, league?.current_round || 1);

      if (!match) {
        return ctx.answerCbQuery(pickLang(lang, "Hozirda vaqt kelishiladigan kutilayotgan o'yiningiz yo'q.", 'No scheduled match to arrange right now.', 'Nenhuma partida pendente para combinar horário.'), { show_alert: true });
      }

      await ctx.answerCbQuery(pickLang(lang, '⏰ Vaqt tugmalari ikkala o‘yinchiga yuborildi!', '⏰ Time options sent to both players!', '⏰ Opções de horário enviadas aos dois jogadores!')).catch(() => {});
      await sendMatchmakerInvites(match, { initiatorTgId: uid });
    } catch (err) {
      console.error('mm_start xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => {});
    }
  });

  // Callback query: AI Matchmaker Multi-Select Time Slot (`mm_slot:<matchId>:<HH:MM>`)
  bot.action(/^mm_slot:(\d+):(20:00|21:00|22:00|22:30)$/, async (ctx) => {
    try {
      const uid = String(ctx.from?.id || '');
      const lang = getUserLang(db, uid);
      const matchId = parseInt(ctx.match[1], 10);
      const slot = ctx.match[2];

      const match = db.prepare(`
        SELECT m.*,
          h.player_name as home_name, h.club_name as home_club, h.username as home_username, h.telegram_id as home_tg,
          a.player_name as away_name, a.club_name as away_club, a.username as away_username, a.telegram_id as away_tg
        FROM matches m
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.id = ?
      `).get(matchId);

      if (!match || match.status !== 'scheduled') {
        return ctx.answerCbQuery(pickLang(lang, "Bu o'yin endi vaqt kelishish bosqichida emas.", 'This match is no longer open for scheduling.', 'Esta partida não está mais aberta para agendamento.'), { show_alert: true });
      }

      const isHome = String(match.home_tg) === uid;
      const isAway = String(match.away_tg) === uid;
      if (!isHome && !isAway) {
        return ctx.answerCbQuery('⛔ Faqat shu o‘yin ishtirokchilari tanlay oladi.', { show_alert: true });
      }

      const side = isHome ? 'home' : 'away';
      const voteRes = recordMatchmakerVote(matchId, side, slot);

      if (voteRes.matched) {
        const hClub = escapeHtml(match.home_club || match.home_name || 'Mezbon');
        const aClub = escapeHtml(match.away_club || match.away_name || 'Mehmon');
        const confirmedText =
          `✅ <b>Vaqt kelishildi: ${escapeHtml(voteRes.agreedTime)}!</b>\n\n` +
          `⚔️ <b>${hClub}</b> vs <b>${aClub}</b> (${match.round}-tur)\n` +
          `⏰ O'yindan 15 daqiqa oldin bot ikkalangizni ham uyg'otadi!`;

        await ctx.answerCbQuery(`✅ Vaqt kelishildi: ${voteRes.agreedTime}!`).catch(() => {});
        await ctx.editMessageText(confirmedText, {
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[createAppButton('📱 O‘yinni ochish', `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]]
          }
        }).catch(() => {});

        // Also notify opponent immediately
        const oppTg = isHome ? String(match.away_tg || '').trim() : String(match.home_tg || '').trim();
        if (/^\d+$/.test(oppTg) && oppTg !== uid) {
          const { sendTelegramNotification } = require('./services/botNotifier');
          sendTelegramNotification(oppTg, confirmedText, {
            inline_keyboard: [[createAppButton('📱 O‘yinni ochish', `${config.miniAppUrl}?match_id=${matchId}&view=matches`)]]
          }).catch(() => {});
        }
        return;
      }

      // Not matched yet -> update this player's checkmarks on keyboard
      const mySelected = side === 'home' ? voteRes.homeSlots : voteRes.awaySlots;
      await ctx.answerCbQuery(
        mySelected.includes(slot)
          ? pickLang(lang, `✅ ${slot} tanlandi — raqib tanlovi kutilmoqda`, `✅ ${slot} selected`, `✅ ${slot} selecionado`)
          : pickLang(lang, `⬜ ${slot} bekor qilindi`, `⬜ ${slot} unselected`, `⬜ ${slot} desmarcado`)
      ).catch(() => {});

      await ctx.editMessageReplyMarkup(buildMatchmakerKeyboard(matchId, mySelected)).catch(() => {});
    } catch (err) {
      console.error('mm_slot callback xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => {});
    }
  });

  // Callback query: 23:30 Night Referee 1-click match decision (Admin-only)
  bot.action(/^nr_res:(\d+):(home|away|zero)$/, async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) {
        return ctx.answerCbQuery('⛔ Faqat tasdiqlangan adminlar qaror chiqara oladi.', { show_alert: true });
      }

      const matchId = parseInt(ctx.match[1], 10);
      const decision = ctx.match[2]; // 'home' | 'away' | 'zero'

      const match = db.prepare(`
        SELECT m.*,
          l.code as league_code, l.name as league_name,
          h.player_name as home_name, h.club_name as home_club, h.telegram_id as home_tg, COALESCE(h.tech_losses, 0) as home_tech_losses,
          a.player_name as away_name, a.club_name as away_club, a.telegram_id as away_tg, COALESCE(a.tech_losses, 0) as away_tech_losses
        FROM matches m
        JOIN leagues l ON m.league_id = l.id
        JOIN participants h ON m.home_participant_id = h.id
        JOIN participants a ON m.away_participant_id = a.id
        WHERE m.id = ?
      `).get(matchId);

      if (!match) {
        return ctx.answerCbQuery('❌ Uchrashuv topilmadi.', { show_alert: true });
      }
      if (match.status === 'finished') {
        return ctx.answerCbQuery('✅ Bu o‘yin allaqachon yakunlangan.', { show_alert: true });
      }

      const hScore = decision === 'home' ? 3 : 0;
      const aScore = decision === 'away' ? 3 : 0;
      const reasonTxt = decision === 'zero'
        ? 'Tungi Sudya (23:30): 0:0'
        : `Tungi Sudya (23:30): Texnik g'alaba ${hScore}:${aScore}`;

      db.prepare(`
        UPDATE matches
        SET home_score = ?, away_score = ?, status = 'finished',
            home_confirmed = 1, away_confirmed = 1,
            dispute_reason = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(hScore, aScore, reasonTxt, matchId);

      try {
        const { settlePredictions } = require('./routes/results');
        if (typeof settlePredictions === 'function') settlePredictions(matchId, hScore, aScore);
      } catch (e) {}

      if (decision === 'home' || decision === 'away') {
        const loserIsHome = decision === 'away';
        const loserId = loserIsHome ? match.home_participant_id : match.away_participant_id;
        const loserTg = loserIsHome ? match.home_tg : match.away_tg;
        const nextTL = (Number(loserIsHome ? match.home_tech_losses : match.away_tech_losses) || 0) + 1;
        db.prepare('UPDATE participants SET tech_losses = ? WHERE id = ?').run(nextTL, loserId);
        try { updateTrustScore(loserId, -15, 'tech_loss'); } catch (e) {}
        try {
          const { notifyTechnicalLoss } = require('./services/notificationsService');
          notifyTechnicalLoss({ telegramId: loserTg, roundNumber: match.round, techLossesTotal: nextTL }).catch(() => {});
        } catch (e) {}
      }

      const { broadcast, broadcastMatchEvent } = require('./services/websocket');
      broadcastMatchEvent(matchId, { status: 'finished', home_score: hScore, away_score: aScore, home_confirmed: 1, away_confirmed: 1 });
      broadcast({ type: 'standings_updated', leagueId: match.league_id });

      const { checkAndAdvanceRound } = require('./services/roundManager');
      checkAndAdvanceRound(match.league_id);
      scheduleNeonSync('night_referee_decision');

      const hClub = escapeHtml(match.home_club || match.home_name);
      const aClub = escapeHtml(match.away_club || match.away_name);
      await ctx.answerCbQuery(`✅ ${hScore}:${aScore} yozildi!`).catch(() => {});
      await ctx.editMessageText(
        `✅ <b>Tungi Sudya qarori bajarildi (${escapeHtml(match.league_code || 'A')} Liga • ${match.round}-tur)</b>\n\n` +
        `⚽ <b>${hClub}</b>  <b>${hScore} : ${aScore}</b>  <b>${aClub}</b>\n` +
        `📝 <i>${escapeHtml(reasonTxt)}</i>`,
        { parse_mode: 'HTML' }
      ).catch(() => {});
    } catch (err) {
      console.error('nr_res callback xatoligi:', err);
      ctx.answerCbQuery('❌ Xatolik yuz berdi.', { show_alert: true }).catch(() => {});
    }
  });

  // Callback query: 1-click Inactive Player ("Uyquchi") -> Waitlist Swap (Admin-only)
  bot.action(/^nr_swap:(\d+):(\d+):(wr|p):(\d+)$/, async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) {
        return ctx.answerCbQuery('⛔ Faqat tasdiqlangan adminlar almashtira oladi.', { show_alert: true });
      }

      const leagueId = parseInt(ctx.match[1], 10);
      const inactivePid = parseInt(ctx.match[2], 10);
      const waitSource = ctx.match[3]; // 'wr' | 'p'
      const waitId = parseInt(ctx.match[4], 10);

      const inactiveRow = db.prepare('SELECT * FROM participants WHERE id = ? AND league_id = ?').get(inactivePid, leagueId);
      if (!inactiveRow || inactiveRow.status !== 'active') {
        return ctx.answerCbQuery('ℹ️ Bu o‘yinchi allaqachon almashtirilgan yoki faol emas.', { show_alert: true });
      }

      let swapTitle = '';
      if (waitSource === 'wr') {
        const wr = db.prepare("SELECT * FROM waiting_room WHERE id = ? AND status = 'waiting'").get(waitId);
        if (!wr) {
          return ctx.answerCbQuery('⚠️ Waitlist nomzodi allaqachon boshqa joyga o‘tgan.', { show_alert: true });
        }
        vacateLeagueSlot(inactivePid);
        const claimed = claimVacantSlot(
          { id: wr.telegram_id, username: wr.username, first_name: wr.first_name },
          { slotId: inactivePid }
        );
        swapTitle = `${claimed.participant.player_name} (${claimed.participant.club_name || inactiveRow.club_name})`;
        try {
          const { sendTelegramNotification } = require('./services/botNotifier');
          if (/^\d+$/.test(String(wr.telegram_id))) {
            sendTelegramNotification(
              String(wr.telegram_id),
              `🎉 <b>Tabriklaymiz!</b> Siz kutish ro'yxatidan <b>${escapeHtml(claimed.league.name)}</b> (${escapeHtml(claimed.participant.club_name || 'jamoa')}) ga qo'shildingiz! O'yinlarni darhol davom ettirishingiz mumkin.`,
              { inline_keyboard: [[createAppButton('📱 Turnirni ochish', config.miniAppUrl)]] }
            ).catch(() => {});
          }
        } catch (e) {}
      } else {
        const waitP = db.prepare("SELECT * FROM participants WHERE id = ? AND league_id = ? AND status = 'waitlist'").get(waitId, leagueId);
        if (!waitP) {
          return ctx.answerCbQuery('⚠️ Kutish ro‘yxatidagi o‘yinchi topilmadi.', { show_alert: true });
        }
        const rep = replaceLeagueSlot(leagueId, inactivePid, waitP.id);
        swapTitle = `${rep.newPlayer.player_name} (${rep.newPlayer.club_name || inactiveRow.club_name})`;
      }

      const { broadcast } = require('./services/websocket');
      broadcast({ type: 'standings_updated', leagueId });
      scheduleNeonSync('night_referee_swap');

      await ctx.answerCbQuery('✅ Muvaffaqiyatli almashtirildi!').catch(() => {});
      await ctx.editMessageText(
        `✅ <b>Uyquchi o'yinchi almashtirildi!</b>\n\n` +
        `😴 Chiqarildi: <b>${escapeHtml(inactiveRow.club_name || inactiveRow.player_name)}</b> (${escapeHtml(inactiveRow.player_name)})\n` +
        `⚡ Qo'shildi: <b>${escapeHtml(swapTitle)}</b>\n` +
        `📌 Barcha qolgan turlar yangi o'yinchiga o'tkazildi.`,
        { parse_mode: 'HTML' }
      ).catch(() => {});
    } catch (err) {
      console.error('nr_swap callback xatoligi:', err);
      ctx.answerCbQuery(`❌ ${err.message || 'Xatolik'}`, { show_alert: true }).catch(() => {});
    }
  });

  // Callback query: 1-click Vacate Inactive Player Slot (Admin-only)
  bot.action(/^nr_vacate:(\d+):(\d+)$/, async (ctx) => {
    try {
      const adminId = String(ctx.from?.id || '');
      if (!isBotAdmin(adminId)) {
        return ctx.answerCbQuery('⛔ Faqat tasdiqlangan adminlar slotni bo‘shata oladi.', { show_alert: true });
      }
      const leagueId = parseInt(ctx.match[1], 10);
      const inactivePid = parseInt(ctx.match[2], 10);
      const res = vacateLeagueSlot(inactivePid);
      const { broadcast } = require('./services/websocket');
      broadcast({ type: 'standings_updated', leagueId });
      scheduleNeonSync('night_referee_vacate');

      await ctx.answerCbQuery('✅ Slot bo‘shatildi!').catch(() => {});
      await ctx.editMessageText(
        `🔓 <b>Slot bo'shatildi!</b>\n\n` +
        `🏆 <b>${escapeHtml(res.league?.name || 'Liga')}</b> — <b>${escapeHtml(res.slot?.club_name || 'Jamoa')}</b> endi yangi o'yinchilar kirishi uchun ochiq.`,
        { parse_mode: 'HTML' }
      ).catch(() => {});
    } catch (err) {
      console.error('nr_vacate callback xatoligi:', err);
      ctx.answerCbQuery(`❌ ${err.message || 'Xatolik'}`, { show_alert: true }).catch(() => {});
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

  // Listen to photo uploads sent directly to the bot (STRICTLY PRIVATE CHATS FOR PLAYERS ONLY!
  // Admins are handled 100% by Admin Boss AI in `bot.on('message')` above!)
  bot.on('photo', async (ctx) => {
    if (ctx.chat?.type !== 'private') return;
    const telegramId = String(ctx.from.id);
    if (isBotAdmin(telegramId)) return;

    const incomingPhotoCaption = String(ctx.message?.caption || '').trim();
    const allPhotos = Array.isArray(ctx.message?.photo) ? ctx.message.photo : [];
    const largestIncomingPhoto = allPhotos.length > 0 ? allPhotos[allPhotos.length - 1] : null;

    // MANDATORY PERSISTENCE (Section 1.1): Save every player's photo `file_id` to `support_chat_logs`
    // IMMEDIATELY regardless of whether a support ticket is opened or OCR/Vision runs!
    const savedPhotoLog = largestIncomingPhoto?.file_id ? safeLogSupportChat({
      telegramId,
      username: ctx.from?.username || '',
      playerName: ctx.from?.first_name || '',
      role: 'user',
      messageType: 'photo',
      text: incomingPhotoCaption || '[Skrinshot yuborildi]',
      translatedUz: '',
      mediaFileId: largestIncomingPhoto.file_id
    }) : null;

    // Smart Always-On Router for photos sent in private DM:
    // Activates whenever user has an active support session OR sent a caption with the photo (works without clicking /start or Support button!)
    // 1) Explicit score in caption (e.g. "3-1", "2:0", "yutdim 4-2") OR awaitingScoreScreenshot / active pendingScoreFlow -> AI Score Submission flow
    // 2) Otherwise (Telegram chat screenshot, dispute/complaint, "raqib yozmayapti", "internet uzildi", "svet o'chdi",
    //    accidental reject, or question caption) -> Gemini Vision Multimodal Live Admin Judge!
    if (ctx.chat?.type === 'private' && (supportSessions.has(telegramId) || incomingPhotoCaption.length > 0)) {
      if (db.upsertBotUser(ctx.from)) {
        scheduleNeonSync('dm_photo_upsert_user');
      }
      let sSess = supportSessions.get(telegramId);
      if (!sSess || Date.now() - (sSess.updatedAt || 0) > 2 * 60 * 60 * 1000) {
        sSess = {
          active: true,
          awaitingAdminMessage: false,
          awaitingScoreScreenshot: false,
          lastUserMessage: '',
          lastAiSummary: '',
          lastPhotoFileId: null,
          escalatedTicketId: null,
          updatedAt: Date.now()
        };
        supportSessions.set(telegramId, sSess);
      }
      if (sSess) {
        const lang = getUserLang(db, telegramId);
        const caption = incomingPhotoCaption;
        const photos = ctx.message.photo || [];
        const highestPhoto = photos[photos.length - 1];

        const looksLikeDisputeOrJudgeCaption = /\b(texnik|w\.?o\.?|wo\b|walkover|nizo|bahsli|shikoyat|rad\s*et|adashib|yozmayapti|javob\s*bermayapti|kirmadi|kirmayapti|internet|svet|uzildi|dispute|complaint|chat|skrinshot|screenshot|nima\s*qilay|win\b|qaror)\b/i.test(caption);
        const hasExplicitScoreCaption = Boolean(
          caption &&
          !looksLikeDisputeOrJudgeCaption &&
          /(?:^|[^\d])(\d{1,2})\s*[:\-–xX]\s*(\d{1,2})(?:$|[^\d])/.test(caption) &&
          !/\b(2[0-3]\s*:\s*[0-5]\d)\b/.test(caption)
        );
        const isAwaitingScoreFlow = Boolean(
          sSess.awaitingScoreScreenshot ||
          (sSess.pendingScoreFlow && Date.now() - (sSess.pendingScoreFlow.updatedAt || 0) < 20 * 60 * 1000)
        );

        try {
          autoLinkParticipantByUsername(ctx.from);

          if (hasExplicitScoreCaption || isAwaitingScoreFlow) {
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
            sSess.awaitingScoreScreenshot = false;
            sSess.updatedAt = Date.now();

            const evalRes = evaluateAiMatchSubmission(telegramId, {
              rawText: caption,
              lang,
              screenshotUrl: archived.url
            });
            supportSessions.set(telegramId, sSess);
            await sendAiScoreEvaluation(ctx, sSess, evalRes, lang);
            return;
          }

          // Vision Multimodal Live Admin Judge path!
          ctx.sendChatAction('typing').catch(() => {});
          const dl = await downloadTelegramPhotoBase64(ctx.telegram, photos);
          if (!dl || !dl.base64) {
            throw new Error('Could not download photo from Telegram');
          }

          const judgePrompt = caption || pickLang(
            lang,
            "Skrinshotni ko'rib vaziyat bo'yicha aniq admin qarorini chiqarib bering.",
            'Inspect this screenshot and give a clear league admin ruling.',
            'Analise este print e dê a decisão oficial como admin da liga.'
          );

          const aiRes = await askSupportAi(telegramId, judgePrompt, ctx.from, {
            imageBase64: dl.base64,
            imageMimeType: dl.mimeType,
            isGroup: false
          });

          sSess.lastUserMessage = caption || '[Skrinshot yuborildi]';
          sSess.lastAiSummary = aiRes.summary || sSess.lastUserMessage;
          sSess.lastPhotoFileId = dl.fileId;
          sSess.lastVoiceFileId = null;
          sSess.lastDetectedLang = aiRes.detectedLang || lang;
          sSess.lastTranslatedUz = aiRes.translatedUz || '';
          sSess.escalatedTicketId = null;
          sSess.updatedAt = Date.now();

          // Update saved photo log with Uzbek translation (avoid duplicate user row!) + save AI Judge reply
          if (savedPhotoLog && savedPhotoLog.id) {
            if (aiRes.translatedUz) {
              db.updateSupportChatLogTranslation(savedPhotoLog.id, { translatedUz: aiRes.translatedUz });
              scheduleNeonSync('chat_log');
            }
          } else {
            safeLogSupportChat({
              telegramId,
              username: ctx.from?.username || '',
              playerName: ctx.from?.first_name || '',
              role: 'user',
              messageType: 'photo',
              text: caption || '[Skrinshot yuborildi]',
              translatedUz: aiRes.translatedUz || '',
              mediaFileId: dl.fileId
            });
          }
          safeLogSupportChat({
            telegramId,
            username: ctx.from?.username || '',
            playerName: ctx.from?.first_name || '',
            role: 'assistant',
            messageType: 'text',
            text: aiRes.reply || ''
          });

          let replyBody = formatSafeTelegramHtml(aiRes.reply);
          if (!aiRes.limitReached) {
            replyBody += pickLang(
              lang,
              `\n\n<i>Bugungi AI savollar: ${aiRes.used}/${aiRes.limit}</i>`,
              `\n\n<i>Daily AI usage: ${aiRes.used}/${aiRes.limit}</i>`,
              `\n\n<i>Uso diário de IA: ${aiRes.used}/${aiRes.limit}</i>`
            );
          }

          if (aiRes.escalate) {
            const ticket = await escalateToLiveAdmins(ctx, {
              user: ctx.from,
              userMessage: caption || '[Skrinshot yuborildi]',
              aiSummary: aiRes.summary || 'Skrinshot bo\'yicha jonli admin tekshiruvi',
              photoFileId: dl.fileId,
              detectedLang: aiRes.detectedLang || lang,
              translatedUz: aiRes.translatedUz || ''
            });
            sSess.escalatedTicketId = ticket.id;
            replyBody += pickLang(
              lang,
              `\n\n🚨 <b>Skrinshot va murojaatingiz jonli adminga uzatildi (#${ticket.id}).</b> Tez orada shu yerda javob olasiz.`,
              `\n\n🚨 <b>Your screenshot and ticket have been forwarded to Live Admin (#${ticket.id}).</b> Wait for their reply right here.`,
              `\n\n🚨 <b>Seu print e solicitação foram encaminhados ao Admin ao vivo (#${ticket.id}).</b> Aguarde a resposta aqui mesmo.`
            );
          }

          supportSessions.set(telegramId, sSess);
          try {
            await ctx.reply(replyBody, {
              parse_mode: 'HTML',
              reply_markup: getSupportReplyMarkup(lang)
            });
          } catch (htmlErr) {
            await ctx.reply(replyBody.replace(/<[^>]+>/g, ''), {
              reply_markup: getSupportReplyMarkup(lang)
            });
          }
          return;
        } catch (photoErr) {
          console.error('Support mode skrinshot yuklash xatosi:', photoErr.message);
          if (typeof db.logSystemError === 'function') {
            db.logSystemError('bot', 'support_photo_upload', photoErr.message, photoErr.stack || '');
          }
          await ctx.reply(
            pickLang(
              lang,
              "❌ Skrinshotni qayta ishlashda xatolik yuz berdi. Qayta yuboring yoki vaziyatni matn bilan yozing.",
              '❌ Error processing the screenshot. Please send it again or describe the issue in text.',
              '❌ Erro ao processar o print. Tente enviar novamente ou descreva o problema por texto.'
            ),
            { reply_markup: getSupportReplyMarkup(lang) }
          );
          return;
        }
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

  // Register BotFather commands (default private + group chats including `/pes`)
  bot.telegram.setMyCommands([
    { command: 'start', description: 'Botni boshlash va Turnirni ochish' },
    { command: 'pes', description: 'AI Admin yordamchidan guruhda yechim olish' },
    { command: 'yordam', description: 'AI Admin / Jonli admin yordami' },
    { command: 'jadval', description: 'Turnir jadvalini ko‘rish' },
    { command: 'oyinim', description: 'Navbatdagi uchrashuvingiz' },
    { command: 'qoidalar', description: 'Rasmiy reglament va video qo‘llanma' },
    { command: 'lang', description: 'Tilni o‘zgartirish (UZ / EN / PT)' },
    { command: 'help', description: 'Yordam va buyruqlar ro‘yxati' }
  ]).catch((err) => {
    console.warn('setMyCommands (default) xatoligi:', err.message);
  });

  bot.telegram.setMyCommands([
    { command: 'pes', description: 'AI Admin yordamchidan guruhda yechim olish' },
    { command: 'jadval', description: 'Turnir jadvalini ko‘rish' },
    { command: 'qoidalar', description: 'Rasmiy reglament va qo‘llanma' }
  ], { scope: { type: 'all_group_chats' } }).catch((err) => {
    console.warn('setMyCommands (groups) xatoligi:', err.message);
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
