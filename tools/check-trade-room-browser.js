#!/usr/bin/env node
// Headless Chrome checks for Trade Room acquired picks, chaining, and end-of-draft recap.
const { spawn } = require('child_process');
const { existsSync, mkdirSync, writeFileSync } = require('fs');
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
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-trade-room-shots';
  mkdirSync(dir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  return path;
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
    document.getElementById('startSettings').click();
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
}

async function waitUntilClockOrDone(page) {
  await waitFor(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (!s) return false;
    if (s.done) return true;
    return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
  })()`, 25000);
}

async function pauseDraft(page) {
  await evaluate(page, `(() => {
    const s = window.__draftDebug();
    if (s && !s.paused && !s.done) document.getElementById('pause').click();
    return true;
  })()`);
}

async function openTradeRoom(page) {
  await evaluate(page, `(() => {
    const panel = document.getElementById('v2');
    if (!panel || panel.classList.contains('roomhidden') || panel.dataset.room !== 'trade') {
      const desk = document.getElementById('tradeRoomBtn');
      const phone = document.getElementById('phoneTradeRoomBtn');
      (desk && desk.offsetParent !== null ? desk : phone || desk).click();
    }
    if (typeof renderTradeRoom === 'function') renderTradeRoom();
    return true;
  })()`);
  await waitFor(page, 'document.querySelector("#tradeRoom .tradechip, #tradeRoom .tradepartner")');
}

async function draftBest(page) {
  await evaluate(page, `(() => {
    const btn = document.querySelector('#board button[onclick^="draft("], .bestcard .draftbtn');
    if (!btn) throw new Error('no draft button');
    btn.click();
    return true;
  })()`);
}

async function finishFast(page) {
  for (let i = 0; i < 280; i++) {
    const s = await debug(page);
    if (s.done) return s;
    if (s.paused) {
      await evaluate(page, 'document.getElementById("pause").click()');
      await sleep(40);
      continue;
    }
    if (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)) await draftBest(page);
    else await evaluate(page, 'typeof run === "function" && run(true)');
    await sleep(30);
  }
  throw new Error('draft did not finish');
}

async function buildAcceptedTrade(page, opts) {
  return evaluate(page, `(() => {
    const opts = ${JSON.stringify(opts || {})};
    if (typeof renderTradeRoom === 'function') renderTradeRoom();
    const s = window.__dcGetState();
    const clock = s.picks[s.idx];
    const partners = [...document.querySelectorAll('#tradeRoom [data-partner]')].map(b => b.dataset.partner);
    const tryPartner = partner => {
      const btn = document.querySelector('#tradeRoom [data-partner="' + partner + '"]');
      if (btn) btn.click();
      const giveChips = [...document.querySelectorAll('#tradeRoomGive .tradechip')];
      const getChips = [...document.querySelectorAll('#tradeRoomGet .tradechip')];
      giveChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      getChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      const givePick = opts.givePick != null
        ? giveChips.find(ch => ch.dataset.kind === 'pick' && +ch.dataset.id === opts.givePick)
        : giveChips.find(ch => ch.dataset.kind === 'pick' && clock && +ch.dataset.id === clock.o)
          || giveChips.find(ch => ch.dataset.kind === 'pick');
      const giveFut = opts.giveFuture
        ? giveChips.find(ch => ch.dataset.kind === 'future' && ch.dataset.id === opts.giveFuture)
        : null;
      if (opts.givePick != null && !givePick) return null;
      if (opts.giveFuture && !giveFut) return null;
      if (givePick) givePick.click();
      if (giveFut) giveFut.click();
      const getFut = getChips.find(ch => ch.dataset.kind === 'future');
      if (opts.needFuture && !getFut) return null;
      if (opts.needFuture && getFut) getFut.click();
      const getPicks = getChips.filter(ch => ch.dataset.kind === 'pick');
      if (opts.needPick && !getPicks.length) return null;
      for (const chip of getPicks) {
        if (chip.getAttribute('aria-pressed') !== 'true') chip.click();
        const deal = readTradeRoomDeal();
        const will = roomTradeWillingness(deal);
        const has2027 = !opts.needPick || deal.getPicks.length;
        const has2028 = !opts.needFuture || deal.getFutures.length;
        if (will.band === 'accept' && has2027 && has2028 && dealHasGive(deal)) {
          return { partner, deal, will: will.label, giveText: document.getElementById('tradeRoomGive').innerText, getText: document.getElementById('tradeRoomGet').innerText };
        }
      }
      return null;
    };
    for (const partner of partners) {
      const hit = tryPartner(partner);
      if (hit) return hit;
    }
    return { ok: false, msg: document.getElementById('tradeRoomWillNote') && document.getElementById('tradeRoomWillNote').textContent, partners };
  })()`);
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9733 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-trade-room-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && document.getElementById("startSettings").textContent === "Start Draft" && typeof renderTradeRoom === "function"', 30000);
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e)));');

    await startDraft(page, 'SIM', 1);
    await evaluate(page, 'document.getElementById("restartBtn").click()');
    await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && document.getElementById("startSettings").textContent === "Start Draft"');
    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      return true;
    })()`);
    const afterSimAllRestart = await evaluate(page, `(() => {
      const btn = document.getElementById('proposeBtn');
      return {
        team: document.getElementById('team').value,
        simAll: document.body.classList.contains('sim-all'),
        pointerEvents: btn ? getComputedStyle(btn).pointerEvents : null
      };
    })()`);
    assert(afterSimAllRestart.team === 'DAL' && !afterSimAllRestart.simAll && afterSimAllRestart.pointerEvents !== 'none', 'after Sim All restart, selecting DAL should make Propose trade clickable: ' + JSON.stringify(afterSimAllRestart));

    await startDraft(page, 'DAL', 7);
    await waitUntilClockOrDone(page);
    await pauseDraft(page);
    await openTradeRoom(page);

    const meter = await evaluate(page, `({
      partners: document.querySelectorAll('#tradeRoom [data-partner]').length,
      clockBtn: !!document.querySelector('#tradeRoom [data-trade-jump="clock"]'),
      give2027: document.querySelectorAll('#tradeRoomGive .tradechip[data-kind="pick"]').length,
      give2028: document.querySelectorAll('#tradeRoomGive .tradechip[data-kind="future"]').length,
      will: document.getElementById('tradeRoomWillLabel') && document.getElementById('tradeRoomWillLabel').textContent
    })`);
    assert(meter.partners >= 1 && meter.clockBtn, 'Trade Room should offer one-click partner selection: ' + JSON.stringify(meter));
    assert(meter.give2027 >= 1 && meter.give2028 >= 7, 'Trade Room should list owned 2027 and 2028 picks: ' + JSON.stringify(meter));

    const first = await buildAcceptedTrade(page, { needPick: true, needFuture: true });
    assert(first && first.deal, 'should build a trade-down that acquires a 2027 pick and a 2028 pick: ' + JSON.stringify(first));
    const acquiredPick = first.deal.getPicks[0];
    const acquiredFut = first.deal.getFutures[0];
    await evaluate(page, 'proposeTradeRoom()');
    await waitFor(page, 'window.__draftDebug() && (window.__draftDebug().userTrades || []).length >= 1');

    let state = await debug(page);
    const ownedPick = state.picks.find(p => p.o === acquiredPick);
    const ownedFut = (state.futureAssets || []).find(a => a.id === acquiredFut);
    assert(ownedPick && ownedPick.team === 'DAL', 'acquired 2027 pick should move to DAL: ' + JSON.stringify(ownedPick));
    assert(ownedFut && ownedFut.owner === 'DAL', 'acquired 2028 pick should move to DAL: ' + JSON.stringify(ownedFut));

    const remaining = await evaluate(page, 'document.getElementById("remaining").innerText');
    assert(remaining.includes('#' + acquiredPick), 'Remaining Picks should show the acquired 2027 pick: ' + remaining);
    assert(/2028 R\d \(via /.test(remaining), 'Remaining Picks should show the acquired 2028 pick with via: ' + remaining);

    await openTradeRoom(page);
    const afterFirst = await evaluate(page, `(() => {
      const give = document.getElementById('tradeRoomGive').innerText;
      const pickChip = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"][data-id="${acquiredPick}"]');
      const futChip = document.querySelector('#tradeRoomGive .tradechip[data-kind="future"][data-id="${acquiredFut}"]');
      return { give, pick: !!pickChip, fut: !!futChip, pickLabel: pickChip && pickChip.innerText, futLabel: futChip && futChip.innerText };
    })()`);
    assert(afterFirst.pick, 'Trade Room should list the acquired 2027 pick immediately: ' + JSON.stringify(afterFirst));
    assert(afterFirst.fut, 'Trade Room should list the acquired 2028 pick immediately: ' + JSON.stringify(afterFirst));
    assert(/via /.test(afterFirst.futLabel || ''), 'acquired 2028 chip should show via origin: ' + afterFirst.futLabel);

    await screenshot(page, 'trade-room-acquired-picks-1280.png');
    await setViewport(page, 375, 720, true);
    await sleep(200);
    await openTradeRoom(page);
    const mobileRoom = await evaluate(page, `(() => {
      const room = document.getElementById('v2');
      const r = room && room.getBoundingClientRect();
      const restart = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn');
      const rr = restart && restart.getBoundingClientRect();
      return {
        roomRight: r && r.right,
        width: window.innerWidth,
        restart: !!(rr && rr.width > 0 && rr.right <= window.innerWidth + 1),
        give: document.getElementById('tradeRoomGive') && document.getElementById('tradeRoomGive').innerText
      };
    })()`);
    assert(mobileRoom.roomRight <= mobileRoom.width + 1, 'Trade Room should not clip at 375px: ' + JSON.stringify(mobileRoom));
    assert(mobileRoom.restart, 'Restart should stay visible at 375px');
    assert(mobileRoom.give && mobileRoom.give.includes('#' + acquiredPick), 'mobile Trade Room should still show the acquired pick: ' + mobileRoom.give);
    await screenshot(page, 'trade-room-acquired-picks-375.png');
    await setViewport(page, 1280, 800, false);
    await sleep(150);

    await evaluate(page, 'document.getElementById("undoBtn").click()');
    state = await debug(page);
    const undonePick = state.picks.find(p => p.o === acquiredPick);
    const undoneFut = (state.futureAssets || []).find(a => a.id === acquiredFut);
    assert(undonePick && undonePick.team !== 'DAL', 'Undo should return the acquired 2027 pick: ' + JSON.stringify(undonePick));
    assert(undoneFut && undoneFut.owner !== 'DAL', 'Undo should return the acquired 2028 pick: ' + JSON.stringify(undoneFut));

    await pauseDraft(page);
    await openTradeRoom(page);
    const redo = await buildAcceptedTrade(page, { needPick: true, needFuture: true });
    assert(redo && redo.deal, 'should rebuild the trade-down after Undo: ' + JSON.stringify(redo));
    const pick2 = redo.deal.getPicks[0];
    const fut2 = redo.deal.getFutures[0];
    await evaluate(page, 'proposeTradeRoom()');
    await waitFor(page, `window.__draftDebug().picks.find(p => p.o === ${pick2}) && window.__draftDebug().picks.find(p => p.o === ${pick2}).team === 'DAL'`);

    await openTradeRoom(page);
    const second = await buildAcceptedTrade(page, { givePick: pick2, giveFuture: fut2, needPick: true });
    assert(second && second.deal, 'acquired picks should be usable in a second Trade Room deal: ' + JSON.stringify(second));
    assert(second.deal.givePicks.includes(pick2), 'second trade should send the acquired 2027 pick');
    assert(second.deal.giveFutures.includes(fut2), 'second trade should send the acquired 2028 pick');
    await evaluate(page, 'proposeTradeRoom()');
    await waitFor(page, '(window.__draftDebug().userTrades || []).length >= 2');
    state = await debug(page);
    const movedPick = state.picks.find(p => p.o === pick2);
    const movedFut = (state.futureAssets || []).find(a => a.id === fut2);
    assert(movedPick && movedPick.team !== 'DAL', 'second trade should move the acquired 2027 pick out: ' + JSON.stringify(movedPick));
    assert(movedFut && movedFut.owner !== 'DAL', 'second trade should move the acquired 2028 pick out: ' + JSON.stringify(movedFut));

    // Re-acquire a 2028 pick so the recap can list 2028 Picks Picked Up.
    await openTradeRoom(page);
    const third = await buildAcceptedTrade(page, { needFuture: true, needPick: true });
    assert(third && third.deal, 'should acquire a 2028 pick again for the recap: ' + JSON.stringify(third));
    await evaluate(page, 'proposeTradeRoom()');
    await waitFor(page, '(window.__draftDebug().userTrades || []).length >= 3');
    const recapFut = third.deal.getFutures[0];

    await evaluate(page, `(() => {
      const panel = document.getElementById('v2');
      if (panel && !panel.classList.contains('roomhidden') && typeof closeRoom === 'function') closeRoom();
      return true;
    })()`);
    await finishFast(page);
    await waitFor(page, 'document.getElementById("draftComplete") && !document.getElementById("draftComplete").classList.contains("roomhidden")');

    const recap = await evaluate(page, `(() => ({
      grade: document.getElementById('dcGrade').textContent,
      summary: document.getElementById('dcSummary').textContent,
      picks: document.getElementById('dcPickGrades') && document.getElementById('dcPickGrades').innerText,
      capital: document.getElementById('dcFutureCapital') && document.getElementById('dcFutureCapital').innerText,
      trades: document.getElementById('dcTrades') && document.getElementById('dcTrades').innerText,
      tradesHidden: !!(document.getElementById('dcTrades') && document.getElementById('dcTrades').hidden),
      haul: (window.__draftDebug().haul || []).length,
      userTrades: (window.__draftDebug().userTrades || []).slice()
    }))()`);
    assert(/^[ABCDF]/.test(recap.grade || ''), 'End-of-draft screen should show an overall grade: ' + recap.grade);
    assert(/Pick-by-Pick Grades/.test(recap.picks || ''), 'End-of-draft screen should show pick-by-pick grades: ' + recap.picks);
    assert(recap.haul >= 1 && (recap.picks.match(/R\d #\d+/g) || []).length >= recap.haul, 'every drafted player should have a pick grade row: ' + recap.picks);
    assert(/2028 Picks Picked Up/.test(recap.capital || ''), 'End-of-draft screen should list 2028 picks picked up: ' + recap.capital);
    assert(!recap.tradesHidden && /Your trades/.test(recap.trades || ''), 'End-of-draft recap should list accepted user trades: ' + recap.trades);
    assert((recap.userTrades || []).length >= 1 && recap.userTrades.every(line => (recap.trades || '').includes(line)), 'End-of-draft recap should name every accepted trade: ' + JSON.stringify({ trades: recap.trades, userTrades: recap.userTrades }));
    const futAsset = (await debug(page)).futureAssets.find(a => a.id === recapFut);
    if (futAsset && futAsset.owner === 'DAL') {
      assert(new RegExp('2028 R' + futAsset.round + ' \\(via ' + futAsset.orig + '\\)').test(recap.capital), 'acquired 2028 pick should be named on the recap: ' + recap.capital);
    }

    await screenshot(page, 'end-of-draft-grade-recap-1280.png');
    await evaluate(page, 'document.getElementById("viewRecapBtn").click()');
    await waitFor(page, 'document.getElementById("recapModal").open');
    const modal = await evaluate(page, `({
      picks: document.getElementById('recapPickGrades').innerText,
      capital: document.getElementById('recapFutureCapital').innerText,
      trades: document.getElementById('recapTrades') && document.getElementById('recapTrades').innerText,
      userTrades: (window.__draftDebug().userTrades || []).slice()
    })`);
    assert(/Pick-by-Pick Grades/.test(modal.picks) && /2028/.test(modal.capital), 'Share/Recap modal should include pick grades and 2028 capital');
    assert(/Your trades/.test(modal.trades || '') && (modal.userTrades || []).every(line => (modal.trades || '').includes(line)), 'Share/Recap modal should list accepted trades: ' + JSON.stringify(modal));
    await evaluate(page, 'document.getElementById("closeRecapModal").click()');

    await setViewport(page, 375, 720, true);
    await sleep(200);
    const mobileRecap = await evaluate(page, `(() => {
      const dc = document.getElementById('draftComplete');
      const r = dc.getBoundingClientRect();
      const restart = document.getElementById('phoneHeaderRestart') || document.getElementById('restartDraftBtn') || document.getElementById('restartBtn');
      const rr = restart && restart.getBoundingClientRect();
      return { right: r.right, width: window.innerWidth, restart: !!(rr && rr.width > 0), text: dc.innerText };
    })()`);
    assert(mobileRecap.right <= mobileRecap.width + 1, 'End-of-draft recap should not clip at 375px: ' + JSON.stringify(mobileRecap));
    assert(/Pick-by-Pick Grades/.test(mobileRecap.text) && /2028 Picks Picked Up/.test(mobileRecap.text), 'mobile recap should keep pick grades and 2028 picks visible');
    assert(/Your trades/.test(mobileRecap.text), 'mobile recap should keep accepted trades visible: ' + mobileRecap.text);
    await screenshot(page, 'end-of-draft-grade-recap-375.png');

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    assert(!cons.length, 'console errors: ' + cons.join(' | '));

    page.close();
    browser.close();
    console.log('ok    trade room browser: acquired picks, chaining, undo, recap grades, 2028 capital');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR trade-room:', e);
    process.exit(1);
  }
}

main();
