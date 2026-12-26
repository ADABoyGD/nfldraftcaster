#!/usr/bin/env node
// Headless Chrome checks that draft persistence restores only on reload.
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

async function debug(page) {
  return evaluate(page, 'window.__draftDebug && window.__draftDebug()');
}

async function waitForApp(page) {
  await waitFor(page, 'typeof D !== "undefined" && D && document.getElementById("start") && document.getElementById("start").textContent === "Start Draft"');
}

async function startDraft(page) {
  await evaluate(page, `(() => {
    localStorage.clear();
    sessionStorage.clear();
    const team = document.getElementById('team');
    team.value = 'DAL';
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = '7';
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    document.getElementById('startSettings').click();
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
}

async function waitUntilClock(page) {
  await waitFor(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (!s) return false;
    if (s.done) return true;
    return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
  })()`, 25000);
}

async function pauseDraft(page) {
  await evaluate(page, `(() => {
    const s = window.__draftDebug();
    if (s && !s.paused && !s.done) document.getElementById('pause').click();
    return true;
  })()`);
}

async function draftBest(page) {
  await evaluate(page, `(() => {
    const btn = document.querySelector('#board button[onclick^="draft("], .bestcard .draftbtn');
    if (!btn) throw new Error('no draft button');
    btn.click();
    return true;
  })()`);
}

async function snapshot(page) {
  return evaluate(page, `(() => {
    const s = window.__draftDebug();
    return {
      idx: s && s.idx,
      haul: s ? s.haul.map(x => x.name) : [],
      userTrades: s ? s.userTrades.slice() : [],
      undo: s ? s.undo : 0,
      savedUndo: (() => {
        try { return JSON.parse(sessionStorage.getItem('nfldraftcasterUndo') || 'null'); }
        catch (e) { return null; }
      })(),
      pick: s && s.cur && s.cur.o,
      started: document.body.classList.contains('draft-started'),
      setupVisible: !document.getElementById('settingsSheet').classList.contains('roomhidden'),
      navType: (performance.getEntriesByType('navigation')[0] || {}).type || null,
      sessionDraft: sessionStorage.getItem('nfldraftcasterDraft'),
      sessionUndo: sessionStorage.getItem('nfldraftcasterUndo'),
      localDraft: localStorage.getItem('nfldraftcasterDraft'),
      localUndo: localStorage.getItem('nfldraftcasterUndo'),
      teamPref: localStorage.getItem('nfldraftcasterTeam'),
    };
  })()`);
}

async function makeTrade(page) {
  await pauseDraft(page);
  const offered = await evaluate(page, `(() => {
    const s = window.__draftDebug();
    if (s && Array.isArray(window.__dcGetState && window.__dcGetState().offers) && window.__dcGetState().offers.length) {
      acceptOffer(0);
      return { via: 'offer', trades: window.__draftDebug().userTrades.length };
    }
    return { via: 'none', trades: 0 };
  })()`);
  if (offered.trades >= 1) return offered;

  await evaluate(page, `(() => {
    const panel = document.getElementById('v2');
    if (!panel || panel.classList.contains('roomhidden') || panel.dataset.room !== 'trade') {
      document.getElementById('tradeRoomBtn').click();
    }
    if (typeof renderTradeRoom === 'function') renderTradeRoom();
    return true;
  })()`);
  await waitFor(page, 'document.querySelector("#tradeRoom .tradechip, #tradeRoom .tradepartner")');
  const built = await evaluate(page, `(() => {
    if (typeof renderTradeRoom === 'function') renderTradeRoom();
    const s = window.__dcGetState();
    const clock = s.picks[s.idx];
    const partners = [...document.querySelectorAll('#tradeRoom [data-partner]')].map(b => b.dataset.partner);
    for (const partner of partners) {
      const btn = document.querySelector('#tradeRoom [data-partner="' + partner + '"]');
      if (btn) btn.click();
      const giveChips = [...document.querySelectorAll('#tradeRoomGive .tradechip')];
      const getChips = [...document.querySelectorAll('#tradeRoomGet .tradechip')];
      giveChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      getChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      const givePick = giveChips.find(ch => ch.dataset.kind === 'pick' && clock && +ch.dataset.id === clock.o)
        || giveChips.find(ch => ch.dataset.kind === 'pick');
      if (givePick) givePick.click();
      const getPicks = getChips.filter(ch => ch.dataset.kind === 'pick');
      for (const chip of getPicks) {
        if (chip.getAttribute('aria-pressed') !== 'true') chip.click();
        const deal = readTradeRoomDeal();
        const will = roomTradeWillingness(deal);
        if (will.band === 'accept' && deal.getPicks.length && dealHasGive(deal)) {
          proposeTradeRoom();
          return { via: 'room', partner, ok: true };
        }
      }
    }
    return { via: 'room', ok: false };
  })()`);
  await waitFor(page, 'window.__draftDebug() && (window.__draftDebug().userTrades || []).length >= 1');
  return built;
}

async function assertSetup(page, label) {
  const snap = await snapshot(page);
  assert(!snap.started, label + ' should leave Setup, got draft-started');
  assert(snap.setupVisible, label + ' should show the Setup sheet');
  assert(!snap.sessionDraft && !snap.sessionUndo, label + ' should clear session draft keys: ' + JSON.stringify(snap));
  assert(!snap.localDraft && !snap.localUndo, label + ' should not keep legacy localStorage draft keys: ' + JSON.stringify(snap));
  const live = await debug(page);
  assert(!live, label + ' should have no live draft state');
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  if (!html.includes('function ssGet(') || !html.includes('function isReloadNavigation(')) {
    throw new Error('index.html is missing sessionStorage helpers or isReloadNavigation');
  }
  if (!html.includes("ssSet(DRAFT_SAVE_KEY") || !html.includes("ssSet(UNDO_SAVE_KEY")) {
    throw new Error('draft and undo saves should use sessionStorage');
  }

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9633 + Math.floor(Math.random() * 200);
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=/tmp/nfldc-persist-chrome-${process.pid}`,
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
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.send('Page.navigate', { url: origin + '/' });
    await waitForApp(page);

    await evaluate(page, `(() => {
      localStorage.setItem('nfldraftcasterDraft', '{"legacy":true}');
      localStorage.setItem('nfldraftcasterUndo', '{"legacy":true}');
      localStorage.setItem('nfldraftcasterTeam', 'DAL');
      localStorage.setItem('nfldraftcasterAutoShowOffers', 'off');
      return true;
    })()`);
    await page.send('Page.reload');
    await sleep(200);
    await waitForApp(page);
    const purged = await snapshot(page);
    assert(!purged.localDraft && !purged.localUndo, 'startup should purge legacy localStorage draft keys');
    assert(purged.teamPref === 'DAL', 'favorite team preference should stay in localStorage');
    const autoPref = await evaluate(page, 'localStorage.getItem("nfldraftcasterAutoShowOffers")');
    assert(autoPref === 'off', 'auto-show offers preference should stay in localStorage');

    await startDraft(page);
    await waitUntilClock(page);
    await pauseDraft(page);
    await draftBest(page);
    await waitUntilClock(page);
    await pauseDraft(page);
    const trade = await makeTrade(page);
    assert((await debug(page)).userTrades.length >= 1, 'should complete a trade before reload: ' + JSON.stringify(trade));

    await evaluate(page, `document.querySelector('.dc-toptabs button[data-dc-tab="board"]').click()`);
    await sleep(150);
    const afterBoard = await debug(page);
    assert(afterBoard && afterBoard.haul.length >= 1, 'in-page Big Board tab should keep the live draft');
    await evaluate(page, `document.querySelector('.dc-toptabs button[data-dc-tab="sim"]').click()`);

    const beforeReload = await snapshot(page);
    assert(beforeReload.started && beforeReload.haul.length >= 1, 'draft should be in progress before reload');
    assert(beforeReload.undo >= 1, 'undo stack should have entries before reload');
    assert(beforeReload.sessionDraft && beforeReload.sessionUndo, 'mid-draft state should live in sessionStorage');
    assert(beforeReload.savedUndo && Array.isArray(beforeReload.savedUndo.stack) && beforeReload.savedUndo.stack.length >= 1, 'sessionStorage should hold the undo stack');
    assert(!beforeReload.localDraft && !beforeReload.localUndo, 'mid-draft state should not write localStorage draft keys');

    await evaluate(page, 'window.__beforeReload = 1');
    await page.send('Page.reload');
    await sleep(200);
    await waitFor(page, '!window.__beforeReload && window.__draftDebug && window.__draftDebug()');
    const afterReload = await snapshot(page);
    assert(afterReload.navType === 'reload', 'Page.reload should report navigation type reload, got ' + afterReload.navType);
    assert(afterReload.idx === beforeReload.idx, 'reload should restore the same pick index');
    assert(JSON.stringify(afterReload.haul) === JSON.stringify(beforeReload.haul), 'reload should restore the same haul');
    assert(JSON.stringify(afterReload.userTrades) === JSON.stringify(beforeReload.userTrades), 'reload should restore trades');
    assert(afterReload.undo === beforeReload.savedUndo.stack.length, 'reload should restore the persisted undo stack: ' + JSON.stringify({ before: beforeReload.undo, saved: beforeReload.savedUndo.stack.length, after: afterReload.undo }));
    assert(afterReload.savedUndo && afterReload.savedUndo.stack.length === beforeReload.savedUndo.stack.length, 'reload should keep the same persisted undo stack');
    assert(afterReload.pick === beforeReload.pick, 'reload should restore the same clock pick');

    await page.send('Page.navigate', { url: origin + '/news/' });
    await waitFor(page, 'document.body && document.body.classList.contains("news-page") || document.getElementById("newsCentral")');
    await page.send('Page.navigate', { url: origin + '/' });
    await waitForApp(page);
    const afterNews = await snapshot(page);
    assert(afterNews.navType !== 'reload', 'returning from /news/ should not be a reload, got ' + afterNews.navType);
    await assertSetup(page, 'returning from /news/');

    await startDraft(page);
    await waitUntilClock(page);
    await pauseDraft(page);
    await draftBest(page);
    const beforeFresh = await snapshot(page);
    assert(beforeFresh.started, 'second draft should start before opening a fresh page');
    const freshTarget = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/')}`, { method: 'PUT' }).then(r => r.json());
    const fresh = cdp(freshTarget.webSocketDebuggerUrl);
    await fresh.ready;
    await fresh.send('Runtime.enable');
    await fresh.send('Page.enable');
    await waitForApp(fresh);
    await assertSetup(fresh, 'opening / in a fresh page');
    fresh.close();

    page.close();
    browser.close();
    console.log('ok    persist: reload restores mid-draft state, leaving / starts Setup');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR persist:', e);
    process.exit(1);
  }
}

main();
