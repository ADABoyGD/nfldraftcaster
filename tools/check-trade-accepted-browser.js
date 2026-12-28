#!/usr/bin/env node
// Headless Chrome checks for the short TRADE ACCEPTED banner and visible trade responses.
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
    await sleep(80);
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
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-trade-accepted-shots';
  mkdirSync(dir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  return path;
}

async function popState(page) {
  return evaluate(page, `(() => {
    const pop = document.getElementById('tradeAcceptedPop');
    const line = document.getElementById('tradeAcceptedLine');
    const title = document.getElementById('tradeAcceptedTitle');
    const r = pop && pop.matches(':popover-open') ? pop.getBoundingClientRect() : null;
    return {
      hidden: !pop || !pop.matches(':popover-open'),
      title: title && title.textContent,
      line: line && line.textContent,
      text: pop && pop.innerText,
      left: r && r.left,
      right: r && r.right,
      top: r && r.top,
      width: window.innerWidth,
      height: window.innerHeight,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
    };
  })()`);
}

async function assertCelebration(page, label) {
  await waitFor(page, 'document.getElementById("tradeAcceptedPop") && document.getElementById("tradeAcceptedPop").matches(":popover-open")');
  const snap = await popState(page);
  assert(!snap.hidden, label + ' should show the TRADE ACCEPTED banner: ' + JSON.stringify(snap));
  assert(snap.title === 'TRADE ACCEPTED!', label + ' title should be TRADE ACCEPTED!: ' + snap.title);
  assert(/gets .+ for .+/.test(snap.line || ''), label + ' should show a compact deal recap: ' + snap.line);
  assert(snap.left >= -1 && snap.right <= snap.width + 1, label + ' banner should stay on screen: ' + JSON.stringify(snap));
  assert(snap.top >= -1 && snap.top < 80, label + ' banner should sit at the top of the viewport: ' + JSON.stringify(snap));
  assert(!snap.overflowX, label + ' should not cause horizontal overflow');
  return snap;
}

async function waitForSetupReady(page) {
  await waitFor(page, 'document.getElementById("startSettings") && document.getElementById("startSettings").textContent === "Start Draft" && typeof D !== "undefined" && D && typeof openTradeDesk === "function" && document.getElementById("team") && document.getElementById("team").options.length === 32');
}

async function openSetupTradeRoom(page, team) {
  await waitForSetupReady(page);
  await evaluate(page, `(() => {
    localStorage.clear();
    sessionStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('proposeBtn').click();
    return true;
  })()`);
  await waitFor(page, 'document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && document.querySelectorAll("#tradeRoom .tradechip").length >= 1');
}

async function buildAcceptedPreDraftTrade(page) {
  return evaluate(page, `(() => {
    const partner = document.querySelector('#tradeRoom [data-partner="LV"]') || document.querySelector('#tradeRoom [data-partner]');
    if (partner) partner.click();
    const givePick = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"]');
    const getVet = [...document.querySelectorAll('#tradeRoomGet .tradechip[data-kind="vet"]')].find(ch => ch.dataset.block === '1')
      || document.querySelector('#tradeRoomGet .tradechip[data-kind="vet"]');
    if (!givePick || !getVet) return { ok: false, reason: 'missing chips' };
    const extras = [...document.querySelectorAll('#tradeRoomGive .tradechip[data-kind="future"], #tradeRoomGive .tradechip[data-kind="pick"]')];
    const vets = [getVet, ...[...document.querySelectorAll('#tradeRoomGet .tradechip[data-kind="vet"]')].filter(ch => ch !== getVet)];
    let built = null;
    let will = { band: 'reject', label: 'Unlikely' };
    for (const vet of vets) {
      [...document.querySelectorAll('#tradeRoomGive .tradechip[aria-pressed="true"], #tradeRoomGet .tradechip[aria-pressed="true"]')].forEach(ch => ch.click());
      givePick.click();
      vet.click();
      for (const chip of extras) {
        const before = roomTradeWillingness(readTradeRoomDeal());
        if (before.band === 'accept') break;
        if (chip.getAttribute('aria-pressed') === 'true') continue;
        chip.click();
        const after = roomTradeWillingness(readTradeRoomDeal());
        if (after.band !== 'accept' && before.ratio > 1 && after.ratio < 0.92) chip.click();
      }
      built = readTradeRoomDeal();
      will = roomTradeWillingness(built);
      if (will.band === 'accept') break;
    }
    return { ok: will.band === 'accept', will: will.label, deal: built, partner: built.from };
  })()`);
}

async function buildRejectedPreDraftTrade(page) {
  return evaluate(page, `(() => {
    const partner = document.querySelector('#tradeRoom [data-partner]');
    if (partner) partner.click();
    const givePick = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"]');
    const star = [...document.querySelectorAll('#tradeRoomGet .tradechip[data-kind="vet"]')].sort((a, b) => {
      const av = (vetAssetById(a.dataset.id) || {}).value || 0;
      const bv = (vetAssetById(b.dataset.id) || {}).value || 0;
      return bv - av;
    })[0];
    if (!givePick || !star) return { ok: false, reason: 'missing chips' };
    if (givePick.getAttribute('aria-pressed') !== 'true') givePick.click();
    if (star.getAttribute('aria-pressed') !== 'true') star.click();
    const built = readTradeRoomDeal();
    const will = roomTradeWillingness(built);
    return { ok: will.band !== 'accept', band: will.band, deal: built };
  })()`);
}

async function buildAcceptedLiveTrade(page) {
  return evaluate(page, `(() => {
    if (typeof renderTradeRoom === 'function') renderTradeRoom();
    const s = window.__dcGetState();
    const clock = s.picks[s.idx];
    const partners = [...document.querySelectorAll('#tradeRoom [data-partner]')].map(b => b.dataset.partner);
    for (const partner of partners) {
      const btn = document.querySelector('#tradeRoom [data-partner="' + partner + '"]');
      if (btn) btn.click();
      const giveChips = [...document.querySelectorAll('#tradeRoomGive .tradechip')];
      const getChips = [...document.querySelectorAll('#tradeRoomGet .tradechip')];
      giveChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      getChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      const givePick = giveChips.find(ch => ch.dataset.kind === 'pick' && clock && +ch.dataset.id === clock.o)
        || giveChips.find(ch => ch.dataset.kind === 'pick');
      if (givePick) givePick.click();
      const getPicks = getChips.filter(ch => ch.dataset.kind === 'pick');
      for (const chip of getPicks) {
        if (chip.getAttribute('aria-pressed') !== 'true') chip.click();
        const deal = readTradeRoomDeal();
        const will = roomTradeWillingness(deal);
        if (will.band === 'accept' && deal.getPicks.length && dealHasGive(deal)) {
          return { ok: true, partner, deal };
        }
      }
    }
    return { ok: false };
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

  const debugPort = 9933 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-trade-accepted-chrome-${process.pid}`;
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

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
    await waitForSetupReady(page);
    await waitFor(page, 'document.getElementById("proposeBtn") && typeof proposeTradeRoom === "function" && typeof showTradeAcceptedPop === "function"');
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e)));');

    await openSetupTradeRoom(page, 'DAL');
    const rejected = await buildRejectedPreDraftTrade(page);
    assert(rejected && rejected.ok, 'should build a rejected pre-draft offer: ' + JSON.stringify(rejected));
    await evaluate(page, 'proposeTradeRoom()');
    await waitFor(page, 'document.getElementById("tradeResponsePop") && document.getElementById("tradeResponsePop").matches(":popover-open")');
    const decline = await evaluate(page, `(() => {
      const pop = document.getElementById('tradeResponsePop');
      const msg = document.getElementById('tradeRoomMsg');
      const r = pop.getBoundingClientRect();
      const mr = msg && msg.getBoundingClientRect();
      return {
        text: pop.innerText,
        room: msg && msg.textContent,
        top: r.top,
        visible: r.top >= 0 && r.bottom <= window.innerHeight + 1,
        roomVisible: !!(mr && mr.height > 0 && mr.top < window.innerHeight && mr.bottom > 0)
      };
    })()`);
    assert(/passes|Close|no longer available/i.test(decline.text || ''), 'declined proposal should show an immediate response: ' + JSON.stringify(decline));
    assert(decline.visible, 'decline response should be on screen: ' + JSON.stringify(decline));
    assert(decline.room && /passes|Close/i.test(decline.room), 'Trade Room should keep the decline copy: ' + JSON.stringify(decline));
    await waitFor(page, `(() => {
      const msg = document.getElementById('tradeRoomMsg');
      if (!msg) return false;
      const r = msg.getBoundingClientRect();
      return r.height > 0 && r.top < window.innerHeight && r.bottom > 0;
    })()`, 2000);
    await evaluate(page, 'document.getElementById("tradeResponsePop").click()');
    await waitFor(page, '!document.getElementById("tradeResponsePop").matches(":popover-open")');

    const deal = await buildAcceptedPreDraftTrade(page);
    assert(deal && deal.ok, 'should build an accepted pre-draft trade: ' + JSON.stringify(deal));
    await evaluate(page, 'proposeTradeRoom()');
    const desktop = await assertCelebration(page, 'desktop pre-draft propose');
    assert(desktop.line.includes('DAL gets'), 'desktop recap should name the user team: ' + desktop.line);
    await screenshot(page, 'trade-accepted-predraft-1280.png');
    await evaluate(page, 'document.getElementById("tradeAcceptedPop").click()');
    await waitFor(page, '!document.getElementById("tradeAcceptedPop").matches(":popover-open")');
    const afterTap = await evaluate(page, `({
      trades: (window.__preDraftDebug() && window.__preDraftDebug().userTrades || []).length,
      log: document.getElementById('tradeRoom') && document.getElementById('tradeRoom').innerText
    })`);
    assert(afterTap.trades >= 1, 'tap dismiss should keep the completed pre-draft trade');
    assert(/TRADE:/.test(afterTap.log || ''), 'completed trade should stay in the Trade Room log: ' + afterTap.log);

    await evaluate(page, `(() => {
      if (typeof closeRoom === 'function') closeRoom();
      if (typeof restartDraft === 'function') restartDraft();
      return true;
    })()`);
    await waitForSetupReady(page);
    await setViewport(page, 390, 844, true);
    await sleep(150);
    await openSetupTradeRoom(page, 'DAL');
    const mobileDeal = await buildAcceptedPreDraftTrade(page);
    assert(mobileDeal && mobileDeal.ok, 'should build an accepted mobile pre-draft trade: ' + JSON.stringify(mobileDeal));
    await evaluate(page, 'proposeTradeRoom()');
    const mobile = await assertCelebration(page, 'mobile pre-draft propose');
    await screenshot(page, 'trade-accepted-predraft-390.png');
    await sleep(2500);
    const auto = await popState(page);
    assert(auto.hidden, 'celebration should auto-dismiss after about 2.4 seconds: ' + JSON.stringify(auto));

    await evaluate(page, `(() => {
      if (typeof closeRoom === 'function') closeRoom();
      if (typeof restartDraft === 'function') restartDraft();
      return true;
    })()`);
    await setViewport(page, 1280, 800, false);
    await sleep(120);
    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'CLE';
      team.dispatchEvent(new Event('change'));
      if (typeof openPreDraftOffers === 'function') openPreDraftOffers();
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("preDraftOffersModal") && document.getElementById("preDraftOffersModal").open && document.querySelector("#preDraftOffersBody .offer")');
    await evaluate(page, 'acceptOffer(0)');
    const incoming = await assertCelebration(page, 'pre-draft incoming accept');
    assert(/CLE gets/.test(incoming.line || ''), 'incoming accept recap should name CLE: ' + incoming.line);
    const incomingTop = await evaluate(page, `(() => {
      const pop = document.getElementById('tradeAcceptedPop');
      const r = pop.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(18, r.height / 2));
      return { open: pop.matches(':popover-open'), hit: !!(hit && hit.closest('#tradeAcceptedPop')), offersOpen: !!(document.getElementById('preDraftOffersModal') && document.getElementById('preDraftOffersModal').open) };
    })()`);
    assert(incomingTop.open && incomingTop.hit && !incomingTop.offersOpen, 'incoming celebration should be visible and leave the page free: ' + JSON.stringify(incomingTop));
    await screenshot(page, 'trade-accepted-incoming-1280.png');
    await evaluate(page, 'hideTradeAcceptedPop()');

    await evaluate(page, `(() => {
      if (typeof closePreDraftOffersModal === 'function') closePreDraftOffersModal();
      if (typeof restartDraft === 'function') restartDraft();
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '7';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await waitFor(page, `(() => {
      const s = window.__draftDebug();
      return s && (s.done || (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)));
    })()`, 25000);
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && !s.paused) document.getElementById('pause').click();
      const desk = document.getElementById('tradeRoomBtn');
      if (desk) desk.click();
      if (typeof renderTradeRoom === 'function') renderTradeRoom();
      return true;
    })()`);
    await evaluate(page, `(() => {
      const s = window.__dcGetState();
      if (s && !s.paused) document.getElementById('pause').click();
      const pick = s.picks[s.idx];
      if (!pick || pick.team !== 'DAL') throw new Error('DAL should be on the clock before the live incoming offer');
      let offer = typeof buildPlayerTradeOffer === 'function' ? buildPlayerTradeOffer(pick, { force: true }) : null;
      if (!offer || !(offer.getVets || []).length || (typeof vetIncomingOffer === 'function' && !vetIncomingOffer(JSON.parse(JSON.stringify(offer))))) {
        const pickVal = typeof chartVal === 'function' ? chartVal(pick.o) : 0;
        const cands = (s.vetAssets || []).filter(v => !v.franchise_overpay && v.owner !== 'DAL' && (v.tier === 'Star' || v.tier === 'Starter' || v.tier === 'Depth' || v.on_trade_block) && pickVal > 0)
          .sort((a, b) => Math.abs((a.value || 0) - pickVal) - Math.abs((b.value || 0) - pickVal));
        offer = null;
        for (const vet of cands) {
          const trial = {
            from: vet.owner, give: pick.o, givePicks: [pick.o], get: [], getPicks: [], future: 0, futures: [],
            getVets: [vet.id], giveVets: [], playerOffer: true, rumorNote: vet.rumor_note || 'Trade rumor',
            ratio: vet.value / pickVal, diff: Math.round(vet.value - pickVal), targetName: vet.name, targetPos: vet.position, need: 70
          };
          if (typeof vetIncomingOffer !== 'function' || vetIncomingOffer(JSON.parse(JSON.stringify(trial)))) {
            offer = trial;
            break;
          }
        }
        if (!offer) throw new Error('no rostered player available at a workable chart value');
      }
      if (typeof vetIncomingOffer === 'function' && !vetIncomingOffer(JSON.parse(JSON.stringify(offer)))) {
        throw new Error('injected rostered-player offer must pass vetting: ' + JSON.stringify(offer));
      }
      s.offers = [offer];
      if (typeof renderOfferDesk === 'function') renderOfferDesk(true);
      acceptOffer(0);
      return { vet: (offer.getVets || [])[0], pick: pick.o };
    })()`);
    const liveAccept = await assertCelebration(page, 'live incoming accept');
    const afterAccept = await evaluate(page, 'window.__draftDebug()');
    assert((afterAccept.userTrades || []).length >= 1, 'accepting a live offer should keep draft trade state: ' + JSON.stringify(liveAccept));
    await screenshot(page, 'trade-accepted-live-1280.png');
    await evaluate(page, 'hideTradeAcceptedPop()');

    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && s.paused) document.getElementById('pause').click();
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
      if (s && !s.paused && !s.done) document.getElementById('pause').click();
      const desk = document.getElementById('tradeRoomBtn');
      if (desk) desk.click();
      if (typeof renderTradeRoom === 'function') renderTradeRoom();
      return true;
    })()`);
    await waitFor(page, 'document.querySelector("#tradeRoom .tradechip")');
    const liveDeal = await buildAcceptedLiveTrade(page);
    assert(liveDeal && liveDeal.ok, 'should build an accepted live-draft trade: ' + JSON.stringify(liveDeal));
    const beforeLive = await evaluate(page, 'window.__draftDebug()');
    await evaluate(page, 'proposeTradeRoom()');
    const live = await assertCelebration(page, 'live-draft propose');
    const afterLive = await evaluate(page, 'window.__draftDebug()');
    assert((afterLive.userTrades || []).length >= 2, 'live propose should record the trade');
    assert(afterLive.idx === beforeLive.idx, 'live celebration should not skip the current pick: ' + JSON.stringify({ before: beforeLive.idx, after: afterLive.idx }));
    assert(afterLive.paused, 'live Trade Room deal should leave the draft paused');
    assert(/DAL gets/.test(live.line || ''), 'live propose recap should name DAL: ' + live.line);
    await evaluate(page, 'hideTradeAcceptedPop()');

    await setViewport(page, 390, 844, true);
    await sleep(150);
    await evaluate(page, 'showTradeAcceptedPop("DAL gets #12 for #24")');
    const liveMobile = await assertCelebration(page, 'mobile live celebration replay');
    assert(liveMobile.line === 'DAL gets #12 for #24', 'mobile banner should keep the compact recap');
    await screenshot(page, 'trade-accepted-live-390.png');
    await evaluate(page, 'hideTradeAcceptedPop()');

    await page.send('Page.navigate', { url: origin + '/?from=howboutwow' });
    await waitForSetupReady(page);
    await waitFor(page, 'document.getElementById("proposeBtn") && document.querySelector(".dc-toptabs")');
    await setViewport(page, 1280, 800, false);
    await sleep(200);
    await openSetupTradeRoom(page, 'DAL');
    const hbwDeal = await buildAcceptedPreDraftTrade(page);
    assert(hbwDeal && hbwDeal.ok, 'howboutwow desktop should still build an accepted trade: ' + JSON.stringify(hbwDeal));
    await evaluate(page, 'proposeTradeRoom()');
    await assertCelebration(page, 'howboutwow desktop');
    const tabs = await evaluate(page, 'document.querySelectorAll(".dc-toptabs button").length');
    assert(tabs === 5, 'howboutwow desktop should keep 5 tabs, got ' + tabs);
    await screenshot(page, 'trade-accepted-hbw-1280.png');

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    assert(!cons.length, 'console errors: ' + cons.join(' | '));
    console.log('trade accepted browser checks passed');
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}

main().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
