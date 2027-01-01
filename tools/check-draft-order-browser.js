#!/usr/bin/env node
// Headless Chrome checks for the live Round 1 draft order page and PNG export.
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
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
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
  const listeners = [];
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else {
      listeners.forEach(fn => fn(msg));
    }
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  return {
    ready,
    on(fn) { listeners.push(fn); },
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

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function openPage(browser, origin, path) {
  const target = await fetch(`http://127.0.0.1:${browser.debugPort}/json/new?${encodeURIComponent(origin + path)}`, { method: 'PUT' }).then(r => r.json());
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Page.navigate', { url: origin + path });
  return page;
}

async function main() {
  const html = readFileSync(join(root, 'draft-order/index.html'), 'utf8');
  const js = readFileSync(join(root, 'js/draft-order.js'), 'utf8');
  const css = readFileSync(join(root, 'css/draft-order.css'), 'utf8');
  for (const [rel, text] of [['draft-order/index.html', html], ['js/draft-order.js', js], ['css/draft-order.css', css]]) {
    if (text.includes('\u2014')) throw new Error('em dash found in ' + rel);
  }

  const data = JSON.parse(readFileSync(join(root, 'data.json'), 'utf8'));
  const round1 = data.picks.filter(p => p.r === 1).sort((a, b) => a.o - b.o);
  assert(round1.length === 32, 'data.json must contain 32 Round 1 picks');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const debugPort = 9400 + Math.floor(Math.random() * 400);
  const userDir = join('/tmp', 'dc-draft-order-' + process.pid);
  mkdirSync(userDir, { recursive: true });
  const chromePath = existsSync('/usr/local/bin/google-chrome') ? '/usr/local/bin/google-chrome' : 'google-chrome';
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const viewports = [
    { name: 'desktop', width: 1280, height: 800, mobile: false, path: '/draft-order/' },
    { name: 'mobile', width: 390, height: 844, mobile: true, path: '/draft-order/' },
    { name: 'mobile-360', width: 360, height: 800, mobile: true, path: '/draft-order/' },
    { name: 'hbw-mobile', width: 390, height: 844, mobile: true, path: '/draft-order/?from=howboutwow' },
    { name: 'hbw-360', width: 360, height: 800, mobile: true, path: '/draft-order/?from=howboutwow' },
  ];

  try {
    const version = await waitForCdp(debugPort);
    const browser = { debugPort };
    for (const viewport of viewports) {
      const page = await openPage(browser, origin, viewport.path);
      const errors = [];
      page.on(msg => {
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params && msg.params.type === 'error') {
          errors.push((msg.params.args || []).map(a => a.value || a.description || '').join(' '));
        }
        if (msg.method === 'Runtime.exceptionThrown') {
          errors.push(msg.params.exceptionDetails && (msg.params.exceptionDetails.text || 'exception'));
        }
      });
      await setViewport(page, viewport.width, viewport.height, viewport.mobile);
      await waitFor(page, 'document.querySelectorAll(".order-row").length === 32');
      if (viewport.path.includes('howboutwow')) {
        const neutral = await evaluate(page, '!document.documentElement.classList.contains("hbw-nav") && !document.body.classList.contains("hbw-nav") && !document.querySelector("header.hbw-top")');
        if (!neutral) throw new Error(viewport.name + ' should stay neutral with no How Bout Wow header');
      }
      const snap = await evaluate(page, `(() => {
        function rect(el) {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { l: r.left, t: r.top, r: r.right, b: r.bottom };
        }
        function hits(a, b) {
          if (!a || !b) return false;
          return Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
        }
        const rows = [...document.querySelectorAll('.order-row')].map(row => {
          const num = rect(row.querySelector('.num'));
          const pill = rect(row.querySelector('.order-pill'));
          const name = rect(row.querySelector('.order-team strong'));
          const needs = rect(row.querySelector('.order-team small'));
          const viaEl = row.querySelector('.order-via');
          const via = viaEl ? rect(viaEl) : null;
          return {
            pick: Number(row.dataset.pick),
            team: (row.querySelector('.order-pill') || {}).textContent || '',
            name: (row.querySelector('.order-team strong') || {}).textContent || '',
            via: (viaEl || {}).textContent || '',
            overlap: hits(pill, name) || hits(pill, needs) || hits(num, pill) || hits(via, name) || hits(via, pill) || hits(via, needs),
          };
        });
        const nav = [...document.querySelectorAll('.dc-toptabs a')].map(a => a.getAttribute('href'));
        const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
        return {
          rows,
          nav,
          overflow,
          updated: (document.getElementById('orderMeta') || {}).textContent || '',
          download: !!document.getElementById('downloadOrderPng'),
          h1: (document.querySelector('h1') || {}).textContent || '',
        };
      })()`);
      assert(snap.rows.length === 32, viewport.name + ': expected 32 rows');
      for (let i = 0; i < 32; i++) {
        const live = round1[i];
        const row = snap.rows[i];
        assert(row.pick === live.o, viewport.name + ': pick number mismatch at ' + live.o);
        assert(row.team === live.team, viewport.name + ': team mismatch at pick ' + live.o);
        assert(row.name === data.teams[live.team].name, viewport.name + ': team name mismatch at pick ' + live.o);
        const via = live.orig !== live.team ? 'via ' + live.orig : '';
        assert(row.via === via, viewport.name + ': via tag mismatch at pick ' + live.o + ' got ' + row.via);
        assert(!row.overlap, viewport.name + ': draft order row overlap at pick ' + live.o);
      }
      assert(snap.nav.includes('/draft-order/'), viewport.name + ': Draft Order nav missing');
      assert(!snap.overflow, viewport.name + ': horizontal overflow on draft order page');
      assert(/Last updated/.test(snap.updated), viewport.name + ': last updated missing');
      assert(snap.download, viewport.name + ': Download PNG missing');
      assert(/2027 NFL Draft Order/.test(snap.h1), viewport.name + ': h1 missing');

      await evaluate(page, 'document.getElementById("downloadOrderPng").click()');
      await waitFor(page, 'window.__draftOrderPng && window.__draftOrderPng.size > 1000');
      const png = await evaluate(page, `(() => {
        const canvas = document.getElementById('orderCanvas');
        return { w: canvas.width, h: canvas.height, size: window.__draftOrderPng.size, name: window.__draftOrderPng.name };
      })()`);
      assert(png.w >= 1600 && png.h >= 1040, viewport.name + ': PNG canvas too small ' + png.w + 'x' + png.h);
      assert(/^2027-nfl-draft-order-round-1_\d{4}-\d{2}-\d{2}_\d{6}\.png$/.test(png.name), viewport.name + ': PNG filename mismatch');
      assert(errors.length === 0, viewport.name + ': console errors: ' + errors.join(' | '));
      page.close();

      const home = await openPage(browser, origin, '/');
      await setViewport(home, viewport.width, viewport.height, viewport.mobile);
      await waitFor(home, 'typeof D !== "undefined" && D && document.getElementById("startSettings") && document.querySelector(\'.dc-toptabs button[data-dc-tab="order"]\')');
      if (!viewport.mobile) {
        const orderTab = await evaluate(home, `!!document.querySelector('.dc-toptabs button[data-dc-tab="order"]')`);
        assert(orderTab, 'desktop: Simulator Draft Order tab missing');
      } else {
        const orderTab = await evaluate(home, `!!document.querySelector('.dc-toptabs button[data-dc-tab="order"]')`);
        assert(orderTab, 'mobile: Simulator Draft Order tab missing');
      }
      await evaluate(home, `(() => {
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
      await waitFor(home, 'document.body.classList.contains("draft-started")');
      if (viewport.mobile) {
        await waitFor(home, 'document.body.classList.contains("phone-draft")');
        const menu = await evaluate(home, `(() => {
          const link = document.getElementById('phoneOrderBtn');
          return link && { href: link.getAttribute('href'), target: link.getAttribute('target'), rel: link.getAttribute('rel'), text: link.textContent };
        })()`);
        assert(menu && menu.href === '/draft-order/' && menu.target === '_blank' && /noopener/.test(menu.rel), 'mobile: phone 1-32 Order link missing');
        const boardLink = await evaluate(home, `(() => {
          const link = document.querySelector('.draftboard h2 .orderjump');
          return link && { href: link.getAttribute('href'), target: link.getAttribute('target') };
        })()`);
        assert(boardLink && boardLink.href === '/draft-order/' && boardLink.target === '_blank', 'mobile: draft board 1-32 Order link missing');
        const headerLink = await evaluate(home, `(() => {
          const links = [...document.querySelectorAll('.phonehead a.phoneorder, a.phonestatusorder, a.hbw-draftorder')];
          const link = links.find(el => {
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
          });
          const restart = document.getElementById('phoneHeaderRestart');
          const speed = document.getElementById('phoneSpeedBtn');
          const lr = link && link.getBoundingClientRect();
          const rr = restart && restart.getBoundingClientRect();
          const sr = speed && speed.getBoundingClientRect();
          return link && {
            href: link.getAttribute('href'),
            target: link.getAttribute('target'),
            rel: link.getAttribute('rel'),
            visible: lr && lr.width > 0 && lr.height > 0 && lr.right <= window.innerWidth + 1,
            restartVisible: rr && rr.width > 0 && rr.right <= window.innerWidth + 1,
            speedVisible: sr && sr.width > 0 && sr.right <= window.innerWidth + 1,
          };
        })()`);
        assert(headerLink && headerLink.href === '/draft-order/' && headerLink.target === '_blank' && /noopener/.test(headerLink.rel) && headerLink.visible, 'mobile: header 1-32 Order link missing or clipped');
        assert(headerLink.restartVisible, 'mobile: Restart must stay visible with the 1-32 Order link');
        assert(headerLink.speedVisible, 'mobile: Speed must stay visible with the 1-32 Order link');
      } else {
        const room = await evaluate(home, `(() => {
          const link = document.getElementById('orderRoomBtn');
          const style = link ? getComputedStyle(link) : null;
          return link && { href: link.getAttribute('href'), target: link.getAttribute('target'), rel: link.getAttribute('rel'), visible: style && style.display !== 'none' && style.visibility !== 'hidden' };
        })()`);
        assert(room && room.href === '/draft-order/' && room.target === '_blank' && /noopener/.test(room.rel) && room.visible, 'desktop: Draft Room 1-32 Order button missing');
      }
      home.close();
    }
    console.log('ok    draft order page, nav, Draft Room link, and PNG export');
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}

main().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
