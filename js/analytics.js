/* NFL DraftCaster analytics.
   Public HTML pages include the official Vercel Web Analytics snippet.
   This file queues window.va and injects /_vercel/insights/script.js only if a page is missing that snippet.
   GA4 stays optional via window.NFLDRAFTCASTER_GA4_ID. */
(function () {
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
  if (!document.querySelector('script[src="/_vercel/insights/script.js"]')) {
    var v = document.createElement('script');
    v.defer = true;
    v.src = '/_vercel/insights/script.js';
    document.head.appendChild(v);
  }
  var id = window.NFLDRAFTCASTER_GA4_ID;
  if (!id) return;
  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(id);
  document.head.appendChild(s);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { dataLayer.push(arguments); };
  gtag('js', new Date());
  gtag('config', id);
})();
