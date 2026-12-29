#!/usr/bin/env node
// Local static server that also serves DraftCaster news share pages and OG cards.
'use strict';

const { createServer } = require('http');
const { existsSync } = require('fs');
const { readFile } = require('fs/promises');
const { extname, join, normalize } = require('path');
const storyHandler = require('../api/news-story');
const ogHandler = require('../api/news-og');

const root = join(__dirname, '..');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
};

function resolveFile(urlPath) {
  let rel = decodeURIComponent((urlPath || '/').split('?')[0] || '/');
  if (rel.endsWith('/')) rel += 'index.html';
  const candidates = [rel];
  if (!extname(rel)) candidates.push(rel + '.html', rel.replace(/\/$/, '') + '/index.html');
  for (const c of candidates) {
    const file = normalize(join(root, c));
    if (!file.startsWith(root)) return null;
    if (existsSync(file) && !file.endsWith('/')) return file;
  }
  return null;
}

function wrap(handler, req, res, extraQuery) {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  req.query = Object.assign({}, extraQuery || {}, Object.fromEntries(url.searchParams.entries()));
  return handler(req, res);
}

function createNewsShareServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const og = url.pathname.match(/^\/news\/([^/]+)\/og\.png$/);
    if (og) return wrap(ogHandler, req, res, { id: decodeURIComponent(og[1]) });
    const story = url.pathname.match(/^\/news\/([^/]+)\/?$/);
    if (story && story[1] !== 'news_hub_feed.json') {
      return wrap(storyHandler, req, res, { id: decodeURIComponent(story[1]) });
    }
    const file = resolveFile(url.pathname || '/');
    if (!file) {
      res.writeHead(404).end('Not found');
      return;
    }
    try {
      const buf = await readFile(file);
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }).end(buf);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4173);
  createNewsShareServer().listen(port, '127.0.0.1', () => {
    console.log('news share server on http://127.0.0.1:' + port);
  });
}

module.exports = { createNewsShareServer };
