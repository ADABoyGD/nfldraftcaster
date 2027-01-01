#!/usr/bin/env node
// Headless Chrome checks that mobile Back returns draft-room tabs to Available.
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
  '.txt': 'text/plain; charset=utf-8',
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

async function waitFor(page, expression, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await evaluate(page, expression);
      if (value) return value;
    } catch (err) {
      if (!/navigated or closed|Cannot find context/i.test(String(err && err.message || err))) throw err;
    }
    await sleep(120);
  }
  throw new Error('Timed out waiting for: ' + expression);
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function waitForApp(page) {
  await waitFor(page, 'typeof D !== "undefined" && D && document.getElementById("start") && document.getElementById("start").textContent === "Start Draft"');
}

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function startDraft(page) {
  await evaluate(page, `(() => {
    localStorage.clear();
    sessionStorage.clear();
    const team = document.getElementById('team');
    team.value = 'DAL';
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = '1';
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    document.getElementById('startSettings').click();
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
  await evaluate(page, `(() => {
    const s = window.__draftDebug();
    if (s && !s.paused && !s.done) {
      const pause = document.getElementById('phonePause') || document.getElementById('pause');
      if (pause) pause.click();
    }
    return true;
  })()`);
}

async function roomState(page) {
  return evaluate(page, `(() => ({
    href: location.href,
    path: location.pathname,
    started: document.body.classList.contains('draft-started'),
    phone: document.body.classList.contains('phone-draft'),
    tab: document.body.dataset.phoneTab || '',
    menu: document.body.classList.contains('phone-menu'),
    boardOpen: document.body.classList.contains('board-open'),
    newsOpen: document.body.classList.contains('news-open'),
    roomOpen: !!(document.getElementById('v2') && !document.getElementById('v2').classList.contains('roomhidden')),
    cardOpen: !!(document.getElementById('card') && document.getElementById('card').open),
    guard: !!(history.state && history.state.dcPhoneDraft),
    idx: window.__draftDebug && window.__draftDebug() ? window.__draftDebug().idx : null,
  }))()`);
}

async function clickTab(page, tab) {
  await evaluate(page, `document.querySelector('#phoneTabs [data-phone-tab="${tab}"]').click()`);
  await waitFor(page, `document.body.dataset.phoneTab === ${JSON.stringify(tab)}`);
  await sleep(80);
}

async function goBack(page) {
  await evaluate(page, 'history.back()');
  await sleep(180);
}

async function assertInRoom(page, tab, label) {
  const state = await roomState(page);
  assert(state.started && state.phone, `${label}: should stay in the phone draft room: ` + JSON.stringify(state));
  assert(state.tab === tab, `${label}: expected ${tab} tab, got ` + JSON.stringify(state));
  assert(state.path === '/' || state.path === '/index.html', `${label}: should stay on the simulator page: ` + state.href);
  return state;
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9740 + Math.floor(Math.random() * 200);
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=/tmp/nfldc-phone-back-chrome-${process.pid}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const errors = [];
  try {
    const version = await waitForCdp(debugPort);
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;
    const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/about/')}`, { method: 'PUT' }).then(r => r.json());
    const page = cdp(target.webSocketDebuggerUrl);
    await page.ready;
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await setViewport(page, 390, 720, true);
    await page.send('Page.navigate', { url: origin + '/about/' });
    await waitFor(page, 'document.body && document.body.innerText.includes("About")');
    await page.send('Page.navigate', { url: origin + '/' });
    await waitForApp(page);
    await startDraft(page);
    await waitFor(page, 'document.body.classList.contains("phone-draft") && document.body.dataset.phoneTab === "available"');

    let state = await roomState(page);
    assert(!state.guard, 'Available should not arm a Back guard: ' + JSON.stringify(state));

    for (const tab of ['trades', 'board', 'picks']) {
      await clickTab(page, tab);
      state = await roomState(page);
      assert(state.guard, `${tab} should arm a Back guard: ` + JSON.stringify(state));
      await goBack(page);
      await waitFor(page, 'document.body.classList.contains("phone-draft") && document.body.dataset.phoneTab === "available"');
      await assertInRoom(page, 'available', `Back from ${tab}`);
    }

    await clickTab(page, 'trades');
    await clickTab(page, 'board');
    await clickTab(page, 'picks');
    await goBack(page);
    await waitFor(page, 'document.body.dataset.phoneTab === "available"');
    await assertInRoom(page, 'available', 'Back after switching non-Available tabs');
    state = await roomState(page);
    assert(!state.guard, 'returning to Available should clear the Back guard: ' + JSON.stringify(state));

    await clickTab(page, 'trades');
    await evaluate(page, 'document.querySelector(\'#phoneTabs [data-phone-tab="available"]\').click()');
    await waitFor(page, 'document.body.dataset.phoneTab === "available"');
    await sleep(180);
    await assertInRoom(page, 'available', 'tapping Available from Trades');
    state = await roomState(page);
    assert(!state.guard, 'tapping Available should consume the Back guard: ' + JSON.stringify(state));

    await evaluate(page, 'document.getElementById("phoneMenuBtn").click()');
    await waitFor(page, 'document.body.classList.contains("phone-menu")');
    await goBack(page);
    await waitFor(page, '!document.body.classList.contains("phone-menu") && document.body.classList.contains("phone-draft")');
    await assertInRoom(page, 'available', 'Back from draft menu');

    await evaluate(page, `(() => {
      document.getElementById('phoneMenuBtn').click();
      document.getElementById('phoneTradeRoomBtn').click();
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("v2") && !document.getElementById("v2").classList.contains("roomhidden")');
    await goBack(page);
    await waitFor(page, 'document.getElementById("v2").classList.contains("roomhidden") && document.body.classList.contains("phone-draft")');
    await assertInRoom(page, 'available', 'Back from Trade Room');

    await evaluate(page, `(() => {
      const card = document.querySelector('#boardCards .bestcard[data-rank], #board tr[data-rank], .bestcard[data-rank]');
      if (card) card.click();
      else if (typeof window.card === 'function') window.card(1);
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("card") && document.getElementById("card").open');
    await goBack(page);
    await waitFor(page, '!document.getElementById("card").open && document.body.classList.contains("phone-draft")');
    await assertInRoom(page, 'available', 'Back from player card');

    await clickTab(page, 'trades');
    await evaluate(page, `(() => {
      document.getElementById('phoneMenuBtn').click();
      document.getElementById('phoneBigBoardBtn').click();
      return true;
    })()`);
    await waitFor(page, 'document.body.classList.contains("board-open")');
    await goBack(page);
    await waitFor(page, '!document.body.classList.contains("board-open") && document.body.classList.contains("phone-draft")');
    state = await roomState(page);
    assert(state.started && state.phone, 'Back from in-draft Big Board should stay in the draft room: ' + JSON.stringify(state));

    await evaluate(page, 'window.setPhoneTab && window.setPhoneTab("available")');
    await waitFor(page, 'document.body.dataset.phoneTab === "available" && !document.body.classList.contains("board-open")');
    await sleep(180);

    await evaluate(page, 'window.__beforeReload = 1');
    await clickTab(page, 'trades');
    const beforeReload = await roomState(page);
    await page.send('Page.reload');
    await sleep(200);
    await waitForApp(page);
    await waitFor(page, '!window.__beforeReload && window.__draftDebug && window.__draftDebug() && document.body.classList.contains("phone-draft")');
    state = await roomState(page);
    assert(state.started && state.phone, 'reload should restore the draft room: ' + JSON.stringify(state));
    assert(state.idx === beforeReload.idx, 'reload should keep the same pick index');
    await evaluate(page, 'window.setPhoneTab && window.setPhoneTab("available")');
    await waitFor(page, 'document.body.dataset.phoneTab === "available"');
    await sleep(180);

    await goBack(page);
    await waitFor(page, 'location.pathname === "/about/" || location.pathname === "/about"');
    const left = await evaluate(page, 'location.pathname');
    assert(left === '/about/' || left === '/about', 'Back from Available should leave the draft room normally, got ' + left);

    await setViewport(page, 1280, 800, false);
    await page.send('Page.navigate', { url: origin + '/' });
    await waitForApp(page);
    await startDraft(page);
    await evaluate(page, `document.querySelector('.dc-toptabs button[data-dc-tab="board"]').click()`);
    await sleep(150);
    const desktop = await evaluate(page, `(() => ({
      started: document.body.classList.contains('draft-started'),
      phone: document.body.classList.contains('phone-draft'),
      guard: !!(history.state && history.state.dcPhoneDraft),
      boardOpen: document.body.classList.contains('board-open'),
    }))()`);
    assert(desktop.started && !desktop.phone, 'desktop draft should stay on the desktop layout: ' + JSON.stringify(desktop));
    assert(!desktop.guard, 'desktop tab switching should not arm the phone Back guard: ' + JSON.stringify(desktop));
    await evaluate(page, `document.querySelector('.dc-toptabs button[data-dc-tab="sim"]').click()`);
    await sleep(80);
    const desktopSim = await evaluate(page, 'document.body.classList.contains("draft-started") && !!window.__draftDebug()');
    assert(desktopSim, 'desktop Simulator tab should keep the live draft');

    page.close();
    browser.close();
    console.log('ok    phone-back: mobile Back returns draft-room tabs to Available and leaves normally from Available');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR phone-back:', e);
    process.exit(1);
  }
}

main();
