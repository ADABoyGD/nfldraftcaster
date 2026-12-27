#!/usr/bin/env node
// Headless Chrome checks that the post-draft recap stays readable on phone and desktop.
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

async function waitFor(page, expression, timeoutMs = 25000) {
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
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-recap-mobile-shots';
  mkdirSync(dir, { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  return path;
}

async function debug(page) {
  return evaluate(page, 'window.__draftDebug && window.__draftDebug()');
}

async function overflow(page) {
  return evaluate(page, `(() => {
    const restart = document.getElementById('phoneHeaderRestart') || document.getElementById('restartDraftBtn') || document.getElementById('restartBtn');
    const rr = restart && restart.getBoundingClientRect();
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      restart: !!(rr && rr.width > 0 && rr.height > 0 && rr.bottom > 0 && rr.right <= window.innerWidth + 1)
    };
  })()`);
}

async function finishFast(page) {
  for (let i = 0; i < 220; i++) {
    const s = await debug(page);
    if (s && s.done) return s;
    if (s && s.paused) {
      await evaluate(page, `(() => {
        if (typeof togglePause === 'function') togglePause();
        else {
          const btn = document.getElementById('phonePause') || document.getElementById('pause');
          if (btn) btn.click();
        }
        return true;
      })()`);
      await sleep(40);
      continue;
    }
    if (s && s.cur && (s.userTeams || [s.team]).includes(s.cur.team)) {
      await evaluate(page, `(() => {
        const btn = document.querySelector('#boardCards .draftbtn, #board button[onclick^="draft("], .bestcard .draftbtn');
        if (!btn) throw new Error('no draft button');
        btn.click();
        return true;
      })()`);
    } else {
      await evaluate(page, 'typeof run === "function" && run(true)');
    }
    await sleep(30);
  }
  throw new Error('draft did not finish');
}

async function startDraft(page, team) {
  await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && typeof D !== "undefined" && D');
  await evaluate(page, `(() => {
    localStorage.clear();
    sessionStorage.clear();
    const team = document.getElementById('team');
    team.value = ${JSON.stringify(team)};
    team.dispatchEvent(new Event('change'));
    document.getElementById('rounds').value = '2';
    document.getElementById('speed').value = '0';
    if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
    document.getElementById('startSettings').click();
    return true;
  })()`);
  await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
}

async function recapLayout(page) {
  return evaluate(page, `(() => {
    const vis = el => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const box = el => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), t: Math.round(r.top), l: Math.round(r.left), r: Math.round(r.right) };
    };
    const cramped = [];
    const roots = [document.getElementById('draftComplete'), document.getElementById('recapModal')].filter(Boolean);
    roots.forEach(root => {
      root.querySelectorAll('th, td, .pickgradecard, .pickgradename, .pickgradebadge, .pickgrademeta, .pickgradecard-bot, .haulrecaprow, .dcactions button, .addrounds button, .verdictbox p, #dcSummary').forEach(el => {
        if (!vis(el)) return;
        const text = (el.innerText || '').replace(/\\s+/g, ' ').trim();
        if (text.length < 3) return;
        const r = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const tops = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0).map(rect => Math.round(rect.top));
        const lines = new Set(tops).size || 1;
        if (r.width < 48 && text.replace(/\\s/g, '').length >= 3 && lines >= 3) {
          cramped.push({ text: text.slice(0, 40), w: Math.round(r.width), h: Math.round(r.height), lines });
        }
      });
    });
    const table = document.querySelector('#dcPickGrades .pickgradetable');
    const cards = document.querySelector('#dcPickGrades .pickgradecards');
    const firstCard = cards && cards.querySelector('.pickgradecard');
    const name = firstCard && firstCard.querySelector('.pickgradename');
    const badge = firstCard && firstCard.querySelector('.pickgradebadge');
    const grade = firstCard && firstCard.querySelector('.pickgradeletter');
    const meta = firstCard && firstCard.querySelector('.pickgrademeta');
    const value = firstCard && firstCard.querySelector('.pickgradecard-bot');
    const textLines = el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const tops = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0).map(r => Math.round(r.top));
      return new Set(tops).size || 1;
    };
    const headers = table ? [...table.querySelectorAll('th')].map(th => ({
      text: th.textContent,
      nowrap: getComputedStyle(th).whiteSpace,
      lines: textLines(th),
      overflow: th.scrollWidth > th.clientWidth + 1,
      ...box(th)
    })) : [];
    const shortCells = table ? [...table.querySelectorAll('tbody tr:first-child td.pg-pick, tbody tr:first-child td.pg-pos, tbody tr:first-child td.pg-grade')].map(td => ({
      text: td.textContent,
      nowrap: getComputedStyle(td).whiteSpace,
      lines: textLines(td),
      overflow: td.scrollWidth > td.clientWidth + 1,
      ...box(td)
    })) : [];
    const dc = document.getElementById('draftComplete');
    return {
      width: window.innerWidth,
      tableVisible: vis(table),
      cardsVisible: vis(cards),
      cardCount: cards ? cards.querySelectorAll('.pickgradecard').length : 0,
      haul: (window.__draftDebug().haul || []).length,
      card: firstCard && box(firstCard),
      name: name && { text: name.textContent, ...box(name) },
      badge: badge && { text: badge.textContent, ...box(badge) },
      grade: grade && { text: grade.textContent, ...box(grade) },
      meta: meta && { text: meta.textContent, ...box(meta) },
      value: value && { text: value.textContent, ...box(value) },
      headers,
      shortCells,
      cramped,
      recapText: dc && dc.innerText,
      buttons: [...document.querySelectorAll('#draftComplete .dcactions button, #draftComplete .addrounds button')].filter(vis).map(btn => ({
        text: btn.textContent.trim(),
        ...box(btn)
      })),
      gradeCard: box(document.querySelector('#draftComplete .dcgrade')),
      haulBox: document.getElementById('dcHaul') && !document.getElementById('dcHaul').hidden ? box(document.getElementById('dcHaul')) : null,
      capital: document.getElementById('dcFutureCapital') && document.getElementById('dcFutureCapital').innerText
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

async function openPage(debugPort, origin, width, height, mobile) {
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/')}`, { method: 'PUT' }).then(r => r.json());
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await setViewport(page, width, height, mobile);
  await page.send('Page.navigate', { url: origin + '/' });
  await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled');
  await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e))); const _ce=console.error; console.error=function(){window.__consoleErrors.push([].map.call(arguments,String).join(" ")); return _ce.apply(console, arguments)}');
  return page;
}

async function finishAndShowRecap(page, mobile) {
  await finishFast(page);
  await waitFor(page, 'document.getElementById("draftComplete") && !document.getElementById("draftComplete").classList.contains("roomhidden")');
  if (mobile) {
    await evaluate(page, 'window.setPhoneTab && setPhoneTab("available")');
    await sleep(200);
  }
  await evaluate(page, 'document.getElementById("draftComplete").scrollIntoView({block:"start"})');
  await sleep(120);
}

async function main() {
  const html = require('fs').readFileSync(join(root, 'index.html'), 'utf8');
  if (html.includes('\u2014')) throw new Error('em dash found in index.html');

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const chromePath = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'].find(p => existsSync(p));
  if (!chromePath) {
    console.error('Chrome not found');
    process.exit(1);
  }

  const debugPort = 9820 + Math.floor(Math.random() * 150);
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=/tmp/nfldc-recap-mobile-chrome-${process.pid}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const errors = [];
  try {
    const version = await waitForCdp(debugPort);
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;

    const desktop = await openPage(debugPort, origin, 1280, 800, false);
    await startDraft(desktop, 'DAL');
    await finishAndShowRecap(desktop, false);
    const desk = await recapLayout(desktop);
    assert(desk.tableVisible, 'desktop recap should keep the 6-column pick grade table: ' + JSON.stringify(desk));
    assert(!desk.cardsVisible, 'desktop recap should hide stacked pick cards');
    assert(desk.headers.length === 6, 'desktop table should keep Pick Player Pos School Value Grade');
    desk.headers.forEach(h => {
      assert(h.lines === 1, 'desktop header should stay on one line: ' + JSON.stringify(h));
      if (h.text === 'Pick' || h.text === 'Pos' || h.text === 'Grade') {
        assert(h.nowrap === 'nowrap', 'short desktop headers should not wrap: ' + JSON.stringify(h));
        assert(!h.overflow, 'short desktop headers should fit: ' + JSON.stringify(h));
      }
    });
    desk.shortCells.forEach(c => {
      assert(c.nowrap === 'nowrap', 'short desktop cells should not wrap: ' + JSON.stringify(c));
      assert(c.lines === 1 && !c.overflow, 'short desktop cells should stay on one line: ' + JSON.stringify(c));
    });
    assert(!desk.cramped.length, 'desktop recap should not character-wrap cells: ' + JSON.stringify(desk.cramped));
    const deskBox = await overflow(desktop);
    assert(deskBox.scrollWidth <= deskBox.clientWidth + 1, 'desktop recap overflow: ' + JSON.stringify(deskBox));
    await screenshot(desktop, 'recap-pick-grades-1280.png');
    await evaluate(desktop, 'document.getElementById("viewRecapBtn").click()');
    await waitFor(desktop, 'document.getElementById("recapModal").open');
    const deskModal = await evaluate(desktop, `({
      needs: document.getElementById('needsFilled') && document.getElementById('needsFilled').innerText,
      insights: document.getElementById('draftInsights') && document.getElementById('draftInsights').innerText,
      picks: document.getElementById('recapPickGrades') && document.getElementById('recapPickGrades').innerText
    })`);
    assert(/Needs Filled/.test(deskModal.needs || ''), 'desktop recap modal should show needs filled');
    assert(/Pick-by-Pick Grades/.test(deskModal.picks || ''), 'desktop recap modal should show pick grades');
    await evaluate(desktop, 'document.getElementById("closeRecapModal").click()');
    desktop.close();

    const tablet = await openPage(debugPort, origin, 800, 900, false);
    await startDraft(tablet, 'DAL');
    await finishAndShowRecap(tablet, false);
    const tab = await recapLayout(tablet);
    assert(tab.tableVisible, 'tablet recap should keep the pick grade table');
    tab.headers.forEach(h => {
      assert(h.lines === 1, 'tablet header should not wrap vertically: ' + JSON.stringify(h));
      if (h.text === 'Pick' || h.text === 'Pos' || h.text === 'Grade') {
        assert(h.nowrap === 'nowrap' && !h.overflow, 'tablet short headers should stay intact: ' + JSON.stringify(h));
      }
    });
    tab.shortCells.forEach(c => {
      assert(c.lines === 1 && !c.overflow, 'tablet short cells should not wrap vertically: ' + JSON.stringify(c));
    });
    assert(!tab.cramped.length, 'tablet recap should not character-wrap cells: ' + JSON.stringify(tab.cramped));
    const tabBox = await overflow(tablet);
    assert(tabBox.scrollWidth <= tabBox.clientWidth + 1, 'tablet recap overflow: ' + JSON.stringify(tabBox));
    tablet.close();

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
    assert(acquired && acquired.vet && acquired.deal, 'mobile recap audit should acquire a veteran first: ' + JSON.stringify(acquired));
    await evaluate(mobile, 'proposeTradeRoom()');
    await waitFor(mobile, 'window.__preDraftDebug() && (window.__preDraftDebug().userTrades || []).length >= 1');
    await evaluate(mobile, `(() => {
      if (typeof closeRoom === 'function') closeRoom();
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(mobile, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await waitFor(mobile, 'document.body.classList.contains("phone-draft")');
    await finishAndShowRecap(mobile, true);
    const phone = await recapLayout(mobile);
    assert(phone.cardsVisible, 'mobile recap should show stacked pick cards: ' + JSON.stringify(phone));
    assert(!phone.tableVisible, 'mobile recap should hide the 6-column table');
    assert(phone.cardCount >= phone.haul && phone.haul >= 1, 'every drafted player should have a mobile pick card: ' + JSON.stringify(phone));
    assert(phone.card && phone.card.w >= 280, 'mobile pick cards should use the recap width: ' + JSON.stringify(phone.card));
    assert(phone.name && phone.name.w >= 70 && phone.name.h <= 40, 'player name should stay readable on one or two lines: ' + JSON.stringify(phone.name));
    assert(phone.badge && phone.badge.w >= 52 && phone.badge.h <= 28, 'pick badge should stay on one line: ' + JSON.stringify(phone.badge));
    assert(phone.grade && phone.grade.w >= 28 && phone.grade.h <= 32, 'grade badge should stay compact: ' + JSON.stringify(phone.grade));
    assert(phone.badge && phone.grade && Math.abs(phone.badge.t - phone.grade.t) <= 8, 'pick badge and grade should share the top row');
    assert(phone.meta && /·/.test(phone.meta.text) && phone.meta.h <= 40 && phone.meta.w >= 48, 'position and school should stay readable: ' + JSON.stringify(phone.meta));
    assert(phone.value && /Consensus #/.test(phone.value.text) && phone.value.w >= 180 && phone.value.h <= 40, 'value note should stay readable: ' + JSON.stringify(phone.value));
    assert(!phone.cramped.length, 'mobile recap should not character-wrap cells: ' + JSON.stringify(phone.cramped));
    assert(/CLASS GRADE/.test(phone.recapText || '') && /OUR VERDICT/.test(phone.recapText || ''), 'mobile recap should keep the grade card and Our Verdict');
    assert(/Pick-by-Pick Grades/.test(phone.recapText || '') && /2028 Draft Capital/.test(phone.recapText || ''), 'mobile recap should keep pick grades and capital');
    assert(phone.recapText.includes(acquired.vet.name) && /VETERAN ACQUISITION/.test(phone.recapText), 'mobile recap should show the acquired veteran: ' + phone.recapText);
    assert(phone.haulBox && phone.haulBox.w >= 280, 'acquired veterans section should use the recap width: ' + JSON.stringify(phone.haulBox));
    assert(/Rostered Players Acquired/.test(phone.capital || ''), 'mobile recap should keep rostered player trade notes: ' + phone.capital);
    phone.buttons.forEach(btn => {
      assert(btn.w >= 240 && btn.r <= 390 + 1, 'mobile recap buttons should stay inside the viewport: ' + JSON.stringify(btn));
    });
    const phoneBox = await overflow(mobile);
    assert(phoneBox.scrollWidth <= phoneBox.clientWidth + 1, 'horizontal overflow on mobile recap: ' + JSON.stringify(phoneBox));
    assert(phoneBox.restart, 'Restart should stay visible on mobile recap');
    await screenshot(mobile, 'recap-pick-grades-390.png');
    await evaluate(mobile, 'document.getElementById("dcPickGrades").scrollIntoView({block:"center"})');
    await sleep(80);
    await screenshot(mobile, 'recap-pick-grades-cards-390.png');
    await evaluate(mobile, 'document.getElementById("restartDraftBtn").scrollIntoView({block:"end"})');
    await sleep(80);
    await screenshot(mobile, 'recap-actions-390.png');

    await evaluate(mobile, 'document.getElementById("viewRecapBtn").click()');
    await waitFor(mobile, 'document.getElementById("recapModal").open');
    await sleep(150);
    const modal = await evaluate(mobile, `(() => {
      const dlg = document.getElementById('recapModal');
      const cards = document.querySelector('#recapPickGrades .pickgradecards');
      const table = document.querySelector('#recapPickGrades .pickgradetable');
      const vis = el => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      const r = dlg.getBoundingClientRect();
      return {
        needs: document.getElementById('needsFilled') && document.getElementById('needsFilled').innerText,
        insights: document.getElementById('draftInsights') && document.getElementById('draftInsights').innerText,
        cards: vis(cards),
        table: vis(table),
        right: r.right,
        width: window.innerWidth,
        haul: document.getElementById('recapHaul') && document.getElementById('recapHaul').innerText
      };
    })()`);
    assert(/Needs Filled/.test(modal.needs || ''), 'mobile recap modal should show Team Needs');
    assert(/Draft Insights/.test(modal.insights || ''), 'mobile recap modal should show draft insights');
    assert(modal.cards && !modal.table, 'mobile recap modal should use stacked pick cards: ' + JSON.stringify(modal));
    assert(modal.right <= modal.width + 1, 'mobile recap modal should not clip: ' + JSON.stringify(modal));
    assert(modal.haul && modal.haul.includes(acquired.vet.name), 'mobile recap modal should keep the acquired veteran');
    await screenshot(mobile, 'recap-modal-390.png');
    await evaluate(mobile, 'document.getElementById("closeRecapModal").click()');

    const cons = await evaluate(mobile, 'window.__consoleErrors || []');
    const real = (cons || []).filter(x => !/favicon|Download the React DevTools/i.test(x));
    assert(!real.length, 'console errors: ' + real.join(' | '));

    mobile.close();
    browser.close();
    console.log('ok    recap mobile browser: stacked pick cards, desktop table, tablet fit, 390 and 1280 screenshots');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR recap mobile:', e);
    process.exit(1);
  }
}

main();
