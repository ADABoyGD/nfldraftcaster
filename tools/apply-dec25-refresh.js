#!/usr/bin/env node
'use strict';

// One-shot Dec 25, 2026 status, injury, and order cleanup. Ranking is applied by recalculate-rankings.js.
const { readJson, writeJson } = require('./rankings-lib');

const RETURNING = {
  'Quincy Rhodes Jr.': {
    draft_status: 'Returning to school (announced Dec 15, 2026)',
    note: 'Posted Dec 15, 2026 that he will be in college another year. Dec 25 tracker still lists him as returning. Not in the 2027 draftable pool.',
    latest_buzz: 'Returning to college football in 2027 after the Dec 15 post. Destination still open.',
    buzz_date: '2026-12-25',
    source: 'Quincy Rhodes Jr. post Dec 15, 2026; SI All-Arkansas Dec 15, 2026; Draftanomics declarations tracker'
  },
  'Mario Craver': {
    draft_status: 'Entering transfer portal (Dec 22, 2026)',
    note: 'Entering the transfer portal after his third season. Not a 2027 NFL Draft declaration.',
    latest_buzz: 'Entering the transfer portal; not a 2027 NFL Draft declaration.',
    buzz_date: '2026-12-22'
  },
  'Omarion Miller': {
    draft_status: 'Entering transfer portal (Dec 21, 2026)',
    note: 'Returning to college football via the transfer portal for his final year of eligibility.',
    latest_buzz: 'Returning via the transfer portal for a final year of eligibility.',
    buzz_date: '2026-12-21'
  },
  'Bryce Hawthorne': {
    draft_status: 'Returning to school (announced Dec 22, 2026)',
    note: 'Returning to Iowa for his final year of eligibility.',
    latest_buzz: 'Returning to Iowa for his final year of eligibility.',
    buzz_date: '2026-12-22'
  },
  'DJ Vonnahme': {
    draft_status: 'Returning to school (announced Dec 22, 2026)',
    note: 'Returning to Iowa for his fourth college season.',
    latest_buzz: 'Returning to Iowa for his fourth college season.',
    buzz_date: '2026-12-22'
  },
  'Jayden Jackson': {
    draft_status: 'Returning to school (announced Dec 19, 2026)',
    note: 'Returning to Oklahoma in 2027, per his representation.',
    latest_buzz: 'Returning to Oklahoma in 2027.',
    buzz_date: '2026-12-19'
  },
  'Wendell Gregory': {
    draft_status: 'Entering transfer portal (Dec 15, 2026)',
    note: 'Entering the transfer portal. Not a 2027 NFL Draft declaration.',
    latest_buzz: 'Entering the transfer portal; not a 2027 declaration.',
    buzz_date: '2026-12-15'
  },
  'Alex McLaughlin': {
    draft_status: 'Returning to school (announced Dec 15, 2026)',
    note: 'Returning to Washington for the 2027 season.',
    latest_buzz: 'Returning to Washington for the 2027 season.',
    buzz_date: '2026-12-15'
  },
  'DJ Hicks': {
    draft_status: 'Returning to school (announced Dec 23, 2026)',
    note: 'Returning to Texas A&M for his final year of eligibility.',
    latest_buzz: 'Returning to Texas A&M for his final year of eligibility.',
    buzz_date: '2026-12-23'
  },
  'Ansel Din-Mbuh': {
    draft_status: 'Returning to school (announced Dec 19, 2026)',
    note: 'Re-signed with TCU for 2027.',
    latest_buzz: 'Re-signed with TCU for 2027.',
    buzz_date: '2026-12-19'
  },
  'C.J. Fite': {
    draft_status: 'Returning to school (announced Dec 17, 2026)',
    note: 'Announced his return to Arizona State for 2027.',
    latest_buzz: 'Returning to Arizona State for 2027.',
    buzz_date: '2026-12-17'
  },
  'Corey Myrick': {
    draft_status: 'Returning to school (announced Dec 13, 2026)',
    note: 'All-ACC safety returning for his senior season.',
    latest_buzz: 'Returning to Clemson for his senior season.',
    buzz_date: '2026-12-13'
  }
};

const DECLARED = {
  'Sebastian Cheeks': 'Declared (Dec 23, 2026)',
  'David Olano': 'Declared (Dec 8, 2026)',
  'Tyler White': 'Declared (Dec 15, 2026)'
};

function cleanStatus(status) {
  const s = String(status || '');
  if (s === 'No declaration logged' || s === 'Not declared as of Dec 19') {
    return 'Decision pending as of Dec 25, 2026';
  }
  return s;
}

function main() {
  const data = readJson('data.json');
  const order = readJson('data/snapshots/tankathon-order-2026-12-25.json');
  const byPick = new Map(order.picks.map(p => [p.o, p]));
  let orderChanges = 0;
  for (const pick of data.picks) {
    const live = byPick.get(pick.o);
    if (!live) throw new Error('missing Tankathon pick ' + pick.o);
    if (pick.team !== live.team || pick.orig !== live.orig) orderChanges++;
    pick.team = live.team;
    pick.orig = live.orig;
    pick.r = live.r;
    pick.comp = !!live.comp;
  }

  for (const p of data.prospects) {
    if (RETURNING[p.name]) Object.assign(p, RETURNING[p.name]);
    if (DECLARED[p.name]) p.draft_status = DECLARED[p.name];
    p.draft_status = cleanStatus(p.draft_status);
    if (p.name === 'Isaac Brown') {
      p.note = 'ACL surgery Dec 19, 2026. Projected recovery 6 to 8 months. Decision on returning or declaring expected Jan 3, 2027. Out of the Gator Bowl.';
      p.latest_buzz = 'Underwent ACL surgery Dec 19, 2026, with a 6 to 8 month recovery. Draft decision set for Jan 3.';
      p.buzz_date = '2026-12-19';
      p.source = '247Sports / ESPN Max Olson, Dec 19, 2026';
      if (p.draft_status === 'Decision pending as of Dec 25, 2026' || p.draft_status === 'No declaration logged') {
        p.draft_status = 'Decision pending as of Dec 25, 2026';
      }
    }
    if (p.name === 'Jeremiah Smith' && /Dec 19/.test(p.note || '')) {
      p.note = 'Decision pending as of Dec 25, 2026; 2026 Heisman winner';
    }
  }

  const anthony = data.prospects.find(p => p.name === 'Anthony Smith' && p.school === 'Minnesota' && p.position === 'EDGE');
  if (!anthony) throw new Error('Anthony Smith Minnesota EDGE is missing');

  writeJson('data.json', data, false);
  console.log('Applied Dec 25 status cleanup. Order ownership changes:', orderChanges);
}

main();
