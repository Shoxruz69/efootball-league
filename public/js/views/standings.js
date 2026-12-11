/**
 * Turnir Jadvali (Standings View) — 4 Liga (A, B, C, D) + 32 Klub Logosi + O'yinchi Profili + Lichkalar
 * eFootball 2026 Dark Mode Mobile UI — 100% O'zbekcha
 * Features:
 * - A Liga | B Liga | C Liga | D Liga top switcher (auto-opens user's own league)
 * - ChL (1–4 green left border) & Challenge League (5–8 cyan left border) zones
 * - 26x26px Club logo + Club name + Player subtitle + O', G', M, +/-, O
 * - Clickable club row -> Dark-mode Player Profile modal + Telegram Lichka (t.me/username)
 * - Quick modals: Lichkalar, ChL / Chellenj, Puskas
 */
const StandingsView = {
  showSetB: false,
  previousPositions: new Map(),
  previousScores: new Map(),
  currentStandings: [],
  currentLeague: null,
  divisions: [],

  getActiveCode() {
    return (window.App && App.activeLeagueCode) ? App.activeLeagueCode : 'A';
  },

  async render(container) {
    const activeCode = this.getActiveCode();
    container.innerHTML = `
      <section class="view-section">
        <div class="view-header">
          <div class="view-title-row">
            <svg class="i" viewBox="0 0 24 24">
              <path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v4M8 20h8"/>
            </svg>
            <h1>Turnir jadvali</h1>
          </div>
          <p class="view-subtitle" id="leagueSubtitle">A, B, C, D ligalar • Ochko: g'alaba 3 • durang 1</p>
        </div>

        <!-- 4-Division Compact Switcher (A | B | C | D) -->
        <div class="league-switcher-bar" id="leagueSwitcherBar" role="tablist" aria-label="Ligalar">
          ${['A', 'B', 'C', 'D'].map(code => `
            <button
              type="button"
              role="tab"
              aria-selected="${code === activeCode ? 'true' : 'false'}"
              class="league-tab-btn ${code === activeCode ? 'active' : ''}"
              data-league-code="${code}"
              onclick="StandingsView.switchLeague('${code}')"
            >
              ${code} Liga
            </button>
          `).join('')}
        </div>

        <!-- Quick Action Chips: Lichkalar, ChL / Chellenj, Puskas -->
        <div class="quick-tools-row">
          <button type="button" class="quick-tool-chip" id="btnOpenContacts" onclick="StandingsView.openContactsModal()">
            <svg class="i" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            <span>Lichkalar</span>
          </button>
          <button type="button" class="quick-tool-chip" id="btnOpenCups" onclick="if(window.ExtrasView) ExtrasView.openCupsModal()">
            <svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="8" r="6"/><path d="M8.5 13.5 7 22l5-3 5 3-1.5-8.5"/></svg>
            <span>ChL / Chellenj</span>
          </button>
          <button type="button" class="quick-tool-chip" id="btnOpenPuskas" onclick="if(window.ExtrasView) ExtrasView.openPuskasModal()">
            <svg class="i" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            <span>Puskas</span>
          </button>
        </div>

        <!-- Table Box Container -->
        <div class="table-box" id="tableBoxContainer">
          <div class="table-header-row ${this.showSetB ? 'cols-b' : 'cols-a'}" id="tableHeaderRow">
            ${this.renderHeaderHtml()}
          </div>
          <div id="tableBodyRows">
            <div style="padding: 32px 16px; text-align: center;">
              <div class="spinner"></div>
              <div class="loading-status-text" style="color: var(--muted); font-size: 13px; font-weight: 500; margin-top: 8px;">
                Jadval yuklanmoqda...
              </div>
            </div>
          </div>
        </div>

        <!-- Zone Legend -->
        <div class="zone-legend-bar">
          <span class="zone-legend-item"><i class="zone-dot zone-ucl"></i>1–4: ChL zonasi</span>
          <span class="zone-legend-item"><i class="zone-dot zone-challenge"></i>5–8: Chellenj zonasi</span>
          <span class="zone-legend-hint">Klub ustiga bosing → Profil</span>
        </div>

        <!-- Toggle Table Columns Button -->
        <div class="center-btn-row">
          <button class="pill" id="switchInfoBtn" onclick="StandingsView.toggleInfo()" type="button">
            ${this.showSetB ? 'Asosiy jadval' : 'Gollar statistikasi'}
          </button>
        </div>
      </section>
    `;

    await this.loadData();
  },

  switchLeague(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    if (window.App) {
      App.setActiveLeague(code);
    }
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    document.querySelectorAll('#leagueSwitcherBar .league-tab-btn').forEach(btn => {
      const isAct = btn.getAttribute('data-league-code') === code;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
    });

    this.loadData();
  },

  renderHeaderHtml() {
    if (this.showSetB) {
      return `
        <span>#</span>
        <span style="text-align:left;padding-left:6px;">Klub / O'yinchi</span>
        <span>O'</span>
        <span>D</span>
        <span>UG</span>
        <span>O'G</span>
        <span>O</span>
      `;
    }
    return `
      <span>#</span>
      <span style="text-align:left;padding-left:6px;">Klub / O'yinchi</span>
      <span>O'</span>
      <span>G'</span>
      <span>M</span>
      <span>+/-</span>
      <span>O</span>
    `;
  },

  toggleInfo() {
    this.showSetB = !this.showSetB;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    const header = document.getElementById('tableHeaderRow');
    if (header) {
      header.className = `table-header-row ${this.showSetB ? 'cols-b' : 'cols-a'} fade-col-transition`;
      header.innerHTML = this.renderHeaderHtml();
    }

    const switchBtn = document.getElementById('switchInfoBtn');
    if (switchBtn) {
      switchBtn.textContent = this.showSetB ? 'Asosiy jadval' : 'Gollar statistikasi';
    }

    this.renderRows(this.currentStandings, false);
  },

  async loadData() {
    const bodyContainer = document.getElementById('tableBodyRows');
    if (!bodyContainer) return;
    const code = this.getActiveCode();

    try {
      const data = await API.getLeagueStandings(code);
      const rawStandings = data.standings || [];
      const league = data.league || {};
      this.currentLeague = league;

      // Sync switcher UI
      document.querySelectorAll('#leagueSwitcherBar .league-tab-btn').forEach(btn => {
        const isAct = btn.getAttribute('data-league-code') === code;
        btn.classList.toggle('active', isAct);
        btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
      });

      const sub = document.getElementById('leagueSubtitle');
      if (sub && league.name) {
        sub.textContent = `${league.code || code} Liga (${rawStandings.length}/${league.participant_limit || 14}) • ${league.current_round || 1}-tur`;
      }

      const topText = document.getElementById('headerLeagueText');
      if (topText && league.name) {
        topText.textContent = `${league.name} • ${league.season || '1-Mavsum'}`;
      }

      this.recordRowPositions();

      const sorted = [...rawStandings].sort((a, b) => {
        const ptsDiff = (b.points || 0) - (a.points || 0);
        if (ptsDiff !== 0) return ptsDiff;
        const gdDiff = (b.goal_diff || 0) - (a.goal_diff || 0);
        if (gdDiff !== 0) return gdDiff;
        const fDiff = (b.goals_for || 0) - (a.goals_for || 0);
        if (fDiff !== 0) return fDiff;
        return (a.player_name || '').localeCompare(b.player_name || '');
      });

      sorted.forEach((row, idx) => {
        row.rank = idx + 1;
      });

      this.currentStandings = sorted;
      this.renderRows(sorted, true);
    } catch (err) {
      console.error('Standings loading error:', err);
      if (bodyContainer) {
        bodyContainer.innerHTML = `
          <div style="padding: 28px 16px; text-align: center;">
            <div style="color: var(--loss); font-weight: 600; font-size: 15px;">Jadvalni yuklab bo'lmadi</div>
            <div style="color: var(--muted); font-size: 12px; margin: 6px 0 14px;">${this.escape(err.message || 'Serverga ulanish xatosi')}</div>
            <button class="pill" onclick="StandingsView.loadData()" type="button">Qayta urinish</button>
          </div>
        `;
      }
    }
  },

  renderRows(standings, animateFlip = false) {
    const bodyContainer = document.getElementById('tableBodyRows');
    if (!bodyContainer) return;

    const code = this.getActiveCode();
    if (!standings || standings.length === 0) {
      const currentUser = window.App?.currentUser;
      bodyContainer.innerHTML = `
        <div style="padding: 34px 16px; text-align: center;">
          <div style="font-weight: 700; font-size: 16px; color: var(--white); margin-bottom: 6px;">${code} Ligada hali ishtirokchilar yo'q</div>
          <div style="color: var(--muted); font-size: 13px; margin-bottom: 16px;">
            ${currentUser ? "Tez orada bu ligaga jamoalar qo'shiladi." : "Klub tanlab birinchi bo‘lib ro‘yxatdan o‘ting."}
          </div>
          ${!currentUser ? `
            <button class="pill on" onclick="App.showRegisterModal('${code}')" type="button">
              Ro'yxatdan o'tish
            </button>
          ` : `
            <button class="pill on" onclick="StandingsView.loadData()" type="button">
              Yangilash
            </button>
          `}
        </div>
      `;
      return;
    }

    const currentUser = window.App?.currentUser;
    const myParticipantId = currentUser?.id;
    const colClass = this.showSetB ? 'cols-b' : 'cols-a';

    bodyContainer.innerHTML = standings.map((p, index) => {
      const pid = p.participant_id || p.id;
      const isMe = Boolean(myParticipantId && pid === myParticipantId);
      const isFirst = index === 0;
      const rowId = `row_${pid || index}`;
      const zoneClass = p.rank <= 4 ? 'zone-row-ucl' : (p.rank <= 8 ? 'zone-row-challenge' : '');

      const prevScore = this.previousScores.get(rowId);
      const scoreKey = `${p.points}_${p.won}_${p.drawn}_${p.lost}`;
      const hasChanged = prevScore && prevScore !== scoreKey;
      this.previousScores.set(rowId, scoreKey);

      const gd = p.goal_diff !== undefined ? p.goal_diff : ((p.goals_for || 0) - (p.goals_against || 0));
      let gdClass = 'col-num-gd zero dimmed-zero';
      let gdText = '0';
      if (gd > 0) {
        gdClass = 'col-num-gd positive';
        gdText = `+${gd}`;
      } else if (gd < 0) {
        gdClass = 'col-num-gd negative';
        gdText = `${gd}`;
      }

      let statCells = '';
      if (this.showSetB) {
        // Set B: O', D, UG, O'G
        statCells = `
          <span class="col-num-mp ${p.played === 0 ? 'dimmed-zero' : ''}">${p.played || 0}</span>
          <span class="col-num-d ${p.drawn === 0 ? 'dimmed-zero' : ''}">${p.drawn || 0}</span>
          <span class="col-num-f ${p.goals_for === 0 ? 'dimmed-zero' : ''}">${p.goals_for || 0}</span>
          <span class="col-num-a ${p.goals_against === 0 ? 'dimmed-zero' : ''}">${p.goals_against || 0}</span>
        `;
      } else {
        // Set A (default): O', G', M, +/-
        statCells = `
          <span class="col-num-mp ${p.played === 0 ? 'dimmed-zero' : ''}">${p.played || 0}</span>
          <span class="col-num-w ${p.won === 0 ? 'dimmed-zero' : ''}">${p.won || 0}</span>
          <span class="col-num-l ${p.lost === 0 ? 'dimmed-zero' : ''}">${p.lost || 0}</span>
          <span class="${gdClass}">${gdText}</span>
        `;
      }

      const displayClub = p.club_name || p.player_name || "Noma'lum";
      const showSubPlayer = Boolean(p.club_name && p.player_name && p.club_name !== p.player_name);
      const logoHtml = UI.clubLogoHtml(p.club_logo, displayClub, p.club_badge_color, 26);

      return `
        <div
          class="table-data-row table-row-clickable ${colClass} ${zoneClass} ${isFirst ? 'rank-first' : ''} ${isMe ? 'is-current-user' : ''} ${hasChanged ? 'flash-update' : ''}"
          id="${rowId}"
          data-key="${rowId}"
          role="button"
          tabindex="0"
          onclick="StandingsView.openPlayerProfile(${pid})"
          onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();StandingsView.openPlayerProfile(${pid});}"
        >
          <span class="table-rank-cell">${p.rank}</span>
          <span class="table-club-cell">
            ${logoHtml}
            <span class="table-club-text">
              <span class="table-club-title-line">
                <em>${this.escape(displayClub)}</em>
                ${!showSubPlayer && p.is_vip ? '<b class="tag-vip">VIP</b>' : ''}
                ${!showSubPlayer && isMe ? '<b class="tag-siz">SIZ</b>' : ''}
              </span>
              ${showSubPlayer ? `
                <small class="table-player-sub">
                  <span>${this.escape(p.player_name)}</span>
                  ${p.is_vip ? '<b class="tag-vip">VIP</b>' : ''}
                  ${isMe ? '<b class="tag-siz">SIZ</b>' : ''}
                </small>
              ` : ''}
            </span>
          </span>
          ${statCells}
          <span class="col-num-pts">${p.points || 0}</span>
        </div>
      `;
    }).join('');

    if (animateFlip && this.previousPositions.size > 0) {
      this.applyFlipAnimation();
    }
  },

  /**
   * Dark-mode Player Profile Modal when clicking a club/row in Standings
   */
  async openPlayerProfile(participantId) {
    if (!participantId) return;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    UI.modal('playerProfileModal', `
      <div style="padding: 24px 8px; text-align: center;">
        <div class="spinner"></div>
        <div style="color: var(--text-secondary); font-size: 13px; margin-top: 8px;">O'yinchi profili yuklanmoqda...</div>
      </div>
    `);

    try {
      const res = await API.getPlayerProfile(participantId);
      const pr = res.profile;
      if (!pr) throw new Error("Profil topilmadi");
      const st = pr.stats || {};
      const gd = st.goal_diff || 0;
      const gdTxt = gd > 0 ? `+${gd}` : String(gd);
      const logoBig = UI.clubLogoHtml(pr.club_logo, pr.club_name || pr.player_name, pr.club_badge_color, 64);

      UI.modal('playerProfileModal', `
        <div class="pp-modal-head">
          <span class="admin-badge badge-cyan">${this.escape(pr.league_code || 'A')} Liga</span>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('playerProfileModal')" aria-label="Yopish">✕</button>
        </div>

        <div class="pp-hero">
          <div class="pp-logo-ring">${logoBig}</div>
          <h3 class="pp-club-name">
            ${this.escape(pr.club_name || pr.player_name)}
            ${pr.is_vip ? '<span class="tag-vip" style="margin-left:6px;vertical-align:middle;">VIP</span>' : ''}
          </h3>
          <div class="pp-player-name">
            <span>${this.escape(pr.player_name)}</span>
            ${pr.username && pr.player_name !== '@' + pr.username ? `<span class="pp-username">@${this.escape(pr.username)}</span>` : ''}
          </div>
          ${pr.club_league ? `<div class="pp-club-league">${this.escape(pr.club_league)}</div>` : ''}
        </div>

        <div class="pp-stats-grid">
          <div class="pp-stat-box">
            <small>O'RIN</small>
            <strong>#${st.rank ?? '—'}</strong>
          </div>
          <div class="pp-stat-box">
            <small>OCHKO</small>
            <strong class="text-cyan">${st.points ?? 0}</strong>
          </div>
          <div class="pp-stat-box">
            <small>G' - D - M</small>
            <strong><span class="text-win">${st.won ?? 0}</span>-<span class="text-muted">${st.drawn ?? 0}</span>-<span class="text-loss">${st.lost ?? 0}</span></strong>
          </div>
          <div class="pp-stat-box">
            <small>GOLLAR (+/-)</small>
            <strong>${st.goals_for ?? 0}:${st.goals_against ?? 0} <span style="font-size:11px;color:var(--text-secondary);">(${gdTxt})</span></strong>
          </div>
        </div>

        ${pr.telegram_link ? `
          <button
            type="button"
            class="pill on pp-tg-btn"
            id="ppWriteTelegramBtn"
            data-tg-link="${this.escape(pr.telegram_link)}"
            onclick="StandingsView.openTelegramDm(this.getAttribute('data-tg-link'))"
          >
            <svg class="i" viewBox="0 0 24 24"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/></svg>
            <span>Telegram lichkasiga yozish (${this.escape(pr.username ? '@' + pr.username : pr.player_name)})</span>
          </button>
        ` : `
          <div class="pp-no-username">Ushbu o'yinchi uchun Telegram lichka havolasi mavjud emas.</div>
        `}

        <button type="button" class="pill" style="width: 100%; margin-top: 10px;" onclick="UI.closeModal('playerProfileModal')">
          Yopish
        </button>
      `);
    } catch (err) {
      UI.closeModal('playerProfileModal');
      UI.toast(err.message || "Profilni yuklab bo'lmadi", 'error');
    }
  },

  openTelegramDm(url) {
    if (!url || (!url.startsWith('https://t.me/') && !url.startsWith('tg://user?id='))) return;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    if (window.TelegramService && typeof TelegramService.openTelegramLink === 'function') {
      TelegramService.openTelegramLink(url);
    } else if (url.startsWith('tg://')) {
      window.location.href = url;
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },

  /**
   * Lichkalar Modal: all clubs & @username links in selected league with instant search
   */
  _contactsCache: [],
  async openContactsModal(leagueCode = null) {
    const code = leagueCode || this.getActiveCode();
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    UI.modal('contactsModal', `
      <div class="pp-modal-head">
        <span class="admin-badge badge-cyan">${this.escape(code)} Liga • Lichkalar</span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('contactsModal')" aria-label="Yopish">✕</button>
      </div>
      <h3 style="text-align:left;margin-bottom:4px;">O'yinchilar lichkalari</h3>
      <p style="text-align:left;margin-bottom:10px;">Raqibingiz bilan o'yin vaqtini kelishish uchun to'g'ridan-to'g'ri yozing.</p>
      <div style="padding: 20px; text-align: center;"><div class="spinner"></div></div>
    `);

    try {
      const res = await API.getLeagueContacts(code);
      this._contactsCache = res.contacts || [];
      UI.modal('contactsModal', `
        <div class="pp-modal-head">
          <span class="admin-badge badge-cyan">${this.escape(code)} Liga • Lichkalar (${this._contactsCache.length})</span>
          <button type="button" class="pp-close-btn" onclick="UI.closeModal('contactsModal')" aria-label="Yopish">✕</button>
        </div>
        <h3 style="text-align:left;margin-bottom:8px;">O'yinchilar lichkalari</h3>
        <input
          type="search"
          id="contactsSearchInput"
          class="form-control"
          placeholder="Klub, ism yoki @username qidirish..."
          style="margin-bottom:10px;"
          oninput="StandingsView.filterContacts(this.value)"
        />
        <div class="contacts-list-scroll" id="contactsListBody">
          ${this.renderContactsItems(this._contactsCache)}
        </div>
        <button type="button" class="pill" style="width:100%;margin-top:12px;" onclick="UI.closeModal('contactsModal')">Yopish</button>
      `);
    } catch (err) {
      UI.closeModal('contactsModal');
      UI.toast(err.message || "Lichkalarni yuklab bo'lmadi", 'error');
    }
  },

  filterContacts(q) {
    const list = document.getElementById('contactsListBody');
    if (!list) return;
    const query = String(q || '').trim().toLowerCase();
    const filtered = query
      ? this._contactsCache.filter(c =>
          (c.club_name || '').toLowerCase().includes(query) ||
          (c.player_name || '').toLowerCase().includes(query) ||
          (c.username || '').toLowerCase().includes(query)
        )
      : this._contactsCache;
    list.innerHTML = this.renderContactsItems(filtered);
  },

  renderContactsItems(items) {
    if (!items || items.length === 0) {
      return `<div class="admin-empty-text">Mos o'yinchi topilmadi.</div>`;
    }
    return items.map(c => `
      <div class="contact-item-row">
        <div class="contact-item-left" onclick="UI.closeModal('contactsModal'); StandingsView.openPlayerProfile(${c.participant_id})" style="cursor:pointer;">
          ${UI.clubLogoHtml(c.club_logo, c.club_name || c.player_name, c.club_badge_color, 30)}
          <div class="contact-item-text">
            <strong>${this.escape(c.club_name || c.player_name)} ${c.is_vip ? '<b class="tag-vip">VIP</b>' : ''}</strong>
            <small>${this.escape(c.player_name)}${c.username && c.player_name !== '@' + c.username ? ' • @' + this.escape(c.username) : ''}</small>
          </div>
        </div>
        ${c.telegram_link ? `
          <button
            type="button"
            class="contact-dm-btn"
            data-tg-link="${this.escape(c.telegram_link)}"
            onclick="StandingsView.openTelegramDm(this.getAttribute('data-tg-link'))"
          >
            Yozish
          </button>
        ` : `<span class="contact-no-dm">Yo'q</span>`}
      </div>
    `).join('');
  },

  recordRowPositions() {
    this.previousPositions.clear();
    document.querySelectorAll('.table-data-row').forEach(r => {
      const key = r.getAttribute('data-key');
      if (key) this.previousPositions.set(key, r.getBoundingClientRect().top);
    });
  },

  applyFlipAnimation() {
    document.querySelectorAll('.table-data-row').forEach(r => {
      const key = r.getAttribute('data-key');
      if (key && this.previousPositions.has(key)) {
        const deltaY = this.previousPositions.get(key) - r.getBoundingClientRect().top;
        if (deltaY !== 0) {
          r.style.transform = `translateY(${deltaY}px)`;
          r.style.transition = 'none';
          requestAnimationFrame(() => {
            r.style.transition = 'transform 400ms cubic-bezier(0.2, 0.8, 0.2, 1)';
            r.style.transform = '';
          });
        }
      }
    });
  },

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.StandingsView = StandingsView;
