/**
 * Match Result & Player Statistics Graphic Card Generator (HTML5 Canvas)
 * - Automatic Gold Premium VIP frame & crown emblem for VIP players
 * - Reigning Champion rotating trophy corner badge (ChL / Liga / Chellenj)
 * - Direct ChL qualification badge support
 * - Safe dark-mode in-app modal preview (no dead WebView navigation on iPhone)
 */
const CardGenerator = {
  _lastCardDataUrl: null,
  _backBtnHandler: null,

  tr(key, fallback = '', vars = {}) {
    return window.I18n ? I18n.t(key, vars, fallback) : (fallback || key);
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

  bindTelegramBackButton() {
    this.unbindTelegramBackButton();
    const bb = window.Telegram?.WebApp?.BackButton;
    if (!bb) return;
    this._backBtnHandler = () => this.closeCardModal();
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

  closeCardModal() {
    this.unbindTelegramBackButton();
    UI.closeModal('cardModal');
  },

  _loadImageSafe(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      const raw = String(url).trim();
      let src = raw;
      if (raw.startsWith('https://')) {
        src = `/api/logo-proxy?url=${encodeURIComponent(raw)}`;
      }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = setTimeout(() => resolve(null), 3500);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = src;
    });
  },

  _drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }
  },

  _drawCrownVector(ctx, cx, cy, size, color = '#fde047') {
    ctx.save();
    ctx.translate(cx, cy);
    const s = size / 24;
    ctx.scale(s, s);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-10, 7);
    ctx.lineTo(-11, -5);
    ctx.lineTo(-5, 0);
    ctx.lineTo(0, -8);
    ctx.lineTo(5, 0);
    ctx.lineTo(11, -5);
    ctx.lineTo(10, 7);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(-10, 9, 20, 2.6);
    ctx.restore();
  },

  _drawTrophyVector(ctx, cx, cy, size, color = '#fde047') {
    ctx.save();
    ctx.translate(cx, cy);
    const s = size / 24;
    ctx.scale(s, s);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-7, -9);
    ctx.lineTo(7, -9);
    ctx.lineTo(5.5, 0);
    ctx.quadraticCurveTo(0, 5.5, -5.5, 0);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-7, -7);
    ctx.quadraticCurveTo(-12, -7, -11, -2);
    ctx.quadraticCurveTo(-10, 1, -6, 0);
    ctx.moveTo(7, -7);
    ctx.quadraticCurveTo(12, -7, 11, -2);
    ctx.quadraticCurveTo(10, 1, 6, 0);
    ctx.stroke();
    ctx.fillRect(-2, 3.5, 4, 5.5);
    ctx.fillRect(-6, 9, 12, 2.8);
    ctx.restore();
  },

  _drawVipGoldFrame(ctx, W, H) {
    // Outer metallic gold gradient border
    const goldGrad = ctx.createLinearGradient(0, 0, W, H);
    goldGrad.addColorStop(0, '#fef08a');
    goldGrad.addColorStop(0.28, '#f59e0b');
    goldGrad.addColorStop(0.55, '#fde047');
    goldGrad.addColorStop(0.82, '#b45309');
    goldGrad.addColorStop(1, '#fef08a');

    ctx.save();
    ctx.strokeStyle = goldGrad;
    ctx.lineWidth = 10;
    this._drawRoundedRect(ctx, 22, 22, W - 44, H - 44, 34);
    ctx.stroke();

    // Inner hairline gold frame
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.38)';
    ctx.lineWidth = 2;
    this._drawRoundedRect(ctx, 38, 38, W - 76, H - 76, 26);
    ctx.stroke();

    // Corner gold accent brackets
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 4;
    const m = 48;
    const len = 34;
    const corners = [
      [m, m, 1, 1],
      [W - m, m, -1, 1],
      [m, H - m, 1, -1],
      [W - m, H - m, -1, -1]
    ];
    for (const [cx, cy, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx, cy + dy * len);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + dx * len, cy);
      ctx.stroke();
    }

    // Top-left VIP PREMIUM gold pill
    const pillX = 64;
    const pillY = 62;
    const pillW = 228;
    const pillH = 46;
    const pillGrad = ctx.createLinearGradient(pillX, pillY, pillX + pillW, pillY);
    pillGrad.addColorStop(0, 'rgba(245, 158, 11, 0.28)');
    pillGrad.addColorStop(1, 'rgba(253, 224, 71, 0.14)');
    ctx.fillStyle = pillGrad;
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.72)';
    ctx.lineWidth = 2;
    this._drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 23);
    ctx.fill();
    ctx.stroke();

    this._drawCrownVector(ctx, pillX + 30, pillY + 23, 22, '#fde047');
    ctx.fillStyle = '#fef08a';
    ctx.font = '700 20px "Rubik", system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('VIP PREMIUM', pillX + 52, pillY + 24);
    ctx.restore();
  },

  _drawCornerTrophyBadge(ctx, W, primaryTitle) {
    if (!primaryTitle) return;
    const kind = primaryTitle.kind || (primaryTitle.title_key === 'ucl' ? 'ucl' : (primaryTitle.title_key === 'challenge' ? 'challenge' : 'league'));
    const isSilver = kind === 'challenge';
    const strokeCol = isSilver ? 'rgba(203, 213, 225, 0.75)' : 'rgba(253, 224, 71, 0.85)';
    const bgCol = isSilver ? 'rgba(148, 163, 184, 0.2)' : 'rgba(245, 158, 11, 0.24)';
    const textCol = isSilver ? '#e2e8f0' : '#fef08a';
    const iconCol = isSilver ? '#e2e8f0' : '#fde047';

    const localizedTitle = window.I18n?.localizeTitle
      ? I18n.localizeTitle(primaryTitle, false)
      : (primaryTitle.label || primaryTitle.short_label || this.tr('ui.playoff.championBadge', 'CHEMPION'));
    const labelText = String(localizedTitle).toUpperCase();
    ctx.save();
    ctx.font = '700 17px "Rubik", system-ui, sans-serif';
    const textW = ctx.measureText(labelText).width;
    const pillW = Math.min(420, Math.max(210, Math.ceil(textW + 72)));
    const pillH = 46;
    const pillX = W - 64 - pillW;
    const pillY = 62;

    ctx.fillStyle = bgCol;
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = 2;
    this._drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 23);
    ctx.fill();
    ctx.stroke();

    this._drawTrophyVector(ctx, pillX + 28, pillY + 23, 22, iconCol);
    ctx.fillStyle = textCol;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, pillX + 50, pillY + 24, pillW - 64);
    ctx.restore();
  },

  renderCard(match, options = {}) {
    const canvas = document.createElement('canvas');
    const W = 1080;
    const H = 1080;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const isVip = Boolean(
      options.isVip ||
      match.is_vip ||
      match.home_is_vip ||
      match.away_is_vip ||
      (window.App?.currentUser?.is_vip)
    );
    const titles = Array.isArray(options.reigningTitles)
      ? options.reigningTitles
      : (Array.isArray(match.reigning_titles) ? match.reigning_titles : []);

    // 1. Background (Gold-Onyx Premium for VIP, Electric Dark Blue for Standard)
    const bgGrad = ctx.createRadialGradient(540, 420, 80, 540, 540, 780);
    if (isVip) {
      bgGrad.addColorStop(0, '#271e0a');
      bgGrad.addColorStop(0.45, '#110e0a');
      bgGrad.addColorStop(1, '#050508');
    } else {
      bgGrad.addColorStop(0, '#101d36');
      bgGrad.addColorStop(0.5, '#090f1d');
      bgGrad.addColorStop(1, '#04070e');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // 2. Subtle Pitch Pattern / Geometric Stadium lines
    ctx.strokeStyle = isVip ? 'rgba(253, 224, 71, 0.08)' : 'rgba(25, 201, 255, 0.08)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(540, 540, 240, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(540, 0);
    ctx.lineTo(540, 1080);
    ctx.stroke();

    ctx.strokeStyle = isVip ? 'rgba(245, 158, 11, 0.12)' : 'rgba(21, 105, 255, 0.12)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 200);
    ctx.lineTo(1080, 880);
    ctx.moveTo(0, 880);
    ctx.lineTo(1080, 200);
    ctx.stroke();

    // VIP Gold Frame + Corner Reigning Champion Trophy Badge
    if (isVip) {
      this._drawVipGoldFrame(ctx, W, H);
    }
    if (titles.length > 0) {
      this._drawCornerTrophyBadge(ctx, W, titles[0]);
    }

    // 3. Top Banner: League Branding
    ctx.fillStyle = isVip ? '#fde047' : '#19c9ff';
    ctx.font = '700 32px "Rubik", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('EFOOTBALL SUPERLIGA', 540, 165);

    ctx.fillStyle = '#9cb1ce';
    ctx.font = '600 24px "Rubik", system-ui, sans-serif';
    ctx.fillText(this.tr('ui.card.officialResult', `${match.round || 1}-TUR • RASMIY NATIJA`, { round: match.round || 1 }), 540, 206);

    // 4. Glow pill under title
    ctx.strokeStyle = isVip ? '#f59e0b' : '#19c9ff';
    ctx.lineWidth = 2;
    this._drawRoundedRect(ctx, 405, 226, 270, 38, 19);
    ctx.stroke();
    ctx.fillStyle = isVip ? 'rgba(245, 158, 11, 0.16)' : 'rgba(25, 201, 255, 0.12)';
    ctx.fill();

    ctx.fillStyle = isVip ? '#fef08a' : '#7dd3fc';
    ctx.font = '700 17px "Rubik", system-ui, sans-serif';
    ctx.fillText(this.tr('ui.card.verifiedPill', 'RASMIY TASDIQLANGAN'), 540, 251);

    // 5. Teams & Players
    const homeX = 270;
    const awayX = 810;
    const teamY = 470;

    // Home Badge Circle
    ctx.save();
    ctx.shadowColor = isVip ? '#f59e0b' : (match.home_badge_color || '#19c9ff');
    ctx.shadowBlur = 26;
    ctx.fillStyle = match.home_badge_color || '#19c9ff';
    ctx.beginPath();
    ctx.arc(homeX, teamY - 96, 80, 0, Math.PI * 2);
    ctx.fill();
    if (isVip) {
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = '#04070e';
    ctx.font = '700 34px "Rubik", system-ui, sans-serif';
    ctx.fillText((match.home_club_name || 'H').substring(0, 3).toUpperCase(), homeX, teamY - 84);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 40px "Rubik", system-ui, sans-serif';
    ctx.fillText(match.home_player_name || 'Mezbon', homeX, teamY + 38, 340);

    ctx.fillStyle = isVip ? '#fde047' : '#19c9ff';
    ctx.font = '600 28px "Rubik", system-ui, sans-serif';
    ctx.fillText(match.home_club_name || 'Klub', homeX, teamY + 78, 340);

    // Away Badge Circle
    ctx.save();
    ctx.shadowColor = isVip ? '#f59e0b' : (match.away_badge_color || '#ff4d6d');
    ctx.shadowBlur = 26;
    ctx.fillStyle = match.away_badge_color || '#ff4d6d';
    ctx.beginPath();
    ctx.arc(awayX, teamY - 96, 80, 0, Math.PI * 2);
    ctx.fill();
    if (isVip) {
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = '#04070e';
    ctx.font = '700 34px "Rubik", system-ui, sans-serif';
    ctx.fillText((match.away_club_name || 'A').substring(0, 3).toUpperCase(), awayX, teamY - 84);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 40px "Rubik", system-ui, sans-serif';
    ctx.fillText(match.away_player_name || 'Mehmon', awayX, teamY + 38, 340);

    ctx.fillStyle = isVip ? '#fde047' : '#ff4d6d';
    ctx.font = '600 28px "Rubik", system-ui, sans-serif';
    ctx.fillText(match.away_club_name || 'Klub', awayX, teamY + 78, 340);

    // 6. Score Center
    const scoreY = teamY - 12;
    ctx.save();
    ctx.shadowColor = isVip ? '#f59e0b' : '#19c9ff';
    ctx.shadowBlur = 32;
    ctx.fillStyle = isVip ? '#fef9c3' : '#ffffff';
    ctx.font = '700 116px "Rubik", system-ui, sans-serif';
    ctx.fillText(`${match.home_score ?? 0} : ${match.away_score ?? 0}`, 540, scoreY);
    ctx.restore();

    // 7. Stats Box if available
    if (match.stats && (match.stats.possession || match.stats.shots)) {
      const boxY = 665;
      ctx.fillStyle = 'rgba(16, 19, 30, 0.84)';
      ctx.strokeStyle = isVip ? 'rgba(253, 224, 71, 0.35)' : 'rgba(25, 201, 255, 0.22)';
      ctx.lineWidth = 2;
      this._drawRoundedRect(ctx, 140, boxY, 800, 210, 20);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isVip ? '#fde047' : '#94a3b8';
      ctx.font = '700 22px "Rubik", system-ui, sans-serif';
      ctx.fillText(this.tr('ui.card.matchStats', 'UCHRASHUV STATISTIKASI'), 540, boxY + 42);

      let rowY = boxY + 95;
      if (match.stats.possession) {
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 26px "Rubik", system-ui, sans-serif';
        ctx.fillText(`${match.stats.possession[0]}%`, 260, rowY);
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(this.tr('ui.card.possession', "To'p nazorati"), 540, rowY);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`${match.stats.possession[1]}%`, 820, rowY);
        rowY += 48;
      }

      if (match.stats.shots) {
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 26px "Rubik", system-ui, sans-serif';
        ctx.fillText(`${match.stats.shots[0]}`, 260, rowY);
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(this.tr('ui.card.totalShots', 'Jami zarbalar'), 540, rowY);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`${match.stats.shots[1]}`, 820, rowY);
      }
    }

    // 8. Footer
    ctx.fillStyle = isVip ? 'rgba(253, 224, 71, 0.72)' : '#64748b';
    ctx.font = '600 22px "Rubik", system-ui, sans-serif';
    ctx.fillText('EFOOTBALL SUPERLIGA • @efootballleagueuz', 540, 998);

    return canvas;
  },

  /**
   * Render 1080x1080 Player Statistics Card with automatic Gold Premium VIP frame & Reigning Champion Corner Badge.
   */
  async renderPlayerStatsCard(profileData = {}) {
    const canvas = document.createElement('canvas');
    const W = 1080;
    const H = 1080;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const p = profileData.participant || profileData;
    const stats = profileData.stats || {};
    const isVip = Boolean(profileData.isVip || p.is_vip);
    const titles = Array.isArray(profileData.reigningTitles)
      ? profileData.reigningTitles
      : (Array.isArray(p.reigning_titles) ? p.reigning_titles : []);
    const uclTicket = Boolean(profileData.uclDirectQualified || p.ucl_direct_qualified);
    const leagueCode = profileData.leagueCode || p.league_code || 'A';
    const clubName = p.club_name || p.player_name || 'Klub';
    const playerName = p.player_name || '';
    const clubColor = p.club_badge_color || (isVip ? '#f59e0b' : '#19c9ff');

    // 1. Background
    const bgGrad = ctx.createRadialGradient(540, 340, 80, 540, 540, 820);
    if (isVip) {
      bgGrad.addColorStop(0, '#2a1f08');
      bgGrad.addColorStop(0.45, '#120e09');
      bgGrad.addColorStop(1, '#050508');
    } else {
      bgGrad.addColorStop(0, '#0f1c3b');
      bgGrad.addColorStop(0.5, '#090e1d');
      bgGrad.addColorStop(1, '#050508');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle decorative rings
    ctx.strokeStyle = isVip ? 'rgba(253, 224, 71, 0.08)' : 'rgba(25, 201, 255, 0.08)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(540, 340, 260, 0, Math.PI * 2);
    ctx.stroke();

    // 2. Frame (Gold Premium VIP vs Standard Electric Cyan)
    if (isVip) {
      this._drawVipGoldFrame(ctx, W, H);
    } else {
      ctx.save();
      ctx.strokeStyle = 'rgba(25, 201, 255, 0.35)';
      ctx.lineWidth = 4;
      this._drawRoundedRect(ctx, 26, 26, W - 52, H - 52, 30);
      ctx.stroke();
      ctx.restore();
    }

    // 3. Top-right Reigning Champion Corner Badge
    if (titles.length > 0) {
      this._drawCornerTrophyBadge(ctx, W, titles[0]);
    }

    // 4. League Eyebrow
    const leagueLblUpper = (window.I18n?.formatLeague ? I18n.formatLeague(leagueCode) : `${leagueCode} Liga`).toUpperCase();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = isVip ? '#fde047' : '#19c9ff';
    ctx.font = '700 26px "Rubik", system-ui, sans-serif';
    ctx.fillText(`EFOOTBALL SUPERLIGA • ${leagueLblUpper}`, 540, 165);

    // 5. Club Crest / Logo Ring
    const logoImg = await this._loadImageSafe(p.club_logo);
    const cx = 540;
    const cy = 305;
    ctx.save();
    ctx.shadowColor = isVip ? '#f59e0b' : clubColor;
    ctx.shadowBlur = 36;
    ctx.fillStyle = isVip ? 'rgba(28, 22, 10, 0.92)' : 'rgba(16, 19, 30, 0.92)';
    ctx.strokeStyle = isVip ? '#fde047' : clubColor;
    ctx.lineWidth = isVip ? 6 : 4;
    ctx.beginPath();
    ctx.arc(cx, cy, 98, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    if (logoImg) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, 82, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(logoImg, cx - 72, cy - 72, 144, 144);
      ctx.restore();
    } else {
      ctx.fillStyle = isVip ? '#fef08a' : '#ffffff';
      ctx.font = '700 48px "Rubik", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(clubName).slice(0, 3).toUpperCase(), cx, cy + 2);
      ctx.textBaseline = 'alphabetic';
    }

    // 6. Club Name & Player Handle
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 54px "Rubik", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(clubName, 540, 466, 880);

    ctx.fillStyle = isVip ? '#fde68a' : '#94a3b8';
    ctx.font = '500 30px "Rubik", system-ui, sans-serif';
    ctx.fillText(playerName, 540, 512, 820);

    // Optional ChL Direct Qualification / Extra Titles Pills
    if (uclTicket) {
      const tw = 310;
      const th = 40;
      const tx = 540 - tw / 2;
      const ty = 532;
      ctx.fillStyle = 'rgba(25, 201, 255, 0.16)';
      ctx.strokeStyle = 'rgba(25, 201, 255, 0.65)';
      ctx.lineWidth = 2;
      this._drawRoundedRect(ctx, tx, ty, tw, th, 20);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '700 18px "Rubik", system-ui, sans-serif';
      ctx.fillText(this.tr('ui.card.chlTicket', "ChL YO'LLANMASI (TO'G'RIDAN-TO'G'RI)"), 540, ty + 26);
    }

    // 7. 2x3 Stats Grid
    const gd = Number(stats.goal_diff ?? ((stats.goals_for || 0) - (stats.goals_against || 0)));
    const gdStr = gd > 0 ? `+${gd}` : String(gd);
    const statCards = [
      { label: this.tr('ui.card.rank', "O'RIN"), value: `#${stats.current_rank ?? stats.rank ?? '—'}`, accent: isVip ? '#fde047' : '#ffffff' },
      { label: this.tr('ui.card.points', 'OCHKO'), value: `${stats.current_points ?? stats.points ?? 0}`, accent: isVip ? '#fbbf24' : '#19c9ff' },
      { label: this.tr('ui.card.played', "O'YINLAR"), value: `${stats.played ?? ((stats.won || 0) + (stats.drawn || 0) + (stats.lost || 0))}`, accent: '#ffffff' },
      { label: this.tr('ui.card.wdl', "G' - D - M"), value: `${stats.won || 0} - ${stats.drawn || 0} - ${stats.lost || 0}`, accent: '#2de08a' },
      { label: this.tr('ui.card.gfGa', "URGAN / O'TKAZGAN"), value: `${stats.goals_for || 0} : ${stats.goals_against || 0}`, accent: '#ffffff' },
      { label: this.tr('ui.card.gd', "TO'P FARQI"), value: gdStr, accent: gd > 0 ? '#2de08a' : (gd < 0 ? '#ff4d6d' : '#94a3b8') }
    ];

    const startX = 90;
    const startY = uclTicket ? 600 : 576;
    const cardW = 282;
    const cardH = 152;
    const gapX = 27;
    const gapY = 24;

    statCards.forEach((sc, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const x = startX + col * (cardW + gapX);
      const y = startY + row * (cardH + gapY);

      ctx.fillStyle = isVip ? 'rgba(30, 24, 12, 0.85)' : 'rgba(16, 19, 30, 0.88)';
      ctx.strokeStyle = isVip ? 'rgba(253, 224, 71, 0.32)' : 'rgba(255, 255, 255, 0.1)';
      ctx.lineWidth = 2;
      this._drawRoundedRect(ctx, x, y, cardW, cardH, 20);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 18px "Rubik", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(sc.label, x + cardW / 2, y + 48);

      ctx.fillStyle = sc.accent;
      ctx.font = '700 44px "Rubik", system-ui, sans-serif';
      ctx.fillText(sc.value, x + cardW / 2, y + 112, cardW - 24);
    });

    // 8. Footer
    ctx.fillStyle = isVip ? 'rgba(253, 224, 71, 0.78)' : '#64748b';
    ctx.font = '600 22px "Rubik", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('EFOOTBALL SUPERLIGA • @efootballleagueuz', 540, 1002);

    return canvas;
  },

  async showPlayerStatsModal(profileData = {}) {
    try { window.TelegramService?.haptic('selection'); } catch (e) {}
    const isVip = Boolean(profileData.isVip || profileData.participant?.is_vip);
    const badgeLbl = UI.escape(isVip ? this.tr('ui.card.vipBadge', 'VIP STATISTIKA KARTASI') : this.tr('ui.card.stdBadge', 'STATISTIKA KARTASI'));
    const closeLbl = UI.escape(this.tr('ui.common.close', 'Yopish'));

    UI.modal('cardModal', `
      <div class="pp-modal-head">
        <span class="${isVip ? 'tag-vip tag-vip-crown' : 'admin-badge badge-cyan'}">
          ${UI.icon(isVip ? 'crown' : 'image', 13)}
          <span>${badgeLbl}</span>
        </span>
        <button type="button" class="pp-close-btn" onclick="UI.closeModal('cardModal')" aria-label="${closeLbl}">${UI.icon('x', 15)}</button>
      </div>
      <div style="padding:28px 12px;text-align:center;">
        <div class="spinner"></div>
        <div style="color:var(--text-secondary);font-size:12.5px;margin-top:8px;">${UI.escape(this.tr('ui.card.preparing', 'Karta tayyorlanmoqda...'))}</div>
      </div>
    `, { maxWidth: '460px' });

    try {
      const canvas = await this.renderPlayerStatsCard(profileData);
      const dataUrl = canvas.toDataURL('image/png');
      this._lastCardDataUrl = dataUrl;
      const isIOS = this.isIOSWebView();
      const iosHint = UI.escape(this.tr('ui.card.iosLongPressHint', 'Rasmni saqlash uchun ustiga bosib turing → Galereyaga saqlash'));

      UI.modal('cardModal', `
        <div class="pp-modal-head">
          <span class="${isVip ? 'tag-vip tag-vip-crown' : 'admin-badge badge-cyan'}">
            ${UI.icon(isVip ? 'crown' : 'image', 13)}
            <span>${badgeLbl}</span>
          </span>
          <button type="button" class="pp-close-btn" onclick="CardGenerator.closeCardModal()" aria-label="${closeLbl}">${UI.icon('x', 15)}</button>
        </div>
        <div class="card-preview-wrap" style="margin:8px 0 10px;">
          <img src="${dataUrl}" alt="${badgeLbl}" class="generated-card-img" style="width:100%;border-radius:14px;display:block;" />
        </div>
        <div class="ios-save-hint-box" id="cardIosSaveHint" style="${isIOS ? '' : 'display:none;'}">
          ${UI.icon('image', 15)}
          <span>${iosHint}</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="pill on" style="flex:1;min-height:42px;" onclick="CardGenerator.shareLastCard()">
            ${UI.icon('share-2', 14)}
            <span>${UI.escape(this.tr('ui.card.saveShareBtn', 'Saqlash / Ulashish'))}</span>
          </button>
          <button type="button" class="pill" style="flex:1;min-height:42px;" onclick="CardGenerator.closeCardModal()">
            ${closeLbl}
          </button>
        </div>
      `, { maxWidth: '460px' });

      this.bindTelegramBackButton();
      const overlayEl = document.getElementById('cardModal');
      if (overlayEl) {
        overlayEl.onclick = (ev) => {
          if (ev.target === overlayEl) this.closeCardModal();
        };
      }
    } catch (err) {
      this.closeCardModal();
      UI.toast(this.tr('ui.card.error', 'Statistika kartasini yaratishda xatolik.'), 'error');
    }
  },

  showModal(match, options = {}) {
    const canvas = this.renderCard(match, options);
    const dataUrl = canvas.toDataURL('image/png');
    this._lastCardDataUrl = dataUrl;
    const isVip = Boolean(options.isVip || match.is_vip || match.home_is_vip || match.away_is_vip);
    const badgeLbl = UI.escape(isVip ? this.tr('ui.card.vipMatchBadge', 'VIP NATIJA KARTASI') : this.tr('ui.card.stdMatchBadge', 'NATIJA KARTASI'));
    const closeLbl = UI.escape(this.tr('ui.common.close', 'Yopish'));
    const isIOS = this.isIOSWebView();
    const iosHint = UI.escape(this.tr('ui.card.iosLongPressHint', 'Rasmni saqlash uchun ustiga bosib turing → Galereyaga saqlash'));

    UI.modal('cardModal', `
      <div class="pp-modal-head">
        <span class="${isVip ? 'tag-vip tag-vip-crown' : 'admin-badge badge-cyan'}">
          ${UI.icon(isVip ? 'crown' : 'image', 13)}
          <span>${badgeLbl}</span>
        </span>
        <button type="button" class="pp-close-btn" onclick="CardGenerator.closeCardModal()" aria-label="${closeLbl}">${UI.icon('x', 15)}</button>
      </div>
      <div class="card-preview-wrap" style="margin:8px 0 10px;">
        <img src="${dataUrl}" alt="${badgeLbl}" class="generated-card-img" style="width:100%;border-radius:14px;display:block;" />
      </div>
      <div class="ios-save-hint-box" id="cardIosSaveHint" style="${isIOS ? '' : 'display:none;'}">
        ${UI.icon('image', 15)}
        <span>${iosHint}</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="pill on" style="flex:1;min-height:42px;" onclick="CardGenerator.shareCard(CardGenerator._lastCardDataUrl, ${Number(match.id) || 0})">
          ${UI.icon('share-2', 14)}
          <span>${UI.escape(this.tr('ui.card.saveShareBtn', 'Saqlash / Ulashish'))}</span>
        </button>
        <button type="button" class="pill" style="flex:1;min-height:42px;" onclick="CardGenerator.closeCardModal()">
          ${closeLbl}
        </button>
      </div>
    `, { maxWidth: '460px' });

    this.bindTelegramBackButton();
    const overlayEl = document.getElementById('cardModal');
    if (overlayEl) {
      overlayEl.onclick = (ev) => {
        if (ev.target === overlayEl) this.closeCardModal();
      };
    }
  },

  shareLastCard() {
    if (!this._lastCardDataUrl) return;
    this.shareCard(this._lastCardDataUrl, 'stats');
  },

  /**
   * iOS-safe share / save flow:
   * 1) navigator.canShare({ files: [file] }) -> navigator.share({ files: [file] })
   * 2) On iOS without Web Share file support: NEVER open data:/blob: via <a download>.click()!
   *    Show inline long-press instruction inside the open modal ("Rasmni saqlash uchun ustiga bosib turing → Galereyaga saqlash").
   * 3) On non-iOS desktop/Android: safe Blob download with automatic URL.revokeObjectURL.
   */
  async shareCard(dataUrl, matchId) {
    if (!dataUrl) return;
    const filename = `efootball_${matchId || 'card'}.png`;
    const iosHint = this.tr('ui.card.iosLongPressHint', 'Rasmni saqlash uchun ustiga bosib turing → Galereyaga saqlash');

    let file = null;
    try {
      if (window.UI?.dataUrlToPngFile) {
        file = UI.dataUrlToPngFile(dataUrl, filename);
      } else {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        file = typeof File === 'function' ? new File([blob], filename, { type: 'image/png' }) : blob;
      }
    } catch (e) {
      file = null;
    }

    // Step 1: Web Share API with explicit canShare({ files }) check
    if (
      file &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] }) &&
      typeof navigator.share === 'function'
    ) {
      try {
        await navigator.share({
          title: 'EFOOTBALL SUPERLIGA',
          text: this.tr('ui.card.shareText', 'EFOOTBALL SUPERLIGA rasmiy statistika kartasi!'),
          files: [file]
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return; // User cancelled share sheet cleanly
        }
      }
    }

    // Step 2: iOS / Telegram iOS WebView fallback — NEVER call a.click() with data:/blob: URL!
    if (this.isIOSWebView()) {
      const hintEl = document.getElementById('cardIosSaveHint');
      if (hintEl) {
        hintEl.style.display = 'flex';
        hintEl.classList.add('is-highlighted');
      }
      UI.toast(iosHint, 'info', 4500);
      return;
    }

    // Step 3: Non-iOS desktop/Android fallback — safe Blob download
    if (file) {
      try {
        const blobUrl = URL.createObjectURL(file);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch (e) {} }, 1500);
        UI.toast(this.tr('ui.card.savedToast', 'Rasm yuklab olindi!'), 'success', 2600);
        return;
      } catch (e) {}
    }

    const hintEl = document.getElementById('cardIosSaveHint');
    if (hintEl) {
      hintEl.style.display = 'flex';
      hintEl.classList.add('is-highlighted');
    }
    UI.toast(iosHint, 'info', 4500);
  }
};

window.CardGenerator = CardGenerator;
