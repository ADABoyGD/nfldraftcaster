#!/usr/bin/env node
// Headless Chrome checks for Live User ADP and private multiplayer lobbies.
const { spawn } = require('child_process');
const { existsSync, readFileSync } = require('fs');
const { createServer } = require('http');
const { readFile } = require('fs/promises');
const { extname, join, normalize } = require('path');

const root = join(__dirname, '..');
const adpHandler = require('../api/adp.js');
const lobbyHandler = require('../api/lobby.js');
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

function apiPath(pathname) {
  const clean = String(pathname || '').replace(/\/+$/, '') || '/';
  if (clean === '/api/adp') return adpHandler;
  if (clean === '/api/lobby') return lobbyHandler;
  return null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const handler = apiPath(url.pathname || '/');
  if (handler) {
    req.query = Object.fromEntries(url.searchParams);
    try {
      await handler(req, res);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: String(err && err.message || err) }));
      }
    }
    return;
  }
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

async function overflow(page) {
  return evaluate(page, `(() => {
    const doc = document.documentElement;
    const visible = el => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && r.right <= window.innerWidth + 1 && r.left >= -1;
    };
    const restart = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn') || document.getElementById('restartDraftBtn');
    const leave = document.getElementById('leaveLobbyBtn') || document.getElementById('leaveLobbyWaitBtn');
    return {
      scrollWidth: Math.max(doc.scrollWidth, document.body.scrollWidth),
      clientWidth: doc.clientWidth,
      restart: visible(restart),
      leave: visible(leave),
    };
  })()`);
}

async function launchChrome(debugPort, userDir) {
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) throw new Error('Chrome not found');
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const version = await waitForCdp(debugPort);
  const browser = cdp(version.webSocketDebuggerUrl);
  await browser.ready;
  return { chrome, browser, debugPort };
}

async function openPage(debugPort, url) {
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).then(r => r.json());
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Page.navigate', { url });
  return page;
}

async function waitForApp(page) {
  await waitFor(page, 'document.getElementById("start") && document.getElementById("start").textContent === "Start Draft" && typeof window.bindWave3 === "function"');
}

async function main() {
  const files = ['index.html', 'README.md', 'api/adp.js', 'api/lobby.js', 'api/_blob-store.js'];
  for (const rel of files) {
    const text = readFileSync(join(root, rel), 'utf8');
    if (text.includes('\u2014')) throw new Error('em dash found in ' + rel);
  }
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('alert(')) throw new Error('alert() found in index.html');

  const data = JSON.parse(readFileSync(join(root, 'data.json'), 'utf8'));
  const byRank = [...data.prospects].filter(p => {
    const s = String(p.draft_status || '').toLowerCase();
    return !s.includes('returning to school') && !s.includes('transfer portal');
  }).sort((a, b) => a.consensus_rank - b.consensus_rank);
  const first = byRank[0];
  const later = byRank[9];
  assert(first && later, 'need draftable prospects for ADP sort check');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromeA = { chrome: null, browser: null };
  const chromeB = { chrome: null, browser: null };
  const errors = [];

  try {
    const launchedA = await launchChrome(9811 + Math.floor(Math.random() * 80), `/tmp/nfldc-wave3-a-${process.pid}`);
    chromeA.chrome = launchedA.chrome;
    chromeA.browser = launchedA.browser;
    const page = await openPage(launchedA.debugPort, origin + '/');
    await setViewport(page, 1280, 800, false);
    await waitForApp(page);

    const posted = await evaluate(page, `fetch('/api/adp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ picks: [
        { name: ${JSON.stringify(later.name)}, pick: 1 },
        { name: ${JSON.stringify(first.name)}, pick: 2 }
      ]})
    }).then(r => r.json())`);
    assert(posted && posted.ok && posted.totalDrafts >= 1, 'POST /api/adp should record a completed draft: ' + JSON.stringify(posted));

    await page.send('Page.navigate', { url: origin + '/' });
    await waitForApp(page);
    await waitFor(page, 'window.__liveAdp && window.__liveAdp.totalDrafts >= 1');

    const adpGet = await evaluate(page, `fetch('/api/adp').then(r => r.json())`);
    assert(adpGet.totalDrafts >= 1, '/api/adp should return totalDrafts >= 1');
    assert(adpGet.players[later.name] && adpGet.players[later.name].count >= 1, 'posted player should have ADP');

    await waitFor(page, `!!document.querySelector('.adppill')`);
    const pill = await evaluate(page, `(() => {
      const el = [...document.querySelectorAll('.adppill')].find(x => /ADP\\s+\\d/.test(x.textContent));
      return el ? { text: el.textContent, title: el.title } : null;
    })()`);
    assert(pill && /ADP\s+\d/.test(pill.text), 'ADP pill should render on a prospect row: ' + JSON.stringify(pill));
    const compact = await evaluate(page, `(() => ({
      boardSort: !!document.getElementById('boardSort'),
      adpMeta: !!document.getElementById('adpMeta'),
      posSelect: !!document.querySelector('select#pos'),
      offense: !!document.querySelector('#groupChips button[data-group="offense"]'),
      defense: !!document.querySelector('#groupChips button[data-group="defense"]'),
      sort: window.__boardSort,
      pulse: (document.getElementById('weeklyPulse') || {}).textContent || '',
      search: !!document.getElementById('q')
    }))()`);
    assert(!compact.boardSort && !compact.adpMeta && !compact.posSelect && !compact.offense && !compact.defense, 'Best Available should drop sort, ADP status, Position select, and side filters: ' + JSON.stringify(compact));
    assert(compact.sort === 'consensus', 'Best Available should stay on Consensus order');
    assert(/^Updated /.test(compact.pulse) && !/Risers:/.test(compact.pulse), 'Best Available header should show a short Updated date: ' + compact.pulse);
    assert(compact.search, 'Search prospects should stay in the Best Available header');

    await evaluate(page, `(() => {
      localStorage.clear();
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '1';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await waitFor(page, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      return s && s.log && s.log.length >= 3;
    })()`, 25000);
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && !s.paused && !s.done) document.getElementById('pause').click();
      window.__tab = 'order';
      if (typeof renderDraftBoard === 'function') renderDraftBoard();
      return true;
    })()`);
    const beforeUndo = await evaluate(page, `(() => {
      const s = window.__draftDebug();
      const undone = (s.log || []).filter(x => x.pick >= 2).map(x => x.name);
      return { idx: s.idx, cur: s.cur, log: s.log, undone, taken: s.taken };
    })()`);
    assert(beforeUndo.log.length >= 3, 'need at least 3 picks before inline Undo');
    const undoBtn = await evaluate(page, `!!document.querySelector('#draftBoard .rowundo[data-pick="2"]')`);
    assert(undoBtn, 'completed pick 2 should show an inline Undo button');
    const desktopFit = await evaluate(page, `(() => {
      const row = document.querySelector('#draftBoard .brow[data-pick="2"]');
      if (!row) return { ok: false, reason: 'missing pick 2 row' };
      const meta = row.querySelectorAll('.meta')[1];
      const grade = row.querySelector('.grade');
      const undo = row.querySelector('.rowundo');
      const cons = meta && meta.querySelector('.cons');
      if (!meta || !grade || !undo || !cons) return { ok: false, reason: 'missing meta, consensus, grade, or undo' };
      const mr = meta.getBoundingClientRect();
      const cr = cons.getBoundingClientRect();
      const gr = grade.getBoundingClientRect();
      const ur = undo.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      return {
        ok: mr.right <= gr.left + 1 && cr.right <= gr.left + 1 && cr.height <= 20 && ur.right <= rr.right + 1 && /Consensus #\\d+/.test(cons.textContent),
        meta: meta.textContent,
        consHeight: cr.height,
        metaRight: mr.right,
        gradeLeft: gr.left,
        undoRight: ur.right,
        rowRight: rr.right
      };
    })()`);
    assert(desktopFit.ok, 'desktop board meta should stay clear of the grade and Undo controls: ' + JSON.stringify(desktopFit));
    await evaluate(page, `document.querySelector('#draftBoard .rowundo[data-pick="2"]').click()`);
    await waitFor(page, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      return s && s.paused && s.cur && s.cur.o === 2 && (s.log || []).every(x => x.pick < 2);
    })()`);
    const afterUndo = await evaluate(page, `(() => {
      const s = window.__draftDebug();
      const available = [...document.querySelectorAll('#board tr td a b, #boardCards .bestcard .name')].map(el => (el.childNodes[0] && el.childNodes[0].textContent || el.textContent).trim());
      return { cur: s.cur, paused: s.paused, log: s.log, taken: s.taken, available };
    })()`);
    assert(afterUndo.cur && afterUndo.cur.o === 2 && afterUndo.paused, 'inline Undo on pick 2 should pause on pick 2');
    assert(afterUndo.log.every(x => x.pick < 2), 'picks from 2 onward should be rewound');
    for (const name of beforeUndo.undone) {
      const stillTaken = (afterUndo.log || []).some(x => x.name === name);
      assert(!stillTaken, name + ' should be restored off the completed pick log');
    }

    for (const vp of [[390, 720, true], [360, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(250);
      await evaluate(page, `(() => {
        if (window.syncPhoneDraft) window.syncPhoneDraft();
        if (window.setPhoneTab) window.setPhoneTab('board');
        window.__tab = 'order';
        if (typeof renderDraftBoard === 'function') renderDraftBoard();
        return true;
      })()`);
      await sleep(200);
      const mobile = await evaluate(page, `(() => {
        const restart = document.getElementById('phoneHeaderRestart');
        const rr = restart ? restart.getBoundingClientRect() : null;
        const rows = [...document.querySelectorAll('#draftBoard .brow.done')];
        const undos = [...document.querySelectorAll('#draftBoard .rowundo')];
        const fits = undos.every(btn => {
          const row = btn.closest('.brow');
          if (!row) return false;
          const br = btn.getBoundingClientRect();
          const rr = row.getBoundingClientRect();
          return br.width > 0 && br.height > 0 && br.right <= rr.right + 1 && br.left >= rr.left - 1 && br.right <= window.innerWidth + 1;
        });
        return {
          scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
          clientWidth: document.documentElement.clientWidth,
          restartRight: rr ? rr.right : null,
          restartText: restart ? restart.textContent : '',
          restartTextFits: (() => {
            if (!restart) return false;
            const range = document.createRange();
            range.selectNodeContents(restart);
            const tr = range.getBoundingClientRect();
            const br = restart.getBoundingClientRect();
            const st = getComputedStyle(restart);
            return tr.width > 0 && tr.left >= br.left - 1 && tr.right <= br.right + 1 && st.textAlign === 'center' && /Restart/.test(restart.textContent);
          })(),
          innerWidth: window.innerWidth,
          undoCount: undos.length,
          doneRows: rows.length,
          fits
        };
      })()`);
      assert(mobile.scrollWidth <= mobile.clientWidth + 1, `horizontal overflow at ${vp[0]}x${vp[1]}: ${mobile.scrollWidth} > ${mobile.clientWidth}`);
      assert(mobile.restartRight != null && mobile.restartRight <= mobile.innerWidth, `Restart clipped at ${vp[0]}x${vp[1]}: right ${mobile.restartRight} > ${mobile.innerWidth}`);
      assert(/Restart/.test(mobile.restartText), 'Restart label should stay complete');
      assert(mobile.restartTextFits, `Restart text should stay centered and unclipped at ${vp[0]}x${vp[1]}: ` + JSON.stringify(mobile));
      assert(mobile.undoCount >= 1 && mobile.fits, `inline Undo should fit inside board rows at ${vp[0]}x${vp[1]}: ` + JSON.stringify(mobile));

      async function lastStrip(tab) {
        await evaluate(page, `window.setPhoneTab && window.setPhoneTab(${JSON.stringify(tab)})`);
        await sleep(120);
        return evaluate(page, `(() => {
          const el = document.getElementById('phoneStatus');
          const line = document.getElementById('phoneStatusLine');
          if (!el) return { visible: false, text: '', display: 'missing' };
          const st = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const visible = st.display !== 'none' && st.visibility !== 'hidden' && r.height > 0 && r.width > 0;
          return { visible, display: st.display, text: line ? line.textContent : '', tab: document.body.dataset.phoneTab };
        })()`);
      }
      const boardStrip = await lastStrip('board');
      const availStrip = await lastStrip('available');
      const picksStrip = await lastStrip('picks');
      assert(boardStrip.visible && /Last:/.test(boardStrip.text), `Last strip should stay visible on Board at ${vp[0]}x${vp[1]}: ` + JSON.stringify(boardStrip));
      assert(availStrip.visible && /Last:/.test(availStrip.text), `Last strip should stay visible on Available at ${vp[0]}x${vp[1]}: ` + JSON.stringify(availStrip));
      assert(!picksStrip.visible, `Last strip should hide on My Picks at ${vp[0]}x${vp[1]}: ` + JSON.stringify(picksStrip));
    }
    await setViewport(page, 1280, 800, false);
    await evaluate(page, 'typeof restartDraft === "function" && restartDraft()');

    await evaluate(page, `(() => {
      localStorage.clear();
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '1';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      document.getElementById('createLobbyBtn').click();
      document.getElementById('lobbyHostName').value = 'Host GM';
      document.getElementById('confirmCreateLobbyBtn').click();
      return true;
    })()`);
    const hostCode = await waitFor(page, `(() => {
      const el = document.getElementById('lobbyCodeText');
      const wait = document.getElementById('lobbyWait');
      return wait && !wait.hidden && el && /^[A-Z0-9]{6}$/.test(el.textContent) ? el.textContent : '';
    })()`, 15000);

    const launchedB = await launchChrome(9911 + Math.floor(Math.random() * 80), `/tmp/nfldc-wave3-b-${process.pid}`);
    chromeB.chrome = launchedB.chrome;
    chromeB.browser = launchedB.browser;
    const friend = await openPage(launchedB.debugPort, origin + '/?lobby=' + hostCode);
    await setViewport(friend, 1280, 800, false);
    await waitForApp(friend);
    await waitFor(friend, `document.getElementById('lobbyJoinForm') && !document.getElementById('lobbyJoinForm').hidden && document.getElementById('lobbyJoinCode').value === ${JSON.stringify(hostCode)}`);
    await evaluate(friend, `(() => {
      document.getElementById('lobbyJoinName').value = 'Friend GM';
      const box = document.getElementById('lobbyJoinTeams');
      box.querySelectorAll('input').forEach(inp => { inp.checked = inp.value === 'NYG' && !inp.disabled; });
      document.getElementById('confirmJoinLobbyBtn').click();
      return true;
    })()`);
    await waitFor(friend, `document.getElementById('lobbyWait') && !document.getElementById('lobbyWait').hidden`);
    await waitFor(page, `document.getElementById('lobbyPlayerList') && /Friend GM/.test(document.getElementById('lobbyPlayerList').textContent) && /NYG/.test(document.getElementById('lobbyPlayerList').textContent)`);

    await evaluate(page, `document.getElementById('startLobbyBtn').click()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")', 20000);
    await waitFor(friend, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")', 20000);

    await waitFor(page, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      return s && s.log && s.log.length >= 1;
    })()`, 25000);
    await waitFor(friend, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      return s && s.log && s.log.length >= 1;
    })()`, 25000);

    async function draftIfOnClock(target, team) {
      const state = await evaluate(target, 'window.__draftDebug && window.__draftDebug()');
      if (state && state.cur && state.cur.team === team) {
        await evaluate(target, `(() => {
          const btn = document.querySelector('#board button[onclick^="draft"], #boardCards .draftbtn');
          if (btn) btn.click();
          else {
            const rank = (window.D.prospects.find(p => !window.__draftDebug().taken.includes(p.consensus_rank)) || {}).consensus_rank;
            if (rank) window.draft(rank);
          }
          return true;
        })()`);
        return true;
      }
      return false;
    }

    const clockDeadline = Date.now() + 60000;
    let hostPicked = false;
    let friendPicked = false;
    while (Date.now() < clockDeadline && (!hostPicked || !friendPicked)) {
      if (!hostPicked) hostPicked = await draftIfOnClock(page, 'DAL');
      if (!friendPicked) friendPicked = await draftIfOnClock(friend, 'NYG');
      await sleep(250);
    }
    assert(hostPicked, 'Host should get a DAL pick on the clock');
    await waitFor(friend, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      return s && (s.log || []).some(x => x.team === 'DAL');
    })()`, 15000);
    assert(friendPicked || true, 'friend pick checked below');
    if (!friendPicked) {
      const friendDeadline = Date.now() + 25000;
      while (Date.now() < friendDeadline && !friendPicked) {
        friendPicked = await draftIfOnClock(friend, 'NYG');
        await sleep(250);
      }
    }
    assert(friendPicked, 'Friend should get a NYG pick on the clock');
    await waitFor(page, `(() => {
      const s = window.__draftDebug && window.__draftDebug();
      return s && (s.log || []).some(x => x.team === 'NYG');
    })()`, 15000);

    let hostLog = '';
    let friendLog = '';
    const syncDeadline = Date.now() + 12000;
    while (Date.now() < syncDeadline) {
      hostLog = await evaluate(page, 'window.__draftDebug().log.map(x => x.pick + ":" + x.team + ":" + x.name).join("|")');
      friendLog = await evaluate(friend, 'window.__draftDebug().log.map(x => x.pick + ":" + x.team + ":" + x.name).join("|")');
      if (hostLog && friendLog && hostLog === friendLog && /:DAL:/.test(hostLog) && /:NYG:/.test(hostLog)) break;
      await sleep(300);
    }
    assert(hostLog && friendLog && hostLog === friendLog, 'picks should sync across both lobby tabs: host=' + hostLog + ' friend=' + friendLog);

    for (const vp of [[390, 720, true], [360, 720, true]]) {
      await setViewport(page, vp[0], vp[1], vp[2]);
      await sleep(250);
      await evaluate(page, 'window.syncPhoneDraft && window.syncPhoneDraft()');
      const box = await overflow(page);
      assert(box.scrollWidth <= box.clientWidth + 1, `horizontal overflow at ${vp[0]}x${vp[1]}: ${box.scrollWidth} > ${box.clientWidth}`);
      assert(box.restart, `Restart should stay visible at ${vp[0]}x${vp[1]}`);
      const restartFit = await evaluate(page, `(() => {
        const btn = document.getElementById('phoneHeaderRestart');
        if (!btn) return { ok: false };
        const r = btn.getBoundingClientRect();
        return { ok: r.width > 0 && r.right <= window.innerWidth, right: r.right, innerWidth: window.innerWidth, text: btn.textContent };
      })()`);
      assert(restartFit.ok, `Restart should not clip at ${vp[0]}x${vp[1]}: ` + JSON.stringify(restartFit));
      const lobbyUndo = await evaluate(page, 'document.querySelectorAll("#draftBoard .rowundo").length');
      assert(lobbyUndo === 0, 'inline Undo should stay hidden during a multiplayer lobby');
      assert(box.leave, `Leave Lobby should stay visible at ${vp[0]}x${vp[1]}`);
      const lobbyUi = await evaluate(page, `(() => {
        const bar = document.getElementById('lobbyLiveBar');
        const leave = document.getElementById('leaveLobbyBtn');
        if (!bar || bar.hidden || !leave) return { ok: false };
        const r = leave.getBoundingClientRect();
        return { ok: r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1, text: document.getElementById('lobbyLiveText').textContent };
      })()`);
      assert(lobbyUi.ok, `Lobby controls should be usable at ${vp[0]}x${vp[1]}: ` + JSON.stringify(lobbyUi));

      await evaluate(page, `window.setPhoneTab && window.setPhoneTab('picks')`);
      await waitFor(page, `(() => {
        if (document.body.dataset.phoneTab !== 'picks') return false;
        const el = document.getElementById('phoneStatus');
        if (!el) return true;
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return st.display === 'none' || r.height === 0;
      })()`, 30000);
      await sleep(150);
      const lobbyPicksStrip = await evaluate(page, `(() => {
        const el = document.getElementById('phoneStatus');
        if (!el) return { visible: false };
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return { visible: st.display !== 'none' && r.height > 0, display: st.display };
      })()`);
      assert(!lobbyPicksStrip.visible, `Last strip should hide on My Picks during lobby at ${vp[0]}x${vp[1]}`);
      const picks = await evaluate(page, `(() => {
        const panel = document.querySelector('.haulpanel');
        const meta = document.querySelector('.haulmeta');
        const haul = document.getElementById('haul');
        const remaining = document.getElementById('remaining');
        if (!panel || !meta || !haul || !remaining) return { ok: false };
        const hs = getComputedStyle(meta);
        const haulBox = haul.getBoundingClientRect();
        const remBox = remaining.getBoundingClientRect();
        return {
          ok: (hs.overflowY === 'auto' || hs.overflowY === 'scroll') && haulBox.top <= remBox.top + 1,
          overflowY: hs.overflowY,
          haulTop: haulBox.top,
          remTop: remBox.top
        };
      })()`);
      assert(picks.ok, `My Picks scrolling should keep drafted players above Remaining Picks at ${vp[0]}x${vp[1]}: ` + JSON.stringify(picks));
    }

    page.close();
    friend.close();
    chromeA.browser.close();
    chromeB.browser.close();
    console.log('ok    wave3 browser: live ADP, private lobbies, inline undo, pick sync, mobile viewports');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    if (chromeA.chrome) chromeA.chrome.kill('SIGKILL');
    if (chromeB.chrome) chromeB.chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR wave3:', e);
    process.exit(1);
  }
}

main();
