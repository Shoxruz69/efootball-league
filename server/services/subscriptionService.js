/**
 * Mandatory Subscription Verification Service (Official Channel + Group)
 * - Uses Telegram Bot API `getChatMember` checking statuses: 'member', 'administrator', 'creator'
 * - Admins (`isAdmin === true`) always bypass subscription gates automatically
 * - Configurable via .env defaults + live Admin Panel overrides stored in `system_settings`
 */
const db = require('../db');
const config = require('../config');
const { getBotInstance } = require('./botNotifier');

const VALID_MEMBER_STATUSES = new Set(['member', 'administrator', 'creator']);
const positiveCache = new Map(); // tgId -> { expiresAt, payload }
const CACHE_TTL_MS = 15000;

function normalizeChannelUrl(chatId, rawUrl) {
  const cleanUrl = String(rawUrl || '').trim();
  if (cleanUrl && /^https?:\/\//i.test(cleanUrl)) return cleanUrl;
  const cleanId = String(chatId || '').trim();
  if (cleanId.startsWith('@')) {
    return `https://t.me/${cleanId.slice(1)}`;
  }
  return '';
}

function getSubscriptionSettings() {
  const rawEnabled = db.getSystemSetting('force_sub_enabled', null);
  const enabled = rawEnabled !== null
    ? (String(rawEnabled) !== '0' && String(rawEnabled).toLowerCase() !== 'false')
    : Boolean(config.forceSubscriptionEnabled);

  const rawChanId = db.getSystemSetting('required_channel_id', null);
  const rawChanUrl = db.getSystemSetting('required_channel_url', null);
  const rawGrpId = db.getSystemSetting('required_group_id', null);
  const rawGrpUrl = db.getSystemSetting('required_group_url', null);

  const channel_id = rawChanId !== null ? String(rawChanId).trim() : String(config.requiredChannel || '@efootballleagueuz').trim();
  const channel_url = normalizeChannelUrl(channel_id, rawChanUrl !== null ? rawChanUrl : config.requiredChannelUrl);

  const group_id = rawGrpId !== null ? String(rawGrpId).trim() : String(config.requiredGroupId || '').trim();
  const group_url = normalizeChannelUrl(group_id, rawGrpUrl !== null ? rawGrpUrl : config.requiredGroupUrl);

  return {
    enabled,
    channel_id,
    channel_url,
    group_id,
    group_url
  };
}

function setSubscriptionSettings({ enabled, channel_id, channel_url, group_id, group_url } = {}) {
  const cur = getSubscriptionSettings();
  const nextEnabled = typeof enabled === 'boolean' ? enabled : cur.enabled;
  const nextChanId = channel_id !== undefined ? String(channel_id || '').trim() : cur.channel_id;
  const nextChanUrl = channel_url !== undefined
    ? normalizeChannelUrl(nextChanId, channel_url)
    : normalizeChannelUrl(nextChanId, cur.channel_url);
  const nextGrpId = group_id !== undefined ? String(group_id || '').trim() : cur.group_id;
  const nextGrpUrl = group_url !== undefined
    ? normalizeChannelUrl(nextGrpId, group_url)
    : normalizeChannelUrl(nextGrpId, cur.group_url);

  const tx = db.transaction(() => {
    db.setSystemSetting('force_sub_enabled', nextEnabled ? '1' : '0');
    db.setSystemSetting('required_channel_id', nextChanId);
    db.setSystemSetting('required_channel_url', nextChanUrl);
    db.setSystemSetting('required_group_id', nextGrpId);
    db.setSystemSetting('required_group_url', nextGrpUrl);
  });
  tx();

  positiveCache.clear();
  return getSubscriptionSettings();
}

async function checkSingleChatMember(bot, chatId, numericUserId) {
  const target = String(chatId || '').trim();
  if (!target) {
    return { configured: false, subscribed: true, status: 'not_configured' };
  }
  try {
    const member = await bot.telegram.getChatMember(target, numericUserId);
    const status = String(member?.status || '').toLowerCase();
    const isOk = VALID_MEMBER_STATUSES.has(status) || (status === 'restricted' && member?.is_member === true);
    return { configured: true, subscribed: isOk, status };
  } catch (err) {
    const msg = String(err?.message || '');
    console.warn(`[Subscription] getChatMember(${target}, ${numericUserId}) xatoligi: ${msg}`);
    // If the user is simply not found in chat -> not subscribed.
    // If bot itself is misconfigured / kicked / chat not found -> do not break the whole app!
    if (/user not found|participant_id_invalid|user_not_participant/i.test(msg)) {
      return { configured: true, subscribed: false, status: 'left', error: msg };
    }
    return { configured: true, subscribed: true, status: 'check_skipped_error', error: msg };
  }
}

async function checkUserSubscription(telegramId, { isAdmin = false, forceRefresh = false } = {}) {
  const settings = getSubscriptionSettings();
  const tgStr = String(telegramId || '').trim();

  const baseInfo = {
    enabled: settings.enabled,
    channel: {
      id: settings.channel_id,
      url: settings.channel_url,
      configured: Boolean(settings.channel_id),
      subscribed: true
    },
    group: {
      id: settings.group_id,
      url: settings.group_url,
      configured: Boolean(settings.group_id),
      subscribed: true
    }
  };

  if (isAdmin) {
    return { ...baseInfo, subscribed: true, bypassed: true, missing: [] };
  }

  if (!settings.enabled || (!settings.channel_id && !settings.group_id)) {
    return { ...baseInfo, subscribed: true, bypassed: true, missing: [] };
  }

  if (!/^\d+$/.test(tgStr)) {
    return { ...baseInfo, subscribed: true, bypassed: true, missing: [] };
  }

  if (!forceRefresh) {
    const cached = positiveCache.get(tgStr);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }
  }

  const bot = getBotInstance();
  if (!bot) {
    // Local dev without BOT_TOKEN: do not block
    return { ...baseInfo, subscribed: true, bypassed: true, simulated: true, missing: [] };
  }

  const numericId = Number(tgStr);
  const [chanRes, grpRes] = await Promise.all([
    checkSingleChatMember(bot, settings.channel_id, numericId),
    checkSingleChatMember(bot, settings.group_id, numericId)
  ]);

  const missing = [];
  if (chanRes.configured && !chanRes.subscribed) {
    missing.push({ type: 'channel', id: settings.channel_id, url: settings.channel_url });
  }
  if (grpRes.configured && !grpRes.subscribed) {
    missing.push({ type: 'group', id: settings.group_id, url: settings.group_url });
  }

  const payload = {
    enabled: true,
    subscribed: missing.length === 0,
    bypassed: false,
    missing,
    channel: {
      id: settings.channel_id,
      url: settings.channel_url,
      configured: chanRes.configured,
      subscribed: chanRes.subscribed,
      status: chanRes.status
    },
    group: {
      id: settings.group_id,
      url: settings.group_url,
      configured: grpRes.configured,
      subscribed: grpRes.subscribed,
      status: grpRes.status
    }
  };

  if (payload.subscribed) {
    positiveCache.set(tgStr, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
  } else {
    positiveCache.delete(tgStr);
  }

  return payload;
}

module.exports = {
  getSubscriptionSettings,
  setSubscriptionSettings,
  checkUserSubscription,
  normalizeChannelUrl
};
