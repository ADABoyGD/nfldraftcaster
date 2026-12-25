const fs = require('fs');
const { isOutOfDraft, validateRanks } = require('./rankings-lib');

const d = JSON.parse(fs.readFileSync('data.json', 'utf8'));
const s = JSON.parse(fs.readFileSync('scouting.json', 'utf8'));
const sources = JSON.parse(fs.readFileSync('data/sources.json', 'utf8'));
const fail = m => { console.error(m); process.exit(1); };

if (Object.keys(d.teams).length !== 32) fail('teams !=32');
if (d.picks.length !== 257) fail('picks !=257');
if (d.prospects.length !== 308) fail('prospects !=308');
if (new Set(d.picks.map(p => p.o)).size !== 257) fail('duplicate picks');
for (let i = 1; i <= 257; i++) {
  const pick = d.picks.find(p => p.o === i);
  if (!pick) fail('missing pick ' + i);
  if (!d.teams[pick.team]) fail('unknown pick team ' + pick.team + ' at ' + i);
  if (!d.teams[pick.orig]) fail('unknown orig team ' + pick.orig + ' at ' + i);
  const round = i <= 32 ? 1 : i <= 64 ? 2 : i <= 100 ? 3 : i <= 137 ? 4 : i <= 180 ? 5 : i <= 221 ? 6 : 7;
  if (pick.r !== round) fail('pick ' + i + ' round ' + pick.r + ' expected ' + round);
}

const rankErrors = validateRanks(d.prospects);
if (rankErrors.length) fail(rankErrors.join('; '));

const excluded = sources.draftable_pool.dec25_excluded;
for (const name of excluded) {
  const p = d.prospects.find(x => x.name === name);
  if (!p) fail('missing excluded prospect ' + name);
  if (!isOutOfDraft(p)) fail(name + ' must stay marked returning or transfer portal');
}
const anthony = d.prospects.find(p => p.name === 'Anthony Smith' && p.school === 'Minnesota' && p.position === 'EDGE');
if (!anthony) fail('Anthony Smith Minnesota EDGE missing');
if (isOutOfDraft(anthony)) fail('Anthony Smith Minnesota EDGE must stay draftable');

const draftable = d.prospects.filter(p => !isOutOfDraft(p));
if (draftable.length !== d.prospects.length - excluded.length) {
  fail('draftable pool ' + draftable.length + ' != tracked minus excluded ' + (d.prospects.length - excluded.length));
}

const orderSnapPath = sources.sources.find(x => x.id === 'tankathon-order').snapshot;
if (fs.existsSync(orderSnapPath)) {
  const snap = JSON.parse(fs.readFileSync(orderSnapPath, 'utf8'));
  if (snap.picks.length !== 257) fail('Tankathon snapshot picks !=257');
  let diffs = 0;
  for (const live of snap.picks) {
    const pick = d.picks.find(p => p.o === live.o);
    if (!pick || pick.team !== live.team || pick.orig !== live.orig) diffs++;
  }
  if (diffs) fail('draft order differs from Tankathon snapshot on ' + diffs + ' picks');
}

if (!d.board_meta || !d.board_meta.updated_label || !d.board_meta.methodology_note) fail('board_meta missing recalc fields');
if (!sources.ranking_formula || !sources.sources.length) fail('sources.json incomplete');
if (sources.ranking_formula.tier1_weight !== 0.65 || sources.ranking_formula.tier2_weight !== 0.35) fail('sources.json must keep the 4-tier 65/35 talent split');
if (!sources.sources.find(s => s.id === 'tier4-dropped' && s.excluded)) fail('Tier 4 dropped sources must stay excluded');

let veterans;
try {
  veterans = JSON.parse(fs.readFileSync('veterans.json', 'utf8'));
} catch (e) {
  fail('veterans.json is not valid JSON: ' + e.message);
}
if (!Array.isArray(veterans)) fail('veterans.json must be an array');
if (veterans.length !== 128) fail('veterans.json must list 128 players, got ' + veterans.length);
const vetTeams = new Set();
const vetIds = new Set();
const vetPos = new Set(['QB', 'RB', 'WR', 'TE', 'OT', 'IOL', 'EDGE', 'DL', 'DT', 'LB', 'CB', 'S']);
const vetTiers = new Set(['Star', 'Starter', 'Depth']);
const vetCounts = {};
for (const v of veterans) {
  if (!v || typeof v !== 'object') fail('veteran row is not an object');
  if (!v.id || typeof v.id !== 'string') fail('veteran missing id');
  if (vetIds.has(v.id)) fail('duplicate veteran id ' + v.id);
  vetIds.add(v.id);
  if (!v.name || typeof v.name !== 'string') fail('veteran ' + v.id + ' missing name');
  if (!d.teams[v.team]) fail('veteran ' + v.id + ' has unknown team ' + v.team);
  vetTeams.add(v.team);
  vetCounts[v.team] = (vetCounts[v.team] || 0) + 1;
  if (!vetPos.has(v.position)) fail('veteran ' + v.id + ' has invalid position ' + v.position);
  if (!Number.isInteger(v.value) || v.value <= 0) fail('veteran ' + v.id + ' needs a positive integer Rich Hill value');
  if (!Number.isInteger(v.age) || v.age <= 0) fail('veteran ' + v.id + ' needs a positive integer age');
  if (!vetTiers.has(v.tier)) fail('veteran ' + v.id + ' has invalid tier ' + v.tier);
  if (!v.note || typeof v.note !== 'string') fail('veteran ' + v.id + ' missing note');
  const blob = JSON.stringify(v);
  if (blob.includes('\u2014')) fail('em dash found in veteran ' + v.id);
}
if (vetTeams.size !== 32) fail('veterans.json teams !=32');
for (const team of Object.keys(d.teams)) {
  if (!vetTeams.has(team)) fail('veterans.json missing team ' + team);
  if (vetCounts[team] !== 4) fail('veterans.json team ' + team + ' has ' + vetCounts[team] + ' players, expected 4');
}
const vetRaw = fs.readFileSync('veterans.json', 'utf8');
if (vetRaw.includes('\u2014')) fail('em dash found in veterans.json');

const html = fs.readFileSync('index.html', 'utf8');
if ((html.match(/<style/g) || []).length !== (html.match(/<\/style>/g) || []).length) fail('unbalanced style');
if (!html.includes('phoneHeaderRestart') || !html.includes('RESTART DRAFT')) fail('restart missing');
if (!/function makePick\([\s\S]*?pushUndoSnapshot\(\);/.test(html)) fail('makePick must snapshot every team pick for Undo');
if (!html.includes('undoBtn') || !html.includes('Undo Pick')) fail('undo missing');
if (!html.includes('id="groupChips"') || !html.includes('My Needs')) fail('needs filters missing');
if (!html.includes('Add Rounds / Continue Draft')) fail('add rounds missing');
if (!html.includes('id="rankModal"') || !html.includes('Ranking Updates')) fail('ranking updates missing');
if (!html.includes('function isUserTeam(')) fail('isUserTeam missing');
if (html.includes('alert(')) fail('alert() remains in index.html');
if (!html.includes('veterans.json')) fail('index.html must load veterans.json');
if (!html.includes('function ensureVetAssets(') || !html.includes('state.vetAssets')) fail('veteran ownership ledger missing');
if (!html.includes('data-vet-id')) fail('trade modals must list veterans with data-vet-id');
if (html.includes('\u2014')) fail('em dash found in index.html');
if (/howboutwow\.com\/draftcaster|Cowboys default|Jerry is waiting/.test(html)) fail('stale branding');
if (!html.includes('function isOutOfDraft(') || !html.includes('filter(p=>!isOutOfDraft(p))')) fail('draftPool must exclude returning and transfer-portal players');
if (/pick11 mismatch|pick18 mismatch|Jets11 Dallas18/.test(html)) {
  fail('stale hardcoded Week 15 pick checks remain');
}

const missingScout = d.prospects.filter(p => p.has_scouting && !s[p.slug]).map(p => p.slug);
if (missingScout.length) fail('scouting missing for ' + missingScout.slice(0, 5).join(', '));

for (const p of d.prospects) {
  if (!Object.prototype.hasOwnProperty.call(p, 'headshot')) continue;
  if (typeof p.headshot !== 'string' || !p.headshot.startsWith('https://')) {
    fail((p.name || p.slug || 'prospect') + ' headshot must be an https:// URL string');
  }
  if (p.headshot.includes('\u2014')) fail((p.name || p.slug || 'prospect') + ' headshot contains an em dash');
}

const fortyStatuses = new Set(['estimated', 'combine', 'pro_day']);
for (const p of d.prospects) {
  const who = p.name || p.slug || 'prospect';
  if (typeof p.forty_time !== 'string' || !p.forty_time.trim()) fail(who + ' missing forty_time');
  if (!fortyStatuses.has(p.forty_status)) fail(who + ' forty_status must be estimated, combine, or pro_day');
  if (Object.prototype.hasOwnProperty.call(p, 'forty_source') && (typeof p.forty_source !== 'string' || !p.forty_source.trim())) {
    fail(who + ' forty_source must be a non-empty string when present');
  }
  if (p.forty_time.includes('\u2014') || String(p.forty_source || '').includes('\u2014')) fail(who + ' forty fields contain an em dash');
}
const jeremiahForty = d.prospects.find(p => p.consensus_rank === 1);
if (!jeremiahForty || jeremiahForty.name !== 'Jeremiah Smith') fail('#1 prospect must be Jeremiah Smith');
if (jeremiahForty.forty_time !== '4.32' || jeremiahForty.forty_status !== 'estimated') {
  fail('Jeremiah Smith must keep verified estimated forty_time 4.32');
}
if (!html.includes('Est. 40') || !html.includes('Combine 40') || !html.includes('Pro Day 40')) {
  fail('player card renderer must label Est. 40, Combine 40, and Pro Day 40');
}

console.log('OK 32 teams 257 picks 308 tracked', draftable.length, 'draftable Tankathon order scouting keys', Object.keys(s).length, 'veterans', veterans.length);
