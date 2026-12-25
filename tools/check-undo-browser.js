#!/usr/bin/env node
// Headless Chrome checks that Undo Pick rewinds any team's selection.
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

async function debug(page) {
  return evaluate(page, 'window.__draftDebug && window.__draftDebug()');
}

async function startDraft(page, team, rounds) {
  await evaluate(page, `(() => {
    localStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = ${JSON.stringify(String(rounds))};
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    document.getElementById('start').click();
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && window.__draftDebug().idx >= 0 && document.body.classList.contains("draft-started")');
}

async function waitUntilClockOrDone(page) {
  await waitFor(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (!s) return false;
    if (s.done) return true;
    return !!(s.cur && s.cur.team === s.team);
  })()`, 20000);
}

async function clickUndo(page) {
  await evaluate(page, `(() => {
    const btn = document.getElementById('undoBtn');
    if (!btn || btn.disabled) throw new Error('Undo button is disabled');
    btn.click();
    return true;
  })()`);
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (!/function makePick\([\s\S]*?pushUndoSnapshot\(\);/.test(html)) {
    throw new Error('makePick must snapshot every pick so Undo works for CPU teams');
  }

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9533 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-undo-chrome-${process.pid}`;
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
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.send('Page.navigate', { url: origin + '/' });
    await waitFor(page, 'document.getElementById("start") && document.getElementById("start").textContent === "Start Draft"');

    // CPU / other-team picks: Dallas is not on the clock at No. 1.
    await startDraft(page, 'DAL', 1);
    await waitUntilClockOrDone(page);
    let state = await debug(page);
    assert(state.log.length >= 1, 'CPU teams should have made picks before Dallas is on the clock');
    assert(state.log.every(x => x.team !== 'DAL') || state.cur.team === 'DAL', 'early picks should belong to other teams');
    const undoEnabled = await evaluate(page, '!document.getElementById("undoBtn").disabled && !document.getElementById("undoBtn").hidden');
    assert(undoEnabled, 'Undo Pick should enable after another team makes a pick');
    const phoneEnabled = await evaluate(page, '!document.getElementById("phoneUndoBtn").disabled');
    assert(phoneEnabled, 'phone Undo Pick should enable after another team makes a pick');

    const beforeCpuUndo = state;
    const lastCpu = beforeCpuUndo.log[beforeCpuUndo.log.length - 1];
    await clickUndo(page);
    state = await debug(page);
    assert(state.paused, 'undo should pause auto-sim so the CPU does not immediately re-pick');
    assert(state.idx === beforeCpuUndo.idx - 1, `undo should reset the pick pointer, got idx ${state.idx}`);
    assert(state.log.length === beforeCpuUndo.log.length - 1, 'undo should remove the last pick from the log');
    assert(!state.taken.includes(lastCpu.rank), 'undone prospect should return to the available pool');
    assert(state.cur && state.cur.o === lastCpu.pick, 'current pick should be the undone selection');
    assert(state.cur.team === lastCpu.team, 'undone pick should still belong to the team that made it');
    const boardHasPlayer = await evaluate(page, `!!document.querySelector('#board a[onclick*="card(${lastCpu.rank})"], .bestcard[data-rank="${lastCpu.rank}"]')`);
    assert(boardHasPlayer, 'undone prospect should reappear on the available board');
    await sleep(700);
    const afterWait = await debug(page);
    assert(afterWait.idx === state.idx && afterWait.log.length === state.log.length, 'CPU should not re-pick while undo pause is held');

    // Step back through more consecutive picks from different teams.
    const teamsSeen = new Set([lastCpu.team]);
    for (let i = 0; i < 4; i++) {
      const snap = await debug(page);
      if (!snap.log.length) break;
      const last = snap.log[snap.log.length - 1];
      teamsSeen.add(last.team);
      await clickUndo(page);
      const next = await debug(page);
      assert(next.idx === snap.idx - 1, 'multi-pick undo should step the pointer back one selection');
      assert(!next.taken.includes(last.rank), 'each undo should restore that prospect');
      assert(next.paused, 'each undo should keep the draft paused');
    }
    assert(teamsSeen.size >= 2, 'multi-pick undo should walk back across more than one team');

    // Resume, make a user pick, then rewind later CPU picks before the user pick.
    await evaluate(page, 'document.getElementById("pause").click()');
    await waitUntilClockOrDone(page);
    state = await debug(page);
    assert(state.cur && state.cur.team === 'DAL', 'Dallas should be on the clock after resume');
    const userRank = await evaluate(page, `(() => {
      const btn = document.querySelector('#board button[onclick^="draft("]');
      if (btn) { btn.click(); return +btn.getAttribute('onclick').match(/draft\\((\\d+)\\)/)[1]; }
      const cardBtn = document.querySelector('.bestcard .draftbtn');
      if (cardBtn) { cardBtn.click(); return +cardBtn.closest('.bestcard').dataset.rank; }
      throw new Error('no draft button');
    })()`);
    await waitFor(page, `window.__draftDebug().haul.some(x => x.rank === ${userRank})`);
    await waitUntilClockOrDone(page);
    state = await debug(page);
    assert(state.haul.some(x => x.rank === userRank), 'user pick should land in the haul');
    assert(state.log.length > 1, 'CPU teams should continue after the user selection');
    const haulWithUser = state.haul.length;
    const gradesWithUser = state.grades.length;
    let cpuUndos = 0;
    while (true) {
      const snap = await debug(page);
      const last = snap.log[snap.log.length - 1];
      if (!last || last.rank === userRank) break;
      assert(last.team !== 'DAL', 'picks after the user selection should belong to other teams until the next Dallas pick');
      await clickUndo(page);
      const next = await debug(page);
      assert(next.paused, 'undoing a CPU pick should pause the draft');
      assert(next.haul.length === haulWithUser, 'undoing a later CPU pick should leave the user haul intact');
      assert(next.grades.length === gradesWithUser, 'undoing a later CPU pick should leave user grades intact');
      cpuUndos++;
      if (cpuUndos > 40) throw new Error('too many CPU undos while walking back to the user pick');
    }
    assert(cpuUndos >= 1, 'there should be at least one CPU pick to undo after the user selection');
    await clickUndo(page);
    state = await debug(page);
    assert(state.paused, 'undoing a user pick should pause the draft');
    assert(state.haul.length === haulWithUser - 1, 'undoing a user pick should remove it from the haul');
    assert(state.grades.length === gradesWithUser - 1, 'undoing a user pick should rewind class grades');
    assert(!state.taken.includes(userRank), 'undone user prospect should return to the pool');
    assert(!state.haul.some(x => x.rank === userRank), 'undone user prospect should leave the haul');
    assert(state.cur && state.cur.team === 'DAL', 'after undoing the user pick, Dallas should be on the clock again');

    const undoDisabledAtStart = await evaluate(page, `(() => {
      document.getElementById('restartBtn').click();
      return document.getElementById('phoneUndoBtn').disabled;
    })()`);
    assert(undoDisabledAtStart, 'Undo should disable again after restart, before any pick');

    page.close();
    browser.close();
    console.log('ok    undo browser: user picks, CPU picks, multi-team step-back, pause, haul/grades');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR undo:', e);
    process.exit(1);
  }
}

main();
