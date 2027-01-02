#!/usr/bin/env node
// Headless Chrome check for the Dec 25 board, Tankathon order, and returning-player exclusion.
const { spawn } = require('child_process');
const { existsSync, mkdirSync, writeFileSync } = require('fs');
const { createServer } = require('http');
const { readFile } = require('fs/promises');
const { extname, join, normalize } = require('path');

const root = join(__dirname, '..');
const artifacts = '/opt/cursor/artifacts';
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

async function waitFor(page, expression, timeoutMs = 12000) {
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

async function screenshot(page, name, clip) {
  mkdirSync(artifacts, { recursive: true });
  const params = { format: 'png' };
  if (clip) params.clip = clip;
  const shot = await page.send('Page.captureScreenshot', params);
  const file = join(artifacts, name);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return file;
}

async function clipFor(page, selector) {
  return evaluate(page, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({block:'center'});
    const r = el.getBoundingClientRect();
    return { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.max(1, r.width), height: Math.max(1, Math.min(r.height, 700)), scale: 1 };
  })()`);
}

async function main() {
  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9533 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-board-chrome-${process.pid}`;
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
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false,
    });
    await page.send('Page.navigate', { url: origin + '/' });
    await waitFor(page, `typeof D !== 'undefined' && D && D.prospects && D.prospects.length && document.querySelector('#board tr td')`);

    const top = await evaluate(page, `(() => {
      const rows = [...document.querySelectorAll('#board tr')].slice(0, 5).map(tr => tr.innerText.replace(/\\s+/g, ' ').trim());
      const pool = draftPool();
      const names = pool.map(p => p.name);
      return {
        rows,
        pool: pool.length,
        tracked: D.prospects.length,
        first: pool.slice().sort((a,b)=>a.consensus_rank-b.consensus_rank)[0].name,
        pick4: D.picks.find(p => p.o === 4),
        pick8: D.picks.find(p => p.o === 8),
        pick9: D.picks.find(p => p.o === 9),
        pick10: D.picks.find(p => p.o === 10),
        pick31: D.picks.find(p => p.o === 31),
        pick32: D.picks.find(p => p.o === 32),
        pick16: D.picks.find(p => p.o === 16),
        pick17: D.picks.find(p => p.o === 17),
        pick18: D.picks.find(p => p.o === 18),
        dalPicks: D.picks.filter(p => p.team === 'DAL').map(p => p.o).sort((a, b) => a - b),
        pick240: D.picks.find(p => p.o === 240),
        pick241: D.picks.find(p => p.o === 241),
        pick242: D.picks.find(p => p.o === 242),
        quincyInPool: names.includes('Quincy Rhodes Jr.'),
        craverInPool: names.includes('Mario Craver'),
        pieperInPool: names.includes('Kade Pieper'),
        lutmerInPool: names.includes('Zach Lutmer'),
        perryInPool: names.includes('Jesse Perry'),
        williamsInPool: names.includes("J'Koby Williams"),
        thompsonInPool: names.includes('Jalen Thompson'),
        leavittInPool: names.includes('Sam Leavitt'),
        jeffersonInPool: names.includes('Jett Jefferson'),
        harborInPool: names.includes('Nyck Harbor'),
        wadeInPool: names.includes('Dylan Wade'),
        pierreInPool: names.includes('Charles Pierre Jr.'),
        duffInPool: names.includes('KJ Duff'),
        anthonyInPool: names.includes('Anthony Smith'),
        ticker: document.getElementById('dcTickerTrack') ? document.getElementById('dcTickerTrack').innerText : ''
      };
    })()`);

    assert(top.tracked === 552, 'tracked prospects != 552');
    assert(top.pool === 510, 'draftPool != 510, got ' + top.pool);
    assert(top.first === 'Jeremiah Smith', 'top of board is ' + top.first);
    assert(/Jeremiah Smith/.test(top.rows[0] || ''), 'Best Available first row is not Jeremiah Smith: ' + top.rows[0]);
    assert(top.pick4.team === 'NYJ' && top.pick4.orig === 'IND', 'pick 4 should be NYJ via IND, got ' + JSON.stringify(top.pick4));
    assert(top.pick8.team === 'NYJ' && top.pick8.orig === 'DAL', 'pick 8 should be NYJ via DAL');
    assert(top.pick9.team === 'NO' && top.pick9.orig === 'NO', 'pick 9 should be NO');
    assert(top.pick10.team === 'BAL' && top.pick10.orig === 'BAL', 'pick 10 should be BAL');
    assert(top.pick31.team === 'SF' && top.pick31.orig === 'SF', 'pick 31 should be SF');
    assert(top.pick32.team === 'BUF' && top.pick32.orig === 'BUF', 'pick 32 should be BUF');
    assert(top.pick16.team === 'CLE' && top.pick16.orig === 'CLE', 'pick 16 should be CLE');
    assert(top.pick17.team === 'CLE' && top.pick17.orig === 'LAR', 'pick 17 should be CLE via LAR');
    assert(top.pick18.team === 'DAL' && top.pick18.orig === 'GB', 'pick 18 should be DAL via GB');
    assert(JSON.stringify(top.dalPicks) === JSON.stringify([18, 41, 120, 240]), 'Dallas should hold picks 18, 41, 120, and 240, got ' + JSON.stringify(top.dalPicks));
    assert(top.pick240.team === 'DAL' && top.pick240.orig === 'NE', 'pick 240 should be DAL via NE');
    assert(top.pick241.team === 'MIA' && top.pick241.orig === 'NYG', 'pick 241 should be MIA via NYG');
    assert(top.pick242.team === 'PIT' && top.pick242.orig === 'PIT', 'pick 242 should be PIT');
    assert(!top.quincyInPool && !top.craverInPool && !top.pieperInPool && !top.lutmerInPool && !top.perryInPool && !top.williamsInPool && !top.thompsonInPool && !top.leavittInPool, 'returning/portal players leaked into draftPool');
    assert(!top.jeffersonInPool && !top.harborInPool && !top.wadeInPool && !top.pierreInPool, 'portal players leaked into draftPool');
    assert(top.duffInPool, 'KJ Duff missing from draftPool');
    assert(top.anthonyInPool, 'Anthony Smith Minnesota EDGE missing from draftPool');
    await evaluate(page, `document.querySelector('.bestscroll').scrollIntoView({block:'start'}); document.querySelector('#board tr').scrollIntoView({block:'center'});`);
    await sleep(250);
    await screenshot(page, 'board_top_mestemaker.png', await clipFor(page, '.bestscroll'));

    await evaluate(page, `document.getElementById('q').value = 'Quincy Rhodes'; document.getElementById('q').dispatchEvent(new Event('input')); document.querySelector('.bestscroll').scrollIntoView({block:'center'});`);
    await sleep(200);
    const quincySearch = await evaluate(page, `document.getElementById('board').innerText`);
    assert(/No matching prospects/.test(quincySearch), 'Quincy Rhodes still appears in Best Available: ' + quincySearch);
    await screenshot(page, 'search_quincy_excluded.png', await clipFor(page, '.bestscroll'));

    await evaluate(page, `document.getElementById('q').value = 'Kade Pieper'; document.getElementById('q').dispatchEvent(new Event('input'));`);
    await sleep(200);
    const pieperSearch = await evaluate(page, `document.getElementById('board').innerText`);
    assert(/No matching prospects/.test(pieperSearch), 'Kade Pieper still appears in Best Available: ' + pieperSearch);

    await evaluate(page, `document.getElementById('q').value = 'Zach Lutmer'; document.getElementById('q').dispatchEvent(new Event('input'));`);
    await sleep(200);
    const lutmerSearch = await evaluate(page, `document.getElementById('board').innerText`);
    assert(/No matching prospects/.test(lutmerSearch), 'Zach Lutmer still appears in Best Available: ' + lutmerSearch);

    await evaluate(page, `document.getElementById('q').value = 'Jett Jefferson'; document.getElementById('q').dispatchEvent(new Event('input'));`);
    await sleep(200);
    const jeffersonSearch = await evaluate(page, `document.getElementById('board').innerText`);
    assert(/No matching prospects/.test(jeffersonSearch), 'Jett Jefferson still appears in Best Available: ' + jeffersonSearch);

    await evaluate(page, `document.getElementById('q').value = 'Anthony Smith'; document.getElementById('q').dispatchEvent(new Event('input'));`);
    await sleep(200);
    const anthonySearch = await evaluate(page, `document.getElementById('board').innerText`);
    assert(/Anthony Smith/.test(anthonySearch) && /Minnesota/.test(anthonySearch), 'Anthony Smith Minnesota missing from search');

    await evaluate(page, `document.getElementById('q').value = ''; document.getElementById('q').dispatchEvent(new Event('input'));`);
    await evaluate(page, `document.querySelector('[data-round="1"]').click()`);
    await sleep(300);
    const r1 = await evaluate(page, `(document.getElementById('draftBoard') || document.getElementById('takenPanel')).innerText`);
    assert(/Philadelphia|PHI/.test(r1), 'Round 1 board missing Philadelphia: ' + r1.slice(0, 400));
    assert(/NY Jets|NYJ/.test(r1), 'Round 1 board missing Jets picks');
    await evaluate(page, `document.getElementById('takenPanel').scrollIntoView({block:'center'})`);
    await sleep(200);
    await screenshot(page, 'round1_tankathon_order.png', await clipFor(page, '#takenPanel'));

    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
    });
    await sleep(300);
    const mobile = await evaluate(page, `({
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      restart: !!document.getElementById('phoneHeaderRestart') || !!document.getElementById('restartBtn'),
      pool: draftPool().length
    })`);
    assert(!mobile.overflowX, 'mobile horizontal overflow');
    assert(mobile.restart, 'mobile Restart control missing');
    assert(mobile.pool === 510, 'mobile draftPool != 510');
    await evaluate(page, `document.getElementById('startSettings').click()`);
    await waitFor(page, `document.body.classList.contains('draft-started')`);
    const started = await evaluate(page, `({
      restartVisible: (() => { const el = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn'); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom <= window.innerHeight + 1 && r.right <= window.innerWidth + 1; })(),
      pool: draftPool().length,
      quincy: draftPool().some(p => p.name === 'Quincy Rhodes Jr.')
    })`);
    assert(started.restartVisible, 'mobile Restart is clipped or missing after Start Draft');
    assert(started.pool === 510 && !started.quincy, 'started draft pool still includes returning players');
    await screenshot(page, 'mobile_started_restart.png');

    page.close();
    browser.close();
    console.log('ok    board browser: Jeremiah Smith top, Tankathon pick 4 NYJ via IND, DAL picks 18/41/120/240, returning players excluded, Anthony Smith kept');
  } catch (e) {
    errors.push(String(e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR board browser:', e);
    process.exit(1);
  }
}

main();
