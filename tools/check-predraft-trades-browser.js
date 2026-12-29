#!/usr/bin/env node
// Headless Chrome checks for unified pre-draft Propose Trade, roster search, and player offers.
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

async function screenshot(page, name) {
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-predraft-trades-shots';
  mkdirSync(dir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(dir, name), Buffer.from(shot.data, 'base64'));
}

async function tabFit(page) {
  return evaluate(page, `(() => {
    const nav = document.querySelector('.dc-toptabs');
    const tabs = [...document.querySelectorAll('.dc-toptabs button')].map(b => {
      const r = b.getBoundingClientRect();
      return { text: b.innerText.replace(/\\s+/g, ' ').trim(), label: b.getAttribute('aria-label') || b.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    });
    const logo = document.querySelector('.masthead .dc-logo img');
    const lr = logo && logo.getBoundingClientRect();
    return {
      width: window.innerWidth,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      navRight: nav && nav.getBoundingClientRect().right,
      tabs,
      logoCentered: !!(lr && Math.abs((lr.left + lr.right) / 2 - window.innerWidth / 2) <= 8),
    };
  })()`);
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  if (/Trade Portal/i.test(html)) throw new Error('Trade Portal wording found');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9840 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-predraft-trades-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("startSettings") && document.getElementById("startSettings").textContent === "Start Draft" && typeof openTradeDesk === "function"');
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e)));');

    const desktopTabs = await tabFit(page);
    assert(desktopTabs.tabs.length === 5, 'desktop should show 5 top-nav tabs: ' + JSON.stringify(desktopTabs.tabs));
    assert(!desktopTabs.tabs.some(t => /Pre-Draft Trades/.test(t.label + t.text)), 'Pre-Draft Trades tab should be gone');
    assert(desktopTabs.tabs.every(t => t.right <= desktopTabs.width + 1 && t.left >= -1 && t.top >= -1 && t.height > 20), 'desktop tabs should not clip: ' + JSON.stringify(desktopTabs.tabs));

    for (const vp of [[390, 844, true], [360, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(200);
      const fit = await tabFit(page);
      assert(!fit.overflowX, `horizontal overflow at ${vp[0]}px`);
      assert(fit.tabs.length === 5, `5 tabs should remain at ${vp[0]}px`);
      assert(fit.tabs.every(t => t.right <= fit.width + 1 && t.left >= -1 && t.width > 20 && t.top >= -1), `tabs clipped at ${vp[0]}px: ` + JSON.stringify(fit.tabs));
      assert(fit.logoCentered, `mobile logo should stay centered at ${vp[0]}px`);
      await screenshot(page, `predraft-tabs-${vp[0]}.png`);
    }
    await setViewport(page, 1280, 800, false);
    await sleep(150);

    await page.send('Page.navigate', { url: origin + '/' });
    await waitFor(page, 'document.getElementById("startSettings") && typeof openTradeDesk === "function"');
    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      return true;
    })()`);
    await page.send('Page.navigate', { url: origin + '/#trades' });
    await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && typeof openTradeDesk === "function" && document.getElementById("team") && document.getElementById("team").value === "DAL"');
    await evaluate(page, 'if (typeof window.openLegacyTradeLink === "function") window.openLegacyTradeLink(); true');
    await waitFor(page, 'document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && !document.getElementById("v2").classList.contains("roomhidden")', 30000);
    const legacy = await evaluate(page, `({
      tabs: document.querySelectorAll('.dc-toptabs button').length,
      room: document.getElementById('v2') && document.getElementById('v2').dataset.room,
      hash: location.hash
    })`);
    assert(legacy.tabs === 5 && legacy.room === 'trade', 'old #trades links should open the unified Trade Room: ' + JSON.stringify(legacy));
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e))); if (typeof closeRoom === "function") closeRoom();');

    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('proposeBtn').click();
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && document.querySelectorAll("#tradeRoom .tradechip[data-kind=vet]").length >= 20');
    for (const vp of [[390, 844, true], [360, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(200);
      const fit = await tabFit(page);
      const room = await evaluate(page, `(() => {
        const el = document.getElementById('v2');
        const r = el && el.getBoundingClientRect();
        return { overflowX: document.documentElement.scrollWidth > window.innerWidth + 1, left: r && r.left, right: r && r.right, width: window.innerWidth };
      })()`);
      assert(!fit.overflowX && !room.overflowX, `setup Trade Room overflow at ${vp[0]}px`);
      assert(room.left >= -1 && room.right <= room.width + 1, `setup Trade Room clipped at ${vp[0]}px: ` + JSON.stringify(room));
      assert(fit.logoCentered, `mobile logo should stay centered on setup Trade Room at ${vp[0]}px`);
      await screenshot(page, `predraft-workspace-${vp[0]}.png`);
    }
    await setViewport(page, 1280, 800, false);
    await sleep(150);

    const loaded = await evaluate(page, `(() => {
      const st = window.__preDraftDebug && window.__preDraftDebug();
      return {
        vets: st && st.vetAssets ? st.vetAssets.length : 0,
        dal: st && st.vetAssets ? st.vetAssets.filter(v => v.owner === 'DAL').length : 0,
        rumors: st && st.vetAssets ? st.vetAssets.filter(v => v.on_trade_block).length : 0,
        mahomes: st && st.vetAssets && st.vetAssets.find(v => v.id === 'vet-kc-patrick-mahomes'),
        search: !!document.querySelector('#tradeRoom [data-trade-search="get"]'),
        pills: document.querySelectorAll('#tradeRoom [data-trade-pos="get"]').length,
        partnerSelects: document.querySelectorAll('#tradeRoom [data-trade-partner-select], #preDraftTradesPartner, #preDraftTradesTeam').length,
      };
    })()`);
    assert(loaded.vets === 1613, 'setup Trade Room should load 1613 players: ' + JSON.stringify(loaded));
    assert(loaded.rumors === 22, 'ledger should include 22 rumor-tagged players');
    assert(loaded.mahomes && loaded.mahomes.franchise_overpay, 'Mahomes should be franchise_overpay');
    assert(loaded.search && loaded.pills >= 12, 'Trade Room should include search and position pills');
    assert(loaded.partnerSelects === 0, 'duplicate partner pickers should be gone: ' + JSON.stringify(loaded));

    const engine = await evaluate(page, `(() => {
      const st = window.__preDraftDebug();
      const star = (st.vetAssets || []).find(v => v.owner !== 'DAL' && v.tier === 'Star' && !v.franchise_overpay);
      const mahomes = (st.vetAssets || []).find(v => v.id === 'vet-kc-patrick-mahomes');
      const late = (st.picks || []).filter(p => p.team === 'DAL' && p.r >= 4).map(p => p.o);
      const futs = (st.futureAssets || []).filter(a => a.owner === 'DAL').sort((a, b) => b.round - a.round).map(a => a.id);
      const pileGivePicks = late.slice(0, 1);
      const pileGiveFutures = futs.slice(0, Math.max(0, 3 - pileGivePicks.length));
      const pile = {
        from: star && star.owner,
        givePicks: pileGivePicks,
        giveFutures: pileGiveFutures,
        giveVets: [],
        getPicks: [],
        getFutures: [],
        getVets: star ? [star.id] : []
      };
      const pileWill = star && (pileGivePicks.length + pileGiveFutures.length) >= 3 ? roomTradeWillingness(pile) : { band: 'missing' };
      const qbDeal = {
        from: 'KC',
        givePicks: (st.picks || []).filter(p => p.team === 'DAL').map(p => p.o),
        giveFutures: (st.futureAssets || []).filter(a => a.owner === 'DAL').map(a => a.id),
        giveVets: [],
        getPicks: [],
        getFutures: [],
        getVets: mahomes ? [mahomes.id] : []
      };
      const qbWill = mahomes ? roomTradeWillingness(qbDeal) : { band: 'missing' };
      const lamb = (st.vetAssets || []).find(v => v.id === 'vet-dal-ceedee-lamb');
      return {
        star: star && star.name,
        pileBand: pileWill.band,
        pileNote: pileWill.note,
        qbBand: qbWill.band,
        lambValue: lamb && lamb.value,
        future: typeof futurePickVal === 'function' ? futurePickVal('2028-R1-DAL') : 0
      };
    })()`);
    assert(engine.lambValue === 652, 'setup Trade Room should show the refreshed CeeDee Lamb value: ' + JSON.stringify(engine));
    assert(engine.pileBand === 'reject', 'a pile of late picks should not buy a star player: ' + JSON.stringify(engine));
    assert(engine.qbBand === 'reject', 'Mahomes should still require a massive overpay: ' + JSON.stringify(engine));

    await evaluate(page, 'document.getElementById("leagueTradeBlockBtn").click()');
    await waitFor(page, '!document.getElementById("leagueTradeBlock").hidden');
    const league = await evaluate(page, `document.querySelectorAll('#leagueTradeBlock [data-league-vet]').length`);
    assert(league === 22, 'League Trade Block should list 22 rumored players, got ' + league);

    await evaluate(page, `(() => {
      const search = document.querySelector('#tradeRoom [data-trade-search="give"]');
      search.value = 'CeeDee';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(150);
    const searched = await evaluate(page, `document.getElementById('tradeRoomGive').innerText`);
    assert(/CeeDee Lamb/.test(searched), 'search should find CeeDee Lamb: ' + searched);
    assert(!/Dak Prescott/.test(searched), 'search should hide non-matching DAL players');

    await evaluate(page, `(() => {
      const search = document.querySelector('#tradeRoom [data-trade-search="give"]');
      search.value = '';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#tradeRoom [data-trade-pos="give"][data-pos="QB"]').click();
      return true;
    })()`);
    await sleep(120);
    const qbOnly = await evaluate(page, `([...document.querySelectorAll('#tradeRoomGive .tradechip[data-kind="vet"]')].map(x => x.dataset.pos))`);
    assert(qbOnly.length >= 1 && qbOnly.every(p => p === 'QB'), 'QB pill should filter rostered players: ' + qbOnly.join(','));

    const deal = await evaluate(page, `(() => {
      document.querySelector('#tradeRoom [data-trade-pos="give"][data-pos="All"]').click();
      const partner = document.querySelector('#tradeRoom [data-partner="LV"]') || document.querySelector('#tradeRoom [data-partner]');
      if (partner) partner.click();
      const givePick = document.querySelector('#tradeRoomGive .tradechip[data-kind="pick"]');
      const getVet = [...document.querySelectorAll('#tradeRoomGet .tradechip[data-kind="vet"]')].find(ch => ch.dataset.block === '1')
        || document.querySelector('#tradeRoomGet .tradechip[data-kind="vet"]');
      if (!givePick || !getVet) return { ok: false, reason: 'missing chips' };
      givePick.click();
      const extras = [...document.querySelectorAll('#tradeRoomGive .tradechip[data-kind="future"], #tradeRoomGive .tradechip[data-kind="pick"]')];
      const vets = [getVet, ...[...document.querySelectorAll('#tradeRoomGet .tradechip[data-kind="vet"]')].filter(ch => ch !== getVet)];
      let built = null;
      let will = { band: 'reject', label: 'Unlikely' };
      let chosen = getVet;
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
        chosen = vet;
        if (will.band === 'accept') break;
      }
      return { ok: will.band === 'accept', will: will.label, deal: built, vet: chosen.dataset.id, partner: built.from };
    })()`);
    assert(deal && deal.ok, 'should build an accepted pre-draft player+pick trade: ' + JSON.stringify(deal));
    await evaluate(page, 'proposeTradeRoom()');
    await waitFor(page, 'window.__preDraftDebug() && (window.__preDraftDebug().userTrades || []).length >= 1');
    const after = await evaluate(page, `(() => {
      const st = window.__preDraftDebug();
      const vet = st.vetAssets.find(v => v.id === ${JSON.stringify(deal.vet)});
      const pick = st.picks.find(p => p.o === ${deal.deal.givePicks[0] || 0});
      return { owner: vet && vet.owner, pickTeam: pick && pick.team, log: document.getElementById('tradeRoom').innerText, trades: st.userTrades.length };
    })()`);
    assert(after.trades >= 1, 'pre-draft trade should land in the completed log');
    assert(after.owner === 'DAL', 'acquired rostered player should move to DAL: ' + JSON.stringify(after));
    if (deal.deal.givePicks[0]) assert(after.pickTeam && after.pickTeam !== 'DAL', 'traded 2027 pick should leave DAL: ' + JSON.stringify(after));
    assert(/TRADE:/.test(after.log), 'Trade Room should show the completed pre-draft deal: ' + after.log);

    await screenshot(page, 'predraft-trades-1280.png');

    await evaluate(page, `(() => {
      const speed = document.getElementById('speed');
      if (speed) speed.value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      if (typeof closeRoom === 'function') closeRoom();
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    const live = await evaluate(page, `(() => {
      const s = window.__draftDebug();
      const vet = (s.vetAssets || []).find(v => v.id === ${JSON.stringify(deal.vet)});
      const pickNo = ${deal.deal.givePicks[0] || 0};
      const pick = pickNo ? s.picks.find(p => p.o === pickNo) : null;
      return { owner: vet && vet.owner, pickTeam: pick && pick.team, trades: (s.userTrades || []).length, team: s.team };
    })()`);
    assert(live.team === 'DAL' && live.trades >= 1, 'Start Draft should carry pre-draft trades into the live room: ' + JSON.stringify(live));
    assert(live.owner === 'DAL', 'live draft should keep the acquired rostered player: ' + JSON.stringify(live));
    const liveMeter = await evaluate(page, `(() => {
      if (typeof renderTradeRoom === 'function') renderTradeRoom();
      const give = document.querySelector('#tradeRoom .tradechip[data-kind="future"]');
      const partner = document.querySelector('#tradeRoom [data-partner]');
      if (partner) partner.click();
      const get = document.querySelector('#tradeRoom .tradechip[data-kind="pick"], #tradeRoom .tradechip[data-kind="future"]');
      if (give) give.click();
      if (get) get.click();
      const root = document.getElementById('tradeRoom');
      return {
        give: root && root.querySelector('#tradeRoomGivePts') && root.querySelector('#tradeRoomGivePts').textContent,
        recv: root && root.querySelector('#tradeRoomGetPts') && root.querySelector('#tradeRoomGetPts').textContent,
        note: root && root.querySelector('#tradeRoomWillNote') && root.querySelector('#tradeRoomWillNote').textContent,
        leftover: document.querySelectorAll('#tradeRoomGivePts').length
      };
    })()`);
    assert(liveMeter.leftover === 1, 'live Trade Room should keep a single meter: ' + JSON.stringify(liveMeter));
    assert(liveMeter.give !== '0' || liveMeter.recv !== '0', 'live Trade Room meter should update after a setup trade: ' + JSON.stringify(liveMeter));

    await evaluate(page, `(() => {
      const jump = document.getElementById('jump');
      if (jump && !jump.disabled) jump.click();
      return true;
    })()`);
    await waitFor(page, `(() => {
      const s = window.__draftDebug();
      return s && (s.done || (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)));
    })()`, 45000);
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && !s.paused) document.getElementById('pause').click();
      return true;
    })()`);
    await evaluate(page, `(() => {
      const s = window.__dcGetState();
      if (s && !s.paused) document.getElementById('pause').click();
      const pick = s.picks[s.idx];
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
      return { vet: offer.getVets[0], from: offer.from, pick: pick.o };
    })()`);
    const offerUi = await evaluate(page, `document.getElementById('offers').innerText`);
    assert(/Rostered player offer/.test(offerUi), 'incoming offer card should mark a rostered-player offer: ' + offerUi);
    const beforeUndo = await evaluate(page, `(() => {
      const speed = document.getElementById('speed');
      if (speed) speed.value = '1650';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('1650');
      const offer = window.__dcGetState().offers[0];
      acceptOffer(0);
      if (window.__dcGetState() && !window.__dcGetState().paused) document.getElementById('pause').click();
      const after = window.__draftDebug();
      const vet = after.vetAssets.find(v => v.id === offer.getVets[0]);
      return { owner: vet && vet.owner, pickTeam: after.picks.find(p => p.o === offer.give).team, vet: offer.getVets[0], pick: offer.give, from: offer.from };
    })()`);
    assert(beforeUndo.owner === 'DAL', 'accepting a player offer should move the rostered player: ' + JSON.stringify(beforeUndo));
    assert(beforeUndo.pickTeam === beforeUndo.from, 'accepting a player offer should move the user pick: ' + JSON.stringify(beforeUndo));
    await evaluate(page, 'document.getElementById("undoBtn").click()');
    const undone = await evaluate(page, `(() => {
      const s = window.__draftDebug();
      const vet = s.vetAssets.find(v => v.id === ${JSON.stringify(beforeUndo.vet)});
      const pick = s.picks.find(p => p.o === ${beforeUndo.pick});
      return { owner: vet && vet.owner, pickTeam: pick && pick.team };
    })()`);
    assert(undone.owner !== 'DAL', 'Undo should restore the rostered player: ' + JSON.stringify(undone));
    assert(undone.pickTeam === 'DAL', 'Undo should restore the user pick: ' + JSON.stringify(undone));

    for (const vp of [[390, 844, true], [360, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(200);
      const restart = await evaluate(page, `(() => {
        const btn = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn');
        if (!btn) return { ok: false };
        const r = btn.getBoundingClientRect();
        return { ok: r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1 && r.left >= -1, overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
      })()`);
      assert(restart.ok, `Restart should stay visible at ${vp[0]}px`);
      assert(!restart.overflowX, `live draft overflow at ${vp[0]}px`);
      await screenshot(page, `predraft-live-${vp[0]}.png`);
    }

    await page.send('Page.navigate', { url: origin + '/?from=howboutwow' });
    await waitFor(page, 'document.getElementById("startSettings") && document.querySelector(".dc-toptabs")');
    await setViewport(page, 1280, 800, false);
    await sleep(250);
    const hbwDesktop = await tabFit(page);
    assert(hbwDesktop.tabs.length === 5, 'howboutwow desktop should show 5 tabs: ' + JSON.stringify(hbwDesktop.tabs));
    assert(hbwDesktop.tabs.every(t => t.right <= hbwDesktop.width + 1 && t.left >= -1 && t.top >= -1 && t.height > 20), 'howboutwow desktop tabs should not clip: ' + JSON.stringify(hbwDesktop.tabs));
    await screenshot(page, 'predraft-hbw-1280.png');
    await setViewport(page, 390, 844, true);
    await sleep(250);
    const hbwMobile = await tabFit(page);
    assert(hbwMobile.tabs.length === 5, 'howboutwow mobile should show 5 tabs: ' + JSON.stringify(hbwMobile.tabs));
    assert(!hbwMobile.overflowX, 'howboutwow mobile overflow');
    assert(hbwMobile.tabs.every(t => t.right <= hbwMobile.width + 1 && t.left >= -1 && t.top >= -1 && t.width > 20), 'howboutwow mobile tabs should not clip: ' + JSON.stringify(hbwMobile.tabs));
    await screenshot(page, 'predraft-hbw-390.png');

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    assert(!cons.length, 'console errors: ' + cons.join(' | '));

    page.close();
    browser.close();
    console.log('ok    predraft trades browser: 5 tabs, unified Propose Trade, 1613 roster, league block, carry into draft, player offers, undo');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR predraft-trades:', e);
    process.exit(1);
  }
}

main();
