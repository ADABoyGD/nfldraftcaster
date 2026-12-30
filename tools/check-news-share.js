#!/usr/bin/env node
// Verify crawler-visible news share pages, OG cards, and share-link helpers.
'use strict';

const { spawnSync } = require('child_process');
const { existsSync, readFileSync } = require('fs');
const { join } = require('path');
const { createNewsShareServer } = require('./news-share-server');
const { loadFeed, findStory, clipDescription } = require('../lib/news-share');

const root = join(__dirname, '..');
const errors = [];
const fail = m => errors.push(m);

function pngSize(buf) {
  if (!buf || buf.length < 24 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function fetchBuf(url, ua) {
  const res = await fetch(url, { headers: ua ? { 'User-Agent': ua } : {} });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf, text: buf.toString('utf8') };
}

async function main() {
  if (!existsSync(join(root, 'assets/draftcaster-icon.jpg'))) {
    const decoded = spawnSync(process.execPath, [join(root, 'tools/decode-assets.js')], { cwd: root, encoding: 'utf8' });
    if (decoded.status !== 0) fail('decode-assets failed before share checks');
  }

  const newsJs = readFileSync(join(root, 'js/news-central.js'), 'utf8');
  if (!newsJs.includes('storyShareUrl') || !newsJs.includes('/news/')) fail('news-central.js must build /news/<id>/ share URLs');
  if (!newsJs.includes('data-share-story') || !newsJs.includes('data-copy-story')) fail('news-central.js must render Share and Copy link buttons');
  if (!newsJs.includes('#news/') || !newsJs.includes('story-')) fail('news-central.js must keep existing hash story URLs working');

  const feed = loadFeed();
  const story = findStory(feed, '2026-12-28-08');
  if (!story) fail('story 2026-12-28-08 missing from news_hub_feed.json');
  const fallback = (feed.briefs || []).map(b => findStory(feed, b.id)).find(s => s && !s.headshots.length);
  if (story) {
    const desc = clipDescription(story.dek);
    if (desc.length < 120 || desc.length > 155) fail('share description length must be 120-155, got ' + desc.length);
  }

  const server = createNewsShareServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = 'http://127.0.0.1:' + port;

  try {
    for (const ua of ['Twitterbot/1.0', 'facebookexternalhit/1.1']) {
      const page = await fetchBuf(origin + '/news/2026-12-28-08/', ua);
      if (page.res.status !== 200) fail(ua + ' share page HTTP ' + page.res.status);
      const html = page.text;
      const need = [
        'og:title',
        'og:description',
        'og:image',
        'og:url',
        'twitter:card',
        'summary_large_image',
        'twitter:title',
        'twitter:description',
        'twitter:image',
        'LSU EDGE Princewill Umanmielen Officially Declares for 2027 NFL Draft',
        origin + '/news/2026-12-28-08/',
        origin + '/news/2026-12-28-08/og.png',
        'window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };',
        'src="/_vercel/insights/script.js"',
      ];
      for (const bit of need) {
        if (!html.includes(bit)) fail(ua + ' share HTML missing ' + bit);
      }
      if (html.includes('\u2014')) fail(ua + ' share HTML contains an em dash');
      if (!html.includes('index, follow')) fail(ua + ' share HTML missing index, follow');
      if (!html.includes('rel="canonical" href="' + origin + '/news/2026-12-28-08/"')) fail(ua + ' share HTML canonical is not the story URL');
      if (!html.includes('Day 2 mix')) fail(ua + ' share HTML is missing the full story body');
    }

    const hashHome = await fetchBuf(origin + '/');
    if (hashHome.res.status !== 200) fail('homepage hash host HTTP ' + hashHome.res.status);

    const img = await fetchBuf(origin + '/news/2026-12-28-08/og.png', 'Twitterbot/1.0');
    if (img.res.status !== 200) fail('OG image HTTP ' + img.res.status);
    if (!String(img.res.headers.get('content-type') || '').includes('image/png')) fail('OG image content-type must be image/png');
    const size = pngSize(img.buf);
    if (!size || size.width !== 1200 || size.height !== 630) fail('OG image must be 1200x630');
    if (img.buf.length < 20000) fail('OG image looks too small to include a headshot card');

    if (fallback) {
      const card = await fetchBuf(origin + '/news/' + fallback.id + '/og.png');
      const cardSize = pngSize(card.buf);
      if (card.res.status !== 200 || !cardSize || cardSize.width !== 1200 || cardSize.height !== 630) {
        fail('fallback OG card failed for ' + fallback.id);
      }
    }

    const missing = await fetchBuf(origin + '/news/not-a-real-story/');
    if (missing.res.status !== 404) fail('unknown story should 404');
  } finally {
    server.close();
  }

  if (errors.length) {
    for (const e of errors) console.log('ERROR news-share:', e);
    process.exit(1);
  }
  console.log('ok    news share: /news/<id>/ meta, OG cards, hash compatibility');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
