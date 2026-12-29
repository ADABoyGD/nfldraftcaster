#!/usr/bin/env node
// Headless Chrome check: news share URLs open the story, hash URLs still work,
// and Share / Copy link use /news/<id>/.
'use strict';

const { spawn } = require('child_process');
const { existsSync } = require('fs');
const { createNewsShareServer } = require('./news-share-server');

const sleep = ms => new Promise(r => setTimeout(r, ms));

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

async function main() {
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) throw new Error('Chrome not found');

  const server = createNewsShareServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const debugPort = 9222 + Math.floor(Math.random() * 200);
  const chrome = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=/tmp/nfldc-news-share-chrome-${process.pid}`,
    'about:blank',
  ], { stdio: 'ignore' });

  try {
    await waitForCdp(debugPort);
    const created = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' });
    const target = await created.json();
    const page = cdp(target.webSocketDebuggerUrl);
    await page.ready;
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    await page.send('Page.navigate', { url: origin + '/news/2026-12-28-08/' });
    await waitFor(page, `document.getElementById('ncReaderTitle') && /Umanmielen/.test(document.getElementById('ncReaderTitle').textContent)`);
    const sharePage = await evaluate(page, `({
      path: location.pathname,
      title: document.getElementById('ncReaderTitle').textContent,
      share: !!document.querySelector('[data-share-story]'),
      copy: !!document.querySelector('[data-copy-story]'),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    })`);
    assert(sharePage.path === '/news/2026-12-28-08/', 'share URL should stay on /news/<id>/, got ' + sharePage.path);
    assert(sharePage.share && sharePage.copy, 'story reader should show Share and Copy link');
    assert(!sharePage.overflow, 'desktop share story should not clip horizontally');
    const topShare = await evaluate(page, `(() => {
      const share = document.querySelector('[data-share-story]');
      const copy = document.querySelector('[data-copy-story]');
      const sr = share.getBoundingClientRect();
      const cr = copy.getBoundingClientRect();
      return { shareTop: sr.top, copyTop: cr.top, vh: window.innerHeight };
    })()`);
    assert(topShare.shareTop >= 0 && topShare.shareTop < topShare.vh, 'desktop Share should be visible without scrolling');
    assert(topShare.copyTop >= 0 && topShare.copyTop < topShare.vh, 'desktop Copy link should be visible without scrolling');

    await evaluate(page, `(() => {
      window.__copied = '';
      navigator.clipboard.writeText = async text => { window.__copied = text; };
      document.querySelector('[data-copy-story]').click();
      return true;
    })()`);
    await waitFor(page, `window.__copied && window.__copied.includes('/news/2026-12-28-08/')`);
    const copied = await evaluate(page, 'window.__copied');
    assert(copied === origin + '/news/2026-12-28-08/', 'Copy link should use the share URL, got ' + copied);
    assert(!copied.includes('#'), 'Copy link must not use a hash URL');

    await page.send('Page.navigate', { url: origin + '/#news/2026-12-28-08' });
    await waitFor(page, `document.getElementById('ncReaderTitle') && /Umanmielen/.test(document.getElementById('ncReaderTitle').textContent)`);
    const hashHome = await evaluate(page, `location.hash`);
    assert(hashHome.includes('news/2026-12-28-08'), 'homepage hash story URL should still open the story');

    await page.send('Page.navigate', { url: origin + '/news/#story-2026-12-28-08' });
    await waitFor(page, `document.getElementById('ncReaderTitle') && /Umanmielen/.test(document.getElementById('ncReaderTitle').textContent)`);

    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.send('Page.navigate', { url: origin + '/news/2026-12-28-08/' });
    await waitFor(page, `document.getElementById('ncReaderTitle') && /Umanmielen/.test(document.getElementById('ncReaderTitle').textContent)`);
    const mobile = await evaluate(page, `(() => {
      const share = document.querySelector('[data-share-story]');
      const copy = document.querySelector('[data-copy-story]');
      const box = el => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      };
      return {
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        share: box(share),
        copy: box(copy),
        vw: window.innerWidth
      };
    })()`);
    assert(!mobile.overflow, 'mobile share story should not clip horizontally');
    assert(mobile.share.width > 40 && mobile.copy.width > 40, 'mobile Share and Copy link should stay visible');
    assert(mobile.share.right <= mobile.vw + 1 && mobile.copy.right <= mobile.vw + 1, 'mobile share buttons should stay inside the viewport');
    assert(mobile.share.top >= 0 && mobile.share.top < 844, 'mobile Share should be visible without scrolling');
    assert(mobile.copy.top >= 0 && mobile.copy.top < 844, 'mobile Copy link should be visible without scrolling');

    page.close();
    console.log('ok    news share browser: share URL, copy link, hash fallback, mobile fit');
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
