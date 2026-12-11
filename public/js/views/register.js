/**
 * Registration Modal with 4-League Picker + 32-Club Grid + Taken Club Lock (Shake + Red Toast)
 * eFootball 2026 Dark Mode Mobile UI
 */
const RegisterModal = {
  state: {
    leagueCode: 'A',
    clubFilter: 'ALL',
    clubSearch: '',
    selectedClubId: null,
    clubs: [],
    leaguesList: ['Premier League', 'La Liga', 'Serie A', 'Bundesliga', 'Ligue 1'],
    nickname: '',
    rulesAccepted: false
  },

  async show(initialLeagueCode = null) {
    this.close();
    const user = window.TelegramService?.getUser() || {};
    this.state.leagueCode = initialLeagueCode || window.App?.activeLeagueCode || 'A';
    this.state.clubFilter = 'ALL';
    this.state.clubSearch = '';
    this.state.selectedClubId = null;
    this.state.rulesAccepted = false;
    this.state.nickname = user.username || user.first_name || '';

    const modalHtml = `
      <div class="modal-overlay" id="registerModal" onclick="if(event.target===this) RegisterModal.close()">
        <div class="modal-dialog reg-club-dialog">
          <div class="pp-modal-head" style="margin-bottom: 8px;">
            <span class="admin-badge badge-cyan">RO'YXATDAN O'TISH</span>
            <button type="button" class="pp-close-btn" onclick="RegisterModal.close()" aria-label="Yopish">✕</button>
          </div>

          <h3 style="text-align: left; margin-bottom: 4px;">Liga va klubni tanlang</h3>
          <p style="text-align: left; margin-bottom: 12px;">Har bir ligada bitta klubni faqat 1 nafar o'yinchi tanlashi mumkin.</p>

          <!-- Division Selector -->
          <div class="reg-league-pills" id="regLeaguePills">
            ${['A', 'B', 'C', 'D'].map(code => `
              <button
                type="button"
                class="reg-div-pill ${code === this.state.leagueCode ? 'active' : ''}"
                data-div="${code}"
                onclick="RegisterModal.switchLeague('${code}')"
              >${code} Liga</button>
            `).join('')}
          </div>

          <!-- Error Alert Box -->
          <div id="regErrorAlert" class="reg-error-alert" role="alert"></div>

          <form id="regForm" onsubmit="RegisterModal.submit(event)">
            <!-- Nickname -->
            <div class="form-group" style="margin-bottom: 10px;">
              <label class="form-label" for="regNickname">O'yinchi Nickname (2–24 belgi):</label>
              <input
                type="text"
                id="regNickname"
                class="form-control"
                placeholder="Masalan: Shox, Ozod, Sardor..."
                value="${this.escape(this.state.nickname)}"
                required
                minlength="2"
                maxlength="24"
                autocomplete="off"
                oninput="RegisterModal.state.nickname = this.value"
              />
            </div>

            <!-- 32-Club Picker -->
            <div class="form-group" style="margin-bottom: 10px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <label class="form-label" style="margin:0;">Klubni tanlang (32 ta Top-5 klub):</label>
                <span id="regSelectedClubBadge" style="font-size:11.5px;color:var(--cyan);font-weight:700;">Tanlanmagan</span>
              </div>

              <input
                type="search"
                id="regClubSearch"
                class="form-control"
                placeholder="Klub qidirish (Real, Man City, PSG...)"
                style="margin-bottom: 8px; padding: 9px 12px; font-size: 13.5px;"
                oninput="RegisterModal.onClubSearch(this.value)"
              />

              <div class="club-filter-chips" id="regClubFilterChips">
                <button type="button" class="club-filter-chip active" data-filter="ALL" onclick="RegisterModal.setFilter('ALL')">Hammasi (32)</button>
                ${this.state.leaguesList.map(lg => `
                  <button type="button" class="club-filter-chip" data-filter="${this.escape(lg)}" onclick="RegisterModal.setFilter('${this.escape(lg)}')">${this.escape(lg)}</button>
                `).join('')}
              </div>

              <div class="club-picker-grid" id="regClubGrid">
                <div style="grid-column: 1 / -1; padding: 20px; text-align: center;">
                  <div class="spinner"></div>
                </div>
              </div>
            </div>

            <!-- Rules -->
            <div class="form-group" style="margin-bottom: 10px;">
              <label class="form-label">Turnir reglament va qoidalari:</label>
              <div class="rules-box" id="regRulesBox" style="max-height: 110px;">
                1. O'yin vaqti: 10 daqiqa, Extra/Pen yo'q, kayfiyat yuqori, zamen 6 ta.<br>
                2. Dedlayn: 24 soat (1 soat qolganda "go" taqiqlangan).<br>
                3. 3 ta texnik mag'lubiyat (0:3) = chetlatiladi.
              </div>
            </div>

            <!-- Mandatory Checkbox -->
            <label class="checkbox-wrap" style="margin-bottom: 12px;">
              <input type="checkbox" id="regRulesCheckbox" onchange="RegisterModal.onCheckChange(this)" />
              <span class="checkbox-label">Turnir shartlari va qoidalari bilan tanishdim, to'liq roziman.</span>
            </label>

            <div style="display: flex; gap: 10px;">
              <button type="submit" id="regSubmitBtn" class="pill on" style="flex: 1;" disabled>
                Ro'yxatdan o'tish
              </button>
              <button type="button" class="pill" onclick="RegisterModal.close()">Bekor qilish</button>
            </div>
          </form>
        </div>
      </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
    await this.loadLeagueClubsAndRules();
  },

  async switchLeague(code) {
    if (!['A', 'B', 'C', 'D'].includes(code)) return;
    this.state.leagueCode = code;
    this.state.selectedClubId = null;
    try { window.TelegramService?.haptic('selection'); } catch (e) {}

    document.querySelectorAll('#regLeaguePills .reg-div-pill').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-div') === code);
    });
    this.updateSelectedBadge();
    await this.loadLeagueClubsAndRules();
  },

  async loadLeagueClubsAndRules() {
    const grid = document.getElementById('regClubGrid');
    if (grid) {
      grid.innerHTML = `<div style="grid-column: 1 / -1; padding: 18px; text-align: center;"><div class="spinner"></div></div>`;
    }
    try {
      const [clubsRes, leagueRes] = await Promise.all([
        API.getLeagueClubs(this.state.leagueCode),
        API.getLeague(this.state.leagueCode).catch(() => null)
      ]);
      this.state.clubs = clubsRes.clubs || [];
      this.renderClubGrid();

      if (leagueRes?.league?.rules) {
        const box = document.getElementById('regRulesBox');
        if (box) box.innerHTML = this.escape(leagueRes.league.rules).replace(/\n/g, '<br>');
      }
    } catch (err) {
      if (grid) {
        grid.innerHTML = `<div style="grid-column:1/-1;color:var(--loss);font-size:12.5px;padding:12px;">Klublarni yuklab bo'lmadi: ${this.escape(err.message)}</div>`;
      }
    }
  },

  setFilter(leagueFilter) {
    this.state.clubFilter = leagueFilter;
    document.querySelectorAll('#regClubFilterChips .club-filter-chip').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-filter') === leagueFilter);
    });
    this.renderClubGrid();
  },

  onClubSearch(val) {
    this.state.clubSearch = String(val || '').trim().toLowerCase();
    this.renderClubGrid();
  },

  renderClubGrid() {
    const grid = document.getElementById('regClubGrid');
    if (!grid) return;

    const filter = this.state.clubFilter;
    const q = this.state.clubSearch;
    const list = (this.state.clubs || []).filter(c => {
      if (filter !== 'ALL' && c.league !== filter) return false;
      if (q && !c.name.toLowerCase().includes(q) && !c.league.toLowerCase().includes(q) && !c.shortName.toLowerCase().includes(q)) return false;
      return true;
    });

    if (list.length === 0) {
      grid.innerHTML = `<div style="grid-column: 1 / -1; text-align:center; padding:16px; color:var(--text-secondary); font-size:12.5px;">Mos klub topilmadi.</div>`;
      return;
    }

    grid.innerHTML = list.map(c => {
      const isSelected = this.state.selectedClubId === c.id && !c.is_taken;
      const cls = c.is_taken ? 'is-taken' : (isSelected ? 'is-selected' : '');
      return `
        <button
          type="button"
          class="club-pick-card ${cls}"
          id="clubCard_${this.escape(c.id)}"
          data-club-id="${this.escape(c.id)}"
          onclick="RegisterModal.onClickClub('${this.escape(c.id)}')"
        >
          ${UI.clubLogoHtml(c.logo, c.name, c.color, 32)}
          <div class="club-pick-meta">
            <strong>${this.escape(c.name)}</strong>
            ${c.is_taken
              ? `<span class="club-taken-badge">BAND • ${this.escape(c.taken_by_name || 'Band')}</span>`
              : `<small>${this.escape(c.league)}</small>`
            }
          </div>
        </button>
      `;
    }).join('');
  },

  onClickClub(clubId) {
    const club = (this.state.clubs || []).find(c => c.id === clubId);
    if (!club) return;

    if (club.is_taken) {
      // Shake animation + red Toast!
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      const cardEl = document.getElementById(`clubCard_${clubId}`);
      if (cardEl) {
        cardEl.classList.remove('club-shake');
        void cardEl.offsetWidth;
        cardEl.classList.add('club-shake');
      }
      UI.toast(`Bu klub band! Uni ${club.taken_by_name || 'boshqa o‘yinchi'} tanlagan — boshqa klub tanlang.`, 'error', 3800);
      return;
    }

    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    this.state.selectedClubId = club.id;
    this.updateSelectedBadge();
    this.renderClubGrid();
    this.updateSubmitState();
  },

  updateSelectedBadge() {
    const badge = document.getElementById('regSelectedClubBadge');
    if (!badge) return;
    const club = (this.state.clubs || []).find(c => c.id === this.state.selectedClubId);
    badge.textContent = club ? club.name : 'Tanlanmagan';
  },

  onCheckChange(checkbox) {
    this.state.rulesAccepted = Boolean(checkbox.checked);
    this.updateSubmitState();
  },

  updateSubmitState() {
    const btn = document.getElementById('regSubmitBtn');
    if (!btn) return;
    btn.disabled = !(this.state.rulesAccepted && this.state.selectedClubId);
  },

  close() {
    const m = document.getElementById('registerModal');
    if (m) {
      m.classList.add('closing');
      setTimeout(() => m.remove(), 180);
    }
  },

  async submit(e) {
    e.preventDefault();
    const nickInput = document.getElementById('regNickname');
    const checkbox = document.getElementById('regRulesCheckbox');
    const submitBtn = document.getElementById('regSubmitBtn');

    if (!checkbox || !checkbox.checked) {
      this.showError("Turnirda qatnashish uchun qoidalarga rozilik bildirish shart.");
      return;
    }

    if (!this.state.selectedClubId) {
      this.showError("Iltimos, ro'yxatdan o'tish uchun bo'sh klub tanlang.");
      return;
    }

    const nickname = (nickInput?.value || this.state.nickname || '').trim();
    if (nickname.length < 2) {
      this.showError("Nickname kamida 2 ta belgidan iborat bo'lishi shart.");
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Yuborilmoqda...";

    try {
      const res = await API.register({
        nickname,
        rules_accepted: true,
        league_code: this.state.leagueCode,
        club_id: this.state.selectedClubId
      });

      try { window.TelegramService?.haptic('success'); } catch (err) {}

      if (window.App) {
        App.setActiveLeague(this.state.leagueCode);
        if (res.participant) {
          App.currentUser = res.participant;
          try { localStorage.setItem('efootball_current_user', JSON.stringify(res.participant)); } catch (err) {}
          App.renderHeaderUser();
        }
      }

      this.close();

      if (window.App) {
        await App.checkUserRegistration();
        App.navigateTo('standings');
      }

      UI.toast(res.message || "Muvaffaqiyatli ro'yxatdan o'tdingiz!", 'success', 4200);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e2) {}
      submitBtn.disabled = false;
      submitBtn.textContent = "Ro'yxatdan o'tish";
      if (err.status === 409) {
        UI.toast(err.message || "Bu klub band! Boshqa klub tanlang.", 'error', 4200);
        this.state.selectedClubId = null;
        this.updateSelectedBadge();
        await this.loadLeagueClubsAndRules();
      } else {
        this.showError(err.message || "Ro'yxatdan o'tishda xatolik yuz berdi");
      }
    }
  },

  showError(msg) {
    const alertBox = document.getElementById('regErrorAlert');
    if (alertBox) {
      alertBox.textContent = msg;
      alertBox.style.display = 'block';
    } else {
      UI.toast(msg, 'error');
    }
  },

  escape(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  }
};

window.RegisterModal = RegisterModal;
