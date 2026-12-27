#!/usr/bin/env node
// Headless Chrome checks for remaining 2027 picks and Continue to Rd X on the recap.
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

async function debug(page) {
  return evaluate(page, 'window.__draftDebug && window.__draftDebug()');
}

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
}

async function screenshot(page, name) {
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-recap-continue-shots';
  mkdirSync(dir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  return path;
}

async function openPage(debugPort, origin, width, height, mobile) {
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/')}`, { method: 'PUT' }).then(r => r.json());
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await setViewport(page, width, height, mobile);
  await page.send('Page.navigate', { url: origin + '/' });
  await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && typeof remainingUpcoming2027Picks === "function"');
  await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e)));');
  return page;
}

async function startDraft(page, team, rounds) {
  await evaluate(page, `(() => {
    localStorage.clear();
    sessionStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = ${JSON.stringify(String(rounds))};
    document.getElementById('rounds').dispatchEvent(new Event('change'));
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    if (document.getElementById('chaos')) document.getElementById('chaos').value = '0';
    document.getElementById('startSettings').click();
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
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
    if (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)) await draftBest(page);
    else await evaluate(page, 'typeof run === "function" && run(true)');
    await sleep(30);
  }
  throw new Error('draft did not finish');
}

async function recapSnapshot(page) {
  return evaluate(page, `(() => {
    const vis = el => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const grades = document.getElementById('dcPickGrades');
    const table = grades && grades.querySelector('.pickgradeupcomingtable');
    const cards = grades && grades.querySelector('.pickgradecards');
    const upcomingRows = table ? [...table.querySelectorAll('tr.pg-upcoming')].map(tr => tr.innerText.replace(/\\s+/g, ' ').trim()) : [];
    const upcomingCards = cards ? [...cards.querySelectorAll('.pickgradeupcoming')].map(card => card.innerText.replace(/\\s+/g, ' ').trim()) : [];
    const continueBtns = [...(grades ? grades.querySelectorAll('.pickgradecontinue') : [])].filter(vis).map(btn => ({
      text: btn.textContent.trim(),
      round: btn.dataset.continueRound,
      w: Math.round(btn.getBoundingClientRect().width),
      h: Math.round(btn.getBoundingClientRect().height)
    }));
    const upcoming = typeof remainingUpcoming2027Picks === 'function' ? remainingUpcoming2027Picks().map(p => ({ o: p.o, r: p.r, team: p.team, orig: p.orig })) : [];
    return {
      text: grades ? grades.innerText : '',
      tableVisible: vis(table),
      cardsVisible: vis(cards),
      upcomingRows,
      upcomingCards,
      continueBtns,
      upcoming,
      remainHead: !!(grades && /remaining 2027 picks/i.test(grades.innerText)),
      letterOnUpcoming: upcomingRows.some(t => /\\b[ABCDF][+-]?\\b/.test(t) && !/Continue/.test(t))
    };
  })()`);
}

async function acquireVeteran(page) {
  return evaluate(page, `(() => {
    if (typeof renderTradeRoom === 'function') renderTradeRoom();
    const st = window.__preDraftDebug();
    const partners = [...document.querySelectorAll('#tradeRoom [data-partner]')].map(b => b.dataset.partner);
    const tryPartner = partner => {
      const btn = document.querySelector('#tradeRoom [data-partner="' + partner + '"]');
      if (btn) btn.click();
      const giveChips = [...document.querySelectorAll('#tradeRoomGive .tradechip')];
      const getChips = [...document.querySelectorAll('#tradeRoomGet .tradechip')];
      giveChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      getChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      const vets = getChips.filter(ch => ch.dataset.kind === 'vet').map(ch => {
        const asset = (st.vetAssets || []).find(v => v.id === ch.dataset.id);
        return { chip: ch, asset };
      }).filter(x => x.asset && !x.asset.franchise_overpay && x.asset.tier !== 'Franchise')
        .sort((a, b) => (a.asset.value || 0) - (b.asset.value || 0));
      const target = vets[0];
      if (!target) return null;
      target.chip.click();
      const givePool = [
        ...giveChips.filter(ch => ch.dataset.kind === 'future').sort((a, b) => String(b.dataset.id).localeCompare(String(a.dataset.id))),
        ...giveChips.filter(ch => ch.dataset.kind === 'pick' && st.picks.find(p => p.o === +ch.dataset.id && p.r >= 2)),
        ...giveChips.filter(ch => ch.dataset.kind === 'vet').filter(ch => {
          const asset = (st.vetAssets || []).find(v => v.id === ch.dataset.id);
          return asset && asset.tier === 'Depth' && !asset.franchise_overpay;
        })
      ];
      for (const chip of givePool) {
        if (chip.getAttribute('aria-pressed') !== 'true') chip.click();
        const deal = readTradeRoomDeal();
        const will = roomTradeWillingness(deal);
        const keepsPick = (st.picks || []).some(p => p.team === 'DAL' && !(deal.givePicks || []).includes(p.o));
        if (will.band === 'accept' && (deal.getVets || []).includes(target.asset.id) && keepsPick) {
          return { partner, deal, vet: target.asset, will: will.label };
        }
      }
      for (const alt of vets.slice(1, 8)) {
        getChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
        alt.chip.click();
        givePool.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
        for (const chip of givePool) {
          if (chip.getAttribute('aria-pressed') !== 'true') chip.click();
          const deal = readTradeRoomDeal();
          const will = roomTradeWillingness(deal);
          const keepsPick = (st.picks || []).some(p => p.team === 'DAL' && !(deal.givePicks || []).includes(p.o));
          if (will.band === 'accept' && (deal.getVets || []).includes(alt.asset.id) && keepsPick) {
            return { partner, deal, vet: alt.asset, will: will.label };
          }
        }
      }
      return null;
    };
    for (const partner of partners) {
      const hit = tryPartner(partner);
      if (hit) return hit;
    }
    return { ok: false };
  })()`);
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  if (!/Continue to Rd/.test(html)) throw new Error('Continue to Rd copy missing from index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9860 + Math.floor(Math.random() * 120);
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=/tmp/nfldc-recap-continue-chrome-${process.pid}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const errors = [];
  try {
    const version = await waitForCdp(debugPort);
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;

    const desktop = await openPage(debugPort, origin, 1280, 800, false);
    await startDraft(desktop, 'DAL', 2);
    await finishFast(desktop);
    await waitFor(desktop, 'document.getElementById("draftComplete") && !document.getElementById("draftComplete").classList.contains("roomhidden")');
    await evaluate(desktop, 'document.getElementById("dcPickGrades").scrollIntoView({block:"center"})');
    await sleep(80);

    let snap = await recapSnapshot(desktop);
    assert(snap.tableVisible && !snap.cardsVisible, 'desktop recap should keep the pick grade table: ' + JSON.stringify(snap));
    assert(snap.remainHead, 'desktop recap should label remaining 2027 picks: ' + snap.text);
    assert(snap.upcoming.some(p => p.o === 122 && p.r === 4 && p.orig === 'PIT'), 'remaining calc should keep DAL R4 #122 via PIT: ' + JSON.stringify(snap.upcoming));
    assert(snap.upcoming.some(p => p.o === 241 && p.r === 7 && p.orig === 'NE'), 'remaining calc should keep DAL R7 #241 via NE: ' + JSON.stringify(snap.upcoming));
    assert(!snap.upcoming.some(p => p.o === 17 || p.o === 45), 'already drafted 2027 picks should not stay in remaining: ' + JSON.stringify(snap.upcoming));
    assert(snap.upcomingRows.some(t => /R4 #122/.test(t) && /via PIT/.test(t) && /not yet drafted/i.test(t) && /continue to rd 4/i.test(t)), 'desktop remaining R4 row missing: ' + JSON.stringify(snap.upcomingRows));
    assert(snap.upcomingRows.some(t => /R7 #241/.test(t) && /via NE/.test(t) && /not yet drafted/i.test(t) && /continue to rd 7/i.test(t)), 'desktop remaining R7 row missing: ' + JSON.stringify(snap.upcomingRows));
    assert(snap.continueBtns.some(b => /continue to rd 4/i.test(b.text)) && snap.continueBtns.some(b => /continue to rd 7/i.test(b.text)), 'desktop remaining rows need continue actions: ' + JSON.stringify(snap.continueBtns));
    assert(!/Upcoming[\\s\\S]*\\bA\\b/.test(snap.upcomingRows.join(' ')), 'upcoming rows must not invent a letter grade: ' + JSON.stringify(snap.upcomingRows));
    await screenshot(desktop, 'recap-remaining-picks-1280.png');

    const haulBefore = (await debug(desktop)).haul.map(x => x.name + '@' + x.pick);
    await evaluate(desktop, 'document.querySelector("#dcPickGrades .pickgradetable .pickgradecontinue[data-continue-round=\\"4\\"]").click()');
    await waitFor(desktop, 'window.__draftDebug() && !window.__draftDebug().done && window.__draftDebug().rounds === 4');
    let state = await debug(desktop);
    assert(state.haul.map(x => x.name + '@' + x.pick).join('|') === haulBefore.join('|'), 'continuing to Round 4 should keep prior picks: ' + JSON.stringify({ before: haulBefore, after: state.haul }));
    assert((state.picks || []).length === 137, 'continuing to Round 4 should add rounds 3 and 4 to the live order: ' + (state.picks || []).length);
    assert(state.idx >= 64, 'continue should resume at the Round 3 pointer, not restart: ' + state.idx);
    await waitFor(desktop, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      if (!s || s.done) return false;
      return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
    })()`, 25000);
    state = await debug(desktop);
    assert(state.cur && state.cur.r === 4 && state.cur.o === 122, 'Cowboys should resume on the Round 4 pick: ' + JSON.stringify(state.cur));

    await evaluate(desktop, 'window.__beforeReload = 1');
    await desktop.send('Page.reload');
    await waitFor(desktop, '!window.__beforeReload && window.__draftDebug && window.__draftDebug() && window.__draftDebug().rounds === 4');
    state = await debug(desktop);
    assert(state.haul.map(x => x.name + '@' + x.pick).join('|') === haulBefore.join('|'), 'reload after continue should restore prior picks');
    await finishFast(desktop);
    await waitFor(desktop, 'document.getElementById("draftComplete") && !document.getElementById("draftComplete").classList.contains("roomhidden")');
    snap = await recapSnapshot(desktop);
    assert((await debug(desktop)).rounds === 4, 'continued draft should finish Round 4');
    assert(snap.upcoming.some(p => p.o === 241) && !snap.upcoming.some(p => p.o === 122), 'Round 4 recap should keep later remaining picks only: ' + JSON.stringify(snap.upcoming));
    assert(/continue to rd 7/i.test(snap.text) && !/continue to rd 4/i.test(snap.text), 'Round 4 recap should offer continue to Round 7: ' + snap.text);

    await evaluate(desktop, 'document.getElementById("restartDraftBtn").click()');
    await waitFor(desktop, '!window.__draftDebug()');
    await startDraft(desktop, 'DAL', 2);
    await evaluate(desktop, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      if (s) { s.paused = true; if (typeof stopDraftTimers === 'function') stopDraftTimers(); }
      return true;
    })()`);
    const tradedOut = await evaluate(desktop, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      const pitPick = remainingCurrentPicks('PIT')[0];
      if (!pitPick) return { ok: false, reason: 'no remaining PIT pick' };
      const ok = executeRoomTrade({
        from: 'PIT',
        givePicks: [122],
        giveFutures: [],
        giveVets: [],
        getPicks: [pitPick.o],
        getFutures: [],
        getVets: []
      });
      return { ok, pitPick: pitPick.o, offOwner: s && s.offOwner };
    })()`);
    assert(tradedOut && tradedOut.ok, 'trading away later-round 2027 pick 122 should succeed: ' + JSON.stringify(tradedOut));
    await evaluate(desktop, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      if (s) { s.paused = false; if (typeof syncPauseBtn === 'function') syncPauseBtn(); }
      if (typeof run === 'function') run(true);
      return true;
    })()`);
    await finishFast(desktop);
    snap = await recapSnapshot(desktop);
    assert(!snap.upcoming.some(p => p.o === 122) && !/#122/.test(snap.text), 'traded-away remaining pick should leave the recap: ' + JSON.stringify(snap));
    assert(snap.upcoming.some(p => p.o === 241) && /R7 #241/.test(snap.text), 'unused remaining pick should stay after a later-round trade: ' + snap.text);

    await evaluate(desktop, 'document.getElementById("restartDraftBtn").click()');
    await waitFor(desktop, '!window.__draftDebug()');
    await startDraft(desktop, 'DAL', 2);
    await evaluate(desktop, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      if (s) { s.paused = true; if (typeof stopDraftTimers === 'function') stopDraftTimers(); }
      return true;
    })()`);
    const tradedIn = await evaluate(desktop, `(() => {
      const later = laterRoundPicks().find(p => p.team === 'PIT' && p.r === 3);
      if (!later) return { ok: false, reason: 'no PIT Round 3 pick' };
      const ok = executeRoomTrade({
        from: 'PIT',
        givePicks: [241],
        giveFutures: [],
        giveVets: [],
        getPicks: [later.o],
        getFutures: [],
        getVets: []
      });
      return { ok, got: later, offOwner: (window.__dcGetState() || {}).offOwner };
    })()`);
    assert(tradedIn && tradedIn.ok, 'acquiring a later-round 2027 pick should succeed: ' + JSON.stringify(tradedIn));
    await evaluate(desktop, `(() => {
      const s = window.__dcGetState && window.__dcGetState();
      if (s) { s.paused = false; if (typeof syncPauseBtn === 'function') syncPauseBtn(); }
      if (typeof run === 'function') run(true);
      return true;
    })()`);
    await finishFast(desktop);
    snap = await recapSnapshot(desktop);
    assert(snap.upcoming.some(p => p.o === tradedIn.got.o && p.r === 3), 'acquired later-round pick should appear in remaining recap rows: ' + JSON.stringify(snap.upcoming));
    assert(!snap.upcoming.some(p => p.o === 241), 'traded-away R7 pick should not remain after the acquisition: ' + JSON.stringify(snap.upcoming));
    assert(new RegExp('R3 #' + tradedIn.got.o).test(snap.text) && /continue to rd 3/i.test(snap.text), 'acquired remaining pick should offer Continue to Rd 3: ' + snap.text);

    await evaluate(desktop, 'document.getElementById("restartDraftBtn").click()');
    await waitFor(desktop, '!window.__draftDebug()');
    await startDraft(desktop, 'DAL', 7);
    await finishFast(desktop);
    snap = await recapSnapshot(desktop);
    assert(!snap.remainHead && !snap.upcoming.length && !snap.continueBtns.length, '7-round recap should hide remaining picks: ' + JSON.stringify(snap));
    desktop.close();

    const mobile = await openPage(debugPort, origin, 390, 844, true);
    await evaluate(mobile, `(() => {
      localStorage.clear();
      sessionStorage.clear();
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '2';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      document.getElementById('proposeBtn').click();
      return true;
    })()`);
    await waitFor(mobile, 'document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && document.querySelectorAll("#tradeRoom .tradechip[data-kind=vet]").length >= 20');
    const acquired = await acquireVeteran(mobile);
    assert(acquired && acquired.vet && acquired.deal, 'mobile continue audit should acquire a veteran first: ' + JSON.stringify(acquired));
    await evaluate(mobile, 'proposeTradeRoom()');
    await waitFor(mobile, 'window.__preDraftDebug() && (window.__preDraftDebug().userTrades || []).length >= 1');
    await evaluate(mobile, `(() => {
      if (typeof closeRoom === 'function') closeRoom();
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(mobile, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await waitFor(mobile, 'document.body.classList.contains("phone-draft")');
    await finishFast(mobile);
    await waitFor(mobile, 'document.getElementById("draftComplete") && !document.getElementById("draftComplete").classList.contains("roomhidden")');
    await evaluate(mobile, 'window.setPhoneTab && setPhoneTab("available")');
    await evaluate(mobile, 'document.getElementById("dcPickGrades").scrollIntoView({block:"center"})');
    await sleep(120);
    snap = await recapSnapshot(mobile);
    assert(snap.cardsVisible && !snap.tableVisible, 'mobile recap should use stacked remaining cards: ' + JSON.stringify(snap));
    assert(snap.upcomingCards.some(t => /R4 #122/.test(t) && /via PIT/.test(t) && /upcoming/i.test(t) && /continue to rd 4/i.test(t)), 'mobile remaining R4 card missing: ' + JSON.stringify(snap.upcomingCards));
    assert(snap.upcomingCards.some(t => /R7 #241/.test(t) && /via NE/.test(t) && /continue to rd 7/i.test(t)), 'mobile remaining R7 card missing: ' + JSON.stringify(snap.upcomingCards));
    snap.continueBtns.forEach(btn => {
      assert(btn.h >= 40 && btn.w >= 200, 'mobile continue buttons should stay tappable: ' + JSON.stringify(btn));
    });
    const overflow = await evaluate(mobile, '({scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth})');
    assert(overflow.scrollWidth <= overflow.clientWidth + 1, 'mobile remaining recap overflow: ' + JSON.stringify(overflow));
    await screenshot(mobile, 'recap-remaining-picks-390.png');

    const haulMobile = (await debug(mobile)).haul.map(x => x.name + '@' + x.pick);
    const vetId = acquired.vet.id;
    await evaluate(mobile, 'document.querySelector("#dcPickGrades .pickgradeupcoming .pickgradecontinue[data-continue-round=\\"4\\"]").click()');
    await waitFor(mobile, 'window.__draftDebug() && !window.__draftDebug().done && window.__draftDebug().rounds === 4');
    state = await debug(mobile);
    assert(state.haul.map(x => x.name + '@' + x.pick).join('|') === haulMobile.join('|'), 'mobile continue should keep prior picks');
    const vetOwner = await evaluate(mobile, `(() => {
      const st = window.__dcGetState && window.__dcGetState();
      const vet = (st.vetAssets || []).find(v => v.id === ${JSON.stringify(vetId)});
      return vet && vet.owner;
    })()`);
    assert(vetOwner === 'DAL', 'continuing the draft should keep the acquired veteran: ' + vetOwner);
    await waitFor(mobile, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      if (!s || s.done) return false;
      return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
    })()`, 25000);
    state = await debug(mobile);
    assert(state.cur && state.cur.r === 4, 'mobile continue should resume to the Round 4 pick: ' + JSON.stringify(state.cur));

    await mobile.send('Page.navigate', { url: origin + '/news/' });
    await waitFor(mobile, 'document.readyState === "complete"');
    await mobile.send('Page.navigate', { url: origin + '/' });
    await waitFor(mobile, 'document.getElementById("startSettings") && !document.body.classList.contains("draft-started")');
    const left = await evaluate(mobile, '({ started: document.body.classList.contains("draft-started"), debug: window.__draftDebug && window.__draftDebug() })');
    assert(!left.started && !left.debug, 'leaving and returning should reset to Setup: ' + JSON.stringify(left));

    const cons = await evaluate(mobile, 'window.__consoleErrors || []');
    const real = (cons || []).filter(x => !/favicon|Download the React DevTools/i.test(x));
    assert(!real.length, 'console errors: ' + real.join(' | '));

    mobile.close();
    browser.close();
    console.log('ok    recap continue browser: remaining 2027 picks, traded capital, continue to later rounds, desktop and mobile');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR recap continue:', e);
    process.exit(1);
  }
}

main();
