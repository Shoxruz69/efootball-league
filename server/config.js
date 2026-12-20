const path = require('path');
require('dotenv').config();

const DEFAULT_ADMIN_IDS = ['6876312568', '103037146'];
const envAdminIds = [
  process.env.ADMIN_TELEGRAM_IDS,
  process.env.ADMIN_IDS,
  process.env.ADMIN_ID
]
  .filter(Boolean)
  .join(',')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const adminIdsList = Array.from(new Set([...DEFAULT_ADMIN_IDS, ...envAdminIds]));
const adminPasswordRaw = process.env.ADMIN_PASSWORD || process.env.ADMIN_SECRET_KEY || 'efootball_admin_2026';

module.exports = {
  port: process.env.PORT || 3000,
  botToken: process.env.BOT_TOKEN || '',
  adminId: adminIdsList,
  adminPassword: adminPasswordRaw.trim(),
  adminSecretKey: adminPasswordRaw.trim(),
  miniAppUrl: (process.env.MINI_APP_URL || process.env.WEBAPP_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000').trim(),
  guideVideoFileId: (process.env.GUIDE_VIDEO_FILE_ID || '').trim(),
  ngrokAuthToken: process.env.NGROK_AUTHTOKEN || process.env.NGROK_AUTH_TOKEN || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  uploadDir: path.resolve(__dirname, '..', process.env.UPLOAD_DIR || 'uploads'),
  entryFeeUzs: parseInt(process.env.ENTRY_FEE_UZS, 10) || 20000,
  entryFeeKgs: parseInt(process.env.ENTRY_FEE_KGS, 10) || 150,
  uzsCardNumber: (process.env.UZS_CARD_NUMBER || '').trim(),
  uzsCardOwner: (process.env.UZS_CARD_OWNER || '').trim(),
  kgsCardNumber: (process.env.KGS_CARD_NUMBER || '').trim(),
  kgsCardOwner: (process.env.KGS_CARD_OWNER || '').trim(),
  // Mandatory Subscription (Channel + Group)
  forceSubscriptionEnabled: process.env.FORCE_SUBSCRIPTION_ENABLED !== undefined
    ? (String(process.env.FORCE_SUBSCRIPTION_ENABLED).toLowerCase() !== 'false' && String(process.env.FORCE_SUBSCRIPTION_ENABLED) !== '0')
    : true,
  requiredChannel: (process.env.REQUIRED_CHANNEL || '@EfootballLeagueUz').trim(),
  requiredChannelUrl: (process.env.REQUIRED_CHANNEL_URL || 'https://t.me/EfootballLeagueUz').trim(),
  requiredGroupId: (process.env.REQUIRED_GROUP_ID || '-1001948538816').trim(),
  requiredGroupUrl: (process.env.REQUIRED_GROUP_URL || '').trim(),
  // Waiting Room (Kutuv zali) & Updated VIP Prices
  waitingRoomLimit: parseInt(process.env.WAITING_ROOM_LIMIT, 10) || 50,
  vipHalfPriceUzs: parseInt(process.env.VIP_HALF_PRICE_UZS, 10) || 10000,
  vipSeasonPriceUzs: parseInt(process.env.VIP_SEASON_PRICE_UZS, 10) || 20000,
  // Optional allowlist of Telegram channel/group chat IDs for AI Daily Learning (empty = all admin chats)
  communityChatIds: String(process.env.COMMUNITY_CHAT_IDS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
};
