#!/usr/bin/env node
// Headless Chrome sanity check for DraftCaster public pages on desktop and mobile.
const { spawn } = require('child_process');
const { existsSync } = require('fs');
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
  if (!extname(rel)) {
    candidates.push(rel + '.html', rel.replace(/\/$/, '') + '/index.html');
  }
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
  const events = [];
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) events.push(msg);
  });
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  return {
    ready,
    events,
    send(method, params = {}) {
      const thisId = ++id;
      ws.send(JSON.stringify({ id: thisId, method, params }));
      return new Promise((resolve, reject) => pending.set(thisId, { resolve, reject }));
    },
    close() { ws.close(); },
  };
}

async function main() {
  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9333 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-seo-chrome-${process.pid}`;
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const errors = [];
  const pages = ['/', '/draft-order/', '/about/', '/privacy/', '/terms/', '/contact/', '/feedback/'];
  const viewports = [
    { name: 'desktop', width: 1280, height: 800, mobile: false },
    { name: 'mobile', width: 390, height: 844, mobile: true },
  ];

  try {
    const version = await waitForCdp(debugPort);
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;
    for (const viewport of viewports) {
      for (const pagePath of pages) {
        const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + pagePath)}`, { method: 'PUT' }).then(r => r.json());
        const page = cdp(target.webSocketDebuggerUrl);
        await page.ready;
        await page.send('Runtime.enable');
        await page.send('Page.enable');
        await page.send('Emulation.setDeviceMetricsOverride', {
          width: viewport.width,
          height: viewport.height,
          deviceScaleFactor: viewport.mobile ? 2 : 1,
          mobile: viewport.mobile,
        });
        await page.send('Page.navigate', { url: origin + pagePath });
        await sleep(pagePath === '/' ? 2500 : 1200);
        const evalResult = await page.send('Runtime.evaluate', {
          expression: `({
            title: document.title,
            h1: document.querySelectorAll('h1').length,
            canonical: document.querySelector('link[rel="canonical"]')?.href || '',
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            start: !!document.getElementById('start') || !!document.getElementById('startSettings'),
            restart: !!document.getElementById('phoneHeaderRestart') || !!document.getElementById('restartBtn'),
            bodyText: document.body ? document.body.innerText.slice(0, 80) : ''
          })`,
          returnByValue: true,
        });
        const metrics = evalResult.result.value;
        const cons = page.events
          .filter(e => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
          .map(e => (e.params.args || []).map(a => a.value || a.description || '').join(' '))
          .concat(page.events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => {
            const d = e.params.exceptionDetails || {};
            return [d.text, d.exception && d.exception.description, d.url, d.lineNumber].filter(Boolean).join(' ');
          }));
        const noisy = cons.filter(t => t && !/favicon|youtube|twitter|Failed to load resource|net::ERR/i.test(t));
        const label = `${viewport.name} ${pagePath}`;
        if (noisy.length) errors.push(`${label} console errors: ${noisy.join(' | ')}`);
        if (!metrics.title) errors.push(`${label} missing title`);
        if (!metrics.h1) errors.push(`${label} missing h1`);
        if (!metrics.canonical.startsWith('https://nfldraftcaster.com')) errors.push(`${label} missing canonical`);
        if (metrics.overflowX) errors.push(`${label} horizontal overflow: scrollWidth ${metrics.scrollWidth} > innerWidth ${metrics.innerWidth}`);
        if (pagePath === '/' && !metrics.start) errors.push(`${label} missing Start Draft control`);
        if (pagePath === '/' && viewport.mobile && !metrics.restart) errors.push(`${label} missing Restart control`);
        console.log(`${label} title="${metrics.title}" h1=${metrics.h1} overflowX=${metrics.overflowX} errors=${noisy.length}`);
        page.close();
        await fetch(`http://127.0.0.1:${debugPort}/json/close/${target.id}`);
      }
    }
    browser.close();
  } catch (e) {
    errors.push(String(e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR browser:', e);
    process.exit(1);
  }
  console.log('ok    seo browser: desktop 1280x800 and mobile 390x844, no console errors or overflow');
}

main();
