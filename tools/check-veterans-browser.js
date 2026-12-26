#!/usr/bin/env node
// Headless Chrome checks for veteran player-for-pick trades.
const { spawn } = require('child_process');
const { existsSync, readFileSync } = require('fs');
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

async function overflow(page) {
  return evaluate(page, `(() => {
    const doc = document.documentElement;
    return {
      scrollWidth: Math.max(doc.scrollWidth, document.body.scrollWidth),
      clientWidth: doc.clientWidth,
      restart: (() => {
        const btn = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn');
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1 && r.left >= -1;
      })(),
    };
  })()`);
}

async function startDraft(page, team, rounds) {
  await evaluate(page, `(() => {
    localStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = ${JSON.stringify(String(rounds))};
    document.getElementById('speed').value = '3100';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('3100');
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

async function waitUntilClockOrDone(page) {
  await waitFor(page, `(() => {
    const s = window.__draftDebug && window.__draftDebug();
    if (!s) return false;
    if (s.done) return true;
    return !!(s.cur && (s.userTeams || [s.team]).includes(s.cur.team));
  })()`, 25000);
}

function ownerOf(state, id) {
  const row = (state.vetAssets || []).find(v => v.id === id);
  return row ? row.owner : null;
}

async function main() {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const vetsRaw = readFileSync(join(root, 'veterans.json'), 'utf8');
  if (html.includes('\u2014') || vetsRaw.includes('\u2014')) throw new Error('em dash found in changed files');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');
  const vets = JSON.parse(vetsRaw);
  assert(vets.length === 1613, 'veterans.json should list 1613 players');
  assert(new Set(vets.map(v => v.team)).size === 32, 'veterans.json should cover 32 teams');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9733 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-vets-chrome-${process.pid}`;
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

    const loaded = await evaluate(page, `fetch('veterans.json').then(r => r.json()).then(list => ({
      count: list.length,
      teams: new Set(list.map(v => v.team)).size,
      lamb: list.find(v => v.id === 'vet-dal-ceedee-lamb')
    }))`);
    assert(loaded.count === 1613 && loaded.teams === 32, 'veterans.json should load 1613 players across 32 teams: ' + JSON.stringify(loaded));
    assert(loaded.lamb && loaded.lamb.value === 652, 'CeeDee Lamb should load with Rich Hill value 652');

    await startDraft(page, 'DAL', 7);
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && !s.paused) document.getElementById('pause').click();
      return true;
    })()`);
    let state = await debug(page);
    assert((state.vetAssets || []).length === 1613, 'draft start should clone 1613 veteran assets');
    assert(ownerOf(state, 'vet-dal-ceedee-lamb') === 'DAL', 'CeeDee Lamb should start on DAL');

    await evaluate(page, 'openTradeUpBuilder()');
    await waitFor(page, 'document.getElementById("tradeUpModal") && document.getElementById("tradeUpModal").open');
    const lists = await evaluate(page, `(() => {
      const recv = [...document.querySelectorAll('#tradeUpReceive input[data-vet-id]')].map(x => x.dataset.vetId);
      const give = [...document.querySelectorAll('#tradeUpGive input[data-vet-id]')].map(x => x.dataset.vetId);
      return {recv, give, recvText: document.getElementById('tradeUpReceive').innerText, giveText: document.getElementById('tradeUpGive').innerText};
    })()`);
    assert(lists.give.includes('vet-dal-ceedee-lamb'), 'Trade-Up You Give should list DAL veterans');
    assert(lists.recv.length >= 40, 'Trade-Up You Receive should list the partner team roster: ' + lists.recv.length);
    assert(/CeeDee Lamb/.test(lists.giveText) && /WR/.test(lists.giveText) && /652/.test(lists.giveText), 'veteran rows should show name, position, and chart points');

    const beforeGive = await evaluate(page, `(() => {
      const deal = readTradeUpDeal();
      return packageChartValue(deal.givePicks, deal.giveFutures, deal.giveVets);
    })()`);
    const willBefore = await evaluate(page, 'document.getElementById("tradeUpWillLabel").textContent');
    await evaluate(page, `(() => {
      const box = document.querySelector('#tradeUpGive input[data-vet-id="vet-dal-ceedee-lamb"]');
      if (!box) throw new Error('missing CeeDee Lamb checkbox');
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      paintTradeUpMath();
      return true;
    })()`);
    const afterGive = await evaluate(page, `(() => {
      const deal = readTradeUpDeal();
      return {
        give: packageChartValue(deal.givePicks, deal.giveFutures, deal.giveVets),
        vets: deal.giveVets,
        chart: document.getElementById('tradeUpChart').innerText,
        will: document.getElementById('tradeUpWillLabel').textContent
      };
    })()`);
    assert(afterGive.vets.includes('vet-dal-ceedee-lamb'), 'checking a veteran should add it to the trade-up deal');
    assert(afterGive.give >= beforeGive + 651, `checking CeeDee Lamb should add 652 chart points, before ${beforeGive} after ${afterGive.give}`);
    assert(/You give/.test(afterGive.chart), 'trade chart should update live: ' + afterGive.chart);
    assert(afterGive.will && afterGive.will !== '-', 'GM Willingness should stay live after checking a veteran, was ' + willBefore);

    const executed = await evaluate(page, `(() => {
      const targets = upcomingTradeUpTargets();
      for (const target of targets) {
        const sel = document.getElementById('tradeUpTarget');
        sel.value = String(target.o);
        refreshTradeUpTarget();
        document.querySelectorAll('#tradeUpGive input[data-pick], #tradeUpGive input[data-future-id], #tradeUpGive input[data-vet-id]').forEach(inp => {
          if (!inp.disabled) inp.checked = false;
        });
        const lamb = document.querySelector('#tradeUpGive input[data-vet-id="vet-dal-ceedee-lamb"]');
        if (lamb) { lamb.checked = true; lamb.dispatchEvent(new Event('change')); }
        paintTradeUpMath();
        let deal = readTradeUpDeal();
        let w = tradeUpWillingness(deal, target);
        if (w.band !== 'accept') {
          const extras = [...document.querySelectorAll('#tradeUpGive input[data-pick]')].filter(inp => !inp.disabled);
          for (const inp of extras) {
            inp.checked = true;
            inp.dispatchEvent(new Event('change'));
            paintTradeUpMath();
            deal = readTradeUpDeal();
            w = tradeUpWillingness(deal, target);
            if (w.band === 'accept') break;
          }
        }
        if (w.band === 'accept' && deal.giveVets.includes('vet-dal-ceedee-lamb')) {
          const partner = target.team;
          sendTradeUpOffer();
          return {ok: true, target: target.o, partner, deal};
        }
      }
      return {ok: false, msg: document.getElementById('tradeUpMsg').textContent};
    })()`);
    assert(executed && executed.ok, 'should execute a trade-up that includes a veteran: ' + JSON.stringify(executed));
    await waitFor(page, '!document.getElementById("tradeUpModal").open');
    state = await debug(page);
    assert(ownerOf(state, 'vet-dal-ceedee-lamb') === executed.partner, 'traded veteran should move to the partner team');
    const tradeLine = (state.userTrades || []).join(' ');
    assert(/CeeDee Lamb/.test(tradeLine), 'trade log should name the traded veteran: ' + tradeLine);
    const room = await evaluate(page, 'document.getElementById("tradeRoom") && document.getElementById("tradeRoom").innerText');
    assert(/CeeDee Lamb/.test(room || ''), 'Trade Room should name the traded veteran: ' + room);

    await evaluate(page, 'openTradeUpBuilder()');
    await waitFor(page, 'document.getElementById("tradeUpModal").open');
    const partnerStillTargetable = await evaluate(page, `(() => {
      const sel = document.getElementById('tradeUpTarget');
      const match = [...sel.options].find(o => {
        const pick = window.__draftDebug().picks.find(p => p.o === +o.value);
        return pick && pick.team === ${JSON.stringify(executed.partner)};
      });
      if (match) { sel.value = match.value; refreshTradeUpTarget(); }
      return !!match;
    })()`);
    const afterTradeLists = await evaluate(page, `(() => {
      const give = [...document.querySelectorAll('#tradeUpGive input[data-vet-id]')].map(x => x.dataset.vetId);
      const recv = [...document.querySelectorAll('#tradeUpReceive input[data-vet-id]')].map(x => x.dataset.vetId);
      const sel = document.getElementById('tradeUpTarget');
      return {give, recv, placeholder: !!(sel && sel.disabled), optionCount: sel ? sel.options.length : 0};
    })()`);
    if (partnerStillTargetable) {
      assert(!afterTradeLists.give.includes('vet-dal-ceedee-lamb'), 'traded veteran should leave the user You Give list');
      assert(afterTradeLists.recv.includes('vet-dal-ceedee-lamb'), 'partner inventory should now include CeeDee Lamb: ' + JSON.stringify(afterTradeLists));
    } else {
      assert(!afterTradeLists.give.includes('vet-dal-ceedee-lamb'), 'traded veteran should leave the user You Give list even if no earlier target remains: ' + JSON.stringify(afterTradeLists));
    }
    await evaluate(page, 'closeTradeUpModal(true)');

    await evaluate(page, 'window.__beforeReload = 1');
    await page.send('Page.reload');
    await sleep(200);
    await waitFor(page, '!window.__beforeReload && window.__draftDebug && window.__draftDebug() && window.__draftDebug().vetAssets');
    state = await debug(page);
    assert(ownerOf(state, 'vet-dal-ceedee-lamb') === executed.partner, 'refresh should restore traded veteran ownership');
    const roomAfterRefresh = await evaluate(page, 'document.getElementById("tradeRoom") && document.getElementById("tradeRoom").innerText');
    assert(/CeeDee Lamb/.test(roomAfterRefresh || ''), 'Trade Room should restore the veteran trade after refresh: ' + roomAfterRefresh);

    await evaluate(page, `(() => {
      const btn = document.getElementById('undoBtn');
      if (!btn || btn.disabled) throw new Error('Undo button is disabled after veteran trade');
      btn.click();
      return true;
    })()`);
    state = await debug(page);
    assert(ownerOf(state, 'vet-dal-ceedee-lamb') === 'DAL', 'Undo Pick should restore veteran ownership to DAL');
    const roomAfterUndo = await evaluate(page, `(() => {
      if (typeof renderTradeRoom === 'function') renderTradeRoom();
      const last = document.querySelector('#tradeRoom .tradelast');
      const give = [...document.querySelectorAll('#tradeRoomGive .tradechip[data-kind="vet"]')].map(x => x.dataset.id);
      return { last: last ? last.innerText : (document.getElementById('tradeRoom') && document.getElementById('tradeRoom').innerText), give };
    })()`);
    assert(!/CeeDee Lamb/.test(roomAfterUndo.last || ''), 'Trade Room should drop the reversed veteran trade after Undo: ' + JSON.stringify(roomAfterUndo));
    assert((roomAfterUndo.give || []).includes('vet-dal-ceedee-lamb'), 'Trade Room inventory should restore CeeDee Lamb after Undo: ' + JSON.stringify(roomAfterUndo));

    await evaluate(page, `(() => {
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      const s = window.__draftDebug();
      if (s && s.paused) document.getElementById('pause').click();
      return true;
    })()`);
    await waitUntilClockOrDone(page);
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && !s.paused) document.getElementById('pause').click();
      return true;
    })()`);
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (!s.cur) throw new Error('no current pick');
      if (!(window.state || true)) {}
      if (!document.querySelector('#offers button')) {
        const pick = s.cur;
        const partner = (s.picks.find(p => p.o > pick.o && p.team !== s.team) || {}).team || 'MIA';
        const offer = {from: partner, give: pick.o, get: [pick.o + 1, pick.o + 2].filter(n => s.picks.some(p => p.o === n)), future: 0, futures: [], givePicks: [pick.o], ratio: 1.1, targetName: '', targetPos: '', need: 50};
        if (offer.get.length < 2) offer.get = s.picks.filter(p => p.team === partner).slice(0, 2).map(p => p.o);
        window.__dcGetState().offers = [offer];
        if (typeof renderOfferDesk === 'function') renderOfferDesk(false);
      }
      const counterBtn = [...document.querySelectorAll('#offers button')].find(b => /Counter/i.test(b.textContent));
      if (counterBtn) counterBtn.click();
      else counterOffer(0);
      return true;
    })()`);
    await waitFor(page, 'document.getElementById("counterModal") && document.getElementById("counterModal").open');
    const counterLists = await evaluate(page, `(() => {
      const recv = [...document.querySelectorAll('#counterReceive input[data-vet-id]')].map(x => x.dataset.vetId);
      const give = [...document.querySelectorAll('#counterGive input[data-vet-id]')].map(x => x.dataset.vetId);
      return {recv, give, recvText: document.getElementById('counterReceive').innerText, giveText: document.getElementById('counterGive').innerText};
    })()`);
    assert(counterLists.give.includes('vet-dal-ceedee-lamb'), 'Counter You Give should list DAL veterans after undo');
    assert(counterLists.recv.length >= 1, 'Counter You Receive should list partner veterans');
    const counterBefore = await evaluate(page, `(() => {
      const deal = readCounterDeal();
      return packageChartValue(deal.givePicks, deal.giveFutures, deal.giveVets);
    })()`);
    await evaluate(page, `(() => {
      const box = document.querySelector('#counterGive input[data-vet-id="vet-dal-ceedee-lamb"]');
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      paintCounterMath();
      return true;
    })()`);
    const counterAfter = await evaluate(page, `(() => {
      const deal = readCounterDeal();
      return {
        give: packageChartValue(deal.givePicks, deal.giveFutures, deal.giveVets),
        vets: deal.giveVets,
        chart: document.getElementById('counterChart').innerText
      };
    })()`);
    assert(counterAfter.vets.includes('vet-dal-ceedee-lamb'), 'counter deal should include the checked veteran');
    assert(counterAfter.give >= counterBefore + 651, `counter chart should add CeeDee Lamb value, before ${counterBefore} after ${counterAfter.give}`);
    await evaluate(page, 'closeCounterModal()');

    for (const vp of [[1280, 800, false], [390, 720, true], [360, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(200);
      await evaluate(page, 'openTradeUpBuilder()');
      await waitFor(page, 'document.getElementById("tradeUpModal").open');
      const box = await overflow(page);
      assert(box.scrollWidth <= box.clientWidth + 1, `horizontal overflow at ${vp[0]}x${vp[1]}: ${box.scrollWidth} > ${box.clientWidth}`);
      if (vp[2]) assert(box.restart, `Restart should stay visible at ${vp[0]}x${vp[1]}`);
      const modalBox = await evaluate(page, `(() => {
        const m = document.getElementById('tradeUpModal');
        const r = m.getBoundingClientRect();
        return {left: r.left, right: r.right, width: r.width, vw: window.innerWidth};
      })()`);
      assert(modalBox.left >= -1 && modalBox.right <= modalBox.vw + 1, `trade-up modal clipped at ${vp[0]}x${vp[1]}: ` + JSON.stringify(modalBox));
      if (vp[2]) {
        const leak = await evaluate(page, `(() => {
          const modal = document.getElementById('tradeUpModal');
          const acts = modal && modal.querySelector('.counteracts');
          const chart = document.getElementById('tradeUpChart');
          if (!modal || !acts || !chart) return {ok:false};
          modal.scrollTop = modal.scrollHeight;
          const ar = acts.getBoundingClientRect();
          const cr = chart.getBoundingClientRect();
          const mr = modal.getBoundingClientRect();
          const peeksBelow = cr.bottom > ar.bottom + 1 && cr.top < mr.bottom;
          const coversWidth = ar.left <= mr.left + 2 && ar.right >= mr.right - 2;
          return {ok: !peeksBelow && coversWidth, actsTop: ar.top, actsBottom: ar.bottom, chartBottom: cr.bottom, modalBottom: mr.bottom, coversWidth};
        })()`);
        assert(leak.ok, `trade-up chart should not show through the sticky action bar at ${vp[0]}x${vp[1]}: ` + JSON.stringify(leak));
      }
      await evaluate(page, 'closeTradeUpModal(true)');
    }

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    const real = (cons || []).filter(x => !/favicon|Download the React DevTools/i.test(x));
    assert(!real.length, 'console errors: ' + real.join(' | '));

    page.close();
    browser.close();
    console.log('ok    veterans browser: load, trade-up pricing, ownership, undo, refresh, counter, viewports');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR veterans:', e);
    process.exit(1);
  }
}

main();
