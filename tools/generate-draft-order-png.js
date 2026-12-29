#!/usr/bin/env node
// Render the live /draft-order/ Round 1 canvas and write the canonical PNG
// plus the matching .b64 source used by the Vercel asset decode step.
'use strict';

const { spawn, spawnSync } = require('child_process');
const { existsSync, mkdirSync, writeFileSync, readFileSync } = require('fs');
const { createServer } = require('http');
const { readFile } = require('fs/promises');
const { extname, join, normalize } = require('path');

const root = join(__dirname, '..');
const FILE_STEM = '2027-nfl-draft-order-round-1';
const PNG_REL = 'assets/' + FILE_STEM + '.png';
const B64_REL = 'assets/' + FILE_STEM + '.png.b64';
const PNG_PATH = join(root, PNG_REL);
const B64_PATH = join(root, B64_REL);
const EXPECTED_W = 3200;
const EXPECTED_H = 2240;
const MIN_BYTES = 20000;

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

function fail(message) {
  console.error(message);
  process.exit(1);
}

function pngSize(buf) {
  if (!buf || buf.length < 24 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function wrapB64(b64) {
  return b64.replace(/(.{76})/g, '$1\n').replace(/\n$/, '') + '\n';
}

function ensureDecodedAssets() {
  const logo = join(root, 'assets/draftcaster-logo.jpg');
  if (existsSync(logo)) return;
  const decoded = spawnSync(process.execPath, [join(root, 'tools/decode-assets.js')], {
    cwd: root,
    stdio: 'inherit',
  });
  if (decoded.status !== 0) fail('Could not decode assets before rendering the draft order PNG');
  if (!existsSync(logo)) fail('assets/draftcaster-logo.jpg is missing after decode');
}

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

async function renderFromDraftOrderPage() {
  ensureDecodedAssets();
  const data = JSON.parse(readFileSync(join(root, 'data.json'), 'utf8'));
  const round1 = (data.picks || []).filter(p => p.r === 1);
  if (round1.length !== 32) fail('data.json must contain 32 Round 1 picks');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const debugPort = 9500 + Math.floor(Math.random() * 400);
  const userDir = join('/tmp', 'dc-generate-draft-order-' + process.pid);
  mkdirSync(userDir, { recursive: true });
  const chromePath = existsSync('/usr/local/bin/google-chrome') ? '/usr/local/bin/google-chrome' : 'google-chrome';
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  try {
    await waitForCdp(debugPort);
    const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/draft-order/')}`, { method: 'PUT' }).then(r => r.json());
    const page = cdp(target.webSocketDebuggerUrl);
    await page.ready;
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Page.navigate', { url: origin + '/draft-order/' });
    await waitFor(page, 'document.querySelectorAll(".order-row").length === 32');
    await waitFor(page, '!!document.getElementById("downloadOrderPng")');
    await evaluate(page, 'document.getElementById("downloadOrderPng").click()');
    await waitFor(page, 'window.__draftOrderPng && window.__draftOrderPng.size > 1000');
    const exported = await evaluate(page, `(() => {
      const canvas = document.getElementById('orderCanvas');
      const meta = window.__draftOrderPng || {};
      return {
        w: canvas.width,
        h: canvas.height,
        size: meta.size,
        name: meta.name,
        dataUrl: canvas.toDataURL('image/png'),
      };
    })()`);
    page.close();
    if (!exported || !exported.dataUrl || exported.dataUrl.indexOf('base64,') < 0) {
      throw new Error('Draft order canvas did not return a PNG data URL');
    }
    if (!new RegExp('^' + FILE_STEM + '_\\d{4}-\\d{2}-\\d{2}_\\d{6}\\.png$').test(exported.name)) {
      throw new Error('Download PNG filename mismatch: ' + exported.name);
    }
    if (exported.w !== EXPECTED_W || exported.h !== EXPECTED_H) {
      throw new Error('Draft order canvas is ' + exported.w + 'x' + exported.h + ', expected ' + EXPECTED_W + 'x' + EXPECTED_H);
    }
    const buf = Buffer.from(exported.dataUrl.split('base64,')[1], 'base64');
    const size = pngSize(buf);
    if (!size) throw new Error('Exported file is not a valid PNG');
    if (size.width !== EXPECTED_W || size.height !== EXPECTED_H) {
      throw new Error('Exported PNG is ' + size.width + 'x' + size.height + ', expected ' + EXPECTED_W + 'x' + EXPECTED_H);
    }
    if (buf.length < MIN_BYTES) throw new Error('Exported PNG is too small: ' + buf.length + ' bytes');
    if (exported.size && Math.abs(exported.size - buf.length) > 64) {
      throw new Error('Canvas PNG size ' + buf.length + ' does not match Download PNG size ' + exported.size);
    }
    return buf;
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}

async function main() {
  const buf = await renderFromDraftOrderPage();
  writeFileSync(PNG_PATH, buf);
  writeFileSync(B64_PATH, wrapB64(buf.toString('base64')));
  const written = readFileSync(PNG_PATH);
  const decoded = Buffer.from(readFileSync(B64_PATH, 'utf8').replace(/\s+/g, ''), 'base64');
  if (!written.equals(buf) || !decoded.equals(buf)) fail('Wrote PNG and .b64 do not match the rendered graphic');
  console.log('wrote ' + PNG_REL + ' (' + buf.length + ' bytes, ' + EXPECTED_W + 'x' + EXPECTED_H + ')');
  console.log('wrote ' + B64_REL);
  console.log('live URL https://nfldraftcaster.com/' + PNG_REL);
}

main().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
