#!/usr/bin/env node
// Write sitemap.xml from the static pages and every story in news/news_hub_feed.json.
'use strict';

const fs = require('fs');
const path = require('path');
const { renderSitemap } = require('../lib/sitemap');

const root = path.join(__dirname, '..');
const out = path.join(root, 'sitemap.xml');
const { xml, stories, staticCount } = renderSitemap();
fs.writeFileSync(out, xml);
console.log(`Wrote sitemap.xml with ${staticCount} static URLs and ${stories.length} news stories.`);
