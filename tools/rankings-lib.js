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

function loadRankMap(snapshot) {
  const map = new Map();
  for (const row of snapshot.players || []) map.set(normName(row.name), row.rank);
  for (const row of snapshot.player_pages || []) {
    const key = normName(row.name);
    if (!map.has(key)) map.set(key, row.rank);
  }
  return map;
}

function loadMddbMap(snapshot) {
  return loadRankMap(snapshot);
}

const RANK_PRIORS_REL = 'data/rank-priors.json';

function loadRankPriors(file) {
  const rel = file || RANK_PRIORS_REL;
  const abs = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return new Map();
  const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const rows = raw && raw.priors && typeof raw.priors === 'object' ? raw.priors : raw;
  const map = new Map();
  if (!rows || typeof rows !== 'object') return map;
  for (const [key, value] of Object.entries(rows)) {
    if (key === 'updated' || key === 'note' || key === 'priors') continue;
    const prior = Number(value);
    if (!Number.isNaN(prior)) map.set(key, prior);
  }
  return map;
}

function writeRankPriors(priors, extra) {
  const sorted = {};
  for (const key of Array.from(priors.keys()).sort()) {
    sorted[key] = Math.round(Number(priors.get(key)) * 1e6) / 1e6;
  }
  writeJson(RANK_PRIORS_REL, {
    updated: (extra && extra.updated) || 'Dec 30, 2026',
    note: 'Frozen damping fallback priors used when a player has no MDDB consensus rank. Do not refresh these from output consensus_rank.',
    priors: sorted
  }, true);
}

function recoverFallbackPrior(prospect, boards, priorStrength) {
  const talent = talentScore(prospect, boards, 250, priorStrength);
  const score = Number(prospect.rank_score);
  if (!Number.isNaN(score)) {
    if (!talent.n || talent.raw == null) return score;
    const w = talent.n / (talent.n + priorStrength);
    if (w >= 1) return score;
    return (score - w * talent.raw) / (1 - w);
  }
  return prospect.consensus_rank || 250;
}

function fallbackPrior(prospect, priors) {
  if (prospect && prospect.slug && priors && priors.has(prospect.slug)) {
    return priors.get(prospect.slug);
  }
  const named = prospect && priors ? priors.get(normName(prospect.name)) : null;
  if (named != null) return named;
  return (prospect && prospect.consensus_rank) || 250;
}

function captureMissingPriors(prospects, sources, priors) {
  const boards = loadBoards(sources);
  const priorStrength = sources.ranking_formula.prior_strength;
  let added = 0;
  for (const prospect of prospects || []) {
    if (!prospect || !prospect.slug || priors.has(prospect.slug)) continue;
    priors.set(prospect.slug, recoverFallbackPrior(prospect, boards, priorStrength));
    added += 1;
  }
  return added;
}

function loadBoards(sources) {
  return (sources.sources || [])
    .filter(s => s.role === 'consensus_rankings' && !s.excluded && s.snapshot && s.weight > 0)
    .map(s => {
      const snap = readJson(s.snapshot);
      return {
        id: s.id,
        tier: s.tier,
        weight: s.weight,
        map: loadRankMap(snap),
        count: (snap.players || []).length
      };
    })
    .filter(b => b.count > 0);
}

function loadSlotInputs(sources) {
  const formula = sources.ranking_formula.expected_draft_slot;
  const mock = sources.sources.find(s => s.id === 'mddb-consensus-mock');
  const board = sources.sources.find(s => s.id === 'mddb-consensus');
  const analyst = (sources.sources || []).filter(s => s.role === 'expected_draft_slot' && s.id !== 'mddb-consensus-mock' && s.snapshot);
  return {
    formula,
    mockMap: mock && mock.snapshot ? loadRankMap(readJson(mock.snapshot)) : new Map(),
    boardMap: board && board.snapshot ? loadRankMap(readJson(board.snapshot)) : new Map(),
    analystMaps: analyst.map(s => ({ id: s.id, map: loadRankMap(readJson(s.snapshot)) }))
  };
}

function talentScore(prospect, boards, prior, priorStrength) {
  const key = normName(prospect.name);
  let weight = 0;
  let sum = 0;
  let n = 0;
  const hits = [];
  for (const board of boards) {
    const rank = board.map.get(key);
    if (!rank) continue;
    weight += board.weight;
    sum += board.weight * rank;
    n += 1;
    hits.push({ id: board.id, rank });
  }
  const raw = weight ? sum / weight : null;
  const score = damp(raw, n, prior, priorStrength);
  return { raw, n, coverage: weight, score, hits };
}

function slotScore(prospect, slotInputs, fallback) {
  const key = normName(prospect.name);
  const formula = slotInputs.formula;
  const parts = [];
  const mockRank = slotInputs.mockMap.get(key);
  if (mockRank) parts.push({ weight: formula.mddb_consensus_mock, value: mockRank });
  const boardRank = slotInputs.boardMap.get(key);
  if (boardRank) parts.push({ weight: formula.mddb_consensus_board, value: boardRank });
  const analystHits = [];
  for (const row of slotInputs.analystMaps) {
    const rank = row.map.get(key);
    if (rank) analystHits.push(rank);
  }
  if (analystHits.length) {
    const avg = analystHits.reduce((a, b) => a + b, 0) / analystHits.length;
    parts.push({ weight: formula.analyst_mocks, value: avg });
  }
  if (!parts.length) return { slot: fallback, mockAvg: null, mockCount: 0 };
  const weight = parts.reduce((a, b) => a + b.weight, 0);
  const slot = parts.reduce((a, b) => a + b.weight * b.value, 0) / weight;
  const mockVals = [];
  if (mockRank) mockVals.push(mockRank);
  mockVals.push(...analystHits);
  return {
    slot,
    mockAvg: mockVals.length ? mockVals.reduce((a, b) => a + b, 0) / mockVals.length : null,
    mockCount: mockVals.length
  };
}

function assignPositionRanks(list) {
  const seen = {};
  for (const p of list) {
    seen[p.position] = (seen[p.position] || 0) + 1;
    p.position_rank = `${p.position}${seen[p.position]}`;
  }
}

function rankProspects(prospects, sources, priors) {
  const formula = sources.ranking_formula;
  const boards = loadBoards(sources);
  const slotInputs = loadSlotInputs(sources);
  const mddbMap = slotInputs.boardMap;
  const boardTotal = boards.length;
  const priorMap = priors || loadRankPriors();

  const scored = prospects.map(p => {
    const prior = mddbMap.get(normName(p.name)) || fallbackPrior(p, priorMap);
    const talent = talentScore(p, boards, prior, formula.prior_strength);
    return {
      prospect: p,
      mddbRank: mddbMap.get(normName(p.name)) || null,
      out: isOutOfDraft(p),
      talent,
      oldRank: p.consensus_rank
    };
  });

  const draftable = scored.filter(x => !x.out).sort((a, b) => a.talent.score - b.talent.score || a.oldRank - b.oldRank || a.prospect.name.localeCompare(b.prospect.name));
  const held = scored.filter(x => x.out).sort((a, b) => a.talent.score - b.talent.score || a.oldRank - b.oldRank || a.prospect.name.localeCompare(b.prospect.name));

  draftable.forEach((row, i) => {
    row.prospect.consensus_rank = i + 1;
  });
  held.forEach((row, i) => {
    row.prospect.consensus_rank = draftable.length + i + 1;
  });

  for (const row of draftable.concat(held)) {
    const p = row.prospect;
    const talent = row.talent;
    p.mddb_consensus_rank = row.mddbRank;
    p.rank_score = Math.round(talent.score * 1000) / 1000;
    p.big_boards_counted = talent.n;
    p.big_boards_total = boardTotal;
    p.avg_big_board = talent.raw == null ? p.avg_big_board : Math.round(talent.raw * 10) / 10;
    const slot = slotScore(p, slotInputs, p.consensus_rank);
    p.expected_draft_slot = Math.round(slot.slot * 10) / 10;
    p.avg_mock = slot.mockAvg == null ? p.avg_mock : Math.round(slot.mockAvg * 10) / 10;
    p.mocks_counted = slot.mockCount;
    if (!row.out) {
      p.projected_range = projectedRange(p.consensus_rank);
      p.realistic_range = realisticRange(p.expected_draft_slot);
    }
  }

  assignPositionRanks(draftable.map(x => x.prospect));
  assignPositionRanks(held.map(x => x.prospect));
  return { draftable: draftable.map(x => x.prospect), held: held.map(x => x.prospect), scored, boards };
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
    if (p.expected_draft_slot == null || Number.isNaN(Number(p.expected_draft_slot))) {
      errors.push(`missing expected_draft_slot for ${p.name}`);
    }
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
  loadRankPriors,
  writeRankPriors,
  recoverFallbackPrior,
  fallbackPrior,
  captureMissingPriors,
  loadBoards,
  loadSlotInputs,
  talentScore,
  slotScore,
  rankProspects,
  movementLists,
  validateRanks
};
