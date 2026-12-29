// Dynamic 1200x630 OG image for /news/<id>/og.png
'use strict';

const { loadFeed, findStory, requestOrigin, queryId, send } = require('../lib/news-share');
const { renderOgPng } = require('../lib/news-og');

module.exports = async function handler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    send(res, 204, {}, '');
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    send(res, 405, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed');
    return;
  }

  const origin = requestOrigin(req);
  const id = queryId(req);
  try {
    const story = findStory(loadFeed(), id);
    if (!story) {
      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Story not found');
      return;
    }
    const png = await renderOgPng(story, origin);
    send(res, 200, {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
    }, method === 'HEAD' ? '' : png);
  } catch (err) {
    send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Share image unavailable');
  }
};
