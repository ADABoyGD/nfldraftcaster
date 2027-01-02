const fs = require('fs');
const { isOutOfDraft, validateRanks } = require('./rankings-lib');
const { expectedOwner, ORDER_OVERRIDES, findOverridePick } = require('./order-overrides');

const d = JSON.parse(fs.readFileSync('data.json', 'utf8'));
const s = JSON.parse(fs.readFileSync('scouting.json', 'utf8'));
const sources = JSON.parse(fs.readFileSync('data/sources.json', 'utf8'));
const fail = m => { console.error(m); process.exit(1); };

if (Object.keys(d.teams).length !== 32) fail('teams !=32');
if (d.picks.length !== 257) fail('picks !=257');
if (d.prospects.length !== 552) fail('prospects !=552');
if (new Set(d.picks.map(p => p.o)).size !== 257) fail('duplicate picks');
for (let i = 1; i <= 257; i++) {
  const pick = d.picks.find(p => p.o === i);
  if (!pick) fail('missing pick ' + i);
  if (!d.teams[pick.team]) fail('unknown pick team ' + pick.team + ' at ' + i);
  if (!d.teams[pick.orig]) fail('unknown orig team ' + pick.orig + ' at ' + i);
  const round = i <= 32 ? 1 : i <= 64 ? 2 : i <= 100 ? 3 : i <= 137 ? 4 : i <= 181 ? 5 : i <= 221 ? 6 : 7;
  if (pick.r !== round) fail('pick ' + i + ' round ' + pick.r + ' expected ' + round);
}

const rankErrors = validateRanks(d.prospects);
if (rankErrors.length) fail(rankErrors.join('; '));

const excluded = sources.draftable_pool.dec25_excluded;
if (excluded.length !== 42) fail('excluded list must contain 42 players, got ' + excluded.length);
for (const name of excluded) {
  const p = d.prospects.find(x => x.name === name);
  if (!p) fail('missing excluded prospect ' + name);
  if (!isOutOfDraft(p)) fail(name + ' must stay marked returning or transfer portal');
}
const pieper = d.prospects.find(p => p.name === 'Kade Pieper');
const lutmer = d.prospects.find(p => p.name === 'Zach Lutmer');
const jefferson = d.prospects.find(p => p.name === 'Jett Jefferson');
if (!pieper || pieper.draft_status !== 'Returning to school (announced Dec 25, 2026)') fail('Kade Pieper must be marked returning to school');
if (!lutmer || lutmer.draft_status !== 'Returning to school (announced Dec 25, 2026)') fail('Zach Lutmer must be marked returning to school');
const perry = d.prospects.find(p => p.name === 'Jesse Perry' && p.school === 'Tennessee');
const jkoby = d.prospects.find(p => p.name === "J'Koby Williams" && p.school === 'Texas Tech');
const thompson = d.prospects.find(p => p.name === 'Jalen Thompson' && p.school === 'Arizona State' && p.position === 'EDGE');
const leavitt = d.prospects.find(p => p.name === 'Sam Leavitt');
if (!perry || perry.draft_status !== 'Returning to school (announced Dec 24, 2026)') fail('Jesse Perry must be marked returning to school');
if (!jkoby || jkoby.draft_status !== 'Returning to school (announced Dec 24, 2026)') fail("J'Koby Williams must be marked returning to school");
if (!thompson || thompson.draft_status !== 'Returning to school (announced Dec 24, 2026)') fail('Jalen Thompson must be marked returning to school');
if (!leavitt || leavitt.draft_status !== 'Entering transfer portal (Dec 12, 2026)') fail('Sam Leavitt must be marked entering the transfer portal');
const hayward = d.prospects.find(p => p.name === 'Koron Hayward' && p.school === 'TCU');
const strong = d.prospects.find(p => p.name === 'Ian Strong' && p.school === 'California');
if (!hayward || hayward.draft_status !== 'Entering transfer portal (Dec 28, 2026)') fail('Koron Hayward must be marked entering the transfer portal');
if (!strong || strong.draft_status !== 'Entering transfer portal (Dec 23, 2026)') fail('Ian Strong must be marked entering the transfer portal');
const baxter = d.prospects.find(p => p.name === 'C.J. Baxter' && p.school === 'Kentucky');
if (!baxter || baxter.draft_status !== 'Returning to school (announced Dec 29, 2026)') fail('C.J. Baxter must be marked returning to school');
const robertsMs = d.prospects.find(p => p.slug === 'ben-roberts-michigan-state');
const robertsTt = d.prospects.find(p => p.slug === 'ben-roberts');
if (!robertsMs || robertsMs.school !== 'Michigan State' || robertsMs.position !== 'DT') fail('Michigan State DT Ben Roberts missing');
if (!robertsTt || robertsTt.school !== 'Texas Tech' || robertsTt.position !== 'LB') fail('Texas Tech LB Ben Roberts missing');
if (!jefferson || jefferson.draft_status !== 'Entering transfer portal (Dec 24, 2026)') fail('Jett Jefferson must be marked entering the transfer portal');
const harbor = d.prospects.find(p => p.name === 'Nyck Harbor' && p.school === 'South Carolina');
const wade = d.prospects.find(p => p.name === 'Dylan Wade' && p.school === 'UCF');
const pierre = d.prospects.find(p => p.name === 'Charles Pierre Jr.' && p.school === 'South Dakota');
if (!harbor || harbor.draft_status !== 'Entering transfer portal (Jan 1, 2027)') fail('Nyck Harbor must be marked entering the transfer portal');
if (!wade || wade.draft_status !== 'Entering transfer portal (Dec 28, 2026)') fail('Dylan Wade must be marked entering the transfer portal');
if (!pierre || pierre.draft_status !== 'Entering transfer portal (Dec 22, 2026)') fail('Charles Pierre Jr. must be marked entering the transfer portal');
const duff = d.prospects.find(p => p.name === 'KJ Duff' && p.school === 'Rutgers');
if (!duff || isOutOfDraft(duff) || duff.draft_status !== 'Declared (Jan 1, 2027)') fail('KJ Duff must stay draftable and marked Declared (Jan 1, 2027)');
const raiola = d.prospects.find(p => p.name === 'Dylan Raiola' && p.school === 'Oregon');
if (!raiola || isOutOfDraft(raiola) || !/Decision pending/.test(raiola.draft_status || '')) fail('Dylan Raiola must stay draftable and Decision pending');
const azzopardi = d.prospects.find(p => p.name === 'Drew Azzopardi');
if (!azzopardi || azzopardi.draft_status !== 'Declared (Dec 26, 2026)') fail('Drew Azzopardi must be marked Declared (Dec 26, 2026)');
const anthony = d.prospects.find(p => p.name === 'Anthony Smith' && p.school === 'Minnesota' && p.position === 'EDGE');
if (!anthony) fail('Anthony Smith Minnesota EDGE missing');
if (isOutOfDraft(anthony)) fail('Anthony Smith Minnesota EDGE must stay draftable');

const draftable = d.prospects.filter(p => !isOutOfDraft(p));
if (draftable.length !== d.prospects.length - excluded.length) {
  fail('draftable pool ' + draftable.length + ' != tracked minus excluded ' + (d.prospects.length - excluded.length));
}
if (draftable.length !== 510) fail('draftable pool must be 510, got ' + draftable.length);

const orderSnapPath = sources.sources.find(x => x.id === 'tankathon-order').snapshot;
if (fs.existsSync(orderSnapPath)) {
  const snap = JSON.parse(fs.readFileSync(orderSnapPath, 'utf8'));
  if (snap.picks.length !== 257) fail('Tankathon snapshot picks !=257');
  let diffs = 0;
  for (const live of snap.picks) {
    const pick = d.picks.find(p => p.o === live.o);
    const exp = expectedOwner(live);
    if (!pick || pick.team !== exp.team || pick.orig !== exp.orig || pick.r !== live.r) diffs++;
  }
  if (diffs) fail('draft order differs from Tankathon snapshot on ' + diffs + ' picks');
  for (const ov of ORDER_OVERRIDES) {
    let live;
    let pick;
    try {
      live = findOverridePick(snap.picks, ov);
      pick = findOverridePick(d.picks, ov);
    } catch (e) {
      fail(e.message);
    }
    if (!live || live.orig !== ov.orig) fail('Tankathon snapshot missing override orig for Round ' + ov.r + ' ' + ov.orig);
    if (ov.tankathon_team && live.team !== ov.tankathon_team) {
      fail('Tankathon snapshot Round ' + ov.r + ' orig ' + ov.orig + ' owner changed from ' + ov.tankathon_team + ' to ' + live.team + '; revisit the override');
    }
    if (!pick || pick.team !== ov.team || pick.orig !== ov.orig) {
      fail('Round ' + ov.r + ' orig ' + ov.orig + ' must stay ' + ov.team + ' via ' + ov.orig + ' after the documented trade override');
    }
  }
}

const dalPicks = d.picks.filter(p => p.team === 'DAL').map(p => p.o).sort((a, b) => a - b);
if (dalPicks.join(',') !== '18,41,120,240') fail('Dallas must hold 2027 picks 18, 41, 120, and 240, got ' + dalPicks.join(','));
const p16 = d.picks.find(p => p.o === 16);
const p17 = d.picks.find(p => p.o === 17);
const p18 = d.picks.find(p => p.o === 18);
const p41 = d.picks.find(p => p.o === 41);
const p120 = d.picks.find(p => p.o === 120);
const p240 = d.picks.find(p => p.o === 240);
const p241 = d.picks.find(p => p.o === 241);
const p242 = d.picks.find(p => p.o === 242);
if (!p16 || p16.team !== 'CLE' || p16.orig !== 'CLE') fail('pick 16 must be CLE');
if (!p17 || p17.team !== 'CLE' || p17.orig !== 'LAR') fail('pick 17 must be CLE via LAR');
if (!p18 || p18.team !== 'DAL' || p18.orig !== 'GB') fail('pick 18 must be DAL via GB');
if (!p41 || p41.team !== 'DAL' || p41.orig !== 'DAL') fail('pick 41 must be DAL');
if (!p120 || p120.team !== 'DAL' || p120.orig !== 'PIT') fail('pick 120 must be DAL via PIT');
if (!p240 || p240.team !== 'DAL' || p240.orig !== 'NE') fail('pick 240 must be DAL via NE');
if (!p241 || p241.team !== 'MIA' || p241.orig !== 'NYG') fail('pick 241 must be MIA via NYG');
if (!p242 || p242.team !== 'PIT' || p242.orig !== 'PIT') fail('pick 242 must be PIT');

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
if (veterans.length !== 1613) fail('veterans.json must list 1613 players, got ' + veterans.length);
const vetTeams = new Set();
const vetIds = new Set();
const vetPos = new Set(['QB', 'RB', 'WR', 'TE', 'OT', 'IOL', 'EDGE', 'DL', 'DT', 'LB', 'CB', 'S']);
const vetTiers = new Set(['Franchise', 'Star', 'Starter', 'Depth']);
const vetKeys = ['age', 'franchise_overpay', 'id', 'interested_teams', 'name', 'note', 'on_trade_block', 'position', 'rumor_note', 'rumor_source', 'rumor_updated', 'team', 'tier', 'value'];
const vetCounts = {};
let rumorCount = 0;
const franchiseOverpay = [];
for (const v of veterans) {
  if (!v || typeof v !== 'object') fail('veteran row is not an object');
  const keys = Object.keys(v).sort();
  if (keys.join(',') !== vetKeys.join(',')) fail('veteran ' + (v.id || '?') + ' must use only the 14 public keys, got ' + keys.join(','));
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
  if (typeof v.franchise_overpay !== 'boolean') fail('veteran ' + v.id + ' needs franchise_overpay boolean');
  if (typeof v.on_trade_block !== 'boolean') fail('veteran ' + v.id + ' needs on_trade_block boolean');
  if (typeof v.rumor_note !== 'string') fail('veteran ' + v.id + ' needs rumor_note string');
  if (typeof v.rumor_updated !== 'string') fail('veteran ' + v.id + ' needs rumor_updated string');
  if (typeof v.rumor_source !== 'string') fail('veteran ' + v.id + ' needs rumor_source string');
  if (!Array.isArray(v.interested_teams)) fail('veteran ' + v.id + ' needs interested_teams array');
  if (v.on_trade_block) rumorCount++;
  if (v.franchise_overpay) franchiseOverpay.push(v.name);
  const blob = JSON.stringify(v);
  if (blob.includes('\u2014')) fail('em dash found in veteran ' + v.id);
}
if (vetTeams.size !== 32) fail('veterans.json teams !=32');
for (const team of Object.keys(d.teams)) {
  if (!vetTeams.has(team)) fail('veterans.json missing team ' + team);
  if ((vetCounts[team] || 0) < 40) fail('veterans.json team ' + team + ' has ' + vetCounts[team] + ' players, expected a full roster');
}
if (rumorCount !== 22) fail('veterans.json must list 22 trade-rumor players, got ' + rumorCount);
const franchiseNames = franchiseOverpay.slice().sort().join('|');
if (franchiseNames !== 'Joe Burrow|Josh Allen|Patrick Mahomes') fail('franchise_overpay must be Mahomes, Allen, and Burrow, got ' + franchiseOverpay.join(', '));
const vetRaw = fs.readFileSync('veterans.json', 'utf8');
if (vetRaw.includes('\u2014')) fail('em dash found in veterans.json');
if (vetRaw.includes('Contract view:')) fail('veterans.json must not include contract view copy');
if (/dead[-_ ]?cap|deadcap/i.test(vetRaw)) fail('veterans.json must not include dead-cap fields or copy');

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

const scoutRaw = fs.readFileSync('scouting.json', 'utf8');
if (scoutRaw.includes('\u2014')) fail('em dash found in scouting.json');
let pffCount = 0;
for (const [slug, card] of Object.entries(s)) {
  if (!card || typeof card !== 'object') fail('scouting card ' + slug + ' is not an object');
  if (!Object.prototype.hasOwnProperty.call(card, 'pff_analytics')) continue;
  pffCount++;
  const a = card.pff_analytics;
  if (!a || typeof a !== 'object' || Array.isArray(a)) fail(slug + ' pff_analytics must be an object');
  if (a.season !== '2026 (Reg + Post)') fail(slug + ' pff_analytics.season must be 2026 (Reg + Post)');
  if (a.overall_label !== 'OFF' && a.overall_label !== 'DEF') fail(slug + ' pff_analytics.overall_label must be OFF or DEF');
  if (typeof a.overall_grade !== 'number' || !Number.isFinite(a.overall_grade)) fail(slug + ' pff_analytics.overall_grade must be numeric');
  if (!Array.isArray(a.grades) || a.grades.length < 1 || a.grades.length > 3) fail(slug + ' pff_analytics.grades must list 1 to 3 grades');
  for (const g of a.grades) {
    if (!g || typeof g.label !== 'string' || !g.label.trim()) fail(slug + ' pff_analytics grade missing label');
    if (typeof g.value !== 'number' || !Number.isFinite(g.value)) fail(slug + ' pff_analytics grade ' + g.label + ' needs a numeric value');
  }
  if (!Array.isArray(a.key_metrics) || a.key_metrics.length < 3 || a.key_metrics.length > 4) fail(slug + ' pff_analytics.key_metrics must list 3 or 4 metrics');
  for (const m of a.key_metrics) {
    if (typeof m !== 'string' || !m.trim()) fail(slug + ' pff_analytics key metric must be a non-empty string');
  }
  if (typeof a.takeaway !== 'string' || !a.takeaway.trim()) fail(slug + ' pff_analytics.takeaway missing');
  if (typeof a.source_url !== 'string' || !a.source_url.startsWith('https://premium.pff.com/')) fail(slug + ' pff_analytics.source_url must be a PFF Premium URL');
  const blob = JSON.stringify(a);
  if (blob.includes('\u2014')) fail('em dash found in pff_analytics for ' + slug);
  const links = Array.isArray(card.media_links) ? card.media_links : [];
  const hasPff = links.some(l => (typeof l === 'string' ? l : l && l.url) === a.source_url);
  if (!hasPff) fail(slug + ' media_links must include the verified PFF Premium URL');
}
if (pffCount !== 27) fail('expected 27 scouting cards with pff_analytics, got ' + pffCount);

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
  if (p.forty_time == null || p.forty_time === '') {
    if (p.forty_status != null && p.forty_status !== '') fail(who + ' forty_status must stay empty when no public forty_time exists');
    continue;
  }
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

const newsPath = 'news/news_hub_feed.json';
const newsRaw = fs.readFileSync(newsPath, 'utf8');
if (newsRaw.includes('\u2014')) fail('em dash found in news_hub_feed.json');
let news;
try {
  news = JSON.parse(newsRaw);
} catch (e) {
  fail('news_hub_feed.json is not valid JSON: ' + e.message);
}
const tweetOk = url => /^https:\/\/(x|twitter)\.com\/[^/]+\/status\/\d+/.test(String(url || ''));
const headshotOk = url => /^https:\/\/a\.espncdn\.com\/i\/headshots\/college-football\/players\/full\/\d+\.png$/.test(String(url || ''));
function checkNewsStory(item, label) {
  if (!item || typeof item !== 'object') fail(label + ' is not an object');
  const shots = (((item.media || {}).headshots) || []);
  const tweets = (((item.embeds || {}).tweets) || []);
  const validShots = shots.filter(h => h && headshotOk(h.url));
  const validTweets = tweets.filter(t => t && tweetOk(t.url));
  if (!validShots.length && !validTweets.length) {
    fail(label + ' must include at least one verified player headshot or real embedded tweet');
  }
  for (const h of shots) {
    if (!h || typeof h !== 'object') fail(label + ' headshot row is not an object');
    if (!headshotOk(h.url)) fail(label + ' headshot URL is not a verified ESPN college headshot: ' + (h.url || ''));
    if (!h.name || typeof h.name !== 'string') fail(label + ' headshot missing name');
    if (!h.alt || typeof h.alt !== 'string') fail(label + ' headshot missing alt');
    if (JSON.stringify(h).includes('\u2014')) fail(label + ' headshot contains an em dash');
  }
  for (const t of tweets) {
    if (!t || !tweetOk(t.url)) fail(label + ' tweet URL is not a real x.com or twitter.com status URL');
  }
  const blob = JSON.stringify(item);
  if (blob.includes('\u2014')) fail(label + ' contains an em dash');
}
if (!Array.isArray(news.briefs) || !news.briefs.length) fail('news_hub_feed.json briefs missing');
if (!Array.isArray(news.blogs) || !news.blogs.length) fail('news_hub_feed.json blogs missing');
for (const b of news.briefs) checkNewsStory(b, 'news brief ' + (b && b.id));
for (const b of news.blogs) checkNewsStory(b, 'news column ' + (b && b.id));
if (!news.briefs.some(b => b.id === '2026-12-25-02')) fail('Woodyard declaration brief missing');
if (!news.briefs.some(b => b.id === '2026-12-24-02')) fail('Eagles draft-order brief missing');

const draftOrderPngB64 = 'assets/2027-nfl-draft-order-round-1.png.b64';
const draftOrderPng = 'assets/2027-nfl-draft-order-round-1.png';
if (!fs.existsSync(draftOrderPngB64)) fail(draftOrderPngB64 + ' missing; run npm run generate:draft-order-png');
const draftOrderPngBuf = Buffer.from(fs.readFileSync(draftOrderPngB64, 'utf8').replace(/\s+/g, ''), 'base64');
if (draftOrderPngBuf.length < 20000 || draftOrderPngBuf[0] !== 0x89 || draftOrderPngBuf.toString('ascii', 1, 4) !== 'PNG') {
  fail(draftOrderPngB64 + ' does not decode to a valid PNG');
}
if (draftOrderPngBuf.readUInt32BE(16) !== 3200 || draftOrderPngBuf.readUInt32BE(20) !== 2240) {
  fail(draftOrderPngB64 + ' must decode to a 3200x2240 Round 1 graphic');
}
if (fs.existsSync(draftOrderPng)) {
  const committedPng = fs.readFileSync(draftOrderPng);
  if (!committedPng.equals(draftOrderPngBuf)) fail(draftOrderPng + ' does not match ' + draftOrderPngB64);
}
const newsJs = fs.readFileSync('js/news-central.js', 'utf8');
if (!newsJs.includes('media.headshots') && !newsJs.includes('headshotsHtml')) {
  fail('news-central.js must render story headshots');
}
if (!newsJs.includes('embedsHtml')) fail('news-central.js must render embedded tweets');
if (!newsJs.includes('storyShareUrl') || !newsJs.includes('data-copy-story')) {
  fail('news-central.js must share stories with /news/<id>/ copy and share buttons');
}

console.log('OK 32 teams 257 picks 552 tracked', draftable.length, 'draftable Tankathon order scouting keys', Object.keys(s).length, 'veterans', veterans.length);
