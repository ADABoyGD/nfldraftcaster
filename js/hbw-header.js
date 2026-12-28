/* Show the How Bout Wow header only for visits that start on howboutwow.com. */
(function () {
  var KEY = 'dc_hbw_nav';
  var HEADER_ID = 'hbwTop';
  var NAV_ID = 'hbw-nav';

  function query() {
    try {
      return new URLSearchParams(location.search);
    } catch (e) {
      return new URLSearchParams();
    }
  }

  function param(name) {
    return String(query().get(name) || '').toLowerCase();
  }

  function referrerHost() {
    try {
      return new URL(document.referrer).hostname.toLowerCase();
    } catch (e) {
      return '';
    }
  }

  function fromHowBoutWowHost(host) {
    return host === 'howboutwow.com' || host.endsWith('.howboutwow.com');
  }

  function readFlag() {
    try {
      return sessionStorage.getItem(KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function writeFlag(on) {
    try {
      if (on) sessionStorage.setItem(KEY, '1');
      else sessionStorage.removeItem(KEY);
    } catch (e) {}
  }

  function shouldClear() {
    return param('from') === 'direct' || param('hbw') === '0';
  }

  function shouldShow() {
    if (shouldClear()) {
      writeFlag(false);
      return false;
    }
    var show = param('from') === 'howboutwow' || fromHowBoutWowHost(referrerHost()) || readFlag();
    if (show) writeFlag(true);
    return show;
  }

  function setNavState(on) {
    document.documentElement.classList.toggle('hbw-nav', on);
    if (document.body) document.body.classList.toggle('hbw-nav', on);
  }

  function syncHeaderHeight() {
    var header = document.getElementById(HEADER_ID);
    if (!header || !document.body.classList.contains('hbw-nav')) return;
    var height = Math.ceil(header.getBoundingClientRect().height);
    if (height > 0) document.documentElement.style.setProperty('--hbw-header-h', height + 'px');
  }

  function ensureFonts() {
    if (document.getElementById('hbwFonts')) return;
    var pre1 = document.createElement('link');
    pre1.rel = 'preconnect';
    pre1.href = 'https://fonts.googleapis.com';
    var pre2 = document.createElement('link');
    pre2.rel = 'preconnect';
    pre2.href = 'https://fonts.gstatic.com';
    pre2.crossOrigin = 'anonymous';
    var fonts = document.createElement('link');
    fonts.id = 'hbwFonts';
    fonts.rel = 'stylesheet';
    fonts.href = 'https://fonts.googleapis.com/css2?family=Oswald:wght@500;700&family=Inter:wght@400;600;800&display=swap';
    document.head.appendChild(pre1);
    document.head.appendChild(pre2);
    document.head.appendChild(fonts);
  }

  function headerMarkup() {
    return (
      '<a class="hbw-brand" href="https://howboutwow.com/" aria-label="How Bout Wow home">' +
        '<img src="https://static.wixstatic.com/media/f2d2ef_68b9a599691a4191bbdc55ab238ed505~mv2.png" alt="How Bout Wow" width="92" height="92">' +
      '</a>' +
      '<div class="hbw-draftutils" id="hbwDraftUtils" hidden aria-hidden="true"></div>' +
      '<button class="hbw-menu" type="button" aria-expanded="false" aria-controls="' + NAV_ID + '">Menu</button>' +
      '<nav id="' + NAV_ID + '" aria-label="How Bout Wow">' +
        '<a href="https://howboutwow.com/watch/">Watch</a>' +
        '<a href="https://howboutwow.com/news/">News</a>' +
        '<a href="https://howboutwow.com/features/">Features</a>' +
        '<a href="https://howboutwow.com/blog/">Blog</a>' +
        '<a href="https://howboutwow.com/reels/">Show Highlights</a>' +
        '<a href="https://howboutwow.com/shorts/">Shorts</a>' +
        '<a href="https://howboutwow.com/arcade/">Arcade</a>' +
        '<a href="https://nfldraftcaster.com/?from=howboutwow" aria-current="page">DraftCaster</a>' +
        '<a href="https://howboutwow.com/store/">Store</a>' +
        '<a href="https://howboutwow.com/talent/">Talent</a>' +
        '<a href="https://howboutwow.com/howbouthoward/">Howard Boutwow</a>' +
        '<a class="hbw-sub" href="https://www.youtube.com/@HowBoutWow?sub_confirmation=1" target="_blank" rel="noopener">Subscribe</a>' +
      '</nav>'
    );
  }

  function setMenu(open) {
    var menu = document.querySelector('header.hbw-top .hbw-menu');
    var nav = document.getElementById(NAV_ID);
    if (!menu || !nav) return;
    nav.classList.toggle('open', open);
    menu.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.body.classList.toggle('hbw-nav-open', open);
    if (open) nav.scrollTop = 0;
  }

  function bindMenu(header) {
    var menu = header.querySelector('.hbw-menu');
    var nav = header.querySelector('nav');
    if (!menu || !nav || menu.getAttribute('data-hbw-bound') === '1') return;
    menu.setAttribute('data-hbw-bound', '1');
    menu.addEventListener('click', function () {
      setMenu(!nav.classList.contains('open'));
    });
    nav.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () { setMenu(false); });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.classList.contains('open')) setMenu(false);
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth > 900 && nav.classList.contains('open')) setMenu(false);
      syncHeaderHeight();
    });
  }

  function mount() {
    var show = shouldShow();
    setNavState(show);
    var existing = document.getElementById(HEADER_ID);
    if (!show) {
      if (existing) existing.remove();
      document.body.classList.remove('hbw-nav-open');
      document.documentElement.style.removeProperty('--hbw-header-h');
      return;
    }
    ensureFonts();
    var header = existing;
    if (!header) {
      header = document.createElement('header');
      header.id = HEADER_ID;
      header.className = 'top hbw-top';
      header.setAttribute('aria-label', 'How Bout Wow');
      header.innerHTML = headerMarkup();
      document.body.insertBefore(header, document.body.firstChild);
    }
    bindMenu(header);
    syncHeaderHeight();
    try { document.dispatchEvent(new Event('hbw-header-mounted')); } catch (e) {}
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(syncHeaderHeight);
      ro.observe(header);
    }
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
