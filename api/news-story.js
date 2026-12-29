// Crawler-visible HTML for DraftCaster news share URLs: /news/<id>/
'use strict';

const {
  loadFeed,
  findStory,
  requestOrigin,
  queryId,
  renderStoryHtml,
  renderNotFoundHtml,
  send,
} = require('../lib/news-share');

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
      const html = renderNotFoundHtml(origin);
      send(res, 404, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
      }, method === 'HEAD' ? '' : html);
      return;
    }
    const html = renderStoryHtml(story, origin);
    send(res, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
    }, method === 'HEAD' ? '' : html);
  } catch (err) {
    send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'News story unavailable');
  }
};
