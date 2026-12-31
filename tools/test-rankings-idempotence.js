#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const {
  isOutOfDraft, rankProspects, validateRanks, loadRankPriors, fallbackPrior
} = require('./rankings-lib');

const sources = JSON.parse(fs.readFileSync('data/sources.json', 'utf8'));
const data = JSON.parse(fs.readFileSync('data.json', 'utf8'));
const priors = loadRankPriors();

assert.ok(priors.size >= data.prospects.length, 'rank-priors.json should anchor every tracked prospect');
assert.ok(fs.existsSync('data/rank-priors.json'), 'frozen fallback priors file is required');

function snapshot(prospects) {
  return prospects.map(p => ({
    slug: p.slug,
    name: p.name,
    consensus_rank: p.consensus_rank,
    expected_draft_slot: p.expected_draft_slot
  }));
}

function cloneProspects() {
  return JSON.parse(JSON.stringify(data.prospects));
}

const first = cloneProspects();
rankProspects(first, sources, priors);
assert.deepStrictEqual(validateRanks(first), []);

const second = JSON.parse(JSON.stringify(first));
rankProspects(second, sources, priors);
assert.deepStrictEqual(validateRanks(second), []);

const firstSnap = snapshot(first).sort((a, b) => a.slug.localeCompare(b.slug));
const secondSnap = snapshot(second).sort((a, b) => a.slug.localeCompare(b.slug));
assert.deepStrictEqual(secondSnap, firstSnap, 'running recalc twice on the same inputs must keep consensus_rank and expected_draft_slot');

const before = new Map(data.prospects.map(p => [p.slug, p]));
let moved = 0;
let maxDelta = 0;
for (const p of first.filter(row => !isOutOfDraft(row))) {
  const prev = before.get(p.slug);
  const delta = Math.abs(p.consensus_rank - prev.consensus_rank);
  if (delta) moved += 1;
  if (delta > maxDelta) maxDelta = delta;
}
assert.ok(maxDelta <= 1, 'first recalc after the prior freeze should stay within 1 spot of the live draftable board, max delta ' + maxDelta);
assert.ok(moved <= 4, 'first recalc after the prior freeze should not reshuffle the live draftable board, moved ' + moved);

const kelley = first.find(p => p.name === 'Kelley Jones');
assert.strictEqual(kelley.consensus_rank, 25, 'Kelley Jones rank 25 after the Dec 31 refresh must stay stable on unchanged inputs');

const excluded = cloneProspects();
rankProspects(excluded, sources, priors);
const target = excluded.filter(p => !isOutOfDraft(p)).sort((a, b) => a.consensus_rank - b.consensus_rank)
  .find(p => p.consensus_rank >= 400);
assert.ok(target, 'need a late-board draftable player to test exclusion');
const beforeOrder = excluded.filter(p => !isOutOfDraft(p) && p.slug !== target.slug)
  .sort((a, b) => a.consensus_rank - b.consensus_rank)
  .map(p => p.slug);
target.draft_status = 'Returning to school (announced Dec 30, 2026)';
rankProspects(excluded, sources, priors);
const afterOrder = excluded.filter(p => !isOutOfDraft(p))
  .sort((a, b) => a.consensus_rank - b.consensus_rank)
  .map(p => p.slug);
assert.deepStrictEqual(afterOrder, beforeOrder, 'excluding one player should only close the gap');

const orphan = {
  slug: 'idempotence-orphan-prospect',
  name: 'Idempotence Orphan Prospect',
  consensus_rank: 250
};
assert.strictEqual(fallbackPrior(orphan, priors), 250);
assert.strictEqual(fallbackPrior({ name: 'No Rank Yet' }, priors), 250);
assert.strictEqual(fallbackPrior({ name: 'Has Rank', consensus_rank: 188 }, new Map()), 188);

const noAnchor = cloneProspects();
const sample = noAnchor.find(p => p.name === 'Caden Veltkamp');
const emptyPriors = new Map(priors);
emptyPriors.delete(sample.slug);
rankProspects(noAnchor, sources, emptyPriors);
assert.ok(noAnchor.find(p => p.slug === sample.slug).consensus_rank >= 1, 'players with no stored anchor must still rank');

console.log('OK rankings idempotence: frozen fallback priors, stable reruns, exclusion closes the gap only');
