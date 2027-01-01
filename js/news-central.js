/* NFL Draft News. Written stories only. Lazy-loads news_hub_feed.json when the tab opens. */
(function(){
  const FEED_URL = '/news/news_hub_feed.json';
  const PAGE_SIZE = 8;
  const FEATURED_COUNT = 5;
  let feed = null, loadP = null, filter = 'All', openStoryId = null, visibleCount = PAGE_SIZE;

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function parentHash(){
    try { if (window.parent !== window) return window.parent.location.hash || ''; } catch (e) {}
    return '';
  }
  function currentHash(){
    return (location.hash || parentHash() || '').replace(/^#/, '');
  }
  function setHash(h, mode){
    const next = h ? '#' + h : '';
    const url = location.pathname + location.search + next;
    if (location.hash !== next) {
      if (mode === 'push') history.pushState({ ncNews: true, story: openStoryId || null }, '', url);
      else history.replaceState({ ncNews: true, story: openStoryId || null }, '', url);
    }
    try {
      if (window.parent !== window) {
        const p = window.parent;
        if (p.location.hash !== next) p.history.replaceState(null, '', p.location.pathname + p.location.search + next);
      }
    } catch (e) {}
  }

  function parseDate(iso){
    if (!iso) return null;
    const raw = String(iso);
    const d = new Date(raw.length === 10 ? raw + 'T12:00:00-06:00' : raw);
    return isNaN(d) ? null : d;
  }

  function fmtCT(iso){
    if (!iso) return '';
    const raw = String(iso);
    const d = parseDate(raw);
    if (!d) return raw;
    const opts = raw.length === 10
      ? { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' }
      : { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' };
    return d.toLocaleString('en-US', opts) + ' CT';
  }

  function relTime(iso){
    const d = parseDate(iso);
    if (!d) return fmtCT(iso);
    const diff = Date.now() - d.getTime();
    const mins = Math.round(diff / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return mins + 'm ago';
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    const days = Math.round(hrs / 24);
    if (days === 1) return 'Yesterday';
    if (days < 7) return days + 'd ago';
    return d.toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric' });
  }

  function publishedKey(iso){
    const raw = String(iso || '');
    return raw.length === 10 ? raw + 'T23:59:59-06:00' : raw;
  }

  function md(src){
    return String(src || '').replace(/\r/g, '').split(/\n{2,}/).map(b => {
      b = b.trim(); if (!b) return '';
      return '<p>' + esc(b).replace(/\n/g, '<br>') + '</p>';
    }).join('');
  }

  function firstDek(text){
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const sentence = clean.match(/^(.+?[.!?])(\s|$)/);
    const dek = sentence ? sentence[1] : clean;
    return dek.length > 180 ? dek.slice(0, 177).replace(/\s+\S*$/, '') + '...' : dek;
  }

  function embedsHtml(embeds){
    return window.HBWEmbeds ? window.HBWEmbeds.html(embeds) : '';
  }

  function ytId(v){
    if (window.HBWEmbeds && window.HBWEmbeds.ytId) return window.HBWEmbeds.ytId(v);
    if (!v) return '';
    if (v.youtube_id && /^[\w-]{11}$/.test(v.youtube_id)) return v.youtube_id;
    const raw = String(v.url || v.youtube_id || '');
    const m = raw.match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
    return m ? m[1] : (/^[\w-]{11}$/.test(raw) ? raw : '');
  }

  function headshotOk(url){
    return /^https:\/\/a\.espncdn\.com\/i\/headshots\/college-football\/players\/full\/\d+\.png$/.test(String(url || ''));
  }

  function headshotsHtml(media){
    const shots = ((media && media.headshots) || []).filter(h => h && headshotOk(h.url));
    if (!shots.length) return '';
    return `<div class="nc-headshots">${shots.map(h => {
      const name = h.name || 'Prospect';
      const alt = h.alt || (name + ' headshot');
      return `<figure class="nc-headshot">
        <img src="${esc(h.url)}" alt="${esc(alt)}" width="96" height="96" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.closest('figure').classList.add('is-fallback'); this.remove();">
        <span class="nc-headshot-fallback" aria-hidden="true">${esc(name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase())}</span>
        <figcaption>${esc(name)}</figcaption>
      </figure>`;
    }).join('')}</div>`;
  }

  function storyThumb(item){
    const videos = ((item.embeds || {}).videos) || [];
    for (const v of videos) {
      const id = ytId(v);
      if (id) return { kind: 'video', src: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg', alt: v.title || item.headline };
    }
    const shots = (((item.media || {}).headshots) || []).filter(h => h && headshotOk(h.url));
    if (shots[0]) return { kind: 'headshot', src: shots[0].url, alt: shots[0].alt || shots[0].name || item.headline };
    return null;
  }

  function loadTwitter(){
    const root = document.getElementById('newsCentral');
    if (window.HBWEmbeds && root) window.HBWEmbeds.bind(root);
  }

  function prospectHtml(links){
    if (!links || !links.length) return '';
    return `<div class="nc-prospects">${links.map(p => {
      const on = p.on_board !== false && p.consensus_rank;
      if (on) return `<button type="button" data-rank="${esc(p.consensus_rank)}">${esc(p.name)}</button>`;
      return `<span class="offboard">${esc(p.name)}: Not on the 300 yet</span>`;
    }).join('')}</div>`;
  }

  function normalizeStories(){
    const briefs = (feed.briefs || []).map(b => ({
      kind: 'brief',
      id: b.id,
      headline: b.headline,
      category: b.category || 'News',
      source: b.source || '',
      published: b.published,
      byline: b.byline || '',
      dek: b.brief || '',
      body: b.brief || '',
      context: b.draft_context || b.context || '',
      url: b.url || '',
      media: b.media,
      embeds: b.embeds,
      prospect_links: b.prospect_links,
      tags: b.category ? [b.category] : [],
      sources: b.url ? [b.url] : []
    }));
    const blogs = (feed.blogs || []).map(b => ({
      kind: 'blog',
      id: b.id,
      headline: b.title,
      category: (b.tags && b.tags[0]) || 'Column',
      source: '',
      published: b.published,
      byline: b.byline || '',
      dek: firstDek(b.body_markdown),
      body: b.body_markdown || '',
      context: '',
      url: (b.sources && b.sources[0]) || '',
      media: b.media,
      embeds: b.embeds,
      prospect_links: b.prospect_links,
      tags: b.tags || [],
      sources: b.sources || [],
      word_count: b.word_count
    }));
    return [...briefs, ...blogs].sort((a, b) => publishedKey(b.published).localeCompare(publishedKey(a.published)));
  }

  function matches(item){
    if (filter === 'All') return true;
    if (filter === 'On Our Board') return (item.prospect_links || []).some(p => p.on_board && p.consensus_rank);
    return item.category === filter || (item.tags || []).includes(filter);
  }

  function findStory(id){
    if (!id || !feed) return null;
    return normalizeStories().find(s => s.id === id) || null;
  }

  function storySharePath(id){
    return '/news/' + encodeURIComponent(id) + '/';
  }

  function storyShareUrl(id){
    return location.origin + storySharePath(id);
  }

  function storyIdFromPath(){
    const m = String(location.pathname || '').match(/^\/news\/([^/]+)\/?$/);
    if (!m) return '';
    const id = decodeURIComponent(m[1]);
    if (!id || id === 'index.html' || id === 'news_hub_feed.json') return '';
    return id;
  }

  function storyHref(id){
    if (document.body.classList.contains('news-page')) return storySharePath(id);
    return '#news/' + encodeURIComponent(id);
  }

  function metaLine(item, withTime){
    const bits = [];
    if (item.category) bits.push(item.category);
    if (item.source) bits.push(item.source);
    if (withTime !== false) bits.push(relTime(item.published));
    return bits.join(' · ');
  }

  function thumbHtml(item, cls){
    const thumb = storyThumb(item);
    if (!thumb) return '';
    return `<span class="${cls} ${thumb.kind === 'headshot' ? 'is-headshot' : 'is-video'}"><img src="${esc(thumb.src)}" alt="" width="120" height="68" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.parentNode.remove()"></span>`;
  }

  function heroHtml(item){
    if (!item) return '<p class="nc-status">No stories match this filter.</p>';
    const thumb = storyThumb(item);
    const media = thumb
      ? `<span class="nc-hero-media ${thumb.kind === 'headshot' ? 'is-headshot' : 'is-video'}"><img src="${esc(thumb.src)}" alt="${esc(thumb.alt)}" width="1280" height="720" decoding="async" referrerpolicy="no-referrer" onerror="this.closest('.nc-hero-media').remove(); this.closest('.nc-hero').classList.add('is-type');"></span>`
      : '';
    return `<a class="nc-hero${thumb ? '' : ' is-type'}" href="${esc(storyHref(item.id))}" data-story="${esc(item.id)}" id="story-${esc(item.id)}">
      ${media}
      <span class="nc-hero-copy">
        <span class="nc-kicker"><span>${esc(item.category)}</span><span>${esc(relTime(item.published))}</span></span>
        <strong class="nc-hero-title">${esc(item.headline)}</strong>
        <span class="nc-dek">${esc(item.dek)}</span>
        <span class="nc-hero-meta">${esc(item.source || '')}</span>
      </span>
    </a>`;
  }

  function featuredHtml(items){
    if (!items.length) return '';
    return `<section class="nc-featured" aria-label="Featured stories">${items.map(item => `
      <a class="nc-feature" href="${esc(storyHref(item.id))}" data-story="${esc(item.id)}" id="story-${esc(item.id)}">
        <span class="nc-feature-copy">
          <strong>${esc(item.headline)}</strong>
          <span class="nc-feature-dek">${esc(item.dek)}</span>
          <span class="nc-row-meta">${esc(metaLine(item))}</span>
        </span>
        ${thumbHtml(item, 'nc-feature-thumb')}
      </a>`).join('')}</section>`;
  }

  function headlineRowHtml(item){
    return `<a class="nc-headline" href="${esc(storyHref(item.id))}" data-story="${esc(item.id)}" id="story-${esc(item.id)}">
      <span class="nc-headline-copy">
        <strong>${esc(item.headline)}</strong>
        <span class="nc-row-meta">${esc(metaLine(item))}</span>
      </span>
      ${thumbHtml(item, 'nc-headline-thumb')}
    </a>`;
  }

  function headlinesHtml(items, totalLeft){
    const shown = items.slice(0, visibleCount);
    const more = items.length > shown.length;
    return `<section class="nc-headlines" aria-label="Top Headlines">
      <div class="nc-section-head"><h2>Top Headlines</h2></div>
      <div class="nc-headline-list">${shown.map(headlineRowHtml).join('') || '<p class="nc-status">More headlines will appear here.</p>'}</div>
      ${more ? `<button type="button" class="nc-more" data-more-headlines>More Headlines</button>` : ''}
    </section>`;
  }

  function chipsHtml(){
    const cats = ['All', ...(feed.categories || []), 'On Our Board'];
    return `<div class="nc-chips" role="tablist" aria-label="News filters">${cats.map(c =>
      `<button type="button" data-filter="${esc(c)}" class="${filter === c ? 'sel' : ''}">${esc(c)}</button>`
    ).join('')}</div>`;
  }

  function readerHtml(story){
    if (!story) return '';
    const byline = (story.byline && /Newbear Lesniewski/.test(story.byline)) ? `<p class="nc-reader-byline">${esc(story.byline)}</p>` : '';
    const body = story.kind === 'blog' ? md(story.body) : `<p>${esc(story.body)}</p>`;
    const context = story.context ? `<aside class="nc-context"><b>DraftCaster Context</b>${esc(story.context)}</aside>` : '';
    const sources = (story.sources || []).filter(Boolean);
    const sourceBlock = sources.length
      ? `<h3>Sources</h3><ul>${sources.map(u => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a></li>`).join('')}</ul>`
      : (story.url ? `<p><a class="nc-src" href="${esc(story.url)}" target="_blank" rel="noopener">Read at ${esc(story.source || 'the original source')}</a></p>` : '');
    return `<div class="nc-reader-layer" id="ncReaderLayer">
      <button type="button" class="nc-reader-backdrop" data-close-story aria-label="Back to Headlines"></button>
      <article class="nc-reader open" id="blog-reader" role="dialog" aria-modal="true" aria-labelledby="ncReaderTitle">
        <div class="nc-reader-bar">
          <button type="button" class="nc-back" data-close-story>Back to Headlines</button>
          <div class="nc-share">
            <button type="button" data-share-story>Share</button>
            <button type="button" class="ghost" data-copy-story>Copy link</button>
          </div>
          <span class="nc-share-status" data-share-status aria-live="polite"></span>
        </div>
        <p class="nc-kicker"><span>${esc(story.category)}</span><span>${esc(fmtCT(story.published))}</span></p>
        <h2 id="ncReaderTitle">${esc(story.headline)}</h2>
        ${byline}
        <p class="nc-reader-source">${esc(story.source || '')}</p>
        ${headshotsHtml(story.media)}
        <div class="nc-body">${body}</div>
        ${context}
        ${embedsHtml(story.embeds)}
        ${prospectHtml(story.prospect_links)}
        ${sourceBlock}
        <div class="nc-reader-bar nc-reader-bar-bottom">
          <button type="button" class="nc-back" data-close-story>Back to Headlines</button>
        </div>
      </article>
    </div>`;
  }

  function render(){
    const root = $('newsCentral');
    if (!root || !feed) return;
    const items = normalizeStories().filter(matches);
    const lead = items[0] || null;
    const rest = items.slice(1);
    const featured = rest.slice(0, FEATURED_COUNT);
    const railItems = rest.slice(FEATURED_COUNT);
    const mobileItems = rest;
    const story = openStoryId ? findStory(openStoryId) : null;
    const desktopRail = railItems.length ? railItems : rest;
    root.innerHTML = `<div class="nc-shell">
      ${chipsHtml()}
      <div class="nc-layout">
        <div class="nc-primary">
          ${heroHtml(lead)}
          ${featuredHtml(featured)}
        </div>
        <div class="nc-rail-col nc-rail-desktop">${headlinesHtml(desktopRail)}</div>
        <div class="nc-rail-col nc-rail-mobile">${headlinesHtml(mobileItems)}</div>
      </div>
    </div>` + readerHtml(story);
    document.body.classList.toggle('nc-reader-open', !!story);
    document.body.classList.add('news-ready');
    loadTwitter();
    if (story) {
      const reader = $('blog-reader');
      if (reader) reader.scrollTop = 0;
      const closeBtn = root.querySelector('[data-close-story]');
      if (closeBtn) closeBtn.focus();
    }
  }

  function loadNews(){
    if (feed) return Promise.resolve(feed);
    if (loadP) return loadP;
    loadP = fetch(FEED_URL + '?v=2026-12-26b', { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error('news_hub_feed.json HTTP ' + r.status); return r.json(); }).then(f => { feed = f; return feed; }).catch(err => {
      loadP = null;
      const root = $('newsCentral');
      if (root) root.innerHTML = '<p class="nc-status">Draft news failed to load. Refresh and try again.</p>';
      throw err;
    });
    return loadP;
  }

  function draftHasStarted(){
    return document.body.classList.contains('draft-started') || !!(window.__draftDebug && window.__draftDebug());
  }

  function storyIdFromHash(h){
    if (!h) return '';
    if (h.startsWith('news/')) return decodeURIComponent(h.slice(5));
    if (h.startsWith('story-')) return decodeURIComponent(h.slice(6));
    return '';
  }

  function bootStoryId(){
    return window.DC_NEWS_STORY_ID || storyIdFromPath() || storyIdFromHash(currentHash());
  }

  function setStoryUrl(id, mode){
    const newsPage = document.body.classList.contains('news-page');
    if (newsPage) {
      const next = id ? storySharePath(id) : '/news/';
      const url = next + location.search;
      if (location.pathname + location.search !== url) {
        if (mode === 'push') history.pushState({ ncNews: true, story: id || null }, '', url);
        else history.replaceState({ ncNews: true, story: id || null }, '', url);
      }
      return;
    }
    if (id) setHash('news/' + id, mode || 'replace');
    else setHash('news', mode || 'replace');
  }

  async function shareStory(id){
    const story = findStory(id);
    const url = storyShareUrl(id);
    const title = story ? story.headline : 'DraftCaster news';
    const statuses = document.querySelectorAll('[data-share-status]');
    const setStatus = text => statuses.forEach(el => { el.textContent = text; });
    try {
      if (navigator.share) {
        await navigator.share({ title, text: title, url });
        setStatus('Share sheet opened.');
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setStatus('Share link copied.');
    } catch (_) {
      setStatus(url);
    }
  }

  async function copyStoryLink(id){
    const url = storyShareUrl(id);
    const statuses = document.querySelectorAll('[data-share-status]');
    const setStatus = text => statuses.forEach(el => { el.textContent = text; });
    try {
      await navigator.clipboard.writeText(url);
      setStatus('Share link copied.');
    } catch (_) {
      setStatus(url);
    }
  }

  function setTab(name){
    document.querySelectorAll('.dc-toptabs button').forEach(b => b.classList.toggle('sel', b.dataset.dcTab === name));
    document.body.classList.toggle('news-open', name === 'news');
    document.body.classList.toggle('board-open', name === 'board');
    document.body.classList.toggle('trades-open', false);
    if (name !== 'board' && typeof window.closePreDraftBoard === 'function') window.closePreDraftBoard();
    if (typeof window.closePreDraftTrades === 'function') window.closePreDraftTrades();
    if (name === 'news') {
      loadNews().then(() => {
        const id = bootStoryId();
        openStoryId = id && findStory(id) ? id : null;
        render();
      }).catch(() => {});
    } else {
      openStoryId = null;
      document.body.classList.remove('nc-reader-open');
    }
  }

  function openNews(id, mode){
    openStoryId = null;
    const newsPage = document.body.classList.contains('news-page');
    if (id) {
      openStoryId = id;
      setStoryUrl(id, mode || 'replace');
    } else if (newsPage) {
      setStoryUrl('', mode || 'replace');
    } else {
      setHash('news', mode || 'replace');
    }
    setTab('news');
    window.scrollTo(0, 0);
    loadNews().then(() => {
      if (id && findStory(id)) openStoryId = id;
      else openStoryId = null;
      render();
    }).catch(() => {});
  }

  function openStory(id){
    if (!id) return openNews();
    openNews(id, 'push');
  }

  function closeStory(){
    if (history.state && history.state.ncNews && history.state.story) {
      history.back();
      return;
    }
    openNews();
  }

  function openSim(){
    openStoryId = null;
    document.body.classList.remove('nc-reader-open');
    setHash('');
    setTab('sim');
    if (window.matchMedia('(max-width:768px)').matches) window.scrollTo(0, 0);
  }

  function openTrades(){
    openSim();
    if (typeof window.openTradeDesk === 'function') window.openTradeDesk();
    else if (typeof window.openPreDraftTrades === 'function') window.openPreDraftTrades();
    else if (typeof window.showRoom === 'function') window.showRoom('trade');
  }

  function openBoard(){
    if (!draftHasStarted() && typeof window.openPreDraftBoard === 'function') {
      openStoryId = null;
      document.body.classList.remove('nc-reader-open');
      setHash('');
      setTab('board');
      window.openPreDraftBoard();
      window.scrollTo(0, 0);
      return;
    }
    if (typeof window.closePreDraftBoard === 'function') window.closePreDraftBoard();
    if (window.matchMedia('(max-width:768px)').matches) {
      openStoryId = null;
      document.body.classList.remove('nc-reader-open');
      setHash('');
      setTab('board');
      window.scrollTo(0, 0);
      return;
    }
    openSim();
    $('bestPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function bind(){
    document.querySelector('.dc-toptabs')?.addEventListener('click', e => {
      const b = e.target.closest('button[data-dc-tab]');
      if (!b) return;
      if (b.dataset.dcTab === 'news') openNews();
      else if (b.dataset.dcTab === 'board') openBoard();
      else if (b.dataset.dcTab === 'feedback') location.href = '/feedback/';
      else if (b.dataset.dcTab === 'order') location.href = '/draft-order/';
      else openSim();
    });
    $('newsCentral')?.addEventListener('click', e => {
      const chip = e.target.closest('[data-filter]');
      if (chip) { filter = chip.dataset.filter; visibleCount = PAGE_SIZE; openStoryId = null; openNews(); return; }
      if (e.target.closest('[data-more-headlines]')) { visibleCount += PAGE_SIZE; render(); return; }
      if (e.target.closest('[data-close-story]')) { closeStory(); return; }
      if (e.target.closest('[data-share-story]')) { shareStory(openStoryId); return; }
      if (e.target.closest('[data-copy-story]')) { copyStoryLink(openStoryId); return; }
      const storyLink = e.target.closest('[data-story]');
      if (storyLink) { e.preventDefault(); openStory(storyLink.dataset.story); return; }
      const pr = e.target.closest('[data-rank]');
      if (pr && typeof window.card === 'function' && !document.body.classList.contains('news-page')) window.card(+pr.dataset.rank); else if (pr) location.href='/#news';
    });
    window.addEventListener('hashchange', bootFromHash);
    window.addEventListener('popstate', bootFromHash);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && openStoryId) closeStory();
    });
  }

  function bootFromHash(){
    const h = currentHash();
    const pathId = storyIdFromPath();
    if (pathId) {
      openNews(pathId);
      return;
    }
    if (h === 'news' || h.startsWith('news/') || h.startsWith('story-')) {
      const id = storyIdFromHash(h);
      openNews(id);
    } else if (h === 'trades' || h === 'pre-draft-trades' || h === 'predraft-trades' || h === 'predraft') openTrades();
    else if (document.body.classList.contains('news-page') && !h) openNews();
    else if (openStoryId && document.body.classList.contains('news-open')) openNews();
  }

  function newsForProspect(rank){
    if (!feed) return [];
    return (feed.briefs || []).filter(b => (b.prospect_links || []).some(p => +p.consensus_rank === +rank)).slice(0, 3);
  }

  function hookCard(){
    if (typeof window.card !== 'function' || window.card.__draftNews) return;
    const prev = window.card;
    window.card = async function(rank){
      await prev(rank);
      if (!feed) return;
      const hits = newsForProspect(rank);
      if (!hits.length) return;
      const box = document.createElement('div');
      box.className = 'nc-context';
      box.innerHTML = '<b>In the news</b>' + hits.map(b => `<div><a href="#news/${esc(b.id)}">${esc(b.headline)}</a></div>`).join('');
      $('card')?.appendChild(box);
    };
    window.card.__draftNews = true;
  }

  function addPulseLink(){
    return;
  }

  function renderRail(){
    const rail=$('draftNewsRail'); if(!rail) return;
    loadNews().then(()=>{
      const items=normalizeStories().slice(0,4);
      rail.innerHTML='<div class="nc-rail-head"><h2>Latest NFL Draft News</h2><a href="/news/">All draft news</a></div><div class="nc-rail-grid">'+items.map(b=>`<article class="nc-rail-card"><span class="nc-cat">${esc(b.category)}</span><h3><a href="${esc(storySharePath(b.id))}">${esc(b.headline)}</a></h3><p class="nc-meta">${(b.byline && /Newbear Lesniewski/.test(b.byline)) ? esc(b.byline) + ' · ' : ''}${esc(b.source)} · ${esc(fmtCT(b.published))}</p><p>${esc(b.dek)}</p></article>`).join('')+'</div>';
    }).catch(()=>{});
  }
  function renderHero(){
    const list=$('draftNewsHeroList'); if(!list) return;
    loadNews().then(()=>{
      const items=normalizeStories().slice(0,7);
      list.innerHTML=items.map(b=>`<li><a href="${esc(storySharePath(b.id))}"><span>${esc(b.category)}</span><strong>${esc(b.headline)}</strong><small>${esc(b.source)} · ${esc(fmtCT(b.published))}</small></a></li>`).join('');
    }).catch(()=>{});
  }
  function init(){
    bind();
    renderHero();
    renderRail();
    if(document.body.classList.contains('news-page')){
      document.body.classList.add('news-open');
      loadNews().then(()=>{
        const id = bootStoryId();
        openStoryId = id && findStory(id) ? id : null;
        if (openStoryId) setStoryUrl(openStoryId, 'replace');
        render();
      }).catch(()=>{});
    }
    hookCard();
    addPulseLink();
    const pulseTimer = setInterval(() => { addPulseLink(); hookCard(); }, 800);
    setTimeout(() => clearInterval(pulseTimer), 12000);
    bootFromHash();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
