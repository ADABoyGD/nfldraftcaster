#!/usr/bin/env node
// Headless Chrome checks for the conditional How Bout Wow header.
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

async function setViewport(page, width, height, mobile) {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: !!mobile,
  });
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

async function openPage(debugPort, url, referrer) {
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' }).then(r => r.json());
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  if (referrer) {
    // Local HTTP drops HTTPS referrers, so stub document.referrer for this check.
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(Document.prototype, 'referrer', { configurable: true, get() { return ${JSON.stringify(referrer)}; } });`,
    });
  }
  await page.send('Page.navigate', { url });
  return { page, target };
}

async function closePage(debugPort, page, target) {
  try { page.close(); } catch {}
  try { await fetch(`http://127.0.0.1:${debugPort}/json/close/${target.id}`); } catch {}
}

const SNAPSHOT = `(() => {
  const header = document.getElementById('hbwTop');
  const menu = header && header.querySelector('.hbw-menu');
  const nav = document.getElementById('hbw-nav');
  const draft = header && header.querySelector('a[aria-current="page"]');
  const logo = header && header.querySelector('img[alt="How Bout Wow"]');
  const masthead = document.querySelector('.masthead, .news-nav, main');
  const restart = document.getElementById('phoneHeaderRestart') || document.getElementById('restartBtn');
  const visible = el => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  const inView = el => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.right <= window.innerWidth + 1 && r.left >= -1 && r.bottom > 0 && r.top < window.innerHeight;
  };
  return {
    hasHeader: !!header,
    headerVisible: visible(header),
    headerTop: header ? header.getBoundingClientRect().top : null,
    headerBottom: header ? header.getBoundingClientRect().bottom : null,
    mastheadTop: masthead ? masthead.getBoundingClientRect().top : null,
    flag: sessionStorage.getItem('dc_hbw_nav'),
    htmlFlag: document.documentElement.classList.contains('hbw-nav'),
    bodyFlag: document.body.classList.contains('hbw-nav'),
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    menuVisible: visible(menu),
    menuExpanded: menu ? menu.getAttribute('aria-expanded') : null,
    menuControls: menu ? menu.getAttribute('aria-controls') : null,
    navOpen: !!(nav && nav.classList.contains('open')),
    navDisplay: nav ? getComputedStyle(nav).display : null,
    draftHref: draft ? draft.getAttribute('href') : null,
    logoSrc: logo ? logo.getAttribute('src') : null,
    watchHref: header ? (header.querySelector('a[href="https://howboutwow.com/watch/"]') || {}).href || null : null,
    subscribeHref: header ? (header.querySelector('a.hbw-sub') || {}).getAttribute('href') : null,
    restartVisible: inView(restart),
    restartExists: !!restart,
  };
})()`;

async function waitForHeaderDecision(page, expectHeader) {
  if (expectHeader) {
    await waitFor(page, 'document.getElementById("hbwTop") && document.body.classList.contains("hbw-nav")');
  } else {
    await waitFor(page, 'document.readyState === "complete" || document.readyState === "interactive"');
    await sleep(400);
  }
}

async function main() {
  const files = [
    'css/hbw-header.css',
    'js/hbw-header.js',
    'index.html',
    'news/index.html',
    'about/index.html',
    'contact/index.html',
    'privacy/index.html',
    'terms/index.html',
    'feedback/index.html',
    'draft-order/index.html',
  ];
  for (const rel of files) {
    const text = readFileSync(join(root, rel), 'utf8');
    if (text.includes('\u2014')) throw new Error('em dash found in ' + rel);
    if (rel.endsWith('.html')) {
      if (!text.includes('/css/hbw-header.css')) throw new Error(rel + ' missing hbw-header.css');
      if (!text.includes('/js/hbw-header.js')) throw new Error(rel + ' missing hbw-header.js');
    }
  }

  const port = await listen();
  const origin = `http://127.0.0.1:${port}`;
  const debugPort = 9533 + Math.floor(Math.random() * 200);
  const launched = await launchChrome(debugPort, `/tmp/nfldc-hbw-chrome-${process.pid}`);
  const viewports = [
    { name: 'desktop', width: 1280, height: 800, mobile: false },
    { name: 'mobile', width: 375, height: 812, mobile: true },
  ];

  try {
    for (const viewport of viewports) {
      const direct = await openPage(launched.debugPort, origin + '/');
      await setViewport(direct.page, viewport.width, viewport.height, viewport.mobile);
      await waitFor(direct.page, '!!document.getElementById("start")');
      await waitForHeaderDecision(direct.page, false);
      const directSnap = await evaluate(direct.page, SNAPSHOT);
      assert(!directSnap.hasHeader, `${viewport.name} direct visit rendered the How Bout Wow header`);
      assert(directSnap.flag !== '1', `${viewport.name} direct visit set dc_hbw_nav`);
      assert(!directSnap.htmlFlag && !directSnap.bodyFlag, `${viewport.name} direct visit added hbw-nav class`);
      await closePage(launched.debugPort, direct.page, direct.target);

      const fromHbw = await openPage(launched.debugPort, origin + '/?from=howboutwow');
      await setViewport(fromHbw.page, viewport.width, viewport.height, viewport.mobile);
      await waitFor(fromHbw.page, '!!document.getElementById("start")');
      await waitForHeaderDecision(fromHbw.page, true);
      const fromSnap = await evaluate(fromHbw.page, SNAPSHOT);
      assert(fromSnap.hasHeader && fromSnap.headerVisible, `${viewport.name} from=howboutwow did not render the How Bout Wow header`);
      assert(fromSnap.flag === '1', `${viewport.name} from=howboutwow did not persist dc_hbw_nav`);
      assert(!fromSnap.overflowX, `${viewport.name} from=howboutwow overflow: ${fromSnap.scrollWidth} > ${fromSnap.innerWidth}`);
      assert(fromSnap.headerTop <= 1, `${viewport.name} How Bout Wow header is not at the top`);
      assert(fromSnap.mastheadTop + 1 >= fromSnap.headerBottom, `${viewport.name} How Bout Wow header is not above DraftCaster content`);
      assert(fromSnap.logoSrc && fromSnap.logoSrc.includes('f2d2ef_68b9a599691a4191bbdc55ab238ed505'), `${viewport.name} missing How Bout Wow logo`);
      assert(fromSnap.draftHref === 'https://nfldraftcaster.com/?from=howboutwow', `${viewport.name} DraftCaster nav href mismatch`);
      assert(fromSnap.watchHref, `${viewport.name} missing Watch link`);
      assert(fromSnap.subscribeHref === 'https://www.youtube.com/@HowBoutWow?sub_confirmation=1', `${viewport.name} Subscribe href mismatch`);
      assert(fromSnap.menuControls === 'hbw-nav', `${viewport.name} Menu aria-controls mismatch`);

      if (viewport.mobile) {
        const setupUtils = await evaluate(fromHbw.page, `(() => {
          const utils = document.getElementById('hbwDraftUtils');
          if (!utils) return { present: false, visible: false };
          const r = utils.getBoundingClientRect();
          return { present: true, visible: !utils.hidden && r.width > 0 && r.height > 0 };
        })()`);
        assert(!setupUtils.visible, 'setup screen showed Draft Room utilities on the How Bout Wow menu line');
        assert(fromSnap.menuVisible, 'mobile Menu button is not visible');
        assert(fromSnap.menuExpanded === 'false', 'mobile Menu should start collapsed');
        await evaluate(fromHbw.page, 'document.querySelector("header.hbw-top .hbw-menu").click()');
        await waitFor(fromHbw.page, 'document.getElementById("hbw-nav") && document.getElementById("hbw-nav").classList.contains("open")');
        const openSnap = await evaluate(fromHbw.page, SNAPSHOT);
        assert(openSnap.menuExpanded === 'true', 'mobile Menu did not set aria-expanded true');
        assert(openSnap.navOpen && openSnap.navDisplay !== 'none', 'mobile Menu did not open the nav');
        assert(!openSnap.overflowX, `mobile open menu overflow: ${openSnap.scrollWidth} > ${openSnap.innerWidth}`);
        await evaluate(fromHbw.page, 'document.querySelector("header.hbw-top .hbw-menu").click()');
        await waitFor(fromHbw.page, 'document.querySelector("header.hbw-top .hbw-menu").getAttribute("aria-expanded") === "false"');

        await evaluate(fromHbw.page, `(() => {
          const start = document.getElementById('start') || document.getElementById('startSettings');
          if (start) start.click();
          return true;
        })()`);
        await sleep(800);
        const draftSnap = await evaluate(fromHbw.page, SNAPSHOT);
        assert(draftSnap.hasHeader, 'mobile draft lost the How Bout Wow header');
        assert(draftSnap.restartExists, 'mobile draft is missing Restart');
        if (await evaluate(fromHbw.page, 'document.body.classList.contains("phone-draft")')) {
          assert(draftSnap.restartVisible, 'mobile Restart is not visible with the How Bout Wow header');
          const draftUtils = await evaluate(fromHbw.page, `(() => {
            const utils = document.getElementById('hbwDraftUtils');
            const team = document.getElementById('hbwDraftTeam');
            const order = utils && utils.querySelector('.hbw-draftorder');
            const logo = document.querySelector('header.hbw-top .hbw-brand');
            const menu = document.querySelector('header.hbw-top .hbw-menu');
            const speed = document.getElementById('phoneSpeedBtn');
            const pause = document.getElementById('phonePause');
            const undo = document.getElementById('phoneHeaderUndo');
            const restart = document.getElementById('phoneHeaderRestart');
            const box = el => {
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { left: r.left, right: r.right, width: r.width, height: r.height, top: r.top, bottom: r.bottom };
            };
            const overlap = (a, b) => a && b && a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
            const controls = [pause, undo, restart, speed].map(box);
            return {
              utilsVisible: !!(utils && !utils.hidden && utils.getBoundingClientRect().width > 0),
              team: team ? team.textContent : '',
              orderHref: order ? order.getAttribute('href') : '',
              orderTarget: order ? order.getAttribute('target') : '',
              logo: box(logo),
              menu: box(menu),
              teamBox: box(team),
              orderBox: box(order),
              speed: box(speed),
              controls,
              overlapLogo: overlap(box(logo), box(team)) || overlap(box(logo), box(order)),
              overlapMenu: overlap(box(menu), box(team)) || overlap(box(menu), box(order)),
              clipped: [team, order, pause, undo, restart, speed].some(el => {
                if (!el) return true;
                const r = el.getBoundingClientRect();
                return r.width <= 0 || r.height <= 0 || r.right > window.innerWidth + 0.5 || r.left < -0.5;
              }),
            };
          })()`);
          assert(draftUtils.utilsVisible, 'mobile draft did not place DAL and 1-32 on the How Bout Wow menu line');
          assert(draftUtils.orderHref === '/draft-order/' && draftUtils.orderTarget === '_blank', 'mobile draft 1-32 menu-line link is missing');
          assert(!draftUtils.overlapLogo && !draftUtils.overlapMenu, 'mobile draft menu-line utilities overlap the logo or Menu');
          assert(!draftUtils.clipped, 'mobile draft controls or menu-line utilities are clipped: ' + JSON.stringify(draftUtils));
        }
        assert(!draftSnap.overflowX, `mobile draft overflow: ${draftSnap.scrollWidth} > ${draftSnap.innerWidth}`);
      } else {
        assert(!fromSnap.menuVisible, 'desktop Menu button should stay hidden');
      }

      await fromHbw.page.send('Page.navigate', { url: origin + '/' });
      await waitFor(fromHbw.page, '!!document.getElementById("start")');
      await waitForHeaderDecision(fromHbw.page, true);
      const reloadSnap = await evaluate(fromHbw.page, SNAPSHOT);
      assert(reloadSnap.hasHeader && reloadSnap.headerVisible, `${viewport.name} reload of / lost the How Bout Wow header`);
      assert(reloadSnap.flag === '1', `${viewport.name} reload of / lost dc_hbw_nav`);
      assert(!reloadSnap.overflowX, `${viewport.name} reload overflow: ${reloadSnap.scrollWidth} > ${reloadSnap.innerWidth}`);

      await fromHbw.page.send('Page.navigate', { url: origin + '/about/' });
      await waitForHeaderDecision(fromHbw.page, true);
      const aboutSnap = await evaluate(fromHbw.page, SNAPSHOT);
      assert(aboutSnap.hasHeader, `${viewport.name} /about/ lost the How Bout Wow header during the visit`);

      await fromHbw.page.send('Page.navigate', { url: origin + '/?from=direct' });
      await waitFor(fromHbw.page, '!!document.getElementById("start")');
      await waitForHeaderDecision(fromHbw.page, false);
      const cleared = await evaluate(fromHbw.page, SNAPSHOT);
      assert(!cleared.hasHeader, `${viewport.name} from=direct did not clear the How Bout Wow header`);
      assert(cleared.flag !== '1', `${viewport.name} from=direct did not clear dc_hbw_nav`);
      await closePage(launched.debugPort, fromHbw.page, fromHbw.target);
    }

    const referred = await openPage(launched.debugPort, origin + '/', 'https://howboutwow.com/arcade/');
    await setViewport(referred.page, 1280, 800, false);
    await waitFor(referred.page, '!!document.getElementById("start")');
    await waitForHeaderDecision(referred.page, true);
    const refSnap = await evaluate(referred.page, SNAPSHOT);
    assert(refSnap.hasHeader, 'howboutwow.com referrer did not render the How Bout Wow header');
    await closePage(launched.debugPort, referred.page, referred.target);

    console.log('ok    hbw header: direct visits stay unchanged, from=howboutwow and session visits show the header on desktop and 375px mobile');
  } finally {
    launched.chrome.kill('SIGKILL');
    launched.browser.close();
    server.close();
  }
}

main().catch(err => {
  console.error(err && err.stack || err);
  process.exit(1);
});
