// Shared JSON store for Live User ADP and private lobbies.
// Uses Vercel Blob when BLOB_READ_WRITE_TOKEN is set, otherwise an in-memory map.

const memory = global.__NFLDC_BLOB_MEMORY__ || (global.__NFLDC_BLOB_MEMORY__ = new Map());

function blobEnabled() {
  return !!process.env.BLOB_READ_WRITE_TOKEN;
}

async function blobSdk() {
  return require('@vercel/blob');
}

async function readJson(pathname) {
  if (!blobEnabled()) {
    if (!memory.has(pathname)) return null;
    return JSON.parse(memory.get(pathname));
  }
  const { get, head } = await blobSdk();
  try {
    const result = await get(pathname, { access: 'public', useCache: false });
    if (result && result.stream) {
      const text = await new Response(result.stream).text();
      return text ? JSON.parse(text) : null;
    }
  } catch (err) {
    const msg = String(err && err.message || err);
    if (!/not found|404|BlobNotFound/i.test(msg)) {
      try {
        const meta = await head(pathname);
        if (meta && meta.url) {
          const res = await fetch(meta.url, { cache: 'no-store' });
          if (res.ok) return await res.json();
        }
      } catch (_) {}
    }
  }
  return null;
}

async function writeJson(pathname, doc) {
  const body = JSON.stringify(doc);
  if (!blobEnabled()) {
    memory.set(pathname, body);
    return doc;
  }
  const { put } = await blobSdk();
  await put(pathname, body, {
    access: 'public',
    allowOverwrite: true,
    contentType: 'application/json',
  });
  return doc;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(status).json(payload);
    return;
  }
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string' && req.body) {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks.map(c => Buffer.isBuffer(c) ? c : Buffer.from(c))).toString('utf8');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

function requestUrl(req) {
  try {
    return new URL(req.url || '/', 'http://localhost');
  } catch {
    return new URL('/', 'http://localhost');
  }
}

function queryParam(req, key) {
  if (req.query && req.query[key] != null) return String(req.query[key]);
  return requestUrl(req).searchParams.get(key);
}

module.exports = {
  blobEnabled,
  readJson,
  writeJson,
  sendJson,
  readBody,
  queryParam,
};
