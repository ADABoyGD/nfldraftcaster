#!/usr/bin/env node
// Headless Chrome checks that acquired veterans appear in the Draft Haul and recap.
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
  const dir = existsSync('/opt/cursor/artifacts') ? '/opt/cursor/artifacts' : '/tmp/nfldc-haul-veterans-shots';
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
  for (let i = 0; i < 180; i++) {
    const s = await debug(page);
    if (s && s.done) return s;
    if (s && s.paused) {
      await evaluate(page, 'document.getElementById("pause").click()');
      await sleep(40);
      continue;
    }
    if (s && s.cur && (s.userTeams || [s.team]).includes(s.cur.team)) {
      await evaluate(page, `(() => {
        const btn = document.querySelector('#board button[onclick^="draft("], .bestcard .draftbtn');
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
    return { ok: false, msg: document.getElementById('tradeRoomWillNote') && document.getElementById('tradeRoomWillNote').textContent };
  })()`);
}

async function tradeAwayOwnVet(page) {
  return evaluate(page, `(() => {
    if (typeof renderTradeRoom === 'function') renderTradeRoom();
    const st = window.__preDraftDebug();
    const outgoing = (st.vetAssets || []).filter(v => v.owner === 'DAL' && (v.orig || v.team) === 'DAL' && !v.franchise_overpay && v.tier === 'Depth')
      .sort((a, b) => (a.value || 0) - (b.value || 0))[0];
    if (!outgoing) return { ok: false, reason: 'no depth veteran' };
    const partners = [...document.querySelectorAll('#tradeRoom [data-partner]')].map(b => b.dataset.partner);
    for (const partner of partners) {
      const btn = document.querySelector('#tradeRoom [data-partner="' + partner + '"]');
      if (btn) btn.click();
      const giveChips = [...document.querySelectorAll('#tradeRoomGive .tradechip')];
      const getChips = [...document.querySelectorAll('#tradeRoomGet .tradechip')];
      giveChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      getChips.forEach(ch => { if (ch.getAttribute('aria-pressed') === 'true') ch.click(); });
      const giveVet = giveChips.find(ch => ch.dataset.kind === 'vet' && ch.dataset.id === outgoing.id);
      const getPick = getChips.find(ch => ch.dataset.kind === 'pick') || getChips.find(ch => ch.dataset.kind === 'future');
      if (!giveVet || !getPick) continue;
      giveVet.click();
      getPick.click();
      const extras = getChips.filter(ch => ch !== getPick);
      for (const chip of [null, ...extras]) {
        if (chip && chip.getAttribute('aria-pressed') !== 'true') chip.click();
        const deal = readTradeRoomDeal();
        const will = roomTradeWillingness(deal);
        if (will.band === 'accept' && (deal.giveVets || []).includes(outgoing.id)) {
          return { ok: true, partner, deal, vet: outgoing, will: will.label };
        }
      }
    }
    return { ok: false, vet: outgoing };
  })()`);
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

  const debugPort = 9733 + Math.floor(Math.random() * 200);
  const userDir = `/tmp/nfldc-haul-vets-chrome-${process.pid}`;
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
    const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(origin + '/?from=howboutwow')}`, { method: 'PUT' }).then(r => r.json());
    const page = cdp(target.webSocketDebuggerUrl);
    await page.ready;
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await setViewport(page, 1280, 800, false);
    await page.send('Page.navigate', { url: origin + '/?from=howboutwow' });
    await waitFor(page, 'document.getElementById("startSettings") && !document.getElementById("startSettings").disabled && document.getElementById("startSettings").textContent === "Start Draft" && typeof openTradeDesk === "function" && document.getElementById("team") && document.getElementById("team").options.length >= 33');
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e))); const _ce=console.error; console.error=function(){window.__consoleErrors.push([].map.call(arguments,String).join(" ")); return _ce.apply(console, arguments)}');

    await evaluate(page, `(() => {
      localStorage.clear();
      sessionStorage.clear();
      const team = document.getElementById('team');
      team.value = 'DAL';
      team.dispatchEvent(new Event('change'));
      document.getElementById('rounds').value = '2';
      document.getElementById('speed').value = '0';
      if (typeof setDraftSpeed === 'function') setDraftSpeed('0');
      document.getElementById('proposeBtn').click();
      return document.getElementById('team').value;
    })()`);
    await waitFor(page, 'document.getElementById("team") && document.getElementById("team").value === "DAL" && document.getElementById("v2") && document.getElementById("v2").dataset.room === "trade" && document.querySelectorAll("#tradeRoom .tradechip[data-kind=vet]").length >= 20', 30000);

    const acquired = await acquireVeteran(page);
    assert(acquired && acquired.vet && acquired.deal, 'should acquire a rostered veteran before the draft: ' + JSON.stringify(acquired));
    await evaluate(page, 'proposeTradeRoom()');
    await waitFor(page, 'window.__preDraftDebug() && (window.__preDraftDebug().userTrades || []).length >= 1');
    const afterAcquire = await evaluate(page, `(() => {
      const st = window.__preDraftDebug();
      const vet = st.vetAssets.find(v => v.id === ${JSON.stringify(acquired.vet.id)});
      return { owner: vet && vet.owner, orig: vet && vet.orig, name: vet && vet.name };
    })()`);
    assert(afterAcquire.owner === 'DAL', 'acquired veteran should move to DAL: ' + JSON.stringify(afterAcquire));

    const outgoing = await tradeAwayOwnVet(page);
    if (outgoing && outgoing.ok) {
      await evaluate(page, 'proposeTradeRoom()');
      await waitFor(page, 'window.__preDraftDebug() && (window.__preDraftDebug().userTrades || []).length >= 2');
    }

    await evaluate(page, `(() => {
      if (typeof closeRoom === 'function') closeRoom();
      document.getElementById('startSettings').click();
      return true;
    })()`);
    await waitFor(page, 'window.__draftDebug && window.__draftDebug() && document.body.classList.contains("draft-started")');
    await evaluate(page, `(() => {
      const s = window.__draftDebug();
      if (s && !s.paused) document.getElementById('pause').click();
      return true;
    })()`);

    const liveHaul = await evaluate(page, `(() => {
      const haul = document.getElementById('haul');
      const title = document.getElementById('haulTitle');
      const text = haul ? haul.innerText : '';
      return {
        title: title && title.textContent,
        text,
        badge: /VETERAN ACQUISITION/.test(text),
        name: text.includes(${JSON.stringify(acquired.vet.name)}),
        pos: text.includes(${JSON.stringify(acquired.vet.position)}),
        from: text.includes('From ' + ${JSON.stringify(acquired.vet.orig || acquired.vet.team || acquired.partner)}),
        outgoingInHaul: ${outgoing && outgoing.ok ? `text.includes(${JSON.stringify(outgoing.vet.name)}) && /VETERAN ACQUISITION/.test(text) && text.includes(${JSON.stringify(outgoing.vet.name)})` : 'false'},
        lambAsAcq: /CeeDee Lamb/.test(text) && /VETERAN ACQUISITION/.test(text)
      };
    })()`);
    assert(liveHaul.badge && liveHaul.name && liveHaul.pos && liveHaul.from, 'live haul should show the acquired veteran with badge, name, position, and former team: ' + JSON.stringify(liveHaul));
    assert(!liveHaul.lambAsAcq, 'original roster veterans should not appear as acquisitions: ' + liveHaul.text);
    if (outgoing && outgoing.ok) {
      assert(!liveHaul.text.includes(outgoing.vet.name), 'veterans traded away should stay out of the haul: ' + liveHaul.text);
    }
    assert(/veteran acquisition/.test(liveHaul.text || ''), 'haul should count veteran acquisitions: ' + liveHaul.text);
    assert(liveHaul.text.includes(acquired.vet.name) && liveHaul.text.includes('(' + acquired.vet.position + ')'), 'live haul should show the full veteran name and position: ' + liveHaul.text);
    await screenshot(page, 'haul-veteran-live-1280.png');

    await evaluate(page, `(() => {
      const tab = document.querySelector('[data-tab="mine"]');
      if (tab) tab.click();
      return true;
    })()`);
    await sleep(120);
    const mine = await evaluate(page, 'document.getElementById("draftBoard") && document.getElementById("draftBoard").innerText');
    assert(/VETERAN ACQUISITION/.test(mine) && mine.includes(acquired.vet.name), 'My Picks board should list the acquired veteran: ' + mine);

    await setViewport(page, 390, 844, true);
    await sleep(250);
    await evaluate(page, 'document.querySelector(\'[data-phone-tab="picks"]\') && document.querySelector(\'[data-phone-tab="picks"]\').click()');
    await sleep(150);
    const mobileHaul = await evaluate(page, `(() => {
      const haul = document.getElementById('haul');
      const r = haul && haul.getBoundingClientRect();
      return { text: haul && haul.innerText, right: r && r.right, width: window.innerWidth };
    })()`);
    assert(mobileHaul.text && mobileHaul.text.includes(acquired.vet.name) && /VETERAN ACQUISITION/.test(mobileHaul.text), 'mobile My Picks should show the acquired veteran: ' + mobileHaul.text);
    assert(mobileHaul.right <= mobileHaul.width + 1, 'mobile haul should not clip: ' + JSON.stringify(mobileHaul));
    const mobileLiveBox = await overflow(page);
    assert(mobileLiveBox.scrollWidth <= mobileLiveBox.clientWidth + 1, 'horizontal overflow on mobile My Picks: ' + JSON.stringify(mobileLiveBox));
    assert(mobileLiveBox.restart, 'Restart should stay visible on mobile My Picks');
    await screenshot(page, 'haul-veteran-live-390.png');

    await setViewport(page, 1280, 800, false);
    await sleep(150);
    await finishFast(page);
    await waitFor(page, 'document.getElementById("draftComplete") && !document.getElementById("draftComplete").classList.contains("roomhidden")');

    const recap = await evaluate(page, `(() => ({
      summary: document.getElementById('dcSummary') && document.getElementById('dcSummary').textContent,
      haul: document.getElementById('dcHaul') && document.getElementById('dcHaul').innerText,
      haulHidden: document.getElementById('dcHaul') && document.getElementById('dcHaul').hidden,
      picks: document.getElementById('dcPickGrades') && document.getElementById('dcPickGrades').innerText,
      capital: document.getElementById('dcFutureCapital') && document.getElementById('dcFutureCapital').innerText,
      text: typeof recapText === 'function' ? recapText() : '',
      share: typeof recapShareText === 'function' ? recapShareText() : '',
      rookies: (window.__draftDebug().haul || []).length
    }))()`);
    assert(!recap.haulHidden && recap.haul && recap.haul.includes(acquired.vet.name) && /VETERAN ACQUISITION/.test(recap.haul), 'end-of-draft haul should list the acquired veteran: ' + recap.haul);
    assert(/veteran acquisition/.test(recap.summary || ''), 'recap summary should count veteran acquisitions: ' + recap.summary);
    assert(recap.picks && /R\d #\d+/.test(recap.picks), 'pick recap should still list drafted rookies: ' + recap.picks);
    assert(recap.haul.includes(acquired.vet.name) && recap.haul.includes(acquired.vet.position), 'draft haul recap should show veteran name and position beside rookies: ' + recap.haul);
    assert(recap.rookies >= 1, 'draft should still include at least one rookie');
    assert(recap.text.includes(acquired.vet.name) && /VETERAN ACQUISITION/.test(recap.text), 'copy recap text should include the acquired veteran: ' + recap.text);
    assert(recap.share.includes(acquired.vet.name), 'share recap text should include the acquired veteran: ' + recap.share);
    const shareBits = await evaluate(page, `(() => {
      const vets = typeof acquiredVeterans === 'function' ? acquiredVeterans() : [];
      return { names: vets.map(v => v.name), positions: vets.map(v => v.position), from: vets.map(v => v.orig) };
    })()`);
    assert(shareBits.names.includes(acquired.vet.name), 'shareable haul source should include the acquired veteran: ' + JSON.stringify(shareBits));
    if (outgoing && outgoing.ok) {
      assert(!recap.haul.includes(outgoing.vet.name), 'end-of-draft haul should omit veterans traded away: ' + recap.haul);
      assert(new RegExp(outgoing.vet.name).test(recap.capital || ''), 'trade log recap should still name the veteran traded away: ' + recap.capital);
    }
    const desktopBox = await overflow(page);
    assert(desktopBox.scrollWidth <= desktopBox.clientWidth + 1, 'desktop recap overflow: ' + JSON.stringify(desktopBox));
    await evaluate(page, 'document.getElementById("draftComplete").scrollIntoView({block:"start"})');
    await screenshot(page, 'haul-veteran-recap-1280.png');

    await evaluate(page, 'document.getElementById("viewRecapBtn").click()');
    await waitFor(page, 'document.getElementById("recapModal").open');
    const modal = await evaluate(page, `({
      haul: document.getElementById('recapHaul') && document.getElementById('recapHaul').innerText,
      picks: document.getElementById('recapPickGrades') && document.getElementById('recapPickGrades').innerText
    })`);
    assert(modal.haul && modal.haul.includes(acquired.vet.name) && /VETERAN ACQUISITION/.test(modal.haul), 'shareable recap card modal should list the acquired veteran: ' + modal.haul);
    await evaluate(page, 'document.getElementById("recapCanvas") && document.getElementById("recapCanvas").scrollIntoView({block:"start"})');
    await screenshot(page, 'haul-veteran-card-1280.png');
    await evaluate(page, 'document.getElementById("closeRecapModal").click()');

    await setViewport(page, 390, 844, true);
    await sleep(250);
    await evaluate(page, 'window.setPhoneTab && setPhoneTab("available")');
    await sleep(150);
    const mobileRecap = await evaluate(page, `(() => {
      const dc = document.getElementById('draftComplete');
      const r = dc.getBoundingClientRect();
      return { text: dc.innerText, right: r.right, width: window.innerWidth };
    })()`);
    assert(mobileRecap.text.includes(acquired.vet.name) && /VETERAN ACQUISITION/.test(mobileRecap.text), 'mobile recap should show the acquired veteran: ' + mobileRecap.text);
    assert(mobileRecap.right <= mobileRecap.width + 1, 'mobile recap should not clip: ' + JSON.stringify(mobileRecap));
    const mobileDoneBox = await overflow(page);
    assert(mobileDoneBox.scrollWidth <= mobileDoneBox.clientWidth + 1, 'horizontal overflow on mobile recap: ' + JSON.stringify(mobileDoneBox));
    assert(mobileDoneBox.restart, 'Restart should stay visible on mobile recap');
    await screenshot(page, 'haul-veteran-recap-390.png');

    await setViewport(page, 1280, 800, false);
    await sleep(150);
    await evaluate(page, 'window.__beforeReload = 1');
    await page.send('Page.reload');
    await sleep(200);
    await waitFor(page, '!window.__beforeReload && document.getElementById("draftComplete") && window.__draftDebug && window.__draftDebug() && window.__draftDebug().done');
    await evaluate(page, 'window.__consoleErrors=[]; window.addEventListener("error", e => window.__consoleErrors.push(String(e.message||e.error||e)));');
    const hbw = await evaluate(page, `(() => {
      const dc = document.getElementById('draftComplete');
      const header = document.querySelector('header.hbw-top');
      return {
        text: dc && dc.innerText,
        header: !!(header && header.getBoundingClientRect().height > 0),
        width: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth
      };
    })()`);
    assert(!hbw.header, 'from=howboutwow should stay neutral with no How Bout Wow header');
    assert(hbw.text && hbw.text.includes(acquired.vet.name) && /VETERAN ACQUISITION/.test(hbw.text), 'howboutwow recap should still show the acquired veteran: ' + hbw.text);
    assert(hbw.scrollWidth <= hbw.width + 1, 'howboutwow recap overflow: ' + JSON.stringify(hbw));
    await screenshot(page, 'haul-veteran-recap-hbw-1280.png');

    const cons = await evaluate(page, 'window.__consoleErrors || []');
    const real = (cons || []).filter(x => !/favicon|Download the React DevTools/i.test(x));
    assert(!real.length, 'console errors: ' + real.join(' | '));

    page.close();
    browser.close();
    console.log('ok    haul veterans browser: acquire, live haul, recap, share text, desktop, mobile, howboutwow');
  } catch (e) {
    errors.push(String(e.stack || e.message || e));
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR haul veterans:', e);
    process.exit(1);
  }
}

main();
