#!/usr/bin/env node
// SEO verification for the NFL DraftCaster site. npm run build && node tools/check-seo.js
const fs = require('fs');
const path = require('path');
const { loadFeed, findStory, renderStoryHtml, escapeHtml, PRODUCTION_ORIGIN } = require('../lib/news-share');
const { renderSitemap, publishedStories } = require('../lib/sitemap');

const root = path.join(__dirname, '..');
const ORIGIN = 'https://nfldraftcaster.com';
const errors = [];
const fail = m => errors.push(m);

const robotsPath = path.join(root, 'robots.txt');
if (!fs.existsSync(robotsPath)) fail('robots.txt is missing');

const robots = fs.existsSync(robotsPath) ? fs.readFileSync(robotsPath, 'utf8') : '';
if (robots) {
  if (!/User-agent:\s*\*/i.test(robots)) fail('robots.txt missing User-agent: *');
  if (!/Allow:\s*\//i.test(robots)) fail('robots.txt missing Allow: /');
  if (!/Disallow:\s*\/api\//i.test(robots)) fail('robots.txt missing Disallow: /api/');
  if (!robots.includes(`Sitemap: ${ORIGIN}/sitemap.xml`)) fail('robots.txt missing Sitemap line for https://nfldraftcaster.com/sitemap.xml');
}

const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const vercelJsonRaw = fs.existsSync(path.join(root, 'vercel.json')) ? fs.readFileSync(path.join(root, 'vercel.json'), 'utf8') : '';
if (!String((packageJson.scripts || {}).build || '').includes('tools/generate-sitemap.js')) {
  fail('package.json build script must regenerate sitemap.xml from the news feed');
}
if (!vercelJsonRaw.includes('tools/generate-sitemap.js')) {
  fail('vercel.json buildCommand must regenerate sitemap.xml from the news feed');
}
if (!fs.existsSync(path.join(root, 'tools/generate-sitemap.js'))) fail('tools/generate-sitemap.js is missing');

let feed = null;
try {
  feed = loadFeed();
} catch (err) {
  fail('news feed could not be read for sitemap checks: ' + err.message);
}

let sitemap = '';
let locs = [];
if (feed) {
  let generated;
  try {
    generated = renderSitemap(feed);
  } catch (err) {
    fail(err.message);
  }
  if (generated) {
    sitemap = generated.xml;
    locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
    if (!sitemap.startsWith('<?xml')) fail('generated sitemap is not XML');
    if (!sitemap.includes('<urlset')) fail('generated sitemap missing urlset');
    if (sitemap.includes('www.nfldraftcaster.com')) fail('generated sitemap still uses www.nfldraftcaster.com');
    if (/\/api\//.test(sitemap)) fail('generated sitemap includes /api/');
    if (/\/tools\//.test(sitemap)) fail('generated sitemap includes /tools/');
    if (/\.json/.test(sitemap)) fail('generated sitemap includes a JSON data file');
    if (/game\.html|iframe/i.test(sitemap)) fail('generated sitemap includes a raw iframe target');
    if (!locs.length) fail('generated sitemap has no loc entries');
    if (!/<lastmod>/.test(sitemap) || !/<changefreq>/.test(sitemap) || !/<priority>/.test(sitemap)) {
      fail('generated sitemap missing lastmod, changefreq, or priority');
    }

    const required = ['/', '/draft-order/', '/news/', '/about/', '/privacy/', '/terms/', '/contact/', '/feedback/'];
    for (const p of required) {
      if (!locs.includes(ORIGIN + p)) fail(`generated sitemap missing ${p}`);
    }

    for (const loc of locs) {
      if (!loc.startsWith(ORIGIN + '/')) fail(`generated sitemap loc is not on ${ORIGIN}: ${loc}`);
      const block = sitemap.split('<url>').find(chunk => chunk.includes(`<loc>${loc}</loc>`)) || '';
      if (!/<lastmod>[^<]+<\/lastmod>/.test(block)) fail(`generated sitemap ${loc} missing lastmod`);
      if (!/<changefreq>[^<]+<\/changefreq>/.test(block)) fail(`generated sitemap ${loc} missing changefreq`);
      if (!/<priority>[^<]+<\/priority>/.test(block)) fail(`generated sitemap ${loc} missing priority`);
      const urlPath = loc.slice(ORIGIN.length);
      if (/^\/news\/[^/]+\/$/.test(urlPath) && urlPath !== '/news/') continue;
      const file = urlPath === '/' ? path.join(root, 'index.html') : path.join(root, urlPath.replace(/\/$/, ''), 'index.html');
      if (!fs.existsSync(file)) fail(`generated sitemap URL has no HTML page: ${loc} -> ${file}`);
    }

    const stories = publishedStories(feed);
    if (!stories.length) fail('news feed has no published stories for the sitemap');
    for (const story of stories) {
      const loc = ORIGIN + story.path;
      if (!locs.includes(loc)) fail(`generated sitemap missing news story ${loc}`);
      const block = sitemap.split('<url>').find(chunk => chunk.includes(`<loc>${loc}</loc>`)) || '';
      if (!block.includes(`<lastmod>${story.lastmod}</lastmod>`)) fail(`generated sitemap ${loc} lastmod should be ${story.lastmod}`);
      const rendered = findStory(feed, story.id);
      if (!rendered) {
        fail('sitemap story is not renderable: ' + story.id);
        continue;
      }
      const html = renderStoryHtml(rendered, PRODUCTION_ORIGIN);
      const canonical = PRODUCTION_ORIGIN + story.path;
      if (!html.includes('<meta name="robots" content="index, follow">')) fail(story.id + ' story HTML is not index, follow');
      if (!html.includes(`<link rel="canonical" href="${canonical}">`)) fail(story.id + ' story HTML canonical is not ' + canonical);
      if (!html.includes('<h1')) fail(story.id + ' story HTML missing h1');
      const bodyBit = String(rendered.body || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (bodyBit && !html.includes(escapeHtml(bodyBit))) {
        fail(story.id + ' story HTML is missing the published story body');
      }
      if (/noindex/i.test(html)) fail(story.id + ' story HTML contains noindex');
    }
  }
}

const walk = dir => fs.readdirSync(dir).flatMap(name => {
  if (name === '.git' || name === 'node_modules') return [];
  const f = path.join(dir, name);
  return fs.statSync(f).isDirectory() ? walk(f) : [f];
});

const htmlFiles = walk(root).filter(f => f.endsWith('.html'));
const attr = (html, re) => {
  const m = html.match(re);
  return m ? m[1] : '';
};

function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function jpegSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i < buf.length - 8) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function imageSize(file) {
  return pngSize(file) || jpegSize(file);
}

const titles = new Map();
const descriptions = new Map();

for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  const rel = path.relative(root, file);
  const title = attr(html, /<title>([^<]+)<\/title>/i);
  const desc = attr(html, /<meta name="description" content="([^"]*)"/i);
  const canonical = attr(html, /<link rel="canonical" href="([^"]+)"/i);
  const ogTitle = attr(html, /<meta property="og:title" content="([^"]*)"/i);
  const ogDesc = attr(html, /<meta property="og:description" content="([^"]*)"/i);
  const ogType = attr(html, /<meta property="og:type" content="([^"]*)"/i);
  const ogUrl = attr(html, /<meta property="og:url" content="([^"]*)"/i);
  const ogSite = attr(html, /<meta property="og:site_name" content="([^"]*)"/i);
  const ogImage = attr(html, /<meta property="og:image" content="([^"]*)"/i);
  const ogW = attr(html, /<meta property="og:image:width" content="([^"]*)"/i);
  const ogH = attr(html, /<meta property="og:image:height" content="([^"]*)"/i);
  const twCard = attr(html, /<meta name="twitter:card" content="([^"]*)"/i);
  const twTitle = attr(html, /<meta name="twitter:title" content="([^"]*)"/i);
  const twDesc = attr(html, /<meta name="twitter:description" content="([^"]*)"/i);
  const twImage = attr(html, /<meta name="twitter:image" content="([^"]*)"/i);

  if (!title) fail(`${rel} missing <title>`);
  if (!desc) fail(`${rel} missing meta description`);
  if (!canonical) fail(`${rel} missing canonical`);
  if (canonical && !canonical.startsWith(ORIGIN)) fail(`${rel} canonical is not ${ORIGIN}: ${canonical}`);
  if (canonical && canonical.includes('www.nfldraftcaster.com')) fail(`${rel} canonical still uses www`);
  if (!ogTitle) fail(`${rel} missing og:title`);
  if (!ogDesc) fail(`${rel} missing og:description`);
  if (!ogType) fail(`${rel} missing og:type`);
  if (!ogUrl) fail(`${rel} missing og:url`);
  if (!ogSite) fail(`${rel} missing og:site_name`);
  if (!ogImage) fail(`${rel} missing og:image`);
  if (ogW !== '1200') fail(`${rel} og:image:width must be 1200`);
  if (ogH !== '630') fail(`${rel} og:image:height must be 630`);
  if (twCard !== 'summary_large_image') fail(`${rel} twitter:card must be summary_large_image`);
  if (!twTitle) fail(`${rel} missing twitter:title`);
  if (!twDesc) fail(`${rel} missing twitter:description`);
  if (!twImage) fail(`${rel} missing twitter:image`);
  if (!/<h1[\s>]/i.test(html)) fail(`${rel} missing <h1>`);
  if (canonical && ogUrl && canonical !== ogUrl) fail(`${rel} og:url does not match canonical`);
  if (!html.includes('window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };')) {
    fail(`${rel} missing Vercel Web Analytics queue snippet`);
  }
  if (!html.includes('src="/_vercel/insights/script.js"')) {
    fail(`${rel} missing Vercel Web Analytics script /_vercel/insights/script.js`);
  }

  if (title) {
    if (titles.has(title)) fail(`duplicate title "${title}" on ${rel} and ${titles.get(title)}`);
    else titles.set(title, rel);
  }
  if (desc) {
    if (descriptions.has(desc)) fail(`duplicate description on ${rel} and ${descriptions.get(desc)}`);
    else descriptions.set(desc, rel);
  }

  if (ogImage) {
    if (/\.svg(\?|$)/i.test(ogImage) || /\.webp(\?|$)/i.test(ogImage)) fail(`${rel} og:image must be a local PNG or JPG, not SVG or WebP: ${ogImage}`);
    if (!/\.(png|jpe?g)(\?|$)/i.test(ogImage)) fail(`${rel} og:image must be a PNG or JPG: ${ogImage}`);
    if (ogImage.startsWith(ORIGIN + '/')) {
      const imgPath = path.join(root, ogImage.slice((ORIGIN + '/').length).split('?')[0]);
      if (!fs.existsSync(imgPath)) fail(`${rel} og:image file missing: ${ogImage}`);
      else {
        const size = imageSize(imgPath);
        if (!size) fail(`${rel} og:image is not a PNG or JPG: ${imgPath}`);
        else if (size.width !== 1200 || size.height !== 630) fail(`${rel} og:image is ${size.width}x${size.height}, expected 1200x630`);
      }
    } else {
      fail(`${rel} og:image is not a local nfldraftcaster.com asset: ${ogImage}`);
    }
  }

  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (!blocks.length) fail(`${rel} missing JSON-LD`);
  for (const b of blocks) {
    try {
      const data = JSON.parse(b[1]);
      const types = JSON.stringify(data);
      if (rel === 'index.html') {
        if (!/"@type":"WebSite"/.test(types) && !/"@type": "WebSite"/.test(types)) fail('index.html JSON-LD missing WebSite');
        if (!/"WebApplication"/.test(types)) fail('index.html JSON-LD missing WebApplication');
        if (!/"Dataset"/.test(types)) fail('index.html JSON-LD missing Dataset');
        if (!/"ItemList"/.test(types)) fail('index.html JSON-LD missing ItemList');
      } else if (!/"BreadcrumbList"/.test(types)) {
        fail(`${rel} JSON-LD missing BreadcrumbList`);
      }
    } catch (e) {
      fail(`${rel} JSON-LD parse failed: ${e.message}`);
    }
  }
}

const vercelJsonPath = path.join(root, 'vercel.json');
if (!fs.existsSync(vercelJsonPath)) fail('vercel.json is missing');
else {
  const vercelJson = fs.readFileSync(vercelJsonPath, 'utf8');
  if (/Content-Security-Policy/i.test(vercelJson) && !/\/_vercel\/insights/.test(vercelJson)) {
    fail('vercel.json sets Content-Security-Policy without allowing /_vercel/insights');
  }
  if (/script-src[^"]*'none'/.test(vercelJson)) fail('vercel.json CSP blocks scripts');
}

if (errors.length) {
  for (const e of errors) console.log('ERROR seo:', e);
  console.log(`\n${errors.length} SEO error(s)`);
  process.exit(1);
}
console.log(`ok    seo: robots.txt, sitemap.xml (${locs.length} URLs), ${htmlFiles.length} HTML files`);
