/* Shree Aakash Bhairab Brass Traders — public site behaviour (no dependencies) */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  // ------------------------------------------------------------------ mobile nav
  function initNav() {
    var btn = $('.nav-toggle'), nav = $('#nav');
    if (!btn || !nav || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    function set(open) {
      nav.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    }
    btn.addEventListener('click', function () { set(!nav.classList.contains('is-open')); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') set(false); });
    nav.addEventListener('click', function (e) { if (e.target.closest('a')) set(false); });
  }

  // ------------------------------------------------------------------ product gallery
  function initGallery() {
    var g = $('[data-gallery]');
    if (!g || g.dataset.bound) return;
    g.dataset.bound = '1';
    var main = $('.gallery__img', g);
    g.addEventListener('click', function (e) {
      var a = e.target.closest('a[data-full]');
      if (!a || !main) return;
      e.preventDefault();
      main.removeAttribute('srcset');
      main.removeAttribute('sizes');
      main.src = a.getAttribute('data-full');
      var zoom = $('.gallery__zoom', g); if (zoom) zoom.href = a.getAttribute('data-full');
      $$('a[data-full]', g).forEach(function (x) { x.removeAttribute('aria-current'); });
      a.setAttribute('aria-current', 'true');
    });
  }

  // ------------------------------------------------------------------ shop: filters + load more
  function skeleton(n) {
    var one = '<li class="card card--skeleton"><div class="skel skel--img"></div><div class="card__body"><div class="skel skel--line"></div><div class="skel skel--line skel--short"></div><div class="skel skel--btn"></div></div></li>';
    var out = '';
    for (var i = 0; i < n; i++) out += one;
    return '<ul class="grid grid--skeleton" role="list" aria-hidden="true">' + out + '</ul>';
  }

  function initShop() {
    var form = $('#filters'), results = $('#results');
    if (!form || !results || form.dataset.bound) return;
    form.dataset.bound = '1';
    var wrap = $('#grid-wrap'), count = $('#count');
    var more = $('#load-more');
    var timer = null, reqId = 0;

    function params(extra) {
      var p = new URLSearchParams();
      var fd = new FormData(form);
      ['category', 'q', 'sort', 'avail'].forEach(function (k) {
        var v = (fd.get(k) || '').toString().trim();
        if (v) p.set(k, v);
      });
      Object.keys(extra || {}).forEach(function (k) { p.set(k, extra[k]); });
      return p;
    }

    function setMore(hasMore) {
      if (!more) return;
      more.hidden = !hasMore;
      more.disabled = false;
      more.textContent = 'Load more products';
    }

    if (more) { more.hidden = false; }

    function isDefault() {
      var p = params();
      return !p.get('category') && !p.get('q') && (p.get('sort') || 'recommended') === 'recommended' && (p.get('avail') || 'all') === 'all';
    }

    function apply() {
      var id = ++reqId;
      // Back to the unfiltered shop view: use the full page so Featured / New Arrivals return.
      if (isDefault() && results.dataset.filtered === '1') { window.location.href = '/shop'; return; }
      results.classList.add('is-loading');
      wrap.innerHTML = skeleton(8);
      fetch('/api/shop?' + params().toString(), { headers: { Accept: 'application/json' }, cache: 'no-cache' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (id !== reqId) return;
          results.dataset.filtered = '1';
          results.dataset.page = d.page;
          $$('.strip').forEach(function (s) { s.hidden = true; });
          var title = $('.results__title', results); if (title) title.textContent = 'Results';
          wrap.innerHTML = d.kind === 'grid' ? '<ul class="grid" role="list">' + d.cards + '</ul>' : d.emptyHtml;
          if (count) count.textContent = d.countText;
          setMore(d.hasMore);
          var pager = $('#pager'); if (pager) pager.hidden = true;
          var bar = $('.results__bar', results);
          if (bar && !$('#clear')) { var a = document.createElement('a'); a.id = 'clear'; a.className = 'link-arrow'; a.href = '/shop'; a.textContent = 'Clear filters'; bar.appendChild(a); }
          history.replaceState(null, '', d.url);
        })
        .catch(function () {
          if (id !== reqId) return;
          wrap.innerHTML = '<div class="empty empty--small"><h2>We couldn’t load the products</h2><p>Please check your connection and try again.</p><div class="btn-row btn-row--center"><a class="btn btn--primary" href="' + location.pathname + location.search + '">Reload</a></div></div>';
        })
        .then(function () { if (id === reqId) results.classList.remove('is-loading'); });
    }

    form.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(timer); apply(); });
    form.addEventListener('change', function () { clearTimeout(timer); apply(); });
    form.addEventListener('input', function (e) {
      if (e.target.name === 'q') { clearTimeout(timer); timer = setTimeout(apply, 350); }
    });

    if (more) {
      more.addEventListener('click', function () {
        var next = (parseInt(results.dataset.page, 10) || 1) + 1;
        more.disabled = true;
        more.textContent = 'Loading…';
        fetch('/api/shop?' + params({ page: next }).toString(), { headers: { Accept: 'application/json' }, cache: 'no-cache' })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            var grid = $('.grid', wrap);
            if (grid && d.cards) grid.insertAdjacentHTML('beforeend', d.cards);
            results.dataset.page = d.page;
            if (count) count.textContent = d.countText;
            setMore(d.hasMore);
          })
          .catch(function () {
            more.disabled = false;
            more.textContent = 'Couldn’t load — tap to retry';
          });
      });
      var pager = $('#pager'); if (pager) pager.hidden = true;
    }
  }

  // ------------------------------------------------------------------ keep the catalogue fresh
  // The server bumps a catalogue version whenever a product is published or edited.
  // When a visitor returns to the tab (or restores the page from the back button) we
  // compare versions and refresh only the page content — never the whole site.
  function currentVersion() { var m = $('meta[name="catalog-version"]'); return m ? m.content : null; }
  var refreshing = false;

  function softRefresh() {
    if (refreshing) return;
    refreshing = true;
    fetch(location.href, { cache: 'no-cache', headers: { Accept: 'text/html' } })
      .then(function (r) { return r.ok || r.status === 404 ? r.text() : Promise.reject(); })
      .then(function (txt) {
        var doc = new DOMParser().parseFromString(txt, 'text/html');
        var newMain = $('#main', doc), main = $('#main');
        var ver = $('meta[name="catalog-version"]', doc);
        if (newMain && main) {
          main.innerHTML = newMain.innerHTML;
          if (ver) $('meta[name="catalog-version"]').content = ver.content;
          init();
        }
      })
      .catch(function () { /* keep showing the current page */ })
      .then(function () { refreshing = false; });
  }

  function checkVersion() {
    var mine = currentVersion();
    if (mine === null || refreshing) return;
    var active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')) return;
    fetch('/api/catalog/version', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (String(d.version) !== String(mine)) softRefresh(); })
      .catch(function () {});
  }

  window.addEventListener('pageshow', function (e) { if (e.persisted) checkVersion(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') checkVersion(); });
  setInterval(function () { if (document.visibilityState === 'visible') checkVersion(); }, 60000);

  function init() { initNav(); initGallery(); initShop(); }
  init();
})();
