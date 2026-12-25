'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SNAP_DIR = path.join(ROOT, 'data', 'snapshots');
const FETCH_DATE = '2026-12-25';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeSnapshot(file, payload) {
  ensureDir(SNAP_DIR);
  const rel = path.join('data', 'snapshots', file);
  fs.writeFileSync(path.join(ROOT, rel), JSON.stringify(payload, null, 2) + '\n');
  return rel;
}

function snapshotName(id) {
  return `${id}-${FETCH_DATE}.json`;
}

function boardSnapshot({ id, name, url, updated, fetched, coverage, fetch_status, fetch_note, players, extra }) {
  return {
    id,
    source: name,
    url,
    updated,
    fetched: fetched || FETCH_DATE,
    coverage,
    fetch_status,
    fetch_note: fetch_note || null,
    players: (players || []).map((p, i) => ({
      rank: p.rank || i + 1,
      name: p.name,
      position: p.position || null,
      school: p.school || null
    })),
    ...(extra || {})
  };
}

module.exports = {
  ROOT,
  SNAP_DIR,
  FETCH_DATE,
  writeSnapshot,
  snapshotName,
  boardSnapshot
};
