const { WebSocketServer } = require('ws');
const config = require('../config');
const { validateTelegramInitData } = require('../middleware/auth');

let wss = null;

function isLocalhostReq(req) {
  const host = String(req?.headers?.host || '').toLowerCase();
  return host.startsWith('localhost') || host.startsWith('127.0.0.1');
}

function initWebSocket(server) {
  wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.telegramId = null;
    ws._isLocalReq = isLocalhostReq(req);

    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (message) => {
      try {
        const data = JSON.parse(message);
        if (data.type === 'subscribe_match') {
          ws.matchId = data.matchId;
        } else if (data.type === 'auth') {
          // Authenticate socket owner strictly via cryptographically verified Telegram initData
          if (data.initData && config.botToken) {
            const user = validateTelegramInitData(data.initData, config.botToken);
            if (user && user.id !== undefined && user.id !== null) {
              ws.telegramId = String(user.id).trim();
            }
          } else if (ws._isLocalReq && data.devTelegramId && /^\d+$/.test(String(data.devTelegramId))) {
            ws.telegramId = String(data.devTelegramId).trim();
          }
        }
      } catch (e) {
        // ignore invalid json
      }
    });

    // Send connection established confirmation
    ws.send(JSON.stringify({ type: 'connected', time: Date.now() }));
  });

  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30000);

  wss.on('close', () => {
    clearInterval(interval);
  });
}

function broadcast(data) {
  if (!wss) return;
  const payload = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === 1) { // OPEN
      client.send(payload);
    }
  });
}

function sendToUser(telegramId, data) {
  if (!wss || !telegramId) return 0;
  const target = String(telegramId).trim();
  if (!target) return 0;
  const payload = JSON.stringify(data);
  let sent = 0;
  wss.clients.forEach((client) => {
    if (client.readyState === 1 && String(client.telegramId || '') === target) {
      try {
        client.send(payload);
        sent++;
      } catch (e) {}
    }
  });
  return sent;
}

function broadcastMatchEvent(matchId, eventData) {
  if (!wss) return;
  const payload = JSON.stringify({ type: 'match_event', matchId, ...eventData });
  wss.clients.forEach((client) => {
    if (client.readyState === 1 && (client.matchId === matchId || !client.matchId)) {
      client.send(payload);
    }
  });
}

module.exports = {
  initWebSocket,
  broadcast,
  sendToUser,
  broadcastMatchEvent
};
