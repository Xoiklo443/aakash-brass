/* Cart, checkout and order tracking (no dependencies; no account needed) */
(function () {
  'use strict';
  var KEY = 'sab_cart_v1', MAX_QTY = 20;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function el(tag, attrs) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null || c === false) continue; e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }
    return e;
  }
  function npr(n) { return 'NPR ' + Number(n || 0).toLocaleString('en-IN'); }

  // ------------------------------------------------------------------ storage (falls back to memory in private mode)
  var memory = [];
  function read() {
    try { var v = JSON.parse(localStorage.getItem(KEY) || '[]'); if (Array.isArray(v)) return v.filter(function (x) { return x && x.id > 0 && x.qty > 0; }); } catch (e) { return memory; }
    return [];
  }
  function write(items) {
    memory = items;
    try { localStorage.setItem(KEY, JSON.stringify(items)); } catch (e) { /* memory only */ }
    badge();
  }
  function count() { return read().reduce(function (n, i) { return n + i.qty; }, 0); }
  function badge() {
    var n = count();
    $$('[data-cart-count]').forEach(function (b) { b.textContent = n > 99 ? '99+' : String(n); b.hidden = n === 0; });
    var link = $('.cart-link'); if (link) link.setAttribute('aria-label', 'Cart, ' + n + (n === 1 ? ' item' : ' items'));
  }
  function add(id, qty, max) {
    var items = read(), f = items.filter(function (i) { return i.id === id; })[0];
    var cap = Math.min(MAX_QTY, max || MAX_QTY);
    if (f) { if (f.qty >= cap) { write(items); return { ok: false, cap: cap }; } f.qty = Math.min(cap, f.qty + qty); }
    else items.push({ id: id, qty: Math.min(cap, qty) });
    write(items); return { ok: true, cap: cap };
  }
  function setQty(id, qty) { write(read().map(function (i) { return i.id === id ? { id: id, qty: qty } : i; }).filter(function (i) { return i.qty > 0; })); }
  function remove(id) { write(read().filter(function (i) { return i.id !== id; })); }
  function clear() { write([]); }
  function query(extra) { return 'items=' + read().map(function (i) { return i.id + ':' + i.qty; }).join(',') + (extra || ''); }
  window.addEventListener('storage', function (e) { if (e.key === KEY) badge(); });
  window.addEventListener('pageshow', badge);

  function getJSON(url) { return fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' }).then(function (r) { return r.json(); }); }
  function postJSON(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) })
      .then(function (r) { return r.text().then(function (t) { var d = null; try { d = JSON.parse(t); } catch (e) { d = null; } if (!r.ok || !d || d.ok === false) { var err = new Error((d && d.message) || 'Something went wrong. Please try again.'); err.fields = d && d.fields; err.code = d && d.code; throw err; } return d; }); },
        function () { throw new Error('Could not reach the server. Please check your internet connection and try again.'); });
  }

  // ------------------------------------------------------------------ product page buttons
  function initBuy() {
    var box = $('.buy'); if (!box) return;
    var id = Number(box.getAttribute('data-product-id')), max = Number(box.getAttribute('data-max')) || 0;
    var qty = $('[data-qty]', box), msg = $('[data-buy-msg]', box);
    function q() { var n = parseInt(qty && qty.value, 10); return n > 0 ? Math.min(n, Math.min(MAX_QTY, max)) : 1; }
    if (qty) {
      $('[data-qty-minus]', box).addEventListener('click', function () { qty.value = Math.max(1, q() - 1); });
      $('[data-qty-plus]', box).addEventListener('click', function () { qty.value = Math.min(Math.min(MAX_QTY, max), q() + 1); });
      qty.addEventListener('change', function () { qty.value = q(); });
    }
    function say(text, link) {
      msg.textContent = text + ' ';
      if (link) msg.appendChild(el('a', { href: '/cart', text: 'View cart →' }));
    }
    var addBtn = $('[data-add-to-cart]', box), buyBtn = $('[data-buy-now]', box);
    if (addBtn) addBtn.addEventListener('click', function () {
      var r = add(id, q(), max);
      say(r.ok ? 'Added to your cart.' : 'You already have the maximum available (' + r.cap + ') in your cart.', true);
    });
    if (buyBtn) buyBtn.addEventListener('click', function () {
      var items = read(), f = items.filter(function (i) { return i.id === id; })[0];
      if (!f) add(id, q(), max);
      location.href = '/checkout';
    });
  }

  // ------------------------------------------------------------------ cart page
  function initCart() {
    var root = $('#cart-root'); if (!root) return;
    function render() {
      if (!read().length) { renderEmpty(); return; }
      getJSON('/api/cart?' + query()).then(function (d) {
        // Keep stored quantities within what is actually available.
        var fixed = d.lines.filter(function (l) { return l.adjusted && l.available > 0; });
        if (fixed.length) write(read().map(function (i) { var l = d.lines.filter(function (x) { return x.id === i.id; })[0]; return l && l.adjusted && l.available > 0 ? { id: i.id, qty: l.qty } : i; }));
        draw(d);
      }).catch(function () {
        root.textContent = '';
        root.appendChild(el('p', { class: 'alert-box alert-box--error', text: 'We could not load your cart. Please check your connection and reload.' }));
      });
    }
    function renderEmpty() {
      root.textContent = '';
      root.appendChild(el('div', { class: 'empty' }, el('h2', { text: 'Your cart is empty' }), el('p', { text: 'Explore our collections and add something beautiful.' }),
        el('div', { class: 'btn-row btn-row--center' }, el('a', { class: 'btn btn--primary', href: '/shop', text: 'Explore Collection' }))));
    }
    function draw(d) {
      root.textContent = '';
      var bad = d.lines.some(function (l) { return !l.ok; });
      var list = el('ul', { class: 'cart__lines', role: 'list' });
      d.lines.forEach(function (l) {
        var minus = el('button', { type: 'button', 'aria-label': 'Decrease quantity of ' + l.name, text: '−', onclick: function () { setQty(l.id, l.qty - 1); render(); } });
        var plus = el('button', { type: 'button', 'aria-label': 'Increase quantity of ' + l.name, text: '+', onclick: function () { setQty(l.id, l.qty + 1); render(); } });
        if (l.qty >= Math.min(MAX_QTY, l.available)) plus.disabled = true;
        list.appendChild(el('li', { class: 'cart__line' + (l.ok ? '' : ' is-bad') },
          l.image ? el('img', { src: l.image, alt: '', width: 96, height: 96, loading: 'lazy' }) : el('span', { class: 'cart__ph' }),
          el('div', { class: 'cart__info' },
            l.slug ? el('a', { class: 'cart__name', href: '/product/' + l.slug, text: l.name }) : el('span', { class: 'cart__name', text: l.name }),
            el('span', { class: 'cart__price', text: npr(l.price) }),
            l.problem ? el('span', { class: 'cart__problem', text: l.problem + (l.ok ? ' — quantity adjusted.' : '') }) : null,
            el('button', { class: 'cart__remove', type: 'button', text: 'Remove', onclick: function () { remove(l.id); render(); } })),
          el('div', { class: 'cart__qty' }, minus, el('span', { 'aria-live': 'polite', text: String(l.qty) }), plus),
          el('b', { class: 'cart__total', text: l.ok ? npr(l.price * l.qty) : '—' })));
      });
      var side = el('aside', { class: 'cart__summary' }, el('h2', { text: 'Summary' }),
        el('div', { class: 'totals' }, el('div', {}, el('span', { text: 'Subtotal' }), el('b', { text: npr(d.subtotal) }))),
        el('p', { class: 'muted small-note', text: 'Delivery charges and the final total are shown at checkout.' }),
        bad ? el('p', { class: 'alert-box alert-box--error', text: 'Some items are unavailable. Please remove them to continue.' }) : null,
        el('a', { class: 'btn btn--primary btn--lg btn--block' + (bad ? ' is-disabled' : ''), href: bad ? '#' : '/checkout', 'aria-disabled': bad ? 'true' : null, text: 'Proceed to checkout', onclick: function (e) { if (bad) e.preventDefault(); } }),
        el('a', { class: 'btn btn--ghost btn--block', href: '/shop', text: 'Continue shopping' }));
      root.appendChild(el('div', { class: 'cart__grid' }, list, side));
    }
    render();
  }

  // ------------------------------------------------------------------ checkout page
  function initCheckout() {
    var root = $('#checkout-root'); if (!root) return;
    var form = $('#checkout-form'), online = root.getAttribute('data-online') === '1';
    var minOnline = Number(root.getAttribute('data-min')) || 10;
    var submit = $('#co-submit'), errBox = $('#co-error'), summary = { subtotal: 0, deliveryFee: 0, total: 0, lines: [] };
    var CK = 'sab_ck', saved = {};
    function get(name) { return form.elements[name]; }
    function val(name) { return (get(name).value || '').trim(); }
    function fulfilment() { return form.querySelector('input[name=fulfilment]:checked').value; }
    function payment() { var c = form.querySelector('input[name=payment]:checked'); return c ? c.value : ''; }

    try { saved = JSON.parse(localStorage.getItem('sab_customer') || '{}') || {}; } catch (e) { saved = {}; }
    ['name', 'phone', 'email', 'address', 'landmark'].forEach(function (k) { if (saved[k] && get(k)) get(k).value = saved[k]; });

    function clearErrors() { errBox.hidden = true; $$('[data-err]').forEach(function (s) { s.textContent = ''; }); $$('.is-invalid').forEach(function (i) { i.classList.remove('is-invalid'); }); }
    function showErrors(msg, fields) {
      var first = null;
      Object.keys(fields || {}).forEach(function (k) {
        var s = $('[data-err="' + k + '"]'); if (s) s.textContent = fields[k];
        var i = get(k); if (i && i.classList) { i.classList.add('is-invalid'); first = first || i; }
      });
      errBox.textContent = msg; errBox.hidden = false;
      (first || errBox).scrollIntoView({ block: 'center', behavior: 'smooth' }); if (first && first.focus) first.focus({ preventScroll: true });
    }

    // Clear a field's error as soon as the customer edits it; hide the banner once no field errors remain.
    $$('#checkout-form input, #checkout-form textarea').forEach(function (el) {
      el.addEventListener('input', function () {
        el.classList.remove('is-invalid');
        var s = el.name && $('[data-err="' + el.name + '"]'); if (s) s.textContent = '';
        if (!$$('.is-invalid').length && !errBox.getAttribute('data-sticky')) errBox.hidden = true;
      });
    });

    function sync() {
      var f = fulfilment();
      $('#delivery-card').hidden = f !== 'delivery';
      $('#pay-store').hidden = f !== 'pickup';
      var khaltiRadio = form.querySelector('input[name=payment][value=khalti]'), storeRadio = form.querySelector('input[name=payment][value=store]');
      $('#pay-heading').textContent = (f === 'delivery' ? '4' : '3') + '. Payment';
      if (f === 'delivery') { if (online) khaltiRadio.checked = true; storeRadio.checked = false; }
      else if (!online) storeRadio.checked = true;
      var pay = payment();
      $('#t-fee-row').hidden = f !== 'delivery';
      var fee = f === 'delivery' ? Number(root.getAttribute('data-fee')) || 0 : 0;
      var total = summary.subtotal + fee;
      $('#t-sub').textContent = npr(summary.subtotal);
      $('#t-fee').textContent = fee > 0 ? npr(fee) : 'Included';
      $('#t-total').textContent = npr(total);
      var blocked = summary.lines.length === 0 || summary.lines.some(function (l) { return !l.ok; });
      var needsOnline = f === 'delivery' && !online;
      submit.disabled = blocked || needsOnline || !pay;
      submit.textContent = pay === 'khalti' ? 'Pay ' + npr(total) + ' with Khalti' : pay === 'store' ? 'Reserve for pickup' : 'Place order';
      if (needsOnline) { errBox.textContent = 'Delivery orders need online payment, which is temporarily unavailable. Please choose store pickup or message us on WhatsApp.'; errBox.hidden = false; }
      else if (pay === 'khalti' && total < minOnline) { errBox.textContent = 'Online payments must be at least ' + npr(minOnline) + '.'; errBox.hidden = false; submit.disabled = true; }
      else if (errBox.getAttribute('data-sticky') !== '1') errBox.hidden = true;
    }

    function loadSummary() {
      if (!read().length) { $('.checkout').hidden = true; $('#co-empty').hidden = false; return; }
      getJSON('/api/cart?' + query('&fulfilment=' + fulfilment())).then(function (d) {
        summary = d;
        var wrap = $('#co-lines'); wrap.textContent = '';
        var ul = el('ul', { class: 'order-items', role: 'list' });
        d.lines.forEach(function (l) {
          ul.appendChild(el('li', {}, l.image ? el('img', { src: l.image, alt: '', width: 56, height: 56 }) : el('span', { class: 'order-items__ph' }),
            el('span', { class: 'order-items__name' }, l.name, el('small', { text: npr(l.price) + ' × ' + l.qty + (l.problem ? ' — ' + l.problem : '') })),
            el('b', { text: l.ok ? npr(l.price * l.qty) : '—' })));
        });
        wrap.appendChild(ul); $('#co-totals').hidden = false;
        if (d.lines.some(function (l) { return !l.ok; })) { errBox.setAttribute('data-sticky', '1'); errBox.textContent = 'Some items in your cart are unavailable. Please go back to the cart and remove them.'; errBox.hidden = false; }
        sync();
      }).catch(function () { $('#co-lines').textContent = 'Could not load your cart. Please reload.'; });
    }

    $$('input[name=fulfilment], input[name=payment]', form).forEach(function (r) { r.addEventListener('change', function () { loadSummary(); sync(); }); });

    // ---- location sharing (browser Geolocation — no API key, needs permission + https)
    var locBtn = $('#share-loc'), locStatus = $('#loc-status');
    function locSay(text, link) {
      locStatus.hidden = false; locStatus.textContent = text + ' ';
      if (link) { locStatus.appendChild(el('a', { href: link, target: '_blank', rel: 'noopener noreferrer', text: 'Check on map' })); locStatus.appendChild(document.createTextNode(' · ')); locStatus.appendChild(el('button', { type: 'button', class: 'linklike', text: 'Remove', onclick: function () { get('lat').value = ''; get('lng').value = ''; locStatus.hidden = true; } })); }
    }
    if (!('geolocation' in navigator)) locBtn.hidden = true;
    locBtn.addEventListener('click', function () {
      if (!window.isSecureContext) { locSay('Location sharing needs a secure (https) connection. Please paste a Google Maps link instead.'); return; }
      locBtn.disabled = true; locSay('Finding your location… please allow location access when your browser asks.');
      navigator.geolocation.getCurrentPosition(function (pos) {
        locBtn.disabled = false;
        var lat = Math.round(pos.coords.latitude * 1e6) / 1e6, lng = Math.round(pos.coords.longitude * 1e6) / 1e6;
        get('lat').value = lat; get('lng').value = lng;
        locSay('Location captured (accurate to about ' + Math.round(pos.coords.accuracy) + ' m).', 'https://www.google.com/maps?q=' + lat + ',' + lng);
      }, function (err) {
        locBtn.disabled = false;
        locSay(err.code === 1 ? 'Location permission was denied. You can allow it in your browser settings, or paste a Google Maps link below.'
          : err.code === 3 ? 'Finding your location took too long. Please try again, or paste a Google Maps link below.'
          : 'Your location is not available right now. Please paste a Google Maps link below.');
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });

    // ---- submit
    var busy = false;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      clearErrors(); errBox.removeAttribute('data-sticky');
      var f = fulfilment(), body = {
        items: read(), fulfilment: f, payment: payment(), name: val('name'), phone: val('phone'), email: val('email'), note: val('note'),
        address: f === 'delivery' ? val('address') : '', landmark: val('landmark'), mapLink: f === 'delivery' ? val('mapLink') : '',
        lat: f === 'delivery' ? val('lat') : '', lng: f === 'delivery' ? val('lng') : '',
      };
      var ck; try { ck = sessionStorage.getItem(CK); if (!ck) { ck = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()); sessionStorage.setItem(CK, ck); } } catch (x) { ck = String(Date.now()) + Math.random(); }
      body.clientKey = ck;
      busy = true; submit.disabled = true; var label = submit.textContent; submit.textContent = body.payment === 'khalti' ? 'Starting secure payment…' : 'Placing your order…';
      postJSON('/api/orders', body).then(function (d) {
        try { localStorage.setItem('sab_customer', JSON.stringify({ name: body.name, phone: body.phone, email: body.email, address: body.address, landmark: body.landmark })); sessionStorage.removeItem(CK); } catch (x) { /* ignore */ }
        clear();
        submit.textContent = body.payment === 'khalti' ? 'Redirecting to Khalti…' : 'Done!';
        location.href = d.redirect;
      }).catch(function (err) {
        busy = false; submit.textContent = label; sync();
        if (err.code === 'CART_CHANGED' || err.code === 'OUT_OF_STOCK') { errBox.setAttribute('data-sticky', '1'); loadSummary(); }
        showErrors(err.message, err.fields);
        if (err.code === 'PAYMENT_START_FAILED') { try { sessionStorage.removeItem(CK); } catch (x) { /* ignore */ } }
        submit.disabled = false;
      });
    });

    loadSummary(); sync();
  }

  // ------------------------------------------------------------------ order page
  function initOrder() {
    var root = $('#order-root'); if (!root) return;
    var code = root.getAttribute('data-code'), token = new URLSearchParams(location.search).get('t') || '';
    var retry = $('#retry-pay');
    if (retry) retry.addEventListener('click', function () {
      retry.disabled = true; retry.textContent = 'Starting payment…';
      postJSON('/api/orders/' + code + '/pay', { t: token }).then(function (d) { location.href = d.redirect; })
        .catch(function (err) { var b = $('#retry-error'); b.textContent = err.message; b.hidden = false; retry.disabled = false; retry.textContent = 'Try payment again'; });
    });
    if (root.getAttribute('data-awaiting') !== '1') return;
    var tries = 0;
    var timer = setInterval(function () {
      if (document.visibilityState !== 'visible') return;
      if (++tries > 40) { clearInterval(timer); return; }
      getJSON('/api/orders/' + code + '/status?t=' + encodeURIComponent(token)).then(function (d) {
        if (d.status !== 'awaiting_payment' || (d.lastPaymentStatus === 'User canceled' || d.lastPaymentStatus === 'Expired') !== (root.getAttribute('data-failed') === '1')) { clearInterval(timer); location.reload(); }
      }).catch(function () {});
    }, 6000);
  }

  badge(); initBuy(); initCart(); initCheckout(); initOrder();
})();
