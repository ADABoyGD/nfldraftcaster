'use strict';

// Verified trades that Tankathon has not applied. Re-apply after every order sync
// so a live Tankathon refresh cannot restore the stale owner.
// Match by round plus original team so a later Tankathon slot shift cannot
// overwrite another club's pick. The Aug. 30, 2026 Nathan Thomas trade is
// New England's original Round 7 selection, currently overall No. 240.
const ORDER_OVERRIDES = [
  {
    r: 7,
    team: 'DAL',
    orig: 'NE',
    tankathon_team: 'HOU',
    note: 'Aug. 30, 2026: Dallas sent OT Nathan Thomas to Houston for New England original 2027 7th-round pick. Tankathon still credits HOU.'
  }
];

function roundFor(o) {
  if (o <= 32) return 1;
  if (o <= 64) return 2;
  if (o <= 100) return 3;
  if (o <= 137) return 4;
  if (o <= 181) return 5;
  if (o <= 221) return 6;
  return 7;
}

function pickRound(pick) {
  return pick && (pick.r || roundFor(pick.o));
}

function matchesOverride(pick, ov) {
  return !!pick && pickRound(pick) === ov.r && pick.orig === ov.orig;
}

function findOverridePick(picks, ov) {
  const matches = (picks || []).filter(p => matchesOverride(p, ov));
  if (matches.length !== 1) {
    throw new Error('order override expected exactly one Round ' + ov.r + ' pick with orig ' + ov.orig + ', got ' + matches.length);
  }
  return matches[0];
}

function overrideFor(pick) {
  if (!pick || typeof pick !== 'object') return null;
  return ORDER_OVERRIDES.find(x => matchesOverride(pick, x)) || null;
}

function applyOrderOverrides(picks) {
  for (const ov of ORDER_OVERRIDES) {
    const pick = findOverridePick(picks, ov);
    pick.team = ov.team;
    pick.orig = ov.orig;
  }
  return picks;
}

function expectedOwner(live) {
  const ov = overrideFor(live);
  return ov ? { team: ov.team, orig: ov.orig } : { team: live.team, orig: live.orig };
}

module.exports = {
  ORDER_OVERRIDES,
  applyOrderOverrides,
  expectedOwner,
  overrideFor,
  findOverridePick,
  matchesOverride
};
