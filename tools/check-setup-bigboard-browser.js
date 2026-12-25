#!/usr/bin/env node
// Headless Chrome check: Setup screen Big Board opens the ranked 2027 consensus board.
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

async function boardState(page) {
  return evaluate(page, `(() => {
    const board = document.getElementById('preDraftBoard');
    const start = document.getElementById('startSettings');
    const setup = document.querySelector('.setuphero');
    const rows = [...document.querySelectorAll('#preDraftRows tr[data-rank]')];
    const cards = [...document.querySelectorAll('#preDraftCards .predraftcard')];
    const mobile = window.innerWidth <= 768;
    const items = mobile ? cards : rows;
    const first = items[0];
    const firstRank = first ? (first.dataset.rank || (first.querySelector('td') && first.querySelector('td').textContent)) : '';
    const firstName = first ? first.innerText : '';
    const boardBox = board && board.getBoundingClientRect();
    const startBox = start && start.getBoundingClientRect();
    const setupStyle = setup ? getComputedStyle(setup).display : '';
    const boardStyle = board ? getComputedStyle(board).display : '';
    return {
      open: document.body.classList.contains('predraft-board-open'),
      boardHidden: !board || board.hidden || boardStyle === 'none',
      boardVisible: !!(boardBox && boardBox.height > 80 && boardBox.width > 80),
      count: items.length,
      firstRank: String(firstRank).trim(),
      firstName,
      setupHidden: setupStyle === 'none',
      startInView: !!(startBox && startBox.height > 0 && startBox.top >= 0 && startBox.top < window.innerHeight && startBox.bottom > 0),
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      title: board ? board.innerText.slice(0, 80) : '',
    };
  })()`);
}

async function openBigBoard(page) {
  await evaluate(page, `document.querySelector('.dc-toptabs button[data-dc-tab="board"]').click()`);
  await waitFor(page, 'document.body.classList.contains("predraft-board-open") && document.querySelectorAll("#preDraftRows tr[data-rank], #preDraftCards .predraftcard").length >= 250');
}

async function runViewport(page, width, height, mobile) {
  await setViewport(page, width, height, mobile);
  await sleep(200);
  await evaluate(page, `(() => {
    localStorage.clear();
    if (typeof window.closePreDraftBoard === 'function') window.closePreDraftBoard();
    const q = document.getElementById('preDraftQ');
    if (q) q.value = '';
    const sim = document.querySelector('.dc-toptabs button[data-dc-tab="sim"]');
    if (sim) sim.click();
    return true;
  })()`);
  await waitFor(page, 'document.getElementById("startSettings") && !document.body.classList.contains("predraft-board-open")');
  await openBigBoard(page);
  const opened = await boardState(page);
  assert(opened.open && opened.boardVisible && !opened.boardHidden, `Big Board should open the ranked list at ${width}x${height}: ` + JSON.stringify(opened));
  assert(opened.count >= 250, `Big Board should load 250+ prospects at ${width}x${height}, got ` + opened.count);
  assert(opened.firstRank === '1', `#1 should be visible at the top at ${width}x${height}: ` + JSON.stringify(opened));
  assert(/Jeremiah Smith/.test(opened.firstName), `top prospect should be Jeremiah Smith at ${width}x${height}: ` + opened.firstName);
  assert(opened.setupHidden, `Setup should hide while the Big Board is open at ${width}x${height}`);
  assert(!opened.startInView, `Big Board should not jump to Start Draft at ${width}x${height}`);
  assert(!opened.overflowX, `horizontal overflow on Big Board at ${width}x${height}`);
  assert(/2027 Consensus Big Board/.test(opened.title), 'Big Board title missing');

  await evaluate(page, `document.querySelector('#preDraftPos button[data-predraft-pos="QB"]').click()`);
  await sleep(120);
  const qb = await evaluate(page, `(() => {
    const mobile = window.innerWidth <= 768;
    const items = mobile
      ? [...document.querySelectorAll('#preDraftCards .predraftcard')]
      : [...document.querySelectorAll('#preDraftRows tr[data-rank]')];
    const positions = items.map(el => mobile ? (el.querySelector('.meta') || {}).textContent || '' : (el.children[2] && el.children[2].innerText) || '');
    return { count: items.length, allQb: positions.length > 0 && positions.every(p => /\\bQB\\b/.test(p)), needs: (document.getElementById('preDraftNeeds') || {}).innerText || '' };
  })()`);
  assert(qb.count > 0 && qb.allQb, `QB filter should keep only quarterbacks at ${width}x${height}: ` + JSON.stringify(qb));
  assert(/top 3 need/i.test(qb.needs) && /QB/.test(qb.needs), `QB filter should show Top 3 need teams at ${width}x${height}: ` + qb.needs);

  await evaluate(page, `document.querySelector('#preDraftPos button[data-predraft-pos=""]').click()`);
  await evaluate(page, `(() => {
    const q = document.getElementById('preDraftQ');
    q.value = 'Jeremiah Smith';
    q.dispatchEvent(new Event('input'));
    return true;
  })()`);
  await sleep(120);
  const search = await evaluate(page, `(() => {
    const mobile = window.innerWidth <= 768;
    const items = mobile
      ? [...document.querySelectorAll('#preDraftCards .predraftcard')]
      : [...document.querySelectorAll('#preDraftRows tr[data-rank]')];
    return { count: items.length, text: items.map(el => el.innerText).join(' | ') };
  })()`);
  assert(search.count >= 1 && /Jeremiah Smith/.test(search.text), `search should find Jeremiah Smith at ${width}x${height}: ` + JSON.stringify(search));

  await evaluate(page, `(() => {
    const mobile = window.innerWidth <= 768;
    const hit = mobile
      ? document.querySelector('#preDraftCards .predraftcard')
      : document.querySelector('#preDraftRows a.predraft-name');
    if (!hit) throw new Error('no prospect to open');
    hit.click();
    return true;
  })()`);
  await waitFor(page, 'document.getElementById("card") && document.getElementById("card").open');
  const scout = await evaluate(page, 'document.getElementById("card").innerText');
  assert(/Jeremiah Smith/.test(scout), `scouting report should open for the clicked prospect at ${width}x${height}`);
  await evaluate(page, 'document.getElementById("card").close()');
  await waitFor(page, '!document.getElementById("card").open');

  await evaluate(page, 'document.getElementById("preDraftBackBtn").click()');
  await waitFor(page, '!document.body.classList.contains("predraft-board-open") && document.getElementById("startSettings")');
  const back = await evaluate(page, `(() => {
    const setup = document.querySelector('.setuphero');
    const start = document.getElementById('startSettings');
    const sr = start.getBoundingClientRect();
    return {
      setupVisible: setup && getComputedStyle(setup).display !== 'none',
      startVisible: sr.width > 0 && sr.height > 0,
      boardOpen: document.body.classList.contains('predraft-board-open'),
    };
  })()`);
  assert(back.setupVisible && back.startVisible && !back.boardOpen, `Back to Setup should restore Setup at ${width}x${height}: ` + JSON.stringify(back));
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const news = readFileSync(join(root, 'js/news-central.js'), 'utf8');
  if (html.includes('\u2014') || news.includes('\u2014')) throw new Error('em dash found in UI files');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9733 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-setup-board-chrome-${process.pid}`;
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

    await setViewport(page, 1280, 800, false);
    await sleep(150);
    await evaluate(page, `(() => {
      localStorage.clear();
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
    await sleep(250);
    const live = await evaluate(page, `(() => {
      const best = document.getElementById('bestPanel');
      const board = document.getElementById('preDraftBoard');
      return {
        predraft: document.body.classList.contains('predraft-board-open'),
        boardHidden: !board || board.hidden || getComputedStyle(board).display === 'none',
        bestVisible: !!(best && getComputedStyle(best).display !== 'none' && best.getBoundingClientRect().height > 40),
        started: document.body.classList.contains('draft-started'),
      };
    })()`);
    assert(live.started && !live.predraft && live.boardHidden, 'in-draft Big Board should keep the live board, not the Setup board: ' + JSON.stringify(live));
    assert(live.bestVisible, 'in-draft Big Board should still show Best Available: ' + JSON.stringify(live));

    page.close();
    browser.close();
    console.log('ok    setup big board: ranked list, filters, search, scouting report, Back to Setup, in-draft board');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR setup big board:', e);
    process.exit(1);
  }
}

main();
