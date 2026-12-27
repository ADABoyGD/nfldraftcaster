#!/usr/bin/env node
// Headless Chrome sweep of rostered-player offer vetting across all 32 teams.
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

function summarizeOffer(o) {
  return {
    from: o.from,
    give: o.give,
    get: (o.get || []).slice(),
    getVets: (o.getVets || []).slice(),
    giveVets: (o.giveVets || []).slice(),
    playerOffer: !!o.playerOffer,
    diff: o.diff,
    ratio: o.ratio,
    targetName: o.targetName || '',
  };
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  assert(html.includes('function incomingPlayerOfferPassesVetting('), 'index.html must define incomingPlayerOfferPassesVetting');
  assert(html.includes('function searchFairPlayerPackage('), 'index.html must define searchFairPlayerPackage');
  assert(!/if\(!o\|\|o\.playerOffer\)return true;/.test(html), 'player offers must not bypass incomingOfferPassesVetting');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 10433 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-player-offer-vetting-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("startSettings") && typeof buildPlayerTradeOffer === "function" && typeof vetIncomingOffer === "function" && typeof D !== "undefined" && D && D.teams');

    const teams = await evaluate(page, 'Object.keys(D.teams)');
    assert(teams.length === 32, 'expected 32 teams, got ' + teams.length);

    const predraft = await evaluate(page, `(() => {
      const teams = Object.keys(D.teams);
      const report = [];
      const bad = {
        from: 'ARI', give: 45, givePicks: [45], get: [46], getPicks: [46], future: 0, futures: [],
        getVets: ['vet-ari-josh-sweat'], giveVets: [], playerOffer: true, ratio: 191/131, diff: 60,
        targetName: 'Josh Sweat', targetPos: 'EDGE'
      };
      for (const team of teams) {
        const sel = document.getElementById('team');
        sel.value = team;
        sel.dispatchEvent(new Event('change'));
        document.getElementById('rounds').value = '7';
        document.getElementById('rounds').dispatchEvent(new Event('change'));
        if (typeof initPreDraftLedger === 'function') initPreDraftLedger(true);
        const generated = generatePreDraftOffers(true) || [];
        const picks = ((window.__preDraftDebug() && window.__preDraftDebug().picks) || []).filter(p => p.team === team);
        const sample = [];
        const r1 = picks.find(p => p.r === 1);
        const r2 = picks.find(p => p.r === 2);
        const day2 = picks.find(p => p.r === 3) || picks.find(p => p.r >= 3);
        [r1, r2, day2].filter(Boolean).forEach(pick => {
          const forced = buildPlayerTradeOffer(pick, { force: true });
          const vets = ((window.__preDraftDebug() && window.__preDraftDebug().vetAssets) || []);
          const check = forced ? {
            ownedFrom: (forced.get || []).every(n => {
              const p = ((window.__preDraftDebug() && window.__preDraftDebug().picks) || []).find(x => x.o === n);
              return p && p.team === forced.from;
            }) && (forced.getVets || []).every(id => {
              const v = vets.find(x => x.id === id);
              return v && v.owner === forced.from && !v.franchise_overpay;
            }),
            ownedUser: (forced.giveVets || []).every(id => {
              const v = vets.find(x => x.id === id);
              return v && v.owner === team;
            }),
            passes: incomingOfferPassesVetting(forced) && validPlayerTradeOffer(forced) && !!vetIncomingOffer(JSON.parse(JSON.stringify(forced))),
            playerPts: (forced.getVets || []).reduce((s, id) => {
              const v = vets.find(x => x.id === id);
              return s + ((v && v.value) || 0);
            }, 0)
          } : null;
          sample.push({ pick: pick.o, round: pick.r, offer: forced, check });
        });
        report.push({
          team,
          generated: generated.filter(o => o.playerOffer).map(o => {
            const vets = ((window.__preDraftDebug() && window.__preDraftDebug().vetAssets) || []);
            return Object.assign({}, o, {
              check: {
                ownedFrom: (o.get || []).every(n => {
                  const p = ((window.__preDraftDebug() && window.__preDraftDebug().picks) || []).find(x => x.o === n);
                  return p && p.team === o.from;
                }) && (o.getVets || []).every(id => {
                  const v = vets.find(x => x.id === id);
                  return v && v.owner === o.from && !v.franchise_overpay;
                }),
                ownedUser: (o.giveVets || []).every(id => {
                  const v = vets.find(x => x.id === id);
                  return v && v.owner === team;
                }),
                passes: incomingOfferPassesVetting(o) && validPlayerTradeOffer(o),
                playerPts: (o.getVets || []).reduce((s, id) => {
                  const v = vets.find(x => x.id === id);
                  return s + ((v && v.value) || 0);
                }, 0)
              }
            });
          }),
          sample,
          owned: picks.map(p => p.o)
        });
      }
      const dalSel = document.getElementById('team');
      dalSel.value = 'DAL';
      dalSel.dispatchEvent(new Event('change'));
      if (typeof initPreDraftLedger === 'function') initPreDraftLedger(true);
      const dalPick = ((window.__preDraftDebug() && window.__preDraftDebug().picks) || []).find(p => p.o === 45);
      const dalForced = dalPick ? buildPlayerTradeOffer(dalPick, { force: true }) : null;
      return {
        report,
        badRejected: !vetIncomingOffer(JSON.parse(JSON.stringify(bad))) && !incomingOfferPassesVetting(bad) && !validPlayerTradeOffer(bad),
        dalForced
      };
    })()`);

    assert(predraft.badRejected, 'ARI #46 + Josh Sweat for #45 must fail rostered-player vetting');
    if (predraft.dalForced) {
      assert(!(predraft.dalForced.get || []).includes(46) || !(predraft.dalForced.getVets || []).includes('vet-ari-josh-sweat'), 'pre-draft DAL #45 must not receive #46 + Josh Sweat: ' + JSON.stringify(predraft.dalForced));
      assert(predraft.dalForced.diff == null || predraft.dalForced.diff < 40, 'pre-draft DAL player offer must not be a +60 giveaway: ' + JSON.stringify(predraft.dalForced));
    }

    let playerOfferCount = 0;
    for (const row of predraft.report) {
      const offers = [].concat(row.generated || [], (row.sample || []).filter(s => s.offer).map(s => Object.assign({}, s.offer, { check: s.check })));
      for (const o of offers) {
        playerOfferCount++;
        const snap = summarizeOffer(o);
        assert(o.playerOffer, row.team + ' sampled offer must be a rostered-player offer: ' + JSON.stringify(snap));
        const lead = (o.get || []).length ? Math.min.apply(null, o.get) : null;
        const jump = lead == null ? 0 : Math.abs(lead - o.give);
        const verdict = o.check || {};
        verdict.jump = jump;
        verdict.sweatGiveaway = (o.get || []).includes(46) && (o.getVets || []).includes('vet-ari-josh-sweat') && o.give === 45;
        assert(verdict.passes, row.team + ' pre-draft rostered-player offer failed vetting: ' + JSON.stringify(snap));
        assert(verdict.ownedFrom && verdict.ownedUser, row.team + ' pre-draft rostered-player offer used assets the teams do not own: ' + JSON.stringify(snap));
        assert(!verdict.sweatGiveaway, row.team + ' generated the banned #46 + Josh Sweat package: ' + JSON.stringify(snap));
        assert(!(verdict.playerPts >= 15 && verdict.jump > 0 && verdict.jump <= 3), row.team + ' attached a high-value player to a 1-to-3 spot gap: ' + JSON.stringify(snap));
        const round = o.give <= 32 ? 1 : o.give <= 64 ? 2 : 3;
        const cap = round <= 1 ? 28 : round === 2 ? 18 : 14;
        assert(Math.abs(o.diff || 0) <= cap + 1 || (o.ratio >= 0.88 && o.ratio <= 1.14), row.team + ' rostered-player net delta left the tight band: ' + JSON.stringify(snap));
        assert((o.ratio || 0) >= 0.88 && (o.ratio || 0) <= 1.14, row.team + ' rostered-player ratio left the tight band: ' + JSON.stringify(snap));
      }
    }

    await chooseTeam(page, 'DAL');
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

    async function jumpUntil(pickO) {
      for (let i = 0; i < 8; i++) {
        const cur = await evaluate(page, `(() => {
          const s = window.__draftDebug();
          return s && s.cur ? s.cur.o : 0;
        })()`);
        if (cur === pickO) return;
        await evaluate(page, `(() => {
          const s = window.__dcGetState();
          if (s && s.paused) document.getElementById('pause').click();
          const jump = document.getElementById('jump');
          if (jump && !jump.disabled) jump.click();
          return true;
        })()`);
        await waitFor(page, `(() => {
          const s = window.__draftDebug();
          return s && (s.done || (s.cur && s.cur.o === ${pickO}) || (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)));
        })()`, 45000);
        await evaluate(page, `(() => {
          const s = window.__dcGetState();
          if (s && !s.paused) document.getElementById('pause').click();
          return true;
        })()`);
        const now = await evaluate(page, 'window.__draftDebug() && window.__draftDebug().cur && window.__draftDebug().cur.o');
        if (now === pickO) return;
        if (now && now < pickO) {
          await evaluate(page, `(() => {
            const s = window.__dcGetState();
            const pick = s.picks[s.idx];
            const nextPlayer = (typeof avail === 'function' ? avail() : [])[0];
            if (pick && nextPlayer && typeof makePick === 'function') makePick(nextPlayer, pick);
            return true;
          })()`);
        }
      }
      const end = await evaluate(page, 'window.__draftDebug() && window.__draftDebug().cur');
      throw new Error('could not reach pick #' + pickO + ': ' + JSON.stringify(end));
    }

    await jumpUntil(17);
    await jumpUntil(45);
    await evaluate(page, `(() => {
      const s = window.__dcGetState();
      if (s && !s.paused) document.getElementById('pause').click();
      if (typeof tradeOffers === 'function') tradeOffers();
      if (typeof paintOfferSheet === 'function') paintOfferSheet();
      return true;
    })()`);
    const dalLive = await evaluate(page, `(() => {
      const s = window.__dcGetState();
      const offers = (s && s.offers) || [];
      const desk = (document.getElementById('offers') || {}).innerText || '';
      const sheet = (document.getElementById('offerSheetBody') || {}).innerText || '';
      const forced = buildPlayerTradeOffer(s.picks[s.idx], { force: true });
      return {
        cur: s.picks[s.idx],
        offers: offers.map(o => ({
          from: o.from, give: o.give, get: (o.get || []).slice(), getVets: (o.getVets || []).slice(),
          giveVets: (o.giveVets || []).slice(), playerOffer: !!o.playerOffer, diff: o.diff, ratio: o.ratio,
          passes: !o.playerOffer || (incomingOfferPassesVetting(o) && validPlayerTradeOffer(o))
        })),
        desk, sheet, forced
      };
    })()`);
    assert(dalLive.cur && dalLive.cur.o === 45 && dalLive.cur.team === 'DAL', 'DAL should be on the clock at #45: ' + JSON.stringify(dalLive.cur));
    assert(!/Josh Sweat/.test(dalLive.desk) || !/#46 \+ Josh Sweat/.test(dalLive.desk), 'Trade Desk must not show #46 + Josh Sweat: ' + dalLive.desk);
    assert(!/#46 \+ Josh Sweat/.test(dalLive.desk) && !/#46 \+ Josh Sweat/.test(dalLive.sheet), 'phone sheet and Trade Desk must not show the Sweat giveaway');
    assert(!/\+60/.test(dalLive.desk) && !/\+60/.test(dalLive.sheet), 'DAL #45 must not show a +60 chart giveaway: ' + dalLive.desk);
    (dalLive.offers || []).forEach(o => {
      assert(o.passes, 'live DAL offer failed vetting: ' + JSON.stringify(o));
      assert(!((o.get || []).includes(46) && (o.getVets || []).includes('vet-ari-josh-sweat')), 'live DAL received #46 + Josh Sweat: ' + JSON.stringify(o));
    });
    if (dalLive.forced) {
      assert(dalLive.forced.playerOffer, 'forced DAL player offer should stay a player offer');
      assert(!(dalLive.forced.get || []).includes(46) || !(dalLive.forced.getVets || []).includes('vet-ari-josh-sweat'), 'forced DAL offer must not be #46 + Sweat: ' + JSON.stringify(dalLive.forced));
      const forcedOk = await evaluate(page, `incomingOfferPassesVetting(${JSON.stringify(dalLive.forced)}) && validPlayerTradeOffer(${JSON.stringify(dalLive.forced)})`);
      assert(forcedOk, 'forced DAL player offer must pass vetting: ' + JSON.stringify(dalLive.forced));
    }
    await screenshot(page, 'player-offer-vetting-dal-45-1280.png');

    await setViewport(page, 390, 844, true);
    await sleep(200);
    await evaluate(page, `(() => {
      if (typeof setPhoneTab === 'function') setPhoneTab('trades');
      if (typeof paintOfferSheet === 'function') paintOfferSheet();
      if (typeof openSheet === 'function') openSheet('offers');
      return true;
    })()`);
    await sleep(200);
    const mobile = await evaluate(page, `(() => {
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
    assert(/Trade-down offers|Rostered player offer|They send/.test(mobile.desk + mobile.sheet), 'mobile Trade Desk or phone sheet should show DAL #45 offers: ' + JSON.stringify(mobile));
    assert(!/#46 \+ Josh Sweat/.test(mobile.desk) && !/#46 \+ Josh Sweat/.test(mobile.sheet), 'mobile Trade Desk must not show the Sweat giveaway: ' + JSON.stringify(mobile));
    assert(!/\+60/.test(mobile.desk) && !/\+60/.test(mobile.sheet), 'mobile DAL #45 must not show +60: ' + JSON.stringify(mobile));
    assert(!mobile.overflowX, 'mobile live draft overflow at 390px');
    assert(mobile.restartVisible, 'Restart should stay visible at 390px');
    await screenshot(page, 'player-offer-vetting-dal-45-390.png');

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
      const row = await evaluate(page, `(() => {
        const s = window.__dcGetState();
        const team = s.team;
        const owned = (s.picks || []).filter(p => p.team === team);
        const samples = [owned.find(p => p.r === 1), owned.find(p => p.r === 2), owned.find(p => p.r >= 3)].filter(Boolean);
        const out = [];
        samples.forEach(pick => {
          const idx = s.picks.findIndex(p => p.o === pick.o);
          s.idx = idx;
          s.paused = true;
          if (typeof tradeOffers === 'function') tradeOffers();
          const liveOffers = (s.offers || []).filter(o => o.playerOffer);
          const forced = buildPlayerTradeOffer(pick, { force: true });
          out.push({
            pick: pick.o,
            round: pick.r,
            liveOffers,
            forced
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
        const offers = [].concat(sample.liveOffers || [], sample.forced ? [sample.forced] : []);
        for (const o of offers) {
          playerOfferCount++;
          const snap = summarizeOffer(o);
          assert(o.playerOffer, row.team + ' live sample must be a rostered-player offer: ' + JSON.stringify(snap));
          assert(!((o.get || []).includes(46) && (o.getVets || []).includes('vet-ari-josh-sweat') && o.give === 45), row.team + ' live generated #46 + Josh Sweat for #45: ' + JSON.stringify(snap));
          const lead = (o.get || []).length ? Math.min.apply(null, o.get) : null;
          const jump = lead == null ? 0 : Math.abs(lead - o.give);
          const playerPts = await evaluate(page, `(${JSON.stringify(o.getVets || [])}).reduce((s,id)=>{const v=(VETS||[]).find(x=>x.id===id);return s+((v&&v.value)||0)},0)`);
          assert(!(playerPts >= 15 && jump > 0 && jump <= 3), row.team + ' live offer attached a high-value player to a tiny gap: ' + JSON.stringify(snap));
          assert((o.ratio || 0) >= 0.88 && (o.ratio || 0) <= 1.14, row.team + ' live rostered-player ratio left the tight band: ' + JSON.stringify(snap));
        }
      }
    }
    assert(playerOfferCount >= 1, 'sweep should inspect rostered-player offers');

    page.close();
    browser.close();
    console.log('ok    player offer vetting: 32-team pre-draft and live sweep, DAL #45 Trade Desk and phone sheet');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR player-offer-vetting:', e);
    process.exit(1);
  }
}

main();
