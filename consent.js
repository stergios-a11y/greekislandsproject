/* Cookie consent. Nothing that sets a tracking cookie loads before the reader says yes:
   - statistics: Google Analytics            - partners: the Travelpayouts script
   "Accept" and "Reject" are the same size, on the same level, one click each (Greek DPA guidelines 1/2020, C4).
   The choice is kept for a year in localStorage 'ab-consent' = {s, p, t}; the "Cookies" link in every footer
   changes it. The page <head> (templates/partials/analytics.html) starts the gtag queue for readers who said yes,
   so events fired while the page loads are not lost. A browser that sends Global Privacy Control counts as "no". */
(function () {
  var me = document.currentScript, KEY = 'ab-consent', YEAR = 31536e6;
  var GA = me.dataset.ga, PARTNER = me.dataset.partner;
  var el = (document.documentElement.lang || '').slice(0, 2) === 'el';
  var L = function (en, gr) { return el ? gr : en; };
  var loaded = { s: false, p: false }, card = null, back = null;

  function read() {
    try { var c = JSON.parse(localStorage.getItem(KEY) || 'null'); return c && Date.now() - c.t < YEAR ? c : null; } catch (e) { return null; }
  }
  function add(src, attrs) {
    var s = document.createElement('script'); s.async = true; s.src = src;
    for (var k in attrs || {}) s.setAttribute(k, attrs[k]);
    document.head.appendChild(s);
  }
  function load(c) {
    if (c.s && GA && !loaded.s) {
      loaded.s = true;
      if (typeof window.gtag !== 'function') {
        window.dataLayer = window.dataLayer || [];
        window.gtag = function () { window.dataLayer.push(arguments); };
        window.gtag('js', new Date()); window.gtag('config', GA);
      }
      add('https://www.googletagmanager.com/gtag/js?id=' + GA);
    }
    if (c.p && PARTNER && !loaded.p) { loaded.p = true; add(PARTNER, { 'data-cfasync': 'false', 'data-noptimize': '1', 'data-no-defer': '1' }); }
  }
  // Remove what earlier visits left behind (including visits from before this file existed).
  function clean(c) {
    var host = location.hostname, base = host.split('.').slice(-2).join('.');
    document.cookie.split('; ').forEach(function (x) {
      var n = x.split('=')[0];
      if (!((!c.s && /^_g(a|id|at)/.test(n)) || (!c.p && /^am_/.test(n)) || /^(FCCDCF|FCNEC|__gads|__gpi|__eoi)$/.test(n))) return;
      ['', ';domain=' + host, ';domain=.' + base].forEach(function (d) { document.cookie = n + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/' + d; });
    });
  }
  function save(s, p) {
    var c = { s: !!s, p: !!p, t: Date.now() };
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) {}
    hide(); clean(c);
    if ((loaded.s && !c.s) || (loaded.p && !c.p)) { window['ga-disable-' + GA] = true; location.reload(); return; }   // a loaded script can only be stopped by a fresh page
    load(c);
  }
  function hide() {
    if (!card) return;
    card.remove(); card = null;
    if (back && back.focus) back.focus();
    back = null;
    document.dispatchEvent(new Event('ab-consent'));
  }
  function show(choose) {
    if (card) return;
    var c = read() || {};
    card = document.createElement('section');
    card.className = 'ab-consent'; card.id = 'ab-consent';
    card.setAttribute('aria-labelledby', 'ab-c-h');
    card.innerHTML = '<h2 id="ab-c-h">' + L('Can we use cookies?', 'Να χρησιμοποιήσουμε cookies;') + '</h2>'
      + '<p>' + L('Google Analytics shows us which islands people read, and Travelpayouts runs partner links. The site works the same either way.',
                  'Το Google Analytics μας δείχνει ποια νησιά διαβάζονται και το Travelpayouts υποστηρίζει τους συνδέσμους συνεργατών. Ο οδηγός δουλεύει το ίδιο και χωρίς αυτά.')
      + ' <a href="' + (el ? '/el' : '') + '/privacy/#cookies">' + L('Details', 'Λεπτομέρειες') + '</a></p>'
      + '<div class="ab-c-pick"' + (choose ? '' : ' hidden') + '>'
      + '<label><input type="checkbox" id="ab-c-s"' + (c.s ? ' checked' : '') + '> ' + L('Statistics (Google Analytics)', 'Στατιστικά (Google Analytics)') + '</label>'
      + '<label><input type="checkbox" id="ab-c-p"' + (c.p ? ' checked' : '') + '> ' + L('Partner links (Travelpayouts)', 'Σύνδεσμοι συνεργατών (Travelpayouts)') + '</label>'
      + '<button type="button" class="ab-c-save">' + L('Save my choice', 'Αποθήκευση') + '</button></div>'
      + '<div class="ab-c-btns"><button type="button" class="ab-c-no">' + L('Reject', 'Απόρριψη') + '</button>'
      + '<button type="button" class="ab-c-yes">' + L('Accept', 'Αποδοχή') + '</button></div>'
      + '<button type="button" class="ab-c-more" aria-expanded="' + !!choose + '"' + (choose ? ' hidden' : '') + '>' + L('Choose one by one', 'Επιλογή ένα-ένα') + '</button>';
    var $ = function (q) { return card.querySelector(q); };
    $('.ab-c-yes').onclick = function () { save(true, true); };
    $('.ab-c-no').onclick = function () { save(false, false); };
    $('.ab-c-save').onclick = function () { save($('#ab-c-s').checked, $('#ab-c-p').checked); };
    $('.ab-c-more').onclick = function () { $('.ab-c-pick').hidden = false; this.hidden = true; $('#ab-c-s').focus(); };
    document.body.insertBefore(card, document.body.firstChild);   // first in the tab order
  }
  function open(e) {
    if (e) { e.preventDefault(); back = e.currentTarget; }
    show(true);
    if (card) card.querySelector('#ab-c-s').focus();
  }
  // "Cookies" next to the privacy link of every footer
  function footers() {
    document.querySelectorAll('.map-foot, footer').forEach(function (f) {
      var a = f.querySelector('a[href$="/privacy/"]');
      if (!a || f.querySelector('.ab-c-link')) return;
      var b = document.createElement('a'); b.href = '#'; b.className = 'ab-c-link'; b.setAttribute('role', 'button'); b.textContent = 'Cookies'; b.addEventListener('click', open);
      a.after(document.createTextNode(' · '), b);
    });
    document.querySelectorAll('.ab-c-open').forEach(function (b) { b.addEventListener('click', open); });
  }

  var c = read();
  window.abConsent = { open: open, asking: function () { return !!card; } };
  if (c) { clean(c); load(c); }
  else {
    clean({});
    if (!navigator.globalPrivacyControl) show(false);
  }
  footers();
})();
