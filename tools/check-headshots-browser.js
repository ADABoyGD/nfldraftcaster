#!/usr/bin/env node
// Headless Chrome check: prospect scouting cards show verified college headshots.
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

async function openJeremiahCard(page) {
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

async function cardHeadshotState(page, expectedUrl) {
  return evaluate(page, `(() => {
    const card = document.getElementById('card');
    const img = card && card.querySelector('img.scoutheadshot');
    const portrait = card && card.querySelector('.scoutportrait');
    const box = portrait && portrait.getBoundingClientRect();
    const cardBox = card && card.getBoundingClientRect();
    return {
      open: !!(card && card.open),
      text: card ? card.innerText : '',
      src: img ? img.getAttribute('src') : '',
      alt: img ? img.getAttribute('alt') : '',
      loading: img ? img.getAttribute('loading') : '',
      decoding: img ? img.getAttribute('decoding') : '',
      referrer: img ? img.getAttribute('referrerpolicy') : '',
      objectFit: img ? getComputedStyle(img).objectFit : '',
      objectPosition: img ? getComputedStyle(img).objectPosition : '',
      portraitW: box ? Math.round(box.width) : 0,
      portraitH: box ? Math.round(box.height) : 0,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      cardOverflowX: !!(card && card.scrollWidth > card.clientWidth + 1),
      cardClipped: !!(cardBox && (cardBox.left < -1 || cardBox.right > window.innerWidth + 1)),
      expected: ${JSON.stringify(expectedUrl)},
    };
  })()`);
}

async function runViewport(page, width, height, mobile, expectedUrl) {
  await setViewport(page, width, height, mobile);
  await sleep(200);
  await openJeremiahCard(page);
  const shot = await cardHeadshotState(page, expectedUrl);
  assert(shot.open, `scouting card should open at ${width}x${height}`);
  assert(/Jeremiah Smith/.test(shot.text), `scouting card should show Jeremiah Smith at ${width}x${height}`);
  assert(shot.src === expectedUrl, `headshot src should be the verified URL at ${width}x${height}: ` + shot.src);
  assert(shot.alt === 'Jeremiah Smith college headshot', `headshot alt missing at ${width}x${height}: ` + shot.alt);
  assert(shot.loading === 'lazy', `headshot loading=lazy missing at ${width}x${height}`);
  assert(shot.decoding === 'async', `headshot decoding=async missing at ${width}x${height}`);
  assert(shot.referrer === 'no-referrer', `headshot referrerpolicy missing at ${width}x${height}`);
  assert(shot.objectFit === 'cover', `headshot object-fit should be cover at ${width}x${height}: ` + shot.objectFit);
  assert(/top|50% 0%|center top/.test(shot.objectPosition), `headshot object-position should be top center at ${width}x${height}: ` + shot.objectPosition);
  if (mobile) {
    assert(shot.portraitW >= 60 && shot.portraitW <= 68, `mobile portrait should be about 64px at ${width}x${height}: ` + shot.portraitW);
  } else {
    assert(shot.portraitW >= 76 && shot.portraitW <= 84, `desktop portrait should be about 76-84px at ${width}x${height}: ` + shot.portraitW);
  }
  assert(!shot.overflowX, `horizontal overflow with scouting card open at ${width}x${height}`);
  assert(!shot.cardOverflowX, `scouting card horizontal overflow at ${width}x${height}`);
  assert(!shot.cardClipped, `scouting card clipped at ${width}x${height}`);

  await evaluate(page, `(() => {
    const img = document.querySelector('#card img.scoutheadshot');
    if (!img) throw new Error('headshot img missing before fallback');
    img.src = 'https://example.invalid/missing-headshot.png';
    img.dispatchEvent(new Event('error'));
    if (typeof img.onerror === 'function') img.onerror();
    else if (typeof window.scoutHeadshotError === 'function') window.scoutHeadshotError(img);
    return true;
  })()`);
  await waitFor(page, `(() => {
    const portrait = document.querySelector('#card .scoutportrait');
    return portrait && portrait.classList.contains('scoutportrait-fallback') && portrait.textContent.trim() === 'JS' && !document.querySelector('#card img.scoutheadshot');
  })()`);
  const fallback = await evaluate(page, `(() => {
    const portrait = document.querySelector('#card .scoutportrait');
    const broken = [...document.querySelectorAll('#card img')].some(img => img.complete && img.naturalWidth === 0);
    return {
      initials: portrait ? portrait.textContent.trim() : '',
      fallback: !!(portrait && portrait.classList.contains('scoutportrait-fallback')),
      imgGone: !document.querySelector('#card img.scoutheadshot'),
      brokenIcon: broken,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  })()`);
  assert(fallback.fallback && fallback.initials === 'JS' && fallback.imgGone, `onerror should swap to JS initials at ${width}x${height}: ` + JSON.stringify(fallback));
  assert(!fallback.brokenIcon, `broken image icon should not appear at ${width}x${height}`);
  assert(!fallback.overflowX, `horizontal overflow after headshot fallback at ${width}x${height}`);

  await evaluate(page, 'document.getElementById("card").close()');
  await waitFor(page, '!document.getElementById("card").open');
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const dataRaw = readFileSync(join(root, 'data.json'), 'utf8');
  if (html.includes('\u2014') || dataRaw.includes('\u2014')) throw new Error('em dash found in UI or data files');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');

  const data = JSON.parse(dataRaw);
  if (!Array.isArray(data.prospects) || data.prospects.length !== 308) {
    throw new Error('data.json must list 308 prospects');
  }
  for (const p of data.prospects) {
    if (typeof p.headshot !== 'string' || !p.headshot.startsWith('https://')) {
      throw new Error((p.name || 'prospect') + ' is missing a valid https:// headshot URL');
    }
    if (p.headshot.includes('\u2014')) throw new Error((p.name || 'prospect') + ' headshot contains an em dash');
  }
  const jeremiah = data.prospects.find(p => p.consensus_rank === 1);
  if (!jeremiah || jeremiah.name !== 'Jeremiah Smith') throw new Error('#1 prospect must be Jeremiah Smith');
  const expectedUrl = jeremiah.headshot;

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9933 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-headshots-chrome-${process.pid}`;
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

    const loaded = await evaluate(page, 'D.prospects.filter(p => typeof p.headshot === "string" && p.headshot.startsWith("https://")).length');
    assert(loaded === 308, 'loaded data.json should include 308 https headshot URLs, got ' + loaded);

    await runViewport(page, 1280, 800, false, expectedUrl);
    await runViewport(page, 390, 720, true, expectedUrl);
    await runViewport(page, 360, 720, true, expectedUrl);

    page.close();
    browser.close();
    console.log('ok    headshots: 308 https URLs, Jeremiah Smith card portrait, onerror initials fallback, no overflow');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR headshots:', e);
    process.exit(1);
  }
}

main();
