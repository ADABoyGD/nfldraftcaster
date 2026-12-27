#!/usr/bin/env node
// Headless Chrome checks for Trade-Up Builder pre-draft and mid-draft target picks.
const { spawn } = require('child_process');
const { existsSync, mkdirSync, writeFileSync, readFileSync } = require('fs');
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

async function debug(page) {
  return evaluate(page, 'window.__draftDebug && window.__draftDebug()');
}

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function screenshot(page, name) {
  mkdirSync(artifacts, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  const file = join(artifacts, name);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return file;
}

async function chooseTeam(page, team, rounds) {
  await evaluate(page, `(() => {
    localStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = ${JSON.stringify(String(rounds))};
    document.getElementById('rounds').dispatchEvent(new Event('change'));
    document.getElementById('speed').value = '3100';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('3100');
    return true;
  })()`);
}

async function startDraft(page, team, rounds) {
  await chooseTeam(page, team, rounds);
  await evaluate(page, `(() => {
    document.getElementById('startSettings').click();
    const s = window.__dcGetState && window.__dcGetState();
    if (s) {
      s.paused = true;
      if (typeof stopDraftTimers === 'function') stopDraftTimers();
      if (typeof syncPauseBtn === 'function') syncPauseBtn();
    }
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
}

async function pauseIfLive(page) {
  await evaluate(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (s && !s.paused && !s.done) document.getElementById('pause').click();
    return true;
  })()`);
}

async function openBuilder(page) {
  await evaluate(page, 'openTradeUpBuilder()');
  await waitFor(page, 'document.getElementById("tradeUpModal") && document.getElementById("tradeUpModal").open');
}

async function builderSnapshot(page) {
  return evaluate(page, `(() => {
    const sel = document.getElementById('tradeUpTarget');
    const send = document.getElementById('sendTradeUpBtn');
    const options = [...(sel ? sel.options : [])].map(o => ({value: o.value, text: o.textContent, disabled: o.disabled}));
    return {
      open: !!(document.getElementById('tradeUpModal') && document.getElementById('tradeUpModal').open),
      lead: (document.getElementById('tradeUpLead') || {}).textContent || '',
      optionCount: options.length,
      options,
      disabled: !!(sel && sel.disabled),
      value: sel ? sel.value : '',
      recvPicks: [...document.querySelectorAll('#tradeUpReceive input[data-pick]')].map(x => +x.dataset.pick),
      givePicks: [...document.querySelectorAll('#tradeUpGive input[data-pick]')].map(x => +x.dataset.pick),
      recvFutures: [...document.querySelectorAll('#tradeUpReceive input[data-future-id]')].map(x => x.dataset.futureId),
      giveFutures: [...document.querySelectorAll('#tradeUpGive input[data-future-id]')].map(x => x.dataset.futureId),
      chart: (document.getElementById('tradeUpChart') || {}).innerText || '',
      sendDisabled: !!(send && send.disabled),
      started: document.body.classList.contains('draft-started')
    };
  })()`);
}

async function forceAcceptingOffer(page) {
  return evaluate(page, `(() => {
    const targets = upcomingTradeUpTargets().map(p => ({o: p.o, team: p.team, r: p.r}));
    for (const target of targets) {
      const sel = document.getElementById('tradeUpTarget');
      sel.value = String(target.o);
      refreshTradeUpTarget();
      paintTradeUpMath();
      let liveTarget = (window.__dcGetState() || window.__preDraftDebug()).picks.find(p => p.o === target.o);
      let deal = readTradeUpDeal();
      let w = tradeUpWillingness(deal, liveTarget);
      if (w.band !== 'accept') {
        const extras = [...document.querySelectorAll('#tradeUpGive input[data-pick], #tradeUpGive input[data-future-id]')].filter(inp => !inp.disabled);
        for (const inp of extras) {
          inp.checked = true;
          inp.dispatchEvent(new Event('change'));
          paintTradeUpMath();
          deal = readTradeUpDeal();
          w = tradeUpWillingness(deal, liveTarget);
          if (w.band === 'accept') break;
        }
      }
      if (w.band === 'accept') {
        sendTradeUpOffer();
        const s = window.__dcGetState && window.__dcGetState();
        if (s) {
          s.paused = true;
          if (typeof stopDraftTimers === 'function') stopDraftTimers();
          if (typeof syncPauseBtn === 'function') syncPauseBtn();
        }
        return {ok: true, target: target.o, partner: target.team, deal};
      }
    }
    return {ok: false, msg: document.getElementById('tradeUpMsg').textContent, targets: targets.map(t => t.o)};
  })()`);
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9833 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-tradeup-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("start") && document.getElementById("start").textContent === "Start Draft" && typeof openTradeUpBuilder === "function"');
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e))); const _ce=console.error; console.error=function(){window.__consoleErrors.push([].map.call(arguments,String).join(" ")); return _ce.apply(console, arguments)}');

    await chooseTeam(page, 'CLE', 7);
    await evaluate(page, 'document.getElementById("proposeBtn").click()');
    await waitFor(page, 'document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && !document.getElementById("v2").classList.contains("roomhidden")');
    await evaluate(page, 'document.getElementById("counter").click()');
    await waitFor(page, 'document.getElementById("tradeUpModal") && document.getElementById("tradeUpModal").open');
    let pre = await builderSnapshot(page);
    assert(!pre.started, 'pre-draft Trade-Up Builder should open before Start Draft');
    assert(!/Start a draft first/.test(pre.lead), 'pre-draft builder should not ask the user to start a draft first: ' + pre.lead);
    assert(pre.optionCount > 0 && !pre.disabled, 'pre-draft Target pick should list earlier CPU picks: ' + JSON.stringify(pre.options));
    assert(pre.options.every(o => +o.value < 16), 'CLE pre-draft targets should be ahead of pick 16: ' + JSON.stringify(pre.options.map(o => o.value)));
    assert(pre.recvPicks.length > 0, 'pre-draft You Receive should list the partner 2027 picks');
    assert(pre.givePicks.includes(16) || pre.givePicks.length > 0, 'pre-draft You Give should list CLE 2027 picks: ' + JSON.stringify(pre.givePicks));
    assert(pre.giveFutures.length > 0, 'pre-draft You Give should list 2028 futures');
    assert(/You receive/.test(pre.chart) && /You give/.test(pre.chart), 'pre-draft trade chart should price the starter package: ' + pre.chart);
    assert(!pre.sendDisabled, 'Send Offer should enable once a target and offered capital are selected');
    await screenshot(page, 'trade-up-builder-predraft.png');

    const chartBefore = pre.chart;
    await evaluate(page, `(() => {
      const box = [...document.querySelectorAll('#tradeUpGive input[data-pick], #tradeUpGive input[data-future-id]')].find(inp => !inp.disabled);
      if (!box) throw new Error('missing give-side pick or future');
      box.checked = !box.checked;
      box.dispatchEvent(new Event('change'));
      paintTradeUpMath();
      return true;
    })()`);
    const afterToggle = await builderSnapshot(page);
    assert(afterToggle.chart !== chartBefore, 'trade chart math should update as picks are toggled');

    await evaluate(page, `(() => {
      document.querySelectorAll('#tradeUpGive input[data-pick], #tradeUpGive input[data-future-id], #tradeUpGive input[data-vet-id]').forEach(inp => {
        if (!inp.disabled) { inp.checked = false; inp.dispatchEvent(new Event('change')); }
      });
      paintTradeUpMath();
      return true;
    })()`);
    const emptied = await builderSnapshot(page);
    assert(emptied.sendDisabled, 'Send Offer should disable when no offered capital is selected');

    await evaluate(page, 'refreshTradeUpTarget()');
    const preOffer = await forceAcceptingOffer(page);
    assert(preOffer && preOffer.ok, 'pre-draft Send Offer should be able to complete a trade-up: ' + JSON.stringify(preOffer));
    await waitFor(page, '!document.getElementById("tradeUpModal").open');
    const preBoard = await evaluate(page, 'window.__preDraftDebug && window.__preDraftDebug()');
    assert(preBoard && (preBoard.userTrades || []).length >= 1, 'accepted pre-draft trade should stay on the setup board');
    const acquired = (preBoard.picks || []).find(p => p.o === preOffer.target);
    assert(acquired && acquired.team === 'CLE', 'pre-draft trade should move the target pick to CLE: ' + JSON.stringify(acquired));

    await evaluate(page, `(() => {
      document.getElementById('startSettings').click();
      const s = window.__dcGetState && window.__dcGetState();
      if (s) {
        s.paused = true;
        if (typeof stopDraftTimers === 'function') stopDraftTimers();
        if (typeof syncPauseBtn === 'function') syncPauseBtn();
      }
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await pauseIfLive(page);
    let live = await debug(page);
    const startedPick = (live.picks || []).find(p => p.o === preOffer.target);
    assert(startedPick && startedPick.team === 'CLE', 'Start Draft should apply the accepted pre-draft trade: ' + JSON.stringify(startedPick));
    assert((live.userTrades || []).length >= 1, 'Start Draft should keep the pre-draft trade log');

    await evaluate(page, 'document.getElementById("restartBtn").click()');
    await waitFor(page, '!document.body.classList.contains("draft-started") && document.getElementById("startSettings")');

    await chooseTeam(page, 'MIA', 7);
    await openBuilder(page);
    const mia = await builderSnapshot(page);
    assert(mia.disabled && mia.optionCount === 1 && /No earlier picks left/.test(mia.options[0].text), 'MIA owns pick 1, so Target pick should show a disabled placeholder: ' + JSON.stringify(mia));
    assert(mia.sendDisabled, 'Send Offer should stay disabled when no earlier target exists');
    await evaluate(page, 'closeTradeUpModal(true)');

    await startDraft(page, 'DAL', 7);
    await pauseIfLive(page);
    await openBuilder(page);
    let mid = await builderSnapshot(page);
    assert(mid.optionCount > 0 && !mid.disabled, 'mid-draft Target pick should list earlier CPU picks: ' + JSON.stringify(mid.options));
    assert(mid.options.every(o => +o.value < 17), 'DAL mid-draft targets should be ahead of pick 17: ' + JSON.stringify(mid.options.map(o => o.value)));
    assert(mid.recvPicks.length > 0 && mid.givePicks.length > 0, 'mid-draft You Receive and You Give should populate');
    assert(/You receive/.test(mid.chart), 'mid-draft trade chart should update: ' + mid.chart);
    await screenshot(page, 'trade-up-builder-middraft.png');

    const midChart = mid.chart;
    await evaluate(page, `(() => {
      const box = [...document.querySelectorAll('#tradeUpGive input[data-pick]')].find(inp => !inp.disabled);
      if (!box) throw new Error('missing mid-draft give pick');
      box.checked = !box.checked;
      box.dispatchEvent(new Event('change'));
      paintTradeUpMath();
      return true;
    })()`);
    const midToggle = await builderSnapshot(page);
    assert(midToggle.chart !== midChart, 'mid-draft chart math should update as picks are toggled');
    await evaluate(page, 'refreshTradeUpTarget()');
    const midOffer = await forceAcceptingOffer(page);
    assert(midOffer && midOffer.ok, 'mid-draft Send Offer should complete a trade-up: ' + JSON.stringify(midOffer));
    await waitFor(page, '!document.getElementById("tradeUpModal").open');
    await evaluate(page, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      if (s) {
        s.paused = true;
        if (typeof stopDraftTimers === 'function') stopDraftTimers();
        if (typeof syncPauseBtn === 'function') syncPauseBtn();
      }
      return true;
    })()`);
    live = await debug(page);
    assert((live.picks || []).find(p => p.o === midOffer.target).team === 'DAL', 'mid-draft trade should move the target pick to DAL');

    await evaluate(page, 'document.getElementById("undoBtn").click()');
    live = await debug(page);
    assert((live.picks || []).find(p => p.o === midOffer.target).team === midOffer.partner, 'Undo should restore the traded target pick');
    await pauseIfLive(page);
    await openBuilder(page);
    mid = await builderSnapshot(page);
    assert(mid.optionCount > 0 && !mid.disabled, 'Target pick should still populate after undo: ' + JSON.stringify(mid.options));
    await evaluate(page, 'closeTradeUpModal(true)');

    await evaluate(page, 'window.__beforeReload = 1');
    await page.send('Page.reload');
    await sleep(200);
    await waitFor(page, '!window.__beforeReload && window.__draftDebug && window.__draftDebug()');
    await pauseIfLive(page);
    await openBuilder(page);
    mid = await builderSnapshot(page);
    assert(mid.optionCount > 0 && !mid.disabled, 'Target pick should still populate after reload: ' + JSON.stringify(mid.options));
    await evaluate(page, 'closeTradeUpModal(true)');

    await evaluate(page, `(() => {
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      const s = window.__dcGetState();
      if (s && s.paused) document.getElementById('pause').click();
      return true;
    })()`);
    await waitFor(page, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      if (!s) return false;
      return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
    })()`, 25000);
    await pauseIfLive(page);
    await openBuilder(page);
    const onClock = await builderSnapshot(page);
    assert(onClock.disabled && /No earlier picks left/.test((onClock.options[0] || {}).text || ''), 'on the clock with no earlier picks, Target pick should show a disabled placeholder: ' + JSON.stringify(onClock));
    assert(onClock.sendDisabled, 'Send Offer should disable on the clock when no earlier target remains');
    await evaluate(page, 'closeTradeUpModal(false)');

    await evaluate(page, `(() => {
      const s = window.__dcGetState();
      if (!s) throw new Error('missing live state');
      while (s.idx < s.picks.length && s.picks[s.idx].r < 5) s.idx++;
      s.paused = true;
      if (typeof renderAll === 'function') renderAll();
      return s.idx;
    })()`);
    live = await debug(page);
    assert(live.picks[live.idx] && live.picks[live.idx].r >= 5, 'late-round setup should land in round 5 or later');
    await openBuilder(page);
    const late = await builderSnapshot(page);
    const lateTargets = await evaluate(page, 'upcomingTradeUpTargets().map(p => p.o)');
    if (lateTargets.length) {
      assert(late.optionCount === lateTargets.length && !late.disabled, 'late-round Target pick should list remaining earlier CPU picks: ' + JSON.stringify(late));
    } else {
      assert(late.disabled && /No earlier picks left/.test((late.options[0] || {}).text || ''), 'late-round builder should show a placeholder when no earlier picks remain: ' + JSON.stringify(late));
    }
    await evaluate(page, 'closeTradeUpModal(false)');

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    const real = (cons || []).filter(x => !/favicon|Download the React DevTools/i.test(x));
    assert(!real.length, 'console errors: ' + real.join(' | '));

    page.close();
    browser.close();
    console.log('ok    trade-up browser: pre-draft targets, chart math, Send Offer, start applies trade, mid-draft, undo, reload, late rounds');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR trade-up browser:', e);
    process.exit(1);
  }
}

main();
