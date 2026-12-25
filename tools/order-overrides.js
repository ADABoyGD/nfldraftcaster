'use strict';

// Verified trades that Tankathon has not applied. Re-apply after every order sync
// so a live Tankathon refresh cannot restore the stale owner.
const ORDER_OVERRIDES = [
  {
    o: 241,
    team: 'DAL',
    orig: 'NE',
    tankathon_team: 'HOU',
    note: 'Aug. 30, 2026: Dallas sent OT Nathan Thomas to Houston for New England original 2027 7th-round pick. Tankathon still credits HOU.'
  }
];

function overrideFor(o) {
  return ORDER_OVERRIDES.find(x => x.o === o) || null;
}

function applyOrderOverrides(picks) {
  for (const ov of ORDER_OVERRIDES) {
    const pick = picks.find(p => p.o === ov.o);
    if (!pick) throw new Error('order override missing pick ' + ov.o);
    pick.team = ov.team;
    pick.orig = ov.orig;
  }
  return picks;
}

function expectedOwner(live) {
  const ov = overrideFor(live.o);
  return ov ? { team: ov.team, orig: ov.orig } : { team: live.team, orig: live.orig };
}

module.exports = { ORDER_OVERRIDES, applyOrderOverrides, expectedOwner, overrideFor };
