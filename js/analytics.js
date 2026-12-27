/* NFL DraftCaster analytics.
   Vercel Web Analytics: every page loads this file, so inject the
   Vercel insights script here once. No visible UI, no clutter.
   GA4 stays optional via window.NFLDRAFTCASTER_GA4_ID. */
(function () {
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
