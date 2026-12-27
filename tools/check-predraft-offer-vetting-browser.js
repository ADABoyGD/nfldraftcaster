#!/usr/bin/env node
// Headless Chrome sweep of pre-draft offer vetting across all 32 teams.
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

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  assert(html.includes('function vetIncomingOffer('), 'index.html must define vetIncomingOffer');
  assert(html.includes('function prospectFitsOfferWindow('), 'index.html must define prospectFitsOfferWindow');
  assert(html.includes('function buyerHoldsNearbyEarlierPick('), 'index.html must define buyerHoldsNearbyEarlierPick');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 10133 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-predraft-vetting-chrome-${process.pid}`;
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
    await waitFor(page, 'document.getElementById("startSettings") && typeof generatePreDraftOffers === "function" && typeof vetIncomingOffer === "function" && typeof D !== "undefined" && D && D.teams');

    const teams = await evaluate(page, 'Object.keys(D.teams)');
    assert(teams.length === 32, 'expected 32 teams, got ' + teams.length);

    const sweep = await evaluate(page, `(() => {
      const teams = Object.keys(D.teams);
      const report = [];
      for (const team of teams) {
        const sel = document.getElementById('team');
        sel.value = team;
        sel.dispatchEvent(new Event('change'));
        document.getElementById('rounds').value = '7';
        document.getElementById('rounds').dispatchEvent(new Event('change'));
        if (typeof initPreDraftLedger === 'function') initPreDraftLedger(true);
        const offers = generatePreDraftOffers(true) || [];
        const picks = (window.__preDraftDebug() && window.__preDraftDebug().picks) || [];
        const owned = picks.filter(p => p.team === team);
        report.push({
          team,
          offers: offers.map(o => ({
            from: o.from,
            give: o.give,
            get: (o.get || []).slice(),
            givePicks: (o.givePicks && o.givePicks.length ? o.givePicks : [o.give]).slice(),
            futures: (o.futures || []).slice(),
            future: o.future || 0,
            diff: o.diff,
            ratio: o.ratio,
            targetName: o.targetName || '',
            targetPos: o.targetPos || '',
            need: o.need || 0,
            jump: o.jump || Math.abs(Math.min.apply(null, o.get || [0]) - o.give),
            playerOffer: !!o.playerOffer,
            getVets: (o.getVets || []).slice(),
            giveVets: (o.giveVets || []).slice(),
            passes: typeof incomingOfferPassesVetting === 'function' ? incomingOfferPassesVetting(o) : false,
            valid: typeof validPreDraftIncomingOffer === 'function' ? validPreDraftIncomingOffer(o) : false
          })),
          owned: owned.map(p => p.o)
        });
      }
      return report;
    })()`);

    const data = JSON.parse(readFileSync(join(root, 'data.json'), 'utf8'));
    const byName = new Map(data.prospects.map(p => [p.name, p]));
    const isOut = p => {
      const s = String(p && p.draft_status || '').toLowerCase();
      return s.includes('returning to school') || s.includes('transfer portal');
    };

    let offerCount = 0;
    for (const row of sweep) {
      for (const o of row.offers) {
        offerCount++;
        assert(o.passes && o.valid, row.team + ' offer failed vetting: ' + JSON.stringify(o));
        if (o.playerOffer) {
          assert((o.diff || 0) <= 18 || o.give <= 32, row.team + ' rostered-player offer overpaid: ' + JSON.stringify(o));
          assert(!(o.get || []).includes(o.give + 1) || !(o.getVets || []).length, row.team + ' rostered-player offer attached a player to a 1-spot jump: ' + JSON.stringify(o));
          continue;
        }
        const lead = Math.min.apply(null, o.get || []);
        const jump = Math.abs(lead - o.give);
        if (lead > o.give) {
          assert(o.ratio >= 1, row.team + ' trade-up ratio below chart: ' + JSON.stringify(o));
          if (jump <= 3 && o.give >= 11 && o.give <= 32) {
            assert((o.diff || 0) <= 30, row.team + ' short mid-first jump overpaid: ' + JSON.stringify(o));
          }
          if (jump <= 3) {
            assert(o.ratio <= 1.10, row.team + ' short jump ratio too rich: ' + JSON.stringify(o));
          }
          const rivalOwned = (sweep.find(x => x.team === o.from) || {}).owned || [];
          assert(!rivalOwned.some(n => n < o.give && o.give - n <= 3), row.team + ' accepted an adjacent self-jump from ' + o.from + ': ' + JSON.stringify(o));
        } else {
          assert(o.ratio >= 0.88 && o.ratio <= 1.12, row.team + ' trade-down ratio out of band: ' + JSON.stringify(o));
        }
        if (o.targetName) {
          const p = byName.get(o.targetName);
          assert(p, row.team + ' named unknown target ' + o.targetName);
          assert(!isOut(p), row.team + ' named out-of-draft target ' + o.targetName);
          const acquired = lead > o.give ? o.give : lead;
          const inWindow = await evaluate(page, `prospectFitsOfferWindow(${JSON.stringify({name:p.name,consensus_rank:p.consensus_rank,expected_draft_slot:p.expected_draft_slot,draft_status:p.draft_status,position:p.position})}, ${acquired})`);
          assert(inWindow, row.team + ' named ' + o.targetName + ' outside pick ' + acquired + ' window: ' + JSON.stringify(o));
          assert(o.targetName !== 'Drew Mestemaker' || acquired <= 8, 'Drew Mestemaker cannot be a mid-first target: ' + JSON.stringify(o));
        }
      }
    }
    assert(offerCount >= 32, '32-team sweep should still produce incoming offers, got ' + offerCount);

    await chooseTeam(page, 'DAL');
    await evaluate(page, 'document.getElementById("offersBtn").click()');
    await waitFor(page, 'document.getElementById("preDraftOffersModal") && document.getElementById("preDraftOffersModal").open');
    const dal = await evaluate(page, `(() => {
      const offers = (window.__preDraftDebug() && window.__preDraftDebug().offers) || [];
      const cards = [...document.querySelectorAll('#preDraftOffersBody .offer')].map(el => ({
        pkg: (el.querySelector('.offerpkg') || {}).textContent || '',
        chart: (el.querySelector('.offerchart') || {}).textContent || '',
        why: (el.querySelector('.offerwhy') || {}).textContent || '',
        comp: (el.querySelector('.offercomp') || {}).textContent || ''
      }));
      const bad = {
        from: 'CLE', give: 17, givePicks: [17], get: [18, 82, 124], future: 0, futures: [],
        targetName: 'Drew Mestemaker', targetPos: 'QB', need: 100, ratio: 365/296, diff: 69
      };
      return {
        offers,
        cards,
        badRejected: !vetIncomingOffer(JSON.parse(JSON.stringify(bad))),
        mestemakerFits17: prospectFitsOfferWindow(D.prospects.find(p => p.name === 'Drew Mestemaker'), 17),
        cleHolds16: buyerHoldsNearbyEarlierPick('CLE', 17)
      };
    })()`);
    assert(dal.badRejected, 'the old CLE #18 + #82 + #124 package for #17 must be rejected');
    assert(!dal.mestemakerFits17, 'Drew Mestemaker must not fit the No. 17 window');
    assert(dal.cleHolds16, 'CLE holding #16 must block a nearby trade-up into #17');
    assert(!(dal.offers || []).some(o => o.from === 'CLE' && (o.get || []).includes(18) && o.give === 17), 'DAL must not receive CLE moving #18 up to #17: ' + JSON.stringify(dal.offers));
    assert(!(dal.cards || []).some(c => /Mestemaker/.test(c.why) || /#18 \+ #82 \+ #124/.test(c.pkg) || /net \+69/.test(c.chart)), 'DAL cards must not show the old unrealistic CLE offer: ' + JSON.stringify(dal.cards));
    (dal.cards || []).forEach(card => {
      if (/They send #/.test(card.pkg)) {
        const [left, right] = card.pkg.split(' for ');
        const got = [...String(left).matchAll(/#(\d+)/g)].map(m => +m[1]);
        const gave = [...String(right || '').matchAll(/#(\d+)/g)].map(m => +m[1]);
        if (got.length && gave.length) {
          const lead = Math.min.apply(null, got);
          const userLead = Math.min.apply(null, gave);
          if (lead < userLead) {
            assert(/move down|trade back|trading back/i.test(card.why), 'DAL trade-down copy should stay directional: ' + card.why);
            assert(!/wants to move up/i.test(card.why), 'DAL trade-down copy must not say move up: ' + card.why);
          } else if (lead > userLead) {
            assert(/wants to move up|move up for your pick|wants your slot/i.test(card.why), 'DAL trade-up copy should stay directional: ' + card.why);
          }
        }
      }
    });
    await screenshot(page, 'predraft-offer-vetting-dal-1280.png');

    await setViewport(page, 390, 844, true);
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
      return {
        left: r.left, right: r.right, width: window.innerWidth, open: modal.open,
        body: (document.getElementById('preDraftOffersBody') || {}).innerText || ''
      };
    })()`);
    assert(mobile.open && mobile.left >= -1 && mobile.right <= mobile.width + 1, 'DAL offers modal should not clip at 390px: ' + JSON.stringify(mobile));
    assert(!/Mestemaker/.test(mobile.body) && !/#18 \+ #82 \+ #124/.test(mobile.body), 'mobile DAL offers must not show the old CLE package: ' + mobile.body);
    await screenshot(page, 'predraft-offer-vetting-dal-390.png');

    page.close();
    browser.close();
    console.log('ok    predraft offer vetting: 32-team sweep, DAL realism, desktop and mobile');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR predraft-offer-vetting:', e);
    process.exit(1);
  }
}

main();
