#!/usr/bin/env node
// Headless Chrome checks for remaining 2027 picks in short mocks.
const { spawn } = require('child_process');
const { existsSync, mkdirSync, writeFileSync } = require('fs');
const { createServer } = require('http');
const { readFile } = require('fs/promises');
const { extname, join, normalize } = require('path');

const root = join(__dirname, '..');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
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
  let lastErr;
  for (let i = 0; i < 8; i++) {
    try {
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
    } catch (err) {
      lastErr = err;
      if (!/navigated or closed|Cannot find context/i.test(String(err && err.message || err))) throw err;
      await sleep(120);
    }
  }
  throw lastErr;
}

async function waitFor(page, expression, timeoutMs = 15000) {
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

async function debug(page) {
  return evaluate(page, 'window.__draftDebug && window.__draftDebug()');
}

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function screenshot(page, name) {
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-remaining-picks-shots';
  mkdirSync(dir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  return path;
}

async function startDraft(page, team, rounds) {
  await evaluate(page, `(() => {
    localStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = ${JSON.stringify(String(rounds))};
    document.getElementById('rounds').dispatchEvent(new Event('change'));
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    if (document.getElementById('chaos')) document.getElementById('chaos').value = '0';
    document.getElementById('startSettings').click();
    const s = window.__dcGetState && window.__dcGetState();
    if (s) {
      s.paused = true;
      if (typeof stopDraftTimers === 'function') stopDraftTimers();
      if (typeof syncPauseBtn === 'function') syncPauseBtn();
    }
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
}

async function pauseIfLive(page) {
  await evaluate(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (s && !s.paused && !s.done) document.getElementById('pause').click();
    const live = window.__dcGetState && window.__dcGetState();
    if (live) {
      live.paused = true;
      if (typeof stopDraftTimers === 'function') stopDraftTimers();
      if (typeof syncPauseBtn === 'function') syncPauseBtn();
    }
    return true;
  })()`);
}

async function waitUntilClockOrDone(page) {
  await waitFor(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (!s) return false;
    if (s.done) return true;
    return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
  })()`, 25000);
}

async function draftBest(page) {
  await evaluate(page, `(() => {
    const btn = document.querySelector('#board button[onclick^="draft("], .bestcard .draftbtn');
    if (!btn) throw new Error('no draft button');
    btn.click();
    return true;
  })()`);
}

async function finishFast(page) {
  for (let i = 0; i < 90; i++) {
    const s = await debug(page);
    if (s.done) return s;
    if (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)) await draftBest(page);
    else await evaluate(page, 'typeof run === "function" && run(true)');
    await sleep(40);
  }
  throw new Error('draft did not finish');
}

function remainingOrderOk(text) {
  const i17 = text.indexOf('#17');
  const i45 = text.indexOf('#45');
  const i122 = text.indexOf('#122');
  const i241 = text.indexOf('#241');
  const i2028 = text.indexOf('2028 R1');
  return i17 >= 0 && i45 > i17 && i122 > i45 && i241 > i122 && i2028 > i241;
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9833 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-remaining-picks-chrome-${process.pid}`;
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const errors = [];
  try {
    const version = await waitForCdp(debugPort);
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;
    const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/')}`, { method: 'PUT' }).then(r => r.json());
    const page = cdp(target.webSocketDebuggerUrl);
    await page.ready;
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await setViewport(page, 1280, 800, false);
    await page.send('Page.navigate', { url: origin + '/' });
    await waitFor(page, 'document.getElementById("start") && document.getElementById("start").textContent === "Start Draft" && typeof renderRemaining === "function"');
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e)));');

    await startDraft(page, 'DAL', 2);
    await pauseIfLive(page);
    await waitFor(page, 'document.getElementById("remaining") && /#17/.test(document.getElementById("remaining").innerText)');

    let state = await debug(page);
    assert(state && state.rounds === 2, '2-round Cowboys mock should stay on 2 rounds: ' + JSON.stringify(state && { rounds: state.rounds, picks: (state.picks || []).length }));
    assert((state.picks || []).every(p => p.r <= 2), 'live draft order should stop after Round 2');
    assert((state.picks || []).length === 64, '2-round mock should keep 64 live picks: ' + (state.picks || []).length);

    const remaining = await evaluate(page, 'document.getElementById("remaining").innerText');
    assert(/#17 \(via GB\)/.test(remaining), 'remaining picks should show #17 (via GB): ' + remaining);
    assert(/#45/.test(remaining), 'remaining picks should show #45: ' + remaining);
    assert(/#122 \(via PIT\)/.test(remaining), 'remaining picks should show #122 (via PIT): ' + remaining);
    assert(/#241 \(via NE\)/.test(remaining), 'remaining picks should show #241 (via NE): ' + remaining);
    assert(remainingOrderOk(remaining), '2027 remaining picks should appear in order ahead of 2028 picks: ' + remaining);

    const haulShot = await evaluate(page, `(() => {
      const panel = document.querySelector('.haulpanel');
      if (panel) panel.scrollIntoView({ block: 'nearest' });
      return true;
    })()`);
    assert(haulShot, 'YOUR HAUL should be on screen for the remaining-picks screenshot');
    await screenshot(page, 'remaining-picks-2-round-cowboys.png');
    await evaluate(page, `(() => {
      const rem = document.getElementById('remaining');
      if (rem) rem.scrollLeft = rem.scrollWidth;
      return rem ? rem.scrollLeft : 0;
    })()`);
    await screenshot(page, 'remaining-picks-2-round-cowboys-2028.png');
    await evaluate(page, `(() => {
      const rem = document.getElementById('remaining');
      if (rem) rem.scrollLeft = 0;
      return true;
    })()`);

    const tradeUi = await evaluate(page, `(() => {
      if (typeof renderTradeRoom === 'function') renderTradeRoom();
      const give = document.getElementById('tradeRoomGive') && document.getElementById('tradeRoomGive').innerText;
      const laterChip = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"][data-id="122"]');
      const seventh = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"][data-id="241"]');
      const userPicks = remainingUserPicks().map(p => p.o);
      return { give, laterChip: !!laterChip, seventh: !!seventh, userPicks };
    })()`);
    assert(tradeUi.laterChip && tradeUi.seventh, 'Trade Room should list later-round 2027 picks in a 2-round mock: ' + JSON.stringify(tradeUi));
    assert(tradeUi.userPicks.includes(122) && tradeUi.userPicks.includes(241), 'remaining user capital should include later-round 2027 picks: ' + JSON.stringify(tradeUi.userPicks));

    const tradeUpUi = await evaluate(page, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      const nextCpu = (s.picks || []).slice(s.idx || 0).find(p => p.team !== 'DAL') || (s.picks || []).find(p => p.team !== 'DAL');
      if (!nextCpu) return { givePicks: [], reason: 'no CPU pick' };
      const starter = typeof buildStarterTradeUp === 'function' ? buildStarterTradeUp(nextCpu) : { getPicks: [nextCpu.o], givePicks: [], giveFutures: [], giveVets: [] };
      fillTradeUpLists(starter, nextCpu);
      const givePicks = [...document.querySelectorAll('#tradeUpGive input[data-pick]')].map(inp => +inp.dataset.pick);
      return { givePicks, target: nextCpu.o, userPicks: remainingUserPicks().map(p => p.o) };
    })()`);
    assert(tradeUpUi.givePicks.includes(122) && tradeUpUi.givePicks.includes(241), 'Trade-Up Builder should list later-round 2027 picks: ' + JSON.stringify(tradeUpUi));

    const traded = await evaluate(page, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      const pitPick = remainingCurrentPicks('PIT')[0];
      if (!pitPick) return { ok: false, reason: 'no remaining PIT pick' };
      const ok = executeRoomTrade({
        from: 'PIT',
        givePicks: [122],
        giveFutures: [],
        giveVets: [],
        getPicks: [pitPick.o],
        getFutures: [],
        getVets: []
      });
      return { ok, pitPick: pitPick.o, remaining: document.getElementById('remaining').innerText, offOwner: s.offOwner || {} };
    })()`);
    assert(traded && traded.ok, 'trading away a later-round 2027 pick should succeed: ' + JSON.stringify(traded));
    assert(!/#122/.test(traded.remaining), 'Remaining Picks should drop a traded later-round 2027 pick: ' + traded.remaining);
    assert(/#241 \(via NE\)/.test(traded.remaining) && /2028 R1/.test(traded.remaining), 'Remaining Picks should keep unused later-round 2027 picks ahead of 2028: ' + traded.remaining);
    assert(traded.offOwner && traded.offOwner[122] === 'PIT', 'later-round ownership should move with the trade: ' + JSON.stringify(traded.offOwner));

    const afterTradeUi = await evaluate(page, `(() => {
      if (typeof renderTradeRoom === 'function') renderTradeRoom();
      const laterChip = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"][data-id="122"]');
      const seventh = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"][data-id="241"]');
      return { laterChip: !!laterChip, seventh: !!seventh, remaining: document.getElementById('remaining').innerText };
    })()`);
    assert(!afterTradeUi.laterChip && afterTradeUi.seventh, 'Trade Room should drop the traded later-round pick and keep the unused one: ' + JSON.stringify(afterTradeUi));

    await evaluate(page, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      if (s) {
        s.paused = false;
        if (typeof syncPauseBtn === 'function') syncPauseBtn();
      }
      if (typeof run === 'function') run(true);
      return true;
    })()`);
    const finished = await finishFast(page);
    assert(finished.done && finished.rounds === 2, '2-round mock should still end after Round 2: ' + JSON.stringify({ done: finished.done, rounds: finished.rounds, picks: (finished.picks || []).length }));
    assert((finished.picks || []).length === 64, 'finished 2-round mock should still have 64 live picks');
    const afterDone = await evaluate(page, 'document.getElementById("remaining").innerText');
    assert(!/#122/.test(afterDone), 'completed short mock should keep the traded later-round pick gone: ' + afterDone);
    assert(/#241 \(via NE\)/.test(afterDone) && /2028 R/.test(afterDone), 'completed short mock should still list unused later-round 2027 picks ahead of 2028: ' + afterDone);

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    const real = (cons || []).filter(x => !/favicon|Download the React DevTools/i.test(x));
    assert(!real.length, 'console errors: ' + real.join(' | '));

    page.close();
    browser.close();
    console.log('ok    remaining picks browser: 2-round Cowboys lists all 2027 picks, trades later rounds, ends after Round 2');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR remaining picks:', e);
    process.exit(1);
  }
}

main();
