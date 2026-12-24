/* Shared production embeds for regular news stories and Newbair draft stories.
   Schema: embeds.tweets[{url, author, caption}] and embeds.videos[{youtube_id, title, channel}].
   Written words only. No audio or voice. */
(function (root) {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function ytId(v) {
    if (!v) return '';
    if (v.youtube_id && /^[\w-]{11}$/.test(v.youtube_id)) return v.youtube_id;
    const raw = String(v.url || v.youtube_id || '');
    const m = raw.match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
    return m ? m[1] : (/^[\w-]{11}$/.test(raw) ? raw : '');
  }

  function tweetOk(url) {
    return /^https:\/\/(x|twitter)\.com\/[^/]+\/status\/\d+/.test(String(url || ''));
  }

  function html(embeds) {
    const tweets = (embeds && embeds.tweets) || [];
    const videos = (embeds && embeds.videos) || [];
    if (!tweets.length && !videos.length) return '';
    const videoHtml = videos.map(v => {
      const id = ytId(v);
      if (!id) return '';
      return `<figure class="hbw-embed hbw-video">
        <button type="button" class="hbw-yt" data-yt="${esc(id)}" aria-label="Play ${esc(v.title || 'highlight video')}">
          <img src="https://i.ytimg.com/vi/${esc(id)}/hqdefault.jpg" alt="" loading="lazy" width="480" height="360">
          <span class="hbw-yt-play" aria-hidden="true"></span>
        </button>
        <figcaption>${esc(v.title || 'Highlight video')}${v.channel ? ' · ' + esc(v.channel) : ''}</figcaption>
      </figure>`;
    }).join('');
    const tweetHtml = tweets.map(t => {
      const url = t.url || '';
      if (!tweetOk(url)) return '';
      return `<div class="hbw-embed hbw-tweet">
        ${t.caption ? `<p class="hbw-embed-cap">${esc(t.caption)}</p>` : ''}
        <blockquote class="twitter-tweet" data-theme="dark"><a href="${esc(url)}">${esc(t.author || 'View post on X')}</a></blockquote>
        <div class="hbw-tweet-fallback" hidden>
          <a href="${esc(url)}" target="_blank" rel="noopener"><b>${esc(t.author || 'Post on X')}</b><span>Open this post on X</span></a>
        </div>
      </div>`;
    }).join('');
    return `<div class="hbw-embeds">${videoHtml}${tweetHtml}</div>`;
  }

  let twitterLoading = false;
  function showFallback(scope) {
    (scope || document).querySelectorAll('.hbw-tweet').forEach(box => {
      if (!box.querySelector('.twitter-tweet-rendered, iframe')) {
        const fb = box.querySelector('.hbw-tweet-fallback');
        if (fb) fb.hidden = false;
      }
    });
  }

  function loadTwitter(scope) {
    const rootEl = scope || document;
    if (!rootEl.querySelector('.twitter-tweet')) return;
    if (window.twttr && window.twttr.widgets) {
      window.twttr.widgets.load(rootEl);
      setTimeout(() => showFallback(rootEl), 3500);
      return;
    }
    if (twitterLoading) return;
    twitterLoading = true;
    const s = document.createElement('script');
    s.src = 'https://platform.twitter.com/widgets.js';
    s.async = true;
    s.onload = () => {
      twitterLoading = false;
      window.twttr && window.twttr.widgets && window.twttr.widgets.load(rootEl);
      setTimeout(() => showFallback(rootEl), 3500);
    };
    s.onerror = () => { twitterLoading = false; showFallback(rootEl); };
    document.body.appendChild(s);
    setTimeout(() => showFallback(rootEl), 5000);
  }

  function bind(scope) {
    const rootEl = scope || document;
    if (rootEl.__hbwEmbedsBound) {
      loadTwitter(rootEl);
      return;
    }
    rootEl.__hbwEmbedsBound = true;
    rootEl.addEventListener('click', e => {
      const yt = e.target.closest('[data-yt]');
      if (!yt || !rootEl.contains(yt)) return;
      const id = yt.dataset.yt;
      const iframe = document.createElement('iframe');
      iframe.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) + '?autoplay=1&rel=0';
      iframe.title = yt.getAttribute('aria-label') || 'Highlight video';
      iframe.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.allowFullscreen = true;
      iframe.loading = 'lazy';
      yt.replaceWith(iframe);
    });
    loadTwitter(rootEl);
  }

  root.HBWEmbeds = { html, bind, loadTwitter, ytId };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => bind(document));
  else bind(document);
})(window);
