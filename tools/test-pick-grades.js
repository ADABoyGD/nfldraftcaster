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

const start = html.indexOf('function expectedSlot');
const end = html.indexOf('const NEED_MAP');
if (start < 0 || end < 0 || end <= start) throw new Error('Could not extract pick grade helpers from index.html');

global.D = data;
vm.runInThisContext(html.slice(start, end));

function gradeOf(score) {
  return pickLetterGrade(score);
}

const smith = data.prospects.find(p => p.name === 'Jeremiah Smith');
assert.ok(smith, 'Jeremiah Smith missing from data.json');
assert.strictEqual(smith.consensus_rank, 1);
assert.ok(Math.abs(smith.expected_draft_slot - 1.9) < 0.05, 'Smith expected slot should stay near 1.9');

const tenWr = (data.teams.TEN.needs || []).find(n => n.pos === 'WR');
assert.ok(tenWr && tenWr.tier === 'Critical', 'TEN should have a Critical WR need');

const smithScore = pickScore(2, smith, tenWr.w, { bpa: 1, needTier: tenWr.tier, team: 'TEN' });
const smithGrade = gradeOf(smithScore);
assert.ok(smithGrade === 'A' || smithGrade === 'A+', 'Smith at No. 2 to TEN should grade A or A+, got ' + smithGrade + ' (' + smithScore.toFixed(2) + ')');

const smallReachPlayer = { name: 'Small Reach', position: 'WR', consensus_rank: 12, expected_draft_slot: 12 };
const onSlotScore = pickScore(12, smallReachPlayer, 0, { bpa: 8, needTier: '' });
const smallReachScore = pickScore(10, smallReachPlayer, 0, { bpa: 8, needTier: '' });
const smallReachCost = onSlotScore - smallReachScore;
assert.ok(smallReachScore < onSlotScore, 'A small reach should lose value versus an on-slot pick');
assert.ok(smallReachCost >= 2 && smallReachCost <= 3.2, 'Pick 10 on a player expected at 12 should cost about 2-3 points, lost ' + smallReachCost.toFixed(2));
const smallReachBoosted = pickScore(10, smallReachPlayer, 92, { bpa: 1, needTier: 'Critical' });
const smallReachBoostedGrade = gradeOf(smallReachBoosted);
assert.ok(['A+', 'A', 'A-', 'B+'].includes(smallReachBoostedGrade), 'A small reach with need and BPA bonuses should stay A/B+, got ' + smallReachBoostedGrade + ' (' + smallReachBoosted.toFixed(2) + ')');

const midReachPlayer = { name: 'Mid Reach', position: 'WR', consensus_rank: 20, expected_draft_slot: 20 };
const midReachOnSlot = pickScore(20, midReachPlayer, 0, { bpa: 8, needTier: '' });
const midReachScore = pickScore(10, midReachPlayer, 0, { bpa: 8, needTier: '' });
const midReachCost = midReachOnSlot - midReachScore;
assert.ok(midReachCost >= 16 && midReachCost <= 18.5, 'Pick 10 on a player expected at 20 should cost about 17 points, lost ' + midReachCost.toFixed(2));

const reachPlayer = { name: 'Reach Test', position: 'WR', consensus_rank: 18, expected_draft_slot: 15 };
const reachScore = pickScore(4, reachPlayer, 0, { bpa: 8, needTier: '' });
const reachGrade = gradeOf(reachScore);
assert.ok(['D+', 'D', 'F'].includes(reachGrade), 'Pick 4 on a player expected at 15 should crater into D/F, got ' + reachGrade + ' (' + reachScore.toFixed(2) + ')');

const massiveReachPlayer = { name: 'Massive Reach', position: 'WR', consensus_rank: 80, expected_draft_slot: 120 };
const massiveReachScore = pickScore(20, massiveReachPlayer, 0, { bpa: 8, needTier: '' });
const massiveReachGrade = gradeOf(massiveReachScore);
assert.ok(['D', 'F'].includes(massiveReachGrade), 'Pick 20 on a player expected at 120 should crater into D/F, got ' + massiveReachGrade + ' (' + massiveReachScore.toFixed(2) + ')');

const tinySteal = pickScore(13, smallReachPlayer, 0, { bpa: 8, needTier: '' });
assert.ok(tinySteal > onSlotScore, 'Any pick after expected slot should earn a relative bonus');

const lateSmallReachPlayer = { name: 'Late Small Reach', position: 'WR', consensus_rank: 132, expected_draft_slot: 132 };
const lateOnSlotScore = pickScore(132, lateSmallReachPlayer, 0, { bpa: 8, needTier: '' });
const lateSmallReachScore = pickScore(120, lateSmallReachPlayer, 0, { bpa: 8, needTier: '' });
const lateSmallReachCost = lateOnSlotScore - lateSmallReachScore;
assert.ok(lateSmallReachCost >= 0.8 && lateSmallReachCost <= 1.5, 'Pick 120 on a player expected at 132 should cost only about 1 point, lost ' + lateSmallReachCost.toFixed(2));

const earlyBigReachPlayer = { name: 'Early Big Reach', position: 'WR', consensus_rank: 17, expected_draft_slot: 17 };
const earlyBigReachOnSlot = pickScore(17, earlyBigReachPlayer, 0, { bpa: 8, needTier: '' });
const earlyBigReachScore = pickScore(5, earlyBigReachPlayer, 0, { bpa: 8, needTier: '' });
const earlyBigReachCost = earlyBigReachOnSlot - earlyBigReachScore;
const earlyBigReachGrade = gradeOf(earlyBigReachScore);
assert.ok(earlyBigReachCost >= 43 && earlyBigReachCost <= 47, 'Pick 5 on a player expected at 17 should cost about 45 points, lost ' + earlyBigReachCost.toFixed(2));
assert.ok(['D+', 'D', 'F'].includes(earlyBigReachGrade), 'Pick 5 on a player expected at 17 should land in D/F range before bonuses, got ' + earlyBigReachGrade + ' (' + earlyBigReachScore.toFixed(2) + ')');

assert.ok(html.includes('Math.log(pick/exp)'), 'Value term must stay ratio-based on ln(pick/expectedSlot)');

const stealPlayer = { name: 'Steal Test', position: 'WR', consensus_rank: 70, expected_draft_slot: 60 };
const stealScore = pickScore(100, stealPlayer, 0, { bpa: 6, needTier: '' });
const stealGrade = gradeOf(stealScore);
assert.ok(['A+', 'A', 'A-'].includes(stealGrade), 'Pick 100 on a player expected at 60 should land in A range, got ' + stealGrade + ' (' + stealScore.toFixed(2) + ')');

const kicker = { name: 'Test K', position: 'K', consensus_rank: 180, expected_draft_slot: 48 };
const kickerScore = pickScore(40, kicker, 0, { bpa: 20, needTier: '' });
const sameSlotSkill = pickScore(40, { name: 'Skill', position: 'WR', consensus_rank: 180, expected_draft_slot: 48 }, 0, { bpa: 20, needTier: '' });
assert.ok(kickerScore <= sameSlotSkill - 15.5, 'A Round 2 kicker should keep the early K/P penalty: K ' + kickerScore.toFixed(2) + ' vs skill ' + sameSlotSkill.toFixed(2));
assert.ok(kickerScore < 70, 'A Round 2 kicker should not grade as a strong pick: ' + kickerScore.toFixed(2));

const top3Neutral = pickScore(3, { position: 'CB', expected_draft_slot: 3, consensus_rank: 3 }, 0, { bpa: 4, needTier: '' });
assert.ok(Math.abs(top3Neutral - (82 + (posValue('CB') - 1) * 8)) < 0.05, 'A top-3 pick on a top-3 player should be value-neutral');

assert.ok(html.includes('function haulPickScore'), 'Overall grades should use the stored new pick scores');
assert.ok(html.includes('boardPlaceAtPick'), 'Best available rank should be captured at pick time');

console.log('pick grade examples');
console.log('Smith No. 2 TEN Critical WR best available: ' + smithScore.toFixed(2) + ' ' + smithGrade);
console.log('Small reach pick 10 expected 12: ' + smallReachScore.toFixed(2) + ' ' + gradeOf(smallReachScore) + ' (cost ' + smallReachCost.toFixed(2) + ', boosted ' + smallReachBoosted.toFixed(2) + ' ' + smallReachBoostedGrade + ')');
console.log('Mid reach pick 10 expected 20: ' + midReachScore.toFixed(2) + ' ' + gradeOf(midReachScore) + ' (cost ' + midReachCost.toFixed(2) + ')');
console.log('Reach pick 4 expected 15: ' + reachScore.toFixed(2) + ' ' + reachGrade);
console.log('Massive reach pick 20 expected 120: ' + massiveReachScore.toFixed(2) + ' ' + massiveReachGrade);
console.log('Late small reach pick 120 expected 132: ' + lateSmallReachScore.toFixed(2) + ' ' + gradeOf(lateSmallReachScore) + ' (cost ' + lateSmallReachCost.toFixed(2) + ')');
console.log('Early big reach pick 5 expected 17: ' + earlyBigReachScore.toFixed(2) + ' ' + earlyBigReachGrade + ' (cost ' + earlyBigReachCost.toFixed(2) + ')');
console.log('Steal pick 100 expected 60: ' + stealScore.toFixed(2) + ' ' + stealGrade);
console.log('Kicker Round 2 pick 40: ' + kickerScore.toFixed(2) + ' ' + gradeOf(kickerScore));
console.log('test-pick-grades: ok');
