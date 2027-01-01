#!/usr/bin/env node
// Headless Chrome sweep of the mandatory incoming-offer choke point.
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

async function chooseTeam(page, team) {
  await evaluate(page, `(() => {
    localStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = '7';
    document.getElementById('rounds').dispatchEvent(new Event('change'));
    return true;
  })()`);
}

function offerAuditScript() {
  return `(() => {
    const vets = (typeof VETS !== 'undefined' ? VETS : []);
    const vetName = id => {
      const live = (typeof vetAssetById === 'function' && vetAssetById(id)) || vets.find(v => v.id === id);
      return live && live.name || '';
    };
    window.__auditIncomingOffer = (o, team) => {
      const why = typeof offerWhy === 'function' ? offerWhy(o) : '';
      const names = [].concat(o.getVets || [], o.giveVets || []).map(vetName).filter(Boolean);
      const eyeingOutgoing = names.some(name => why.includes('Eyeing ' + name));
      const lamarDump = o.from === 'BAL' && (o.getVets || []).includes('vet-bal-lamar-jackson') && team === 'PIT' && ((o.givePicks && o.givePicks.length) || 1) <= 1 && !(o.giveFutures && o.giveFutures.length);
      const passes = typeof incomingOfferPassesVetting === 'function' && incomingOfferPassesVetting(o)
        && (!o.playerOffer && !(o.getVets || []).length && !(o.giveVets || []).length
          ? true
          : (typeof validPlayerTradeOffer === 'function' ? validPlayerTradeOffer(o) : false) || !((o.getVets || []).length || (o.giveVets || []).length));
      const finalized = typeof finalizeIncomingOffers === 'function' ? finalizeIncomingOffers([JSON.parse(JSON.stringify(o))]) : [];
      return {
        from: o.from,
        give: o.give,
        givePicks: (o.givePicks && o.givePicks.length ? o.givePicks : [o.give]).slice(),
        giveFutures: (o.giveFutures || []).slice(),
        get: (o.get || []).slice(),
        getVets: (o.getVets || []).slice(),
        giveVets: (o.giveVets || []).slice(),
        playerOffer: !!o.playerOffer,
        diff: o.diff,
        ratio: o.ratio,
        targetName: o.targetName || '',
        why,
        eyeingOutgoing,
        lamarDump,
        passes,
        kept: finalized.length === 1
      };
    };
    return true;
  })()`;
}

function assertAuditedOffer(rowTeam, o, surface) {
  assert(o.passes && o.kept, surface + ' ' + rowTeam + ' offer failed the choke point: ' + JSON.stringify(o));
  assert(!o.eyeingOutgoing, surface + ' ' + rowTeam + ' offer used Eyeing for an outgoing veteran: ' + JSON.stringify(o));
  assert(!/Eyeing Lamar Jackson/.test(o.why || ''), surface + ' ' + rowTeam + ' offer said Eyeing Lamar Jackson: ' + JSON.stringify(o));
  assert(!o.lamarDump, surface + ' Baltimore offered Lamar Jackson to PIT for a single late pick: ' + JSON.stringify(o));
  if (o.playerOffer || (o.getVets || []).length || (o.giveVets || []).length) {
    assert((o.ratio || 0) >= 0.88 && (o.ratio || 0) <= 1.14, surface + ' ' + rowTeam + ' rostered-player ratio left the tight band: ' + JSON.stringify(o));
    const round = o.give <= 32 ? 1 : o.give <= 64 ? 2 : 3;
    const cap = round <= 1 ? 28 : round === 2 ? 18 : 12;
    assert(Math.abs(o.diff || 0) <= cap + 1 || ((o.ratio || 0) >= 0.88 && (o.ratio || 0) <= 1.08), surface + ' ' + rowTeam + ' rostered-player giveaway left the overpay cap: ' + JSON.stringify(o));
  } else {
    assert((o.ratio || 0) <= 1.36, surface + ' ' + rowTeam + ' pick offer left the Rich Hill ceiling: ' + JSON.stringify(o));
    assert((o.diff || 0) < 60 || (o.ratio || 0) <= 1.22, surface + ' ' + rowTeam + ' pick offer carried a +60-style giveaway: ' + JSON.stringify(o));
  }
  assert((o.diff || 0) < 100, surface + ' ' + rowTeam + ' offer showed an egregious chart giveaway: ' + JSON.stringify(o));
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  assert(html.includes('function finalizeIncomingOffers('), 'index.html must define finalizeIncomingOffers');
  assert(html.includes('function vetIncomingOffer('), 'index.html must define vetIncomingOffer');
  assert(html.includes('function divisionEliteDumpBlocked('), 'index.html must define divisionEliteDumpBlocked');
  assert(!/visibleIncomingOffers\(list\)\{\s*return \(list\|\|\[\]\)\.filter\(o=>!o\|\|!o\.playerOffer/.test(html), 'render filter must not skip pick-only offers');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 10633 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-incoming-offer-choke-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("startSettings") && typeof finalizeIncomingOffers === "function" && typeof vetIncomingOffer === "function" && typeof D !== "undefined" && D && D.teams');
    await evaluate(page, offerAuditScript());

    const teams = await evaluate(page, 'Object.keys(D.teams)');
    assert(teams.length === 32, 'expected 32 teams, got ' + teams.length);

    const predraft = await evaluate(page, `(() => {
      const teams = Object.keys(D.teams);
      const report = [];
      const lamar31 = {
        from: 'BAL', give: 31, givePicks: [31], get: [], getPicks: [], future: 0, futures: [],
        getVets: ['vet-bal-lamar-jackson'], giveVets: [], playerOffer: true, ratio: 1049/190, diff: 859,
        targetName: 'Lamar Jackson', targetPos: 'QB', need: 100,
        rumorNote: 'Jason La Canfora reported in December 2026 that Lamar Jackson could leave Baltimore and named six possible suitors.'
      };
      const lamar55 = Object.assign({}, lamar31, { give: 55, givePicks: [55], ratio: 1049/101, diff: 948 });
      const unflagged = Object.assign({}, lamar31, { playerOffer: false });
      for (const team of teams) {
        const sel = document.getElementById('team');
        sel.value = team;
        sel.dispatchEvent(new Event('change'));
        document.getElementById('rounds').value = '7';
        document.getElementById('rounds').dispatchEvent(new Event('change'));
        if (typeof initPreDraftLedger === 'function') initPreDraftLedger(true);
        const generated = generatePreDraftOffers(true) || [];
        const picks = ((window.__preDraftDebug() && window.__preDraftDebug().picks) || []).filter(p => p.team === team && p.r <= 3);
        const forced = [];
        picks.forEach(pick => {
          const offer = buildPlayerTradeOffer(pick, { force: true });
          if (offer) forced.push(offer);
        });
        report.push({
          team,
          generated: generated.map(o => window.__auditIncomingOffer(o, team)),
          forced: forced.map(o => window.__auditIncomingOffer(o, team))
        });
      }
      const pitSel = document.getElementById('team');
      pitSel.value = 'PIT';
      pitSel.dispatchEvent(new Event('change'));
      if (typeof initPreDraftLedger === 'function') initPreDraftLedger(true);
      const p31 = preDraft.picks.find(p => p.o === 31);
      const p55 = preDraft.picks.find(p => p.o === 55);
      p31.team = 'PIT';
      p55.team = 'PIT';
      preDraft.offersReady = false;
      const pitForced31 = buildPlayerTradeOffer(p31, { force: true });
      const pitForced55 = buildPlayerTradeOffer(p55, { force: true });
      const pitGenerated = generatePreDraftOffers(true) || [];
      return {
        report,
        lamar31Rejected: !vetIncomingOffer(JSON.parse(JSON.stringify(lamar31))) && !incomingOfferPassesVetting(lamar31) && finalizeIncomingOffers([lamar31]).length === 0,
        lamar55Rejected: !vetIncomingOffer(JSON.parse(JSON.stringify(lamar55))) && !incomingOfferPassesVetting(lamar55) && finalizeIncomingOffers([lamar55]).length === 0,
        unflaggedRejected: finalizeIncomingOffers([unflagged]).length === 0,
        whyUnflagged: offerWhy(unflagged),
        pitForced31,
        pitForced55,
        pitGenerated: pitGenerated.map(o => window.__auditIncomingOffer(o, 'PIT'))
      };
    })()`);

    assert(predraft.lamar31Rejected, 'Baltimore Lamar Jackson for #31 must fail the choke point');
    assert(predraft.lamar55Rejected, 'Baltimore Lamar Jackson for #55 must fail the choke point');
    assert(predraft.unflaggedRejected, 'an unflagged Lamar player package must still fail the choke point');
    assert(!/Eyeing Lamar Jackson/.test(predraft.whyUnflagged || ''), 'rostered-player copy must never Eyeing the outgoing veteran: ' + predraft.whyUnflagged);
    if (predraft.pitForced31) {
      assert(!(predraft.pitForced31.from === 'BAL' && (predraft.pitForced31.getVets || []).includes('vet-bal-lamar-jackson')), 'forced PIT #31 offer must not be Lamar for a late first: ' + JSON.stringify(predraft.pitForced31));
    }
    if (predraft.pitForced55) {
      assert(!(predraft.pitForced55.from === 'BAL' && (predraft.pitForced55.getVets || []).includes('vet-bal-lamar-jackson')), 'forced PIT #55 offer must not be Lamar for a second: ' + JSON.stringify(predraft.pitForced55));
    }

    let offerCount = 0;
    for (const row of predraft.report) {
      for (const o of [].concat(row.generated || [], row.forced || [])) {
        offerCount++;
        assertAuditedOffer(row.team, o, 'pre-draft');
      }
    }
    for (const o of predraft.pitGenerated || []) {
      offerCount++;
      assertAuditedOffer('PIT', o, 'pre-draft PIT acquired');
    }
    assert(offerCount >= 32, '32-team pre-draft sweep should inspect incoming offers, got ' + offerCount);

    await chooseTeam(page, 'PIT');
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
    await evaluate(page, offerAuditScript());

    async function showPitPick(pickO) {
      return evaluate(page, `(() => {
        const s = window.__dcGetState();
        s.paused = true;
        const p31 = s.picks.find(p => p.o === 31);
        const p55 = s.picks.find(p => p.o === 55);
        p31.team = 'PIT';
        p55.team = 'PIT';
        s.userTeams = ['PIT'];
        s.team = 'PIT';
        s.idx = s.picks.findIndex(p => p.o === ${pickO});
        if (typeof tradeOffers === 'function') tradeOffers();
        if (typeof renderOfferDesk === 'function') renderOfferDesk(true);
        if (typeof paintOfferSheet === 'function') paintOfferSheet();
        const pick = s.picks[s.idx];
        const forced = buildPlayerTradeOffer(pick, { force: true });
        const injected = finalizeIncomingOffers([{
          from: 'BAL', give: pick.o, givePicks: [pick.o], get: [], getPicks: [], future: 0, futures: [],
          getVets: ['vet-bal-lamar-jackson'], giveVets: [], playerOffer: true, ratio: 9, diff: pick.o === 31 ? 859 : 948,
          targetName: 'Lamar Jackson', targetPos: 'QB', need: 100,
          rumorNote: 'Jason La Canfora reported in December 2026 that Lamar Jackson could leave Baltimore and named six possible suitors.'
        }]);
        return {
          cur: { o: pick.o, team: pick.team, orig: pick.orig, r: pick.r },
          offers: (s.offers || []).map(o => window.__auditIncomingOffer(o, 'PIT')),
          forced: forced ? window.__auditIncomingOffer(forced, 'PIT') : null,
          injected: injected.length,
          desk: (document.getElementById('offers') || {}).innerText || '',
          sheet: (document.getElementById('offerSheetBody') || {}).innerText || ''
        };
      })()`);
    }

    const pit31 = await showPitPick(31);
    assert(pit31.cur && pit31.cur.o === 31 && pit31.cur.team === 'PIT', 'PIT should be on the clock at #31: ' + JSON.stringify(pit31.cur));
    assert(pit31.injected === 0, 'injected Lamar for #31 must be dropped before render');
    (pit31.offers || []).forEach(o => assertAuditedOffer('PIT', o, 'live PIT #31'));
    if (pit31.forced) assertAuditedOffer('PIT', pit31.forced, 'forced live PIT #31');
    assert(!/They send Lamar Jackson/.test(pit31.desk) && !/They send Lamar Jackson/.test(pit31.sheet), 'PIT #31 Trade Desk must not offer Lamar Jackson: ' + pit31.desk);
    assert(!/\+859/.test(pit31.desk) && !/\+859/.test(pit31.sheet), 'PIT #31 must not show a +859 giveaway');
    assert(!/Eyeing Lamar Jackson/.test(pit31.desk + pit31.sheet), 'PIT #31 copy must not Eyeing Lamar Jackson');
    await screenshot(page, 'incoming_offer_choke_pit_31_1280.png');

    await setViewport(page, 390, 844, true);
    await sleep(200);
    await evaluate(page, `(() => {
      if (typeof setPhoneTab === 'function') setPhoneTab('trades');
      if (typeof paintOfferSheet === 'function') paintOfferSheet();
      if (typeof openSheet === 'function') openSheet('offers');
      return true;
    })()`);
    await sleep(200);
    const mobile31 = await evaluate(page, `(() => {
      const desk = document.getElementById('offers');
      const sheet = document.getElementById('offerSheetBody');
      const restart = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn');
      const r = restart ? restart.getBoundingClientRect() : null;
      return {
        desk: (desk || {}).innerText || '',
        sheet: (sheet || {}).innerText || '',
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        restartVisible: !!(r && r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1)
      };
    })()`);
    assert(/Trade-down offers|They send|No trade-down offers/.test(mobile31.desk + mobile31.sheet), 'mobile PIT #31 should show the Trade Desk or phone sheet: ' + JSON.stringify(mobile31));
    assert(!/They send Lamar Jackson/.test(mobile31.desk + mobile31.sheet), 'mobile PIT #31 must not offer Lamar Jackson: ' + JSON.stringify(mobile31));
    assert(!/\+859/.test(mobile31.desk + mobile31.sheet), 'mobile PIT #31 must not show +859');
    assert(!mobile31.overflowX, 'mobile live draft overflow at 390px on PIT #31');
    assert(mobile31.restartVisible, 'Restart should stay visible at 390px');
    await screenshot(page, 'incoming_offer_choke_pit_31_390.png');

    await setViewport(page, 1280, 800, false);
    const pit55 = await showPitPick(55);
    assert(pit55.cur && pit55.cur.o === 55 && pit55.cur.team === 'PIT', 'PIT should be on the clock at #55: ' + JSON.stringify(pit55.cur));
    assert(pit55.injected === 0, 'injected Lamar for #55 must be dropped before render');
    (pit55.offers || []).forEach(o => assertAuditedOffer('PIT', o, 'live PIT #55'));
    if (pit55.forced) assertAuditedOffer('PIT', pit55.forced, 'forced live PIT #55');
    assert(!/They send Lamar Jackson/.test(pit55.desk) && !/They send Lamar Jackson/.test(pit55.sheet), 'PIT #55 Trade Desk must not offer Lamar Jackson: ' + pit55.desk);
    assert(!/\+948/.test(pit55.desk) && !/\+948/.test(pit55.sheet), 'PIT #55 must not show a +948 giveaway');
    await screenshot(page, 'incoming_offer_choke_pit_55_1280.png');

    await setViewport(page, 390, 844, true);
    await sleep(200);
    await evaluate(page, `(() => {
      if (typeof setPhoneTab === 'function') setPhoneTab('trades');
      if (typeof paintOfferSheet === 'function') paintOfferSheet();
      if (typeof openSheet === 'function') openSheet('offers');
      return true;
    })()`);
    await sleep(200);
    const mobile55 = await evaluate(page, `(() => {
      const desk = (document.getElementById('offers') || {}).innerText || '';
      const sheet = (document.getElementById('offerSheetBody') || {}).innerText || '';
      return { desk, sheet, overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
    })()`);
    assert(!/They send Lamar Jackson/.test(mobile55.desk + mobile55.sheet), 'mobile PIT #55 must not offer Lamar Jackson: ' + JSON.stringify(mobile55));
    assert(!/\+948/.test(mobile55.desk + mobile55.sheet), 'mobile PIT #55 must not show +948');
    assert(!mobile55.overflowX, 'mobile live draft overflow at 390px on PIT #55');
    await screenshot(page, 'incoming_offer_choke_pit_55_390.png');

    await setViewport(page, 1280, 800, false);
    await evaluate(page, 'document.getElementById("restartBtn").click()');
    await waitFor(page, '!document.body.classList.contains("draft-started") && document.getElementById("startSettings")');

    const liveSweep = [];
    for (const team of teams) {
      await chooseTeam(page, team);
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
      await evaluate(page, offerAuditScript());
      const row = await evaluate(page, `(() => {
        const s = window.__dcGetState();
        const team = s.team;
        const owned = (s.picks || []).filter(p => p.team === team && p.r <= 3);
        const out = [];
        owned.forEach(pick => {
          const idx = s.picks.findIndex(p => p.o === pick.o);
          s.idx = idx;
          s.paused = true;
          if (typeof tradeOffers === 'function') tradeOffers();
          const liveOffers = (s.offers || []).map(o => window.__auditIncomingOffer(o, team));
          const forced = buildPlayerTradeOffer(pick, { force: true });
          out.push({
            pick: pick.o,
            round: pick.r,
            liveOffers,
            forced: forced ? window.__auditIncomingOffer(forced, team) : null,
            desk: (document.getElementById('offers') || {}).innerText || ''
          });
        });
        return { team, samples: out };
      })()`);
      liveSweep.push(row);
      await evaluate(page, 'document.getElementById("restartBtn").click()');
      await waitFor(page, '!document.body.classList.contains("draft-started") && document.getElementById("startSettings")');
    }

    for (const row of liveSweep) {
      for (const sample of row.samples) {
        for (const o of sample.liveOffers || []) {
          offerCount++;
          assertAuditedOffer(row.team, o, 'live R' + sample.round);
        }
        if (sample.forced) {
          offerCount++;
          assertAuditedOffer(row.team, sample.forced, 'forced live R' + sample.round);
        }
        assert(!/Eyeing Lamar Jackson/.test(sample.desk || ''), row.team + ' live desk said Eyeing Lamar Jackson at #' + sample.pick);
        if (row.team === 'PIT') {
          assert(!/They send Lamar Jackson/.test(sample.desk || ''), 'PIT live desk offered Lamar Jackson at #' + sample.pick + ': ' + sample.desk);
          assert(!(sample.liveOffers || []).some(o => o.from === 'BAL' && (o.getVets || []).includes('vet-bal-lamar-jackson')), 'PIT must not receive a Baltimore Lamar offer at #' + sample.pick);
        }
      }
    }
    assert(offerCount >= 32, 'sweep should inspect incoming offers');

    page.close();
    browser.close();
    console.log('ok    incoming offer choke: 32-team pre-draft and live rounds 1-3, PIT #31 and #55 Trade Desk');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR incoming-offer-choke:', e);
    process.exit(1);
  }
}

main();
