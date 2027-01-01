#!/usr/bin/env node
// Headless Chrome checks for Sim All, Sim Round, mobile Restart fit, and Round 1 export.
const { spawn } = require('child_process');
const { existsSync } = require('fs');
const { createServer } = require('http');
const { readFile } = require('fs/promises');
const { extname, join, normalize } = require('path');

const root = join(__dirname, '..');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
};

function resolveFile(urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0] || '/');
  if (rel.endsWith('/')) rel += 'index.html';
  const candidates = [rel];
  if (!extname(rel)) candidates.push(rel + '.html', rel.replace(/\/$/, '') + '/index.html');
  for (const c of candidates) {
    const file = normalize(join(root, c));
    if (!file.startsWith(root)) return null;
    if (existsSync(file) && !file.endsWith('/')) return file;
  }
  return null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/adp') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ totalDrafts: 0, players: {} }));
    return;
  }
  const file = resolveFile(url.pathname || '/');
  if (!file) {
    res.writeHead(404).end('Not found');
    return;
  }
  try {
    const buf = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }).end(buf);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

function listen() {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitForCdp(port) {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return res.json();
    } catch {}
    await sleep(150);
  }
  throw new Error('Chrome DevTools did not start');
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  return {
    ready,
    send(method, params = {}) {
      const thisId = ++id;
      ws.send(JSON.stringify({ id: thisId, method, params }));
      return new Promise((resolve, reject) => pending.set(thisId, { resolve, reject }));
    },
    close() { ws.close(); },
  };
}

async function evaluate(page, expression) {
  const result = await page.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    const d = result.exceptionDetails;
    throw new Error([d.text, d.exception && d.exception.description].filter(Boolean).join(' '));
  }
  return result.result.value;
}

async function waitFor(page, expression, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await evaluate(page, expression);
    if (value) return value;
    await sleep(120);
  }
  throw new Error('Timed out waiting for: ' + expression);
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function launchChrome(debugPort, userDir) {
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) throw new Error('Chrome not found');
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const version = await waitForCdp(debugPort);
  const browser = cdp(version.webSocketDebuggerUrl);
  await browser.ready;
  return { chrome, browser, debugPort };
}

async function openPage(debugPort, url) {
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' }).then(r => r.json());
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Page.navigate', { url });
  return { page, target };
}

async function closePage(debugPort, page, target) {
  try { page.close(); } catch {}
  try { await fetch(`http://127.0.0.1:${debugPort}/json/close/${target.id}`); } catch {}
}

const RESTART_FIT = `(() => {
  const ids = ['phonePause', 'phoneHeaderUndo', 'phoneHeaderRestart', 'phoneSpeedBtn'];
  const controls = ids.map(id => {
    const el = document.getElementById(id);
    if (!el) return { id, ok: false };
    const r = el.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(el);
    const tr = range.getBoundingClientRect();
    const st = getComputedStyle(el);
    const dx = ((tr.left + tr.right) / 2) - ((r.left + r.right) / 2);
    const dy = ((tr.top + tr.bottom) / 2) - ((r.top + r.bottom) / 2);
    return {
      id,
      text: el.textContent,
      ok: r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1 && r.left >= -1
        && tr.width > 0 && tr.left >= r.left - 1.5 && tr.right <= r.right + 1.5
        && Math.abs(dx) <= 1.5 && Math.abs(dy) <= 2
        && st.justifyContent === 'center' && st.textAlign === 'center' && st.alignItems === 'center',
      left: r.left, right: r.right, textLeft: tr.left, textRight: tr.right, dx, dy
    };
  });
  return {
    innerWidth: window.innerWidth,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    controls,
    allOk: controls.every(c => c.ok)
  };
})()`;

async function waitForSetup(page) {
  await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && document.getElementById("startSettings").textContent === "Start Draft" && document.getElementById("team") && document.getElementById("team").options.length >= 33');
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  if (!html.includes('No Team (Sim All)')) throw new Error('Sim All setup option missing');
  if (html.includes('id="simAllHint"') || html.includes('No team selected. CPU clubs make every pick')) {
    throw new Error('Sim All setup should not show the No team selected helper paragraph');
  }
  if (!html.includes('Download Round 1 (PNG)')) throw new Error('Round 1 PNG download missing');
  if (html.includes('id="round1ExportBar"') || html.includes('id="liveRound1PngBtn"')) throw new Error('Live Round 1 export bar should stay off the active draft room');
  if (!html.includes('id="simRoundBtn"')) throw new Error('Sim Round control missing');
  if (!html.includes('id="cpuTradesSeg"') || !html.includes('id="phoneCpuTradesBtn"')) throw new Error('CPU Trades toggle missing');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const debugPort = 9640 + Math.floor(Math.random() * 200);
  const launched = await launchChrome(debugPort, `/tmp/nfldc-sim-round1-${process.pid}`);

  try {
    const setup = await openPage(launched.debugPort, origin + '/');
    await setViewport(setup.page, 390, 844, true);
    await waitForSetup(setup.page);
    const setupSnap = await evaluate(setup.page, `(() => {
      const team = document.getElementById('team');
      const sim = [...team.options].find(o => o.value === 'SIM');
      return { label: sim ? sim.textContent : '', hasSimRound: !!document.getElementById('simRoundBtn'), hasRound1: !!document.getElementById('downloadRound1Btn') };
    })()`);
    assert(setupSnap.label === 'No Team (Sim All)', 'Setup is missing No Team (Sim All)');
    assert(setupSnap.hasSimRound && setupSnap.hasRound1, 'Sim Round or Round 1 download control missing');
    const toggleFit = await evaluate(setup.page, `(() => {
      const row = document.getElementById('cpuTradesRow');
      const r = row ? row.getBoundingClientRect() : null;
      return {
        exists: !!row,
        right: r ? r.right : null,
        left: r ? r.left : null,
        width: window.innerWidth,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
      };
    })()`);
    assert(toggleFit.exists && !toggleFit.overflowX && toggleFit.left >= -1 && toggleFit.right <= toggleFit.width + 1, 'CPU Trades toggle should fit at 390px: ' + JSON.stringify(toggleFit));
    await evaluate(setup.page, 'localStorage.clear(); sessionStorage.clear(); true');
    await setup.page.send('Page.navigate', { url: origin + '/' });
    await waitForSetup(setup.page);
    const directDefault = await evaluate(setup.page, `({ team: document.getElementById('team').value, hbw: document.documentElement.classList.contains('hbw-nav'), cpuOff: !!(document.querySelector('#cpuTradesSeg button[data-cpu-trades="off"]') || {}).classList.contains('sel') })`);
    assert(directDefault.team === 'SIM' && !directDefault.hbw && directDefault.cpuOff, 'Direct Setup should default to No Team (Sim All) with CPU Trades Off: ' + JSON.stringify(directDefault));
    await closePage(launched.debugPort, setup.page, setup.target);

    const hbwSetup = await openPage(launched.debugPort, origin + '/?from=howboutwow');
    await setViewport(hbwSetup.page, 390, 844, true);
    await waitForSetup(hbwSetup.page);
    await evaluate(hbwSetup.page, 'localStorage.clear(); true');
    await hbwSetup.page.send('Page.navigate', { url: origin + '/?from=howboutwow' });
    await waitForSetup(hbwSetup.page);
    const hbwDefault = await evaluate(hbwSetup.page, `({
      team: document.getElementById('team').value,
      hbw: document.documentElement.classList.contains('hbw-nav'),
      cpuOn: !!(document.querySelector('#cpuTradesSeg button[data-cpu-trades="on"]') || {}).classList.contains('sel')
    })`);
    assert(hbwDefault.team === 'DAL' && !hbwDefault.hbw && hbwDefault.cpuOn, 'How Bout Wow Setup should default to Dallas with CPU Trades On and no portal header: ' + JSON.stringify(hbwDefault));
    await hbwSetup.page.send('Page.navigate', { url: origin + '/' });
    await waitForSetup(hbwSetup.page);
    const hbwSession = await evaluate(hbwSetup.page, `({ team: document.getElementById('team').value, header: !!document.querySelector('header.hbw-top') })`);
    assert(hbwSession.team === 'DAL' && !hbwSession.header, 'How Bout Wow session should keep the Dallas default without restoring the header: ' + JSON.stringify(hbwSession));
    await closePage(launched.debugPort, hbwSetup.page, hbwSetup.target);

    const setup360 = await openPage(launched.debugPort, origin + '/');
    await setViewport(setup360.page, 360, 800, true);
    await waitForSetup(setup360.page);
    const toggle360 = await evaluate(setup360.page, `(() => {
      const row = document.getElementById('cpuTradesRow');
      const team = document.getElementById('team');
      team.value = 'SIM';
      team.dispatchEvent(new Event('change'));
      const off = document.querySelector('#cpuTradesSeg button[data-cpu-trades="off"]');
      const r = row ? row.getBoundingClientRect() : null;
      return {
        offSel: !!(off && off.classList.contains('sel')),
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        right: r ? r.right : null,
        width: window.innerWidth
      };
    })()`);
    assert(toggle360.offSel && !toggle360.overflowX && toggle360.right <= toggle360.width + 1, 'Sim All should default CPU Trades Off and fit at 360px: ' + JSON.stringify(toggle360));
    const teamDefault = await evaluate(setup360.page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      const on = document.querySelector('#cpuTradesSeg button[data-cpu-trades="on"]');
      return !!(on && on.classList.contains('sel'));
    })()`);
    assert(teamDefault, 'Single-team setup should default CPU Trades On');
    await closePage(launched.debugPort, setup360.page, setup360.target);

    for (const spec of [
      { url: origin + '/', w: 360, h: 800, name: 'direct-360' },
      { url: origin + '/', w: 390, h: 844, name: 'direct-390' },
      { url: origin + '/', w: 412, h: 844, name: 'direct-412' },
      { url: origin + '/', w: 430, h: 844, name: 'direct-430' },
      { url: origin + '/?from=howboutwow', w: 360, h: 800, name: 'hbw-360' },
      { url: origin + '/?from=howboutwow', w: 390, h: 844, name: 'hbw-390' },
      { url: origin + '/?from=howboutwow', w: 412, h: 844, name: 'hbw-412' },
      { url: origin + '/?from=howboutwow', w: 430, h: 844, name: 'hbw-430' },
    ]) {
      const draft = await openPage(launched.debugPort, spec.url);
      await setViewport(draft.page, spec.w, spec.h, true);
      await waitForSetup(draft.page);
      await evaluate(draft.page, `(() => {
        const team = document.getElementById('team');
        team.value = 'DAL';
        team.dispatchEvent(new Event('change'));
        document.getElementById('rounds').value = '1';
        document.getElementById('speed').value = '0';
        document.getElementById('startSettings').click();
        return true;
      })()`);
      await waitFor(draft.page, 'document.body.classList.contains("phone-draft")');
      await sleep(250);
      const fit = await evaluate(draft.page, RESTART_FIT);
      assert(!fit.overflowX, spec.name + ' has horizontal overflow');
      assert(fit.allOk, spec.name + ' control text is clipped or off-center: ' + JSON.stringify(fit));
      await closePage(launched.debugPort, draft.page, draft.target);
    }

    const sim = await openPage(launched.debugPort, origin + '/');
    await setViewport(sim.page, 1280, 800, false);
    await waitForSetup(sim.page);
    await evaluate(sim.page, `(() => {
      const team = document.getElementById('team');
      team.value = 'SIM';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '1';
      document.getElementById('speed').value = '1650';
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(sim.page, 'window.__draftDebug && window.__draftDebug().cur');
    const started = await evaluate(sim.page, `(() => {
      const dbg = window.__draftDebug();
      return { simAll: dbg.team === 'SIM' || (dbg.userTeams || []).length === 0, userTeams: dbg.userTeams, haul: (dbg.haul || []).length, onClockUser: false };
    })()`);
    assert(started.simAll, 'Sim All should start with no user teams: ' + JSON.stringify(started));
    await evaluate(sim.page, 'window.simRound()');
    await waitFor(sim.page, 'window.__draftDebug && window.__draftDebug().done');
    const done = await evaluate(sim.page, `(() => {
      const dbg = window.__draftDebug();
      const recap = document.getElementById('draftComplete');
      const btn = document.getElementById('downloadRound1Btn');
      return {
        done: dbg.done,
        log: (dbg.log || []).length,
        haul: (dbg.haul || []).length,
        recapVisible: recap && !recap.classList.contains('roomhidden'),
        round1Visible: btn && !btn.hidden,
        phoneTeamSafe: true
      };
    })()`);
    assert(done.done && done.log === 32, 'Sim Round in Sim All should finish Round 1: ' + JSON.stringify(done));
    assert(done.haul === 0, 'Sim All should not invent a user haul');
    assert(done.recapVisible && done.round1Visible, 'Sim All recap should show Download Round 1');
    const order = await evaluate(sim.page, `(() => {
      const dbg = window.__draftDebug();
      const data = window.D || null;
      return {
        cpuTrades: dbg.cpuTrades || [],
        picks: (dbg.log || []).filter(x => x.pick <= 32).map(x => ({ pick: x.pick, team: x.team })),
        board: (dbg.picks || []).filter(p => p.r === 1).map(p => ({ o: p.o, team: p.team, orig: p.orig }))
      };
    })()`);
    const synced = require(join(root, 'data.json')).picks.filter(p => p.r === 1).sort((a, b) => a.o - b.o);
    assert(order.cpuTrades.length === 0, 'Sim All should skip CPU-to-CPU trades: ' + JSON.stringify(order.cpuTrades));
    assert(order.board.length === 32 && synced.length === 32, 'Sim All Round 1 board should have 32 picks');
    synced.forEach((src, i) => {
      const live = order.board[i];
      const rec = order.picks[i];
      assert(live && live.o === src.o && live.team === src.team && (live.orig || live.team) === (src.orig || src.team), 'Sim All pick ' + src.o + ' should stay ' + src.team + (src.orig && src.orig !== src.team ? ' via ' + src.orig : '') + ': ' + JSON.stringify(live));
      assert(rec && rec.pick === src.o && rec.team === src.team, 'Sim All log pick ' + src.o + ' should be ' + src.team + ': ' + JSON.stringify(rec));
    });
    const dal = order.board.find(p => p.o === 18);
    assert(dal && dal.team === 'DAL' && dal.orig === 'GB', 'Dallas should pick at No. 18 via GB: ' + JSON.stringify(dal));
    const simGrades = await evaluate(sim.page, `(() => {
      const recap = document.getElementById('draftComplete');
      const gradeCard = document.querySelector('#draftComplete .dcgrade');
      const rail = document.querySelector('.gradecard');
      const badges = [...document.querySelectorAll('#draftBoard .grade .badge')].map(el => el.textContent.trim()).filter(Boolean);
      const recapText = recap ? recap.innerText : '';
      const pickBox = document.getElementById('dcPickGrades');
      return {
        recapText,
        pickText: pickBox ? pickBox.innerText : '',
        gradeHidden: !gradeCard || gradeCard.hidden || getComputedStyle(gradeCard).display === 'none',
        railHidden: !rail || getComputedStyle(rail).display === 'none',
        badges,
        copy: typeof recapText === 'function' ? recapText() : ''
      };
    })()`);
    assert(simGrades.gradeHidden, 'Sim All recap should hide the class grade card: ' + JSON.stringify(simGrades));
    assert(simGrades.railHidden, 'Sim All should hide the right rail grade card');
    assert(simGrades.badges.length === 0, 'Sim All draft rows should hide pick grades: ' + simGrades.badges.join(','));
    assert(!/CLASS GRADE|Pick-by-Pick Grades|Board grade|Class Grade/i.test(simGrades.recapText + ' ' + simGrades.pickText + ' ' + simGrades.copy), 'Sim All recap should not show grades: ' + simGrades.recapText + ' | ' + simGrades.copy);
    const png = await evaluate(sim.page, `(async () => {
      const canvas = await window.drawRound1Card(document.getElementById('round1Canvas'));
      let data = '';
      try { data = canvas.toDataURL('image/png'); } catch (err) { data = String(err && err.message || err); }
      return { w: canvas.width, h: canvas.height, picks: window.__round1Png && window.__round1Png.picks, scale: window.__round1Png && window.__round1Png.scale, data: data.slice(0, 22), tainted: !data.startsWith('data:image/png') };
    })()`);
    assert(png.w === 3200 && png.h === 4480 && png.picks === 32 && png.scale === 2, 'Round 1 PNG should render all 32 picks at 2x: ' + JSON.stringify(png));
    assert(!png.tainted && png.data.startsWith('data:image/png'), 'Round 1 export should produce an untainted PNG: ' + JSON.stringify(png));
    await closePage(launched.debugPort, sim.page, sim.target);

    const teamMode = await openPage(launched.debugPort, origin + '/');
    await setViewport(teamMode.page, 1280, 800, false);
    await waitForSetup(teamMode.page);
    await evaluate(teamMode.page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '1';
      document.getElementById('speed').value = '1650';
      if (typeof window.setDraftSpeed === 'function') window.setDraftSpeed('1650');
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(teamMode.page, 'window.__draftDebug && window.__draftDebug().cur');
    await evaluate(teamMode.page, 'window.simRound()');
    await waitFor(teamMode.page, `(() => {
      const dbg = window.__draftDebug && window.__draftDebug();
      if (!dbg) return false;
      if (dbg.done) return true;
      return dbg.cur && dbg.userTeams && dbg.userTeams.includes(dbg.cur.team);
    })()`);
    const teamSnap = await evaluate(teamMode.page, `(() => {
      const dbg = window.__draftDebug();
      return { done: dbg.done, cur: dbg.cur, log: (dbg.log || []).length, userTeams: dbg.userTeams };
    })()`);
    assert(teamSnap.done || (teamSnap.cur && teamSnap.userTeams.includes(teamSnap.cur.team)), 'Team-mode Sim Round should stop on the user clock or finish the round: ' + JSON.stringify(teamSnap));
    await evaluate(teamMode.page, `new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        const dbg = window.__draftDebug && window.__draftDebug();
        if (dbg && dbg.done) { resolve(true); return; }
        if (dbg && dbg.cur && (dbg.userTeams || []).includes(dbg.cur.team)) {
          const btn = document.querySelector('#boardCards .draftbtn, #board button.draftbtn, .bestcard .draftbtn');
          if (btn) btn.click();
        } else if (typeof window.simRound === 'function') {
          window.simRound();
        }
        if (Date.now() - start > 25000) reject(new Error('timed out finishing team-mode Round 1'));
        else setTimeout(tick, 30);
      };
      tick();
    })`);
    const teamGrades = await evaluate(teamMode.page, `(() => {
      const recap = document.getElementById('draftComplete');
      const gradeCard = document.querySelector('#draftComplete .dcgrade');
      return {
        done: !!(window.__draftDebug && window.__draftDebug().done),
        recapText: recap ? recap.innerText : '',
        gradeVisible: !!(gradeCard && !gradeCard.hidden && getComputedStyle(gradeCard).display !== 'none'),
        grade: document.getElementById('dcGrade') ? document.getElementById('dcGrade').textContent : ''
      };
    })()`);
    assert(teamGrades.done && teamGrades.gradeVisible && /^[ABCDF]/.test(teamGrades.grade || ''), 'Single-team recap should still show grades: ' + JSON.stringify(teamGrades));
    assert(/CLASS GRADE/.test(teamGrades.recapText || '') && /Pick-by-Pick Grades/.test(teamGrades.recapText || ''), 'Single-team recap should keep class and pick grades');
    await closePage(launched.debugPort, teamMode.page, teamMode.target);

    const mid = await openPage(launched.debugPort, origin + '/?from=howboutwow');
    await setViewport(mid.page, 390, 844, true);
    await waitForSetup(mid.page);
    await evaluate(mid.page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '7';
      document.getElementById('speed').value = '0';
      if (typeof window.setDraftSpeed === 'function') window.setDraftSpeed('0');
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(mid.page, 'document.body.classList.contains("phone-draft")');
    await evaluate(mid.page, `new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        const dbg = window.__draftDebug && window.__draftDebug();
        if (dbg && (dbg.log || []).length >= 40) {
          if (!dbg.paused && typeof togglePause === 'function') togglePause();
          resolve(true);
          return;
        }
        if (dbg && dbg.done) {
          reject(new Error('draft finished before pick 40'));
          return;
        }
        if (dbg && dbg.cur && (dbg.userTeams || []).includes(dbg.cur.team) && dbg.cur.o < 40) {
          const btn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === 'Draft' && b.getBoundingClientRect().width > 0);
          if (btn) btn.click();
        }
        if (Date.now() - start > 30000) reject(new Error('timed out waiting for pick 40'));
        else setTimeout(tick, 20);
      };
      tick();
    })`);
    const midSnap = await evaluate(mid.page, `(() => {
      const dbg = window.__draftDebug();
      const liveBar = document.getElementById('round1ExportBar');
      const livePng = document.getElementById('liveRound1PngBtn');
      const giant = [...document.querySelectorAll('button')].filter(btn => {
        const text = (btn.textContent || '').trim();
        if (text !== 'Download Round 1 (PNG)' && text !== 'Copy Round 1 Text') return false;
        const r = btn.getBoundingClientRect();
        const st = getComputedStyle(btn);
        return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden' && !btn.closest('#phoneMenu') && !btn.closest('#draftComplete') && !btn.closest('#recapModal');
      }).map(btn => btn.id || btn.textContent);
      const pause = document.getElementById('phonePause');
      const restart = document.getElementById('phoneHeaderRestart');
      return {
        log: (dbg.log || []).length,
        done: !!dbg.done,
        liveBar: !!liveBar,
        livePng: !!livePng,
        giant,
        pauseTop: pause ? pause.getBoundingClientRect().top : null,
        restartVisible: !!(restart && restart.getBoundingClientRect().width > 0),
      };
    })()`);
    assert(!midSnap.done && midSnap.log >= 40, 'Mid-draft check should still be live around pick 40: ' + JSON.stringify(midSnap));
    assert(!midSnap.liveBar && !midSnap.livePng, 'Live Round 1 export bar should be gone from the draft room');
    assert(midSnap.giant.length === 0, 'Giant Round 1 export buttons should not sit on the active draft room: ' + midSnap.giant.join(','));
    assert(midSnap.restartVisible, 'Restart must stay visible mid-draft');
    await closePage(launched.debugPort, mid.page, mid.target);

    console.log('check-sim-round1-browser: ok');
  } finally {
    launched.chrome.kill();
    server.close();
  }
}

main().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
