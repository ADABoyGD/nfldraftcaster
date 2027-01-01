#!/usr/bin/env node
// Headless Chrome check: player scouting cards show estimated 40-yard dash times.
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

async function cardFortyState(page) {
  return evaluate(page, `(() => {
    const card = document.getElementById('card');
    const forty = card && card.querySelector('.scoutforty');
    const fortyBox = forty && forty.getBoundingClientRect();
    const cardBox = card && card.getBoundingClientRect();
    const copy = card && card.querySelector('.scoutheadcopy');
    const copyBox = copy && copy.getBoundingClientRect();
    return {
      open: !!(card && card.open),
      text: card ? card.innerText : '',
      fortyText: forty ? forty.textContent.trim() : '',
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      cardOverflowX: !!(card && card.scrollWidth > card.clientWidth + 1),
      cardClipped: !!(cardBox && (cardBox.left < -1 || cardBox.right > window.innerWidth + 1)),
      fortyClipped: !!(fortyBox && cardBox && (fortyBox.left < cardBox.left - 1 || fortyBox.right > cardBox.right + 1 || fortyBox.right > window.innerWidth + 1)),
      fortyOverflow: !!(forty && forty.scrollWidth > forty.clientWidth + 1),
      measLine: (() => {
        const p = card && card.querySelector('.scoutheadcopy p');
        return p ? p.innerText.split('\\n')[0] : '';
      })(),
      copyOverflow: !!(copy && copy.scrollWidth > copy.clientWidth + 1),
      copyClipped: !!(copyBox && cardBox && (copyBox.right > cardBox.right + 1)),
    };
  })()`);
}

async function runViewport(page, width, height, mobile) {
  await setViewport(page, width, height, mobile);
  await sleep(200);
  await openJeremiahCard(page);
  const shot = await cardFortyState(page);
  assert(shot.open, `scouting card should open at ${width}x${height}`);
  assert(/#1 Jeremiah Smith/.test(shot.text) || /Jeremiah Smith/.test(shot.text), `scouting card should show #1 Jeremiah Smith at ${width}x${height}`);
  assert(shot.fortyText === 'Est. 40: 4.32s', `Jeremiah Smith should show Est. 40: 4.32s at ${width}x${height}: ` + shot.fortyText);
  assert(/Est\. 40: 4\.32s/.test(shot.text), `card text should include Est. 40: 4.32s at ${width}x${height}`);
  assert(!/·\s*$/.test(shot.measLine), `measurables line should not end with a dangling separator at ${width}x${height}: ` + shot.measLine);
  assert(!shot.overflowX, `horizontal overflow with scouting card open at ${width}x${height}`);
  assert(!shot.cardOverflowX, `scouting card horizontal overflow at ${width}x${height}`);
  assert(!shot.cardClipped, `scouting card clipped at ${width}x${height}`);
  assert(!shot.fortyClipped, `Est. 40 label clipped at ${width}x${height}`);
  assert(!shot.fortyOverflow, `Est. 40 label overflowed its box at ${width}x${height}`);
  assert(!shot.copyOverflow, `scouting copy overflowed at ${width}x${height}`);
  assert(!shot.copyClipped, `scouting copy clipped at ${width}x${height}`);
  await evaluate(page, 'document.getElementById("card").close()');
  await waitFor(page, '!document.getElementById("card").open');
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const dataRaw = readFileSync(join(root, 'data.json'), 'utf8');
  if (html.includes('\u2014') || dataRaw.includes('\u2014')) throw new Error('em dash found in UI or data files');
  if (!html.includes('Est. 40') || !html.includes('Combine 40') || !html.includes('Pro Day 40')) {
    throw new Error('index.html must label Est. 40, Combine 40, and Pro Day 40');
  }

  const data = JSON.parse(dataRaw);
  if (!Array.isArray(data.prospects) || data.prospects.length !== 552) {
    throw new Error('data.json must list 552 prospects');
  }
  const statuses = new Set(['estimated', 'combine', 'pro_day']);
  for (const p of data.prospects) {
    if (p.forty_time == null || p.forty_time === '') {
      if (p.forty_status != null && p.forty_status !== '') throw new Error((p.name || 'prospect') + ' forty_status must stay empty when no public forty_time exists');
      continue;
    }
    if (typeof p.forty_time !== 'string' || !p.forty_time.trim()) {
      throw new Error((p.name || 'prospect') + ' is missing forty_time');
    }
    if (!statuses.has(p.forty_status)) {
      throw new Error((p.name || 'prospect') + ' has invalid forty_status');
    }
  }
  const jeremiah = data.prospects.find(p => p.consensus_rank === 1);
  if (!jeremiah || jeremiah.name !== 'Jeremiah Smith') throw new Error('#1 prospect must be Jeremiah Smith');
  if (jeremiah.forty_time !== '4.32' || jeremiah.forty_status !== 'estimated') {
    throw new Error('Jeremiah Smith must keep verified estimated forty_time 4.32');
  }

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 10133 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-forty-chrome-${process.pid}`;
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

    const loaded = await evaluate(page, 'D.prospects.filter(p => typeof p.forty_time === "string" && p.forty_time && ["estimated","combine","pro_day"].includes(p.forty_status)).length');
    assert(loaded === 498, 'loaded data.json should include 498 forty times, got ' + loaded);

    const labels = await evaluate(page, `(() => ({
      estimated: fortyDashLabel({ forty_time: '4.32', forty_status: 'estimated' }),
      combine: fortyDashLabel({ forty_time: '4.32', forty_status: 'combine' }),
      proDay: fortyDashLabel({ forty_time: '4.32', forty_status: 'pro_day' }),
      range: fortyDashLabel({ forty_time: '4.40-4.50', forty_status: 'estimated' }),
    }))()`);
    assert(labels.estimated === 'Est. 40: 4.32s', 'estimated label helper mismatch: ' + labels.estimated);
    assert(labels.combine === 'Combine 40: 4.32s', 'combine label helper mismatch: ' + labels.combine);
    assert(labels.proDay === 'Pro Day 40: 4.32s', 'pro day label helper mismatch: ' + labels.proDay);
    assert(labels.range === 'Est. 40: 4.40s-4.50s', 'range label helper mismatch: ' + labels.range);

    await runViewport(page, 1280, 800, false);
    await runViewport(page, 390, 720, true);
    await runViewport(page, 360, 720, true);

    page.close();
    browser.close();
    console.log('ok    forty: 498 estimated times, Jeremiah Smith Est. 40: 4.32s, desktop and mobile fit');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR forty:', e);
    process.exit(1);
  }
}

main();
