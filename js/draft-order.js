/* Live 2027 Round 1 draft order page and X-ready PNG export. */
(function () {
  const FILE_STEM = '2027-nfl-draft-order-round-1';

  function fileStamp() {
    const d = new Date();
    const p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function downloadFileName() {
    return FILE_STEM + '_' + fileStamp() + '.png';
  }

  const TEAM_COLORS = {
    ARI: '#97233F', ATL: '#A71930', BAL: '#241773', BUF: '#00338D',
    CAR: '#0085CA', CHI: '#0B162A', CIN: '#FB4F14', CLE: '#311D00',
    DAL: '#003594', DEN: '#FB4F14', DET: '#0076B6', GB: '#203731',
    HOU: '#03202F', IND: '#002C5F', JAX: '#006778', KC: '#E31837',
    LV: '#000000', LAC: '#0080C6', LAR: '#003594', MIA: '#008E97',
    MIN: '#4F2683', NE: '#002244', NO: '#D3BC8D', NYG: '#0B2265',
    NYJ: '#125740', PHI: '#004C54', PIT: '#FFB612', SF: '#AA0000',
    SEA: '#002244', TB: '#D50A0A', TEN: '#0C2340', WAS: '#5A1414'
  };

  const state = { data: null, sources: null, logo: null };

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function hexToRgb(hex) {
    const raw = String(hex || '#17365c').replace('#', '');
    const n = parseInt(raw.length === 3 ? raw.split('').map(function (c) { return c + c; }).join('') : raw, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function pillText(hex) {
    const c = hexToRgb(hex);
    const luma = (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
    return luma > 0.62 ? '#10283e' : '#ffffff';
  }

  function teamName(code) {
    const team = state.data && state.data.teams && state.data.teams[code];
    return team && team.name ? team.name : code;
  }

  function topNeeds(code) {
    const team = state.data && state.data.teams && state.data.teams[code];
    const needs = team && Array.isArray(team.needs) ? team.needs.slice() : [];
    needs.sort(function (a, b) { return (b.w ?? b.weight ?? 0) - (a.w ?? a.weight ?? 0); });
    return needs.slice(0, 2).map(function (n) { return n.pos; }).filter(Boolean);
  }

  function round1Picks() {
    return (state.data.picks || []).filter(function (p) { return p.r === 1; }).sort(function (a, b) { return a.o - b.o; });
  }

  function laterPicks() {
    return (state.data.picks || []).filter(function (p) { return p.r > 1; }).sort(function (a, b) { return a.o - b.o; });
  }

  function updatedLabel() {
    const tank = state.sources && Array.isArray(state.sources.sources)
      ? state.sources.sources.find(function (s) { return s.id === 'tankathon-order'; })
      : null;
    if (tank && tank.last_updated) {
      const parts = String(tank.last_updated).split('-');
      if (parts.length === 3) {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const month = months[Number(parts[1]) - 1];
        if (month) return month + ' ' + Number(parts[2]) + ', ' + parts[0];
      }
      return tank.last_updated;
    }
    return (state.data && state.data.updated) || '';
  }

  function viaTag(pick) {
    return pick.orig && pick.team && pick.orig !== pick.team ? 'via ' + pick.orig : '';
  }

  function renderMeta() {
    const meta = $('orderMeta');
    if (!meta) return;
    const traded = round1Picks().filter(function (p) { return p.orig !== p.team; }).length;
    meta.innerHTML = '<span>Last updated <strong>' + esc(updatedLabel()) + '</strong></span>'
      + '<span>32 Round 1 picks</span>'
      + '<span>' + traded + ' traded pick' + (traded === 1 ? '' : 's') + '</span>';
  }

  function rowHtml(pick) {
    const color = TEAM_COLORS[pick.team] || '#17365c';
    const needs = topNeeds(pick.team);
    const via = viaTag(pick);
    return '<article class="order-row" data-pick="' + pick.o + '">'
      + '<div class="num">' + pick.o + '</div>'
      + '<span class="order-pill" style="background:' + color + ';color:' + pillText(color) + '">' + esc(pick.team) + '</span>'
      + '<div class="order-team"><strong>' + esc(teamName(pick.team)) + '</strong>'
      + (needs.length ? '<small>Top needs: ' + esc(needs.join(', ')) + '</small>' : '')
      + '</div>'
      + (via ? '<span class="order-via">' + esc(via) + '</span>' : '<span></span>')
      + '</article>';
  }

  function renderRound1() {
    const grid = $('orderGrid');
    if (!grid) return;
    const picks = round1Picks();
    const left = picks.filter(function (p) { return p.o <= 16; });
    const right = picks.filter(function (p) { return p.o >= 17; });
    grid.innerHTML = '<section class="order-col"><h2>Picks 1-16</h2>' + left.map(rowHtml).join('') + '</section>'
      + '<section class="order-col"><h2>Picks 17-32</h2>' + right.map(rowHtml).join('') + '</section>';
  }

  function renderLater() {
    const box = $('orderLater');
    const grid = $('orderLaterGrid');
    if (!box || !grid) return;
    const picks = laterPicks();
    if (!picks.length) { box.hidden = true; return; }
    const rounds = [2, 3, 4, 5, 6, 7];
    grid.innerHTML = rounds.map(function (round) {
      const rows = picks.filter(function (p) { return p.r === round; }).map(function (p) {
        const via = viaTag(p);
        return '<li>Pick ' + p.o + ': ' + esc(teamName(p.team)) + (via ? ' (' + esc(via) + ')' : '') + '</li>';
      }).join('');
      return '<section><h3>Round ' + round + '</h3><ol>' + rows + '</ol></section>';
    }).join('');
    box.hidden = false;
  }

  function loadLogo() {
    return new Promise(function (resolve) {
      const img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { resolve(null); };
      img.src = '/assets/draftcaster-logo.jpg';
    });
  }

  function drawRoundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function fitText(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(out + '...').width > maxWidth) out = out.slice(0, -1);
    return out + '...';
  }

  function drawPng() {
    const canvas = $('orderCanvas');
    const ctx = canvas.getContext('2d');
    const W = 1600;
    const H = 1120;
    const scale = 2;
    canvas.width = W * scale;
    canvas.height = H * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    ctx.fillStyle = '#061527';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#d3b56b';
    ctx.fillRect(0, 0, W, 10);
    ctx.fillRect(0, H - 10, W, 10);

    const logo = state.logo;
    if (logo && logo.width) {
      const logoH = 92;
      const logoW = Math.min(500, logoH * (logo.width / logo.height));
      ctx.drawImage(logo, (W - logoW) / 2, 18, logoW, logoH);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 54px Oswald, Impact, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('DRAFTCASTER', W / 2, 78);
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = '#e8c766';
    ctx.font = '900 20px Inter, system-ui, sans-serif';
    ctx.fillText('DRAFTCASTER', W / 2, 132);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 42px Oswald, Impact, sans-serif';
    ctx.fillText('2027 NFL DRAFT ORDER', W / 2, 172);
    ctx.fillStyle = '#d5e3f4';
    ctx.font = '800 20px Inter, system-ui, sans-serif';
    ctx.fillText('ROUND 1 (PICKS 1-32)', W / 2, 200);
    ctx.fillStyle = '#e8c766';
    ctx.font = '800 18px Inter, system-ui, sans-serif';
    ctx.fillText('Updated ' + updatedLabel(), W / 2, 226);

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 26px Inter, system-ui, sans-serif';
    ctx.fillText('nfldraftcaster.com', W / 2 - 168, 260);
    ctx.fillStyle = '#e8c766';
    ctx.fillText('@nfldraftcaster', W / 2 + 176, 260);

    const picks = round1Picks();
    const colW = 740;
    const leftX = 40;
    const rightX = 820;
    const topY = 284;
    const rowH = 43;

    function drawColumn(list, x) {
      list.forEach(function (pick, i) {
        const y = topY + i * rowH;
        ctx.fillStyle = i % 2 === 0 ? '#0b213d' : '#0a1c34';
        drawRoundRect(ctx, x, y, colW, rowH - 6, 8);
        ctx.fill();

        ctx.textAlign = 'left';
        ctx.fillStyle = '#e8c766';
        ctx.font = '900 22px Inter, system-ui, sans-serif';
        ctx.fillText(String(pick.o), x + 14, y + 27);

        const color = TEAM_COLORS[pick.team] || '#17365c';
        drawRoundRect(ctx, x + 58, y + 8, 62, 24, 12);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#ffffff55';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = pillText(color);
        ctx.font = '900 13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(pick.team, x + 89, y + 25);

        ctx.textAlign = 'left';
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 18px Inter, system-ui, sans-serif';
        const via = viaTag(pick);
        const nameMax = via ? 390 : 500;
        ctx.fillText(fitText(ctx, teamName(pick.team), nameMax), x + 132, y + 27);

        if (via) {
          const tag = via;
          ctx.font = '800 13px Inter, system-ui, sans-serif';
          const tw = ctx.measureText(tag).width + 16;
          const tx = x + colW - tw - 12;
          drawRoundRect(ctx, tx, y + 9, tw, 22, 11);
          ctx.fillStyle = '#7a1f1f';
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.fillText(tag, tx + tw / 2, y + 24);
        }
      });
    }

    drawColumn(picks.filter(function (p) { return p.o <= 16; }), leftX);
    drawColumn(picks.filter(function (p) { return p.o >= 17; }), rightX);

    ctx.fillStyle = '#071324';
    ctx.fillRect(0, H - 92, W, 82);
    ctx.fillStyle = '#d3b56b';
    ctx.fillRect(0, H - 92, W, 4);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 30px Oswald, Impact, sans-serif';
    ctx.fillText('DRAFTCASTER', W / 2, H - 54);
    ctx.fillStyle = '#e8c766';
    ctx.font = '900 24px Inter, system-ui, sans-serif';
    ctx.fillText('nfldraftcaster.com     @nfldraftcaster', W / 2, H - 24);
    return canvas;
  }

  function canvasBlob(canvas) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('PNG export failed'));
        }, 'image/png');
        return;
      }
      try {
        const data = canvas.toDataURL('image/png');
        const bin = atob(data.split(',')[1]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        resolve(new Blob([bytes], { type: 'image/png' }));
      } catch (err) {
        reject(err);
      }
    });
  }

  function isIos() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function triggerDownload(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    return url;
  }

  async function shareBlob(blob, name) {
    const file = new File([blob], name, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: '2027 NFL Draft Order', text: 'Round 1 picks 1-32 from DraftCaster' });
      return true;
    }
    if (navigator.share) {
      await navigator.share({ title: '2027 NFL Draft Order', text: 'Round 1 picks 1-32 from DraftCaster', url: location.href });
      return true;
    }
    return false;
  }

  async function exportPng(mode) {
    const status = $('orderStatus');
    const downloadBtn = $('downloadOrderPng');
    if (!state.data) return;
    if (downloadBtn) downloadBtn.disabled = true;
    if (status) { status.className = 'order-status'; status.textContent = 'Building the Round 1 PNG.'; }
    try {
      if (!state.logo) state.logo = await loadLogo();
      const canvas = drawPng();
      const blob = await canvasBlob(canvas);
      if (!blob || blob.size < 1000) throw new Error('PNG export was empty');
      const fileName = downloadFileName();
      window.__draftOrderPng = { size: blob.size, type: blob.type, name: fileName };
      if (mode === 'share') {
        const shared = await shareBlob(blob, fileName);
        if (!shared) triggerDownload(blob, fileName);
        if (status) status.textContent = shared ? 'Share sheet opened for the Round 1 PNG.' : 'PNG download started.';
      } else if (isIos()) {
        try {
          const shared = await shareBlob(blob, fileName);
          if (!shared) {
            const url = triggerDownload(blob, fileName);
            window.open(url, '_blank', 'noopener');
          }
          if (status) status.textContent = 'Use Share or Save Image to keep the Round 1 PNG on this phone.';
        } catch (err) {
          const url = triggerDownload(blob, fileName);
          window.open(url, '_blank', 'noopener');
          if (status) status.textContent = 'PNG opened so you can save it from this phone.';
        }
      } else {
        triggerDownload(blob, fileName);
        if (status) status.textContent = 'PNG download started: ' + fileName;
      }
    } catch (err) {
      if (status) { status.className = 'order-status err'; status.textContent = 'Could not build the PNG. Try again.'; }
    } finally {
      if (downloadBtn) downloadBtn.disabled = false;
    }
  }

  async function boot() {
    const status = $('orderStatus');
    try {
      const [dataRes, sourcesRes] = await Promise.all([
        fetch('/data.json', { cache: 'no-cache' }),
        fetch('/data/sources.json', { cache: 'no-cache' })
      ]);
      if (!dataRes.ok) throw new Error('data.json ' + dataRes.status);
      state.data = await dataRes.json();
      state.sources = sourcesRes.ok ? await sourcesRes.json() : null;
      if (!Array.isArray(state.data.picks) || round1Picks().length !== 32) throw new Error('Round 1 order is incomplete');
      renderMeta();
      renderRound1();
      renderLater();
      state.logo = await loadLogo();
      const shareBtn = $('shareOrderPng');
      if (shareBtn && navigator.share) shareBtn.hidden = false;
      if (status) status.textContent = '';
    } catch (err) {
      if (status) { status.className = 'order-status err'; status.textContent = 'Could not load the live draft order.'; }
    }
    const downloadBtn = $('downloadOrderPng');
    if (downloadBtn) downloadBtn.onclick = function () { exportPng('download'); };
    const shareBtn = $('shareOrderPng');
    if (shareBtn) shareBtn.onclick = function () { exportPng('share'); };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
