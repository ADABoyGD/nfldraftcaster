#!/usr/bin/env node
// Headless Chrome checks for pre-draft Trade offers on the setup screen.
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

async function offersSnapshot(page) {
  return evaluate(page, `(() => {
    const modal = document.getElementById('preDraftOffersModal');
    const offers = [...document.querySelectorAll('#preDraftOffersBody .offer')].map(el => ({
      head: (el.querySelector('.offerhead') || {}).textContent || '',
      pkg: (el.querySelector('.offerpkg') || {}).textContent || '',
      chart: (el.querySelector('.offerchart') || {}).textContent || '',
      why: (el.querySelector('.offerwhy') || {}).textContent || '',
      comp: (el.querySelector('.offercomp') || {}).textContent || '',
      accept: !![...el.querySelectorAll('button')].find(b => b.textContent === 'Accept'),
      decline: !![...el.querySelectorAll('button')].find(b => b.textContent === 'Decline'),
      counter: !![...el.querySelectorAll('button')].find(b => b.textContent === 'Counter')
    }));
    return {
      open: !!(modal && modal.open),
      started: document.body.classList.contains('draft-started'),
      lead: (document.getElementById('preDraftOffersLead') || {}).textContent || '',
      empty: (document.getElementById('preDraftOffersEmpty') || {}).innerText || '',
      body: (document.getElementById('preDraftOffersBody') || {}).innerText || '',
      offers,
      startVisible: !!(document.getElementById('startSettings') && document.getElementById('startSettings').offsetParent),
      scrollY: window.scrollY,
      pre: window.__preDraftDebug && window.__preDraftDebug()
    };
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
  const userDir = `/tmp/nfldc-predraft-offers-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("startSettings") && document.getElementById("offersBtn") && typeof openPreDraftOffers === "function"');
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e))); const _ce=console.error; console.error=function(){window.__consoleErrors.push([].map.call(arguments,String).join(" ")); return _ce.apply(console, arguments)}');

    await chooseTeam(page, 'CLE', 7);
    const beforeClick = await evaluate(page, 'window.scrollY');
    await evaluate(page, 'document.getElementById("offersBtn").click()');
    await waitFor(page, 'document.getElementById("preDraftOffersModal") && document.getElementById("preDraftOffersModal").open');
    let snap = await offersSnapshot(page);
    assert(!snap.started, 'setup Trade offers should open before Start Draft');
    assert(snap.open, 'Trade offers should open the pre-draft offers modal');
    assert(snap.offers.length >= 1, 'CLE should receive at least one pre-draft offer: ' + JSON.stringify(snap));
    assert(snap.offers.every(o => o.head && /·/.test(o.head)), 'each offer should show the offering team and GM: ' + JSON.stringify(snap.offers));
    assert(snap.offers.every(o => /They send/.test(o.pkg) && / for /.test(o.pkg)), 'each offer should show exact picks offered and requested: ' + JSON.stringify(snap.offers));
    assert(snap.offers.every(o => /Rich Hill chart/.test(o.chart)), 'each offer should show a Rich Hill chart comparison: ' + JSON.stringify(snap.offers));
    assert(snap.offers.every(o => o.accept && o.decline && o.counter), 'each offer should include Accept, Decline, and Counter');
    assert(Math.abs((snap.scrollY || 0) - (beforeClick || 0)) < 40, 'pre-draft Trade offers should not just scroll to Start Draft');
    const generated = (snap.pre && snap.pre.offers) || [];
    assert(generated.length >= 1, 'debug state should include generated pre-draft offers');
    const pickOffers = generated.filter(o => !o.playerOffer);
    assert(pickOffers.some(o => Math.min.apply(null, o.get || []) > o.give), 'CLE should receive at least one trade-up offer from a team picking later');
    assert(pickOffers.some(o => Math.min.apply(null, o.get || []) < o.give), 'CLE should receive at least one trade-down offer from a team picking earlier');
    generated.forEach(o => {
      if (o.playerOffer) {
        assert(typeof validPlayerTradeOffer === 'function' ? validPlayerTradeOffer(o) : true, 'CLE rostered-player offer must pass vetting: ' + JSON.stringify(o));
        return;
      }
      assert(o.give === 16 || o.give === 17, 'CLE offers should shop CLE Round 1 picks: ' + JSON.stringify(o));
      const lead = Math.min.apply(null, o.get || []);
      const givePicks = (o.givePicks && o.givePicks.length) ? o.givePicks : [o.give];
      const extraGive = givePicks.filter(n => n !== o.give);
      const extraFut = o.giveFutures || [];
      if (lead < o.give) {
        assert(extraGive.length || extraFut.length, 'a team trading down from #' + lead + ' must ask for extra capital beyond #' + o.give + ': ' + JSON.stringify(o));
        assert(o.ratio >= 0.88 && o.ratio <= 1.12, 'trade-down chart math must stay reasonably balanced: ' + JSON.stringify(o));
      } else if (lead > o.give) {
        assert((o.get || []).every(n => n > o.give), 'trade-up packages must send later picks for #' + o.give + ': ' + JSON.stringify(o));
        assert((o.get || []).length >= 2 || o.future || (o.futures && o.futures.length), 'a team trading up must send extra picks or futures beyond their lead pick: ' + JSON.stringify(o));
        assert(o.ratio >= 1 && o.ratio <= 1.22, 'trade-up chart math must stay near fair value: ' + JSON.stringify(o));
        const jump = Math.min.apply(null, o.get || []) - o.give;
        if (jump <= 3) assert((o.diff || 0) <= 30, 'short trade-up jumps must not carry an egregious overpay: ' + JSON.stringify(o));
        assert(!/Drew Mestemaker/.test(o.targetName || ''), 'named targets must be realistic for the shopped pick: ' + JSON.stringify(o));
      } else {
        throw new Error('partner lead pick cannot equal the shopped pick: ' + JSON.stringify(o));
      }
    });
    const expectedComps = await evaluate(page, `(() => {
      const offers = (window.__preDraftDebug() && window.__preDraftDebug().offers) || [];
      return offers.map(o => {
        const lead = Math.min.apply(null, o.get || []);
        const userLead = Math.min.apply(null, (o.givePicks && o.givePicks.length) ? o.givePicks : [o.give]);
        const higher = Math.min(lead, userLead);
        return {
          higher,
          higherLine: (typeof compFor === 'function' && (compFor(higher) || {}).on_screen_line) || '',
          shopLine: (typeof compFor === 'function' && (compFor(userLead) || {}).on_screen_line) || ''
        };
      });
    })()`);
    snap.offers.forEach((card, i) => {
      const o = generated[i];
      if (!o) return;
      if (o.playerOffer) return;
      const lead = Math.min.apply(null, o.get || []);
      const userLead = Math.min.apply(null, (o.givePicks && o.givePicks.length) ? o.givePicks : [o.give]);
      const expected = expectedComps[i] || {};
      if (lead < userLead) {
        assert(/They send #/.test(card.pkg) && / for #/.test(card.pkg), 'trade-down offer should show both sides of the package: ' + card.pkg);
        const giveNums = [...String(card.pkg).split(' for ')[1].matchAll(/#(\d+)/g)].map(m => +m[1]);
        assert(giveNums.includes(o.give) && giveNums.length + ((o.giveFutures || []).length) >= 2, 'visible trade-down package must include user pick plus extra capital: ' + card.pkg);
        assert(!/wants to move up/i.test(card.why), 'rival trade-down copy must not say the GM wants to move up: ' + card.why);
        assert(/move down|trade back|trading back/i.test(card.why), 'rival trade-down copy should say the GM is moving down or trading back: ' + card.why);
        assert(/move up|trade up/i.test(card.why), 'rival trade-down copy should invite the user to move up: ' + card.why);
        assert(card.comp && card.comp === expected.higherLine, 'trade-down comp should match the higher pick #' + lead + ': ' + card.comp);
        if (expected.shopLine && expected.shopLine !== expected.higherLine) {
          assert(card.comp !== expected.shopLine, 'trade-down comp must not reuse the shopped-pick comp for #' + userLead + ': ' + card.comp);
        }
      } else if (lead > userLead) {
        assert(/wants to move up|move up for your pick|wants your slot/i.test(card.why), 'rival trade-up copy should say the GM wants to move up: ' + card.why);
        assert(!/looking to move down|wants to trade back|offering to move down/i.test(card.why), 'rival trade-up copy must not say the GM is moving down: ' + card.why);
        assert(card.comp && card.comp === expected.higherLine, 'trade-up comp should match the user pick #' + userLead + ': ' + card.comp);
      }
    });
    assert(snap.offers.some((card, i) => {
      const o = generated[i];
      return o && !o.playerOffer && Math.min.apply(null, o.get || []) < o.give;
    }), 'CLE should show at least one rival trade-down offer card');
    assert(snap.offers.some((card, i) => {
      const o = generated[i];
      return o && !o.playerOffer && Math.min.apply(null, o.get || []) > o.give;
    }), 'CLE should show at least one rival trade-up offer card');
    await screenshot(page, 'predraft-trade-offers.png');

    const first = snap.pre.offers[0];
    const firstGive = (first.givePicks && first.givePicks.length) ? first.givePicks : [first.give];
    await evaluate(page, 'acceptOffer(0)');
    await waitFor(page, 'window.__preDraftDebug && (window.__preDraftDebug().userTrades || []).length >= 1');
    const afterAccept = await evaluate(page, 'window.__preDraftDebug()');
    const acquired = (afterAccept.picks || []).filter(p => first.get.includes(p.o));
    assert(acquired.length === first.get.length && acquired.every(p => p.team === 'CLE'), 'accepting a pre-draft offer should move the offered picks to CLE: ' + JSON.stringify({ first, acquired }));
    firstGive.forEach(n => {
      const given = (afterAccept.picks || []).find(p => p.o === n);
      assert(given && given.team === first.from, 'accepting a pre-draft offer should send pick #' + n + ': ' + JSON.stringify(given));
    });
    const snapText = await evaluate(page, 'document.getElementById("teamSnapshot").innerText');
    first.get.forEach(n => assert(snapText.includes('#' + n), 'setup snapshot should show acquired pick #' + n + ': ' + snapText));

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
    const live = await debug(page);
    first.get.forEach(n => {
      const pick = (live.picks || []).find(p => p.o === n);
      assert(pick && pick.team === 'CLE', 'Start Draft should carry acquired pick #' + n + ' into the draft: ' + JSON.stringify(pick));
    });
    firstGive.forEach(n => {
      const liveGive = (live.picks || []).find(p => p.o === n);
      assert(liveGive && liveGive.team === first.from, 'Start Draft should keep traded-away pick #' + n + ' with the offering team: ' + JSON.stringify(liveGive));
    });
    assert((live.userTrades || []).length >= 1, 'Start Draft should keep the pre-draft trade log');
    const modalAfterStart = await evaluate(page, 'document.getElementById("preDraftOffersModal") && document.getElementById("preDraftOffersModal").open');
    assert(!modalAfterStart, 'starting the draft should close the pre-draft offers modal');

    await evaluate(page, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      if (s && !s.paused && !s.done) document.getElementById('pause').click();
      return true;
    })()`);
    await evaluate(page, 'document.getElementById("offersBtn").click()');
    await sleep(250);
    const mid = await evaluate(page, `({
      predraftOpen: !!(document.getElementById('preDraftOffersModal') && document.getElementById('preDraftOffersModal').open),
      desk: !!(document.getElementById('tradeDesk')),
      started: document.body.classList.contains('draft-started')
    })`);
    assert(mid.started && !mid.predraftOpen && mid.desk, 'mid-draft Trade offers should keep the live trade desk path: ' + JSON.stringify(mid));

    await evaluate(page, `(() => {
      const s = window.__dcGetState();
      if (s && !s.paused) document.getElementById('pause').click();
      const teams = s.userTeams || [s.team];
      const pick = (s.picks || []).find(p => teams.includes(p.team) && p.r === 1) || s.picks[s.idx];
      const userLater = (s.picks || []).filter(p => teams.includes(p.team) && p.o !== pick.o);
      let down = null;
      for (let n = pick.o - 1; n >= Math.max(1, pick.o - 8) && !down; n--) {
        const leadPick = (s.picks || []).find(p => p.o === n);
        if (!leadPick || teams.includes(leadPick.team)) continue;
        const extras = [null].concat(userLater.slice(0, 4));
        for (const extra of extras) {
          const givePicks = extra ? [pick.o, extra.o] : [pick.o];
          const paid = givePicks.reduce((sum, o) => sum + chartVal(o), 0);
          const recv = chartVal(n);
          const ratio = recv / paid;
          const jump = pick.o - n;
          const band = typeof tradeDownRatioBand === 'function' ? tradeDownRatioBand(jump) : { min: 0.88, max: 1.12 };
          if (ratio < band.min || ratio > band.max) continue;
          const built = { from: leadPick.team, give: pick.o, givePicks, get: [n], getPicks: [n], future: 0, futures: [], kind: 'trade-down', diff: Math.round(recv - paid), ratio };
          const vetted = typeof vetIncomingOffer === 'function' ? vetIncomingOffer(JSON.parse(JSON.stringify(built))) : built;
          if (vetted) { down = vetted; break; }
        }
      }
      let up = null;
      for (let n = pick.o + 1; n <= pick.o + 16 && !up; n++) {
        const leadPick = (s.picks || []).find(p => p.o === n);
        if (!leadPick || teams.includes(leadPick.team)) continue;
        const sweet = (s.picks || []).find(p => p.team === leadPick.team && p.o > n);
        if (!sweet) continue;
        const built = { from: leadPick.team, give: pick.o, givePicks: [pick.o], get: [n, sweet.o], getPicks: [n, sweet.o], future: 0, futures: [], kind: 'trade-up' };
        const vetted = typeof vetIncomingOffer === 'function' ? vetIncomingOffer(JSON.parse(JSON.stringify(built))) : null;
        if (vetted) up = vetted;
      }
      if (!down || !up) throw new Error('could not build vetted live directional offers for copy checks');
      s.offers = [down, up];
      if (typeof renderOfferDesk === 'function') renderOfferDesk(true);
      return pick.o;
    })()`);
    const liveCopy = await evaluate(page, `([...document.querySelectorAll('#offers .offer')].map(el => ({
      why: (el.querySelector('.offerwhy') || {}).textContent || '',
      comp: (el.querySelector('.offercomp') || {}).textContent || '',
      pkg: (el.querySelector('.offerpkg') || {}).textContent || ''
    })))`);
    assert(liveCopy.length >= 2, 'live offer desk should render both injected offers: ' + JSON.stringify(liveCopy));
    const livePick = await evaluate(page, `(() => {
      const s = window.__dcGetState();
      return s && s.offers && s.offers[0] && s.offers[0].give;
    })()`);
    const liveExpected = await evaluate(page, `(() => {
      const offers = window.__dcGetState().offers || [];
      const down = offers.find(o => Math.min.apply(null, o.get || []) < o.give) || offers[0];
      const up = offers.find(o => Math.min.apply(null, o.get || []) > o.give) || offers[1];
      const pick = (up && up.give) || (down && down.give);
      const downLead = down ? Math.min.apply(null, down.get || []) : Math.max(1, pick - 3);
      return {
        down: (typeof compFor === 'function' && (compFor(downLead) || {}).on_screen_line) || '',
        up: (typeof compFor === 'function' && (compFor(pick) || {}).on_screen_line) || ''
      };
    })()`);
    const liveDown = liveCopy.find(o => /move down|trade back/i.test(o.why));
    const liveUp = liveCopy.find(o => /wants to move up|move up for your pick|wants your slot/i.test(o.why));
    if (livePick > 3 && livePick - 3 !== livePick) {
      assert(liveDown, 'live rival trade-down offer should say the GM is moving down: ' + JSON.stringify(liveCopy));
      assert(!/wants to move up/i.test(liveDown.why), 'live rival trade-down copy must not say the GM wants to move up: ' + liveDown.why);
      assert(liveDown.comp === liveExpected.down, 'live trade-down comp should match the higher pick: ' + liveDown.comp);
      if (liveExpected.up && liveExpected.up !== liveExpected.down) {
        assert(liveDown.comp !== liveExpected.up, 'live trade-down comp must not reuse the shopped-pick comp: ' + liveDown.comp);
      }
    }
    assert(liveUp, 'live rival trade-up offer should say the GM wants to move up: ' + JSON.stringify(liveCopy));
    assert(liveUp.comp === liveExpected.up, 'live trade-up comp should match the user pick: ' + liveUp.comp);

    await evaluate(page, 'document.getElementById("restartBtn").click()');
    await waitFor(page, '!document.body.classList.contains("draft-started") && document.getElementById("startSettings")');

    await chooseTeam(page, 'CLE', 7);
    await evaluate(page, 'document.getElementById("offersBtn").click()');
    await waitFor(page, 'document.getElementById("preDraftOffersModal") && document.getElementById("preDraftOffersModal").open');
    const cleOpen = await offersSnapshot(page);
    assert(/Cleveland/.test(cleOpen.lead), 'CLE offers modal should name the selected team: ' + cleOpen.lead);

    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'MIA';
      team.dispatchEvent(new Event('change'));
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("preDraftOffersModal").open && /Miami/.test(document.getElementById("preDraftOffersLead").textContent || "")');
    const mia = await offersSnapshot(page);
    assert(mia.pre && mia.pre.team === 'MIA', 'switching YOUR TEAM should refresh pre-draft offers for the new team: ' + JSON.stringify(mia.pre && mia.pre.team));
    assert(/#1/.test(mia.lead) || (mia.pre.offers || []).some(o => o.give === 1) || /pick #1/.test(mia.empty + mia.body), 'MIA offers should shop pick #1: ' + JSON.stringify({ lead: mia.lead, offers: mia.pre && mia.pre.offers, empty: mia.empty }));

    await evaluate(page, `(() => {
      let guard = 0;
      while ((window.__preDraftDebug() && (window.__preDraftDebug().offers || []).length) && guard < 12) {
        declineOffer(0);
        guard++;
      }
      return true;
    })()`);
    const emptied = await offersSnapshot(page);
    assert(/No rival GMs are calling on pick #/.test(emptied.empty), 'declining every offer should show a clear empty state: ' + emptied.empty);
    assert(/Check again/.test(emptied.body) && /Trade-Up Builder/.test(emptied.body), 'empty state should offer Check again and Trade-Up Builder: ' + emptied.body);

    await evaluate(page, 'document.getElementById("preDraftOffersAgainBtn").click()');
    await waitFor(page, 'document.getElementById("preDraftOffersModal").open');
    const again = await offersSnapshot(page);
    assert(again.open, 'Check again should keep the pre-draft offers modal open');

    await setViewport(page, 390, 720, true);
    await sleep(200);
    await evaluate(page, `(() => {
      const modal = document.getElementById('preDraftOffersModal');
      if (modal && !modal.open) document.getElementById('offersBtn').click();
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("preDraftOffersModal") && document.getElementById("preDraftOffersModal").open');
    const mobile = await evaluate(page, `(() => {
      const modal = document.getElementById('preDraftOffersModal');
      const r = modal.getBoundingClientRect();
      return { left: r.left, right: r.right, width: window.innerWidth, open: modal.open };
    })()`);
    assert(mobile.open && mobile.left >= -1 && mobile.right <= mobile.width + 1, 'pre-draft offers modal should not clip at 390px: ' + JSON.stringify(mobile));
    await screenshot(page, 'predraft-trade-offers-390.png');

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    assert(!cons.length, 'console errors: ' + cons.join(' | '));

    page.close();
    browser.close();
    console.log('ok    predraft offers browser: setup modal, accept into draft, team switch, empty state, mid-draft desk');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR predraft-offers:', e);
    process.exit(1);
  }
}

main();
