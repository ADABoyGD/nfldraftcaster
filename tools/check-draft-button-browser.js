#!/usr/bin/env node
// Headless Chrome checks that Draft stays responsive across rapid picks, pause, undo, trades, and reload.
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

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
  await page.send('Emulation.setTouchEmulationEnabled', {
    enabled: !!mobile, maxTouchPoints: mobile ? 5 : 1,
  });
}

async function boxCenter(page, selector) {
  return evaluate(page, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return { x, y, w: r.width, h: r.height, visible: r.width > 0 && r.height > 0, hit: !!(top && (top === el || el.contains(top))) };
  })()`);
}

async function tapPoint(page, x, y, mobile) {
  if (mobile) {
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await sleep(35);
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
}

async function screenshot(page, name) {
  try {
    mkdirSync('/opt/cursor/artifacts', { recursive: true });
    const shot = await page.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync('/opt/cursor/artifacts/' + name, Buffer.from(shot.data, 'base64'));
  } catch {}
}

async function startDraft(page, mobile) {
  await evaluate(page, `(() => {
    localStorage.clear();
    const team = document.getElementById('team');
    team.value = 'MIA';
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = '7';
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    const start = ${mobile ? 'document.getElementById("startSettings")' : 'document.getElementById("start") || document.getElementById("startSettings")'};
    start.click();
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
}

async function waitUntilClock(page) {
  await waitFor(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (!s) return false;
    if (s.paused && typeof togglePause === 'function') togglePause();
    if (s.done) return true;
    return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
  })()`, 40000);
  await sleep(40);
}

async function clickDraft(page) {
  return evaluate(page, `(() => {
    const before = window.__draftDebug();
    const btn = document.querySelector('#boardCards .draftbtn, #board button[data-draft-rank], #board button[onclick^="draft("]');
    if (!btn) return { ok: false, reason: 'no draft button', pick: before && before.cur, paused: before && before.paused };
    btn.click();
    const after = window.__draftDebug();
    return { ok: after.haul.length === before.haul.length + 1, haul: after.haul.length, pick: after.cur };
  })()`);
}

async function undoBackToUserPick(page) {
  for (let i = 0; i < 160; i++) {
    const snap = await debug(page);
    if (snap.cur && (snap.userTeams || [snap.team]).includes(snap.cur.team) && snap.paused) return snap;
    const undone = await evaluate(page, 'undoLastAction()');
    if (!undone) throw new Error('undoLastAction returned false at step ' + i);
  }
  const last = await debug(page);
  throw new Error('could not undo back to a user pick at #' + (last.cur && last.cur.o));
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

  const debugPort = 9533 + Math.floor(Math.random() * 200);
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=/tmp/nfldc-draftbtn-chrome-${process.pid}`,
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
    await page.send('Page.navigate', { url: origin + '/?from=direct' });
    await waitFor(page, 'typeof D !== "undefined" && D && document.getElementById("start") && document.getElementById("start").textContent === "Start Draft"');
    await evaluate(page, `(() => {
      localStorage.clear();
      const team = document.getElementById('team');
      team.value = 'MIA';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '7';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      return true;
    })()`);
    const deskStart = await boxCenter(page, '#startSettings');
    assert(deskStart && deskStart.visible && deskStart.hit, 'desktop Start Draft should be tappable: ' + JSON.stringify(deskStart));
    await tapPoint(page, deskStart.x, deskStart.y, false);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await waitUntilClock(page);
    for (let i = 0; i < 3; i++) {
      await waitUntilClock(page);
      const btn = await boxCenter(page, '#board .draftbtn, #board button[data-draft-rank]');
      assert(btn && btn.visible && btn.hit, 'desktop Draft button should be clickable: ' + JSON.stringify(btn));
      const before = (await debug(page)).haul.length;
      await tapPoint(page, btn.x, btn.y, false);
      await sleep(40);
      const after = (await debug(page)).haul.length;
      assert(after === before + 1, 'desktop rapid Draft click ' + (i + 1) + ' failed: ' + JSON.stringify({ before, after, btn }));
    }
    await screenshot(page, 'draft-button-desktop.png');

    await evaluate(page, 'typeof restartDraft === "function" && restartDraft()');
    await setViewport(page, 390, 844, true);
    await page.send('Page.navigate', { url: origin + '/?from=direct' });
    await waitFor(page, 'typeof D !== "undefined" && D && document.getElementById("startSettings") && !document.getElementById("startSettings").disabled');
    await evaluate(page, `(() => {
      localStorage.clear();
      const team = document.getElementById('team');
      team.value = 'MIA';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '7';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      return true;
    })()`);
    const phoneStart = await boxCenter(page, '#startSettings');
    assert(phoneStart && phoneStart.visible && phoneStart.hit, 'mobile Start Draft should be tappable: ' + JSON.stringify(phoneStart));
    await tapPoint(page, phoneStart.x, phoneStart.y, true);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await waitFor(page, 'document.body.classList.contains("phone-draft")');
    await waitUntilClock(page);
    const phoneDraft = await boxCenter(page, '#boardCards .draftbtn');
    assert(phoneDraft && phoneDraft.visible && phoneDraft.hit, 'mobile Draft button should be tappable: ' + JSON.stringify(phoneDraft));
    const phoneBefore = (await debug(page)).haul.length;
    await tapPoint(page, phoneDraft.x, phoneDraft.y, true);
    await sleep(60);
    const phoneAfter = (await debug(page)).haul.length;
    assert(phoneAfter === phoneBefore + 1, 'mobile touch Draft should register on the first tap: ' + JSON.stringify({ phoneBefore, phoneAfter, phoneDraft }));
    const undoBytes = await evaluate(page, '(sessionStorage.getItem("nfldraftcasterUndo") || "").length');
    assert(undoBytes < 900000, 'undo persistence should stay compact after CPU picks, got ' + undoBytes + ' bytes');
    await evaluate(page, `(() => { if (!window.__draftDebug().paused) togglePause(); return true; })()`);
    const haulBeforeReload = (await debug(page)).haul.length;
    await evaluate(page, 'window.__beforeReload = 1');
    await page.send('Page.reload');
    await sleep(200);
    await waitFor(page, '!window.__beforeReload && typeof D !== "undefined" && D && window.__draftDebug && window.__draftDebug()');
    await waitFor(page, 'document.body.classList.contains("phone-draft")');
    await waitUntilClock(page);
    const restored = await debug(page);
    assert(restored && restored.haul.length === haulBeforeReload, 'reload should restore the in-progress draft');
    const restorePick = await clickDraft(page);
    assert(restorePick.ok, 'Draft should work after reloading a saved draft: ' + JSON.stringify(restorePick));
    await waitUntilClock(page);
    const pausedPick = await evaluate(page, `(() => {
      togglePause();
      const paused = window.__draftDebug().paused;
      const before = window.__draftDebug().haul.length;
      const btn = document.querySelector('#boardCards .draftbtn');
      if (btn) btn.click();
      const after = window.__draftDebug();
      return { paused, ok: after.haul.length === before + 1, haul: after.haul.length };
    })()`);
    assert(pausedPick.paused && pausedPick.ok, 'Draft should work while paused on the clock: ' + JSON.stringify(pausedPick));
    if ((await debug(page)).done || !(await evaluate(page, '!!document.querySelector("#boardCards .draftbtn")'))) {
      await undoBackToUserPick(page);
    }
    await evaluate(page, `(() => {
      document.getElementById('speed').value = '1650';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('1650');
      if (window.__draftDebug().paused) togglePause();
      return true;
    })()`);
    await waitUntilClock(page);
    const liveDraft = await boxCenter(page, '#boardCards .draftbtn');
    assert(liveDraft && liveDraft.visible && liveDraft.hit, 'mobile Draft should stay tappable after CPU picks: ' + JSON.stringify(liveDraft));
    const liveBefore = (await debug(page)).haul.length;
    await tapPoint(page, liveDraft.x, liveDraft.y, true);
    await sleep(60);
    const liveAfter = (await debug(page)).haul.length;
    assert(liveAfter === liveBefore + 1, 'mobile Draft tap should work after CPU timers and renders: ' + JSON.stringify({ liveBefore, liveAfter, liveDraft }));
    await screenshot(page, 'draft-button-mobile.png');

    await evaluate(page, `(() => {
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      return true;
    })()`);
    await waitFor(page, 'document.body.classList.contains("phone-draft")');
    await waitUntilClock(page);
    if (!(await evaluate(page, '!!document.querySelector("#boardCards .draftbtn")'))) await undoBackToUserPick(page);

    const hold = await evaluate(page, `(() => {
      const btn = document.querySelector('#boardCards .draftbtn');
      if (!btn) return { ok: false, reason: 'no mobile draft button' };
      const rank = btn.dataset.draftRank || btn.closest('.bestcard').dataset.rank;
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      renderBoard();
      const same = document.querySelector('#boardCards .bestcard[data-rank="' + rank + '"] .draftbtn');
      const before = window.__draftDebug().haul.length;
      if (same) same.click();
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      const after = window.__draftDebug();
      return { ok: after.haul.length === before + 1, survived: !!same, haul: after.haul.length };
    })()`);
    assert(hold.ok && hold.survived, 'Draft should survive a board re-render during pointer down: ' + JSON.stringify(hold));

    await waitUntilClock(page);
    const beforeUndo = await debug(page);
    const undoPick = await clickDraft(page);
    assert(undoPick.ok, 'setup pick before undo failed: ' + JSON.stringify(undoPick));
    await undoBackToUserPick(page);
    const afterUndo = await evaluate(page, `(() => {
      if (window.syncPhoneDraft) syncPhoneDraft();
      const mid = window.__draftDebug();
      const btn = document.querySelector('#boardCards .draftbtn');
      if (btn) btn.click();
      const after = window.__draftDebug();
      return { pick: mid.cur, paused: mid.paused, buttons: !!btn, ok: !!btn && after.haul.length === mid.haul.length + 1 };
    })()`);
    assert(afterUndo.ok, 'Draft should work after undoing back to the user pick: ' + JSON.stringify({ beforeUndo: beforeUndo.cur, afterUndo }));

    await waitUntilClock(page);
    const trade = await evaluate(page, `(() => {
      const offers = (document.getElementById('phoneOfferBadge') && !document.getElementById('phoneOfferBadge').hidden)
        ? +document.getElementById('phoneOfferBadge').textContent : 0;
      if (!offers) return { skipped: true, offers };
      acceptOffer(0);
      if (window.syncPhoneDraft) syncPhoneDraft();
      return { skipped: false, offers, pick: window.__draftDebug().cur, paused: window.__draftDebug().paused };
    })()`);
    if (!trade.skipped) {
      await waitUntilClock(page);
      const afterTrade = await clickDraft(page);
      assert(afterTrade.ok, 'Draft should work after accepting a trade: ' + JSON.stringify({ trade, afterTrade }));
    }

    page.close();
    browser.close();
    console.log('ok    draft button: desktop click, mobile touch, CPU clock, pointer-hold re-render, pause, undo, trade, reload');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR draft button:', e);
    process.exit(1);
  }
}

main();
