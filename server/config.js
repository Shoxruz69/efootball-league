const path = require('path');
require('dotenv').config();

const adminIdsRaw = process.env.ADMIN_TELEGRAM_IDS || process.env.ADMIN_ID || '123456789';
const adminPasswordRaw = process.env.ADMIN_PASSWORD || process.env.ADMIN_SECRET_KEY || 'efootball_admin_2026';

module.exports = {
  port: process.env.PORT || 3000,
  botToken: process.env.BOT_TOKEN || '',
  adminId: adminIdsRaw.split(',').map(s => s.trim()).filter(Boolean),
  adminPassword: adminPasswordRaw.trim(),
  adminSecretKey: adminPasswordRaw.trim(),
  miniAppUrl: process.env.MINI_APP_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000',
  ngrokAuthToken: process.env.NGROK_AUTHTOKEN || process.env.NGROK_AUTH_TOKEN || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  uploadDir: path.resolve(__dirname, '..', process.env.UPLOAD_DIR || 'uploads'),
  entryFeeUzs: parseInt(process.env.ENTRY_FEE_UZS, 10) || 20000,
  entryFeeKgs: parseInt(process.env.ENTRY_FEE_KGS, 10) || 150,
  uzsCardNumber: (process.env.UZS_CARD_NUMBER || '').trim(),
  uzsCardOwner: (process.env.UZS_CARD_OWNER || '').trim(),
  kgsCardNumber: (process.env.KGS_CARD_NUMBER || '').trim(),
  kgsCardOwner: (process.env.KGS_CARD_OWNER || '').trim()
};
