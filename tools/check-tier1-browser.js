#!/usr/bin/env node
// Headless Chrome checks for the Tier 1 DraftCaster upgrades.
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

async function startDraft(page, team, rounds, extras) {
  await evaluate(page, `(() => {
    localStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = ${JSON.stringify(String(rounds))};
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    const extras = ${JSON.stringify(extras || [])};
    const box = document.getElementById('multiTeamBox');
    if (extras.length && box) box.open = true;
    if (typeof applyUserTeamsUi === 'function') applyUserTeamsUi([${JSON.stringify(team)}].concat(extras));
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

async function draftBest(page) {
  await evaluate(page, `(() => {
    const btn = document.querySelector('#board button[onclick^="draft("], .bestcard .draftbtn');
    if (!btn) throw new Error('no draft button');
    btn.click();
    return true;
  })()`);
}

async function finishFast(page) {
  for (let i = 0; i < 80; i++) {
    const s = await debug(page);
    if (s.done) return s;
    if (s.cur && (s.userTeams || [s.team]).includes(s.cur.team)) await draftBest(page);
    else await evaluate(page, 'typeof run === "function" && run(true)');
    await sleep(40);
  }
  throw new Error('draft did not finish');
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9633 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-tier1-chrome-${process.pid}`;
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const errors = [];
  const consoleErrors = [];
  try {
    const version = await waitForCdp(debugPort);
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;
    const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/')}`, { method: 'PUT' }).then(r => r.json());
    const page = cdp(target.webSocketDebuggerUrl);
    await page.ready;
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    page.send('Runtime.consoleAPICalled').catch(() => {});
    const wsWait = page;
    await setViewport(page, 1280, 800, false);
    await page.send('Page.navigate', { url: origin + '/' });
    await waitFor(page, 'document.getElementById("start") && document.getElementById("start").textContent === "Start Draft" && typeof openRankModal === "function"');

    await page.send('Runtime.evaluate', { expression: 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e))); const _ce=console.error; console.error=function(){window.__consoleErrors.push([].map.call(arguments,String).join(" ")); return _ce.apply(console, arguments)}' });

    // Ranking Updates modal
    await evaluate(page, 'document.getElementById("rankBtn").click()');
    await waitFor(page, 'document.getElementById("rankModal") && document.getElementById("rankModal").open');
    const rankText = await evaluate(page, 'document.getElementById("rankBody").innerText');
    assert(/Risers/.test(rankText) && /Fallers/.test(rankText), 'Ranking Updates should list Risers and Fallers');
    const rankName = await evaluate(page, 'document.querySelector("#rankBody [data-rank]") && document.querySelector("#rankBody [data-rank]").dataset.rank');
    assert(rankName, 'Ranking Updates should list clickable players from data.json');
    await evaluate(page, 'document.querySelector("#rankBody [data-rank]").click()');
    await waitFor(page, 'document.getElementById("card") && document.getElementById("card").open');
    await evaluate(page, 'document.getElementById("card").close(); document.getElementById("rankCloseX").click()');
    await waitFor(page, '!document.getElementById("rankModal").open');
    await evaluate(page, 'document.getElementById("rankBtn").click()');
    await waitFor(page, 'document.getElementById("rankModal").open');
    await evaluate(page, 'document.getElementById("rankCloseBtn").click()');
    await waitFor(page, '!document.getElementById("rankModal").open');
    const rankHidden = await evaluate(page, 'getComputedStyle(document.getElementById("rankModal")).display === "none"');
    assert(rankHidden, 'closed Ranking Updates dialog must stay hidden');

    // Auto-show toggle default on, persist off
    const autoOn = await evaluate(page, 'document.getElementById("autoShowOffers").checked');
    assert(autoOn, 'Show trade offers automatically should default ON');
    await evaluate(page, 'document.getElementById("autoShowOffers").click()');
    const autoOff = await evaluate(page, 'localStorage.getItem("nfldraftcasterAutoShowOffers")');
    assert(autoOff === 'off', 'auto-show toggle should persist OFF');
    await evaluate(page, 'document.getElementById("autoShowOffers").click()');

    // Needs filters
    await waitFor(page, 'document.querySelector(\'#posChips button[data-group="needs"]\') && document.querySelector(\'#posChips button[data-pos="EDGE"]\')');
    await evaluate(page, `(() => {
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.querySelector('#groupChips button[data-group="needs"]').click();
      return true;
    })()`);
    const needsCount = await evaluate(page, 'document.querySelectorAll("#board tr, #boardCards .bestcard").length');
    assert(needsCount > 0, 'My Needs should show matching prospects');
    await evaluate(page, 'document.querySelector(\'#posChips button[data-pos="EDGE"]\').click()');
    const edgeOk = await evaluate(page, `(() => {
      const pos = [...document.querySelectorAll('#board td:nth-child(3) .badge, #boardCards .meta')].map(el => el.textContent);
      return pos.length > 0 && pos.every(text => /EDGE/.test(text));
    })()`);
    assert(edgeOk, 'EDGE position chip should keep only EDGE prospects visible');
    const chipFit = await evaluate(page, `(() => {
      const edge = document.querySelector('#posChips button[data-pos="EDGE"]');
      const iol = document.querySelector('#posChips button[data-pos="IOL"]');
      if (!edge || !iol) return null;
      const er = edge.getBoundingClientRect();
      const ir = iol.getBoundingClientRect();
      return {
        edgeText: edge.textContent,
        iolText: iol.textContent,
        overlap: !(er.right <= ir.left + 0.5 || ir.right <= er.left + 0.5 || er.bottom <= ir.top + 0.5 || ir.bottom <= er.top + 0.5),
        edgeW: er.width,
        iolW: ir.width
      };
    })()`);
    assert(chipFit && chipFit.edgeText === 'EDGE' && chipFit.iolText === 'IOL' && !chipFit.overlap && chipFit.edgeW >= 36, 'EDGE chip should stay fully readable and not overlap IOL: ' + JSON.stringify(chipFit));
    await evaluate(page, 'document.querySelector(\'#posChips button[data-pos=""]\').click()');

    // 1-round draft, needs pills, remaining inventory, add rounds
    await startDraft(page, 'DAL', 1);
    await waitUntilClockOrDone(page);
    const pills = await evaluate(page, 'document.querySelectorAll("#draftBoard .needpills span").length');
    assert(pills >= 3, 'upcoming board rows should show compact need pills');
    const remaining = await evaluate(page, 'document.getElementById("remaining").innerText');
    assert(/#\d+/.test(remaining) && /2028 R/.test(remaining), 'remaining inventory should show 2027 picks and 2028 futures: ' + remaining);
    for (const vp of [[390, 720], [360, 720]]) {
      await setViewport(page, vp[0], vp[1], true);
      await sleep(200);
      await evaluate(page, 'document.querySelector(\'[data-phone-tab="picks"]\') && document.querySelector(\'[data-phone-tab="picks"]\').click()');
      await sleep(120);
      const remainBox = await evaluate(page, `(() => {
        const rem = document.getElementById('remaining');
        const text = rem ? rem.innerText : '';
        const r7 = [...(rem ? rem.querySelectorAll('span') : [])].find(s => /2028 R7/.test(s.textContent));
        const rr = r7 && r7.getBoundingClientRect();
        const box = rem && rem.getBoundingClientRect();
        return {text, r7Visible: !!(rr && box && rr.bottom <= box.bottom + 1 && rr.top >= box.top - 1 && rr.height > 0)};
      })()`);
      assert(/2028 R7/.test(remainBox.text) && remainBox.r7Visible, `2028 R7 should be visible in remaining picks at ${vp[0]}x${vp[1]}: ` + JSON.stringify(remainBox));
      await evaluate(page, 'document.querySelector(\'[data-phone-tab="available"]\') && document.querySelector(\'[data-phone-tab="available"]\').click()');
      const chips = await evaluate(page, `(() => {
        const el = document.getElementById('groupChips');
        const r = el && el.getBoundingClientRect();
        return r ? {h: r.height, w: r.width, top: r.top} : null;
      })()`);
      assert(chips && chips.h >= 28, `group chips should stay usable at ${vp[0]}x${vp[1]}: ` + JSON.stringify(chips));
      const fade = await evaluate(page, `(() => {
        const wrap = document.querySelector('.poschipwrap');
        const fade = document.querySelector('.chipfade');
        if (!wrap || !fade) return null;
        const wr = wrap.getBoundingClientRect();
        const fr = fade.getBoundingClientRect();
        return {wrapH: wr.height, fadeH: fr.height, fadeTop: fr.top, wrapTop: wr.top};
      })()`);
      assert(fade && fade.fadeH <= fade.wrapH + 2 && Math.abs(fade.fadeTop - fade.wrapTop) <= 2, `position chip fade should stay on the chip row at ${vp[0]}x${vp[1]}: ` + JSON.stringify(fade));
    }
    await setViewport(page, 1280, 800, false);
    await sleep(150);

    await evaluate(page, `(() => {
      if (typeof transferFutureAssets === 'function') transferFutureAssets(['2028-R1-BUF'], 'BUF', 'DAL');
      if (typeof renderRemaining === 'function') renderRemaining();
      if (typeof saveDraftState === 'function') saveDraftState();
      return document.getElementById('remaining').innerText;
    })()`);
    const viaText = await evaluate(page, 'document.getElementById("remaining").innerText');
    assert(/2028 R1 \(via BUF\)/.test(viaText), 'acquired 2028 pick should show via TEAM: ' + viaText);

    await finishFast(page);
    let state = await debug(page);
    assert(state.done && state.rounds === 1, '1-round draft should finish');
    const addVisible = await evaluate(page, '!document.getElementById("dcAddRounds").hidden && !document.getElementById("addRoundsBtn").hidden');
    assert(addVisible, 'Add Rounds should appear after a short draft');

    await evaluate(page, 'document.getElementById("viewRecapBtn").click()');
    await waitFor(page, 'document.getElementById("recapModal").open');
    const recapBits = await evaluate(page, `({
      needs: document.getElementById('needsFilled').innerText,
      insights: document.getElementById('draftInsights').innerText,
      share: !!document.getElementById('shareRecapModalBtn'),
      add: !document.getElementById('recapAddRounds').hidden
    })`);
    assert(/Needs Filled \(\d of 5\)/.test(recapBits.needs), 'Recap should show Needs Filled checklist: ' + recapBits.needs);
    assert(/Best Value/.test(recapBits.insights) && /Biggest Fallers/.test(recapBits.insights), 'Recap should show Draft Insights');
    assert(recapBits.share && recapBits.add, 'Recap should include Share Recap and Add Rounds');
    await evaluate(page, 'document.getElementById("shareRecapModalBtn").click()');
    await waitFor(page, '/copied|downloaded/i.test(document.getElementById("recapShareStatus").textContent)');
    await evaluate(page, 'document.getElementById("closeRecapModal").click()');

    const haulBefore = (await debug(page)).haul.length;
    await evaluate(page, 'document.getElementById("dcAddOneRound").click()');
    await waitFor(page, 'window.__draftDebug() && !window.__draftDebug().done && window.__draftDebug().rounds === 2');
    state = await debug(page);
    assert(state.haul.length === haulBefore, 'extending rounds should keep prior picks');
    await evaluate(page, 'window.__beforeReload = 1');
    await page.send('Page.reload');
    await sleep(200);
    await waitFor(page, '!window.__beforeReload && window.__draftDebug && window.__draftDebug() && window.__draftDebug().rounds === 2');
    state = await debug(page);
    assert(state.haul.length === haulBefore, 'refresh should restore the continued draft');
    await waitUntilClockOrDone(page);
    const undoReady = await evaluate(page, '!document.getElementById("undoBtn").disabled');
    assert(undoReady, 'Undo should stay available after continuing the draft');

    // Multi-team: 2 teams
    await evaluate(page, 'document.getElementById("restartBtn").click()');
    await waitFor(page, '!window.__draftDebug()');
    await startDraft(page, 'DAL', 1, ['NYJ']);
    state = await debug(page);
    assert(state.userTeams.includes('DAL') && state.userTeams.includes('NYJ'), 'two-team mode should control both clubs');
    await waitUntilClockOrDone(page);
    state = await debug(page);
    assert(state.cur && state.userTeams.includes(state.cur.team), 'two-team mode should stop on either controlled team');

    // All 32
    await evaluate(page, 'document.getElementById("restartBtn") && document.getElementById("restartBtn").click()');
    await evaluate(page, `(() => {
      const btn = document.getElementById('restartDraftBtn');
      if (window.__draftDebug && window.__draftDebug()) {
        const r = document.getElementById('restartBtn');
        if (r && !r.hidden) r.click();
        else if (btn) btn.click();
      }
      return true;
    })()`);
    await waitFor(page, '!window.__draftDebug || !window.__draftDebug()');
    await evaluate(page, `(() => {
      localStorage.clear();
      document.getElementById('team').value = 'MIA';
      document.getElementById('team').dispatchEvent(new Event('change'));
      document.getElementById('all32Btn').click();
      document.getElementById('rounds').value = '1';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && window.__draftDebug().userTeams.length === 32');
    state = await debug(page);
    assert(state.userTeams.length === 32, 'All 32 should control every team');
    assert(state.cur && state.cur.o === 1, 'All 32 should put the user on the clock at pick 1');

    // Mobile My Picks: drafted haul on top, remaining picks at the bottom, pane scrolls
    await evaluate(page, `(() => {
      const r = document.getElementById('restartBtn');
      if (r && !r.hidden) r.click();
      return true;
    })()`);
    await waitFor(page, '!window.__draftDebug || !window.__draftDebug()');
    await evaluate(page, `(() => {
      localStorage.clear();
      document.getElementById('team').value = 'MIA';
      document.getElementById('team').dispatchEvent(new Event('change'));
      document.getElementById('all32Btn').click();
      document.getElementById('rounds').value = '7';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && window.__draftDebug().userTeams.length === 32');
    for (let i = 0; i < 12; i++) {
      await waitUntilClockOrDone(page);
      state = await debug(page);
      if (state.done) break;
      await draftBest(page);
      await sleep(40);
    }
    state = await debug(page);
    assert(state.haul.length >= 10, 'need several drafted picks before checking mobile My Picks scroll, got ' + state.haul.length);
    for (const vp of [[390, 720], [360, 720]]) {
      await setViewport(page, vp[0], vp[1], true);
      await sleep(200);
      await evaluate(page, 'document.querySelector(\'[data-phone-tab="picks"]\') && document.querySelector(\'[data-phone-tab="picks"]\').click()');
      await sleep(150);
      const picksLayout = await evaluate(page, `(() => {
        const haul = document.getElementById('haul');
        const remaining = document.getElementById('remaining');
        const meta = document.querySelector('.haulmeta');
        const label = [...document.querySelectorAll('.haulmeta .small')].find(el => /REMAINING PICKS/.test(el.textContent));
        const hr = haul.getBoundingClientRect();
        const rr = remaining.getBoundingClientRect();
        const lr = label && label.getBoundingClientRect();
        meta.scrollTop = 0;
        const before = meta.scrollTop;
        meta.scrollTop = 90;
        const after = meta.scrollTop;
        return {
          haulTop: hr.top,
          remainingTop: rr.top,
          labelTop: lr ? lr.top : null,
          remainingText: remaining.innerText,
          haulCount: haul.querySelectorAll('.pick').length,
          haulText: haul.innerText.slice(0, 80),
          scrollHeight: meta.scrollHeight,
          clientHeight: meta.clientHeight,
          before,
          after,
          overflowY: getComputedStyle(meta).overflowY
        };
      })()`);
      assert(picksLayout.haulTop < picksLayout.remainingTop, `haul should sit above remaining picks at ${vp[0]}x${vp[1]}: ` + JSON.stringify(picksLayout));
      assert(picksLayout.labelTop == null || picksLayout.haulTop < picksLayout.labelTop, `REMAINING PICKS should sit below the haul at ${vp[0]}x${vp[1]}`);
      assert(/#\d+/.test(picksLayout.remainingText) && /2028 R/.test(picksLayout.remainingText), 'remaining picks should still list 2027 and 2028 capital: ' + picksLayout.remainingText);
      assert(picksLayout.scrollHeight > picksLayout.clientHeight, `My Picks pane should scroll at ${vp[0]}x${vp[1]}: ` + JSON.stringify(picksLayout));
      assert(picksLayout.after > picksLayout.before, `My Picks scrollTop should advance at ${vp[0]}x${vp[1]}: ` + JSON.stringify(picksLayout));
      const box = await overflow(page);
      assert(box.scrollWidth <= box.clientWidth + 1, `horizontal overflow on My Picks at ${vp[0]}x${vp[1]}: ${box.scrollWidth} > ${box.clientWidth}`);
      assert(box.restart, `Restart should stay visible on My Picks at ${vp[0]}x${vp[1]}`);
    }
    await setViewport(page, 1280, 800, false);

    // Viewports
    for (const vp of [[1280, 800, false], [390, 720, true], [360, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(200);
      const box = await overflow(page);
      assert(box.scrollWidth <= box.clientWidth + 1, `horizontal overflow at ${vp[0]}x${vp[1]}: ${box.scrollWidth} > ${box.clientWidth}`);
      if (vp[2]) assert(box.restart, `Restart should stay visible at ${vp[0]}x${vp[1]}`);
    }

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    const real = (cons || []).filter(x => !/favicon|Download the React DevTools/i.test(x));
    assert(!real.length, 'console errors: ' + real.join(' | '));

    page.close();
    browser.close();
    console.log('ok    tier1 browser: needs, add rounds, inventory, recap share, multi-team, ranking updates, viewports');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR tier1:', e);
    process.exit(1);
  }
}

main();
