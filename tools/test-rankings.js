#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const {
  damp, isOutOfDraft, loadMddbMap, rankProspects, validateRanks, sampleWeight
} = require('./rankings-lib');

const sources = JSON.parse(fs.readFileSync('data/sources.json', 'utf8'));
const formula = sources.ranking_formula;
const data = JSON.parse(fs.readFileSync('data.json', 'utf8'));
const html = fs.readFileSync('index.html', 'utf8');

assert.strictEqual(sampleWeight(2, 6), 0.25);
assert.ok(Math.abs(damp(82.5, 2, 140, 6) - 125.625) < 1e-9);

const perry = data.prospects.find(p => p.name === 'Jesse Perry');
assert.ok(perry, 'Jesse Perry missing');
assert.ok(perry.avg_big_board > 70 && perry.avg_big_board < 95, 'Jesse Perry raw board average should still show the thin-sample input');
assert.ok(perry.consensus_rank > 100, 'Jesse Perry must not keep a Day 2 rank from 2 boards');

const mestemaker = data.prospects.find(p => p.name === 'Drew Mestemaker');
const smith = data.prospects.find(p => p.name === 'Jeremiah Smith');
assert.ok(mestemaker.consensus_rank < smith.consensus_rank, 'MDDB anchor should put Mestemaker ahead of Smith on Dec 25');
assert.ok(mestemaker.consensus_rank <= 3, 'Mestemaker should sit at the top of the rebuilt board');

for (const name of ['CJ Carr', 'Austin Simmons', 'Darian Mensah', 'Jackson Harris']) {
  const p = data.prospects.find(x => x.name === name);
  assert.ok(p.consensus_rank <= 25, name + ' should move up toward the Dec 25 consensus, got ' + p.consensus_rank);
}

const excluded = sources.draftable_pool.dec25_excluded;
assert.strictEqual(excluded.length, 12);
for (const name of excluded) {
  const p = data.prospects.find(x => x.name === name);
  assert.ok(p, name + ' should remain in data.json');
  assert.ok(isOutOfDraft(p), name + ' should be marked out of the draft');
}

const anthony = data.prospects.find(p => p.name === 'Anthony Smith' && p.school === 'Minnesota');
assert.ok(anthony && !isOutOfDraft(anthony), 'Minnesota EDGE Anthony Smith must stay draftable');

assert.ok(html.includes('function isOutOfDraft('));
assert.ok(html.includes('filter(p=>!isOutOfDraft(p))'));
assert.ok(!html.includes('function draftPool(){return (D&&D.prospects||[]).slice()}'));

const draftable = data.prospects.filter(p => !isOutOfDraft(p));
assert.strictEqual(draftable.length, data.prospects.length - excluded.length);
assert.deepStrictEqual(validateRanks(data.prospects), []);
assert.ok(draftable.every(p => p.consensus_rank >= 1 && p.consensus_rank <= 296));
assert.ok(data.prospects.filter(isOutOfDraft).every(p => p.consensus_rank >= 297));

const cheeks = data.prospects.find(p => p.name === 'Sebastian Cheeks');
const olano = data.prospects.find(p => p.name === 'David Olano');
const white = data.prospects.find(p => p.name === 'Tyler White');
assert.match(cheeks.draft_status, /Declared \(Dec 23, 2026\)/);
assert.match(olano.draft_status, /Declared \(Dec 8, 2026\)/);
assert.match(white.draft_status, /Declared \(Dec 15, 2026\)/);

const brown = data.prospects.find(p => p.name === 'Isaac Brown');
assert.match(brown.note, /ACL surgery Dec 19, 2026/);
assert.match(brown.note, /6 to 8 month/);

assert.ok(!data.prospects.some(p => p.draft_status === 'No declaration logged' || p.draft_status === 'Not declared as of Dec 19'));

const p4 = data.picks.find(p => p.o === 4);
const p10 = data.picks.find(p => p.o === 10);
assert.strictEqual(p4.team, 'PHI');
assert.strictEqual(p10.team, 'NYJ');
assert.strictEqual(p10.orig, 'DAL');

const clone = JSON.parse(JSON.stringify(data.prospects));
const mddb = JSON.parse(fs.readFileSync(sources.sources.find(s => s.id === 'mddb-consensus').snapshot, 'utf8'));
const ranked = rankProspects(clone, loadMddbMap(mddb), formula);
assert.strictEqual(ranked.draftable.length, data.prospects.length - excluded.length);
assert.deepStrictEqual(validateRanks(clone), []);

console.log('OK rankings tests: damping, MDDB anchor, returning-player exclusion, declarations, Tankathon order');
