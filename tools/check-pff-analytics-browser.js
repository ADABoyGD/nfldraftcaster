#!/usr/bin/env node
// Headless Chrome check: completed-season scouting cards show 2026 PFF analytics; active cards do not.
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

async function openProspectCard(page, name) {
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
    q.value = ${JSON.stringify(name)};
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

async function cardAnalyticsState(page) {
  return evaluate(page, `(() => {
    const card = document.getElementById('card');
    const panel = card && card.querySelector('.pffanalytics');
    const heading = panel && panel.querySelector('h3');
    const pills = panel ? [...panel.querySelectorAll('.pffpill')] : [];
    const metrics = panel ? [...panel.querySelectorAll('.pffmetric')] : [];
    const takeaway = panel && panel.querySelector('.pfftakeaway');
    const box = panel && panel.getBoundingClientRect();
    const cardBox = card && card.getBoundingClientRect();
    const emptyBoxes = card ? [...card.querySelectorAll('.pffanalytics, [data-pff-analytics]')].filter(el => !el.textContent.trim()) : [];
    return {
      open: !!(card && card.open),
      text: card ? card.innerText : '',
      hasPanel: !!panel,
      heading: heading ? heading.textContent.trim() : '',
      pillCount: pills.length,
      pillText: pills.map(p => p.textContent.replace(/\\s+/g, ' ').trim()),
      metricCount: metrics.length,
      metricText: metrics.map(m => m.textContent.trim()),
      takeaway: takeaway ? takeaway.textContent.trim() : '',
      emptyBoxCount: emptyBoxes.length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      cardOverflowX: !!(card && card.scrollWidth > card.clientWidth + 1),
      panelOverflowX: !!(panel && panel.scrollWidth > panel.clientWidth + 1),
      cardClipped: !!(cardBox && (cardBox.left < -1 || cardBox.right > window.innerWidth + 1)),
      panelClipped: !!(box && cardBox && (box.left < cardBox.left - 1 || box.right > cardBox.right + 1 || box.right > window.innerWidth + 1)),
    };
  })()`);
}

async function assertCompletedCard(page, width, height, name, overallNeedle) {
  const shot = await cardAnalyticsState(page);
  assert(shot.open, `${name} scouting card should open at ${width}x${height}`);
  assert(shot.text.includes(name), `${name} scouting card should show the prospect name at ${width}x${height}`);
  assert(shot.hasPanel, `${name} should render the 2026 Final-Season Analytics panel at ${width}x${height}`);
  assert(shot.heading === '2026 Final-Season Analytics (PFF)', `${name} analytics heading mismatch at ${width}x${height}: ` + shot.heading);
  assert(shot.pillCount >= 2, `${name} should show overall plus position grades at ${width}x${height}`);
  assert(shot.pillText.some(t => t.includes(overallNeedle)), `${name} overall grade pill missing at ${width}x${height}: ` + shot.pillText.join(' | '));
  assert(shot.metricCount >= 3 && shot.metricCount <= 4, `${name} should show 3-4 key metrics at ${width}x${height}: ` + shot.metricCount);
  assert(shot.takeaway.length > 20, `${name} analytical takeaway missing at ${width}x${height}`);
  assert(!/\u2014/.test(shot.takeaway), `${name} takeaway contains an em dash`);
  assert(!shot.overflowX, `horizontal overflow with ${name} card open at ${width}x${height}`);
  assert(!shot.cardOverflowX, `${name} scouting card horizontal overflow at ${width}x${height}`);
  assert(!shot.panelOverflowX, `${name} analytics panel horizontal overflow at ${width}x${height}`);
  assert(!shot.cardClipped, `${name} scouting card clipped at ${width}x${height}`);
  assert(!shot.panelClipped, `${name} analytics panel clipped at ${width}x${height}`);
}

async function assertActiveCard(page, width, height, name) {
  const shot = await cardAnalyticsState(page);
  assert(shot.open, `${name} scouting card should open at ${width}x${height}`);
  assert(shot.text.includes(name), `${name} scouting card should show the prospect name at ${width}x${height}`);
  assert(!shot.hasPanel, `${name} should not render a 2026 Final-Season Analytics panel at ${width}x${height}`);
  assert(shot.emptyBoxCount === 0, `${name} should not render an empty analytics box at ${width}x${height}`);
  assert(!/2026 Final-Season Analytics/.test(shot.text), `${name} card text should not mention the analytics panel at ${width}x${height}`);
  assert(!shot.overflowX, `horizontal overflow with ${name} card open at ${width}x${height}`);
  assert(!shot.cardOverflowX, `${name} scouting card horizontal overflow at ${width}x${height}`);
  assert(!shot.cardClipped, `${name} scouting card clipped at ${width}x${height}`);
}

async function runViewport(page, width, height, mobile) {
  await setViewport(page, width, height, mobile);
  await sleep(200);

  await openProspectCard(page, 'Jeremiah Smith');
  await assertCompletedCard(page, width, height, 'Jeremiah Smith', '93.5');
  await evaluate(page, 'document.getElementById("card").close()');
  await waitFor(page, '!document.getElementById("card").open');

  await openProspectCard(page, 'A.J. Holmes Jr');
  await assertCompletedCard(page, width, height, 'A.J. Holmes Jr', '90.5');
  await evaluate(page, 'document.getElementById("card").close()');
  await waitFor(page, '!document.getElementById("card").open');

  await openProspectCard(page, 'Leonard Moore');
  await assertActiveCard(page, width, height, 'Leonard Moore');
  await evaluate(page, 'document.getElementById("card").close()');
  await waitFor(page, '!document.getElementById("card").open');
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const scoutRaw = readFileSync(join(root, 'scouting.json'), 'utf8');
  if (html.includes('\u2014') || scoutRaw.includes('\u2014')) throw new Error('em dash found in UI or scouting files');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');
  if (!html.includes('2026 Final-Season Analytics (PFF)')) throw new Error('analytics panel heading missing from index.html');
  if (!html.includes('function pffAnalyticsHtml(')) throw new Error('pffAnalyticsHtml renderer missing');

  const scouting = JSON.parse(scoutRaw);
  if (!scouting['jeremiah-smith'] || !scouting['jeremiah-smith'].pff_analytics) {
    throw new Error('Jeremiah Smith must have pff_analytics');
  }
  if (!scouting['aj-holmes'] || !scouting['aj-holmes'].pff_analytics) {
    throw new Error('A.J. Holmes Jr must have pff_analytics');
  }
  if (scouting['leonard-moore'] && scouting['leonard-moore'].pff_analytics) {
    throw new Error('Leonard Moore should remain an active-season card without pff_analytics');
  }

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 10233 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-pff-analytics-chrome-${process.pid}`;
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

    page.close();
    browser.close();
    console.log('ok    pff analytics: Jeremiah Smith and A.J. Holmes Jr panels on desktop and mobile, Leonard Moore has no empty box');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR pff analytics:', e);
    process.exit(1);
  }
}

main();
