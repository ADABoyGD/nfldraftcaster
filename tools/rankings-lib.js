'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function writeJson(rel, value, pretty) {
  const text = pretty ? JSON.stringify(value, null, 2) + '\n' : JSON.stringify(value);
  fs.writeFileSync(path.join(ROOT, rel), text);
}

function normName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isOutOfDraft(prospect) {
  const status = String(prospect && prospect.draft_status || '').toLowerCase();
  return status.includes('returning to school') || status.includes('transfer portal');
}

function sampleWeight(n, priorStrength) {
  const count = Math.max(0, Number(n) || 0);
  return count / (count + priorStrength);
}

function damp(raw, n, prior, priorStrength) {
  if (raw == null || Number.isNaN(Number(raw))) return prior;
  const w = sampleWeight(n, priorStrength);
  return w * Number(raw) + (1 - w) * prior;
}

function projectedRange(rank) {
  if (rank <= 5) return 'Top 5';
  if (rank <= 10) return 'Top 10';
  if (rank <= 32) return 'Round 1';
  if (rank <= 64) return 'Round 2';
  if (rank <= 100) return 'Round 3';
  if (rank <= 180) return 'Rounds 4-5';
  if (rank <= 257) return 'Rounds 6-7';
  return 'Late Day 3 / Priority FA';
}

function realisticRange(slot) {
  const mid = Math.max(1, Math.round(slot));
  const lo = Math.max(1, mid - 4);
  const hi = mid + 6;
  return `Picks ${lo} to ${hi}`;
}

function loadMddbMap(snapshot) {
  const map = new Map();
  for (const row of snapshot.players || []) map.set(normName(row.name), row.rank);
  for (const row of snapshot.player_pages || []) {
    const key = normName(row.name);
    if (!map.has(key)) map.set(key, row.rank);
  }
  return map;
}

function localScore(prospect, prior, formula) {
  const k = formula.prior_strength;
  const dampedBoard = damp(prospect.avg_big_board, prospect.big_boards_counted, prior, k);
  const mockPrior = dampedBoard;
  const dampedMock = prospect.avg_mock == null
    ? mockPrior
    : damp(prospect.avg_mock, prospect.mocks_counted, mockPrior, k);
  return formula.local_board_weight * dampedBoard + formula.local_mock_weight * dampedMock;
}

function scoreProspect(prospect, mddbRank, formula) {
  const prior = mddbRank || prospect.consensus_rank || 250;
  const local = localScore(prospect, prior, formula);
  if (mddbRank) return formula.mddb_weight * mddbRank + formula.local_weight * local;
  return local;
}

function assignPositionRanks(list) {
  const seen = {};
  for (const p of list) {
    seen[p.position] = (seen[p.position] || 0) + 1;
    p.position_rank = `${p.position}${seen[p.position]}`;
  }
}

function rankProspects(prospects, mddbMap, formula) {
  const scored = prospects.map(p => {
    const mddbRank = mddbMap.get(normName(p.name)) || null;
    return {
      prospect: p,
      mddbRank,
      out: isOutOfDraft(p),
      score: scoreProspect(p, mddbRank, formula),
      oldRank: p.consensus_rank
    };
  });
  const draftable = scored.filter(x => !x.out).sort((a, b) => a.score - b.score || a.oldRank - b.oldRank || a.prospect.name.localeCompare(b.prospect.name));
  const held = scored.filter(x => x.out).sort((a, b) => a.score - b.score || a.oldRank - b.oldRank || a.prospect.name.localeCompare(b.prospect.name));
  draftable.forEach((row, i) => {
    row.prospect.consensus_rank = i + 1;
    row.prospect.mddb_consensus_rank = row.mddbRank;
    row.prospect.rank_score = Math.round(row.score * 1000) / 1000;
  });
  held.forEach((row, i) => {
    row.prospect.consensus_rank = draftable.length + i + 1;
    row.prospect.mddb_consensus_rank = row.mddbRank;
    row.prospect.rank_score = Math.round(row.score * 1000) / 1000;
  });
  assignPositionRanks(draftable.map(x => x.prospect));
  assignPositionRanks(held.map(x => x.prospect));
  for (const row of draftable.concat(held)) {
    const p = row.prospect;
    const prior = row.mddbRank || row.oldRank || p.consensus_rank;
    const local = localScore(p, prior, formula);
    p.expected_draft_slot = Math.round((0.55 * p.consensus_rank + 0.45 * local) * 10) / 10;
    if (!row.out) {
      p.projected_range = projectedRange(p.consensus_rank);
      p.realistic_range = realisticRange(p.expected_draft_slot);
    }
  }
  return { draftable: draftable.map(x => x.prospect), held: held.map(x => x.prospect), scored };
}

function movementLists(before, afterDraftable) {
  const prev = new Map(before.map(p => [p.slug || p.name, p.consensus_rank]));
  const moved = afterDraftable.map(p => ({
    name: p.name,
    consensus_rank: p.consensus_rank,
    delta: (prev.get(p.slug || p.name) || p.consensus_rank) - p.consensus_rank
  }));
  const risers = moved.filter(x => x.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 4)
    .map(x => ({ consensus_rank: x.consensus_rank, name: x.name }));
  const fallers = moved.filter(x => x.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 3)
    .map(x => ({ consensus_rank: x.consensus_rank, name: x.name }));
  return { risers, fallers };
}

function validateRanks(prospects) {
  const errors = [];
  const ranks = prospects.map(p => p.consensus_rank);
  if (new Set(ranks).size !== ranks.length) errors.push('duplicate consensus_rank');
  const sorted = ranks.slice().sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i] !== i + 1) {
      errors.push(`consensus_rank is not contiguous 1..${prospects.length}`);
      break;
    }
  }
  const draftable = prospects.filter(p => !isOutOfDraft(p)).sort((a, b) => a.consensus_rank - b.consensus_rank);
  draftable.forEach((p, i) => {
    if (p.consensus_rank !== i + 1) errors.push(`draftable rank gap at ${p.name}: ${p.consensus_rank} expected ${i + 1}`);
  });
  return errors;
}

module.exports = {
  ROOT,
  readJson,
  writeJson,
  normName,
  isOutOfDraft,
  sampleWeight,
  damp,
  projectedRange,
  loadMddbMap,
  scoreProspect,
  rankProspects,
  movementLists,
  validateRanks
};
