#!/usr/bin/env node
// Monthly Google Search Console harvest check for nfldraftcaster.com.
// Live harvests are pulled with Search Console access, then saved under data/search-console/.
// This script never invents clicks, impressions, queries, or index status.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'data', 'search-console');
const LATEST = path.join(DIR, 'latest.json');
const MAX_AGE_DAYS = 40;
const PROPERTY = 'sc-domain:nfldraftcaster.com';
const REQUIRED_PAGES = [
  'https://nfldraftcaster.com/',
  'https://nfldraftcaster.com/news/',
  'https://nfldraftcaster.com/about/',
  'https://nfldraftcaster.com/privacy/',
  'https://nfldraftcaster.com/terms/',
  'https://nfldraftcaster.com/contact/',
];

const args = new Set(process.argv.slice(2));
const CHECK = args.has('--check') || args.size === 0;

function fail(msg) {
  console.error('ERROR gsc:', msg);
  process.exit(1);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function daysBetween(isoDate, now = new Date()) {
  const then = new Date(isoDate + 'T00:00:00Z');
  if (Number.isNaN(then.getTime())) return Infinity;
  return Math.floor((now.getTime() - then.getTime()) / 86400000);
}

function assertSnapshot(file, data) {
  const rel = path.relative(ROOT, file);
  if (!data || typeof data !== 'object') fail(rel + ' is not an object');
  if (data.property !== PROPERTY) fail(rel + ' property must be ' + PROPERTY);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.harvested_at || '')) fail(rel + ' harvested_at must be YYYY-MM-DD');
  if (!data.period || !data.period.start || !data.period.end) fail(rel + ' missing period.start/end');
  if (!data.totals || typeof data.totals.clicks !== 'number' || typeof data.totals.impressions !== 'number') {
    fail(rel + ' missing numeric totals.clicks and totals.impressions');
  }
  for (const key of ['queries', 'pages', 'devices', 'countries', 'daily', 'inspections']) {
    if (!Array.isArray(data[key])) fail(rel + ' missing array ' + key);
  }
  if (!data.sitemap || data.sitemap.path !== 'https://nfldraftcaster.com/sitemap.xml') {
    fail(rel + ' missing sitemap status for https://nfldraftcaster.com/sitemap.xml');
  }
  const inspected = new Set((data.inspections || []).map(row => row && row.url));
  for (const url of REQUIRED_PAGES) {
    if (!inspected.has(url)) fail(rel + ' missing URL inspection for ' + url);
  }
  const blob = JSON.stringify(data);
  if (blob.includes('\u2014')) fail(rel + ' contains an em dash');
}

function latestHarvestFiles() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR)
    .filter(name => /^harvest-\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort();
}

function check() {
  if (!fs.existsSync(LATEST)) fail('data/search-console/latest.json is missing');
  const latest = readJson(LATEST);
  assertSnapshot(LATEST, latest);
  const dated = latestHarvestFiles();
  if (!dated.length) fail('no dated harvest-YYYY-MM-DD.json snapshot found');
  const newest = dated[dated.length - 1];
  const newestPath = path.join(DIR, newest);
  const newestData = readJson(newestPath);
  assertSnapshot(newestPath, newestData);
  if (newestData.harvested_at !== latest.harvested_at) {
    fail('latest.json harvested_at does not match ' + newest);
  }
  const age = daysBetween(latest.harvested_at);
  if (age > MAX_AGE_DAYS) {
    fail(`latest Search Console harvest is ${age} days old. Run the monthly harvest and save a new snapshot.`);
  }
  console.log(`ok    gsc: ${PROPERTY} harvest ${latest.harvested_at}, ${latest.totals.impressions} impressions, ${latest.inspections.length} URL inspections`);
}

if (CHECK) check();
