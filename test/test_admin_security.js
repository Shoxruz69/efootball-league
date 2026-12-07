const http = require('http');
const crypto = require('crypto');
const config = require('../server/config');

const PORT = process.env.TEST_PORT || config.port || 3000;

function makeRequest(options, postData = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: PORT, ...options }, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch (e) {}
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body,
          json
        });
      });
    });

    req.on('error', reject);

    if (postData) {
      req.write(typeof postData === 'string' ? postData : JSON.stringify(postData));
    }
    req.end();
  });
}

function buildSignedInitData(userObj, botToken, authDateSec = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDateSec));
  params.set('query_id', 'AAHdF6IQAAAAAN0XohDhrOrc');
  params.set('user', JSON.stringify(userObj));
  params.sort();

  const dataCheckArr = [];
  for (const [k, v] of params.entries()) {
    dataCheckArr.push(`${k}=${v}`);
  }
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckArr.join('\n')).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

async function runTests() {
  console.log(`=== [SECURITY, PRIVACY & ADMIN AUTOMATED TESTS (port ${PORT})] ===\n`);
  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${message}`);
      failed++;
    }
  }

  try {
    // 1. x-powered-by disabled & CORS check
    const healthRes = await makeRequest({
      path: '/health',
      method: 'GET',
      headers: { Origin: 'https://evil-attacker.example' }
    });
    assert(healthRes.statusCode === 200, 'GET /health returns HTTP 200');
    assert(!healthRes.headers['x-powered-by'], 'X-Powered-By header is disabled');
    assert(!healthRes.headers['access-control-allow-origin'], 'CORS blocks unknown external origin (https://evil-attacker.example)');

    const localCorsRes = await makeRequest({
      path: '/health',
      method: 'GET',
      headers: { Origin: `http://localhost:${PORT}` }
    });
    assert(
      localCorsRes.headers['access-control-allow-origin'] === `http://localhost:${PORT}`,
      'CORS allows localhost origin'
    );

    // 2. Spoofed x-telegram-user WITHOUT x-telegram-init-data MUST fail on /api/participants/me with 401
    const spoofedMe = await makeRequest({
      path: '/api/participants/me',
      method: 'GET',
      headers: {
        'x-telegram-user': JSON.stringify({ id: 10001, first_name: 'Shox', username: 'shox_pro' })
      }
    });
    assert(
      spoofedMe.statusCode === 401 || spoofedMe.statusCode === 403,
      `GET /api/participants/me with x-telegram-user only returns ${spoofedMe.statusCode} (expected 401/403)`
    );

    // 3. Unauthenticated GET /api/participants/me MUST return 401
    const unauthMe = await makeRequest({
      path: '/api/participants/me',
      method: 'GET'
    });
    assert(unauthMe.statusCode === 401, 'GET /api/participants/me without auth returns HTTP 401');

    // 4. Forged x-telegram-init-data with invalid hash MUST return 401
    const forgedInitData = 'auth_date=' + Math.floor(Date.now() / 1000) + '&user=' + encodeURIComponent(JSON.stringify({ id: 10001 })) + '&hash=' + 'a'.repeat(64);
    const forgedRes = await makeRequest({
      path: '/api/participants/me',
      method: 'GET',
      headers: { 'x-telegram-init-data': forgedInitData }
    });
    assert(forgedRes.statusCode === 401, 'GET /api/participants/me with forged HMAC hash returns HTTP 401');

    // 5. Valid & Expired HMAC-SHA256 x-telegram-init-data checks (when BOT_TOKEN is set)
    if (config.botToken) {
      const validInitData = buildSignedInitData({ id: 555555555, first_name: 'Ali', username: 'ali_test' }, config.botToken);
      const validRes = await makeRequest({
        path: '/api/participants/me',
        method: 'GET',
        headers: { 'x-telegram-init-data': validInitData }
      });
      assert(validRes.statusCode === 200 && validRes.json?.success === true, 'Valid HMAC-SHA256 initData authenticates on /api/participants/me (HTTP 200)');
      assert(validRes.json?.isAdmin === false, 'Normal verified Telegram user has isAdmin: false');

      const expiredAuthDate = Math.floor(Date.now() / 1000) - (25 * 60 * 60); // 25 hours old
      const expiredInitData = buildSignedInitData({ id: 555555555, first_name: 'Ali' }, config.botToken, expiredAuthDate);
      const expiredRes = await makeRequest({
        path: '/api/participants/me',
        method: 'GET',
        headers: { 'x-telegram-init-data': expiredInitData }
      });
      assert(expiredRes.statusCode === 401, 'Expired initData (auth_date > 24h) is rejected with HTTP 401');
    } else {
      console.log('  ℹ️ [INFO] BOT_TOKEN empty in env — skipping live positive HMAC initData test');
    }

    // 6. Public /api/participants MUST NOT leak telegram_id
    const pubParticipants = await makeRequest({
      path: '/api/participants',
      method: 'GET'
    });
    assert(pubParticipants.statusCode === 200 && pubParticipants.json?.success === true, 'GET /api/participants returns HTTP 200');
    const allPubParts = [...(pubParticipants.json?.active || []), ...(pubParticipants.json?.waitlist || [])];
    const hasPartTgId = allPubParts.some(p => Object.prototype.hasOwnProperty.call(p, 'telegram_id'));
    assert(!hasPartTgId && !pubParticipants.body.includes('"telegram_id"'), 'GET /api/participants response does NOT contain telegram_id');

    // 7. Public /api/matches/table/standings MUST NOT leak telegram_id
    const pubStandings = await makeRequest({
      path: '/api/matches/table/standings',
      method: 'GET'
    });
    assert(pubStandings.statusCode === 200 && pubStandings.json?.success === true, 'GET /api/matches/table/standings returns HTTP 200');
    const standingsRows = pubStandings.json?.standings || [];
    const hasStandingsTgId = standingsRows.some(s => Object.prototype.hasOwnProperty.call(s, 'telegram_id'));
    assert(!hasStandingsTgId && !pubStandings.body.includes('"telegram_id"'), 'GET /api/matches/table/standings response does NOT contain telegram_id');

    // 8. Public /api/matches MUST NOT leak home_telegram_id / away_telegram_id
    const pubMatches = await makeRequest({
      path: '/api/matches',
      method: 'GET'
    });
    assert(pubMatches.statusCode === 200, 'GET /api/matches returns HTTP 200');
    assert(
      !pubMatches.body.includes('"home_telegram_id"') && !pubMatches.body.includes('"away_telegram_id"'),
      'GET /api/matches response does NOT contain home_telegram_id or away_telegram_id'
    );

    // 9. Admin endpoints require verified admin auth
    const unauthDisputes = await makeRequest({ path: '/api/admin/disputes', method: 'GET' });
    assert(unauthDisputes.statusCode === 403, 'GET /api/admin/disputes without auth is 403 Forbidden');

    const unauthAdminParts = await makeRequest({ path: '/api/admin/participants', method: 'GET' });
    assert(unauthAdminParts.statusCode === 403, 'GET /api/admin/participants without auth is 403 Forbidden');

    const spoofedAdmin = await makeRequest({
      path: '/api/admin/disputes',
      method: 'GET',
      headers: { 'x-telegram-user': JSON.stringify({ id: config.adminId[0] || 123456789, first_name: 'Spoof' }) }
    });
    assert(spoofedAdmin.statusCode === 403, 'Spoofed x-telegram-user header is rejected on /api/admin/disputes with 403');

    // 10. Web Admin Login, Admin Participants (with telegram_id), Logout
    const badLogin = await makeRequest({
      path: '/api/admin/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { password: 'wrong_password_123' });
    assert(badLogin.statusCode === 401, 'POST /api/admin/login with wrong password returns HTTP 401');

    const goodLogin = await makeRequest({
      path: '/api/admin/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }, { password: config.adminPassword });
    assert(goodLogin.statusCode === 200 && Boolean(goodLogin.json?.token), 'POST /api/admin/login with valid password returns token');
    const adminToken = goodLogin.json.token;

    const adminParts = await makeRequest({
      path: '/api/admin/participants',
      method: 'GET',
      headers: { 'x-admin-token': adminToken }
    });
    assert(adminParts.statusCode === 200 && adminParts.json?.success === true, 'GET /api/admin/participants with valid admin token returns HTTP 200');

    const adminProfile = await makeRequest({
      path: '/api/participants/me',
      method: 'GET',
      headers: { 'x-admin-token': adminToken }
    });
    assert(adminProfile.statusCode === 200 && adminProfile.json?.isAdmin === true, 'Admin /api/participants/me returns isAdmin: true');

    const logoutRes = await makeRequest({
      path: '/api/admin/logout',
      method: 'POST',
      headers: { 'x-admin-token': adminToken }
    });
    assert(logoutRes.statusCode === 200, 'POST /api/admin/logout returns HTTP 200');

    const revokedRes = await makeRequest({
      path: '/api/admin/disputes',
      method: 'GET',
      headers: { 'x-admin-token': adminToken }
    });
    assert(revokedRes.statusCode === 403, 'Revoked admin token is rejected with 403 Forbidden');

  } catch (err) {
    console.error('Test execution error:', err);
    failed++;
  }

  console.log(`\n========================================`);
  console.log(`Test natijasi: ${passed} ta o‘tdi, ${failed} ta xato`);
  console.log(`========================================\n`);

  process.exit(failed > 0 ? 1 : 0);
}

runTests();
