#!/usr/bin/env node
// Headless Chrome checks for the DraftCaster War Room artwork on the unified trade surfaces.
const { spawn } = require('child_process');
const { existsSync, mkdirSync, writeFileSync, readFileSync } = require('fs');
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
  '.webp': 'image/webp',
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

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function screenshot(page, name) {
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-war-room-shots';
  mkdirSync(dir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(dir, name), Buffer.from(shot.data, 'base64'));
}

function surfaceCheck(selector) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { ok: false, reason: 'missing' };
    const st = getComputedStyle(el);
    const bg = st.backgroundImage || '';
    const r = el.getBoundingClientRect();
    return {
      ok: /war-room-bg\\.(webp|jpg)/.test(bg) && r.width > 0 && r.height > 0,
      bg,
      color: st.color,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      width: r.width,
      right: r.right,
      innerWidth: window.innerWidth,
    };
  })()`;
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  if (!html.includes('war-room-bg.webp') || !html.includes('war-room-bg.jpg')) {
    throw new Error('index.html must reference both war-room-bg.webp and war-room-bg.jpg');
  }
  if (!existsSync(join(root, 'assets/war-room-bg.webp')) || !existsSync(join(root, 'assets/war-room-bg.jpg'))) {
    throw new Error('decoded war-room artwork is missing');
  }

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9960 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-war-room-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && document.getElementById("startSettings").textContent === "Start Draft" && typeof openTradeDesk === "function"');

    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('proposeBtn').click();
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && document.querySelectorAll("#tradeRoom .tradechip").length >= 8');
    const predraft = await evaluate(page, surfaceCheck('#v2'));
    assert(predraft.ok, 'Setup Propose Trade should use the war-room artwork: ' + JSON.stringify(predraft));
    assert(!predraft.overflowX, 'Setup Propose Trade should not overflow on desktop');
    const predraftGlass = await evaluate(page, `getComputedStyle(document.querySelector('#v2[data-room="trade"] .tradecol')).backgroundColor`);
    assert(/rgba\(7,\s*18,\s*38,\s*0\.84\)/.test(predraftGlass), 'Setup Trade Room cards should use translucent navy glass: ' + predraftGlass);
    await screenshot(page, 'war-room-predraft-1280.png');

    for (const vp of [[360, 720, true], [375, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(200);
      const fit = await evaluate(page, surfaceCheck('#v2'));
      assert(fit.ok && !fit.overflowX && fit.right <= fit.innerWidth + 1, `Setup Trade Room war-room layout clipped at ${vp[0]}px: ` + JSON.stringify(fit));
      await screenshot(page, `war-room-predraft-${vp[0]}.png`);
    }

    await setViewport(page, 1280, 800, false);
    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '7';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      if (typeof closeRoom === 'function') closeRoom();
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await evaluate(page, `(() => {
      const jump = document.getElementById('jump');
      if (jump && !jump.disabled) jump.click();
      return true;
    })()`);
    await waitFor(page, `(() => {
      const s = window.__draftDebug();
      return s && (s.done || (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)));
    })()`, 25000);
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && !s.paused) document.getElementById('pause').click();
      if (typeof showRoom === 'function') showRoom('trade');
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && !document.getElementById("v2").classList.contains("roomhidden")');
    const live = await evaluate(page, surfaceCheck('#v2'));
    assert(live.ok, 'Live Trade Room should use the war-room artwork: ' + JSON.stringify(live));
    await screenshot(page, 'war-room-traderoom-1280.png');

    await evaluate(page, `(() => {
      if (typeof openTradeUpBuilder === 'function') openTradeUpBuilder();
      else document.getElementById('counter').click();
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("tradeUpModal") && document.getElementById("tradeUpModal").open');
    const tradeUp = await evaluate(page, surfaceCheck('#tradeUpModal'));
    assert(tradeUp.ok, 'Trade-Up Builder should use the war-room artwork: ' + JSON.stringify(tradeUp));
    const cards = await evaluate(page, `(() => {
      const receive = getComputedStyle(document.querySelector('#tradeUpModal .countercol')).backgroundColor;
      const chart = getComputedStyle(document.querySelector('#tradeUpModal .counterstat')).backgroundColor;
      const border = getComputedStyle(document.getElementById('tradeUpModal')).borderTopColor;
      return { receive, chart, border };
    })()`);
    assert(/rgba\(7,\s*18,\s*38,\s*0\.84\)/.test(cards.receive) && /rgba\(7,\s*18,\s*38,\s*0\.84\)/.test(cards.chart), 'Trade-Up Builder cards should use translucent navy glass: ' + JSON.stringify(cards));
    await screenshot(page, 'war-room-tradeup-1280.png');

    for (const vp of [[360, 720, true], [375, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(220);
      const upFit = await evaluate(page, surfaceCheck('#tradeUpModal'));
      assert(upFit.ok && !upFit.overflowX && upFit.right <= upFit.innerWidth + 1, `Trade-Up Builder clipped at ${vp[0]}px: ` + JSON.stringify(upFit));
      await screenshot(page, `war-room-tradeup-${vp[0]}.png`);
      await evaluate(page, `document.getElementById('tradeUpCloseX').click()`);
      await waitFor(page, '!document.getElementById("tradeUpModal").open');
      if (typeof evaluate === 'function') {
        await evaluate(page, `if (typeof showRoom === 'function') showRoom('trade')`);
      }
      await sleep(150);
      const liveFit = await evaluate(page, surfaceCheck('#v2'));
      assert(liveFit.ok && !liveFit.overflowX, `Live Trade Room clipped at ${vp[0]}px: ` + JSON.stringify(liveFit));
      const restart = await evaluate(page, `(() => {
        const btn = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn');
        if (!btn) return { ok: false };
        const r = btn.getBoundingClientRect();
        return { ok: r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1 && r.left >= -1 };
      })()`);
      assert(restart.ok, `Restart should stay visible at ${vp[0]}px`);
      await screenshot(page, `war-room-traderoom-${vp[0]}.png`);
      await evaluate(page, `if (typeof openTradeUpBuilder === 'function') openTradeUpBuilder()`);
      await waitFor(page, 'document.getElementById("tradeUpModal").open');
    }

    page.close();
    browser.close();
    console.log('ok    war room browser: artwork, glass cards, desktop and 360/375 trade surfaces');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR war-room:', e);
    process.exit(1);
  }
}

main();
