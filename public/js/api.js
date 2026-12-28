/**
 * eFootball League API Client with Smart SWR Cache, Deduplication, Timeout & Auto-Retry
 */
const API = {
  baseUrl: '',
  REQUEST_TIMEOUT_MS: 15000,
  UPLOAD_TIMEOUT_MS: 45000,
  COLD_START_NOTICE_MS: 6000,
  CACHE_TTL_MS: 45000,
  STALE_MAX_AGE_MS: 300000,
  REVALIDATE_MIN_AGE_MS: 2000,
  _slowRequestsCount: 0,
  _getCache: new Map(),
  _inFlight: new Map(),
  _cacheEpoch: 0,

  _cacheKey(endpoint) {
    const mode = window.App?.playerPreviewMode === true ? 'preview' : 'real';
    const lang = window.I18n?.getLang ? window.I18n.getLang() : 'uz';
    return `${mode}|${lang}|${endpoint}`;
  },

  invalidateCache(prefix = null) {
    this._cacheEpoch += 1;
    if (!prefix) {
      this._getCache.clear();
      return;
    }
    const needle = String(prefix);
    for (const key of Array.from(this._getCache.keys())) {
      if (key.includes(needle)) {
        this._getCache.delete(key);
      }
    }
  },

  getCacheStats() {
    return {
      entries: this._getCache.size,
      inFlight: this._inFlight.size,
      epoch: this._cacheEpoch
    };
  },

  /**
   * Synchronous RAM cache read for 0ms instant tab rendering (no spinner flash).
   * Returns cached payload if present and within STALE_MAX_AGE_MS, else null.
   */
  getCached(endpoint) {
    try {
      const cacheKey = this._cacheKey(endpoint);
      const entry = this._getCache.get(cacheKey);
      if (!entry) return null;
      if ((Date.now() - entry.ts) >= this.STALE_MAX_AGE_MS) return null;
      return entry.data;
    } catch (e) {
      return null;
    }
  },

  /**
   * Fast payload fingerprint to skip redundant DOM repaints when background revalidation returns identical data.
   */
  hashPayload(data) {
    try {
      return JSON.stringify(data === undefined ? null : data);
    } catch (e) {
      return String(Date.now());
    }
  },

  getCachedStandings(code = 'A') {
    return this.getCached(`/api/leagues/${encodeURIComponent(code || 'A')}/standings`);
  },
  getCachedWaitlistStatus() {
    return this.getCached('/api/waitlist/status');
  },
  getCachedVacantSlots() {
    return this.getCached('/api/participants/vacant-slots');
  },
  getCachedMatches(code = 'A', params = {}) {
    const query = new URLSearchParams(params).toString();
    return this.getCached(`/api/leagues/${encodeURIComponent(code || 'A')}/matches${query ? '?' + query : ''}`);
  },
  getCachedProfile(leagueCode = null) {
    const q = leagueCode ? `?league=${encodeURIComponent(leagueCode)}` : '';
    return this.getCached(`/api/participants/me${q}`);
  },
  getCachedHallOfChampions() {
    return this.getCached('/api/hall-of-champions');
  },
  getCachedAdminAuth() {
    return this.getCached('/api/admin/auth/check');
  },
  getCachedAdminOverview(leagueCode = 'A') {
    return this.getCached(`/api/admin/overview?league=${encodeURIComponent(leagueCode || 'A')}`);
  },
  getCachedSeasonsHistory() {
    return this.getCached('/api/league/seasons-history');
  },

  getHeaders(endpoint = '') {
    const headers = {};
    const ep = String(endpoint || '');
    const isAdminRoute = ep.startsWith('/api/admin');
    const inPlayerPreview = Boolean(window.App?.playerPreviewMode === true) && !isAdminRoute;

    const initData = window.TelegramService?.getInitData();
    if (initData) {
      headers['x-telegram-init-data'] = initData;
    } else if (window.TelegramService?.isLocalDev?.()) {
      // Simulation header is NEVER sent in production (strictly localhost/127.0.0.1 only)
      const user = window.TelegramService?.getUser();
      if (user) {
        headers['x-telegram-user'] = JSON.stringify(user);
      }
    }

    if (inPlayerPreview) {
      // Force backend to treat all non-/api/admin requests as a regular player
      headers['x-preview-player'] = '1';
    } else {
      const adminToken = localStorage.getItem('efootball_admin_token');
      if (adminToken) {
        headers['x-admin-token'] = adminToken;
      }
    }

    return headers;
  },

  async _fetchNetwork(endpoint, options = {}, retries = 1, meta = {}) {
    const { silent = false, cacheKey = null, startEpoch = this._cacheEpoch } = meta;
    const method = String(options.method || 'GET').toUpperCase();
    const url = `${this.baseUrl}${endpoint}`;
    const headers = {
      ...this.getHeaders(endpoint),
      ...(options.headers || {})
    };

    if (!(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const isMediaUpload = Boolean(
      options.body instanceof FormData ||
      endpoint.includes('/upload-screenshot') ||
      endpoint.includes('/poster/') ||
      endpoint.includes('/send-poster') ||
      endpoint.includes('/payments/submit') ||
      endpoint.includes('/puskas/submit') ||
      endpoint.includes('/vip/request')
    );
    const timeoutMs = Number(options.timeoutMs) || (isMediaUpload ? this.UPLOAD_TIMEOUT_MS : this.REQUEST_TIMEOUT_MS);
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    // Show waking banner ONLY if a visible request stalls for > 6 seconds (never on brief 1-2s hiccups)
    let markedSlow = false;
    const coldStartTimer = !silent ? setTimeout(() => {
      markedSlow = true;
      this._slowRequestsCount += 1;
      try { window.UI?.showColdStartBanner(); } catch (e) {}
    }, this.COLD_START_NOTICE_MS) : null;

    const clearSlowState = () => {
      if (coldStartTimer) clearTimeout(coldStartTimer);
      if (markedSlow) {
        markedSlow = false;
        this._slowRequestsCount = Math.max(0, this._slowRequestsCount - 1);
        if (this._slowRequestsCount === 0) {
          try { window.UI?.hideColdStartBanner(); } catch (e) {}
        }
      }
    };

    const canKeepalive = Boolean(
      options.keepalive !== false &&
      !(options.body instanceof FormData) &&
      (!options.body || (typeof options.body === 'string' && options.body.length < 48000))
    );

    const fetchOptions = {
      ...options,
      method,
      headers,
      signal: controller.signal
    };
    delete fetchOptions.forceRefresh;
    delete fetchOptions.skipCache;
    delete fetchOptions.silent;
    delete fetchOptions.timeoutMs;
    if (canKeepalive) {
      fetchOptions.keepalive = true;
    }

    try {
      const response = await fetch(url, fetchOptions);
      clearTimeout(timeoutId);
      clearSlowState();

      const contentType = response.headers.get('content-type') || '';
      let data = null;

      if (contentType.includes('application/json')) {
        data = await response.json();
      } else {
        const rawText = await response.text();
        if (response.status === 502 || rawText.includes('no tunnel') || rawText.includes('Bad Gateway')) {
          throw new Error('Server vaqtincha javob bermayapti (502). Qayta tiklanmoqda...');
        }
        try {
          data = JSON.parse(rawText);
        } catch (e) {
          data = { message: rawText || `Server javobi: HTTP ${response.status}` };
        }
      }

      if (!response.ok) {
        const apiErr = new Error(data.message || data.error || `Server xatosi: HTTP ${response.status}`);
        apiErr.status = response.status;
        apiErr.data = data;
        if (data && data.code) apiErr.code = data.code;
        throw apiErr;
      }

      // Store GET response in SWR RAM cache only if no mutation invalidated cache mid-flight
      if (method === 'GET' && cacheKey && startEpoch === this._cacheEpoch) {
        this._getCache.set(cacheKey, { data, ts: Date.now() });
      }

      // Auto-invalidate GET caches after every successful mutating request
      if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
        this.invalidateCache();
      }

      return data;
    } catch (err) {
      clearTimeout(timeoutId);
      clearSlowState();

      // Silent auto-retry once (after 700ms) for GET on network drop, timeout, or transient 502/503/504
      const status = Number(err.status) || 0;
      const isTransientHttp = status === 502 || status === 503 || status === 504;
      const isNetworkOrTimeout = err.name === 'AbortError' || String(err.message || '').includes('fetch') || String(err.message || '').includes('Failed to fetch');
      if (!silent && retries > 0 && ((method === 'GET' && (isNetworkOrTimeout || isTransientHttp)) || (method !== 'GET' && isNetworkOrTimeout))) {
        await new Promise(r => setTimeout(r, 700));
        return this._fetchNetwork(endpoint, options, retries - 1, meta);
      }

      const isPt = window.I18n?.getLang?.() === 'pt';
      let errorMsg = err.message || 'Server xatosi';
      if (err.name === 'AbortError') {
        errorMsg = isPt
          ? 'Tempo esgotado ao aguardar o servidor (Timeout). Tente novamente em instantes.'
          : 'Server javob berish vaqti tugadi (Timeout). Birozdan so‘ng qayta urinib ko‘ring.';
      } else if (errorMsg.includes('Failed to fetch')) {
        errorMsg = isPt
          ? 'Não foi possível conectar ao servidor. Verifique sua conexão com a internet.'
          : 'Serverga ulanib bo‘lmadi. Internet aloqasini tekshiring.';
      }

      const wrappedErr = new Error(errorMsg);
      if (err.status) wrappedErr.status = err.status;
      if (err.data) wrappedErr.data = err.data;
      if (err.code) wrappedErr.code = err.code;
      if (!silent && err.status !== 401) {
        console.error(`API Xatosi (${endpoint}):`, errorMsg);
      }
      throw wrappedErr;
    }
  },

  _startTrackedGet(endpoint, options, retries, cacheKey, silent = false) {
    if (this._inFlight.has(cacheKey)) {
      return this._inFlight.get(cacheKey);
    }
    const startEpoch = this._cacheEpoch;
    const p = this._fetchNetwork(endpoint, options, retries, {
      silent,
      cacheKey,
      startEpoch
    }).finally(() => {
      if (this._inFlight.get(cacheKey) === p) {
        this._inFlight.delete(cacheKey);
      }
    });
    this._inFlight.set(cacheKey, p);
    return p;
  },

  async request(endpoint, options = {}, retries = 1) {
    const method = String(options?.method || 'GET').toUpperCase();
    const forceRefresh = Boolean(options?.forceRefresh);
    const skipCache = Boolean(options?.skipCache);
    const silent = Boolean(options?.silent);

    if (method === 'GET' && !skipCache) {
      const cacheKey = this._cacheKey(endpoint);
      const cached = this._getCache.get(cacheKey);

      if (cached && !forceRefresh) {
        const age = Date.now() - cached.ts;
        const withinSwrWindow = age < this.STALE_MAX_AGE_MS;
        if (withinSwrWindow) {
          // 0ms SWR hit: return cached payload immediately, silently revalidate in background
          if (age >= this.REVALIDATE_MIN_AGE_MS && !this._inFlight.has(cacheKey)) {
            this._startTrackedGet(endpoint, { ...options, method: 'GET' }, 0, cacheKey, true).catch(() => {});
          }
          return cached.data;
        }
      }

      if (forceRefresh) {
        const startEpoch = this._cacheEpoch;
        return this._fetchNetwork(endpoint, { ...options, method: 'GET' }, retries, {
          silent,
          cacheKey,
          startEpoch
        });
      }

      // Deduplicate simultaneous identical GET requests
      return this._startTrackedGet(endpoint, { ...options, method: 'GET' }, retries, cacheKey, silent);
    }

    return this._fetchNetwork(endpoint, { ...options, method }, retries, {
      silent,
      cacheKey: null,
      startEpoch: this._cacheEpoch
    });
  },

  // League & 4 Divisions (A, B, C, D)
  getLeague(leagueCode = null) {
    const lang = window.I18n?.getLang ? I18n.getLang() : 'uz';
    const params = new URLSearchParams();
    if (leagueCode) params.set('league', leagueCode);
    params.set('lang', lang);
    return this.request(`/api/league/current?${params.toString()}`);
  },
  getLeagues(opts = {}) {
    return this.request('/api/leagues', opts);
  },
  getLeagueClubs(code = 'A', opts = {}) {
    return this.request(`/api/leagues/${encodeURIComponent(code)}/clubs`, opts);
  },
  getLeagueStandings(code = 'A', opts = {}) {
    return this.request(`/api/leagues/${encodeURIComponent(code)}/standings`, opts);
  },
  getLeagueContacts(code = 'A', opts = {}) {
    return this.request(`/api/leagues/${encodeURIComponent(code)}/contacts`, opts);
  },
  getLeagueScorers(code = 'A', opts = {}) {
    return this.request(`/api/leagues/${encodeURIComponent(code)}/scorers`, opts);
  },
  getLeagueMatches(code = 'A', params = {}, opts = {}) {
    const query = new URLSearchParams(params).toString();
    return this.request(`/api/leagues/${encodeURIComponent(code)}/matches${query ? '?' + query : ''}`, opts);
  },
  getRules() {
    const lang = window.I18n?.getLang ? I18n.getLang() : 'uz';
    return this.request(`/api/league/rules?lang=${encodeURIComponent(lang)}`);
  },

  // Participants & Player Profile
  getParticipants(leagueCode = null) {
    const q = leagueCode ? `?league=${encodeURIComponent(leagueCode)}` : '';
    return this.request(`/api/participants${q}`);
  },
  getPlayerProfile(participantId) {
    return this.request(`/api/participants/${participantId}/profile`);
  },
  pingPlayer(participantId, matchId = null) {
    return this.request(`/api/players/${encodeURIComponent(participantId)}/ping`, {
      method: 'POST',
      body: JSON.stringify(matchId ? { match_id: matchId } : {})
    });
  },
  pingMatchOpponent(matchId, participantId = null) {
    return this.request('/api/matches/ping-opponent', {
      method: 'POST',
      body: JSON.stringify({
        ...(matchId ? { match_id: matchId } : {}),
        ...(participantId ? { participant_id: participantId } : {})
      })
    });
  },
  getMyProfile(leagueCode = null, opts = {}) {
    const q = leagueCode ? `?league=${encodeURIComponent(leagueCode)}` : '';
    return this.request(`/api/participants/me${q}`, opts);
  },
  register(data) {
    return this.request('/api/participants/register', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  leaveLeague(participantId) {
    return this.request('/api/participants/remove', {
      method: 'POST',
      body: JSON.stringify({ participant_id: participantId })
    });
  },

  // Matches & Standings
  getMatches(params = {}) {
    const query = new URLSearchParams(params).toString();
    return this.request(`/api/matches${query ? '?' + query : ''}`);
  },
  getMatch(id) {
    return this.request(`/api/matches/${id}`);
  },
  votePostponeMatch(matchId, cancel = false) {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/postpone-vote`, {
      method: 'POST',
      body: JSON.stringify({ cancel: Boolean(cancel) })
    });
  },
  proposeMatchTime(matchId, timeSlot) {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/propose-time`, {
      method: 'POST',
      body: JSON.stringify({ timeSlot })
    });
  },
  confirmMatchTime(matchId) {
    return this.request(`/api/matches/${encodeURIComponent(matchId)}/confirm-time`, {
      method: 'POST'
    });
  },
  getVacantSlots(opts = {}) {
    return this.request('/api/participants/vacant-slots', opts);
  },
  claimVacantSlot(slotId, newClubId = null) {
    return this.request('/api/participants/claim-vacant-slot', {
      method: 'POST',
      body: JSON.stringify({ slotId, newClubId })
    });
  },
  getStandings(leagueCode = null) {
    if (leagueCode) {
      return this.getLeagueStandings(leagueCode);
    }
    return this.request('/api/matches/table/standings');
  },

  // Cups & UEFA Symmetric Playoff Brackets (ChL & Challenge League)
  getCups() {
    return this.request('/api/cups');
  },
  getPlayoffBracket(type = 'UCL', opts = {}) {
    return this.request(`/api/brackets/${encodeURIComponent(type)}`, opts);
  },
  getPlayoffs(type = 'UCL', opts = {}) {
    return this.request(`/api/playoffs/${encodeURIComponent(type)}`, opts);
  },
  patchBracket(type = 'UCL', data = {}) {
    if (typeof FormData !== 'undefined' && data instanceof FormData) {
      return this.request(`/api/brackets/${encodeURIComponent(type)}`, {
        method: 'PATCH',
        body: data
      }, 0);
    }
    return this.request(`/api/brackets/${encodeURIComponent(type)}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  },

  // VIP System (protect_content future rounds, upgrades, postpone requests)
  getVipInfo() {
    const lang = window.I18n?.getLang ? I18n.getLang() : 'uz';
    const previewQ = window.App?.playerPreviewMode ? '&preview_player=1' : '';
    return this.request(`/api/vip/info?lang=${encodeURIComponent(lang)}${previewQ}`);
  },
  submitVipRequest(formData) {
    return this.request('/api/vip/request', {
      method: 'POST',
      body: formData
    }, 0);
  },
  getVipFutureRounds(leagueCode = null) {
    return this.request('/api/vip/future-rounds', {
      method: 'POST',
      body: JSON.stringify({ league_code: leagueCode })
    });
  },
  submitPostpone(data) {
    return this.request('/api/vip/postpone', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  // Puskas Goals (max 20s replay videos)
  getPuskas() {
    return this.request('/api/puskas');
  },
  submitPuskas(formData) {
    return this.request('/api/puskas/submit', {
      method: 'POST',
      body: formData
    }, 0);
  },
  votePuskas(goalId) {
    return this.request(`/api/puskas/${goalId}/vote`, { method: 'POST' });
  },

  // Results & Screenshot OCR
  uploadScreenshot(matchId, file) {
    const formData = new FormData();
    formData.append('screenshot', file);
    return this.request(`/api/results/upload-screenshot/${matchId}`, {
      method: 'POST',
      body: formData
    });
  },
  submitResult(matchId, data) {
    return this.request(`/api/results/submit/${matchId}`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  confirmResult(matchId) {
    return this.request(`/api/results/confirm/${matchId}`, {
      method: 'POST'
    });
  },
  disputeResult(matchId, reason) {
    return this.request(`/api/results/dispute/${matchId}`, {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
  },

  // Live Match Interactive Scoring
  startLive(matchId) {
    return this.request(`/api/live/start/${matchId}`, { method: 'POST' });
  },
  logLiveGoal(matchId, data) {
    return this.request(`/api/live/goal/${matchId}`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  confirmLiveGoal(matchId, eventId, confirmed) {
    return this.request(`/api/live/confirm-goal/${matchId}`, {
      method: 'POST',
      body: JSON.stringify({ eventId, confirmed })
    });
  },

  // Predictions (Taxminlar)
  getPredictionMatches() {
    return this.request('/api/taxmin/matches');
  },
  submitPrediction(matchId, homeScore, awayScore) {
    return this.request(`/api/taxmin/predict/${matchId}`, {
      method: 'POST',
      body: JSON.stringify({ home_score: homeScore, away_score: awayScore })
    });
  },
  getPredictionLeaderboard() {
    return this.request('/api/taxmin/leaderboard');
  },
  getAwards() {
    return this.request('/api/taxmin/awards');
  },
  getMotw() {
    return this.request('/api/taxmin/motw');
  },
  voteMotw(matchId) {
    return this.request(`/api/taxmin/motw/vote/${matchId}`, { method: 'POST' });
  },

  // H2H, Stats & Hall of Champions
  getH2H(p1, p2) {
    return this.request(`/api/stats/h2h?p1=${p1}&p2=${p2}`);
  },
  getHallOfChampions(opts = {}) {
    return this.request('/api/hall-of-champions', opts);
  },

  getRoundMatches(round) {
    return this.request(`/api/matches/round/${round}`);
  },
  getSeasonsHistory(opts = {}) {
    return this.request('/api/league/seasons-history', opts);
  },
  getSeasonArchive(id) {
    return this.request(`/api/league/seasons-history/${id}`);
  },

  // Season Launch Premiere (Server-Time Countdown + VIP 24h Early Access)
  getPremiereStatus(opts = {}) {
    return this.request('/api/premiere/status', opts);
  },
  adminSavePremiere(data = {}) {
    return this.request('/api/admin/premiere', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },

  // Payments (Paid Tournament Entry + 2-Mavsum Season Pass)
  getPaymentInfo(leagueCode = null, opts = {}) {
    const q = leagueCode ? `?league=${encodeURIComponent(leagueCode)}` : '';
    return this.request(`/api/payments/info${q}`, opts);
  },
  submitPayment(formData) {
    return this.request('/api/payments/submit', {
      method: 'POST',
      body: formData
    }, 0);
  },
  joinWithSeasonPass(data = {}) {
    return this.request('/api/payments/join-with-pass', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminGetSeasonPasses() {
    return this.request('/api/admin/season-passes');
  },
  adminGrantSeasonPass(data = {}) {
    return this.request('/api/admin/season-passes/grant', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminDeleteSeasonPass(id) {
    return this.request(`/api/admin/season-passes/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
  },

  getPlayoffMatches(type = 'UCL', opts = {}) {
    return this.request(`/api/playoffs/${encodeURIComponent(type)}?scope=matches`, opts);
  },

  // Playoff Result Submissions (ChL & Challenge)
  submitPlayoffResult(type, formData) {
    return this.request(`/api/playoffs/${encodeURIComponent(type)}/submit-result`, {
      method: 'POST',
      body: formData
    }, 0);
  },
  confirmPlayoffResult(type, matchId) {
    return this.request(`/api/playoffs/${encodeURIComponent(type)}/confirm-result`, {
      method: 'POST',
      body: JSON.stringify({ match_id: matchId })
    });
  },
  disputePlayoffResult(type, matchId, reason = '') {
    return this.request(`/api/playoffs/${encodeURIComponent(type)}/dispute-result`, {
      method: 'POST',
      body: JSON.stringify({ match_id: matchId, reason })
    });
  },
  adminNotifyPlayoffs(type) {
    return this.request(`/api/admin/playoffs/${encodeURIComponent(type)}/notify`, {
      method: 'POST'
    });
  },
  adminGetPlayoffRounds(type = 'UCL', opts = {}) {
    return this.request(`/api/admin/playoffs/${encodeURIComponent(type)}/rounds`, { forceRefresh: true, ...opts });
  },
  adminStartPlayoffRound(type, roundKey, payload = {}) {
    return this.request(`/api/admin/playoffs/${encodeURIComponent(type)}/rounds/${encodeURIComponent(roundKey)}/start`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },
  adminUpdatePlayoffDeadline(type, roundKey, payload = {}) {
    return this.request(`/api/admin/playoffs/${encodeURIComponent(type)}/rounds/${encodeURIComponent(roundKey)}/deadline`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
  },
  adminClosePlayoffRound(type, roundKey) {
    return this.request(`/api/admin/playoffs/${encodeURIComponent(type)}/rounds/${encodeURIComponent(roundKey)}/close`, {
      method: 'POST'
    });
  },

  // Championship Celebration Ceremony (Pending Queue & Ack)
  getPendingCelebrations() {
    return this.request('/api/celebrations/pending', {
      forceRefresh: true,
      silent: true
    });
  },
  ackCelebration(id) {
    return this.request(`/api/celebrations/${encodeURIComponent(id)}/ack`, {
      method: 'POST',
      silent: true
    });
  },

  // Admin Authentication & Actions
  adminLogin(password) {
    return this.request('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password })
    });
  },
  adminLogout() {
    return this.request('/api/admin/logout', { method: 'POST' });
  },
  checkAdminAuth(opts = {}) {
    return this.request('/api/admin/auth/check', opts);
  },
  adminGetOverview(leagueCode = 'A', opts = {}) {
    return this.request(`/api/admin/overview?league=${encodeURIComponent(leagueCode || 'A')}`, opts);
  },
  adminGetSlots(leagueCode = 'A') {
    return this.request(`/api/admin/slots?league=${encodeURIComponent(leagueCode || 'A')}`);
  },
  adminReplaceSlot(data = {}) {
    return this.request('/api/admin/replace-slot', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminVacateSlot(participantId, leagueCode = null) {
    return this.request('/api/admin/vacate-slot', {
      method: 'POST',
      body: JSON.stringify({ participantId, leagueCode })
    });
  },
  adminImportBulk(data) {
    return this.request('/api/admin/participants/import-bulk', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminSetVip(participantId, vipType) {
    return this.request(`/api/admin/participants/${participantId}/vip`, {
      method: 'PATCH',
      body: JSON.stringify({ vip_type: vipType })
    });
  },
  adminGetReigningTitles() {
    return this.request('/api/admin/reigning-titles');
  },
  adminAwardTitle(data = {}) {
    return this.request('/api/admin/award-title', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminRunAiHealthCheck(hours = 12) {
    return this.request('/api/admin/health/ai-check', {
      method: 'POST',
      body: JSON.stringify({ hours })
    });
  },
  adminGetAiKnowledge() {
    return this.request('/api/admin/ai-learning/knowledge');
  },
  adminRunAiLearning() {
    return this.request('/api/admin/ai-learning/run', {
      method: 'POST',
      body: JSON.stringify({ notifyAdmins: true })
    });
  },
  adminAddAiKnowledge(category, factText) {
    return this.request('/api/admin/ai-learning/knowledge', {
      method: 'POST',
      body: JSON.stringify({ category, fact_text: factText })
    });
  },
  adminDeleteAiKnowledge(id) {
    return this.request(`/api/admin/ai-learning/knowledge/${id}`, {
      method: 'DELETE'
    });
  },
  adminGenerateCup(type) {
    return this.request('/api/admin/cups/generate', {
      method: 'POST',
      body: JSON.stringify({ type })
    });
  },
  adminUpdateCupMatch(matchId, data) {
    return this.request(`/api/admin/cups/matches/${matchId}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },
  adminAdvanceCupPlayoffs(cupId) {
    return this.request(`/api/admin/cups/${cupId}/advance-playoffs`, { method: 'POST' });
  },
  adminGeneratePlayoff(type = 'UCL', options = {}) {
    return this.request(`/api/admin/playoffs/${encodeURIComponent(type)}/generate`, {
      method: 'POST',
      body: JSON.stringify({ randomize: Boolean(options.randomize) })
    });
  },
  adminResetPlayoff(type = 'UCL', options = {}) {
    return this.request(`/api/admin/playoffs/${encodeURIComponent(type)}/reset`, {
      method: 'POST',
      body: JSON.stringify({ sendCancelNotice: Boolean(options.sendCancelNotice) })
    });
  },
  adminSyncCompletedPlayoffs() {
    return this.request('/api/admin/playoffs/sync-completed', { method: 'POST' });
  },
  adminAdvancePlayoff(type = 'UCL', data = {}) {
    return this.patchBracket(type, data);
  },
  adminResolvePostpone(id, action, adminNote = '') {
    return this.request(`/api/admin/postpones/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action, admin_note: adminNote })
    });
  },
  adminResolvePuskas(id, action) {
    return this.request(`/api/admin/puskas/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action })
    });
  },
  adminTriggerDraw(optionsOrForce = false) {
    const payload = (typeof optionsOrForce === 'object' && optionsOrForce !== null)
      ? optionsOrForce
      : { force: Boolean(optionsOrForce) };
    return this.request('/api/admin/draw', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },
  adminAppendRound(options = {}) {
    return this.request('/api/admin/rounds/append', {
      method: 'POST',
      body: JSON.stringify(options)
    });
  },
  adminUpdateRound(roundNumber, data) {
    return this.request(`/api/admin/rounds/${roundNumber}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  },
  adminSettleWithdrawn(roundNumber, leagueCode = 'A') {
    return this.request(`/api/admin/rounds/${roundNumber}/settle-withdrawn`, {
      method: 'POST',
      body: JSON.stringify({ league_code: leagueCode || 'A' })
    });
  },
  adminDeleteRound(roundNumber, leagueCode = 'A') {
    return this.request(`/api/admin/rounds/${roundNumber}?league=${encodeURIComponent(leagueCode || 'A')}`, {
      method: 'DELETE'
    });
  },
  adminUpdateSnow(enabled) {
    return this.request('/api/admin/snow', {
      method: 'POST',
      body: JSON.stringify({ enabled: Boolean(enabled) })
    });
  },
  getSubscriptionStatus(refresh = false) {
    return this.request(`/api/subscription/status${refresh ? '?refresh=1' : ''}`);
  },
  getWaitlistStatus(opts = {}) {
    return this.request('/api/waitlist/status', opts);
  },
  joinWaitlist(favoriteClub = '') {
    return this.request('/api/waitlist/join', {
      method: 'POST',
      body: JSON.stringify({ favorite_club: favoriteClub })
    });
  },
  leaveWaitlist() {
    return this.request('/api/waitlist/leave', { method: 'DELETE' });
  },
  setUserLanguage(language) {
    return this.request('/api/user/language', {
      method: 'PUT',
      body: JSON.stringify({ language })
    });
  },
  adminUpdateSubscriptionSettings(data = {}) {
    return this.request('/api/admin/subscription/settings', {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },
  adminGetWaitingRoom() {
    return this.request('/api/admin/waiting-room');
  },
  adminUpdateWaitingRoomLimit(limit) {
    return this.request('/api/admin/waiting-room/limit', {
      method: 'PUT',
      body: JSON.stringify({ limit })
    });
  },
  adminAssignWaitingRoom(id, data = {}) {
    return this.request(`/api/admin/waiting-room/${id}/assign`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminDeleteWaitingRoom(id) {
    return this.request(`/api/admin/waiting-room/${id}`, { method: 'DELETE' });
  },
  adminApplyPenalty(participantId, points = 3, reason = '') {
    return this.request(`/api/admin/participants/${participantId}/penalty`, {
      method: 'POST',
      body: JSON.stringify({ points, reason })
    });
  },
  adminOpenNextRound(leagueIdOrCode, data = {}) {
    return this.request(`/api/admin/leagues/${encodeURIComponent(leagueIdOrCode || 'A')}/next-round`, {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminUpdateNotificationSettings(data = {}) {
    return this.request('/api/admin/notifications/settings', {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },
  adminGenerateMotw(data = {}) {
    return this.request('/api/admin/ai-media/motw', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminGenerateRoundRecap(data = {}) {
    return this.request('/api/admin/ai-media/recap', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminSendPoster({ imageBase64, caption = '', filename = 'efootball_poster.png', asDocument = false }) {
    return this.request('/api/admin/poster/send-to-me', {
      method: 'POST',
      body: JSON.stringify({ imageBase64, caption, filename, asDocument: Boolean(asDocument) })
    }, 0);
  },
  adminKickParticipant(participantId, mode = 'normal') {
    return this.request('/api/admin/participants/kick', {
      method: 'POST',
      body: JSON.stringify({ participant_id: participantId, mode })
    });
  },
  adminAddParticipant(data) {
    return this.request('/api/admin/participants/add', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminUpdateParticipant(id, data) {
    return this.request(`/api/admin/participants/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    });
  },
  adminPromoteWaitlist(id) {
    return this.request(`/api/admin/waitlist/${id}/promote`, {
      method: 'POST'
    });
  },
  adminDeleteWaitlist(id) {
    return this.request(`/api/admin/waitlist/${id}`, {
      method: 'DELETE'
    });
  },
  adminSaveSettings(data) {
    return this.request('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminSaveLeagueSettings(data) {
    return this.request('/api/admin/league/settings', {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },
  adminAdvanceRound() {
    return this.request('/api/admin/advance-round', { method: 'POST' });
  },
  adminCompleteSeason(leagueCode = null, force = false) {
    const payload = {};
    if (leagueCode) payload.league_code = leagueCode;
    if (force === true) payload.force = true;
    return this.request('/api/admin/complete-season', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },
  adminStartNewSeason(data = {}) {
    return this.request('/api/admin/start-new-season', {
      method: 'POST',
      body: JSON.stringify(data)
    });
  },
  adminGetDisputes() {
    return this.request('/api/admin/disputes');
  },
  adminGetParticipants() {
    return this.request('/api/admin/participants');
  },
  adminResolveDispute(matchId, action, homeScore, awayScore) {
    return this.request(`/api/admin/resolve-dispute/${matchId}`, {
      method: 'POST',
      body: JSON.stringify({ action, home_score: homeScore, away_score: awayScore })
    });
  },
  adminUpdateMatchScore(matchId, data) {
    return this.request(`/api/admin/matches/${matchId}`, {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },
  adminGetPayments() {
    return this.request('/api/admin/payments');
  },
  adminApprovePayment(paymentId) {
    return this.request(`/api/admin/payments/${paymentId}/approve`, {
      method: 'POST'
    });
  },
  adminRejectPayment(paymentId, reason) {
    return this.request(`/api/admin/payments/${paymentId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason })
    });
  }
};

window.API = API;
