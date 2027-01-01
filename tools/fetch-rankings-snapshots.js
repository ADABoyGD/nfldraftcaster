#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, FETCH_DATE, writeSnapshot, snapshotName, boardSnapshot } = require('./snapshot-io');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CACHE = process.env.RANK_FETCH_CACHE || '/tmp/rank-fetch';

function decode(html) {
  return String(html || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x27;/g, "'");
}

function stripTags(html) {
  return decode(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,text/plain,*/*' },
    redirect: 'follow'
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text, url };
}

function cacheRead(name) {
  const file = path.join(CACHE, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function parseDrafttek(text) {
  const players = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^(\d+),([^,]+),([^,]+),/);
    if (!m) continue;
    const cols = line.split(',');
    players.push({ rank: Number(m[1]), name: m[2], school: m[3], position: cols[5] || null });
  }
  return players;
}

function parsePfn(html) {
  const players = [];
  const re = /\\"name\\":\\"([^\\]+)\\",\\"rank\\":(\d+),\\"position\\":\\"([^\\]*)\\"/g;
  let m;
  while ((m = re.exec(html))) {
    players.push({ rank: Number(m[2]), name: m[1], position: m[3] });
  }
  if (players.length < 100) {
    const names = [...html.matchAll(/aria-label="Show details for ([^"]+)"/g)].map(x => x[1]);
    return names.map((name, i) => ({ rank: i + 1, name }));
  }
  players.sort((a, b) => a.rank - b.rank);
  return players;
}

function parseCbsTable(html) {
  const players = [];
  const seen = new Set();
  for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(x => stripTags(x[1]));
    if (tds.length < 5) continue;
    const rank = Number(tds[0]);
    const name = tds[1];
    const school = tds[2];
    const position = tds[4];
    if (!rank || !name || /^\d+$/.test(name) || !school || /^\d+$/.test(school) || seen.has(rank)) continue;
    seen.add(rank);
    players.push({ rank, name, school, position });
  }
  return players.sort((a, b) => a.rank - b.rank);
}

function parseWalterBoard(html) {
  const players = [];
  const re = /<b>\s*(?:<a[^>]*>)?\s*([^,<]{2,60}?)\s*(?:<\/a>)?\s*,\s*([A-Z0-9\/]{1,8}),\s*([^.<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    players.push({ rank: players.length + 1, name: decode(m[1]).trim(), position: m[2].trim(), school: decode(m[3]).trim() });
  }
  return players.slice(0, 100);
}

function parseScoutingGrade(html) {
  const start = html.indexOf('Complete Ranked Prospect Directory');
  const end = html.indexOf('2027 NFL Draft Big Board: Full Class View');
  const chunk = html.slice(start, end > start ? end : undefined);
  const players = [];
  const re = /<strong[^>]*>([^<]+)<\/strong>\s*<span[^>]*>([^<]+)<\/span>/g;
  let m;
  while ((m = re.exec(chunk))) {
    const [position, school] = m[2].split('·').map(s => s.trim());
    players.push({ rank: players.length + 1, name: decode(m[1]).trim(), position, school });
  }
  return players;
}

function parseHeadingBoard(html) {
  const players = [];
  const seen = new Set();
  const patterns = [
    /<h2[^>]*>\s*(\d+)\.\s*([^<]+)<\/h2>/g,
    /(\d+)\.\s+([^<]+?)<\/strong><\/h2>/g,
    />(\d+)\.\s+([^<]+)<\/a><\/h2>/g
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(html))) {
      const rank = Number(m[1]);
      if (!rank || seen.has(rank)) continue;
      seen.add(rank);
      const label = stripTags(m[2]);
      const parts = label.split(',').map(s => s.trim());
      players.push({ rank, name: parts[0], position: parts[1] || null, school: parts[2] || null });
    }
    if (players.length >= 25) break;
  }
  return players.sort((a, b) => a.rank - b.rank);
}

function parseMarkdownHeadings(md) {
  const players = [];
  for (const line of String(md).split(/\r?\n/)) {
    const m = line.match(/^##\s+(\d+)\.\s+(.+)$/);
    if (!m) continue;
    const parts = m[2].replace(/\*$/, '').split(',').map(s => s.trim());
    players.push({ rank: Number(m[1]), name: parts[0], position: parts[1] || null, school: parts[2] || null });
  }
  return players;
}

function parseWalterMock(html) {
  const players = [];
  const re = /\|\s*(\d+)\.\s*\|\s*\|[^:]+:\s*([^,|<]+)\s*,/g;
  let m;
  const text = html.includes('| 1. |') ? html : html;
  while ((m = re.exec(text))) {
    players.push({ rank: Number(m[1]), name: stripTags(m[2]) });
  }
  if (players.length) return players;
  const alt = [...html.matchAll(/(\d+)\.\s*<\/[^>]+>\s*<\/[^>]+>\s*[^:]{0,80}:\s*(?:<a[^>]*>)?\s*([^,<]+)/g)];
  return alt.map(x => ({ rank: Number(x[1]), name: stripTags(x[2]) }));
}

function parseMddbMarkdown(md) {
  const players = [];
  const lines = String(md).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\d+$/.test(lines[i])) continue;
    const rank = Number(lines[i]);
    const name = lines[i + 1];
    const meta = lines[i + 2] || '';
    if (!name || /^\d+$/.test(name) || name.length > 40) continue;
    const mm = meta.match(/^([A-Z]{1,5})\s+(.+)$/);
    players.push({
      rank,
      name,
      position: mm ? mm[1] : null,
      school: mm ? mm[2] : null
    });
    i += 2;
  }
  const uniq = [];
  const seen = new Set();
  for (const p of players) {
    if (seen.has(p.rank)) continue;
    seen.add(p.rank);
    uniq.push(p);
  }
  return uniq;
}

async function loadLiveOrCache(url, cacheName) {
  try {
    const live = await fetchText(url);
    if (live.ok && live.text && live.text.length > 500 && !/Just a moment|cf-browser-verification|Attention Required/i.test(live.text)) {
      return { text: live.text, status: 'live', http: live.status };
    }
    const cached = cacheRead(cacheName);
    if (cached) return { text: cached, status: 'cached', http: live.status, note: `Live fetch HTTP ${live.status}` };
    return { text: live.text, status: 'unavailable', http: live.status, note: `Live fetch HTTP ${live.status}` };
  } catch (err) {
    const cached = cacheRead(cacheName);
    if (cached) return { text: cached, status: 'cached', note: String(err.message || err) };
    return { text: '', status: 'unavailable', note: String(err.message || err) };
  }
}

function existingSnapshot(id) {
  const dir = path.join(ROOT, 'data', 'snapshots');
  const exact = path.join(dir, snapshotName(id));
  if (fs.existsSync(exact)) return JSON.parse(fs.readFileSync(exact, 'utf8'));
  const previous = fs.readdirSync(dir)
    .filter(name => name.startsWith(id + '-') && name.endsWith('.json'))
    .sort()
    .pop();
  if (!previous) return null;
  return JSON.parse(fs.readFileSync(path.join(dir, previous), 'utf8'));
}

async function main() {
  const log = { fetched: FETCH_DATE, sources: [] };
  const jobs = [];

  async function saveBoard(meta, players, fetchInfo) {
    const snap = boardSnapshot({
      ...meta,
      fetched: FETCH_DATE,
      fetch_status: fetchInfo.status,
      fetch_note: fetchInfo.note || null,
      players
    });
    const file = writeSnapshot(snapshotName(meta.id), snap);
    log.sources.push({
      id: meta.id,
      file,
      fetch_status: fetchInfo.status,
      count: players.length,
      updated: meta.updated,
      note: fetchInfo.note || null
    });
    console.log(`${meta.id}: ${fetchInfo.status} ${players.length} players`);
  }

  // Live free boards
  {
    const info = await loadLiveOrCache('https://www.drafttek.com/2027-NFL-Draft-Big-Board/BigBoard2027.txt', 'drafttek.txt');
    await saveBoard({
      id: 'drafttek',
      name: 'Drafttek 2027 big board',
      url: 'https://www.drafttek.com/2027-NFL-Draft-Big-Board/BigBoard2027.txt',
      updated: '2026-12-23',
      coverage: 'Top 668'
    }, parseDrafttek(info.text), info);
  }
  {
    const info = await loadLiveOrCache('https://www.profootballnetwork.com/nfl-draft-hq/big-board', 'pfn.html');
    await saveBoard({
      id: 'pfn-board',
      name: 'PFN 2027 big board, Cummings and Infante',
      url: 'https://www.profootballnetwork.com/nfl-draft-hq/big-board',
      updated: '2026-12-27',
      coverage: 'Top 385'
    }, parsePfn(info.text), info);
  }
  {
    const info = await loadLiveOrCache('https://www.cbssports.com/nfl/draft/prospect-rankings/', 'cbs.html');
    await saveBoard({
      id: 'cbs-renner',
      name: 'CBS / Mike Renner 2027 prospect rankings',
      url: 'https://www.cbssports.com/nfl/draft/prospect-rankings/',
      updated: '2026-12-09',
      coverage: 'Top 200'
    }, parseCbsTable(info.text), info);
  }
  {
    const info = await loadLiveOrCache('https://walterfootball.com/nfldraftbigboard2027.php', 'walter.html');
    await saveBoard({
      id: 'walterfootball',
      name: 'WalterFootball / Charlie Campbell 2027 big board',
      url: 'https://walterfootball.com/nfldraftbigboard2027.php',
      updated: '2026-12-23',
      coverage: 'Top 100'
    }, parseWalterBoard(info.text), info);
  }
  {
    const info = await loadLiveOrCache('https://scoutinggrade.com/2027-nfl-draft-big-board', 'sg.html');
    await saveBoard({
      id: 'scouting-grade',
      name: 'Scouting Grade 2027 big board',
      url: 'https://scoutinggrade.com/2027-nfl-draft-big-board',
      updated: '2026-12-23',
      coverage: 'Top 288'
    }, parseScoutingGrade(info.text), info);
  }
  {
    const info = await loadLiveOrCache('https://www.foxsports.com/stories/nfl/2027-nfl-draft-big-board-2-0-major-shakeup-among-top-qbs-ahead-bowl-season', 'fox.html');
    await saveBoard({
      id: 'fox-rang',
      name: 'Fox Sports / Rob Rang 2027 big board',
      url: 'https://www.foxsports.com/stories/nfl/2027-nfl-draft-big-board-2-0-major-shakeup-among-top-qbs-ahead-bowl-season',
      updated: '2026-12-17',
      coverage: 'Top 50'
    }, parseHeadingBoard(info.text), info);
  }
  {
    const info = await loadLiveOrCache('https://sports.yahoo.com/nfl/article/2027-nfl-draft-top-50-big-board-features-6-qbs-including-a-pair-in-the-top-10-050911091.html', 'yahoo.html');
    let players = parseHeadingBoard(info.text);
    if (players.length < 40) {
      const md = cacheRead('md/yahoo.md');
      if (md) players = parseMarkdownHeadings(md);
    }
    await saveBoard({
      id: 'yahoo-edholm',
      name: 'Yahoo / Eric Edholm 2027 big board',
      url: 'https://sports.yahoo.com/nfl/article/2027-nfl-draft-top-50-big-board-features-6-qbs-including-a-pair-in-the-top-10-050911091.html',
      updated: '2026-12-18',
      coverage: 'Top 50'
    }, players, info);
  }
  {
    const info = await loadLiveOrCache('https://www.si.com/nfl/2027-nfl-draft-top-50-prospects-after-college-football-regular-season', 'si.html');
    let players = parseHeadingBoard(info.text);
    const md = cacheRead('md/si.md');
    if (players.length < 45 && md) {
      players = parseMarkdownHeadings(md);
      info.status = players.length >= 45 ? (info.status === 'live' ? 'live' : 'cached') : info.status;
      info.note = (info.note ? info.note + '; ' : '') + 'Filled missing SI ranks from the Dec 25 readable article capture.';
    }
    await saveBoard({
      id: 'si-manzano',
      name: 'SI / Gilbert Manzano 2027 big board',
      url: 'https://www.si.com/nfl/2027-nfl-draft-top-50-prospects-after-college-football-regular-season',
      updated: '2026-12-08',
      coverage: 'Top 50'
    }, players, info);
  }

  // ESPN and MDDB often block plain curl. Prefer a readable capture, else keep the dated snapshot.
  async function saveMarkdownBoard(meta, cacheMd, fallbackId) {
    const md = cacheRead(cacheMd);
    if (md) {
      const players = parseMarkdownHeadings(md);
      if (players.length) {
        await saveBoard(meta, players, { status: 'live', note: 'Readable article capture on Dec 27, 2026. Direct curl from this VM was blocked or empty.' });
        return;
      }
    }
    const prev = existingSnapshot(fallbackId || meta.id);
    if (prev) {
      log.sources.push({ id: meta.id, file: snapshotName(meta.id), fetch_status: 'cached', count: (prev.players || []).length, note: 'Kept previous snapshot' });
      return;
    }
    log.sources.push({ id: meta.id, fetch_status: 'unavailable', count: 0, note: 'No live parse and no snapshot' });
    console.log(`${meta.id}: unavailable`);
  }

  await saveMarkdownBoard({
    id: 'espn-reid',
    name: 'ESPN / Jordan Reid 2027 top 50',
    url: 'https://www.espn.com/nfl/draft2027/story/_/id/50068479/2027-nfl-draft-rankings-jordan-reid-top-prospects-players-positions',
    updated: '2026-12-23',
    coverage: 'Top 50'
  }, 'md/reid.md');

  await saveMarkdownBoard({
    id: 'espn-kiper',
    name: 'ESPN / Mel Kiper 2027 top 25',
    url: 'https://www.espn.com/nfl/draft2027/story/_/id/50182998/2027-nfl-draft-rankings-kiper-big-board-top-prospects',
    updated: '2026-12-04',
    coverage: 'Top 25'
  }, 'md/kiper.md');

  // Brugler Athletic page is paywalled. MDDB mirror is the public ranking capture.
  {
    const prev = existingSnapshot('brugler');
    if (!prev) {
      log.sources.push({
        id: 'brugler',
        fetch_status: 'unavailable',
        count: 0,
        note: 'Athletic page returned 403. MDDB mirror capture was not stored yet.'
      });
    }
  }

  fs.writeFileSync(path.join(ROOT, 'data', 'snapshots', `fetch-log-${FETCH_DATE}.json`), JSON.stringify(log, null, 2) + '\n');
  console.log('Wrote fetch log');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
