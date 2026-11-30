/* Admin dashboard — Shree Aakash Bhairab Brass Traders (no dependencies) */
(function () {
  'use strict';

  var STORAGE_FULL = 'Storage ran out. Delete images or upgrade.';
  var app = document.getElementById('app');
  var THUMB_SIDE = 900; // preview size for the shop grid only; originals are never resized
  var ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];

  // ---------------------------------------------------------------- helpers
  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v === null || v === undefined) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function npr(n) { return 'NPR ' + Number(n || 0).toLocaleString('en-IN'); }
  function uid() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2); }

  function toast(msg, kind) {
    var t = h('div', { class: 'toast' + (kind ? ' toast--' + kind : ''), role: kind === 'error' ? 'alert' : 'status', text: msg });
    document.getElementById('toasts').appendChild(t);
    setTimeout(function () { t.remove(); }, kind === 'error' ? 9000 : 4500);
  }

  // API wrapper. Always rejects with an Error that has .code and a human message.
  function ApiError(status, code, message, fields) { var e = new Error(message); e.status = status; e.code = code; e.fields = fields || {}; return e; }
  function api(method, url, body) {
    var opts = { method: method, headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (txt) {
        var data = null; try { data = JSON.parse(txt); } catch (e) { data = null; }
        if (!r.ok || !data || data.ok === false) {
          if (r.status === 401 && url.indexOf('/login') < 0) { session.user = null; go('#/login'); }
          throw ApiError(r.status, data && data.code, (data && data.message) || networkMessage(r.status), data && data.fields);
        }
        return data;
      });
    }, function () { throw ApiError(0, 'NETWORK', 'Could not reach the server. Check your internet connection and try again.'); });
  }
  function networkMessage(status) {
    if (status === 413) return 'The upload was too large for the server to accept. Try a smaller image.';
    if (status === 502 || status === 503 || status === 504) return 'The server is temporarily unavailable. Please try again in a moment.';
    return 'Something went wrong (HTTP ' + status + '). Please try again.';
  }
  // Normalises any error into the message shown to the administrator.
  function messageFor(e) {
    if (e && (e.code === 'STORAGE_FULL' || e.status === 507)) return STORAGE_FULL;
    return (e && e.message) || 'Something went wrong. Please try again.';
  }

  var session = { user: null };
  var flash = null; // one-shot confirmation shown on the next editor screen
  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

  // ---------------------------------------------------------------- image processing (client side)
  function loadBitmap(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); });
    }
    return new Promise(function (resolve, reject) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }
  function drawScaled(bmp, maxSide, type, quality) {
    var w = bmp.width, hgt = bmp.height, s = Math.min(1, maxSide / Math.max(w, hgt));
    var cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(hgt * s));
    var c = document.createElement('canvas'); c.width = cw; c.height = ch;
    var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch); ctx.drawImage(bmp, 0, 0, cw, ch);
    return new Promise(function (resolve, reject) { c.toBlob(function (b) { b ? resolve(b) : reject(new Error('encode')); }, type, quality); });
  }
  // Originals are uploaded untouched (full quality, byte-for-byte). Only a preview thumbnail is generated.
  function prepare(file) {
    if (ALLOWED.indexOf(file.type) < 0) return Promise.reject(ApiError(415, 'INVALID_IMAGE', 'Unsupported format. Please use JPEG, PNG or WebP.'));
    return loadBitmap(file).then(function (bmp) {
      return drawScaled(bmp, THUMB_SIDE, 'image/jpeg', 0.86).then(function (thumb) {
        if (bmp.close) bmp.close();
        return { full: file, thumb: thumb };
      });
    }, function () { throw ApiError(415, 'INVALID_IMAGE', 'This file could not be read as an image.'); });
  }
  function postBlob(url, blob, onProgress) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', url); x.withCredentials = true; x.setRequestHeader('X-Requested-With', 'fetch');
      x.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
      if (x.upload && onProgress) x.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = function () {
        var d = null; try { d = JSON.parse(x.responseText); } catch (e) { d = null; }
        if (x.status >= 200 && x.status < 300 && d && d.ok) resolve(d);
        else {
          if (x.status === 401) { session.user = null; go('#/login'); }
          reject(ApiError(x.status, d && d.code, (d && d.message) || networkMessage(x.status)));
        }
      };
      x.onerror = function () { reject(ApiError(0, 'NETWORK', 'Could not reach the server. Check your internet connection and try again.')); };
      x.send(blob);
    });
  }

  // ---------------------------------------------------------------- layout
  function shell(active, children) {
    function link(hash, label, key) {
      var a = h('a', { class: 'nl', href: hash, 'aria-current': active === key ? 'page' : false }, label);
      if (key === 'orders') a.appendChild(h('span', { class: 'nbadge', 'data-order-badge': '', hidden: true, 'aria-label': 'orders needing action' }));
      return a;
    }
    setTimeout(refreshBadge, 0);
    return h('div', null,
      h('header', { class: 'topnav' }, h('div', { class: 'topnav__in' },
        h('a', { class: 'topnav__brand', href: '#/' }, h('img', { src: '/img/logo.png', alt: '' }), 'Admin'),
        link('#/', 'Dashboard', 'home'), link('#/orders', 'Orders', 'orders'), link('#/products', 'Products', 'products'), link('#/categories', 'Categories', 'categories'), link('#/settings', 'Settings', 'settings'),
        h('a', { class: 'nl', href: '/', target: '_blank', rel: 'noopener', text: 'View website ↗' }),
        h('button', { class: 'nl', type: 'button', text: 'Sign out', onclick: signOutEverywhere }))),
      h('main', { class: 'wrap' }, children));
  }
  function mount(node) { clear(app); app.appendChild(node); window.scrollTo(0, 0); }
  function loading() { mount(h('p', { class: 'boot', text: 'Loading…' })); }
  function failure(e) { return h('div', { class: 'alert alert--error', role: 'alert' }, messageFor(e)); }

  // ---------------------------------------------------------------- sign-in method (password, or Clerk when the owner has set it up)
  var authCfg = null, clerkPromise = null;
  function getAuth() { return authCfg ? Promise.resolve(authCfg) : api('GET', '/api/admin/auth-config').then(function (d) { authCfg = d; return d; }); }
  function addScript(src, key) {
    return new Promise(function (resolve, reject) {
      var el = document.createElement('script'); el.src = src; el.async = true; el.crossOrigin = 'anonymous';
      if (key) el.setAttribute('data-clerk-publishable-key', key);
      el.onload = resolve; el.onerror = function () { reject(new Error('Could not load the sign-in service. Check your internet connection and try again.')); };
      document.head.appendChild(el);
    });
  }
  // Loads Clerk's sign-in code from Clerk's own servers (only when Clerk login is on).
  function loadClerk(a) {
    if (clerkPromise) return clerkPromise;
    clerkPromise = Promise.all([addScript(a.frontendApi + '/npm/@clerk/ui@1/dist/ui.browser.js'), addScript(a.frontendApi + '/npm/@clerk/clerk-js@6/dist/clerk.browser.js', a.publishableKey)])
      .then(function () {
        return window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor }, signInForceRedirectUrl: '/admin', signInFallbackRedirectUrl: '/admin', signUpForceRedirectUrl: '/admin', signUpFallbackRedirectUrl: '/admin', afterSignOutUrl: '/admin', telemetry: false });
      }).then(function () { return window.Clerk; })
      .catch(function (e) { clerkPromise = null; throw e; });
    return clerkPromise;
  }
  function signOutEverywhere() {
    return api('POST', '/api/admin/logout', {}).catch(function () { /* still sign out of Clerk below */ }).then(function () {
      session.user = null;
      return getAuth().then(function (a) {
        if (a.mode !== 'clerk') return;
        return loadClerk(a).then(function (c) { return c.isSignedIn ? c.signOut() : null; });
      }).catch(function () { /* if Clerk can't load we are still signed out of this website */ });
    }).then(function () { go('#/login'); });
  }

  // ---------------------------------------------------------------- login
  function loginView() {
    var card = h('div', { class: 'card' });
    var box = h('div', { class: 'login' }, card);
    mount(box);
    getAuth().then(function (a) { if (a.mode === 'clerk') stepClerk(a); else stepPassword(); }).catch(function () { stepPassword(); });


    function stepClerk(a) {
      head('Admin sign in'); card.classList.add('is-clerk');
      var note = h('div', { class: 'alert alert--info', role: 'status', text: 'Loading secure sign-in…' });
      var mountEl = h('div', { class: 'clerk-mount' });
      var extra = h('div', null);
      card.appendChild(note); card.appendChild(mountEl); card.appendChild(extra);
      var busy = false;
      function fail(Clerk, message) {
        busy = false; clear(mountEl); clear(extra);
        note.hidden = false; note.className = 'alert alert--error'; note.setAttribute('role', 'alert'); note.textContent = message;
        if (Clerk && Clerk.isSignedIn) extra.appendChild(h('button', { class: 'btn btn--outline', type: 'button', text: 'Use a different account', onclick: function () { Clerk.signOut().then(function () { location.href = '/admin'; }); } }));
        else extra.appendChild(h('button', { class: 'btn btn--outline', type: 'button', text: 'Try again', onclick: function () { location.reload(); } }));
      }
      // Clerk proves who you are; our server double-checks the token and the allowed-email list before opening a session.
      function exchange(Clerk) {
        if (busy) return; busy = true; clear(mountEl);
        note.hidden = false; note.className = 'alert alert--info'; note.setAttribute('role', 'status'); note.textContent = 'Signing you in…';
        Clerk.session.getToken().then(function (token) { return api('POST', '/api/admin/login/clerk', { token: token }); })
          .then(function (d) { session.user = d.user; go('#/'); })
          .catch(function (x) { fail(Clerk, x.message); });
      }
      loadClerk(a).then(function (Clerk) {
        if (Clerk.isSignedIn) { exchange(Clerk); return; }
        note.hidden = true;
        Clerk.mountSignIn(mountEl);
        Clerk.addListener(function (e) { if (e && e.session) exchange(Clerk); }, { skipInitialEmit: true });
      }).catch(function (e) { fail(null, e.message); });
    }

    function head(title) { clear(card); card.appendChild(h('img', { src: '/img/logo.png', alt: 'Shree Aakash Bhairab Brass Traders' })); card.appendChild(h('h1', { text: title })); }

    function stepPassword() {
      head('Admin sign in');
      var err = h('div', { class: 'alert alert--error', role: 'alert', hidden: true });
      var u = h('input', { type: 'text', autocomplete: 'username', required: true, autocapitalize: 'none', value: 'admin' });
      var p = h('input', { type: 'password', autocomplete: 'current-password', required: true });
      var btn = h('button', { class: 'btn btn--lg', type: 'submit', text: 'Sign in' });
      card.appendChild(h('form', { onsubmit: function (e) {
        e.preventDefault(); err.hidden = true; btn.disabled = true; btn.textContent = 'Signing in…';
        api('POST', '/api/admin/login', { username: u.value, password: p.value }).then(function (d) {
          if (d.needs2fa) { stepCode(d.ticket); return; }
          session.user = d.user; go('#/');
        }).catch(function (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Sign in'; });
      } }, err, h('div', { class: 'field' }, h('label', { text: 'Username' }), u), h('div', { class: 'field' }, h('label', { text: 'Password' }), p), btn));
      p.focus();
    }

    function stepCode(ticket) {
      head('Enter your code');
      var err = h('div', { class: 'alert alert--error', role: 'alert', hidden: true });
      var c = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: '14', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Authentication code', class: 'codebox' });
      var btn = h('button', { class: 'btn btn--lg', type: 'submit', text: 'Verify & sign in' });
      card.appendChild(h('p', { class: 'muted', style: 'text-align:center', text: 'Open your authenticator app (for example Google Authenticator) and type the 6-digit code for Aakash Brass.' }));
      card.appendChild(h('form', { onsubmit: function (e) {
        e.preventDefault(); err.hidden = true; btn.disabled = true; btn.textContent = 'Checking…';
        api('POST', '/api/admin/login/verify', { ticket: ticket, code: c.value }).then(function (d) { session.user = d.user; go('#/'); })
          .catch(function (x) {
            if (x.code === 'TWOFA_EXPIRED') { stepPassword(); return; }
            err.textContent = x.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Verify & sign in'; c.select();
          });
      } }, err, h('div', { class: 'field' }, h('label', { text: '6-digit code (or a recovery code)' }), c), btn,
        h('p', { style: 'text-align:center;margin-top:14px' }, h('a', { href: '#/login', onclick: function (e) { e.preventDefault(); stepPassword(); }, text: '← Back' }))));
      c.focus();
    }
  }

  // ---------------------------------------------------------------- dashboard
  function dashboardView() {
    loading();
    Promise.all([api('GET', '/api/admin/stats'), api('GET', '/api/admin/products'), api('GET', '/api/admin/payments')]).then(function (r) {
      var s = r[0], products = r[1].products, ps = r[2].settings, oc = s.orders || { action: 0, awaiting: 0, total: 0 };
      var st = s.storage, pct = st.percent, cls = pct >= 100 ? 'full' : pct >= 85 ? 'warn' : '';
      var mb = function (b) { return (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB'; };
      var kids = [
        h('div', { class: 'pagebar' }, h('h1', { text: 'Dashboard' }), h('a', { class: 'btn btn--gold btn--lg', href: '#/products/new', text: '+ Add product' })),
      ];
      if (pct >= 100) kids.push(h('div', { class: 'alert alert--error', role: 'alert' }, h('div', null, STORAGE_FULL, h('small', { text: 'New image uploads are blocked until you delete images or increase STORAGE_LIMIT_MB.' }))));
      else if (pct >= 85) kids.push(h('div', { class: 'alert alert--warn' }, h('div', null, 'Image storage is almost full (' + pct + '%).', h('small', { text: 'Delete unused products or images, or increase the storage limit.' }))));
      if (oc.action > 0) kids.push(h('a', { class: 'alert alert--ok', href: '#/orders', style: 'text-decoration:none' }, h('div', null, oc.action + (oc.action === 1 ? ' order needs' : ' orders need') + ' your attention', h('small', { text: 'Open Orders to prepare, dispatch or complete them.' }))));
      if (!ps.configured) kids.push(h('div', { class: 'alert alert--info' }, h('div', null, 'Online payment is not set up yet.', h('small', null, 'Customers can reserve items for store pickup only. Add your Khalti key in ', h('a', { href: '#/settings', text: 'Settings → Online payments' }), ' to accept payments.'))));
      kids.push(h('div', { class: 'stats' },
        h('a', { class: 'stat stat--link', href: '#/orders' }, h('b', { text: oc.action }), h('span', { text: 'Orders needing action' }), oc.awaiting ? h('small', { class: 'muted', style: 'display:block', text: oc.awaiting + ' awaiting payment' }) : null),
        h('div', { class: 'stat' }, h('b', { text: s.counts.published }), h('span', { text: 'Published products' })),
        h('div', { class: 'stat' }, h('b', { text: s.counts.drafts }), h('span', { text: 'Drafts' })),
        h('div', { class: 'stat' }, h('b', { text: s.counts.outOfStock }), h('span', { text: 'Published & out of stock' })),
        h('div', { class: 'stat' }, h('b', { text: mb(st.usedBytes) }), h('span', { text: 'of ' + mb(st.limitBytes) + ' image storage' }), h('div', { class: 'meter ' + cls }, h('i', { style: 'width:' + Math.min(100, pct) + '%' })))));
      var recent = products.slice(0, 6);
      kids.push(h('div', { class: 'card' }, h('h2', { text: 'Recently updated' }),
        recent.length ? h('ul', { style: 'list-style:none;margin:0;padding:0;display:grid;gap:10px' }, recent.map(function (p) {
          return h('li', { style: 'display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap' },
            h('a', { href: '#/products/' + p.id, text: p.name }), h('span', { class: 'muted', text: npr(p.price) + ' · qty ' + p.quantity }), h('span', { class: 'pill pill--' + p.status, text: p.status }));
        })) : h('p', { class: 'muted', text: 'No products yet. Add your first product to publish it on the website.' })));
      mount(shell('home', kids));
    }).catch(function (e) { mount(shell('home', failure(e))); });
  }

  // ---------------------------------------------------------------- products list
  function productsView() {
    loading();
    var state = { q: '', status: '', category: '' };
    Promise.all([api('GET', '/api/admin/categories'), api('GET', '/api/admin/products')]).then(function (r) {
      var cats = r[0].categories, all = r[1].products;
      var tbody = h('tbody');
      var banner = h('div');
      function savedTick(cell) { var t = cell.querySelector('.saved-tick'); if (!t) return; t.classList.add('on'); setTimeout(function () { t.classList.remove('on'); }, 1500); }
      function quick(p, field, input, cell) {
        var body = {}; body[field] = input.value;
        api('PATCH', '/api/admin/products/' + p.id, body).then(function (d) { p.price = d.product.price; p.quantity = d.product.quantity; savedTick(cell); toast('Saved. Public site updated.', 'ok'); })
          .catch(function (e) { input.value = p[field]; toast(messageFor(e), 'error'); });
      }
      function row(p) {
        var priceIn = h('input', { type: 'number', min: '0', step: '1', value: p.price, 'aria-label': 'Price for ' + p.name });
        var qtyIn = h('input', { type: 'number', min: '0', step: '1', value: p.quantity, class: 'qty', 'aria-label': 'Quantity for ' + p.name });
        var priceCell = h('td', { 'data-label': 'Price (NPR)' }, priceIn, h('span', { class: 'saved-tick', text: '✓' }));
        var qtyCell = h('td', { 'data-label': 'Qty' }, qtyIn, h('span', { class: 'saved-tick', text: '✓' }));
        priceIn.addEventListener('change', function () { quick(p, 'price', priceIn, priceCell); });
        qtyIn.addEventListener('change', function () { quick(p, 'quantity', qtyIn, qtyCell); });
        var feat = h('input', { type: 'checkbox', 'aria-label': 'Featured: ' + p.name }); feat.checked = p.featured;
        feat.addEventListener('change', function () { api('PATCH', '/api/admin/products/' + p.id, { featured: feat.checked }).then(function () { toast(feat.checked ? 'Marked as featured.' : 'Removed from featured.', 'ok'); }).catch(function (e) { feat.checked = !feat.checked; toast(messageFor(e), 'error'); }); });
        var pub = p.status === 'published';
        return h('tr', null,
          h('td', null, p.images[0] ? h('img', { src: p.images[0].thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'thumb-ph' })),
          h('td', null, h('div', { class: 'pname', text: p.name }), h('div', { class: 'pslug', text: p.category ? p.category.name : 'No category' })),
          h('td', { 'data-label': 'Status' }, h('span', { class: 'pill pill--' + p.status, text: p.status })),
          priceCell, qtyCell,
          h('td', { 'data-label': 'Featured' }, h('label', { class: 'check' }, feat, 'Featured')),
          h('td', { class: 'actions' }, h('div', { class: 'row-actions' },
            h('a', { class: 'btn btn--outline btn--sm', href: '#/products/' + p.id, text: 'Edit' }),
            pub ? h('a', { class: 'btn btn--outline btn--sm', href: '/product/' + p.slug, target: '_blank', rel: 'noopener', text: 'View ↗' }) : null,
            h('button', { class: 'btn btn--outline btn--sm', type: 'button', text: pub ? 'Unpublish' : 'Publish', onclick: function (ev) {
              var b = ev.currentTarget; b.disabled = true;
              api('POST', '/api/admin/products/' + p.id + (pub ? '/unpublish' : '/publish'), {}).then(function () { toast(pub ? 'Product unpublished.' : 'Product published successfully!', 'ok'); render(true); })
                .catch(function (e) { b.disabled = false; toast(messageFor(e), 'error'); });
            } }),
            h('button', { class: 'btn btn--danger btn--sm', type: 'button', text: 'Delete', onclick: function () {
              if (!confirm('Delete "' + p.name + '" and its photographs? This cannot be undone.')) return;
              api('DELETE', '/api/admin/products/' + p.id).then(function () { toast('Product deleted.', 'ok'); render(true); }).catch(function (e) { toast(messageFor(e), 'error'); });
            } }))));
      }
      function render(reload) {
        function draw() {
          clear(tbody);
          var q = state.q.toLowerCase();
          var rows = all.filter(function (p) { return (!q || p.name.toLowerCase().indexOf(q) >= 0) && (!state.status || p.status === state.status) && (!state.category || (p.category && p.category.slug === state.category)); });
          if (!rows.length) tbody.appendChild(h('tr', null, h('td', { colspan: '7', class: 'muted', style: 'text-align:center;padding:36px', text: all.length ? 'No products match these filters.' : 'No products yet. Click "Add product" to create your first one.' })));
          rows.forEach(function (p) { tbody.appendChild(row(p)); });
        }
        if (reload) api('GET', '/api/admin/products').then(function (d) { all = d.products; draw(); }).catch(function (e) { clear(banner); banner.appendChild(failure(e)); });
        else draw();
      }
      var search = h('input', { type: 'search', placeholder: 'Search products…', 'aria-label': 'Search products', oninput: function (e) { state.q = e.target.value; render(); } });
      var statusSel = h('select', { 'aria-label': 'Status', onchange: function (e) { state.status = e.target.value; render(); } }, h('option', { value: '', text: 'All statuses' }), h('option', { value: 'published', text: 'Published' }), h('option', { value: 'draft', text: 'Drafts' }));
      var catSel = h('select', { 'aria-label': 'Category', onchange: function (e) { state.category = e.target.value; render(); } }, h('option', { value: '', text: 'All categories' }), cats.map(function (c) { return h('option', { value: c.slug, text: c.name }); }));
      mount(shell('products', [
        h('div', { class: 'pagebar' }, h('h1', { text: 'Products' }), h('a', { class: 'btn btn--gold btn--lg', href: '#/products/new', text: '+ Add product' })),
        banner,
        h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, search), statusSel, catSel),
        h('table', { class: 'list' }, h('thead', null, h('tr', null, ['', 'Product', 'Status', 'Price (NPR)', 'Qty', 'Featured', 'Actions'].map(function (t) { return h('th', { text: t }); }))), tbody),
      ]));
      render();
    }).catch(function (e) { mount(shell('products', failure(e))); });
  }

  // ---------------------------------------------------------------- product editor
  function editorView(id) {
    loading();
    var isNew = id === 'new';
    Promise.all([api('GET', '/api/admin/categories'), isNew ? Promise.resolve(null) : api('GET', '/api/admin/products/' + id)]).then(function (r) {
      buildEditor(r[0].categories, r[1] && r[1].product);
    }).catch(function (e) { mount(shell('products', failure(e))); });
  }

  function buildEditor(cats, existing) {
    var product = existing || null;          // saved product (once created)
    var clientKey = uid();                   // makes repeated submits idempotent
    var busy = false;
    var items = [];                          // image items, in display order

    function mkExisting(im) { return { key: uid(), id: im.id, url: im.thumb, status: 'uploaded', progress: 100, file: null, error: '', fresh: false }; }
    if (product) items = product.images.map(mkExisting);

    var fields = {
      name: h('input', { type: 'text', maxlength: '120', value: product ? product.name : '', placeholder: 'e.g. Pure Copper Water Bottle 1 L' }),
      description: h('textarea', { maxlength: '5000', placeholder: 'Material, size, finish, usage and anything a customer should know.' }),
      price: h('input', { type: 'number', min: '1', step: '1', inputmode: 'numeric', value: product ? product.price : '', placeholder: 'e.g. 2500' }),
      quantity: h('input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', value: product ? product.quantity : '1' }),
      category: h('select', null, h('option', { value: '', text: 'Choose a category…' }), cats.map(function (c) { return h('option', { value: c.id, text: c.name }); })),
      featured: h('input', { type: 'checkbox' }),
    };
    fields.description.value = product ? product.description : '';
    if (product && product.categoryId) fields.category.value = String(product.categoryId);
    fields.featured.checked = !!(product && product.featured);
    var errEls = {};
    function fieldBox(label, key, input, hint) {
      errEls[key] = h('div', { class: 'err', role: 'alert', hidden: true });
      return h('div', { class: 'field' }, h('label', { text: label }), input, hint ? h('small', { text: hint }) : null, errEls[key]);
    }
    function showErrors(map) {
      Object.keys(errEls).forEach(function (k) { errEls[k].hidden = true; if (fields[k]) fields[k].classList.remove('invalid'); });
      var first = null;
      Object.keys(map || {}).forEach(function (k) {
        if (errEls[k]) { errEls[k].textContent = map[k]; errEls[k].hidden = false; if (fields[k]) fields[k].classList.add('invalid'); first = first || (fields[k] || errEls[k]); }
      });
      if (first && first.focus) first.focus();
    }

    var banner = h('div');
    function setBanner(kind, msg, sub) {
      clear(banner);
      if (!msg) return;
      banner.appendChild(h('div', { class: 'alert alert--' + kind, role: kind === 'error' ? 'alert' : 'status' }, h('div', null, msg, sub ? h('small', { text: sub }) : null)));
      banner.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    if (flash) {
      var f = flash; flash = null;
      banner.appendChild(h('div', { class: 'alert alert--ok', role: 'status' }, h('div', null, f.msg,
        f.url ? h('small', null, 'It is live on the website. ', h('a', { href: f.url, target: '_blank', rel: 'noopener', text: 'View it on the website ↗' })) : null)));
    }

    // ---- images
    var tilesEl = h('ul', { class: 'tiles', 'aria-label': 'Product photographs' });
    var imgErr = h('div', { class: 'err', role: 'alert', hidden: true });
    errEls.images = imgErr;
    var fileInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true, onchange: function (e) { addFiles(e.target.files); e.target.value = ''; } });
    var dz = h('button', { type: 'button', class: 'dropzone', onclick: function () { fileInput.click(); } }, h('b', { text: 'Drag & drop photographs here' }), h('span', { text: 'or tap to browse · JPEG, PNG or WebP · up to 12 photos · stored in full original quality' }));
    ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('over'); }); });
    dz.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });

    function addFiles(list) {
      var files = Array.prototype.slice.call(list);
      var room = 12 - items.length;
      if (files.length > room) { toast('You can add up to 12 photographs. Extra files were skipped.', 'error'); files = files.slice(0, Math.max(0, room)); }
      files.forEach(function (f) {
        var it = { key: uid(), id: null, url: URL.createObjectURL(f), status: 'waiting', progress: 0, file: f, error: '', fresh: true };
        if (ALLOWED.indexOf(f.type) < 0) { it.status = 'failed'; it.error = 'Unsupported format. Use JPEG, PNG or WebP.'; }
        items.push(it);
      });
      drawTiles();
    }
    function move(i, d) { var j = i + d; if (j < 0 || j >= items.length) return; var t = items[i]; items[i] = items[j]; items[j] = t; drawTiles(); }
    function makeMain(i) { var t = items.splice(i, 1)[0]; items.unshift(t); drawTiles(); }
    var STATUS = { waiting: 'Waiting to upload', uploading: 'Uploading…', uploaded: 'Uploaded', failed: 'Failed' };
    var dragKey = null;
    function drawTiles() {
      clear(tilesEl);
      items.forEach(function (it, i) {
        var li = h('li', { class: 'tile', draggable: busy ? false : 'true', 'data-key': it.key });
        li.addEventListener('dragstart', function (e) { dragKey = it.key; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', it.key); } catch (x) { /* noop */ } });
        li.addEventListener('dragend', function () { dragKey = null; li.classList.remove('dragging'); });
        li.addEventListener('dragover', function (e) { if (dragKey) { e.preventDefault(); li.classList.add('drop-target'); } });
        li.addEventListener('dragleave', function () { li.classList.remove('drop-target'); });
        li.addEventListener('drop', function (e) {
          li.classList.remove('drop-target');
          if (!dragKey || dragKey === it.key) return;
          e.preventDefault(); e.stopPropagation();
          var from = items.findIndex(function (x) { return x.key === dragKey; }), to = i;
          if (from < 0) return; var m = items.splice(from, 1)[0]; items.splice(to, 0, m); drawTiles();
        });
        li.appendChild(h('img', { src: it.url, alt: 'Photo ' + (i + 1) }));
        if (i === 0) li.appendChild(h('span', { class: 'tile__main', text: 'Main photo' }));
        var body = h('div', { class: 'tile__body' },
          h('div', { class: 'tile__status st-' + it.status, text: STATUS[it.status] + (it.status === 'uploading' ? ' ' + Math.round(it.progress) + '%' : '') }));
        if (it.status === 'uploading') body.appendChild(h('div', { class: 'bar' }, h('i', { style: 'width:' + it.progress + '%' })));
        if (it.error) body.appendChild(h('div', { class: 'tile__err', text: it.error }));
        body.appendChild(h('div', { class: 'tile__btns' },
          h('button', { type: 'button', title: 'Move earlier', 'aria-label': 'Move photo ' + (i + 1) + ' earlier', disabled: busy || i === 0, text: '←', onclick: function () { move(i, -1); } }),
          h('button', { type: 'button', title: 'Move later', 'aria-label': 'Move photo ' + (i + 1) + ' later', disabled: busy || i === items.length - 1, text: '→', onclick: function () { move(i, 1); } }),
          h('button', { type: 'button', title: 'Make main photo', 'aria-label': 'Make photo ' + (i + 1) + ' the main photo', disabled: busy || i === 0, text: '★', onclick: function () { makeMain(i); } }),
          h('button', { type: 'button', title: 'Remove', 'aria-label': 'Remove photo ' + (i + 1), disabled: busy, text: '✕', onclick: function () { items.splice(i, 1); drawTiles(); } })));
        li.appendChild(body);
        tilesEl.appendChild(li);
      });
      if (!items.length) tilesEl.appendChild(h('li', { class: 'muted', style: 'grid-column:1/-1', text: 'No photographs yet. The first photograph is the main one shown on the shop.' }));
    }

    // Uploads every pending image. Returns after all succeed, or throws the first failure.
    function uploadPending(step) {
      var pending = items.filter(function (it) { return it.fresh && it.status !== 'uploaded'; });
      var chain = Promise.resolve();
      pending.forEach(function (it, n) {
        chain = chain.then(function () {
          if (it.file === null) return null;
          step('Uploading images… (' + (n + 1) + ' of ' + pending.length + ')');
          it.status = 'uploading'; it.progress = 0; it.error = ''; drawTiles();
          return prepare(it.file).then(function (p) {
            return postBlob('/api/admin/uploads', p.full, function (f) { it.progress = f * 90; drawTiles(); }).then(function (d) {
              it.id = d.id; it.progress = 92; drawTiles();
              return postBlob('/api/admin/uploads/' + d.id + '/thumb', p.thumb).catch(function (e) { // thumbnail failure must not leave a half-uploaded image
                return api('DELETE', '/api/admin/uploads/' + d.id).catch(function () {}).then(function () { it.id = null; throw e; });
              });
            });
          }).then(function () { it.status = 'uploaded'; it.progress = 100; it.error = ''; drawTiles(); })
            .catch(function (e) { it.status = 'failed'; it.progress = 0; it.error = messageFor(e); drawTiles(); throw e; });
        });
      });
      return chain;
    }
    // Removes images uploaded during a failed attempt so nothing is left behind, and lets the admin retry.
    function rollbackUploads() {
      var jobs = items.filter(function (it) { return it.fresh && it.id; }).map(function (it) {
        var id = it.id;
        return api('DELETE', '/api/admin/uploads/' + id).catch(function () {}).then(function () { it.id = null; if (it.file) { it.status = 'waiting'; it.progress = 0; } });
      });
      return Promise.all(jobs).then(drawTiles);
    }

    // ---- save / publish
    var steps = h('div', { class: 'steps', hidden: true, role: 'status', 'aria-live': 'polite' });
    var stepText = h('span'); steps.appendChild(h('span', { class: 'spin' })); steps.appendChild(stepText);
    var draftBtn = h('button', { class: 'btn btn--outline btn--lg', type: 'button', text: product && product.status === 'published' ? 'Save changes' : 'Save draft' });
    var pubBtn = h('button', { class: 'btn btn--gold btn--lg', type: 'button', text: product && product.status === 'published' ? 'Update published product' : 'Publish product' });
    function lock(on, msg) {
      busy = on; draftBtn.disabled = on; pubBtn.disabled = on; steps.hidden = !on; if (msg) stepText.textContent = msg;
      Array.prototype.forEach.call(app.querySelectorAll('.tile__btns button'), function (b) { if (on) b.disabled = true; });
      if (!on) drawTiles();
    }

    function collect() {
      var errors = {};
      var name = fields.name.value.trim(), price = fields.price.value.trim();
      if (name.length < 2) errors.name = 'Enter a product name.';
      if (price !== '' && !(Number(price) >= 0)) errors.price = 'Enter a valid price in NPR.';
      if (fields.quantity.value.trim() !== '' && !(Number(fields.quantity.value) >= 0)) errors.quantity = 'Enter a valid quantity.';
      return { errors: errors, body: {
        name: name, description: fields.description.value.trim(), price: price === '' ? 0 : Number(price), quantity: fields.quantity.value.trim() === '' ? 0 : Number(fields.quantity.value),
        categoryId: fields.category.value || null, featured: fields.featured.checked,
      } };
    }
    function publishErrors(b) {
      var e = {};
      if (!b.description) e.description = 'A description is required to publish.';
      if (!(b.price > 0)) e.price = 'Enter a price greater than 0 to publish.';
      if (!b.categoryId) e.category = 'Choose a category to publish.';
      if (!items.length) e.images = 'Add at least one photograph to publish.';
      if (items.some(function (i) { return i.status === 'failed' && !i.file; })) e.images = 'Remove the failed photographs, then try again.';
      return e;
    }
    function mapServerFields(f) { var m = {}; Object.keys(f || {}).forEach(function (k) { m[k === 'categoryId' ? 'category' : k] = f[k]; }); return m; }

    function submit(publish) {
      if (busy) return;                               // blocks double-clicks
      setBanner(); showErrors({});
      var c = collect(), errs = c.errors;
      if (publish) { var pe = publishErrors(c.body); Object.keys(pe).forEach(function (k) { errs[k] = errs[k] || pe[k]; }); }
      if (Object.keys(errs).length) { showErrors(errs); setBanner('error', 'Please fix the highlighted fields.'); return; }
      var failedUnreadable = items.filter(function (i) { return i.status === 'failed' && i.file && i.error.indexOf('Unsupported') === 0; });
      if (failedUnreadable.length) { setBanner('error', 'Remove the unsupported files (marked Failed) and try again.'); return; }

      lock(true, 'Uploading images…');
      var wasNew = !product;
      uploadPending(function (m) { stepText.textContent = m; })
        .then(function () {
          stepText.textContent = 'Saving product…';
          var body = Object.assign({}, c.body, { imageIds: items.filter(function (i) { return i.id; }).map(function (i) { return i.id; }) });
          if (!product) { body.clientKey = clientKey; return api('POST', '/api/admin/products', body); }
          return api('PUT', '/api/admin/products/' + product.id, body);
        })
        .then(function (d) {
          product = d.product;
          items.forEach(function (it) { if (it.fresh) it.fresh = false; });   // now owned by the product
          if (!publish) return { product: product, published: false };
          stepText.textContent = 'Publishing product…';
          return api('POST', '/api/admin/products/' + product.id + '/publish', {}).then(function (r) { product = r.product; return { product: product, published: true, url: r.publicUrl }; });
        })
        .then(function (res) {
          lock(false);
          var wasPublished = res.published || (product && product.status === 'published');
          toast(res.published ? 'Product published successfully!' : (wasPublished ? 'Changes saved. The website is updated.' : 'Draft saved.'), 'ok');
          // The editor reloads from the server; carry the confirmation across so it stays on screen.
          flash = res.published ? { msg: 'Product published successfully!', url: res.url }
            : wasPublished ? { msg: 'Changes saved. The website is updated.', url: '/product/' + product.slug }
            : { msg: 'Draft saved. It is not visible on the website until you publish it.' };
          setTimeout(function () { go('#/products/' + product.id); }, 0);
        })
        .catch(function (e) {
          var failedBeforeSave = wasNew && !product;
          var done = Promise.resolve();
          if (failedBeforeSave || (e && e.code === 'STORAGE_FULL')) done = rollbackUploads();
          done.then(function () {
            lock(false);
            if (e && e.fields && Object.keys(e.fields).length) showErrors(mapServerFields(e.fields));
            var full = e && (e.code === 'STORAGE_FULL' || e.status === 507);
            setBanner('error', messageFor(e), full ? 'Nothing was published. Free up space (delete products or images) and press the button again to retry.' : (product ? 'Your product was saved as a draft but is not live yet. Fix the problem and try again.' : 'Nothing was published. You can fix the problem and try again.'));
          });
        });
    }
    draftBtn.addEventListener('click', function () { submit(false); });
    pubBtn.addEventListener('click', function () { submit(true); });

    var pageTitle = product ? 'Edit product' : 'Add product';
    var statusPill = product ? h('span', { class: 'pill pill--' + product.status, text: product.status }) : null;
    var extra = [];
    if (product && product.status === 'published') extra.push(h('a', { class: 'btn btn--outline btn--sm', href: '/product/' + product.slug, target: '_blank', rel: 'noopener', text: 'View on website ↗' }));
    var node = shell('products', [
      h('div', { class: 'pagebar' }, h('div', { style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' }, h('h1', { text: pageTitle }), statusPill), h('div', { class: 'row-actions' }, extra, h('a', { class: 'btn btn--outline btn--sm', href: '#/products', text: '← Products' }))),
      banner,
      h('div', { class: 'editor' },
        h('div', { class: 'card' }, h('h2', { text: 'Photographs' }), dz, fileInput, imgErr, tilesEl),
        h('div', { class: 'card' }, h('h2', { text: 'Details' }),
          fieldBox('Product name', 'name', fields.name),
          fieldBox('Description', 'description', fields.description, 'Shown on the product page. Leave a blank line between paragraphs.'),
          h('div', { class: 'grid2' }, fieldBox('Price (NPR)', 'price', fields.price), fieldBox('Quantity in stock', 'quantity', fields.quantity, '0 shows “Out of stock”.')),
          fieldBox('Category', 'category', fields.category),
          h('label', { class: 'check', style: 'margin-top:6px' }, fields.featured, 'Feature this product on the home page and shop'))),
      h('div', { class: 'actionbar' }, draftBtn, pubBtn, steps),
    ]);
    mount(node);
    drawTiles();
  }


  // ---------------------------------------------------------------- orders: shared helpers
  var STATUS_LABEL = { awaiting_payment: 'Awaiting payment', reserved: 'Reserved for pickup', paid: 'Paid', out_for_delivery: 'Out for delivery', ready_for_pickup: 'Ready for pickup', completed: 'Completed', cancelled: 'Cancelled', expired: 'Expired' };
  var STATUS_TONE = { awaiting_payment: 'wait', reserved: 'new', paid: 'new', out_for_delivery: 'go', ready_for_pickup: 'go', completed: 'done', cancelled: 'closed', expired: 'closed' };
  function fmtTime(ms) { if (!ms) return '—'; try { return new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return String(ms); } }
  function statusPill(o) { return h('span', { class: 'opill opill--' + (STATUS_TONE[o.status] || 'wait'), text: STATUS_LABEL[o.status] || o.status }); }
  function payLabel(o) {
    if (o.paymentStatus === 'refunded') return 'Refunded';
    if (o.paymentMethod === 'khalti') return o.paymentStatus === 'paid' ? 'Paid with Khalti' : 'Khalti — not paid';
    return o.paymentStatus === 'paid' ? 'Paid at store' : 'Pay at store';
  }
  function waLink(o, text) {
    var d = String(o.phone || '').replace(/\D/g, '');
    if (d.length === 10) d = '977' + d;
    return 'https://wa.me/' + d + (text ? '?text=' + encodeURIComponent(text) : '');
  }
  function refreshBadge() {
    if (!session.user) return;
    api('GET', '/api/admin/stats').then(function (s) {
      var n = (s.orders && s.orders.action) || 0;
      document.querySelectorAll('[data-order-badge]').forEach(function (b) { b.textContent = n > 99 ? '99+' : String(n); b.hidden = n < 1; });
    }).catch(function () { /* badge is best-effort */ });
  }
  setInterval(function () { if (!document.hidden) refreshBadge(); }, 45000);

  // ---------------------------------------------------------------- orders list
  var ORDER_FILTERS = [['action', 'Needs action'], ['awaiting', 'Awaiting payment'], ['active', 'All open'], ['completed', 'Completed'], ['closed', 'Cancelled / expired'], ['all', 'Everything']];
  var ordersState = { filter: 'action', q: '' };
  function ordersView() {
    var list = h('div', { class: 'olist' });
    var tabs = h('div', { class: 'otabs', role: 'tablist' });
    var search = h('input', { type: 'search', placeholder: 'Search by order code, name or phone', 'aria-label': 'Search orders', value: ordersState.q });
    var timer = null, seq = 0;
    function drawTabs() {
      clear(tabs);
      ORDER_FILTERS.forEach(function (f) {
        tabs.appendChild(h('button', { type: 'button', role: 'tab', class: 'otab', 'aria-selected': ordersState.filter === f[0] ? 'true' : 'false', text: f[1], onclick: function () { ordersState.filter = f[0]; drawTabs(); load(); } }));
      });
    }
    function load() {
      var my = ++seq;
      var qs = '?filter=' + encodeURIComponent(ordersState.filter) + (ordersState.q ? '&q=' + encodeURIComponent(ordersState.q) : '');
      api('GET', '/api/admin/orders' + qs).then(function (d) {
        if (my !== seq) return;
        clear(list);
        if (!d.orders.length) {
          list.appendChild(h('div', { class: 'card empty' }, h('b', { text: ordersState.q ? 'No orders match your search.' : ordersState.filter === 'action' ? 'Nothing needs your attention.' : 'No orders here yet.' }),
            h('p', { class: 'muted', text: ordersState.filter === 'action' ? 'New paid orders and pickup reservations will appear here.' : 'Orders placed on the website appear in this list.' })));
          return;
        }
        d.orders.forEach(function (o) {
          var items = o.items.map(function (i) { return i.qty + ' × ' + i.name; }).join(', ');
          list.appendChild(h('a', { class: 'orow', href: '#/orders/' + o.id },
            h('div', { class: 'orow__main' },
              h('div', { class: 'orow__top' }, h('b', { class: 'ocode', text: o.code }), statusPill(o), o.flag ? h('span', { class: 'opill opill--flag', text: 'Needs attention' }) : null),
              h('div', { class: 'orow__who', text: o.name + ' · ' + o.phone }),
              h('div', { class: 'muted orow__items', text: items })),
            h('div', { class: 'orow__side' }, h('b', { text: npr(o.total) }), h('span', { class: 'muted', text: (o.fulfilment === 'delivery' ? 'Delivery' : 'Pickup') + ' · ' + payLabel(o) }), h('span', { class: 'muted', text: fmtTime(o.createdAt) }))));
        });
      }).catch(function (e) { if (my === seq) { clear(list); list.appendChild(failure(e)); } });
      refreshBadge();
    }
    search.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { ordersState.q = search.value.trim(); load(); }, 250); });
    drawTabs();
    mount(shell('orders', [h('div', { class: 'pagebar' }, h('h1', { text: 'Orders' }), h('button', { class: 'btn btn--outline btn--sm', type: 'button', text: 'Refresh', onclick: load })), tabs, h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, search)), list]));
    load();
  }

  // ---------------------------------------------------------------- order detail
  function orderView(id) {
    loading();
    api('GET', '/api/admin/orders/' + id).then(function (d) { drawOrder(d.order); }).catch(function (e) { mount(shell('orders', [h('div', { class: 'pagebar' }, h('h1', { text: 'Order' }), h('a', { class: 'btn btn--outline btn--sm', href: '#/orders', text: '← Orders' })), failure(e)])); });
  }
  function drawOrder(o) {
    var busy = false;
    var noteBox = h('textarea', { rows: 3, maxlength: '1000', placeholder: 'Private note (only you can see this)', 'aria-label': 'Private note' });
    noteBox.value = o.adminNote || '';
    function act(action, label, confirmText, extra) {
      if (confirmText && !confirm(confirmText)) return;
      if (busy) return; busy = true;
      api('POST', '/api/admin/orders/' + o.id + '/action', Object.assign({ action: action }, extra || {})).then(function (r) { toast(label, 'ok'); drawOrder(r.order); refreshBadge(); })
        .catch(function (e) { busy = false; toast(messageFor(e), 'error'); });
    }
    function btn(text, cls, fn) { return h('button', { type: 'button', class: 'btn ' + cls, text: text, onclick: fn }); }
    var actions = [];
    var open = ['paid', 'reserved', 'out_for_delivery', 'ready_for_pickup', 'awaiting_payment'].indexOf(o.status) >= 0;
    if (o.status === 'paid' && o.fulfilment === 'delivery') actions.push(btn('Mark out for delivery', '', function () { act('dispatch', 'Marked out for delivery.'); }));
    if (['paid', 'reserved'].indexOf(o.status) >= 0 && o.fulfilment === 'pickup') actions.push(btn('Ready for pickup', '', function () { act('ready', 'Marked ready for pickup.'); }));
    if (['paid', 'reserved', 'out_for_delivery', 'ready_for_pickup'].indexOf(o.status) >= 0) {
      var payAtStore = o.paymentMethod !== 'khalti';
      actions.push(btn(payAtStore ? 'Customer collected & paid — complete' : 'Mark completed', 'btn--gold', function () { act('complete', 'Order completed.', payAtStore ? 'Confirm the customer has paid ' + npr(o.total) + ' at the store and collected the order?' : null); }));
    }
    if (o.paymentMethod === 'khalti' && ['awaiting_payment', 'expired', 'cancelled'].indexOf(o.status) >= 0 || (o.paymentMethod === 'khalti' && o.paymentStatus !== 'paid' && open)) {
      actions.push(btn('Re-check with Khalti', 'btn--outline', function () {
        if (busy) return; busy = true;
        api('POST', '/api/admin/orders/' + o.id + '/recheck', {}).then(function (r) { toast(r.reachable === false ? 'Khalti could not be reached. Try again in a moment.' : 'Checked with Khalti.', r.reachable === false ? 'error' : 'ok'); drawOrder(r.order); refreshBadge(); })
          .catch(function (e) { busy = false; toast(messageFor(e), 'error'); });
      }));
    }
    if (open) {
      var wasPaid = o.paymentMethod === 'khalti' && o.paymentStatus === 'paid';
      actions.push(btn('Cancel order', 'btn--danger', function () { act('cancel', 'Order cancelled.', wasPaid ? 'Cancel this order? The customer already paid online — you will need to refund them in the Khalti dashboard.' : 'Cancel this order and return the items to stock?'); }));
    }
    if (o.paymentStatus === 'paid' && o.paymentMethod === 'khalti' && o.status === 'cancelled') actions.push(btn('Mark refunded', 'btn--gold', function () { act('mark_refunded', 'Marked as refunded.', 'Only press this after you have refunded the customer in the Khalti dashboard. Continue?'); }));
    if (o.flag) actions.push(btn('Dismiss warning', 'btn--outline', function () { act('clear_flag', 'Warning dismissed.'); }));
    actions.push(btn('Print', 'btn--outline', function () { window.print(); }));

    var mapBtn = o.mapUrl ? h('a', { class: 'btn btn--outline btn--sm', href: o.mapUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Open location in Google Maps ↗' }) : h('span', { class: 'muted', text: 'No map location shared.' });
    var waMsg = 'Namaste ' + o.name + ', this is Shree Aakash Bhairab Brass Traders about your order ' + o.code + '.';
    var itemsRows = o.items.map(function (i) {
      return h('tr', null, h('td', null, i.image ? h('img', { src: i.image, alt: '', loading: 'lazy', width: '48', height: '48' }) : h('span', { class: 'thumb-ph' })), h('td', null, i.slug ? h('a', { href: '/product/' + i.slug, target: '_blank', rel: 'noopener', text: i.name }) : i.name), h('td', { class: 'num', text: '× ' + i.qty }), h('td', { class: 'num', text: npr(i.price * i.qty) }));
    });
    var pays = (o.payments || []).length ? h('table', { class: 'ptable' }, h('thead', null, h('tr', null, ['Attempt', 'Khalti status', 'Transaction', 'Time'].map(function (t) { return h('th', { text: t }); }))),
      h('tbody', null, o.payments.map(function (p) { return h('tr', null, h('td', { text: '#' + p.attempt }), h('td', { text: p.status || '—' }), h('td', { text: p.transactionId || '—', class: 'mono' }), h('td', { text: fmtTime(p.createdAt) })); }))) : h('p', { class: 'muted', text: 'No online payment attempts.' });

    var kids = [
      h('div', { class: 'pagebar' }, h('div', { style: 'display:flex;gap:12px;align-items:center;flex-wrap:wrap' }, h('h1', { text: 'Order ' + o.code }), statusPill(o)), h('a', { class: 'btn btn--outline btn--sm', href: '#/orders', text: '← Orders' })),
      o.flag ? h('div', { class: 'alert alert--error', role: 'alert' }, h('div', null, 'Needs your attention', h('small', { text: o.flag }))) : null,
      (o.status === 'awaiting_payment') ? h('div', { class: 'alert alert--info' }, h('div', null, 'Waiting for the customer to pay.', h('small', { text: 'Stock is held until ' + fmtTime(o.reserveUntil) + '. If they pay, this updates automatically; you can also re-check with Khalti.' }))) : null,
      h('div', { class: 'actions-bar' }, actions),
      h('div', { class: 'odetail' },
        h('div', { class: 'card' }, h('h2', { text: 'Customer' }),
          h('dl', { class: 'kv' },
            h('dt', { text: 'Name' }), h('dd', { text: o.name }),
            h('dt', { text: 'Phone' }), h('dd', null, h('a', { href: 'tel:' + o.phone, text: o.phone }), ' ', h('a', { class: 'btn btn--outline btn--sm', href: waLink(o, waMsg), target: '_blank', rel: 'noopener noreferrer', text: 'WhatsApp' })),
            o.email ? h('dt', { text: 'Email' }) : null, o.email ? h('dd', { text: o.email }) : null,
            h('dt', { text: o.fulfilment === 'delivery' ? 'Deliver to' : 'Fulfilment' }), h('dd', { text: o.fulfilment === 'delivery' ? (o.address || '—') + (o.landmark ? ' — Landmark: ' + o.landmark : '') : 'Pick up from the store' }),
            o.fulfilment === 'delivery' ? h('dt', { text: 'Location' }) : null, o.fulfilment === 'delivery' ? h('dd', null, mapBtn, o.lat != null && o.lng != null ? h('small', { class: 'muted', style: 'display:block', text: 'GPS: ' + o.lat + ', ' + o.lng }) : null) : null,
            o.note ? h('dt', { text: 'Customer note' }) : null, o.note ? h('dd', { text: o.note, style: 'white-space:pre-wrap' }) : null,
            h('dt', { text: 'Placed' }), h('dd', { text: fmtTime(o.createdAt) }))),
        h('div', { class: 'card' }, h('h2', { text: 'Payment' }),
          h('dl', { class: 'kv' },
            h('dt', { text: 'Method' }), h('dd', { text: payLabel(o) }),
            o.paidAt ? h('dt', { text: 'Paid at' }) : null, o.paidAt ? h('dd', { text: fmtTime(o.paidAt) }) : null,
            h('dt', { text: 'Stock' }), h('dd', { text: o.stockHeld ? 'Held for this order' : 'Not held' })),
          pays)),
      h('div', { class: 'card', style: 'margin-top:18px' }, h('h2', { text: 'Items' }),
        h('table', { class: 'itable' }, h('tbody', null, itemsRows)),
        h('div', { class: 'totals' }, h('div', null, h('span', { text: 'Subtotal' }), h('span', { text: npr(o.subtotal) })), h('div', null, h('span', { text: 'Delivery' }), h('span', { text: o.deliveryFee ? npr(o.deliveryFee) : (o.fulfilment === 'delivery' ? 'Included' : '—') })), h('div', { class: 'grand' }, h('span', { text: 'Total' }), h('span', { text: npr(o.total) })))),
      h('div', { class: 'card noprint', style: 'margin-top:18px' }, h('h2', { text: 'Private note' }), noteBox,
        h('button', { class: 'btn btn--sm', type: 'button', style: 'margin-top:10px', text: 'Save note', onclick: function () { act('note', 'Note saved.', null, { note: noteBox.value }); } })),
    ];
    mount(shell('orders', kids));
  }

  // ---------------------------------------------------------------- online payments card (used in Settings)
  function paymentsCard(ps) {
    var mode = h('select', { 'aria-label': 'Khalti mode' }, h('option', { value: 'sandbox', text: 'Sandbox (testing — no real money)' }), h('option', { value: 'live', text: 'Live (real payments)' }));
    mode.value = ps.mode;
    var key = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: ps.configured ? '•••••••• saved (ends in ' + ps.keyHint + ') — leave blank to keep' : 'Paste your Khalti secret key', 'aria-label': 'Khalti secret key' });
    var fee = h('input', { type: 'number', min: '0', step: '1', value: String(ps.deliveryFee || 0), 'aria-label': 'Delivery charge in NPR' });
    var status = h('div', { class: 'alert ' + (ps.configured ? 'alert--ok' : 'alert--info') }, ps.configured ? h('div', null, 'Khalti is connected (' + ps.mode + ' mode).', ps.fromEnv ? h('small', { text: 'The key is set on the server (environment variable).' }) : null) : h('div', null, 'Online payment is switched off.', h('small', { text: 'Customers can only reserve for pickup until you add a Khalti key.' })));
    var holder = h('div', null, status);
    function setStatus(kind, msg, sub) { clear(holder); holder.appendChild(h('div', { class: 'alert alert--' + kind, role: kind === 'error' ? 'alert' : 'status' }, h('div', null, msg, sub ? h('small', { text: sub }) : null))); }
    function save() {
      return api('PUT', '/api/admin/payments', { mode: mode.value, secret: key.value, deliveryFee: fee.value }).then(function (r) { key.value = ''; toast('Payment settings saved.', 'ok'); ps = r.settings; key.placeholder = ps.configured ? '•••••••• saved (ends in ' + ps.keyHint + ') — leave blank to keep' : 'Paste your Khalti secret key'; return r; });
    }
    return h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', { text: 'Online payments (Khalti)' }),
      h('p', { class: 'muted', text: 'Customers pay on Khalti’s own secure page; the website only confirms the result with Khalti before an order counts as paid. Cash on delivery is deliberately not offered.' }),
      holder,
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { text: 'Mode' }), mode, h('small', { text: 'Start in Sandbox. Switch to Live only with a live secret key.' })),
        h('div', { class: 'field' }, h('label', { text: 'Secret key' }), key, h('small', { text: 'Never shared with customers or shown again after saving.' }))),
      h('div', { class: 'field', style: 'max-width:280px' }, h('label', { text: 'Delivery charge (NPR)' }), fee, h('small', { text: '0 shows “Included”. Added to delivery orders only; pickup is free.' })),
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn', type: 'button', text: 'Save payment settings', onclick: function () { save().then(function (r) { setStatus(r.settings.configured ? 'ok' : 'info', r.settings.configured ? 'Saved. Khalti is connected (' + r.settings.mode + ' mode).' : 'Saved. No key yet, so online payment is still off.'); }).catch(function (e) { toast(messageFor(e), 'error'); }); } }),
        h('button', { class: 'btn btn--outline', type: 'button', text: 'Save & test connection', onclick: function () {
          save().then(function () { setStatus('info', 'Testing connection to Khalti…'); return api('POST', '/api/admin/payments/check', {}); })
            .then(function (r) { var c = r.result || {}; c.ok ? setStatus('ok', 'Connection works. Khalti accepted your key.') : setStatus('error', c.message || 'Khalti did not accept this key.'); })
            .catch(function (e) { setStatus('error', messageFor(e)); });
        } })),
      h('details', { class: 'howto' }, h('summary', { text: 'Where do I get the key? Limits to know' }),
        h('ul', null,
          h('li', null, 'Testing: create a sandbox merchant at test-admin.khalti.com and copy the secret key from Settings → Keys. Use Khalti’s published test numbers — no real money moves.'),
          h('li', null, 'Real payments: use the secret key from admin.khalti.com for your approved merchant account. Set Mode to Live.'),
          h('li', null, 'Until Khalti finishes your KYC, live payments are capped at NPR 200 per transaction. Minimum online payment is NPR 10.'),
          h('li', null, 'A payment link lasts 60 minutes. Unpaid orders release their stock automatically.'),
          h('li', null, 'Refunds are done in the Khalti merchant dashboard; then press “Mark refunded” on the order.'))));
  }

  // ---------------------------------------------------------------- categories
  function categoriesView() {
    loading();
    api('GET', '/api/admin/categories').then(function (d) {
      var banner = h('div');
      var list = h('div', { style: 'display:grid;gap:12px' });
      function refresh() { api('GET', '/api/admin/categories').then(function (r) { d.categories = r.categories; draw(); }); }
      function draw() {
        clear(list);
        d.categories.forEach(function (c) {
          var name = h('input', { type: 'text', value: c.name, 'aria-label': 'Name' }), desc = h('input', { type: 'text', value: c.description, 'aria-label': 'Description' }), order = h('input', { type: 'number', value: c.sort_order, 'aria-label': 'Order', style: 'max-width:90px' });
          list.appendChild(h('div', { class: 'card' },
            h('div', { class: 'muted', style: 'margin-bottom:8px', text: '/shop?category=' + c.slug + '  ·  ' + c.count + ' published, ' + c.total + ' total' }),
            h('div', { style: 'display:grid;grid-template-columns:1fr 2fr auto;gap:10px;align-items:center' }, name, desc, order),
            h('div', { class: 'row-actions', style: 'margin-top:12px' },
              h('button', { class: 'btn btn--sm', type: 'button', text: 'Save', onclick: function () { api('PUT', '/api/admin/categories/' + c.id, { name: name.value, description: desc.value, sortOrder: order.value }).then(function () { toast('Category saved.', 'ok'); refresh(); }).catch(function (e) { toast(messageFor(e), 'error'); }); } }),
              h('button', { class: 'btn btn--danger btn--sm', type: 'button', text: 'Delete', onclick: function () { if (!confirm('Delete the category "' + c.name + '"?')) return; api('DELETE', '/api/admin/categories/' + c.id).then(function () { toast('Category deleted.', 'ok'); refresh(); }).catch(function (e) { toast(messageFor(e), 'error'); }); } }))));
        });
      }
      var nn = h('input', { type: 'text', placeholder: 'New category name', 'aria-label': 'New category name' }), nd = h('input', { type: 'text', placeholder: 'Short description (optional)', 'aria-label': 'New category description' });
      draw();
      mount(shell('categories', [h('div', { class: 'pagebar' }, h('h1', { text: 'Categories' })), banner,
        h('p', { class: 'muted', text: 'Each category becomes a collection page on the website. A category with no published products shows a friendly “We’re currently updating this collection” page.' }),
        list,
        h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', { text: 'Add a category' }), h('div', { style: 'display:grid;grid-template-columns:1fr 2fr auto;gap:10px;align-items:center' }, nn, nd,
          h('button', { class: 'btn', type: 'button', text: 'Add', onclick: function () { api('POST', '/api/admin/categories', { name: nn.value, description: nd.value, sortOrder: 100 }).then(function () { toast('Category added.', 'ok'); nn.value = ''; nd.value = ''; refresh(); }).catch(function (e) { toast(messageFor(e), 'error'); }); } })))]));
    }).catch(function (e) { mount(shell('categories', failure(e))); });
  }


  // ---------------------------------------------------------------- two-step login card (Settings)
  function securityCard(st) {
    var root = h('div', { class: 'card', style: 'margin-top:16px' });
    draw(st);
    return root;

    function draw(st) {
      clear(root);
      root.appendChild(h('h2', { text: 'Two-step login' }));
      if (!st.enabled) {
        root.appendChild(h('div', { class: 'alert alert--info' }, h('div', null, 'Two-step login is off.', h('small', { text: 'Anyone who learns your password could get in. With two-step login they also need the code on your phone.' }))));
        root.appendChild(h('button', { class: 'btn', type: 'button', text: 'Set up with an authenticator app', onclick: setup }));
        return;
      }
      root.appendChild(h('div', { class: 'alert alert--ok' }, h('div', null, 'Two-step login is on.', h('small', { text: st.recoveryLeft + ' recovery code' + (st.recoveryLeft === 1 ? '' : 's') + ' left.' + (st.recoveryLeft < 3 ? ' Please make new ones below.' : '') }))));
      var pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Your password' });
      var cd = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '14', 'aria-label': 'Authentication code' });
      root.appendChild(h('p', { class: 'muted', text: 'To turn it off or to get new recovery codes, confirm with your password and a fresh code from the app. If the code was just used, wait for the app to show the next one.' }));
      root.appendChild(h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', { text: 'Password' }), pw), h('div', { class: 'field' }, h('label', { text: 'Code from the app' }), cd)));
      root.appendChild(h('div', { class: 'row-actions' },
        h('button', { class: 'btn btn--outline', type: 'button', text: 'Make new recovery codes', onclick: function () {
          api('POST', '/api/admin/2fa/recovery-codes', { password: pw.value, code: cd.value }).then(function (r) { showCodes(r.recoveryCodes, 'New recovery codes made. The old ones no longer work.'); }).catch(function (e) { toast(messageFor(e), 'error'); });
        } }),
        h('button', { class: 'btn btn--danger', type: 'button', text: 'Turn off two-step login', onclick: function () {
          if (!confirm('Turn off two-step login? Your admin will be protected by the password only.')) return;
          api('POST', '/api/admin/2fa/disable', { password: pw.value, code: cd.value }).then(function () { toast('Two-step login turned off.', 'ok'); draw({ enabled: false, recoveryLeft: 0 }); }).catch(function (e) { toast(messageFor(e), 'error'); });
        } })));
    }

    function setup() {
      api('POST', '/api/admin/2fa/setup', {}).then(function (d) {
        clear(root);
        root.appendChild(h('h2', { text: 'Set up two-step login' }));
        var qr = h('div', { class: 'qrbox' }); qr.innerHTML = d.qr; // SVG generated by our own server
        var code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', class: 'codebox', 'aria-label': '6-digit code' });
        var pretty = d.secret.replace(/(.{4})/g, '$1 ').trim();
        root.appendChild(h('div', { class: 'setup' },
          h('ol', { class: 'setup__steps' },
            h('li', null, 'Install ', h('b', { text: 'Google Authenticator' }), ' (or any authenticator app) on your phone.'),
            h('li', null, 'In the app tap ', h('b', { text: '+' }), ' → ', h('b', { text: 'Scan a QR code' }), ' and scan the picture.'),
            h('li', null, 'Type the 6-digit number the app shows for “Aakash Brass” below and press ', h('b', { text: 'Turn on' }), '.')),
          h('div', { class: 'setup__qr' }, qr,
            h('details', null, h('summary', { text: 'Can’t scan? Enter the key by hand' }), h('p', { class: 'mono keyline', text: pretty }), h('small', { class: 'muted', text: 'In the app choose “Enter a setup key”, account “admin”, type: time based.' })))));
        root.appendChild(h('div', { class: 'field', style: 'max-width:260px;margin-top:14px' }, h('label', { text: '6-digit code' }), code));
        root.appendChild(h('div', { class: 'row-actions' },
          h('button', { class: 'btn', type: 'button', text: 'Turn on', onclick: function () {
            api('POST', '/api/admin/2fa/enable', { code: code.value }).then(function (r) { showCodes(r.recoveryCodes, 'Two-step login is now on.'); }).catch(function (e) { toast(messageFor(e), 'error'); });
          } }),
          h('button', { class: 'btn btn--outline', type: 'button', text: 'Cancel', onclick: function () { draw({ enabled: false, recoveryLeft: 0 }); } })));
        code.focus();
      }).catch(function (e) { toast(messageFor(e), 'error'); });
    }

    function showCodes(codes, msg) {
      clear(root);
      root.appendChild(h('h2', { text: 'Save your recovery codes' }));
      root.appendChild(h('div', { class: 'alert alert--ok' }, h('div', null, msg)));
      root.appendChild(h('p', { text: 'If you lose your phone, each of these codes lets you sign in once. They are shown only now. Store them somewhere safe (a password manager or a printout), not on the same phone.' }));
      root.appendChild(h('div', { class: 'recovery mono' }, codes.map(function (c) { return h('span', { text: c }); })));
      var text = 'Shree Aakash Bhairab Brass Traders — admin recovery codes\n\n' + codes.join('\n') + '\n\nEach code works once.\n';
      root.appendChild(h('div', { class: 'row-actions' },
        h('button', { class: 'btn btn--outline', type: 'button', text: 'Copy codes', onclick: function () { if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast('Copied.', 'ok'); }, function () { toast('Could not copy. Select the codes and copy them by hand.', 'error'); }); } }),
        h('button', { class: 'btn btn--outline', type: 'button', text: 'Print', onclick: function () { window.print(); } }),
        h('button', { class: 'btn', type: 'button', text: 'I have saved them', onclick: function () { api('GET', '/api/admin/security').then(draw).catch(function (e) { toast(messageFor(e), 'error'); }); } })));
    }
  }

  // ---------------------------------------------------------------- settings
  function settingsView() {
    loading();
    Promise.all([api('GET', '/api/admin/settings'), api('GET', '/api/admin/payments'), api('GET', '/api/admin/security'), getAuth()]).then(function (all) {
      var d = all[0], s = d.settings, ps = all[1].settings, sec = all[2], au = all[3], pwOn = au.localLogin;
      var embed = h('input', { type: 'url', value: s.customMapEmbed, placeholder: d.defaults.mapEmbed }), dir = h('input', { type: 'url', value: s.customDirections, placeholder: d.defaults.directions }), addr = h('input', { type: 'text', value: s.customAddress, placeholder: d.defaults.addressText });
      var cur = h('input', { type: 'password', autocomplete: 'current-password' }), nw = h('input', { type: 'password', autocomplete: 'new-password' });
      mount(shell('settings', [h('div', { class: 'pagebar' }, h('h1', { text: 'Settings' })),
        pwOn ? securityCard(sec) : h('div', { class: 'card' }, h('h2', { text: 'Sign-in' }), h('div', { class: 'alert alert--ok' }, h('div', null, 'You sign in with Clerk.', h('small', { text: 'Passwords and two-step codes are handled by your Clerk account (Google, email code, etc.). Who may sign in is set by CLERK_ADMIN_EMAILS on the server.' })))),
        paymentsCard(ps),
        h('div', { class: 'card' }, h('h2', { text: 'Store location' }),
          h('p', { class: 'muted', text: 'Optional. Leave blank to use the automatic map. To pin the exact shop, open your shop on Google Maps → Share → Embed a map → copy the address inside src="…" and paste it below.' }),
          h('div', { class: 'field' }, h('label', { text: 'Map embed link' }), embed),
          h('div', { class: 'field' }, h('label', { text: 'Get Directions link' }), dir, h('small', { text: 'A google.com/maps link to your shop (for example from Share → Copy link).' })),
          h('div', { class: 'field' }, h('label', { text: 'Address shown on the website' }), addr),
          h('button', { class: 'btn', type: 'button', text: 'Save location', onclick: function () { api('PUT', '/api/admin/settings', { mapEmbed: embed.value, directions: dir.value, addressText: addr.value }).then(function () { toast('Location saved. Website updated.', 'ok'); }).catch(function (e) { toast(messageFor(e), 'error'); }); } })),
        !pwOn ? null : h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', { text: 'Change password' }),
          h('div', { class: 'grid2' }, h('div', { class: 'field' }, h('label', { text: 'Current password' }), cur), h('div', { class: 'field' }, h('label', { text: 'New password (10+ characters)' }), nw)),
          h('button', { class: 'btn', type: 'button', text: 'Change password', onclick: function () { api('POST', '/api/admin/password', { current: cur.value, next: nw.value }).then(function () { toast('Password changed. Please sign in again.', 'ok'); session.user = null; go('#/login'); }).catch(function (e) { toast(messageFor(e), 'error'); }); } }))]));
    }).catch(function (e) { mount(shell('settings', failure(e))); });
  }

  // ---------------------------------------------------------------- router
  function route() {
    var hash = location.hash || '#/';
    if (!session.user && hash !== '#/login') { return api('GET', '/api/admin/me').then(function (d) { session.user = d.user; if (!session.user) { go('#/login'); return; } route(); }).catch(function () { loginView(); }); }
    if (session.user && hash === '#/login') return go('#/');
    if (hash === '#/login') return loginView();
    var m;
    if (hash === '#/') return dashboardView();
    if (hash === '#/orders') return ordersView();
    if ((m = hash.match(/^#\/orders\/(\d+)$/))) return orderView(m[1]);
    if (hash === '#/products') return productsView();
    if ((m = hash.match(/^#\/products\/(new|\d+)$/))) return editorView(m[1]);
    if (hash === '#/categories') return categoriesView();
    if (hash === '#/settings') return settingsView();
    go('#/');
  }
  window.addEventListener('hashchange', route);
  route();
})();
