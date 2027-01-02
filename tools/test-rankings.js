#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const {
  damp, isOutOfDraft, rankProspects, validateRanks, sampleWeight, loadBoards
} = require('./rankings-lib');

const sources = JSON.parse(fs.readFileSync('data/sources.json', 'utf8'));
const data = JSON.parse(fs.readFileSync('data.json', 'utf8'));
const html = fs.readFileSync('index.html', 'utf8');

assert.strictEqual(sampleWeight(2, 6), 0.25);
assert.ok(Math.abs(damp(82.5, 2, 140, 6) - 125.625) < 1e-9);

const boards = loadBoards(sources);
assert.ok(boards.length >= 12, 'expected the live Tier 1 and Tier 2 boards, got ' + boards.length);
assert.ok(!boards.some(b => b.id === 'br-scouting'), 'empty B/R snapshot must not enter the average');
assert.ok(sources.sources.find(s => s.id === 'tier4-dropped').excluded);
assert.strictEqual(sources.sources.find(s => s.id === 'tankathon-order').tier, 3);
assert.strictEqual(sources.ranking_formula.expected_draft_slot.mddb_consensus_mock, 0.55);
assert.strictEqual(sources.ranking_formula.tier1_weight, 0.65);

const smith = data.prospects.find(p => p.name === 'Jeremiah Smith');
const mestemaker = data.prospects.find(p => p.name === 'Drew Mestemaker');
assert.ok(smith.consensus_rank < mestemaker.consensus_rank, 'talent boards should put Smith ahead of Mestemaker');
assert.strictEqual(smith.consensus_rank, 1);
assert.ok(mestemaker.expected_draft_slot < smith.expected_draft_slot, 'mock-driven slot should still have Mestemaker going first');
assert.ok(smith.big_boards_counted >= 10, 'Smith should be on the live talent boards');

const perry = data.prospects.find(p => p.name === 'Jesse Perry');
assert.ok(perry, 'Jesse Perry missing');
assert.ok(isOutOfDraft(perry), 'Jesse Perry must be marked returning to school');
assert.strictEqual(perry.draft_status, 'Returning to school (announced Dec 24, 2026)');
assert.ok(perry.big_boards_counted >= 2, 'Jesse Perry should now be ranked by live deep boards');
const jkoby = data.prospects.find(p => p.name === "J'Koby Williams");
assert.ok(jkoby && isOutOfDraft(jkoby), "J'Koby Williams must be marked returning to school");
const thompson = data.prospects.find(p => p.name === 'Jalen Thompson' && p.school === 'Arizona State');
assert.ok(thompson && isOutOfDraft(thompson), 'Jalen Thompson must be marked returning to school');
const leavitt = data.prospects.find(p => p.name === 'Sam Leavitt');
assert.ok(leavitt && isOutOfDraft(leavitt), 'Sam Leavitt must be marked entering the transfer portal');
assert.strictEqual(leavitt.draft_status, 'Entering transfer portal (Dec 12, 2026)');
const hayward = data.prospects.find(p => p.name === 'Koron Hayward' && p.school === 'TCU');
assert.ok(hayward && isOutOfDraft(hayward), 'Koron Hayward must be marked entering the transfer portal');
assert.strictEqual(hayward.draft_status, 'Entering transfer portal (Dec 28, 2026)');
const strong = data.prospects.find(p => p.name === 'Ian Strong' && p.school === 'California');
assert.ok(strong && isOutOfDraft(strong), 'Ian Strong must be marked entering the transfer portal');
assert.strictEqual(strong.draft_status, 'Entering transfer portal (Dec 23, 2026)');
const baxter = data.prospects.find(p => p.name === 'C.J. Baxter' && p.school === 'Kentucky');
assert.ok(baxter && isOutOfDraft(baxter), 'C.J. Baxter must be marked returning to school');
assert.strictEqual(baxter.draft_status, 'Returning to school (announced Dec 29, 2026)');

const day3 = data.prospects.filter(p => !isOutOfDraft(p) && p.consensus_rank >= 101 && p.consensus_rank <= 200);
assert.ok(day3.filter(p => p.big_boards_counted >= 3).length >= 60, 'Day 3 ranks 101-200 should be driven by live deep boards');

const excluded = sources.draftable_pool.dec25_excluded;
assert.strictEqual(excluded.length, 42);
for (const name of excluded) {
  const p = data.prospects.find(x => x.name === name);
  assert.ok(p, name + ' should remain in data.json');
  assert.ok(isOutOfDraft(p), name + ' should be marked out of the draft');
}
assert.ok(excluded.includes('Kade Pieper'));
assert.ok(excluded.includes('Zach Lutmer'));
assert.ok(excluded.includes('Jesse Perry'));
assert.ok(excluded.includes("J'Koby Williams"));
assert.ok(excluded.includes('Jalen Thompson'));
assert.ok(excluded.includes('Sam Leavitt'));
assert.ok(excluded.includes('Koron Hayward'));
assert.ok(excluded.includes('Ian Strong'));
assert.ok(excluded.includes('C.J. Baxter'));
assert.ok(excluded.includes('Jett Jefferson'));
assert.ok(excluded.includes('Nyck Harbor'));
assert.ok(excluded.includes('Dylan Wade'));
assert.ok(excluded.includes('Charles Pierre Jr.'));
for (const name of ["Vernon Glover Jr.","Nyziah Hunter","Marcellous Hawkins Jr.","Devin McCuin"]) assert.ok(excluded.includes(name), name + ' must be excluded');
assert.strictEqual(data.prospects.find(p => p.name === 'Kade Pieper').draft_status, 'Returning to school (announced Dec 25, 2026)');
assert.strictEqual(data.prospects.find(p => p.name === 'Zach Lutmer').draft_status, 'Returning to school (announced Dec 25, 2026)');
assert.strictEqual(data.prospects.find(p => p.name === 'Drew Azzopardi').draft_status, 'Declared (Dec 26, 2026)');
const jefferson = data.prospects.find(p => p.name === 'Jett Jefferson');
assert.ok(jefferson && isOutOfDraft(jefferson), 'Jett Jefferson must be marked entering the transfer portal');
assert.strictEqual(jefferson.draft_status, 'Entering transfer portal (Dec 24, 2026)');
const harbor = data.prospects.find(p => p.name === 'Nyck Harbor' && p.school === 'South Carolina');
assert.ok(harbor && isOutOfDraft(harbor), 'Nyck Harbor must be marked entering the transfer portal');
const wade = data.prospects.find(p => p.name === 'Dylan Wade' && p.school === 'UCF');
assert.ok(wade && isOutOfDraft(wade), 'Dylan Wade must be marked entering the transfer portal');
const pierre = data.prospects.find(p => p.name === 'Charles Pierre Jr.' && p.school === 'South Dakota');
assert.ok(pierre && isOutOfDraft(pierre), 'Charles Pierre Jr. must be marked entering the transfer portal');
const duff = data.prospects.find(p => p.name === 'KJ Duff' && p.school === 'Rutgers');
assert.ok(duff && !isOutOfDraft(duff), 'KJ Duff must stay draftable');
assert.strictEqual(duff.draft_status, 'Declared (Jan 1, 2027)');
const raiola = data.prospects.find(p => p.name === 'Dylan Raiola' && p.school === 'Oregon');
assert.ok(raiola && !isOutOfDraft(raiola), 'Dylan Raiola must stay draftable');
assert.match(raiola.draft_status, /Decision pending/);

const anthony = data.prospects.find(p => p.name === 'Anthony Smith' && p.school === 'Minnesota');
assert.ok(anthony && !isOutOfDraft(anthony), 'Minnesota EDGE Anthony Smith must stay draftable');

assert.ok(html.includes('function isOutOfDraft('));
assert.ok(html.includes('filter(p=>!isOutOfDraft(p))'));
assert.ok(html.includes('p.expected_draft_slot'));
assert.ok(!html.includes('function draftPool(){return (D&&D.prospects||[]).slice()}'));

const draftable = data.prospects.filter(p => !isOutOfDraft(p));
assert.strictEqual(draftable.length, data.prospects.length - excluded.length);
assert.deepStrictEqual(validateRanks(data.prospects), []);
assert.strictEqual(draftable.length, 510);
assert.ok(draftable.every(p => p.consensus_rank >= 1 && p.consensus_rank <= 510));
assert.ok(data.prospects.filter(isOutOfDraft).every(p => p.consensus_rank >= 511));
const beebe = data.prospects.find(p => p.name === 'Lee Beebe Jr.');
assert.ok(beebe && isOutOfDraft(beebe), 'Lee Beebe Jr. must be marked returning to school');
assert.strictEqual(beebe.draft_status, 'Returning to school (announced Dec 31, 2026)');
assert.ok(draftable.every(p => p.expected_draft_slot != null));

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
const p8 = data.picks.find(p => p.o === 8);
const p9 = data.picks.find(p => p.o === 9);
const p10 = data.picks.find(p => p.o === 10);
const p31 = data.picks.find(p => p.o === 31);
const p32 = data.picks.find(p => p.o === 32);
const p16 = data.picks.find(p => p.o === 16);
const p17 = data.picks.find(p => p.o === 17);
const p18 = data.picks.find(p => p.o === 18);
const p41 = data.picks.find(p => p.o === 41);
const p120 = data.picks.find(p => p.o === 120);
const p240 = data.picks.find(p => p.o === 240);
const p241 = data.picks.find(p => p.o === 241);
const p242 = data.picks.find(p => p.o === 242);
assert.strictEqual(p4.team, 'NYJ');
assert.strictEqual(p4.orig, 'IND');
assert.strictEqual(p8.team, 'NYJ');
assert.strictEqual(p8.orig, 'DAL');
assert.strictEqual(p9.team, 'NO');
assert.strictEqual(p9.orig, 'NO');
assert.strictEqual(p10.team, 'BAL');
assert.strictEqual(p10.orig, 'BAL');
assert.strictEqual(p16.team, 'CLE');
assert.strictEqual(p16.orig, 'CLE');
assert.strictEqual(p17.team, 'CLE');
assert.strictEqual(p17.orig, 'LAR');
assert.strictEqual(p18.team, 'DAL');
assert.strictEqual(p18.orig, 'GB');
assert.strictEqual(p41.team, 'DAL');
assert.strictEqual(p41.orig, 'DAL');
assert.strictEqual(p120.team, 'DAL');
assert.strictEqual(p120.orig, 'PIT');
assert.strictEqual(p240.team, 'DAL');
assert.strictEqual(p240.orig, 'NE');
assert.strictEqual(p241.team, 'MIA');
assert.strictEqual(p241.orig, 'NYG');
assert.strictEqual(p242.team, 'PIT');
assert.strictEqual(p242.orig, 'PIT');
assert.strictEqual(p31.team, 'SF');
assert.strictEqual(p31.orig, 'SF');
assert.strictEqual(p32.team, 'BUF');
assert.strictEqual(p32.orig, 'BUF');
assert.deepStrictEqual(data.picks.filter(p => p.team === 'DAL').map(p => p.o).sort((a, b) => a - b), [18, 41, 120, 240]);
assert.strictEqual(data.prospects.find(p => p.name === 'Arion Carter').draft_status, 'Expected to declare (Dec 27, 2026)');
assert.strictEqual(data.prospects.find(p => p.name === 'Mike Matthews').draft_status, 'Expected to return to school (Dec 27, 2026)');
assert.ok(!isOutOfDraft(data.prospects.find(p => p.name === 'Mike Matthews')), 'Mike Matthews must stay on the board until an official return announcement');

const clone = JSON.parse(JSON.stringify(data.prospects));
const ranked = rankProspects(clone, sources);
assert.strictEqual(ranked.draftable.length, data.prospects.length - excluded.length);
assert.deepStrictEqual(validateRanks(clone), []);
assert.strictEqual(clone.find(p => p.name === 'Jeremiah Smith').consensus_rank, 1);

console.log('OK rankings tests: 4-tier talent board, mock-driven slots, Day 3 depth, returning-player exclusion, declarations, Tankathon order');
