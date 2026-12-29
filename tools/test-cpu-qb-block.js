#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const data = JSON.parse(fs.readFileSync(path.join(root, 'data.json'), 'utf8'));

if (html.includes('\u2014')) throw new Error('em dash found in index.html');

assert.strictEqual(data.teams.WAS.params.qb_urgency_2027, 5, 'WAS should stay an established franchise QB club');
assert.strictEqual(data.teams.MIA.params.qb_urgency_2027, 100, 'MIA should stay a QB-need club');
assert.strictEqual(data.teams.ARI.gm, 'Vacant (Monti Ossenfort fired Dec 29, 2026)');
assert.strictEqual(data.teams.ARI.params.qb_urgency_2027, 96);
assert.strictEqual(data.teams.ARI.params.trade_aggressiveness, 49);
assert.strictEqual(data.teams.ARI.params.trade_up_vs_down_bias, 0);
assert.strictEqual(data.teams.ARI.params.bpa_vs_need_bias, 50);

const start = html.indexOf('function isOutOfDraft');
const end = html.indexOf('// Copy variety pools');
if (start < 0 || end < 0 || end <= start) throw new Error('Could not extract CPU pick helpers from index.html');

global.D = data;
global.preDraft = null;
global.__userTeams = [];
global.userTeamsList = () => global.__userTeams.slice();
global.isUserTeam = team => !!team && global.userTeamsList().includes(team);
global.activeTradeState = () => global.state || global.preDraft;
global.ensureVetAssets = st => { if (st && !Array.isArray(st.vetAssets)) st.vetAssets = []; };
global.$ = id => ({ value: id === 'chaos' ? '35' : '50' });
global.state = {
  simAll: true,
  team: 'SIM',
  userTeams: [],
  seed: 20261229,
  taken: new Set(),
  log: [],
  picks: data.picks.map(p => ({ ...p })),
  idx: 0,
  vetAssets: []
};

vm.runInThisContext(html.slice(start, end));
const needStart = html.indexOf('function offerNeedFits');
const needEnd = html.indexOf('function buyerHoldsNearbyEarlierPick');
if (needStart < 0 || needEnd < 0 || needEnd <= needStart) throw new Error('Could not extract offerNeedFits from index.html');
vm.runInThisContext(html.slice(needStart, needEnd));

const simmons = data.prospects.find(p => p.name === 'Austin Simmons');
const mestemaker = data.prospects.find(p => p.name === 'Drew Mestemaker');
assert.ok(simmons && simmons.position === 'QB', 'Austin Simmons missing');
assert.ok(mestemaker && mestemaker.position === 'QB', 'Drew Mestemaker missing');

function resetBoard() {
  state.taken = new Set();
  state.log = [];
}

function cpuChoice(team, pick) {
  resetBoard();
  return cpuPick(pick);
}

const wasR1 = { team: 'WAS', r: 1, o: 15 };
const wasR2 = { team: 'WAS', r: 2, o: 47 };
const miaR1 = { team: 'MIA', r: 1, o: 1 };

assert.strictEqual(cpuFranchiseQbBlocked('WAS', 1), true);
assert.strictEqual(cpuFranchiseQbBlocked('WAS', 2), true);
assert.strictEqual(cpuFranchiseQbBlocked('WAS', 3), false);
assert.strictEqual(cpuFranchiseQbBlocked('MIA', 1), false);
assert.strictEqual(validTradeTarget('WAS', simmons, 1), false);
assert.strictEqual(validTradeTarget('WAS', simmons, 2), false);
assert.strictEqual(validTradeTarget('MIA', mestemaker, 1), true);
assert.strictEqual(offerNeedFits('WAS', 'QB'), false);
assert.strictEqual(offerNeedFits('MIA', 'QB'), true);

const ctxWas = { needMix: 0.5, posCount: {} };
resetBoard();
const wasQbScore = scorePick(wasR1, simmons, 0.35, ctxWas);
const wasBestNonQb = boardOrder().list.find(p => p.position !== 'QB');
const wasNonQbScore = scorePick(wasR1, wasBestNonQb, 0.35, ctxWas);
assert.ok(wasQbScore < wasNonQbScore - 900, 'WAS Round 1 QB score should take the hard franchise block');

resetBoard();
const wasR2QbScore = scorePick(wasR2, simmons, 0.35, ctxWas);
const wasR2NonQbScore = scorePick(wasR2, wasBestNonQb, 0.35, ctxWas);
assert.ok(wasR2QbScore < wasR2NonQbScore - 900, 'WAS Round 2 QB score should take the hard franchise block');

global.__userTeams = ['WAS'];
resetBoard();
const userWasQbScore = scorePick(wasR1, simmons, 0.35, ctxWas);
assert.ok(userWasQbScore > wasQbScore + 900, 'User WAS picks must not take the CPU franchise QB block');
global.__userTeams = [];

for (let i = 0; i < 40; i++) {
  const pick = cpuChoice('WAS', wasR1);
  assert.notStrictEqual(pick.position, 'QB', 'WAS cannot select a QB in Round 1, got ' + pick.name);
}
for (let i = 0; i < 40; i++) {
  const pick = cpuChoice('WAS', wasR2);
  assert.notStrictEqual(pick.position, 'QB', 'WAS cannot select a QB in Round 2, got ' + pick.name);
}

let miaQb = 0;
for (let i = 0; i < 40; i++) {
  const pick = cpuChoice('MIA', miaR1);
  if (pick.position === 'QB') miaQb++;
}
assert.ok(miaQb > 0, 'MIA must still be able to select a QB in Round 1');

const wasOffer = { from: 'WAS', give: 15, targetPos: 'QB', targetName: 'Austin Simmons', needFit: 'QB' };
assert.strictEqual(cpuQbTradeUpMotive('WAS', 15, 1, wasOffer), true);
assert.strictEqual(cpuQbTradeUpMotive('MIA', 1, 1, { from: 'MIA', give: 1, targetPos: 'QB', targetName: 'Drew Mestemaker' }), false);
assert.ok(html.includes("!(o.targetPos==='QB'&&cpuFranchiseQbBlocked(o.from,tradeOfferRound(o)))"), 'Offer copy must skip QB-need phrasing for franchise QB clubs');
assert.ok(html.includes('including 25% QB premium') && html.includes('!cpuFranchiseQbBlocked(target.team,target.r)'), 'Ask-price copy must skip QB premium phrasing for franchise QB clubs');

console.log('test-cpu-qb-block: ok');
console.log('WAS R1 QB score ' + wasQbScore.toFixed(2) + ' vs non-QB ' + wasNonQbScore.toFixed(2));
console.log('MIA R1 QB selections in 40 CPU draws: ' + miaQb);
