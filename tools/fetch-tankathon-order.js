#!/usr/bin/env node
'use strict';

// Fetch the live Tankathon full 7-round order and write the dated snapshot.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const URL = 'https://www.tankathon.com/nfl/full-draft';
const SVG = {
  mia: 'MIA', lac: 'LAC', ten: 'TEN', phi: 'PHI', nyj: 'NYJ', no: 'NO', ari: 'ARI', atl: 'ATL',
  bal: 'BAL', tb: 'TB', lv: 'LV', hou: 'HOU', wsh: 'WAS', was: 'WAS', cle: 'CLE', dal: 'DAL',
  car: 'CAR', ne: 'NE', pit: 'PIT', nyg: 'NYG', kc: 'KC', sea: 'SEA', cin: 'CIN', min: 'MIN',
  det: 'DET', den: 'DEN', buf: 'BUF', sf: 'SF', ind: 'IND', gb: 'GB', lar: 'LAR', chi: 'CHI', jax: 'JAX'
};

function roundFor(o) {
  if (o <= 32) return 1;
  if (o <= 64) return 2;
  if (o <= 100) return 3;
  if (o <= 137) return 4;
  if (o <= 180) return 5;
  if (o <= 221) return 6;
  return 7;
}

function parse(html) {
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
    return { r: roundFor(o), o, team, orig, comp: marker.includes('Compensatory pick') };
  });
}

async function main() {
  const res = await fetch(URL, { headers: { 'User-Agent': 'Mozilla/5.0 DraftCasterRefresh/1.0' }, redirect: 'follow' });
  if (!res.ok) throw new Error('Tankathon fetch failed: ' + res.status);
  const html = await res.text();
  const picks = parse(html);
  const today = new Date().toISOString().slice(0, 10);
  const snapshot = {
    source: 'Tankathon full 7-round order',
    url: URL,
    fetched: today,
    role: 'draft_order_only',
    note: 'Order and pick ownership only. Do not use the Tankathon big board for consensus ranks.',
    picks
  };
  const out = path.join(ROOT, 'data/snapshots', `tankathon-order-${today}.json`);
  fs.writeFileSync(out, JSON.stringify(snapshot, null, 2) + '\n');
  const sourcesPath = path.join(ROOT, 'data/sources.json');
  const sources = JSON.parse(fs.readFileSync(sourcesPath, 'utf8'));
  const row = sources.sources.find(s => s.id === 'tankathon-order');
  row.snapshot = path.relative(ROOT, out);
  row.last_updated = today;
  sources.updated = today;
  fs.writeFileSync(sourcesPath, JSON.stringify(sources, null, 2) + '\n');
  console.log('Wrote', path.relative(ROOT, out), 'picks', picks.length);
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
