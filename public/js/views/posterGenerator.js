/**
 * Kanal Posteri Generator (Admin-Only HTML5 Canvas 1080x1350 PNG + Telegram Bot DM)
 * - Strictly restricted to authenticated Admins (isAdmin === true).
 * - Zero emojis in UI & Canvas (Lucide/Canvas vector icons only), dark mode (#050508 / #10131e), Rubik font.
 * - Uses /api/logo-proxy?url=... with crossOrigin="anonymous" so Canvas export never taints.
 * - Supports:
 *   A) Turnir Jadvali Posteri (1080x1350, 10-14 teams, ChL 1-4 blue + Challenge 5-8 green zones)
 *   B) TUR ANONSI Posteri (1080x1350, VS pills, scores hidden, MUDDAT: 23:30 GACHA)
 *   C) TUR NATIJALARI Posteri (1080x1350, scores, 0:3 tech results, amber QOLDIRILDI, red BEKOR QILINDI)
 */
const PosterGenerator = {
  WIDTH: 1080,
  HEIGHT: 1350,
  _logoCache: new Map(),
  _lastResult: null,
  _sending: false,
  _backBtnHandler: null,

  bindTelegramBackButton() {
    this.unbindTelegramBackButton();
    const bb = window.Telegram?.WebApp?.BackButton;
    if (!bb) return;
    this._backBtnHandler = () => this.closePreviewModal();
    try {
      bb.onClick(this._backBtnHandler);
      bb.show();
    } catch (e) {}
  },

  unbindTelegramBackButton() {
    const bb = window.Telegram?.WebApp?.BackButton;
    if (!bb) return;
    try {
      if (this._backBtnHandler) {
        bb.offClick(this._backBtnHandler);
        this._backBtnHandler = null;
      }
      bb.hide();
    } catch (e) {}
  },

  closePreviewModal() {
    this.unbindTelegramBackButton();
    UI.closeModal('posterPreviewModal');
  },

  isAdminAllowed() {
    return Boolean(window.App && App.isAdmin === true);
  },

  isIOSWebView() {
    if (window.UI && typeof UI.isIOSWebView === 'function') {
      return UI.isIOSWebView();
    }
    try {
      const ua = navigator.userAgent || '';
      const platform = navigator.platform || '';
      const isIOS = /iPad|iPhone|iPod/i.test(ua) || (platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
      const tgPlatform = String(window.Telegram?.WebApp?.platform || '').toLowerCase();
      return Boolean(isIOS || tgPlatform === 'ios');
    } catch (e) {
      return false;
    }
  },

  escape(str) {
    return window.UI ? UI.escape(str) : String(str || '');
  },

  /**
   * Load club logo through CORS-safe /api/logo-proxy with caching & timeout.
   */
  loadLogo(logoUrl) {
    if (!logoUrl || typeof logoUrl !== 'string') return Promise.resolve(null);
    const trimmed = logoUrl.trim();
    if (!trimmed) return Promise.resolve(null);

    if (this._logoCache.has(trimmed)) {
      return Promise.resolve(this._logoCache.get(trimmed));
    }

    const proxySrc = `/api/logo-proxy?url=${encodeURIComponent(trimmed)}`;

    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (val) this._logoCache.set(trimmed, val);
        resolve(val);
      };
      const timer = setTimeout(() => done(null), 5000);
      img.onload = () => {
        clearTimeout(timer);
        done(img.naturalWidth > 0 ? img : null);
      };
      img.onerror = () => {
        clearTimeout(timer);
        done(null);
      };
      img.src = proxySrc;
    });
  },

  roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  },

  truncateText(ctx, text, maxWidth) {
    const raw = String(text || '').trim();
    if (!raw) return '';
    if (ctx.measureText(raw).width <= maxWidth) return raw;
    let lo = 0;
    let hi = raw.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(raw.slice(0, mid) + '...').width <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return raw.slice(0, Math.max(1, lo)) + '...';
  },

  drawBanVectorIcon(ctx, cx, cy, size) {
    const r = size / 2;
    ctx.save();
    // Neutral gray circle fill
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#242836';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(156, 163, 175, 0.45)';
    ctx.stroke();

    // Lucide Ban vector inside
    const ir = r * 0.52;
    ctx.beginPath();
    ctx.arc(cx, cy, ir, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(2.2, size * 0.075);
    ctx.strokeStyle = '#9ca3af';
    ctx.stroke();

    const d = ir * 0.7;
    ctx.beginPath();
    ctx.moveTo(cx - d, cy - d);
    ctx.lineTo(cx + d, cy + d);
    ctx.stroke();
    ctx.restore();
  },

  drawClubEmblem(ctx, { img, name, shortName, color, isWithdrawn, cx, cy, size }) {
    if (isWithdrawn) {
      this.drawBanVectorIcon(ctx, cx, cy, size);
      return;
    }

    if (img) {
      ctx.save();
      const ratio = Math.min(size / img.naturalWidth, size / img.naturalHeight);
      const dw = img.naturalWidth * ratio;
      const dh = img.naturalHeight * ratio;
      ctx.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
      ctx.restore();
      return;
    }

    // Fallback colored Shield Monogram crest (e.g. PAX, NEF, NAS)
    const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(color || '')) ? color : '#1569ff';
    const monogram = window.UI?.clubMonogram
      ? UI.clubMonogram(name, shortName)
      : String(shortName || name || 'EF').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase();

    const w = size * 0.92;
    const h = size;
    const x0 = cx - w / 2;
    const y0 = cy - h / 2;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, y0);
    ctx.lineTo(x0 + w, y0 + h * 0.16);
    ctx.lineTo(x0 + w, y0 + h * 0.52);
    ctx.quadraticCurveTo(x0 + w, y0 + h * 0.84, cx, y0 + h);
    ctx.quadraticCurveTo(x0, y0 + h * 0.84, x0, y0 + h * 0.52);
    ctx.lineTo(x0, y0 + h * 0.16);
    ctx.closePath();

    ctx.fillStyle = safeColor;
    ctx.fill();

    // Inner dark sheen for contrast
    ctx.fillStyle = 'rgba(5, 8, 20, 0.32)';
    ctx.fill();

    ctx.lineWidth = Math.max(1.5, size * 0.05);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    const fontScale = monogram.length >= 3 ? 0.31 : 0.37;
    ctx.font = `700 ${Math.round(size * fontScale)}px Rubik, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(monogram, cx, cy + 1);
    ctx.restore();
  },

  drawStadiumBackdrop(ctx) {
    const W = this.WIDTH;
    const H = this.HEIGHT;

    // 1. Deep night stadium gradient (#050814 -> #0b1635)
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, '#050814');
    bgGrad.addColorStop(0.42, '#09132e');
    bgGrad.addColorStop(0.75, '#0b1635');
    bgGrad.addColorStop(1, '#040712');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // 2. Top-center electric cyan floodlight halo
    const topGlow = ctx.createRadialGradient(W * 0.5, 40, 20, W * 0.5, 90, 620);
    topGlow.addColorStop(0, 'rgba(25, 201, 255, 0.24)');
    topGlow.addColorStop(0.45, 'rgba(21, 105, 255, 0.11)');
    topGlow.addColorStop(1, 'rgba(5, 8, 20, 0)');
    ctx.fillStyle = topGlow;
    ctx.fillRect(0, 0, W, H * 0.65);

    // 3. Bottom-right ambient royal-blue bloom
    const brGlow = ctx.createRadialGradient(W * 0.88, H * 0.88, 10, W * 0.88, H * 0.88, 520);
    brGlow.addColorStop(0, 'rgba(21, 105, 255, 0.20)');
    brGlow.addColorStop(0.5, 'rgba(25, 201, 255, 0.06)');
    brGlow.addColorStop(1, 'rgba(5, 8, 20, 0)');
    ctx.fillStyle = brGlow;
    ctx.fillRect(0, H * 0.45, W, H * 0.55);

    // 4. Subtle geometric pitch arcs & diagonal sheen lines
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.028)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(W * 0.5, -140, 420, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(W * 0.5, H + 180, 460, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(25, 201, 255, 0.032)';
    ctx.lineWidth = 1.5;
    for (let i = -2; i <= 5; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 220, 0);
      ctx.lineTo(i * 220 + 380, H);
      ctx.stroke();
    }
    ctx.restore();

    // 5. Crisp top broadcast accent bar (#1569ff -> #19c9ff)
    const accentGrad = ctx.createLinearGradient(0, 0, W, 0);
    accentGrad.addColorStop(0, '#1569ff');
    accentGrad.addColorStop(0.5, '#19c9ff');
    accentGrad.addColorStop(1, '#1569ff');
    ctx.fillStyle = accentGrad;
    ctx.fillRect(0, 0, W, 7);
  },

  drawPosterHeader(ctx, { title, rightPillText }) {
    const padX = 48;

    // Eyebrow pill: EFOOTBALL SUPERLIGA
    ctx.save();
    ctx.font = '700 19px Rubik, sans-serif';
    const eyebrowText = 'EFOOTBALL SUPERLIGA';
    const eyW = ctx.measureText(eyebrowText).width + 38;
    this.roundRect(ctx, padX, 38, eyW, 38, 19);
    ctx.fillStyle = 'rgba(25, 201, 255, 0.11)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(25, 201, 255, 0.42)';
    ctx.stroke();

    ctx.fillStyle = '#19c9ff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(eyebrowText, padX + 19, 57);

    // Right status pill (Round / Season)
    if (rightPillText) {
      ctx.font = '600 18px Rubik, sans-serif';
      const rpW = ctx.measureText(rightPillText).width + 34;
      const rpX = this.WIDTH - padX - rpW;
      this.roundRect(ctx, rpX, 38, rpW, 38, 19);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.stroke();

      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'center';
      ctx.fillText(rightPillText, rpX + rpW / 2, 57);
    }

    // Main Headline (auto-scaled so long league + round titles fit cleanly inside 1080px)
    const maxTitleW = this.WIDTH - padX * 2;
    let titleSize = 46;
    ctx.font = `700 ${titleSize}px Rubik, sans-serif`;
    while (titleSize > 30 && ctx.measureText(title).width > maxTitleW) {
      titleSize -= 2;
      ctx.font = `700 ${titleSize}px Rubik, sans-serif`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(this.truncateText(ctx, title, maxTitleW), padX, 134);

    // Sleek electric gradient accent bar under title
    const barGrad = ctx.createLinearGradient(padX, 0, padX + 150, 0);
    barGrad.addColorStop(0, '#1569ff');
    barGrad.addColorStop(1, '#19c9ff');
    this.roundRect(ctx, padX, 148, 148, 5, 3);
    ctx.fillStyle = barGrad;
    ctx.fill();
    ctx.restore();
  },

  drawPosterFooter(ctx, leftDrawFn) {
    const padX = 48;
    const footerY = 1266;

    ctx.save();
    // Divider line
    const lineGrad = ctx.createLinearGradient(padX, 0, this.WIDTH - padX, 0);
    lineGrad.addColorStop(0, 'rgba(255, 255, 255, 0.05)');
    lineGrad.addColorStop(0.5, 'rgba(25, 201, 255, 0.28)');
    lineGrad.addColorStop(1, 'rgba(255, 255, 255, 0.05)');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(padX, footerY - 22, this.WIDTH - padX * 2, 1.5);

    if (typeof leftDrawFn === 'function') {
      leftDrawFn(ctx, padX, footerY + 18);
    }

    // Right signature: @efootballleagueuz
    ctx.font = '700 24px Rubik, sans-serif';
    ctx.fillStyle = '#19c9ff';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('@efootballleagueuz', this.WIDTH - padX, footerY + 18);
    ctx.restore();
  },

  /**
   * A) Render 1080x1350 Standings Poster
   */
  async renderStandingsCanvas(overview) {
    const league = overview.league || {};
    const code = (league.code || 'A').toUpperCase();
    const curRound = league.current_round || 1;
    const standings = Array.isArray(overview.standings) ? overview.standings : [];

    // Preload all club logos in parallel via CORS-safe proxy
    const logoEntries = await Promise.all(
      standings.map(async (row) => [row.participant_id || row.id, row.status === 'withdrawn' ? null : await this.loadLogo(row.club_logo)])
    );
    const logoMap = new Map(logoEntries);

    const canvas = document.createElement('canvas');
    canvas.width = this.WIDTH;
    canvas.height = this.HEIGHT;
    const ctx = canvas.getContext('2d');

    this.drawStadiumBackdrop(ctx);
    this.drawPosterHeader(ctx, {
      title: `${code} LIGA • TURNIR JADVALI`,
      rightPillText: `${curRound}-TUR • ${String(league.season || '1-MAVSUM').toUpperCase()}`
    });

    const padX = 48;
    const tableW = this.WIDTH - padX * 2; // 984

    // Column center X positions (8 crisp columns: #, Klub, O', G', D, M, +/-, O)
    const colRank = padX + 34;
    const colClubX = padX + 74;
    const colPlayed = padX + 592;
    const colWon = padX + 658;
    const colDrawn = padX + 722;
    const colLost = padX + 786;
    const colGd = padX + 862;
    const colPts = padX + 940;

    // Table Header Bar
    const headY = 176;
    const headH = 44;
    this.roundRect(ctx, padX, headY, tableW, headH, 12);
    ctx.fillStyle = 'rgba(13, 21, 43, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.stroke();

    ctx.font = '700 17px Rubik, sans-serif';
    ctx.fillStyle = '#8b95b3';
    ctx.textBaseline = 'middle';
    const headCy = headY + headH / 2;

    ctx.textAlign = 'center';
    ctx.fillText('#', colRank, headCy);
    ctx.textAlign = 'left';
    ctx.fillText('KLUB / O\'YINCHI', colClubX, headCy);
    ctx.textAlign = 'center';
    ctx.fillText("O'", colPlayed, headCy);
    ctx.fillText("G'", colWon, headCy);
    ctx.fillText('D', colDrawn, headCy);
    ctx.fillText('M', colLost, headCy);
    ctx.fillText('+/-', colGd, headCy);
    ctx.fillStyle = '#19c9ff';
    ctx.fillText('O', colPts, headCy);

    // Rows Area (y=230 .. 1230 => 1000px available)
    const rowsStartY = 230;
    const availH = 998;
    const count = Math.max(standings.length, 1);
    const gap = count >= 14 ? 7 : 10;
    const rowH = Math.max(54, Math.min(76, Math.floor((availH - (count - 1) * gap) / count)));
    const logoSize = Math.min(40, Math.round(rowH * 0.62));

    if (standings.length === 0) {
      ctx.font = '600 28px Rubik, sans-serif';
      ctx.fillStyle = '#8b95b3';
      ctx.textAlign = 'center';
      ctx.fillText(`${code} Ligada hali jamoalar mavjud emas`, this.WIDTH / 2, 680);
    } else {
      standings.forEach((row, idx) => {
        const y = rowsStartY + idx * (rowH + gap);
        const cy = y + rowH / 2;
        const rank = row.rank || (idx + 1);
        const isUcl = rank <= 4;
        const isChallenge = rank >= 5 && rank <= 8;
        const isWithdrawn = row.status === 'withdrawn';
        const pid = row.participant_id || row.id;

        // Row background card
        this.roundRect(ctx, padX, y, tableW, rowH, 13);
        if (rank === 1) {
          const g1 = ctx.createLinearGradient(padX, y, padX + tableW, y);
          g1.addColorStop(0, 'rgba(21, 105, 255, 0.26)');
          g1.addColorStop(0.55, 'rgba(18, 28, 56, 0.92)');
          g1.addColorStop(1, 'rgba(14, 21, 42, 0.90)');
          ctx.fillStyle = g1;
        } else if (isUcl) {
          const gUcl = ctx.createLinearGradient(padX, y, padX + tableW, y);
          gUcl.addColorStop(0, 'rgba(25, 201, 255, 0.14)');
          gUcl.addColorStop(0.45, 'rgba(16, 23, 44, 0.88)');
          gUcl.addColorStop(1, 'rgba(13, 19, 37, 0.86)');
          ctx.fillStyle = gUcl;
        } else if (isChallenge) {
          const gCh = ctx.createLinearGradient(padX, y, padX + tableW, y);
          gCh.addColorStop(0, 'rgba(45, 224, 138, 0.12)');
          gCh.addColorStop(0.45, 'rgba(16, 23, 44, 0.86)');
          gCh.addColorStop(1, 'rgba(13, 19, 37, 0.84)');
          ctx.fillStyle = gCh;
        } else {
          ctx.fillStyle = isWithdrawn ? 'rgba(14, 18, 32, 0.62)' : (idx % 2 === 0 ? 'rgba(16, 22, 41, 0.84)' : 'rgba(13, 18, 34, 0.80)');
        }
        ctx.fill();

        ctx.lineWidth = rank === 1 ? 1.5 : 1;
        ctx.strokeStyle = rank === 1
          ? 'rgba(25, 201, 255, 0.45)'
          : 'rgba(255, 255, 255, 0.065)';
        ctx.stroke();

        // Zone left accent bar
        if (isUcl || isChallenge) {
          this.roundRect(ctx, padX + 2, y + 6, 6, rowH - 12, 3);
          ctx.fillStyle = isUcl ? '#19c9ff' : '#2de08a';
          ctx.fill();
        }

        // Rank number
        ctx.font = `700 ${rank === 1 ? 24 : 21}px Rubik, sans-serif`;
        ctx.fillStyle = rank === 1 ? '#19c9ff' : (isUcl ? '#7dd3fc' : (isChallenge ? '#6ee7b7' : (isWithdrawn ? '#64748b' : '#cbd5e1')));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(rank), colRank, cy);

        // Club Logo or neutral gray Ban icon
        const emblemCx = colClubX + logoSize / 2;
        const displayClub = isWithdrawn ? (row.club_name || 'Chetlatilgan') : (row.club_name || row.player_name || "Noma'lum");
        this.drawClubEmblem(ctx, {
          img: logoMap.get(pid) || null,
          name: displayClub,
          shortName: row.club_short || '',
          color: row.club_badge_color,
          isWithdrawn,
          cx: emblemCx,
          cy,
          size: logoSize
        });

        // Club Name + @username
        const textX = colClubX + logoSize + 14;
        const maxClubW = (colPlayed - 36) - textX;
        const subLine = isWithdrawn
          ? 'Turnirdan chetlatilgan'
          : (row.username ? `@${String(row.username).replace(/^@+/, '')}` : (row.player_name && row.player_name !== displayClub ? row.player_name : ''));

        ctx.textAlign = 'left';
        if (subLine) {
          ctx.font = `700 ${rowH >= 64 ? 22 : 20}px Rubik, sans-serif`;
          ctx.fillStyle = isWithdrawn ? '#9ca3af' : '#ffffff';
          ctx.fillText(this.truncateText(ctx, displayClub, maxClubW), textX, cy - 10);

          ctx.font = '500 14.5px Rubik, sans-serif';
          ctx.fillStyle = isWithdrawn ? '#64748b' : '#8b95b3';
          ctx.fillText(this.truncateText(ctx, subLine, maxClubW), textX, cy + 13);
        } else {
          ctx.font = `700 ${rowH >= 64 ? 22 : 20}px Rubik, sans-serif`;
          ctx.fillStyle = isWithdrawn ? '#9ca3af' : '#ffffff';
          ctx.fillText(this.truncateText(ctx, displayClub, maxClubW), textX, cy);
        }

        // Numeric Stat Columns
        const gd = row.goal_diff !== undefined ? row.goal_diff : ((row.goals_for || 0) - (row.goals_against || 0));
        const gdStr = gd > 0 ? `+${gd}` : String(gd);

        ctx.textAlign = 'center';
        ctx.font = '500 20px Rubik, sans-serif';
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(String(row.played || 0), colPlayed, cy);

        ctx.font = '600 20px Rubik, sans-serif';
        ctx.fillStyle = (row.won || 0) > 0 ? '#2de08a' : 'rgba(148, 163, 184, 0.45)';
        ctx.fillText(String(row.won || 0), colWon, cy);

        ctx.font = '500 20px Rubik, sans-serif';
        ctx.fillStyle = (row.drawn || 0) > 0 ? '#94a3b8' : 'rgba(148, 163, 184, 0.42)';
        ctx.fillText(String(row.drawn || 0), colDrawn, cy);

        ctx.font = '600 20px Rubik, sans-serif';
        ctx.fillStyle = (row.lost || 0) > 0 ? '#ff4d6d' : 'rgba(148, 163, 184, 0.45)';
        ctx.fillText(String(row.lost || 0), colLost, cy);

        ctx.font = '600 20px Rubik, sans-serif';
        ctx.fillStyle = gd > 0 ? '#2de08a' : (gd < 0 ? '#ff4d6d' : '#94a3b8');
        ctx.fillText(gdStr, colGd, cy);

        // Points highlight pill
        const ptsPillW = 62;
        const ptsPillH = Math.min(40, rowH - 16);
        this.roundRect(ctx, colPts - ptsPillW / 2, cy - ptsPillH / 2, ptsPillW, ptsPillH, 10);
        ctx.fillStyle = rank === 1
          ? 'rgba(25, 201, 255, 0.22)'
          : (isUcl ? 'rgba(21, 105, 255, 0.18)' : 'rgba(255, 255, 255, 0.065)');
        ctx.fill();

        ctx.font = '700 23px Rubik, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(row.points || 0), colPts, cy + 1);
      });
    }

    // Footer: Zone legend + @efootballleagueuz
    this.drawPosterFooter(ctx, (c, x, y) => {
      c.textAlign = 'left';
      c.textBaseline = 'middle';

      // Blue dot: 1-4 ChL
      c.beginPath();
      c.arc(x + 8, y, 7, 0, Math.PI * 2);
      c.fillStyle = '#19c9ff';
      c.fill();
      c.font = '600 19px Rubik, sans-serif';
      c.fillStyle = '#e2e8f0';
      c.fillText('1–4: Chempionlar Ligasi', x + 24, y);

      // Green dot: 5-8 Challenge
      const x2 = x + 286;
      c.beginPath();
      c.arc(x2 + 8, y, 7, 0, Math.PI * 2);
      c.fillStyle = '#2de08a';
      c.fill();
      c.fillStyle = '#e2e8f0';
      c.fillText('5–8: Chellenj Liga', x2 + 24, y);
    });

    return {
      dataUrl: canvas.toDataURL('image/png'),
      jpegDataUrl: canvas.toDataURL('image/jpeg', 0.88),
      filename: `efootball_${code.toLowerCase()}_liga_jadval_${curRound}tur.png`,
      jpegFilename: `efootball_${code.toLowerCase()}_liga_jadval_${curRound}tur.jpg`,
      caption: `<b>${code} LIGA • TURNIR JADVALI (${curRound}-tur)</b>\n\n@efootballleagueuz`
    };
  },

  /**
   * Extract HH:mm time in Asia/Tashkent (UTC+5) from round_deadline_at or default '23:30'.
   */
  getDeadlineTimeLabel(league) {
    const raw = league?.round_deadline_at;
    if (raw) {
      const str = String(raw).trim();
      const directTime = str.match(/^(\d{1,2}):(\d{2})$/);
      if (directTime) {
        return `${directTime[1].padStart(2, '0')}:${directTime[2]}`;
      }
      const d = new Date(str);
      if (!isNaN(d.getTime())) {
        const uz = new Date(d.getTime() + 5 * 60 * 60 * 1000);
        const hh = String(uz.getUTCHours()).padStart(2, '0');
        const mm = String(uz.getUTCMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
      }
    }
    return '23:30';
  },

  /**
   * B & C) Render 1080x1350 Round Poster:
   *  - mode === 'announce' (TUR ANONSI): VS pills, scores hidden, header "[LIGA NOMI] — [N]-TUR ANONSI", footer "MUDDAT: 23:30 GACHA"
   *  - mode === 'results' (TUR NATIJALARI): scores & tech results, amber QOLDIRILDI for postponed, red BEKOR QILINDI only for cancelled
   */
  async renderRoundCanvas(overview, roundNumber, mode = 'results') {
    const league = overview.league || {};
    const code = (league.code || 'A').toUpperCase();
    const leagueTitleUpper = String(league.name || `${code} LIGA`).trim().toUpperCase();
    const round = parseInt(roundNumber, 10) || league.current_round || 1;
    const isAnnounceMode = mode === 'announce' || mode === 'round_announce';
    const deadlineTime = this.getDeadlineTimeLabel(league);

    const allMatches = Array.isArray(overview.matches) ? overview.matches : [];
    const roundMatches = allMatches.filter(m => parseInt(m.round, 10) === round);

    const finishedCount = roundMatches.filter(m => m.status === 'finished').length;
    const postponedCount = roundMatches.filter(m => m.status === 'postponed').length;
    const cancelledCount = roundMatches.filter(m => m.status === 'cancelled').length;
    const pendingCount = roundMatches.length - finishedCount - postponedCount - cancelledCount;

    // Preload all unique club logos in this round
    const uniqueLogos = new Set();
    for (const m of roundMatches) {
      if (m.home_status !== 'withdrawn' && m.home_club_logo) uniqueLogos.add(m.home_club_logo);
      if (m.away_status !== 'withdrawn' && m.away_club_logo) uniqueLogos.add(m.away_club_logo);
    }
    const loadedPairs = await Promise.all(
      Array.from(uniqueLogos).map(async (u) => [u, await this.loadLogo(u)])
    );
    const logoByUrl = new Map(loadedPairs);

    const canvas = document.createElement('canvas');
    canvas.width = this.WIDTH;
    canvas.height = this.HEIGHT;
    const ctx = canvas.getContext('2d');

    this.drawStadiumBackdrop(ctx);
    this.drawPosterHeader(ctx, {
      title: isAnnounceMode
        ? `${leagueTitleUpper} — ${round}-TUR ANONSI`
        : `${leagueTitleUpper} — ${round}-TUR NATIJALARI`,
      rightPillText: `${code} LIGA • ${String(league.season || '1-MAVSUM').toUpperCase()}`
    });

    const padX = 48;
    const cardW = this.WIDTH - padX * 2; // 984
    const centerX = this.WIDTH / 2;

    if (roundMatches.length === 0) {
      ctx.font = '600 28px Rubik, sans-serif';
      ctx.fillStyle = '#8b95b3';
      ctx.textAlign = 'center';
      ctx.fillText(`${code} Liga ${round}-turda uchrashuvlar topilmadi`, centerX, 680);
    } else {
      const areaTop = 192;
      const availH = 1024;
      const n = roundMatches.length;
      const gap = n >= 8 ? 14 : 18;
      const cardH = Math.max(92, Math.min(134, Math.floor((availH - (n - 1) * gap) / n)));
      const totalBlockH = n * cardH + (n - 1) * gap;
      const startY = areaTop + Math.max(0, Math.floor((availH - totalBlockH) / 2));
      const logoSize = Math.min(62, Math.round(cardH * 0.52));

      roundMatches.forEach((m, idx) => {
        const y = startY + idx * (cardH + gap);
        const cy = y + cardH / 2;

        // In TUR ANONSI mode, hide scores and show crisp VS pills for every match
        const isFinished = !isAnnounceMode && m.status === 'finished' && m.home_score !== null && m.away_score !== null;
        const isPostponed = !isAnnounceMode && m.status === 'postponed';
        const isCancelled = !isAnnounceMode && m.status === 'cancelled';
        const homeWon = isFinished && m.home_score > m.away_score;
        const awayWon = isFinished && m.away_score > m.home_score;

        const homeWithdrawn = m.home_status === 'withdrawn';
        const awayWithdrawn = m.away_status === 'withdrawn';
        const homeClub = homeWithdrawn ? (m.home_club_name || 'Chetlatilgan') : (m.home_club_name || m.home_player_name || 'Mezbon');
        const awayClub = awayWithdrawn ? (m.away_club_name || 'Chetlatilgan') : (m.away_club_name || m.away_player_name || 'Mehmon');
        const homeUser = homeWithdrawn
          ? 'Chetlatilgan'
          : (m.home_username ? `@${String(m.home_username).replace(/^@+/, '')}` : (m.home_player_name && m.home_player_name !== homeClub ? m.home_player_name : ''));
        const awayUser = awayWithdrawn
          ? 'Chetlatilgan'
          : (m.away_username ? `@${String(m.away_username).replace(/^@+/, '')}` : (m.away_player_name && m.away_player_name !== awayClub ? m.away_player_name : ''));

        // Card container
        this.roundRect(ctx, padX, y, cardW, cardH, 20);
        const cardGrad = ctx.createLinearGradient(padX, y, padX + cardW, y);
        if (isCancelled) {
          cardGrad.addColorStop(0, 'rgba(28, 16, 26, 0.85)');
          cardGrad.addColorStop(0.5, 'rgba(18, 14, 24, 0.92)');
          cardGrad.addColorStop(1, 'rgba(28, 16, 26, 0.85)');
        } else if (isPostponed) {
          cardGrad.addColorStop(0, 'rgba(42, 31, 14, 0.78)');
          cardGrad.addColorStop(0.5, 'rgba(22, 20, 26, 0.92)');
          cardGrad.addColorStop(1, 'rgba(42, 31, 14, 0.78)');
        } else {
          cardGrad.addColorStop(0, homeWon ? 'rgba(21, 105, 255, 0.18)' : 'rgba(16, 23, 44, 0.88)');
          cardGrad.addColorStop(0.5, 'rgba(12, 18, 36, 0.94)');
          cardGrad.addColorStop(1, awayWon ? 'rgba(21, 105, 255, 0.18)' : 'rgba(16, 23, 44, 0.88)');
        }
        ctx.fillStyle = cardGrad;
        ctx.fill();

        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isCancelled
          ? 'rgba(255, 77, 109, 0.34)'
          : (isPostponed ? 'rgba(245, 158, 11, 0.42)' : 'rgba(255, 255, 255, 0.09)');
        ctx.stroke();

        // Winner side subtle edge bar
        if (homeWon) {
          this.roundRect(ctx, padX + 2, y + 14, 5, cardH - 28, 3);
          ctx.fillStyle = '#2de08a';
          ctx.fill();
        } else if (awayWon) {
          this.roundRect(ctx, padX + cardW - 7, y + 14, 5, cardH - 28, 3);
          ctx.fillStyle = '#2de08a';
          ctx.fill();
        }

        // Home Logo (Left)
        const homeLogoCx = padX + 26 + logoSize / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(homeLogoCx, cy, logoSize / 2 + 6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
        ctx.fill();
        ctx.restore();
        this.drawClubEmblem(ctx, {
          img: homeWithdrawn ? null : (logoByUrl.get(m.home_club_logo) || null),
          name: homeClub,
          shortName: m.home_club_short || '',
          color: m.home_badge_color,
          isWithdrawn: homeWithdrawn,
          cx: homeLogoCx,
          cy,
          size: logoSize
        });

        // Away Logo (Right)
        const awayLogoCx = padX + cardW - 26 - logoSize / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(awayLogoCx, cy, logoSize / 2 + 6, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
        ctx.fill();
        ctx.restore();
        this.drawClubEmblem(ctx, {
          img: awayWithdrawn ? null : (logoByUrl.get(m.away_club_logo) || null),
          name: awayClub,
          shortName: m.away_club_short || '',
          color: m.away_badge_color,
          isWithdrawn: awayWithdrawn,
          cx: awayLogoCx,
          cy,
          size: logoSize
        });

        // Center Score / VS / QOLDIRILDI (amber) / BEKOR QILINDI (red) Pill
        const pillW = isCancelled ? 248 : (isPostponed ? 228 : 176);
        const pillH = Math.min(64, cardH - 28);
        const pillX = centerX - pillW / 2;
        const pillY = cy - pillH / 2;

        this.roundRect(ctx, pillX, pillY, pillW, pillH, 16);
        if (isCancelled) {
          const cancelGrad = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY + pillH);
          cancelGrad.addColorStop(0, '#c8102e');
          cancelGrad.addColorStop(1, '#990f24');
          ctx.fillStyle = cancelGrad;
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = 'rgba(255, 160, 176, 0.72)';
          ctx.stroke();

          // Clean white ban-circle vector icon inside pill
          const iconCx = pillX + 32;
          const iconR = 13;
          ctx.save();
          ctx.beginPath();
          ctx.arc(iconCx, cy, iconR, 0, Math.PI * 2);
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
          const diag = iconR * 0.68;
          ctx.beginPath();
          ctx.moveTo(iconCx - diag, cy - diag);
          ctx.lineTo(iconCx + diag, cy + diag);
          ctx.stroke();
          ctx.restore();

          ctx.font = '700 20px Rubik, sans-serif';
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText('BEKOR QILINDI', pillX + 55, cy + 1);
        } else if (isPostponed) {
          // Amber / gold translucent pill (#F59E0B border & text)
          ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#F59E0B';
          ctx.stroke();

          // Crisp amber clock vector icon inside pill
          const iconCx = pillX + 34;
          const iconR = 12;
          ctx.save();
          ctx.beginPath();
          ctx.arc(iconCx, cy, iconR, 0, Math.PI * 2);
          ctx.lineWidth = 2.6;
          ctx.strokeStyle = '#F59E0B';
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(iconCx, cy - 6);
          ctx.lineTo(iconCx, cy);
          ctx.lineTo(iconCx + 5, cy + 3);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.stroke();
          ctx.restore();

          ctx.font = '700 21px Rubik, sans-serif';
          ctx.fillStyle = '#F59E0B';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText('QOLDIRILDI', pillX + 56, cy + 1);
        } else if (isFinished) {
          ctx.fillStyle = 'rgba(5, 9, 22, 0.94)';
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(25, 201, 255, 0.36)';
          ctx.stroke();

          ctx.font = '700 35px Rubik, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';

          // Draw home score, colon, away score with winner pop
          ctx.fillStyle = homeWon ? '#2de08a' : '#ffffff';
          ctx.fillText(String(m.home_score), centerX - 42, cy + 1);
          ctx.fillStyle = '#64748b';
          ctx.fillText(':', centerX, cy - 1);
          ctx.fillStyle = awayWon ? '#2de08a' : '#ffffff';
          ctx.fillText(String(m.away_score), centerX + 42, cy + 1);
        } else {
          const vsGrad = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY + pillH);
          vsGrad.addColorStop(0, '#1569ff');
          vsGrad.addColorStop(1, '#19c9ff');
          ctx.fillStyle = vsGrad;
          ctx.fill();

          ctx.font = '700 28px Rubik, sans-serif';
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('VS', centerX, cy + 1);
        }

        // Home Club Text (Left of center pill)
        const homeTextX = homeLogoCx + logoSize / 2 + 18;
        const maxSideW = (pillX - 18) - homeTextX;
        const clubFontSize = cardH >= 112 ? 24 : 21;

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${clubFontSize}px Rubik, sans-serif`;
        ctx.fillStyle = homeWithdrawn ? '#9ca3af' : (isFinished && awayWon ? '#cbd5e1' : '#ffffff');
        ctx.fillText(this.truncateText(ctx, homeClub, maxSideW), homeTextX, homeUser ? cy - 12 : cy);

        if (homeUser) {
          ctx.font = '500 15.5px Rubik, sans-serif';
          ctx.fillStyle = homeWithdrawn ? '#64748b' : '#8b95b3';
          ctx.fillText(this.truncateText(ctx, homeUser, maxSideW), homeTextX, cy + 15);
        }

        // Away Club Text (Right of center pill, right-aligned)
        const awayTextRightX = awayLogoCx - logoSize / 2 - 18;
        const maxAwayW = awayTextRightX - (pillX + pillW + 18);

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${clubFontSize}px Rubik, sans-serif`;
        ctx.fillStyle = awayWithdrawn ? '#9ca3af' : (isFinished && homeWon ? '#cbd5e1' : '#ffffff');
        ctx.fillText(this.truncateText(ctx, awayClub, maxAwayW), awayTextRightX, awayUser ? cy - 12 : cy);

        if (awayUser) {
          ctx.font = '500 15.5px Rubik, sans-serif';
          ctx.fillStyle = awayWithdrawn ? '#64748b' : '#8b95b3';
          ctx.fillText(this.truncateText(ctx, awayUser, maxAwayW), awayTextRightX, cy + 15);
        }
      });
    }

    // Footer: Deadline (TUR ANONSI) OR Round Summary Stats (TUR NATIJALARI) + @efootballleagueuz
    this.drawPosterFooter(ctx, (c, x, y) => {
      c.textAlign = 'left';
      c.textBaseline = 'middle';

      if (isAnnounceMode) {
        c.font = '700 22px Rubik, sans-serif';
        c.fillStyle = '#ffffff';
        c.fillText(`MUDDAT: ${deadlineTime} GACHA`, x, y);
        return;
      }

      c.font = '600 19px Rubik, sans-serif';
      const parts = [];
      parts.push({ label: `O'tkazildi: ${finishedCount}`, color: '#2de08a' });
      if (postponedCount > 0) {
        parts.push({ label: `Qoldirildi: ${postponedCount}`, color: '#F59E0B' });
      }
      if (cancelledCount > 0) {
        parts.push({ label: `Bekor qilindi: ${cancelledCount}`, color: '#ff6b86' });
      }
      if (pendingCount > 0) {
        parts.push({ label: `Kutilmoqda: ${pendingCount}`, color: '#94a3b8' });
      }

      let curX = x;
      parts.forEach((p, idx) => {
        if (idx > 0) {
          c.fillStyle = 'rgba(255,255,255,0.28)';
          c.fillText('|', curX, y);
          curX += 20;
        }
        c.fillStyle = p.color;
        c.fillText(p.label, curX, y);
        curX += c.measureText(p.label).width + 16;
      });
    });

    const baseRoundFilename = isAnnounceMode
      ? `efootball_${code.toLowerCase()}_liga_${round}tur_anons`
      : `efootball_${code.toLowerCase()}_liga_${round}tur_natijalar`;
    return {
      dataUrl: canvas.toDataURL('image/png'),
      jpegDataUrl: canvas.toDataURL('image/jpeg', 0.88),
      filename: `${baseRoundFilename}.png`,
      jpegFilename: `${baseRoundFilename}.jpg`,
      caption: isAnnounceMode
        ? `<b>${leagueTitleUpper} — ${round}-TUR ANONSI</b>\nMuddat: ${deadlineTime} gacha\n\n@efootballleagueuz`
        : `<b>${leagueTitleUpper} — ${round}-TUR NATIJALARI</b>\n\n@efootballleagueuz`
    };
  },

  /**
   * Themed Stadium Backdrop for ChL (Royal Blue + Gold), Challenge (Deep Teal/Emerald + Cyan),
   * and Top Scorers (Black + Gold).
   */
  drawThemedBackdrop(ctx, theme = 'ucl') {
    const W = this.WIDTH;
    const H = this.HEIGHT;

    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    if (theme === 'challenge') {
      bgGrad.addColorStop(0, '#071c24');
      bgGrad.addColorStop(0.45, '#09222d');
      bgGrad.addColorStop(0.78, '#0b1826');
      bgGrad.addColorStop(1, '#0b1220');
    } else if (theme === 'scorers') {
      bgGrad.addColorStop(0, '#07060a');
      bgGrad.addColorStop(0.42, '#141008');
      bgGrad.addColorStop(0.78, '#171209');
      bgGrad.addColorStop(1, '#050508');
    } else {
      // Royal Blue + Gold UEFA UCL theme
      bgGrad.addColorStop(0, '#030824');
      bgGrad.addColorStop(0.42, '#071547');
      bgGrad.addColorStop(0.78, '#0b1c5c');
      bgGrad.addColorStop(1, '#04081d');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Top floodlight halo
    const topGlow = ctx.createRadialGradient(W * 0.5, 45, 20, W * 0.5, 95, 640);
    if (theme === 'challenge') {
      topGlow.addColorStop(0, 'rgba(25, 201, 255, 0.28)');
      topGlow.addColorStop(0.48, 'rgba(16, 185, 129, 0.14)');
      topGlow.addColorStop(1, 'rgba(7, 28, 36, 0)');
    } else if (theme === 'scorers') {
      topGlow.addColorStop(0, 'rgba(251, 191, 36, 0.28)');
      topGlow.addColorStop(0.48, 'rgba(245, 158, 11, 0.12)');
      topGlow.addColorStop(1, 'rgba(7, 6, 10, 0)');
    } else {
      topGlow.addColorStop(0, 'rgba(251, 191, 36, 0.22)');
      topGlow.addColorStop(0.42, 'rgba(37, 99, 235, 0.20)');
      topGlow.addColorStop(1, 'rgba(3, 8, 36, 0)');
    }
    ctx.fillStyle = topGlow;
    ctx.fillRect(0, 0, W, H * 0.65);

    // Bottom corner ambient bloom
    const brGlow = ctx.createRadialGradient(W * 0.86, H * 0.88, 10, W * 0.86, H * 0.88, 520);
    if (theme === 'challenge') {
      brGlow.addColorStop(0, 'rgba(45, 224, 138, 0.20)');
      brGlow.addColorStop(0.55, 'rgba(25, 201, 255, 0.08)');
      brGlow.addColorStop(1, 'rgba(11, 18, 32, 0)');
    } else if (theme === 'scorers') {
      brGlow.addColorStop(0, 'rgba(245, 158, 11, 0.18)');
      brGlow.addColorStop(0.55, 'rgba(251, 191, 36, 0.06)');
      brGlow.addColorStop(1, 'rgba(5, 5, 8, 0)');
    } else {
      brGlow.addColorStop(0, 'rgba(29, 78, 216, 0.26)');
      brGlow.addColorStop(0.55, 'rgba(251, 191, 36, 0.08)');
      brGlow.addColorStop(1, 'rgba(4, 8, 29, 0)');
    }
    ctx.fillStyle = brGlow;
    ctx.fillRect(0, H * 0.45, W, H * 0.55);

    // Subtle geometric stadium arcs & diagonals
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.032)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(W * 0.5, -140, 430, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W * 0.5, H + 180, 460, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = theme === 'scorers'
      ? 'rgba(251, 191, 36, 0.04)'
      : (theme === 'challenge' ? 'rgba(25, 201, 255, 0.045)' : 'rgba(251, 191, 36, 0.035)');
    ctx.lineWidth = 1.5;
    for (let i = -2; i <= 5; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 220, 0);
      ctx.lineTo(i * 220 + 380, H);
      ctx.stroke();
    }
    ctx.restore();

    // Top broadcast accent strip
    const accentGrad = ctx.createLinearGradient(0, 0, W, 0);
    if (theme === 'challenge') {
      accentGrad.addColorStop(0, '#10b981');
      accentGrad.addColorStop(0.5, '#19c9ff');
      accentGrad.addColorStop(1, '#10b981');
    } else if (theme === 'scorers') {
      accentGrad.addColorStop(0, '#b45309');
      accentGrad.addColorStop(0.5, '#fde047');
      accentGrad.addColorStop(1, '#f59e0b');
    } else {
      accentGrad.addColorStop(0, '#1d4ed8');
      accentGrad.addColorStop(0.5, '#fbbf24');
      accentGrad.addColorStop(1, '#19c9ff');
    }
    ctx.fillStyle = accentGrad;
    ctx.fillRect(0, 0, W, 8);
  },

  drawThemedHeader(ctx, { eyebrow = 'EFOOTBALL SUPERLIGA', title = '', rightPillText = '', theme = 'ucl' }) {
    const padX = 48;
    const isChallenge = theme === 'challenge';
    const isScorers = theme === 'scorers';

    const pillBg = isChallenge
      ? 'rgba(16, 185, 129, 0.16)'
      : (isScorers ? 'rgba(251, 191, 36, 0.15)' : 'rgba(251, 191, 36, 0.14)');
    const pillBorder = isChallenge
      ? 'rgba(25, 201, 255, 0.48)'
      : (isScorers ? 'rgba(251, 191, 36, 0.50)' : 'rgba(251, 191, 36, 0.48)');
    const pillColor = isChallenge ? '#19c9ff' : '#fbbf24';

    ctx.save();
    ctx.font = '700 19px Rubik, sans-serif';
    const eyW = ctx.measureText(eyebrow).width + 40;
    this.roundRect(ctx, padX, 38, eyW, 38, 19);
    ctx.fillStyle = pillBg;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = pillBorder;
    ctx.stroke();

    ctx.fillStyle = pillColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(eyebrow, padX + 20, 57);

    if (rightPillText) {
      ctx.font = '600 18px Rubik, sans-serif';
      const rpW = ctx.measureText(rightPillText).width + 34;
      const rpX = this.WIDTH - padX - rpW;
      this.roundRect(ctx, rpX, 38, rpW, 38, 19);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.stroke();

      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'center';
      ctx.fillText(rightPillText, rpX + rpW / 2, 57);
    }

    const maxTitleW = this.WIDTH - padX * 2;
    let titleSize = 46;
    ctx.font = `700 ${titleSize}px Rubik, sans-serif`;
    while (titleSize > 30 && ctx.measureText(title).width > maxTitleW) {
      titleSize -= 2;
      ctx.font = `700 ${titleSize}px Rubik, sans-serif`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(this.truncateText(ctx, title, maxTitleW), padX, 134);

    const barGrad = ctx.createLinearGradient(padX, 0, padX + 180, 0);
    if (isChallenge) {
      barGrad.addColorStop(0, '#10b981');
      barGrad.addColorStop(1, '#19c9ff');
    } else if (isScorers) {
      barGrad.addColorStop(0, '#f59e0b');
      barGrad.addColorStop(1, '#fde047');
    } else {
      barGrad.addColorStop(0, '#fbbf24');
      barGrad.addColorStop(1, '#19c9ff');
    }
    this.roundRect(ctx, padX, 148, 176, 5, 3);
    ctx.fillStyle = barGrad;
    ctx.fill();
    ctx.restore();
  },

  /**
   * Automatically pick the currently active playoff stage (`R16` | `QF` | `SF` | `FINAL`).
   */
  detectActivePlayoffStage(bracketData) {
    if (!bracketData) return 'R16';
    const hasReal = (m) => Boolean(m && ((m.home && !m.home.is_tbd) || (m.away && !m.away.is_tbd)));
    const isFinished = (m) => Boolean(m && m.status === 'finished');

    const stages = [
      { key: 'FINAL', list: bracketData.FINAL ? [bracketData.FINAL] : [] },
      { key: 'SF', list: Array.isArray(bracketData.SF) ? bracketData.SF : [] },
      { key: 'QF', list: Array.isArray(bracketData.QF) ? bracketData.QF : [] },
      { key: 'R16', list: Array.isArray(bracketData.R16) ? bracketData.R16 : [] }
    ];

    // Prefer furthest stage that has real teams and is still active (unfinished)
    for (const st of stages) {
      const activeReal = st.list.filter(hasReal);
      if (activeReal.length > 0 && activeReal.some(m => !isFinished(m))) {
        return st.key;
      }
    }
    // Otherwise pick furthest stage with real teams (e.g. completed FINAL)
    for (const st of stages) {
      if (st.list.some(hasReal)) return st.key;
    }
    return 'R16';
  },

  /**
   * D & E) Render 1080x1350 ChL (`UCL`) or Challenge League (`CHALLENGE`) Playoff Poster
   */
  async renderPlayoffCanvas(bracketData, rawType = 'UCL', rawStage = null) {
    const type = String(rawType || 'UCL').trim().toUpperCase() === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    const isChallenge = type === 'CHALLENGE';
    const theme = isChallenge ? 'challenge' : 'ucl';
    const stageMap = { R16: '1/8 FINAL', QF: '1/4 FINAL', SF: '1/2 FINAL', FINAL: 'FINAL' };
    const stage = (rawStage && stageMap[String(rawStage).toUpperCase()])
      ? String(rawStage).toUpperCase()
      : this.detectActivePlayoffStage(bracketData);
    const stageTitle = stageMap[stage] || '1/8 FINAL';
    const seasonRaw = String(bracketData?.season || '1-Mavsum (2026)');
    const seasonShort = seasonRaw.replace(/\s*\(\d{4}\)/, '').trim().toUpperCase() || '1-MAVSUM';

    const rawMatches = stage === 'FINAL'
      ? (bracketData?.FINAL ? [bracketData.FINAL] : [])
      : (Array.isArray(bracketData?.[stage]) ? bracketData[stage] : []);
    const stageMatches = rawMatches.filter(m => m && (m.home || m.away));

    // Preload all unique club logos in parallel via CORS-safe /api/logo-proxy
    const uniqueLogos = new Set();
    for (const m of stageMatches) {
      if (m.home && !m.home.is_tbd && m.home.club_logo) uniqueLogos.add(m.home.club_logo);
      if (m.away && !m.away.is_tbd && m.away.club_logo) uniqueLogos.add(m.away.club_logo);
    }
    const loadedPairs = await Promise.all(
      Array.from(uniqueLogos).map(async (u) => [u, await this.loadLogo(u)])
    );
    const logoByUrl = new Map(loadedPairs);

    const canvas = document.createElement('canvas');
    canvas.width = this.WIDTH;
    canvas.height = this.HEIGHT;
    const ctx = canvas.getContext('2d');

    this.drawThemedBackdrop(ctx, theme);
    this.drawThemedHeader(ctx, {
      eyebrow: isChallenge ? 'CHELLENJ LIGA • PLEY-OFF' : 'UEFA USLUBI • PLEY-OFF',
      title: isChallenge
        ? `CHELLENJ LIGA • ${stageTitle}`
        : `CHEMPIONLAR LIGASI • ${stageTitle}`,
      rightPillText: `15 MIN • EXTRA / PEN`,
      theme
    });

    const padX = 48;
    const cardW = this.WIDTH - padX * 2; // 984
    const centerX = this.WIDTH / 2;

    const finishedCount = stageMatches.filter(m => m.status === 'finished').length;
    const readyCount = stageMatches.filter(m => m.status !== 'finished').length;

    if (!bracketData?.exists || stageMatches.length === 0) {
      ctx.font = '600 28px Rubik, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${isChallenge ? 'Chellenj Liga' : 'Chempionlar Ligasi'} (${stageTitle}) juftliklari hali shakllanmagan`, centerX, 680);
    } else {
      const areaTop = 192;
      const availH = 1020;
      const n = stageMatches.length;
      const gap = n >= 7 ? 13 : (n >= 4 ? 22 : 28);
      const cardH = n === 1
        ? 250
        : (n === 2 ? 196 : Math.max(96, Math.min(168, Math.floor((availH - (n - 1) * gap) / n))));
      const totalBlockH = n * cardH + (n - 1) * gap;
      const startY = areaTop + Math.max(0, Math.floor((availH - totalBlockH) / 2));
      const logoSize = n === 1 ? 104 : Math.min(68, Math.round(cardH * 0.54));

      stageMatches.forEach((m, idx) => {
        const y = startY + idx * (cardH + gap);
        const cy = y + cardH / 2;

        const home = m.home || null;
        const away = m.away || null;
        const homeTbd = !home || home.is_tbd === true;
        const awayTbd = !away || away.is_tbd === true;
        const isFin = m.status === 'finished' && m.home_score !== null && m.away_score !== null;
        const homeWon = isFin && (m.winner_side === 'home' || m.home_score > m.away_score);
        const awayWon = isFin && (m.winner_side === 'away' || m.away_score > m.home_score);

        const homeClub = homeTbd ? (home?.club_name || 'Kutilmoqda') : (home.club_name || home.player_name || 'Jamoa 1');
        const awayClub = awayTbd ? (away?.club_name || 'Kutilmoqda') : (away.club_name || away.player_name || 'Jamoa 2');
        const homeMeta = homeTbd
          ? 'TBD'
          : [home.username ? `@${String(home.username).replace(/^@+/, '')}` : home.player_name, home.league_code ? `${home.league_code} Liga` : ''].filter(Boolean).join(' • ');
        const awayMeta = awayTbd
          ? 'TBD'
          : [away.username ? `@${String(away.username).replace(/^@+/, '')}` : away.player_name, away.league_code ? `${away.league_code} Liga` : ''].filter(Boolean).join(' • ');

        // Match Card Container
        this.roundRect(ctx, padX, y, cardW, cardH, n === 1 ? 26 : 20);
        const cardGrad = ctx.createLinearGradient(padX, y, padX + cardW, y);
        if (isChallenge) {
          cardGrad.addColorStop(0, homeWon ? 'rgba(16, 185, 129, 0.24)' : 'rgba(11, 36, 46, 0.88)');
          cardGrad.addColorStop(0.5, 'rgba(9, 24, 34, 0.94)');
          cardGrad.addColorStop(1, awayWon ? 'rgba(16, 185, 129, 0.24)' : 'rgba(11, 36, 46, 0.88)');
        } else {
          cardGrad.addColorStop(0, homeWon ? 'rgba(251, 191, 36, 0.22)' : 'rgba(14, 28, 74, 0.88)');
          cardGrad.addColorStop(0.5, 'rgba(9, 19, 52, 0.94)');
          cardGrad.addColorStop(1, awayWon ? 'rgba(251, 191, 36, 0.22)' : 'rgba(14, 28, 74, 0.88)');
        }
        ctx.fillStyle = cardGrad;
        ctx.fill();

        ctx.lineWidth = n === 1 ? 2.5 : 1.5;
        ctx.strokeStyle = isChallenge
          ? (isFin ? 'rgba(45, 224, 138, 0.45)' : 'rgba(25, 201, 255, 0.24)')
          : (n === 1 || isFin ? 'rgba(251, 191, 36, 0.48)' : 'rgba(147, 197, 253, 0.20)');
        ctx.stroke();

        // Winner side edge highlight bar
        if (homeWon) {
          this.roundRect(ctx, padX + 2, y + 14, 6, cardH - 28, 3);
          ctx.fillStyle = isChallenge ? '#2de08a' : '#fbbf24';
          ctx.fill();
        } else if (awayWon) {
          this.roundRect(ctx, padX + cardW - 8, y + 14, 6, cardH - 28, 3);
          ctx.fillStyle = isChallenge ? '#2de08a' : '#fbbf24';
          ctx.fill();
        }

        // Home Club Emblem (Left)
        const homeLogoCx = padX + (n === 1 ? 42 : 28) + logoSize / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(homeLogoCx, cy, logoSize / 2 + 7, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.fill();
        ctx.restore();
        this.drawClubEmblem(ctx, {
          img: homeTbd ? null : (logoByUrl.get(home.club_logo) || null),
          name: homeClub,
          shortName: home?.club_short || (homeTbd ? 'TBD' : ''),
          color: home?.club_badge_color || (isChallenge ? '#10b981' : '#1d4ed8'),
          isWithdrawn: false,
          cx: homeLogoCx,
          cy,
          size: logoSize
        });

        // Away Club Emblem (Right)
        const awayLogoCx = padX + cardW - (n === 1 ? 42 : 28) - logoSize / 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(awayLogoCx, cy, logoSize / 2 + 7, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.fill();
        ctx.restore();
        this.drawClubEmblem(ctx, {
          img: awayTbd ? null : (logoByUrl.get(away.club_logo) || null),
          name: awayClub,
          shortName: away?.club_short || (awayTbd ? 'TBD' : ''),
          color: away?.club_badge_color || (isChallenge ? '#06b6d4' : '#1e40af'),
          isWithdrawn: false,
          cx: awayLogoCx,
          cy,
          size: logoSize
        });

        // Center Score / VS Pill
        const pillW = n === 1 ? 216 : 176;
        const pillH = n === 1 ? 84 : Math.min(64, cardH - 28);
        const pillX = centerX - pillW / 2;
        const pillY = cy - pillH / 2;

        this.roundRect(ctx, pillX, pillY, pillW, pillH, 16);
        if (isFin) {
          ctx.fillStyle = 'rgba(4, 9, 24, 0.94)';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = isChallenge ? 'rgba(25, 201, 255, 0.55)' : 'rgba(251, 191, 36, 0.58)';
          ctx.stroke();

          ctx.font = `700 ${n === 1 ? 46 : 34}px Rubik, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const scoreOffset = n === 1 ? 52 : 42;
          const winClr = isChallenge ? '#2de08a' : '#fbbf24';
          ctx.fillStyle = homeWon ? winClr : '#ffffff';
          ctx.fillText(String(m.home_score), centerX - scoreOffset, cy + (m.penalty_winner ? -5 : 1));
          ctx.fillStyle = '#64748b';
          ctx.fillText(':', centerX, cy + (m.penalty_winner ? -7 : -1));
          ctx.fillStyle = awayWon ? winClr : '#ffffff';
          ctx.fillText(String(m.away_score), centerX + scoreOffset, cy + (m.penalty_winner ? -5 : 1));

          if (m.penalty_winner) {
            ctx.font = '700 13px Rubik, sans-serif';
            ctx.fillStyle = '#fbbf24';
            ctx.fillText('PENALTI', centerX, pillY + pillH - 12);
          }
        } else {
          const vsGrad = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY + pillH);
          if (isChallenge) {
            vsGrad.addColorStop(0, '#059669');
            vsGrad.addColorStop(1, '#0891b2');
          } else {
            vsGrad.addColorStop(0, '#d97706');
            vsGrad.addColorStop(1, '#fbbf24');
          }
          ctx.fillStyle = vsGrad;
          ctx.fill();

          ctx.font = `700 ${n === 1 ? 34 : 28}px Rubik, sans-serif`;
          ctx.fillStyle = isChallenge ? '#ffffff' : '#0b1220';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('VS', centerX, cy + 1);
        }

        // Home Club Text
        const homeTextX = homeLogoCx + logoSize / 2 + 18;
        const maxSideW = (pillX - 18) - homeTextX;
        const clubFont = n === 1 ? 30 : (cardH >= 118 ? 24 : 21);

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${clubFont}px Rubik, sans-serif`;
        ctx.fillStyle = homeTbd ? '#94a3b8' : (isFin && awayWon ? '#cbd5e1' : '#ffffff');
        ctx.fillText(this.truncateText(ctx, homeClub, maxSideW), homeTextX, homeMeta ? cy - 13 : cy);
        if (homeMeta) {
          ctx.font = `500 ${n === 1 ? 18 : 15}px Rubik, sans-serif`;
          ctx.fillStyle = homeTbd ? '#64748b' : (isChallenge ? '#67e8f9' : '#93c5fd');
          ctx.fillText(this.truncateText(ctx, homeMeta, maxSideW), homeTextX, cy + 16);
        }

        // Away Club Text
        const awayTextRightX = awayLogoCx - logoSize / 2 - 18;
        const maxAwayW = awayTextRightX - (pillX + pillW + 18);

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${clubFont}px Rubik, sans-serif`;
        ctx.fillStyle = awayTbd ? '#94a3b8' : (isFin && homeWon ? '#cbd5e1' : '#ffffff');
        ctx.fillText(this.truncateText(ctx, awayClub, maxAwayW), awayTextRightX, awayMeta ? cy - 13 : cy);
        if (awayMeta) {
          ctx.font = `500 ${n === 1 ? 18 : 15}px Rubik, sans-serif`;
          ctx.fillStyle = awayTbd ? '#64748b' : (isChallenge ? '#67e8f9' : '#93c5fd');
          ctx.fillText(this.truncateText(ctx, awayMeta, maxAwayW), awayTextRightX, cy + 16);
        }
      });

      // Champion Showcase Banner below FINAL card if champion is crowned
      if (stage === 'FINAL' && bracketData?.champion) {
        const champY = startY + cardH + 38;
        this.roundRect(ctx, padX + 120, champY, cardW - 240, 86, 20);
        const cg = ctx.createLinearGradient(padX + 120, champY, padX + cardW - 120, champY);
        cg.addColorStop(0, isChallenge ? 'rgba(16, 185, 129, 0.25)' : 'rgba(245, 158, 11, 0.28)');
        cg.addColorStop(0.5, isChallenge ? 'rgba(25, 201, 255, 0.22)' : 'rgba(251, 191, 36, 0.34)');
        cg.addColorStop(1, isChallenge ? 'rgba(16, 185, 129, 0.25)' : 'rgba(245, 158, 11, 0.28)');
        ctx.fillStyle = cg;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = isChallenge ? '#19c9ff' : '#fbbf24';
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '700 16px Rubik, sans-serif';
        ctx.fillStyle = isChallenge ? '#67e8f9' : '#fde047';
        ctx.fillText('TURNIR CHEMPIONI', centerX, champY + 28);
        ctx.font = '700 28px Rubik, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(this.truncateText(ctx, bracketData.champion.club_name || bracketData.champion.player_name, cardW - 280), centerX, champY + 58);
      }
    }

    // Custom Footer: left status summary, right `@efootballleagueuz • 1-MAVSUM`
    const footerY = 1266;
    ctx.save();
    const lineGrad = ctx.createLinearGradient(padX, 0, this.WIDTH - padX, 0);
    lineGrad.addColorStop(0, 'rgba(255, 255, 255, 0.05)');
    lineGrad.addColorStop(0.5, isChallenge ? 'rgba(25, 201, 255, 0.40)' : 'rgba(251, 191, 36, 0.42)');
    lineGrad.addColorStop(1, 'rgba(255, 255, 255, 0.05)');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(padX, footerY - 22, this.WIDTH - padX * 2, 1.5);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '600 19px Rubik, sans-serif';
    ctx.fillStyle = isChallenge ? '#6ee7b7' : '#fde047';
    ctx.fillText(`O'tkazildi: ${finishedCount}  |  Kutilmoqda: ${readyCount}`, padX, footerY + 18);

    ctx.font = '700 22px Rubik, sans-serif';
    ctx.fillStyle = isChallenge ? '#19c9ff' : '#fbbf24';
    ctx.textAlign = 'right';
    ctx.fillText(`@efootballleagueuz • ${seasonShort}`, this.WIDTH - padX, footerY + 18);
    ctx.restore();

    const slug = isChallenge ? 'chellenj' : 'chl';
    const stageSlug = stage.toLowerCase();
    return {
      dataUrl: canvas.toDataURL('image/png'),
      jpegDataUrl: canvas.toDataURL('image/jpeg', 0.88),
      filename: `efootball_${slug}_${stageSlug}.png`,
      jpegFilename: `efootball_${slug}_${stageSlug}.jpg`,
      caption: isChallenge
        ? `<b>🛡️ CHELLENJ LIGA • ${stageTitle}</b>\n\n@efootballleagueuz`
        : `<b>🏆 CHEMPIONLAR LIGASI • ${stageTitle}</b>\n\n@efootballleagueuz`,
      playoffMeta: { type, stage }
    };
  },

  /**
   * F) Render 1080x1350 Top Scorers (Oltin Butsa) Poster — Black & Gold Premium Theme
   */
  async renderTopScorersCanvas(overview) {
    const league = overview.league || {};
    const code = (league.code || 'A').toUpperCase();
    const curRound = league.current_round || 1;
    const seasonShort = String(league.season || '1-MAVSUM').replace(/\s*\(\d{4}\)/, '').trim().toUpperCase();
    const standings = Array.isArray(overview.standings) ? overview.standings : [];

    // Sort by goals_for DESC (tiebreak: goals per game DESC, goal_diff DESC, points DESC), take Top 10
    const ranked = standings
      .filter(r => r && (r.status !== 'withdrawn' || Number(r.goals_for || 0) > 0))
      .slice()
      .sort((a, b) => {
        const gDiff = (Number(b.goals_for) || 0) - (Number(a.goals_for) || 0);
        if (gDiff !== 0) return gDiff;
        const avgA = (Number(a.played) || 0) > 0 ? (Number(a.goals_for) || 0) / Number(a.played) : 0;
        const avgB = (Number(b.played) || 0) > 0 ? (Number(b.goals_for) || 0) / Number(b.played) : 0;
        if (Math.abs(avgB - avgA) > 0.001) return avgB - avgA;
        return ((Number(b.goal_diff) || 0) - (Number(a.goal_diff) || 0)) || ((Number(b.points) || 0) - (Number(a.points) || 0));
      })
      .slice(0, 10);

    const totalLeagueGoals = standings.reduce((acc, r) => acc + (Number(r.goals_for) || 0), 0);

    const logoEntries = await Promise.all(
      ranked.map(async (row) => [row.participant_id || row.id, row.status === 'withdrawn' ? null : await this.loadLogo(row.club_logo)])
    );
    const logoMap = new Map(logoEntries);

    const canvas = document.createElement('canvas');
    canvas.width = this.WIDTH;
    canvas.height = this.HEIGHT;
    const ctx = canvas.getContext('2d');

    this.drawThemedBackdrop(ctx, 'scorers');
    this.drawThemedHeader(ctx, {
      eyebrow: 'OLTIN BUTSA • EFOOTBALL SUPERLIGA',
      title: `TO‘PURARLAR • ${code} LIGA`,
      rightPillText: `${curRound}-TUR • ${seasonShort}`,
      theme: 'scorers'
    });

    const padX = 48;
    const tableW = this.WIDTH - padX * 2; // 984

    // Column anchors
    const colRank = padX + 42;
    const colClubX = padX + 92;
    const colPlayed = padX + 700;
    const colGoalsRight = padX + tableW - 22;

    // Header bar
    const headY = 178;
    const headH = 44;
    this.roundRect(ctx, padX, headY, tableW, headH, 12);
    ctx.fillStyle = 'rgba(26, 20, 10, 0.92)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.24)';
    ctx.stroke();

    ctx.font = '700 17px Rubik, sans-serif';
    ctx.fillStyle = '#d4a64a';
    ctx.textBaseline = 'middle';
    const headCy = headY + headH / 2;

    ctx.textAlign = 'center';
    ctx.fillText('#', colRank, headCy);
    ctx.textAlign = 'left';
    ctx.fillText('KLUB / O‘YINCHI', colClubX, headCy);
    ctx.textAlign = 'center';
    ctx.fillText("O‘YIN (O‘)", colPlayed, headCy);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fde047';
    ctx.fillText('GOLLAR', colGoalsRight, headCy);

    const rowsStartY = 234;
    const availH = 994;
    const count = Math.max(ranked.length, 1);
    const gap = count >= 10 ? 10 : 14;
    const rowH = Math.max(70, Math.min(104, Math.floor((availH - (count - 1) * gap) / count)));
    const logoSize = Math.min(52, Math.round(rowH * 0.62));

    if (ranked.length === 0) {
      ctx.font = '600 28px Rubik, sans-serif';
      ctx.fillStyle = '#a8a29e';
      ctx.textAlign = 'center';
      ctx.fillText(`${code} Ligada hali to‘purarlar statistikasi yo‘q`, this.WIDTH / 2, 680);
    } else {
      ranked.forEach((row, idx) => {
        const y = rowsStartY + idx * (rowH + gap);
        const cy = y + rowH / 2;
        const pos = idx + 1;
        const isFirst = pos === 1;
        const isTop3 = pos <= 3;
        const isWithdrawn = row.status === 'withdrawn';
        const pid = row.participant_id || row.id;
        const goals = Number(row.goals_for) || 0;
        const played = Number(row.played) || 0;
        const avgStr = played > 0 ? `${(goals / played).toFixed(1)}/o‘yin` : '0.0/o‘yin';

        // Row card
        this.roundRect(ctx, padX, y, tableW, rowH, 16);
        const rg = ctx.createLinearGradient(padX, y, padX + tableW, y);
        if (isFirst) {
          rg.addColorStop(0, 'rgba(251, 191, 36, 0.30)');
          rg.addColorStop(0.55, 'rgba(34, 25, 11, 0.94)');
          rg.addColorStop(1, 'rgba(20, 16, 10, 0.92)');
        } else if (pos === 2) {
          rg.addColorStop(0, 'rgba(203, 213, 225, 0.16)');
          rg.addColorStop(0.55, 'rgba(23, 21, 20, 0.90)');
          rg.addColorStop(1, 'rgba(15, 14, 15, 0.90)');
        } else if (pos === 3) {
          rg.addColorStop(0, 'rgba(217, 119, 6, 0.18)');
          rg.addColorStop(0.55, 'rgba(23, 19, 15, 0.90)');
          rg.addColorStop(1, 'rgba(15, 13, 12, 0.90)');
        } else {
          rg.addColorStop(0, 'rgba(22, 19, 16, 0.86)');
          rg.addColorStop(1, 'rgba(14, 13, 14, 0.84)');
        }
        ctx.fillStyle = rg;
        ctx.fill();

        ctx.lineWidth = isFirst ? 2 : 1;
        ctx.strokeStyle = isFirst
          ? 'rgba(251, 191, 36, 0.62)'
          : (isTop3 ? 'rgba(251, 191, 36, 0.24)' : 'rgba(255, 255, 255, 0.075)');
        ctx.stroke();

        // Medal / Rank badge
        const badgeR = isFirst ? 23 : 20;
        ctx.save();
        ctx.beginPath();
        ctx.arc(colRank, cy, badgeR, 0, Math.PI * 2);
        if (isFirst) {
          const mg = ctx.createLinearGradient(colRank - badgeR, cy - badgeR, colRank + badgeR, cy + badgeR);
          mg.addColorStop(0, '#fde047');
          mg.addColorStop(1, '#d97706');
          ctx.fillStyle = mg;
        } else if (pos === 2) {
          ctx.fillStyle = 'rgba(226, 232, 240, 0.22)';
        } else if (pos === 3) {
          ctx.fillStyle = 'rgba(217, 119, 6, 0.28)';
        } else {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
        }
        ctx.fill();
        ctx.font = `700 ${isFirst ? 22 : 19}px Rubik, sans-serif`;
        ctx.fillStyle = isFirst ? '#120d04' : (pos === 2 ? '#f1f5f9' : (pos === 3 ? '#fdba74' : '#cbd5e1'));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`#${pos}`, colRank, cy + 1);
        ctx.restore();

        // Club Logo
        const emblemCx = colClubX + logoSize / 2;
        const displayClub = isWithdrawn ? (row.club_name || 'Chetlatilgan') : (row.club_name || row.player_name || "Noma'lum");
        this.drawClubEmblem(ctx, {
          img: logoMap.get(pid) || null,
          name: displayClub,
          shortName: row.club_short || '',
          color: row.club_badge_color || '#f59e0b',
          isWithdrawn,
          cx: emblemCx,
          cy,
          size: logoSize
        });

        // Club Name + @username
        const textX = colClubX + logoSize + 18;
        const maxClubW = (colPlayed - 68) - textX;
        const subLine = isWithdrawn
          ? 'Turnirdan chetlatilgan'
          : (row.username ? `@${String(row.username).replace(/^@+/, '')}` : (row.player_name && row.player_name !== displayClub ? row.player_name : ''));

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${isFirst ? 26 : 23}px Rubik, sans-serif`;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(this.truncateText(ctx, displayClub, maxClubW), textX, subLine ? cy - 12 : cy);
        if (subLine) {
          ctx.font = '500 16px Rubik, sans-serif';
          ctx.fillStyle = isFirst ? '#fde68a' : '#a8a29e';
          ctx.fillText(this.truncateText(ctx, subLine, maxClubW), textX, cy + 15);
        }

        // Matches Played + Avg Goals
        ctx.textAlign = 'center';
        ctx.font = '700 22px Rubik, sans-serif';
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(`${played} O‘`, colPlayed, cy - 10);
        ctx.font = '500 14px Rubik, sans-serif';
        ctx.fillStyle = '#a8a29e';
        ctx.fillText(avgStr, colPlayed, cy + 14);

        // Right Goal Count Highlight Pill (`33 GOL`)
        const goalPillW = 166;
        const goalPillH = Math.min(54, rowH - 18);
        const goalPillX = colGoalsRight - goalPillW;
        const goalPillY = cy - goalPillH / 2;

        this.roundRect(ctx, goalPillX, goalPillY, goalPillW, goalPillH, 14);
        if (isFirst) {
          const gp = ctx.createLinearGradient(goalPillX, goalPillY, goalPillX + goalPillW, goalPillY + goalPillH);
          gp.addColorStop(0, '#f59e0b');
          gp.addColorStop(1, '#fde047');
          ctx.fillStyle = gp;
        } else {
          ctx.fillStyle = isTop3 ? 'rgba(251, 191, 36, 0.16)' : 'rgba(45, 224, 138, 0.13)';
        }
        ctx.fill();
        if (!isFirst) {
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = isTop3 ? 'rgba(251, 191, 36, 0.42)' : 'rgba(45, 224, 138, 0.34)';
          ctx.stroke();
        }

        ctx.font = `700 ${isFirst ? 28 : 25}px Rubik, sans-serif`;
        ctx.fillStyle = isFirst ? '#120d04' : (isTop3 ? '#fde047' : '#2de08a');
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${goals} GOL`, goalPillX + goalPillW / 2, cy + 1);
      });
    }

    // Footer
    const footerY = 1266;
    ctx.save();
    const lineGrad = ctx.createLinearGradient(padX, 0, this.WIDTH - padX, 0);
    lineGrad.addColorStop(0, 'rgba(255, 255, 255, 0.05)');
    lineGrad.addColorStop(0.5, 'rgba(251, 191, 36, 0.42)');
    lineGrad.addColorStop(1, 'rgba(255, 255, 255, 0.05)');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(padX, footerY - 22, this.WIDTH - padX * 2, 1.5);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '600 19px Rubik, sans-serif';
    ctx.fillStyle = '#fde68a';
    ctx.fillText(`Jami urilgan gollar (${code} Liga): ${totalLeagueGoals}`, padX, footerY + 18);

    ctx.font = '700 22px Rubik, sans-serif';
    ctx.fillStyle = '#fbbf24';
    ctx.textAlign = 'right';
    ctx.fillText(`@efootballleagueuz • ${seasonShort}`, this.WIDTH - padX, footerY + 18);
    ctx.restore();

    return {
      dataUrl: canvas.toDataURL('image/png'),
      jpegDataUrl: canvas.toDataURL('image/jpeg', 0.88),
      filename: `efootball_${code.toLowerCase()}_liga_topurarlar_${curRound}tur.png`,
      jpegFilename: `efootball_${code.toLowerCase()}_liga_topurarlar_${curRound}tur.jpg`,
      caption: `<b>⚽ TO‘PURARLAR • ${code} LIGA (${curRound}-tur)</b>\n\n@efootballleagueuz`
    };
  },

  /**
   * Shared Preview Modal Renderer for all 6 HD 1080x1350 Posters
   */
  showPreviewModal(result, titleLabel, { playoffSwitcher = null } = {}) {
    this._lastResult = result;
    this._sending = false;

    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    const iosHintText = tr('ui.poster.iosLongPressHint', 'Rasmni saqlash uchun ustiga bosib turing → Galereyaga saqlash');
    const isIOS = this.isIOSWebView();

    const switcherHtml = playoffSwitcher
      ? `
        <div class="poster-stage-pills" style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">
          ${[
            { key: 'R16', label: '1/8 Final' },
            { key: 'QF', label: '1/4 Final' },
            { key: 'SF', label: '1/2 Final' },
            { key: 'FINAL', label: 'Final' }
          ].map(s => `
            <button
              type="button"
              class="poster-league-pill ${playoffSwitcher.stage === s.key ? 'active' : ''}"
              style="flex:1;min-width:68px;padding:7px 6px;font-size:11.5px;"
              onclick="PosterGenerator.openPlayoffPoster('${playoffSwitcher.type}', '${s.key}')"
            >${s.label}</button>
          `).join('')}
        </div>
      `
      : '';

    UI.modal('posterPreviewModal', `
      <div class="poster-modal-head">
        <button type="button" class="poster-back-btn" onclick="PosterGenerator.closePreviewModal()" aria-label="${this.escape(tr('ui.common.back', 'Orqaga'))}">
          ${UI.icon('arrow-left', 15)}
          <span>${this.escape(tr('ui.common.back', 'Orqaga'))}</span>
        </button>
        <div style="min-width:0;flex:1;text-align:center;">
          <span class="admin-eyebrow">KANAL POSTERI • 1080×1350</span>
          <h3 style="margin:1px 0 0;font-size:14px;color:#ffffff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${this.escape(titleLabel)}</h3>
        </div>
        <button type="button" class="pp-close-btn" onclick="PosterGenerator.closePreviewModal()" aria-label="${this.escape(tr('ui.common.close', 'Yopish'))}">
          ${UI.icon('x', 15)}
        </button>
      </div>

      ${switcherHtml}

      <div class="poster-preview-stage">
        <img src="${result.dataUrl}" alt="${this.escape(titleLabel)}" class="poster-preview-img" id="posterPreviewImg" />
      </div>

      <div class="ios-save-hint-box" id="posterIosSaveHint" style="${isIOS ? '' : 'display:none;'}">
        ${UI.icon('image', 15)}
        <span>${this.escape(iosHintText)}</span>
      </div>

      <div class="poster-modal-actions" style="flex-direction:column;gap:8px;">
        <button type="button" class="pill on" id="btnSendPosterBot" style="width:100%;min-height:46px;" onclick="PosterGenerator.sendToBot(false)">
          ${UI.icon('send', 15)}
          <span>${this.escape(tr('ui.poster.sendHdBtn', 'Botga yuborish (HD)'))}</span>
        </button>
        <div style="display:flex;gap:8px;width:100%;">
          <button type="button" class="pill" id="btnSendPosterDoc" style="flex:1;min-height:40px;font-size:12px;" onclick="PosterGenerator.sendToBot(true)">
            ${UI.icon('file-text', 14)}
            <span>${this.escape(tr('ui.poster.sendDocBtn', 'HD Fayl (Document)'))}</span>
          </button>
          <button type="button" class="pill" id="btnSharePoster" style="flex:1;min-height:40px;font-size:12px;" onclick="PosterGenerator.shareOrSavePoster()">
            ${UI.icon('share-2', 14)}
            <span>${this.escape(tr('ui.poster.shareBtn', 'Saqlash / Ulashish'))}</span>
          </button>
        </div>
      </div>
    `, { maxWidth: '460px' });

    this.bindTelegramBackButton();
    const overlayEl = document.getElementById('posterPreviewModal');
    if (overlayEl) {
      overlayEl.onclick = (ev) => {
        if (ev.target === overlayEl) this.closePreviewModal();
      };
    }
    if (window.UISound && typeof UISound.tap === 'function') UISound.tap();
  },

  /**
   * Open ChL (`UCL`) or Challenge League (`CHALLENGE`) HD 1080x1350 Poster
   */
  async openPlayoffPoster(type = 'UCL', stage = null) {
    if (!this.isAdminAllowed()) {
      UI.toast('Faqat adminlar poster yarata oladi.', 'error');
      return;
    }

    const normType = String(type || 'UCL').trim().toUpperCase() === 'CHALLENGE' ? 'CHALLENGE' : 'UCL';
    const stageArg = (stage && String(stage).toLowerCase() !== 'auto') ? String(stage).toUpperCase() : null;

    UI.modal('posterPreviewModal', `
      <div style="padding: 28px 12px; text-align: center;">
        <div class="spinner"></div>
        <div style="color: var(--text-secondary); font-size: 13px; margin-top: 10px;">
          ${normType === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi'} HD Posteri tayyorlanmoqda...
        </div>
      </div>
    `, { maxWidth: '460px' });

    try {
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]);
      }

      const bracketData = (API && typeof API.getPlayoffs === 'function')
        ? await API.getPlayoffs(normType)
        : await API.getPlayoffBracket(normType);

      if (!bracketData || bracketData.success === false) {
        throw new Error(bracketData?.message || 'Pley-off ma‘lumotlarini yuklab bo‘lmadi');
      }

      const result = await this.renderPlayoffCanvas(bracketData, normType, stageArg);
      const activeStage = result.playoffMeta?.stage || 'R16';
      const stageLabels = { R16: '1/8 Final', QF: '1/4 Final', SF: '1/2 Final', FINAL: 'Final' };
      const titleLabel = `${normType === 'CHALLENGE' ? 'Chellenj Liga' : 'Chempionlar Ligasi'} • ${stageLabels[activeStage] || activeStage}`;

      this.showPreviewModal(result, titleLabel, {
        playoffSwitcher: { type: normType, stage: activeStage }
      });
    } catch (err) {
      console.error('Playoff poster error:', err);
      this.closePreviewModal();
      UI.toast(err.message || 'Pley-off posterini yaratishda xatolik yuz berdi', 'error', 4000);
    }
  },

  /**
   * Open Top Scorers (Oltin Butsa) HD 1080x1350 Poster for a League
   */
  async openTopScorersPoster(leagueCode = 'A') {
    if (!this.isAdminAllowed()) {
      UI.toast('Faqat adminlar poster yarata oladi.', 'error');
      return;
    }

    const code = String(leagueCode || 'A').trim().toUpperCase();
    UI.modal('posterPreviewModal', `
      <div style="padding: 28px 12px; text-align: center;">
        <div class="spinner"></div>
        <div style="color: var(--text-secondary); font-size: 13px; margin-top: 10px;">
          ${code} Liga To‘purarlar HD Posteri tayyorlanmoqda...
        </div>
      </div>
    `, { maxWidth: '460px' });

    try {
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]);
      }

      const overview = await API.adminGetOverview(code);
      if (!overview || !overview.success) {
        throw new Error(overview?.message || 'Liga ma‘lumotlarini yuklab bo‘lmadi');
      }

      const result = await this.renderTopScorersCanvas(overview);
      const curRound = overview.league?.current_round || 1;
      this.showPreviewModal(result, `${code} Liga • To‘purarlar (${curRound}-tur)`);
    } catch (err) {
      console.error('Top scorers poster error:', err);
      this.closePreviewModal();
      UI.toast(err.message || 'To‘purarlar posterini yaratishda xatolik yuz berdi', 'error', 4000);
    }
  },

  /**
   * Generate poster and open Admin Preview Modal
   */
  async generateAndPreview({ leagueCode = 'A', type = 'standings', roundNumber = null, playoffStage = null }) {
    if (type === 'playoff_ucl') {
      return this.openPlayoffPoster('UCL', playoffStage);
    }
    if (type === 'playoff_challenge') {
      return this.openPlayoffPoster('CHALLENGE', playoffStage);
    }
    if (type === 'top_scorers') {
      return this.openTopScorersPoster(leagueCode);
    }

    if (!this.isAdminAllowed()) {
      UI.toast('Faqat adminlar poster yarata oladi.', 'error');
      return;
    }

    UI.modal('posterPreviewModal', `
      <div style="padding: 28px 12px; text-align: center;">
        <div class="spinner"></div>
        <div style="color: var(--text-secondary); font-size: 13px; margin-top: 10px;">
          HD Poster (1080×1350) tayyorlanmoqda...
        </div>
      </div>
    `, { maxWidth: '460px' });

    try {
      // Ensure Rubik font is ready before drawing to Canvas
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]);
      }

      const overview = await API.adminGetOverview(leagueCode);
      if (!overview || !overview.success) {
        throw new Error(overview?.message || 'Liga ma‘lumotlarini yuklab bo‘lmadi');
      }

      const isAnnounce = type === 'round_announce';
      const isRoundResults = type === 'round_results' || type === 'round';

      const result = isAnnounce
        ? await this.renderRoundCanvas(overview, roundNumber, 'announce')
        : (isRoundResults
          ? await this.renderRoundCanvas(overview, roundNumber, 'results')
          : await this.renderStandingsCanvas(overview));

      const resolvedRound = roundNumber || overview.league?.current_round || 1;
      const titleLabel = isAnnounce
        ? `${leagueCode} Liga • ${resolvedRound}-tur anonsi`
        : (isRoundResults
          ? `${leagueCode} Liga • ${resolvedRound}-tur natijalari`
          : `${leagueCode} Liga • Turnir jadvali posteri`);

      this.showPreviewModal(result, titleLabel);
    } catch (err) {
      console.error('Poster generation error:', err);
      this.closePreviewModal();
      UI.toast(err.message || 'Poster yaratishda xatolik yuz berdi', 'error', 4000);
    }
  },

  /**
   * iOS-safe share / save helper:
   * - NEVER triggers <a download>.click() with data:/blob: URL on iOS WebView
   * - Priority: Web Share API (files) -> in-modal long-press guidance on iOS -> Blob download on desktop/Android
   */
  async shareOrSavePoster() {
    if (!this._lastResult?.dataUrl) return;
    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    const filename = this._lastResult.filename || 'efootball_poster.png';
    const iosHintText = tr('ui.poster.iosLongPressHint', 'Rasmni saqlash uchun ustiga bosib turing → Galereyaga saqlash');

    try {
      const file = window.UI?.dataUrlToPngFile
        ? UI.dataUrlToPngFile(this._lastResult.dataUrl, filename)
        : null;

      if (file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] }) && typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: 'EFOOTBALL SUPERLIGA',
            files: [file]
          });
          return;
        } catch (shareErr) {
          if (shareErr && shareErr.name === 'AbortError') return;
        }
      }

      // On iOS Safari / Telegram iOS WebView: NEVER call a.click() with data:/blob: URL!
      if (this.isIOSWebView()) {
        const hintEl = document.getElementById('posterIosSaveHint');
        if (hintEl) {
          hintEl.style.display = 'flex';
          hintEl.classList.add('is-highlighted');
        }
        UI.toast(iosHintText, 'info', 4500);
        return;
      }

      // Desktop / Android non-WebShare fallback: clean Blob download
      if (file) {
        const blobUrl = URL.createObjectURL(file);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch (e) {} }, 1500);
        UI.toast(tr('ui.card.savedToast', 'Rasm yuklab olindi!'), 'success', 2600);
        return;
      }
    } catch (e) {
      // Safe fallback: reveal long-press instructions without ever navigating away
    }

    const hintEl = document.getElementById('posterIosSaveHint');
    if (hintEl) {
      hintEl.style.display = 'flex';
      hintEl.classList.add('is-highlighted');
    }
    UI.toast(iosHintText, 'info', 4500);
  },

  async sendToBot(asDocument = false) {
    if (!this.isAdminAllowed() || !this._lastResult || this._sending) return;
    this._sending = true;
    const tr = (k, f) => (window.I18n ? I18n.t(k, {}, f) : f);
    const btnPhoto = document.getElementById('btnSendPosterBot');
    const btnDoc = document.getElementById('btnSendPosterDoc');
    if (btnPhoto) btnPhoto.disabled = true;
    if (btnDoc) btnDoc.disabled = true;
    const activeBtn = asDocument ? btnDoc : btnPhoto;
    if (activeBtn) {
      activeBtn.innerHTML = `${UI.icon('refresh-cw', 15)}<span>${this.escape(tr('ui.poster.sendingBtn', 'Yuborilmoqda...'))}</span>`;
    }

    try {
      const uploadDataUrl = this._lastResult.jpegDataUrl || this._lastResult.dataUrl;
      const uploadFilename = this._lastResult.jpegDataUrl
        ? (this._lastResult.jpegFilename || String(this._lastResult.filename || 'efootball_poster.jpg').replace(/\.png$/i, '.jpg'))
        : this._lastResult.filename;
      const res = await API.adminSendPoster({
        imageBase64: uploadDataUrl,
        caption: this._lastResult.caption,
        filename: uploadFilename,
        asDocument: Boolean(asDocument)
      });
      try { window.TelegramService?.haptic('success'); } catch (e) {}
      const successMsg = tr(
        'ui.poster.sentToastDetailed',
        'Tayyor HD poster Telegram bot chatiga yuborildi — u yerdan galereyaga saqlashingiz mumkin.'
      );
      UI.toast(successMsg || res.message, 'success', 4400);
    } catch (err) {
      try { window.TelegramService?.haptic('error'); } catch (e) {}
      UI.toast(err.message || tr('ui.poster.sendError', 'Posterni botga yuborib bo‘lmadi'), 'error', 4200);
    } finally {
      this._sending = false;
      if (btnPhoto) {
        btnPhoto.disabled = false;
        btnPhoto.innerHTML = `${UI.icon('send', 15)}<span>${this.escape(tr('ui.poster.sendHdBtn', 'Botga yuborish (HD)'))}</span>`;
      }
      if (btnDoc) {
        btnDoc.disabled = false;
        btnDoc.innerHTML = `${UI.icon('file-text', 14)}<span>${this.escape(tr('ui.poster.sendDocBtn', 'HD Fayl (Document)'))}</span>`;
      }
    }
  }
};

window.PosterGenerator = PosterGenerator;
