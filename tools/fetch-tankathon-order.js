#!/usr/bin/env node
'use strict';

// Fetch the live Tankathon full 7-round order and write the dated snapshot.
// Snapshot stays Tankathon raw. data.json then gets Tankathon ownership plus
// tools/order-overrides.js, including the Aug. 30, 2026 Nathan Thomas trade
// that moves NE original Round 7 pick from HOU to DAL.
const fs = require('fs');
const path = require('path');
const { applyOrderOverrides, ORDER_OVERRIDES } = require('./order-overrides');

const ROOT = path.join(__dirname, '..');
const URL = 'https://www.tankathon.com/nfl/full-draft';
const SVG = {
  mia: 'MIA', lac: 'LAC', ten: 'TEN', phi: 'PHI', nyj: 'NYJ', no: 'NO', ari: 'ARI', atl: 'ATL',
  bal: 'BAL', tb: 'TB', lv: 'LV', hou: 'HOU', wsh: 'WAS', was: 'WAS', cle: 'CLE', dal: 'DAL',
  car: 'CAR', ne: 'NE', pit: 'PIT', nyg: 'NYG', kc: 'KC', sea: 'SEA', cin: 'CIN', min: 'MIN',
  det: 'DET', den: 'DEN', buf: 'BUF', sf: 'SF', ind: 'IND', gb: 'GB', lar: 'LAR', chi: 'CHI', jax: 'JAX'
};

function parse(html) {
  // Read round headings from Tankathon because compensatory picks can shift boundaries.
  const rounds = new Map();
  const sections = html.split('<div class="round-title">').slice(1);
  const names = ['1st Round','2nd Round','3rd Round','4th Round','5th Round','6th Round','7th Round'];
  if (sections.length !== 7) throw new Error('expected 7 Tankathon rounds, got ' + sections.length);
  sections.forEach((section, i) => {
    const title = section.slice(0, section.indexOf('<')).trim();
    if (title !== names[i]) throw new Error('unexpected Tankathon round heading: ' + title);
    for (const m of section.matchAll(/<td class="pick-number">([0-9]+)/g)) rounds.set(Number(m[1]), i + 1);
  });
  const rows = [...html.matchAll(/<tr><td class="pick-number">(\d+)(?:<span class="primary"[\s\S]*?<\/span>)?<\/td>\s*<td>([\s\S]*?)<\/td><\/tr>/g)];
  if (rows.length !== 257) throw new Error('expected 257 Tankathon rows, got ' + rows.length);
  return rows.map(([, num, body]) => {
    const o = Number(num);
    const svgs = [...body.matchAll(/\/nfl\/([a-z]+)\.svg/g)].map(m => m[1]);
    if (!svgs.length || !SVG[svgs[0]]) throw new Error('unmapped team on pick ' + o + ': ' + svgs[0]);
    const team = SVG[svgs[0]];
    const traded = body.includes('class="trade"');
    const orig = traded && svgs[1] ? SVG[svgs[1]] : team;
    if (!orig) throw new Error('unmapped orig on pick ' + o);
    const marker = html.slice(html.indexOf('pick-number">' + o), html.indexOf('pick-number">' + o) + 220);
    if (!rounds.has(o)) throw new Error("Tankathon round missing for pick " + o);
    return { r: rounds.get(o), o, team, orig, comp: marker.includes('Compensatory pick') };
  });
}

async function main() {
  const res = await fetch(URL, { headers: { 'User-Agent': 'Mozilla/5.0 DraftCasterRefresh/1.0' }, redirect: 'follow' });
  if (!res.ok) throw new Error('Tankathon fetch failed: ' + res.status);
  const html = await res.text();
  const picks = parse(html);
  const today = new Date().toISOString().slice(0, 10);
  const snapshot = {
    source: URL,
    fetched: today,
    picks,
    url: URL,
    role: 'draft_order_only',
    note: 'Full 7-round order fetched live from Tankathon. Order and pick ownership only. Tankathon big board is not used for consensus ranks. data.json applies tools/order-overrides.js after this snapshot, including the Aug. 30, 2026 Nathan Thomas trade that moves NE original Round 7 pick from HOU to DAL.'
  };
  const out = path.join(ROOT, 'data/snapshots', `tankathon-order-${today}.json`);
  fs.writeFileSync(out, JSON.stringify(snapshot, null, 2) + '\n');
  const sourcesPath = path.join(ROOT, 'data/sources.json');
  let sourcesRaw = fs.readFileSync(sourcesPath, 'utf8');
  const snapRel = path.relative(ROOT, out).replace(/\\/g, '/');
  sourcesRaw = sourcesRaw.replace(
    /("id": "tankathon-order"[\s\S]*?"last_updated": ")[^"]+("[\s\S]*?"snapshot": ")[^"]+"/,
    `$1${today}$2${snapRel}"`
  );
  sourcesRaw = sourcesRaw.replace(/("updated": ")[^"]+"/, `$1${today}"`);
  fs.writeFileSync(sourcesPath, sourcesRaw);

  const dataPath = path.join(ROOT, 'data.json');
  if (fs.existsSync(dataPath)) {
    const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
    const byPick = new Map(picks.map(p => [p.o, p]));
    for (const pick of data.picks) {
      const live = byPick.get(pick.o);
      if (!live) throw new Error('Tankathon snapshot missing pick ' + pick.o);
      pick.team = live.team;
      pick.orig = live.orig;
      pick.r = live.r;
      if (typeof live.comp === 'boolean') pick.comp = live.comp;
    }
    applyOrderOverrides(data.picks);
    fs.writeFileSync(dataPath, JSON.stringify(data));
  }

  console.log('Wrote', path.relative(ROOT, out), 'picks', picks.length);
  for (const ov of ORDER_OVERRIDES) {
    console.log('Applied override Round', ov.r, ov.team, 'via', ov.orig + ':', ov.note);
  }
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
