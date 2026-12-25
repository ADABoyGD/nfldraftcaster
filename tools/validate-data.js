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
if (/howboutwow\.com\/draftcaster|Cowboys default|Jerry is waiting/.test(html)) fail('stale branding');
if (!html.includes('function isOutOfDraft(') || !html.includes('filter(p=>!isOutOfDraft(p))')) fail('draftPool must exclude returning and transfer-portal players');
if (/pick11 mismatch|pick18 mismatch|Jets11 Dallas18/.test(html)) {
  fail('stale hardcoded Week 15 pick checks remain');
}

const missingScout = d.prospects.filter(p => p.has_scouting && !s[p.slug]).map(p => p.slug);
if (missingScout.length) fail('scouting missing for ' + missingScout.slice(0, 5).join(', '));

console.log('OK 32 teams 257 picks 308 tracked', draftable.length, 'draftable Tankathon order scouting keys', Object.keys(s).length);
