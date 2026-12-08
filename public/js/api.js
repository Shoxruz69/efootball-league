/**
 * eFootball League API Client with Timeout, Safe Error Handling & Auto-Retry
 */
const API = {
  baseUrl: '',
  REQUEST_TIMEOUT_MS: 28000,
  COLD_START_NOTICE_MS: 4000,
  _slowRequestsCount: 0,

  getHeaders() {
    const headers = {};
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

    const adminToken = localStorage.getItem('efootball_admin_token');
    if (adminToken) {
      headers['x-admin-token'] = adminToken;
    }

    return headers;
  },

  async request(endpoint, options = {}, retries = 1) {
    const url = `${this.baseUrl}${endpoint}`;
    const headers = {
      ...this.getHeaders(),
      ...(options.headers || {})
    };

    if (!(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    // 28-second timeout for Render Free Tier cold starts
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.REQUEST_TIMEOUT_MS);

    // Show waking message if loading takes longer than 4 seconds
    let markedSlow = false;
    const coldStartTimer = setTimeout(() => {
      markedSlow = true;
      this._slowRequestsCount += 1;
      try { window.UI?.showColdStartBanner(); } catch (e) {}
    }, this.COLD_START_NOTICE_MS);

    const clearSlowState = () => {
      clearTimeout(coldStartTimer);
      if (markedSlow) {
        markedSlow = false;
        this._slowRequestsCount = Math.max(0, this._slowRequestsCount - 1);
        if (this._slowRequestsCount === 0) {
          try { window.UI?.hideColdStartBanner(); } catch (e) {}
        }
      }
    };

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        signal: controller.signal
      });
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
        throw apiErr;
      }

      return data;
    } catch (err) {
      clearTimeout(timeoutId);
      clearSlowState();

      // Auto-retry once on network or abort timeout errors
      if (retries > 0 && (err.name === 'AbortError' || err.message.includes('fetch') || err.message.includes('Failed to fetch'))) {
        console.warn(`[API Retry] ${endpoint} qayta urinilmoqda...`);
        await new Promise(r => setTimeout(r, 1500));
        return this.request(endpoint, options, retries - 1);
      }

      let errorMsg = err.message;
      if (err.name === 'AbortError') {
        errorMsg = 'Server javob berish vaqti tugadi (Timeout). Birozdan so‘ng qayta urinib ko‘ring.';
      } else if (errorMsg.includes('Failed to fetch')) {
        errorMsg = 'Serverga ulanib bo‘lmadi. Internet aloqasini tekshiring.';
      }

      const wrappedErr = new Error(errorMsg);
      if (err.status) wrappedErr.status = err.status;
      if (err.status !== 401) {
        console.error(`API Xatosi (${endpoint}):`, errorMsg);
      }
      throw wrappedErr;
    }
  },

  // League
  getLeague() {
    return this.request('/api/league/current');
  },

  // Participants
  getParticipants() {
    return this.request('/api/participants');
  },
  getMyProfile() {
    return this.request('/api/participants/me');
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
  getStandings() {
    return this.request('/api/matches/table/standings');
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

  // H2H & Stats
  getH2H(p1, p2) {
    return this.request(`/api/stats/h2h?p1=${p1}&p2=${p2}`);
  },

  getRoundMatches(round) {
    return this.request(`/api/matches/round/${round}`);
  },
  getSeasonsHistory() {
    return this.request('/api/league/seasons-history');
  },
  getSeasonArchive(id) {
    return this.request(`/api/league/seasons-history/${id}`);
  },

  // Payments (Paid Tournament Entry)
  getPaymentInfo() {
    return this.request('/api/payments/info');
  },
  submitPayment(formData) {
    return this.request('/api/payments/submit', {
      method: 'POST',
      body: formData
    }, 0);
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
  checkAdminAuth() {
    return this.request('/api/admin/auth/check');
  },
  adminGetOverview() {
    return this.request('/api/admin/overview');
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
  adminDeleteRound(roundNumber) {
    return this.request(`/api/admin/rounds/${roundNumber}`, {
      method: 'DELETE'
    });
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
  adminSaveLeagueSettings(data) {
    return this.request('/api/admin/league/settings', {
      method: 'PUT',
      body: JSON.stringify(data)
    });
  },
  adminAdvanceRound() {
    return this.request('/api/admin/advance-round', { method: 'POST' });
  },
  adminCompleteSeason() {
    return this.request('/api/admin/complete-season', { method: 'POST' });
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
