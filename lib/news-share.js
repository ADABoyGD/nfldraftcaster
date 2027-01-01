// Shared helpers for DraftCaster news share pages and OG cards.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FEED_PATH = path.join(ROOT, 'news/news_hub_feed.json');
const HEADSHOT_RE = /^https:\/\/a\.espncdn\.com\/i\/headshots\/college-football\/players\/full\/\d+\.png$/;
const STORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const PRODUCTION_ORIGIN = 'https://nfldraftcaster.com';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function isStoryId(id) {
  return STORY_ID_RE.test(String(id || ''));
}

function sharePath(id) {
  return '/news/' + encodeURIComponent(id) + '/';
}

function ogImagePath(id) {
  return '/news/' + encodeURIComponent(id) + '/og.png';
}

function loadFeed() {
  return JSON.parse(fs.readFileSync(FEED_PATH, 'utf8'));
}

function firstDek(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const sentence = clean.match(/^(.+?[.!?])(\s|$)/);
  return sentence ? sentence[1] : clean;
}

function clipDescription(text) {
  let clean = String(text || '')
    .replace(/\u2014/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) clean = 'DraftCaster NFL Draft news with verified sources and board context.';
  if (clean.length > 155) {
    let cut = clean.slice(0, 152).replace(/\s+\S*$/, '');
    if (cut.length < 117) cut = clean.slice(0, 152);
    clean = cut.replace(/[.,;:]+$/, '') + '...';
  }
  if (clean.length < 120) {
    const pad = ' Read the full DraftCaster story for board context and verified sources.';
    clean = (clean.replace(/[.\s]+$/, '') + '.' + pad).replace(/\s+/g, ' ').trim();
    if (clean.length > 155) {
      clean = clean.slice(0, 152).replace(/\s+\S*$/, '').replace(/[.,;:]+$/, '') + '...';
    }
  }
  return clean;
}

function validHeadshots(media) {
  return (((media || {}).headshots) || []).filter(h => h && HEADSHOT_RE.test(String(h.url || '')));
}

function normalizeStory(item, kind) {
  if (!item || !item.id) return null;
  const headline = kind === 'blog' ? (item.title || item.headline || '') : (item.headline || item.title || '');
  const body = kind === 'blog' ? (item.body_markdown || '') : (item.brief || '');
  const dekSource = kind === 'blog' ? firstDek(body) : (item.brief || '');
  return {
    kind,
    id: item.id,
    headline: String(headline).replace(/\u2014/g, ', '),
    category: kind === 'blog' ? ((item.tags && item.tags[0]) || 'Column') : (item.category || 'News'),
    source: kind === 'blog' ? '' : (item.source || ''),
    sourceUrl: kind === 'blog' ? '' : (item.url || ''),
    published: item.published || '',
    byline: (item.byline && /Newbear Lesniewski/.test(item.byline)) ? item.byline : '',
    dek: clipDescription(dekSource),
    body: String(body).replace(/\u2014/g, ', '),
    media: item.media || {},
    headshots: validHeadshots(item.media),
  };
}

function findStory(feed, id) {
  if (!feed || !isStoryId(id)) return null;
  const brief = (feed.briefs || []).find(row => row && row.id === id);
  if (brief) return normalizeStory(brief, 'brief');
  const blog = (feed.blogs || []).find(row => row && row.id === id);
  if (blog) return normalizeStory(blog, 'blog');
  return null;
}

function requestOrigin(req) {
  const headers = (req && req.headers) || {};
  const host = String(headers['x-forwarded-host'] || headers.host || '').split(',')[0].trim();
  if (!host) return PRODUCTION_ORIGIN;
  const protoHeader = String(headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = protoHeader || (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  return proto + '://' + host;
}

function queryId(req) {
  if (req && req.query && req.query.id) return String(req.query.id);
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.searchParams.get('id')) return url.searchParams.get('id');
    const og = url.pathname.match(/\/news\/([^/]+)\/og\.png$/);
    if (og) return decodeURIComponent(og[1]);
    const story = url.pathname.match(/\/news\/([^/]+)\/?$/);
    if (story) return decodeURIComponent(story[1]);
  } catch (_) {}
  return '';
}

function analyticsSnippet() {
  return `<script>
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
</script>
<script defer src="/_vercel/insights/script.js"></script>`;
}

function storyParagraphs(body) {
  return String(body || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map(part => part.replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function renderStoryHtml(story, origin) {
  const shareUrl = origin + sharePath(story.id);
  const imageUrl = origin + ogImagePath(story.id);
  const title = story.headline + ' | NFL Draft News';
  const desc = story.dek;
  const imageAlt = story.headshots[0]
    ? (story.headshots[0].alt || story.headshots[0].name + ' headshot')
    : story.headline;
  const shot = story.headshots[0];
  const shotHtml = shot
    ? `<img src="${escapeHtml(shot.url)}" alt="${escapeHtml(shot.alt || shot.name || story.headline)}" width="160" height="160">`
    : '';
  const paragraphs = storyParagraphs(story.body);
  const bodyHtml = (paragraphs.length ? paragraphs : [story.dek])
    .map(part => `<p>${escapeHtml(part)}</p>`)
    .join('');
  const sourceHtml = story.sourceUrl
    ? `<p>Source: <a href="${escapeHtml(story.sourceUrl)}">${escapeHtml(story.source || story.sourceUrl)}</a></p>`
    : (story.source ? `<p>Source: ${escapeHtml(story.source)}</p>` : '');
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'NewsArticle',
        headline: story.headline,
        description: desc,
        datePublished: story.published || undefined,
        image: [imageUrl],
        mainEntityOfPage: shareUrl,
        ...(story.byline ? { author: { '@type': 'Person', name: story.byline } } : {}),
        publisher: { '@id': PRODUCTION_ORIGIN + '/#organization' },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'DraftCaster', item: PRODUCTION_ORIGIN + '/' },
          { '@type': 'ListItem', position: 2, name: 'NFL Draft News', item: PRODUCTION_ORIGIN + '/news/' },
          { '@type': 'ListItem', position: 3, name: story.headline, item: shareUrl },
        ],
      },
    ],
  };

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc)}">
<meta name="robots" content="index, follow">
<link rel="canonical" href="${escapeHtml(shareUrl)}">
<meta property="og:type" content="article"><meta property="og:site_name" content="NFL DraftCaster"><meta property="og:title" content="${escapeHtml(story.headline)}"><meta property="og:description" content="${escapeHtml(desc)}"><meta property="og:url" content="${escapeHtml(shareUrl)}"><meta property="og:image" content="${escapeHtml(imageUrl)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${escapeHtml(imageAlt)}">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${escapeHtml(story.headline)}"><meta name="twitter:description" content="${escapeHtml(desc)}"><meta name="twitter:image" content="${escapeHtml(imageUrl)}">
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
<link rel="icon" type="image/jpeg" href="/assets/draftcaster-icon.jpg"><link rel="apple-touch-icon" href="/assets/draftcaster-icon.jpg">
<link rel="stylesheet" href="/css/embeds.css"><link rel="stylesheet" href="/css/news-central.css">
<style>*{box-sizing:border-box}html,body{max-width:100%;overflow-x:clip}a{color:#17365c}</style>
${analyticsSnippet()}
</head>
<body class="news-page">
<header class="news-nav"><a href="/">DraftCaster Simulator</a><nav><a href="/draft-order/">Draft Order</a> · <a href="/news/">NFL Draft News</a> · <a href="/about/">About</a> · <a href="/feedback/">Feedback</a> · <a href="/contact/">Contact</a></nav></header>
<main>
<h1 class="news-page-title">${escapeHtml(story.headline)}</h1>
<section class="news-static news-share-fallback" aria-label="Story preview">
<p class="nc-kicker"><span>${escapeHtml(story.category)}</span></p>
${shotHtml}
${bodyHtml}
${sourceHtml}
<p><a href="/news/#story-${escapeHtml(encodeURIComponent(story.id))}">Open this story in NFL Draft News</a></p>
</section>
<section id="newsCentral" aria-label="NFL Draft News"></section>
<footer class="sitefoot"><nav><a href="/">Simulator</a> · <a href="/draft-order/">Draft Order</a> · <a href="/news/">NFL Draft News</a> · <a href="/about/">About</a> · <a href="/privacy/">Privacy</a> · <a href="/terms/">Terms</a> · <a href="/contact/">Contact</a> · <a href="/feedback/">Feedback</a></nav><div>DraftCaster is an independent fan simulator, not affiliated with the NFL or any team. Built by 32Nation.</div></footer>
</main>
<script>window.DC_NEWS_STORY_ID=${JSON.stringify(story.id)};</script>
<script src="/js/embeds.js" defer></script><script src="/js/news-central.js" defer></script><script src="/js/analytics.js" defer></script>
</body></html>`;
}

function renderNotFoundHtml(origin) {
  const desc = 'That DraftCaster news story is not in the current feed. Browse the latest NFL Draft headlines and verified prospect news.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Story not found | NFL Draft News</title>
<meta name="description" content="${escapeHtml(desc)}">
<meta name="robots" content="noindex, follow">
<link rel="canonical" href="${escapeHtml(origin + '/news/')}">
<meta property="og:type" content="website"><meta property="og:site_name" content="NFL DraftCaster"><meta property="og:title" content="Story not found | NFL Draft News"><meta property="og:description" content="${escapeHtml(desc)}"><meta property="og:url" content="${escapeHtml(origin + '/news/')}"><meta property="og:image" content="${escapeHtml(PRODUCTION_ORIGIN + '/assets/draftcaster-og.jpg')}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="Story not found | NFL Draft News"><meta name="twitter:description" content="${escapeHtml(desc)}"><meta name="twitter:image" content="${escapeHtml(PRODUCTION_ORIGIN + '/assets/draftcaster-og.jpg')}">
<link rel="icon" type="image/jpeg" href="/assets/draftcaster-icon.jpg">
${analyticsSnippet()}
</head>
<body class="news-page">
<main>
<h1>Story not found</h1>
<p>${escapeHtml(desc)}</p>
<p><a href="/news/">Back to NFL Draft News</a></p>
</main>
</body></html>`;
}

function send(res, status, headers, body) {
  if (res && typeof res.status === 'function') {
    res.status(status);
    for (const [key, value] of Object.entries(headers || {})) res.setHeader(key, value);
    res.end(body);
    return;
  }
  if (res && typeof res.writeHead === 'function') {
    res.writeHead(status, headers);
    res.end(body);
  }
}

module.exports = {
  ROOT,
  FEED_PATH,
  HEADSHOT_RE,
  PRODUCTION_ORIGIN,
  escapeHtml,
  isStoryId,
  sharePath,
  ogImagePath,
  loadFeed,
  clipDescription,
  validHeadshots,
  findStory,
  requestOrigin,
  queryId,
  storyParagraphs,
  renderStoryHtml,
  renderNotFoundHtml,
  send,
};
