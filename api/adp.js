// Live User ADP for the 2027 mock draft class.
const { readJson, writeJson, sendJson, readBody } = require('./_blob-store');

const ADP_PATH = 'adp/2027.json';

function emptyDoc() {
  return { totalDrafts: 0, updatedAt: null, players: {} };
}

function publicDoc(doc) {
  const src = doc && typeof doc === 'object' ? doc : emptyDoc();
  return {
    totalDrafts: Number(src.totalDrafts) || 0,
    updatedAt: src.updatedAt || null,
    players: src.players && typeof src.players === 'object' ? src.players : {},
  };
}

function validatePicks(picks) {
  if (!Array.isArray(picks) || picks.length < 1 || picks.length > 260) {
    return 'picks must be an array of 1 to 260 selections';
  }
  for (const row of picks) {
    if (!row || typeof row !== 'object') return 'each pick must be an object';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!name || name.length > 80) return 'each pick needs a trimmed name of 80 characters or fewer';
    const pick = row.pick;
    if (!Number.isInteger(pick) || pick < 1 || pick > 260) return 'each pick number must be an integer from 1 to 260';
  }
  return null;
}

function mergeDraft(doc, picks) {
  const next = publicDoc(doc);
  const seen = new Set();
  for (const row of picks) {
    const name = row.name.trim();
    if (seen.has(name)) continue;
    seen.add(name);
    const prev = next.players[name] || { avgPick: 0, count: 0, minPick: row.pick, maxPick: row.pick };
    const count = (Number(prev.count) || 0) + 1;
    const avgPick = (((Number(prev.avgPick) || 0) * (Number(prev.count) || 0)) + row.pick) / count;
    next.players[name] = {
      avgPick: Math.round(avgPick * 10) / 10,
      count,
      minPick: Math.min(Number(prev.minPick) || row.pick, row.pick),
      maxPick: Math.max(Number(prev.maxPick) || row.pick, row.pick),
    };
  }
  next.totalDrafts = (Number(next.totalDrafts) || 0) + 1;
  next.updatedAt = new Date().toISOString();
  return next;
}

module.exports = async function handler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  try {
    if (method === 'GET') {
      const doc = publicDoc(await readJson(ADP_PATH));
      sendJson(res, 200, doc.totalDrafts ? doc : emptyDoc());
      return;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const error = validatePicks(body && body.picks);
      if (error) {
        sendJson(res, 400, { ok: false, error });
        return;
      }
      const current = publicDoc(await readJson(ADP_PATH));
      const next = mergeDraft(current.totalDrafts ? current : emptyDoc(), body.picks);
      await writeJson(ADP_PATH, next);
      sendJson(res, 200, { ok: true, totalDrafts: next.totalDrafts, updatedAt: next.updatedAt });
      return;
    }
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: 'ADP store unavailable' });
  }
};
