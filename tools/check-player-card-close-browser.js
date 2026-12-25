#!/usr/bin/env node
// Headless Chrome check: player scouting card closes on backdrop click and stays open on inner clicks.
const { spawn } = require('child_process');
const { existsSync, readFileSync } = require('fs');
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

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function clickAt(page, x, y) {
  const cx = Math.round(x);
  const cy = Math.round(y);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
}

async function pressEscape(page) {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
}

async function cardState(page) {
  return evaluate(page, `(() => {
    const card = document.getElementById('card');
    const box = card && card.getBoundingClientRect();
    const closeBtn = card && [...card.querySelectorAll('button')].find(b => b.textContent.trim() === 'Close');
    const closeBox = closeBtn && closeBtn.getBoundingClientRect();
    const heading = card && card.querySelector('h2');
    const headingBox = heading && heading.getBoundingClientRect();
    const portrait = card && card.querySelector('.scoutportrait, img.scoutheadshot');
    const portraitBox = portrait && portrait.getBoundingClientRect();
    const media = card && [...card.querySelectorAll('p')].find(p => /Media layer/.test(p.textContent || ''));
    const mediaBox = media && media.getBoundingClientRect();
    return {
      open: !!(card && card.open),
      text: card ? card.innerText : '',
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      bodyOverflow: getComputedStyle(document.body).overflow,
      htmlOverflow: getComputedStyle(document.documentElement).overflow,
      box: box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height } : null,
      heading: headingBox ? { x: headingBox.left + Math.min(24, headingBox.width / 2), y: headingBox.top + headingBox.height / 2 } : null,
      portrait: portraitBox ? { x: portraitBox.left + portraitBox.width / 2, y: portraitBox.top + portraitBox.height / 2 } : null,
      media: mediaBox ? { x: mediaBox.left + Math.min(40, mediaBox.width / 2), y: mediaBox.top + Math.min(10, mediaBox.height / 2) } : null,
      close: closeBox ? { x: closeBox.left + closeBox.width / 2, y: closeBox.top + closeBox.height / 2 } : null,
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
  })()`);
}

function backdropPoint(state) {
  const box = state.box;
  const candidates = [
    { x: 4, y: 4 },
    { x: state.vw - 4, y: 4 },
    { x: 4, y: state.vh - 4 },
    { x: state.vw / 2, y: 4 },
    { x: 4, y: Math.max(4, box.top + box.height / 2) },
    { x: state.vw - 4, y: Math.max(4, box.top + box.height / 2) },
  ];
  const hit = candidates.find(p => p.x < box.left - 1 || p.x > box.right + 1 || p.y < box.top - 1 || p.y > box.bottom + 1);
  if (!hit) throw new Error('no backdrop point outside the player card: ' + JSON.stringify(box));
  return hit;
}

async function openSetupCard(page) {
  await evaluate(page, `(() => {
    localStorage.clear();
    if (typeof window.closePreDraftBoard === 'function') window.closePreDraftBoard();
    const card = document.getElementById('card');
    if (card && card.open) card.close();
    const sim = document.querySelector('.dc-toptabs button[data-dc-tab="sim"]');
    if (sim) sim.click();
    return true;
  })()`);
  await waitFor(page, 'document.getElementById("startSettings") && !document.body.classList.contains("predraft-board-open")');
  await evaluate(page, `document.querySelector('.dc-toptabs button[data-dc-tab="board"]').click()`);
  await waitFor(page, 'document.body.classList.contains("predraft-board-open") && document.querySelectorAll("#preDraftRows tr[data-rank], #preDraftCards .predraftcard").length >= 1');
  await evaluate(page, `(() => {
    const q = document.getElementById('preDraftQ');
    q.value = 'Jeremiah Smith';
    q.dispatchEvent(new Event('input'));
    return true;
  })()`);
  await sleep(150);
  await evaluate(page, `(() => {
    const mobile = window.innerWidth <= 768;
    const hit = mobile
      ? document.querySelector('#preDraftCards .predraftcard')
      : document.querySelector('#preDraftRows a.predraft-name');
    if (!hit) throw new Error('no prospect to open');
    hit.click();
    return true;
  })()`);
  await waitFor(page, 'document.getElementById("card") && document.getElementById("card").open && document.querySelector("#card .scouthead")');
}

async function assertInnerClicksKeepOpen(page, label) {
  let state = await cardState(page);
  assert(state.open, `${label}: scouting card should be open before inner clicks`);
  assert(state.heading && /#\d+/.test(state.text), `${label}: scouting card should show a ranked prospect`);
  assert(state.heading, `${label}: heading click target missing`);
  await clickAt(page, state.heading.x, state.heading.y);
  await sleep(80);
  state = await cardState(page);
  assert(state.open, `${label}: clicking heading text should keep the card open`);

  if (state.portrait) {
    await clickAt(page, state.portrait.x, state.portrait.y);
    await sleep(80);
    state = await cardState(page);
    assert(state.open, `${label}: clicking the headshot should keep the card open`);
  }

  if (state.media) {
    await clickAt(page, state.media.x, state.media.y);
    await sleep(80);
    state = await cardState(page);
    assert(state.open, `${label}: clicking media text should keep the card open`);
  }

  const pad = await evaluate(page, `(() => {
    const card = document.getElementById('card');
    const box = card.getBoundingClientRect();
    return { x: box.left + 6, y: box.top + 6 };
  })()`);
  await clickAt(page, pad.x, pad.y);
  await sleep(80);
  state = await cardState(page);
  assert(state.open, `${label}: clicking inside the card padding should keep the card open`);
  assert(!state.overflowX, `${label}: horizontal overflow while the card is open`);
  return state;
}

async function assertBackdropCloses(page, label) {
  const before = await cardState(page);
  assert(before.open && before.box, `${label}: card should be open before backdrop click`);
  const point = backdropPoint(before);
  await clickAt(page, point.x, point.y);
  await waitFor(page, '!document.getElementById("card").open');
  const after = await cardState(page);
  assert(!after.open, `${label}: clicking the backdrop should close the player card`);
  assert(!after.overflowX, `${label}: horizontal overflow after backdrop close`);
}

async function runViewport(page, width, height, mobile) {
  const label = `${width}x${height}`;
  await setViewport(page, width, height, mobile);
  await sleep(200);
  await openSetupCard(page);
  const opened = await cardState(page);
  assert(/Jeremiah Smith/.test(opened.text), `${label}: Setup Big Board should open Jeremiah Smith`);
  await assertInnerClicksKeepOpen(page, label);
  await assertBackdropCloses(page, label);

  await openSetupCard(page);
  await evaluate(page, `(() => {
    const btn = [...document.querySelectorAll('#card button')].find(b => b.textContent.trim() === 'Close');
    if (!btn) throw new Error('Close button missing');
    btn.click();
    return true;
  })()`);
  await waitFor(page, '!document.getElementById("card").open');
  let state = await cardState(page);
  assert(!state.open, `${label}: Close button should still close the card`);

  await openSetupCard(page);
  await pressEscape(page);
  await waitFor(page, '!document.getElementById("card").open');
  state = await cardState(page);
  assert(!state.open, `${label}: Escape should still close the card`);
}

async function runInDraft(page) {
  await setViewport(page, 1280, 800, false);
  await sleep(200);
  await evaluate(page, `(() => {
    localStorage.clear();
    if (typeof window.closePreDraftBoard === 'function') window.closePreDraftBoard();
    const card = document.getElementById('card');
    if (card && card.open) card.close();
    const sim = document.querySelector('.dc-toptabs button[data-dc-tab="sim"]');
    if (sim) sim.click();
    document.getElementById('team').value = 'DAL';
    document.getElementById('team').dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = '1';
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    document.getElementById('startSettings').click();
    return true;
  })()`);
  await waitFor(page, 'document.body.classList.contains("draft-started")');
  await evaluate(page, `document.querySelector('.dc-toptabs button[data-dc-tab="board"]').click()`);
  await waitFor(page, 'document.querySelector("#board a, #boardCards .bestcard")');
  await evaluate(page, `(() => {
    const link = document.querySelector('#board a');
    const card = document.querySelector('#boardCards .bestcard');
    if (link) { link.click(); return true; }
    if (card) { card.click(); return true; }
    throw new Error('no in-draft prospect to open');
  })()`);
  await waitFor(page, 'document.getElementById("card") && document.getElementById("card").open && document.querySelector("#card .scouthead")');
  await assertInnerClicksKeepOpen(page, 'in-draft 1280x800');
  await assertBackdropCloses(page, 'in-draft 1280x800');
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in UI files');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');
  if (!/bindPlayerCardBackdropClose/.test(html)) throw new Error('player card backdrop close binding missing');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 10133 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-card-close-chrome-${process.pid}`;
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
    await waitFor(page, 'typeof D !== "undefined" && D && D.prospects && D.prospects.length && document.getElementById("startSettings") && !document.getElementById("startSettings").disabled');

    await runViewport(page, 1280, 800, false);
    await runViewport(page, 390, 720, true);
    await runViewport(page, 360, 720, true);
    await runInDraft(page);

    page.close();
    browser.close();
    console.log('ok    player card close: inner clicks stay open, backdrop closes on desktop and mobile, Close and Escape still work');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR player card close:', e);
    process.exit(1);
  }
}

main();
