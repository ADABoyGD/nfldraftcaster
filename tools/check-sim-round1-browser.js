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
    return {
      id,
      text: el.textContent,
      ok: r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1 && r.left >= -1
        && tr.width > 0 && tr.left >= r.left - 1.5 && tr.right <= r.right + 1.5
        && (st.justifyContent === 'center' || st.textAlign === 'center'),
      left: r.left, right: r.right, textLeft: tr.left, textRight: tr.right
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
    await closePage(launched.debugPort, setup.page, setup.target);

    for (const spec of [
      { url: origin + '/', w: 360, h: 800, name: 'direct-360' },
      { url: origin + '/', w: 390, h: 844, name: 'direct-390' },
      { url: origin + '/?from=howboutwow', w: 360, h: 800, name: 'hbw-360' },
      { url: origin + '/?from=howboutwow', w: 390, h: 844, name: 'hbw-390' },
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
    const png = await evaluate(sim.page, `(async () => {
      const canvas = await window.drawRound1Card(document.getElementById('round1Canvas'));
      return { w: canvas.width, h: canvas.height, picks: window.__round1Png && window.__round1Png.picks, data: canvas.toDataURL('image/png').slice(0, 22) };
    })()`);
    assert(png.w === 1600 && png.h === 2240 && png.picks === 32, 'Round 1 PNG should render all 32 picks: ' + JSON.stringify(png));
    assert(png.data.startsWith('data:image/png'), 'Round 1 export should produce a PNG');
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
