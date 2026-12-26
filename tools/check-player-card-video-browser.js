#!/usr/bin/env node
// Headless Chrome check: player card highlight video fullscreen on rotate and button tap.
const { spawn } = require('child_process');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('fs');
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
  const listeners = [];
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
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
    on(fn) { listeners.push(fn); },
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

async function clickAt(page, x, y) {
  const cx = Math.round(x);
  const cy = Math.round(y);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
}

async function saveShot(page, name) {
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  const dirs = ['/opt/cursor/artifacts', join(root, 'tmp-video-fs-shots')];
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), Buffer.from(shot.data, 'base64'));
    } catch {}
  }
}

function isIgnorableConsole(text) {
  return /youtube|ytimg|googlevideo|doubleclick|favicon|net::ERR_|Failed to load resource|third-party cookie|Permissions-Policy/i.test(text || '');
}

async function videoState(page) {
  return evaluate(page, `(() => {
    const card = document.getElementById('card');
    const player = card && card.querySelector('.watchplayer');
    const iframe = player && player.querySelector('iframe');
    const fsBtn = card && card.querySelector('.watchfsbtn');
    const exitBtn = card && card.querySelector('.watchfsexit');
    const heading = card && card.querySelector('h2');
    const box = el => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        width: r.width, height: r.height,
        display: cs.display, visibility: cs.visibility,
        hidden: !!el.hidden,
      };
    };
    const src = iframe ? iframe.getAttribute('src') || '' : '';
    const allow = iframe ? iframe.getAttribute('allow') || '' : '';
    return {
      open: !!(card && card.open),
      fsActive: !!(card && card.classList.contains('watch-fs-active')),
      expanded: !!(player && player.classList.contains('watchfs-expanded')),
      nativeFs: !!(document.fullscreenElement || document.webkitFullscreenElement),
      rotated: !!(player && player.classList.contains('pc-video-rotated')),
      playerOffset: player ? { width: player.offsetWidth, height: player.offsetHeight } : null,
      iframeOffset: iframe ? { width: iframe.offsetWidth, height: iframe.offsetHeight } : null,
      playerTransform: player ? getComputedStyle(player).transform : '',
      playerHidden: !player || player.hidden,
      iframeSrc: src,
      allow,
      allowFullscreen: !!(iframe && (iframe.allowFullscreen || iframe.hasAttribute('allowfullscreen'))),
      card: box(card),
      player: box(player),
      iframe: box(iframe),
      fsBtn: box(fsBtn),
      fsBtnText: fsBtn ? fsBtn.textContent.trim() : '',
      fsBtnHidden: !fsBtn || fsBtn.hidden || getComputedStyle(fsBtn).display === 'none',
      exitBtn: box(exitBtn),
      exitText: exitBtn ? exitBtn.textContent.trim() : '',
      headingVisible: !!(heading && getComputedStyle(heading).display !== 'none' && heading.getBoundingClientRect().height > 0),
      vw: window.innerWidth,
      vh: window.innerHeight,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  })()`);
}

async function openVideoCard(page) {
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
  await waitFor(page, 'document.getElementById("card") && document.getElementById("card").open && document.querySelector("#card .watchbtn")');
  await evaluate(page, `document.querySelector('#card .watchbtn').click()`);
  await waitFor(page, 'document.querySelector("#card .watchplayer iframe") && document.querySelector("#card .watchfsbtn") && !document.querySelector("#card .watchfsbtn").hidden');
}

function coversViewport(box, vw, vh, slack = 8) {
  return box && box.width >= vw - slack && box.height >= vh - slack && box.left <= slack && box.top <= slack;
}

async function tapSelector(page, selector) {
  const pt = await evaluate(page, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('missing ' + ${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  assert(pt.w >= 40 && pt.h >= 40, selector + ' should be a tappable 44px-class target, got ' + JSON.stringify(pt));
  await clickAt(page, pt.x, pt.y);
}

async function runMobileRotate(page) {
  await setViewport(page, 375, 812, true);
  await sleep(200);
  await openVideoCard(page);
  let state = await videoState(page);
  assert(state.open, '375x812: player card should stay open with video');
  assert(!state.playerHidden && state.iframe, '375x812: embedded video should be visible');
  assert(/playsinline=1/.test(state.iframeSrc) && /fs=1/.test(state.iframeSrc) && !/fs=0/.test(state.iframeSrc), '375x812: embed URL should allow inline play and fullscreen');
  assert(/fullscreen/.test(state.allow) && /autoplay/.test(state.allow) && /clipboard-write/.test(state.allow), '375x812: iframe allow list should include fullscreen');
  assert(state.allowFullscreen, '375x812: iframe should set allowfullscreen');
  assert(!state.fsBtnHidden && /Fullscreen/.test(state.fsBtnText), '375x812: Fullscreen button should be visible');
  assert(state.fsBtn && state.fsBtn.width >= 44 && state.fsBtn.height >= 44, '375x812: Fullscreen button should be tappable');
  assert(!state.fsActive, '375x812: portrait card should start in normal view');
  await saveShot(page, 'player-card-video-375x812.png');

  await setViewport(page, 812, 375, true);
  await sleep(450);
  state = await videoState(page);
  assert(state.open, '812x375: rotating sideways should keep the player card open');
  assert(state.fsActive && state.expanded, '812x375: landscape should expand the video stage');
  assert(coversViewport(state.card, state.vw, state.vh), '812x375: dialog should fill the landscape viewport, got ' + JSON.stringify(state.card));
  assert(coversViewport(state.player, state.vw, state.vh), '812x375: video stage should cover ~100% of 812x375, got ' + JSON.stringify(state.player));
  assert(!state.rotated, '812x375: auto landscape must not apply CSS 90-degree rotation');
  assert(state.playerOffset && state.playerOffset.width > state.playerOffset.height, '812x375: landscape stage should stay upright, got ' + JSON.stringify(state.playerOffset));
  assert(state.exitBtn && state.exitBtn.width >= 44 && /Back to Card/.test(state.exitText), '812x375: Back to Card should be visible');
  assert(!state.headingVisible, '812x375: card chrome should hide so it cannot clip the video');
  await saveShot(page, 'player-card-video-812x375.png');
  await saveShot(page, 'player-card-video-fs-812x375.png');

  await tapSelector(page, '#card .watchfsexit');
  await sleep(120);
  state = await videoState(page);
  assert(state.open, '812x375: Back to Card should not close the player card');
  assert(!state.fsActive && !state.expanded, '812x375: Back to Card should leave fullscreen for this landscape session');
  await sleep(300);
  state = await videoState(page);
  assert(!state.fsActive, '812x375: dismissed landscape fullscreen should not snap back immediately');

  await setViewport(page, 375, 812, true);
  await sleep(450);
  state = await videoState(page);
  assert(state.open && !state.fsActive, '375x812: rotating back to portrait should restore the normal player card');
  assert(state.headingVisible && !state.playerHidden, '375x812: portrait card should show heading and video again');
}

async function runPortraitButton(page) {
  await setViewport(page, 375, 812, true);
  await sleep(200);
  await openVideoCard(page);
  await tapSelector(page, '#card .watchfsbtn');
  await sleep(350);
  let state = await videoState(page);
  assert(state.open, '375x812 button: Fullscreen tap should keep the modal open');
  assert(state.fsActive && state.expanded, '375x812 button: Fullscreen tap should enter the full-viewport stage');
  assert(state.rotated, '375x812 button: portrait Fullscreen should apply the 90-degree horizontal stage when the OS stays portrait');
  assert(state.iframe && state.iframe.height >= 700 && state.iframe.width >= 350, '375x812 button: rotated video should span the long axis of the phone, got ' + JSON.stringify(state.iframe));
  assert(!(state.iframe.width <= 380 && state.iframe.height <= 220), '375x812 button: video must not stay a tiny 375x211 portrait box, got ' + JSON.stringify(state.iframe));
  assert(state.iframeOffset && state.iframeOffset.width >= 700 && state.iframeOffset.height >= 350, '375x812 button: iframe layout should be landscape edge-to-edge, got ' + JSON.stringify(state.iframeOffset));
  assert(state.playerOffset && state.playerOffset.width > state.playerOffset.height, '375x812 button: rotated stage layout should be wider than tall, got ' + JSON.stringify(state.playerOffset));
  assert(state.exitBtn && /Back to Card/.test(state.exitText), '375x812 button: Exit control should be visible');
  assert(state.exitBtn.width >= 40 && state.exitBtn.height >= 40, '375x812 button: Back to Card should stay tappable in the rotated stage, got ' + JSON.stringify(state.exitBtn));
  await saveShot(page, 'player-card-video-fs-375x812.png');

  await setViewport(page, 812, 375, true);
  await sleep(450);
  state = await videoState(page);
  assert(state.open && state.fsActive, '812x375 after portrait Fullscreen: landscape should keep fullscreen');
  assert(!state.rotated, '812x375 after portrait Fullscreen: .pc-video-rotated must be removed so the video is not double-rotated');
  assert(coversViewport(state.player, state.vw, state.vh, 12), '812x375 after portrait Fullscreen: video should fill 812x375 upright, got ' + JSON.stringify(state.player));
  assert(state.playerOffset && state.playerOffset.width > state.playerOffset.height, '812x375 after portrait Fullscreen: stage should be landscape without CSS rotation, got ' + JSON.stringify(state.playerOffset));
  await saveShot(page, 'player-card-video-fs-812x375-from-portrait.png');

  await setViewport(page, 375, 812, true);
  await sleep(450);
  state = await videoState(page);
  assert(state.open && state.fsActive && state.rotated, '375x812: rotating back to portrait during manual fullscreen should restore the 90-degree stage');
  assert(state.iframe && state.iframe.height >= 700 && state.iframe.width >= 350, '375x812: restored rotated video should again span the long axis, got ' + JSON.stringify(state.iframe));

  await tapSelector(page, '#card .watchfsexit');
  await sleep(200);
  state = await videoState(page);
  assert(state.open, '375x812 button: Exit should return to the player card without closing it');
  assert(!state.fsActive && !state.rotated && state.headingVisible, '375x812 button: Exit should restore card chrome and clear rotation');

  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(page, '!document.getElementById("card").open');
  state = await videoState(page);
  assert(!state.open && !state.rotated, '375x812: Escape should close the player card cleanly');
}

async function runDesktopAndBackdrop(page) {
  await setViewport(page, 1280, 800, false);
  await sleep(200);
  await openVideoCard(page);
  let state = await videoState(page);
  assert(state.open && !state.playerHidden && !state.fsBtnHidden, '1280x800: desktop card should show video and Fullscreen');
  assert(!state.overflowX, '1280x800: desktop card should not overflow horizontally');
  await saveShot(page, 'player-card-video-1280x800.png');

  await tapSelector(page, '#card .watchfsbtn');
  await sleep(250);
  state = await videoState(page);
  assert(state.open && state.fsActive, '1280x800: Fullscreen button should enter the video stage');
  assert(!state.rotated, '1280x800: desktop Fullscreen must not apply CSS 90-degree rotation');
  assert(coversViewport(state.player, state.vw, state.vh, 16), '1280x800: desktop Fullscreen should fill the viewport, got ' + JSON.stringify(state.player));
  await saveShot(page, 'player-card-video-fs-1280x800.png');
  await tapSelector(page, '#card .watchfsexit');
  await sleep(200);
  state = await videoState(page);
  assert(state.open && !state.fsActive && !state.rotated, '1280x800: Exit should restore the desktop player card');

  const backdrop = await evaluate(page, `(() => {
    const card = document.getElementById('card');
    const box = card.getBoundingClientRect();
    const candidates = [
      { x: 4, y: 4 },
      { x: window.innerWidth - 4, y: 4 },
      { x: 4, y: window.innerHeight - 4 },
    ];
    const hit = candidates.find(p => p.x < box.left - 1 || p.x > box.right + 1 || p.y < box.top - 1 || p.y > box.bottom + 1);
    if (!hit) throw new Error('no backdrop point outside the player card');
    return hit;
  })()`);
  await clickAt(page, backdrop.x, backdrop.y);
  await waitFor(page, '!document.getElementById("card").open');
  state = await videoState(page);
  assert(!state.open, '1280x800: clicking outside the player card should still close it');
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in UI files');
  if (!/watch-fs-active/.test(html)) throw new Error('player card fullscreen dialog class missing');
  if (!/pc-video-rotated/.test(html)) throw new Error('mobile portrait 90-degree fullscreen class missing');
  if (!/playsinline=1/.test(html) || !/fs=1/.test(html)) throw new Error('YouTube embed is missing playsinline=1 or fs=1');
  if (/watchEnterFs\(player,true\)/.test(html)) throw new Error('rotation still calls the old requestFullscreen helper');
  if (/stage=dlg\|\|player/.test(html)) throw new Error('Fullscreen still requests native fullscreen on the dialog');
  if (/watchRequestStageFs\(player\)/.test(html)) throw new Error('Fullscreen still requests native fullscreen on the rotated player');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 10333 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-card-video-chrome-${process.pid}`;
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--autoplay-policy=no-user-gesture-required',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const errors = [];
  const pageErrors = [];
  try {
    const version = await waitForCdp(debugPort);
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;
    const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/')}`, { method: 'PUT' }).then(r => r.json());
    const page = cdp(target.webSocketDebuggerUrl);
    await page.ready;
    page.on(msg => {
      if (msg.method === 'Runtime.exceptionThrown') {
        const text = (msg.params.exceptionDetails && (msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description || msg.params.exceptionDetails.text)) || 'exception';
        if (!isIgnorableConsole(text)) pageErrors.push(text);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        const text = (msg.params.args || []).map(a => a.value || a.description || '').join(' ');
        if (!isIgnorableConsole(text)) pageErrors.push(text);
      }
    });
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await setViewport(page, 1280, 800, false);
    await page.send('Page.navigate', { url: origin + '/' });
    await waitFor(page, 'typeof D !== "undefined" && D && D.prospects && D.prospects.length && document.getElementById("startSettings") && !document.getElementById("startSettings").disabled');

    await runMobileRotate(page);
    await runPortraitButton(page);
    await runDesktopAndBackdrop(page);

    if (pageErrors.length) throw new Error('console errors: ' + pageErrors.join(' | '));

    page.close();
    browser.close();
    console.log('ok    player card video: portrait Fullscreen rotates edge-to-edge, landscape stays upright, Exit restores the card, desktop Fullscreen has no CSS rotation');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR player card video:', e);
    process.exit(1);
  }
}

main();
