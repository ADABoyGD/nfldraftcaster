/* NFL Draft News. Written stories only. Lazy-loads news_hub_feed.json when the tab opens. */
(function(){
  const FEED_URL = '/news/news_hub_feed.json';
  let feed = null, loadP = null, filter = 'All', openBlog = null, twitterLoading = false;

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function parentHash(){
    try { if (window.parent !== window) return window.parent.location.hash || ''; } catch (e) {}
    return '';
  }
  function currentHash(){
    return (location.hash || parentHash() || '').replace(/^#/, '');
  }
  function setHash(h){
    const next = h ? '#' + h : '';
    if (location.hash !== next) history.replaceState(null, '', location.pathname + location.search + next);
    try {
      if (window.parent !== window) {
        const p = window.parent;
        if (p.location.hash !== next) p.history.replaceState(null, '', p.location.pathname + p.location.search + next);
      }
    } catch (e) {}
  }

  function fmtCT(iso){
    if (!iso) return '';
    const raw = String(iso);
    const d = new Date(raw.length === 10 ? raw + 'T12:00:00-06:00' : raw);
    if (isNaN(d)) return raw;
    const opts = raw.length === 10
      ? { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' }
      : { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' };
    return d.toLocaleString('en-US', opts) + ' CT';
  }

  function md(src){
    return String(src || '').replace(/\r/g, '').split(/\n{2,}/).map(b => {
      b = b.trim(); if (!b) return '';
      return '<p>' + esc(b).replace(/\n/g, '<br>') + '</p>';
    }).join('');
  }

  function embedsHtml(embeds){
    return window.HBWEmbeds ? window.HBWEmbeds.html(embeds) : '';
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

  function matches(item){
    if (filter === 'All') return true;
    if (filter === 'On Our Board') return (item.prospect_links || []).some(p => p.on_board && p.consensus_rank);
    return item.category === filter;
  }

  function cardHtml(b){
    return `<article class="nc-card" id="story-${esc(b.id)}" data-id="${esc(b.id)}">
      <div class="nc-meta"><span class="nc-cat">${esc(b.category)}</span></div>
      <h3>${esc(b.headline)}</h3>
      <div class="nc-meta">${esc(b.byline || feed.byline_format)} · ${esc(b.source)} · ${esc(fmtCT(b.published))}</div>
      ${headshotsHtml(b.media)}
      <p class="nc-brief">${esc(b.brief)}</p>
      <div class="nc-context"><b>DraftCaster Context</b>${esc(b.draft_context || b.context || '')}</div>
      ${embedsHtml(b.embeds)}
      ${prospectHtml(b.prospect_links)}
      <div><a class="nc-src" href="${esc(b.url)}" target="_blank" rel="noopener">Read at ${esc(b.source)}</a></div>
    </article>`;
  }

  function blogListHtml(){
    const blogs = feed.blogs || [];
    if (!blogs.length) return '';
    return `<section class="nc-cols"><h2>DraftCaster Columns</h2>${blogs.map(b => `
      <button type="button" class="nc-col" data-blog="${esc(b.id)}">
        <strong>${esc(b.title)}</strong>
        ${headshotsHtml(b.media)}
        <span class="nc-meta">${esc(b.byline || feed.byline_format)} · ${esc(fmtCT(b.published))} · ${esc(b.word_count || '')} words</span>
        <span class="nc-meta">${(b.tags || []).map(t => `<span class="nc-cat">${esc(t)}</span>`).join(' ')}</span>
      </button>`).join('')}</section>`;
  }

  function readerHtml(blog){
    if (!blog) return '';
    return `<article class="nc-reader open" id="blog-reader">
      <button type="button" class="nc-back ghost" data-close-blog>Back to NFL Draft News</button>
      <div class="nc-meta"></div>
      <h2>${esc(blog.title)}</h2>
      <p class="nc-meta">${esc(blog.byline || feed.byline_format)} · ${esc(fmtCT(blog.published))} · ${esc(blog.word_count || '')} words</p>
      ${headshotsHtml(blog.media)}
      <div class="nc-body">${md(blog.body_markdown)}</div>
      ${embedsHtml(blog.embeds)}
      ${prospectHtml(blog.prospect_links)}
      <h3>Sources</h3>
      <ul>${(blog.sources || []).map(u => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a></li>`).join('')}</ul>
      <p class="nc-disclosure">${esc(feed.disclosure || '')}</p>
    </article>`;
  }

  function bioHtml(){
    return `<section class="nc-bio">
      <div>
        <h2>${esc(feed.reporter || 'DraftCaster Staff')}</h2>
        <div class="nc-meta"><span>${esc(feed.hub || 'NFL Draft News')}</span></div>
        <p>${esc(feed.bio || '')}</p>
        <p class="nc-disclosure">${esc(feed.disclosure || '')}</p>
      </div>
    </section>`;
  }

  function chipsHtml(){
    const cats = ['All', ...(feed.categories || []), 'On Our Board'];
    return `<div class="nc-chips" role="tablist" aria-label="News filters">${cats.map(c =>
      `<button type="button" data-filter="${esc(c)}" class="${filter === c ? 'sel' : ''}">${esc(c)}</button>`
    ).join('')}</div>`;
  }

  function render(){
    const root = $('newsCentral');
    if (!root || !feed) return;
    const publishedKey = iso => {
      const raw = String(iso || '');
      return raw.length === 10 ? raw + 'T23:59:59-06:00' : raw;
    };
    const items = [...(feed.briefs || [])].sort((a,b)=>publishedKey(b.published).localeCompare(publishedKey(a.published))).filter(matches);
    const blog = openBlog ? (feed.blogs || []).find(b => b.id === openBlog) : null;
    root.innerHTML = bioHtml() + chipsHtml()
      + `<div class="nc-feed">${items.map(cardHtml).join('') || '<p class="nc-status">No stories match this filter.</p>'}</div>`
      + blogListHtml()
      + readerHtml(blog)
      + `<p class="nc-disclosure">${esc(feed.disclosure || '')}</p>`;
    loadTwitter();
    if (blog) {
      const reader = $('blog-reader');
      if (reader && window.matchMedia('(max-width:700px)').matches) reader.scrollTop = 0;
      else reader?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

  function setTab(name){
    document.querySelectorAll('.dc-toptabs button').forEach(b => b.classList.toggle('sel', b.dataset.dcTab === name));
    document.body.classList.toggle('news-open', name === 'news');
    document.body.classList.toggle('board-open', name === 'board');
    document.body.classList.toggle('trades-open', false);
    if (name !== 'board' && typeof window.closePreDraftBoard === 'function') window.closePreDraftBoard();
    if (typeof window.closePreDraftTrades === 'function') window.closePreDraftTrades();
    if (name === 'news') {
      loadNews().then(() => {
        const h = currentHash();
        if (h.startsWith('news/')) {
          const id = decodeURIComponent(h.slice(5));
          openBlog = (feed.blogs || []).some(b => b.id === id) ? id : null;
        }
        render();
      }).catch(() => {});
    }
  }

  function openNews(id){
    openBlog = null;
    setHash(id ? 'news/' + id : 'news');
    setTab('news');
    window.scrollTo(0, 0);
    loadNews().then(() => {
      if (id && (feed.blogs || []).some(b => b.id === id)) openBlog = id;
      render();
      if (id && !openBlog) setTimeout(() => $('story-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }).catch(() => {});
  }

  function openSim(){
    openBlog = null;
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
      openBlog = null;
      setHash('');
      setTab('board');
      window.openPreDraftBoard();
      window.scrollTo(0, 0);
      return;
    }
    if (typeof window.closePreDraftBoard === 'function') window.closePreDraftBoard();
    if (window.matchMedia('(max-width:768px)').matches) {
      openBlog = null;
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
      if (chip) { filter = chip.dataset.filter; openBlog = null; render(); return; }
      const blogBtn = e.target.closest('[data-blog]');
      if (blogBtn) { openNews(blogBtn.dataset.blog); return; }
      if (e.target.closest('[data-close-blog]')) { openNews(); return; }
      const pr = e.target.closest('[data-rank]');
      if (pr && typeof window.card === 'function' && !document.body.classList.contains('news-page')) window.card(+pr.dataset.rank); else if (pr) location.href='/#news';
    });
    window.addEventListener('hashchange', bootFromHash);
  }

  function bootFromHash(){
    const h = currentHash();
    if (h === 'news' || h.startsWith('news/')) openNews(h.startsWith('news/') ? decodeURIComponent(h.slice(5)) : '');
    else if (h === 'trades' || h === 'pre-draft-trades' || h === 'predraft-trades' || h === 'predraft') openTrades();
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
      const publishedKey = iso => { const raw = String(iso || ''); return raw.length === 10 ? raw + 'T23:59:59-06:00' : raw; };
      const items=[...(feed.briefs||[])].sort((a,b)=>publishedKey(b.published).localeCompare(publishedKey(a.published))).slice(0,4);
      rail.innerHTML='<div class="nc-rail-head"><h2>Latest NFL Draft News</h2><a href="/news/">All draft news</a></div><div class="nc-rail-grid">'+items.map(b=>`<article class="nc-rail-card"><span class="nc-cat">${esc(b.category)}</span><h3><a href="/news/#story-${esc(b.id)}">${esc(b.headline)}</a></h3><p class="nc-meta">By DraftCaster Staff · ${esc(b.source)} · ${esc(fmtCT(b.published))}</p><p>${esc(b.brief)}</p></article>`).join('')+'</div>';
    }).catch(()=>{});
  }
  function renderHero(){
    const list=$('draftNewsHeroList'); if(!list) return;
    loadNews().then(()=>{
      const publishedKey = iso => { const raw = String(iso || ''); return raw.length === 10 ? raw + 'T23:59:59-06:00' : raw; };
      const items=[...(feed.briefs||[])].sort((a,b)=>publishedKey(b.published).localeCompare(publishedKey(a.published))).slice(0,7);
      list.innerHTML=items.map(b=>`<li><a href="/news/#story-${esc(b.id)}"><span>${esc(b.category)}</span><strong>${esc(b.headline)}</strong><small>${esc(b.source)} · ${esc(fmtCT(b.published))}</small></a></li>`).join('');
    }).catch(()=>{});
  }
  function init(){
    bind();
    renderHero();
    renderRail();
    if(document.body.classList.contains('news-page')){ document.body.classList.add('news-open'); loadNews().then(()=>{render(); const h=currentHash(); if(h.startsWith('story-')) setTimeout(()=>$(h)?.scrollIntoView({block:'start'}),80);}).catch(()=>{}); }
    hookCard();
    addPulseLink();
    const pulseTimer = setInterval(() => { addPulseLink(); hookCard(); }, 800);
    setTimeout(() => clearInterval(pulseTimer), 12000);
    bootFromHash();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
