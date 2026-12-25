#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
  ROOT, readJson, writeJson, isOutOfDraft, loadMddbMap, rankProspects,
  movementLists, validateRanks
} = require('./rankings-lib');

const args = new Set(process.argv.slice(2));
const CHECK = args.has('--check');
const REFRESH_ORDER = args.has('--refresh-order') || args.has('--write-order');

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function applyOrder(data, snapshot) {
  if (!snapshot || !Array.isArray(snapshot.picks) || snapshot.picks.length !== 257) {
    fail('Tankathon snapshot must contain 257 picks');
  }
  const byPick = new Map(snapshot.picks.map(p => [p.o, p]));
  let changed = 0;
  for (const pick of data.picks) {
    const live = byPick.get(pick.o);
    if (!live) fail('Tankathon snapshot missing pick ' + pick.o);
    if (pick.team !== live.team || pick.orig !== live.orig || pick.r !== live.r) changed++;
    pick.team = live.team;
    pick.orig = live.orig;
    pick.r = live.r;
    if (typeof live.comp === 'boolean') pick.comp = live.comp;
  }
  return changed;
}

function updateBoardMeta(data, sources, before, draftable) {
  const { risers, fallers } = movementLists(before, draftable);
  const held = data.prospects.filter(isOutOfDraft).length;
  data.updated = 'Dec 25, 2026';
  data.board_meta = data.board_meta || {};
  data.board_meta.updated_label = 'Dec 25, 2026 (Pre-Combine Recalc)';
  data.board_meta.cycle = 'Pre-Combine Twice-Weekly';
  data.board_meta.headline = 'Dec 25 recalc: live Tankathon order, MDDB consensus anchor, Day 3 sample-size damping, and returning or portal players removed from the draftable pool.';
  data.board_meta.top_risers = risers;
  data.board_meta.top_fallers = fallers;
  data.board_meta.sources_note = 'consensus_rank is rebuilt by tools/recalculate-rankings.js from data/sources.json. NFL Mock Draft Database consensus is the daily market anchor. Stored multi-board and mock averages are damped when the sample is thin. Tankathon is order only. NFL Draft Buzz and PFF are background notes.';
  data.board_meta.methodology_note = 'score = 0.85 * MDDB rank + 0.15 * damped local average when an MDDB rank exists; otherwise the damped local average. Damping: shrunk = (n / (n + 6)) * raw + (1 - n / (n + 6)) * prior. Draftable ranks are contiguous 1..N.';
  data.board_meta.order_note = 'Full 7-round order follows live Tankathon as of Dec 25, 2026 after Week 16 Thursday: MIA 1, LAC 2, TEN 3, PHI 4, NYJ via IND 5, NYJ via DAL 10, DAL via GB 18, PHI via JAX 26, TEN via CHI 30.';
  data.board_meta.pool_note = `${draftable.length} draftable prospects. ${held} returning or transfer-portal players stay in data.json and are excluded from draftPool().`;
  data.board_meta.sources_updated = sources.updated;
}

function updateJsonLd(draftable) {
  const file = path.join(ROOT, 'index.html');
  let html = fs.readFileSync(file, 'utf8');
  const items = draftable.slice(0, 32).map(p => ({
    '@type': 'ListItem',
    position: p.consensus_rank,
    item: {
      '@type': 'Person',
      name: p.name,
      description: `${p.position} from ${p.school}. Consensus rank ${p.consensus_rank}. Projected ${p.projected_range}.`
    }
  }));
  html = html.replace(
    /"description":"Consensus rankings, positions, schools, and projected ranges for 308 NFL Draft prospects, plus team needs and a 257-pick draft order\."/,
    `"description":"Consensus rankings, positions, schools, and projected ranges for ${draftable.length} draftable NFL Draft prospects, plus team needs and a 257-pick draft order."`
  );
  html = html.replace(
    /"@type":"ItemList","@id":"https:\/\/nfldraftcaster.com\/#top32","name":"DraftCaster consensus big board top 32 prospects","itemListOrder":"https:\/\/schema.org\/ItemListOrderAscending","numberOfItems":32,"itemListElement":\[.*?\]/,
    `"@type":"ItemList","@id":"https://nfldraftcaster.com/#top32","name":"DraftCaster consensus big board top 32 prospects","itemListOrder":"https://schema.org/ItemListOrderAscending","numberOfItems":32,"itemListElement":${JSON.stringify(items)}`
  );
  html = html.replace('scout 308 prospects', `scout ${draftable.length} draftable prospects`);
  fs.writeFileSync(file, html);
}

function updateNewsRanks(prospects) {
  const file = path.join(ROOT, 'news/news_hub_feed.json');
  if (!fs.existsSync(file)) return;
  const feed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const byName = new Map(prospects.map(p => [p.name, p]));
  for (const brief of feed.briefs || []) {
    for (const link of brief.prospect_links || []) {
      const p = byName.get(link.name);
      if (!p) continue;
      link.consensus_rank = isOutOfDraft(p) ? null : p.consensus_rank;
      link.on_board = !isOutOfDraft(p);
    }
  }
  fs.writeFileSync(file, JSON.stringify(feed, null, 2) + '\n');
}

function checkOnly(data, sources) {
  const errors = validateRanks(data.prospects);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  if (!/function draftPool\(\)\{return \(D&&D\.prospects\|\|\[\]\)\.filter\(p=>!isOutOfDraft\(p\)\)\}/.test(html)
      && !html.includes('function isOutOfDraft(')) {
    errors.push('index.html draftPool must exclude returning and transfer-portal players');
  }
  if (!html.includes('returning to school') || !html.includes('transfer portal')) {
    errors.push('index.html is missing returning/portal exclusion strings');
  }
  const draftable = data.prospects.filter(p => !isOutOfDraft(p));
  if (draftable.length < 250) errors.push('draftable pool unexpectedly small: ' + draftable.length);
  if (!sources.sources || !sources.ranking_formula) errors.push('data/sources.json is incomplete');
  if (errors.length) {
    for (const e of errors) console.error('CHECK', e);
    process.exit(1);
  }
  console.log(`OK check ${data.prospects.length} tracked, ${draftable.length} draftable, ranks contiguous`);
}

function main() {
  const sources = readJson('data/sources.json');
  const data = readJson('data.json');
  const formula = sources.ranking_formula;
  const mddb = readJson(sources.sources.find(s => s.id === 'mddb-consensus').snapshot);
  const order = readJson(sources.sources.find(s => s.id === 'tankathon-order').snapshot);

  if (CHECK) {
    checkOnly(data, sources);
    return;
  }

  const before = data.prospects.map(p => ({ slug: p.slug, name: p.name, consensus_rank: p.consensus_rank }));
  let orderChanges = 0;
  if (REFRESH_ORDER) orderChanges = applyOrder(data, order);

  const mddbMap = loadMddbMap(mddb);
  const ranked = rankProspects(data.prospects, mddbMap, formula);
  data.prospects.sort((a, b) => a.consensus_rank - b.consensus_rank);
  updateBoardMeta(data, sources, before, ranked.draftable);
  const errors = validateRanks(data.prospects);
  if (errors.length) fail(errors.join('\n'));

  writeJson('data.json', data, false);
  updateJsonLd(ranked.draftable);
  updateNewsRanks(data.prospects);

  const watch = ['Drew Mestemaker', 'Jeremiah Smith', 'CJ Carr', 'Austin Simmons', 'Darian Mensah', 'Jackson Harris', 'Trinidad Chambliss', 'Jesse Perry'];
  console.log(`Wrote ranks for ${ranked.draftable.length} draftable and ${ranked.held.length} held-out prospects.`);
  if (REFRESH_ORDER) console.log(`Draft order picks changed: ${orderChanges}`);
  for (const name of watch) {
    const p = data.prospects.find(x => x.name === name);
    const prev = before.find(x => x.name === name);
    if (p) console.log(`${name}: ${prev ? prev.consensus_rank : '?'} -> ${p.consensus_rank} (MDDB ${p.mddb_consensus_rank || 'n/a'}, score ${p.rank_score})`);
  }
}

main();
