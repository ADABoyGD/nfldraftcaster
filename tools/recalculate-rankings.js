#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
  ROOT, readJson, writeJson, isOutOfDraft, rankProspects,
  movementLists, validateRanks, loadBoards, loadRankPriors,
  captureMissingPriors, writeRankPriors
} = require('./rankings-lib');
const { applyOrderOverrides } = require('./order-overrides');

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
  applyOrderOverrides(data.picks);
  return changed;
}

function updateBoardMeta(data, sources, before, draftable) {
  const { risers, fallers } = movementLists(before, draftable);
  const held = data.prospects.filter(isOutOfDraft).length;
  data.updated = 'Dec 31, 2026';
  data.board_meta = data.board_meta || {};
  data.board_meta.updated_label = 'Dec 31, 2026 (4-Tier Recalc)';
  data.board_meta.cycle = 'Pre-Combine Twice-Weekly';
  data.board_meta.headline = 'Dec 31 evening update: Kingston Lopa and Jyaire Hill declare for the 2027 NFL Draft, Amare Thomas and Matthew Fobbs-White plan portal moves, and Sahir West records three sacks in the Sun Bowl. consensus_rank stays the 4-tier talent board and expected_draft_slot stays mock-driven.';
  data.board_meta.top_risers = risers;
  data.board_meta.top_fallers = fallers;
  data.board_meta.sources_note = 'consensus_rank is rebuilt by tools/recalculate-rankings.js from data/sources.json. Tier 1 and Tier 2 talent boards set the board. expected_draft_slot is computed separately from the MDDB consensus mock, MDDB consensus board, and latest Tier 1 and Tier 2 analyst mocks. Tankathon is order only. Tier 3 sources are single-job only. Tier 4 sources stay dropped.';
  data.board_meta.methodology_note = 'consensus_rank = weighted average of available Tier 1 and Tier 2 boards, re-normalized over the boards that rank each player, then thin-sample damping: shrunk = (n / (n + 6)) * raw + (1 - n / (n + 6)) * prior. expected_draft_slot = 55% MDDB consensus mock + 20% MDDB consensus board + 25% latest Tier 1 and Tier 2 analyst mocks, re-normalized over the slot inputs that exist for each player. Draftable ranks are contiguous 1..N.';
  data.board_meta.order_note = 'Full 7-round order follows live Tankathon as of Dec 30, 2026: MIA 1, TEN 2, LAC 3, NYJ via IND 4, PHI 5, ARI 6, ATL 7, NYJ via DAL 8, NO 9, BAL 10, TB 12, CLE 16, CLE via LAR 17, DAL via GB 18, NYG 20, PIT 21, CAR 22, PHI via JAX 27, DET 28, TEN via CHI 30, SF 31, BUF 32. Dallas also holds Round 7 No. 240 via NE from the Aug. 30, 2026 Nathan Thomas trade, which Tankathon still lists as HOU.';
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
    /"description":"Consensus rankings, positions, schools, and projected ranges for \d+ draftable NFL Draft prospects, plus team needs and a 257-pick draft order\."/,
    `"description":"Consensus rankings, positions, schools, and projected ranges for ${draftable.length} draftable NFL Draft prospects, plus team needs and a 257-pick draft order."`
  );
  html = html.replace(
    /"@type":"ItemList","@id":"https:\/\/nfldraftcaster.com\/#top32","name":"DraftCaster consensus big board top 32 prospects","itemListOrder":"https:\/\/schema.org\/ItemListOrderAscending","numberOfItems":32,"itemListElement":\[.*?\]/,
    `"@type":"ItemList","@id":"https://nfldraftcaster.com/#top32","name":"DraftCaster consensus big board top 32 prospects","itemListOrder":"https://schema.org/ItemListOrderAscending","numberOfItems":32,"itemListElement":${JSON.stringify(items)}`
  );
  html = html.replace(/scout \d+ draftable prospects/, `scout ${draftable.length} draftable prospects`);
  fs.writeFileSync(file, html);
}

function updateNewsRanks(prospects) {
  const file = path.join(ROOT, 'news/news_hub_feed.json');
  if (!fs.existsSync(file)) return;
  const feed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const byName = new Map(prospects.map(p => [p.name, p]));
  for (const brief of [...(feed.briefs || []), ...(feed.blogs || [])]) {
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
  if (!html.includes('p.expected_draft_slot')) {
    errors.push('index.html expectedSlot must use the stored mock-driven expected_draft_slot');
  }
  const draftable = data.prospects.filter(p => !isOutOfDraft(p));
  if (draftable.length < 250) errors.push('draftable pool unexpectedly small: ' + draftable.length);
  if (!sources.sources || !sources.ranking_formula) errors.push('data/sources.json is incomplete');
  const boards = loadBoards(sources);
  if (boards.length < 8) errors.push('too few live talent boards loaded: ' + boards.length);
  const tier4 = (sources.sources || []).find(s => s.id === 'tier4-dropped');
  if (!tier4 || !tier4.excluded) errors.push('Tier 4 dropped sources must stay excluded');
  if (errors.length) {
    for (const e of errors) console.error('CHECK', e);
    process.exit(1);
  }
  console.log(`OK check ${data.prospects.length} tracked, ${draftable.length} draftable, ${boards.length} talent boards, ranks contiguous`);
}

function main() {
  const sources = readJson('data/sources.json');
  const data = readJson('data.json');
  const order = readJson(sources.sources.find(s => s.id === 'tankathon-order').snapshot);

  if (CHECK) {
    checkOnly(data, sources);
    return;
  }

  const before = data.prospects.map(p => ({
    slug: p.slug,
    name: p.name,
    consensus_rank: p.consensus_rank,
    expected_draft_slot: p.expected_draft_slot
  }));
  let orderChanges = 0;
  if (REFRESH_ORDER) orderChanges = applyOrder(data, order);

  const priors = loadRankPriors();
  const addedPriors = captureMissingPriors(data.prospects, sources, priors);
  const ranked = rankProspects(data.prospects, sources, priors);
  if (addedPriors) writeRankPriors(priors);
  data.prospects.sort((a, b) => a.consensus_rank - b.consensus_rank);
  updateBoardMeta(data, sources, before, ranked.draftable);
  const errors = validateRanks(data.prospects);
  if (errors.length) fail(errors.join('\n'));

  writeJson('data.json', data, false);
  updateJsonLd(ranked.draftable);
  updateNewsRanks(data.prospects);

  const watch = ['Jeremiah Smith', 'Drew Mestemaker', 'Colin Simmons', 'Leonard Moore', 'CJ Carr', 'Austin Simmons', 'Darian Mensah', 'Jackson Harris', 'Trinidad Chambliss', 'Jesse Perry'];
  console.log(`Wrote ranks for ${ranked.draftable.length} draftable and ${ranked.held.length} held-out prospects from ${ranked.boards.length} talent boards.`);
  if (REFRESH_ORDER) console.log(`Draft order picks changed: ${orderChanges}`);
  for (const name of watch) {
    const p = data.prospects.find(x => x.name === name);
    const prev = before.find(x => x.name === name);
    if (p) console.log(`${name}: rank ${prev ? prev.consensus_rank : '?'} -> ${p.consensus_rank}, slot ${prev ? prev.expected_draft_slot : '?'} -> ${p.expected_draft_slot} (boards ${p.big_boards_counted}/${p.big_boards_total}, MDDB ${p.mddb_consensus_rank || 'n/a'}, score ${p.rank_score})`);
  }
}

main();
