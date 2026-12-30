// Build the public sitemap from the static pages plus every published news story.
'use strict';

const { PRODUCTION_ORIGIN, isStoryId, loadFeed, sharePath } = require('./news-share');

const STATIC_URLS = [
  { path: '/', lastmod: '2026-12-26', changefreq: 'daily', priority: '1.0' },
  { path: '/draft-order/', lastmod: '2026-12-28', changefreq: 'daily', priority: '0.9' },
  { path: '/news/', lastmod: '2026-12-26', changefreq: 'daily', priority: '0.9' },
  { path: '/about/', lastmod: '2026-12-24', changefreq: 'monthly', priority: '0.5' },
  { path: '/privacy/', lastmod: '2026-12-24', changefreq: 'yearly', priority: '0.3' },
  { path: '/terms/', lastmod: '2026-12-24', changefreq: 'yearly', priority: '0.3' },
  { path: '/contact/', lastmod: '2026-12-24', changefreq: 'monthly', priority: '0.4' },
  { path: '/feedback/', lastmod: '2026-12-27', changefreq: 'monthly', priority: '0.5' },
];

function storyLastmod(published) {
  const match = String(published || '').match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function publishedStories(feed) {
  const rows = [];
  const seen = new Set();
  for (const item of [...(feed.briefs || []), ...(feed.blogs || [])]) {
    if (!item || !isStoryId(item.id) || seen.has(item.id)) continue;
    const lastmod = storyLastmod(item.published);
    if (!lastmod) {
      throw new Error('news story ' + item.id + ' is missing a published date for the sitemap');
    }
    seen.add(item.id);
    rows.push({
      id: item.id,
      path: sharePath(item.id),
      lastmod,
      changefreq: 'weekly',
      priority: '0.7',
    });
  }
  rows.sort((a, b) => b.lastmod.localeCompare(a.lastmod) || a.id.localeCompare(b.id));
  return rows;
}

function urlEntry(loc, lastmod, changefreq, priority) {
  return `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod><changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`;
}

function renderSitemap(feed) {
  const stories = publishedStories(feed || loadFeed());
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const entry of STATIC_URLS) {
    lines.push(urlEntry(PRODUCTION_ORIGIN + entry.path, entry.lastmod, entry.changefreq, entry.priority));
  }
  for (const story of stories) {
    lines.push(urlEntry(PRODUCTION_ORIGIN + story.path, story.lastmod, story.changefreq, story.priority));
  }
  lines.push('</urlset>', '');
  return { xml: lines.join('\n'), stories, staticCount: STATIC_URLS.length };
}

module.exports = {
  STATIC_URLS,
  storyLastmod,
  publishedStories,
  renderSitemap,
};
