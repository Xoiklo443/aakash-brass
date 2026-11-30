'use strict';
const cfg = require('./config');
const icons = require('./icons');
const V = require('./views');
const orders = require('./orders');
const khalti = require('./khalti');
const catalog = require('./catalog');
const { html, raw, esc, formatNPR } = require('./util');
const { catalogVersion } = require('./db');

const B = cfg.business;
const ctx = () => ({ version: catalogVersion(), categories: catalog.categoriesWithCounts(), site: catalog.getSiteSettings() });
const page = (c, o) => V.layout({ ...o, version: c.version, categories: c.categories, noindex: true });
const when = (ms) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Kathmandu', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---------------------------------------------------------------------------
function cartPage() {
  const c = ctx();
  const content = html`
  <section class="pagehead"><div class="container"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><span aria-current="page">Cart</span></nav>
    <h1>Your Cart</h1></div></section>
  <section class="section"><div class="container">
    <div id="cart-root" class="cart" aria-live="polite"><p class="muted">Loading your cart…</p></div>
    <noscript><p class="alert-box">The cart needs JavaScript. Please enable it, or <a href="${V.waLink('Hello! I would like to place an order.')}">order on WhatsApp</a>.</p></noscript>
  </div></section>`;
  return { status: 200, html: page(c, { title: 'Your Cart', content, path: '/cart', active: '/cart' }) };
}

// ---------------------------------------------------------------------------
function checkoutPage() {
  const c = ctx();
  const online = khalti.isConfigured();
  const fee = orders.deliveryFee();
  const content = html`
  <section class="pagehead"><div class="container"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><a href="/cart">Cart</a><span>/</span><span aria-current="page">Checkout</span></nav>
    <h1>Checkout</h1><p class="lead">No account needed. Tell us where to send your order and pay securely online.</p></div></section>
  <section class="section"><div class="container">
    <div id="checkout-root" data-online="${online ? '1' : '0'}" data-fee="${fee}" data-min="${orders.MIN_ONLINE_NPR}">
      <div class="checkout">
        <form id="checkout-form" class="checkout__form" novalidate>
          <div class="co-card">
            <h2>1. Your details</h2>
            <div class="grid-2">
              <label class="field"><span class="field__label">Full name *</span><input name="name" type="text" autocomplete="name" required maxlength="80"><span class="field__err" data-err="name"></span></label>
              <label class="field"><span class="field__label">Phone / WhatsApp *</span><input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="98XXXXXXXX" required maxlength="20"><span class="field__err" data-err="phone"></span></label>
            </div>
            <label class="field"><span class="field__label">Email (optional)</span><input name="email" type="email" autocomplete="email" maxlength="120"><span class="field__err" data-err="email"></span></label>
          </div>

          <div class="co-card">
            <h2>2. How would you like to receive your order?</h2>
            <div class="choices" role="radiogroup" aria-label="Delivery method">
              <label class="choice"><input type="radio" name="fulfilment" value="delivery" checked><span class="choice__body"><strong>${icons.truck} Home delivery</strong><small>Delivered to your address. Paid online.</small></span></label>
              <label class="choice"><input type="radio" name="fulfilment" value="pickup"><span class="choice__body"><strong>${icons.pin} Pick up from our store</strong><small>${c.site.addressText}</small></span></label>
            </div>
            <span class="field__err" data-err="fulfilment"></span>
          </div>

          <div class="co-card" id="delivery-card">
            <h2>3. Delivery address</h2>
            <label class="field"><span class="field__label">Address *</span><textarea name="address" rows="3" maxlength="300" autocomplete="street-address" placeholder="Area / tole, street, house number, city"></textarea><span class="field__err" data-err="address"></span></label>
            <label class="field"><span class="field__label">Nearby landmark (optional)</span><input name="landmark" type="text" maxlength="120" placeholder="e.g. opposite the temple, near the school"></label>
            <div class="loc">
              <p class="field__label">Your location on the map <span class="muted">(helps our rider find you)</span></p>
              <div class="btn-row loc__row">
                <button class="btn btn--outline" type="button" id="share-loc">${icons.navigate} Share my current location</button>
              </div>
              <p class="loc__status" id="loc-status" role="status" hidden></p>
              <input type="hidden" name="lat"><input type="hidden" name="lng">
              <label class="field"><span class="field__label">…or paste a Google Maps link</span><input name="mapLink" type="url" inputmode="url" placeholder="https://maps.app.goo.gl/…" maxlength="500"><span class="field__hint">In Google Maps: tap your location → Share → Copy link.</span><span class="field__err" data-err="mapLink"></span></label>
              <span class="field__err" data-err="location"></span>
            </div>
          </div>

          <div class="co-card">
            <h2 id="pay-heading">4. Payment</h2>
            <div class="choices" role="radiogroup" aria-label="Payment method">
              <label class="choice" id="pay-khalti"><input type="radio" name="payment" value="khalti" ${online ? raw('checked') : raw('disabled')}><span class="choice__body"><strong>Pay online with Khalti</strong><small>${online ? 'Secure payment via Khalti wallet, mobile banking, e-banking or card.' : 'Online payment is temporarily unavailable.'}</small></span></label>
              <label class="choice" id="pay-store" hidden><input type="radio" name="payment" value="store" ${online ? '' : raw('checked')}><span class="choice__body"><strong>Pay at the store</strong><small>Reserve now and pay when you collect. Held for ${Math.round(orders.PICKUP_HOLD_MS / 3600000)} hours.</small></span></label>
            </div>
            <span class="field__err" data-err="payment"></span>
            <label class="field" style="margin-top:14px"><span class="field__label">Note for the shop (optional)</span><textarea name="note" rows="2" maxlength="500" placeholder="Gift wrapping, preferred delivery time, engraving request…"></textarea></label>
          </div>

          <p class="alert-box alert-box--error" id="co-error" role="alert" hidden></p>
          <button class="btn btn--primary btn--lg btn--block" type="submit" id="co-submit">Place order</button>
          <p class="muted small-note">By placing this order you agree to be contacted on the phone number above about your delivery or pickup.</p>
        </form>

        <aside class="co-summary" aria-label="Order summary">
          <h2>Order summary</h2>
          <div id="co-lines"><p class="muted">Loading…</p></div>
          <dl class="totals" id="co-totals" hidden>
            <div><dt>Subtotal</dt><dd id="t-sub"></dd></div>
            <div id="t-fee-row"><dt>Delivery</dt><dd id="t-fee"></dd></div>
            <div class="totals__grand"><dt>Total</dt><dd id="t-total"></dd></div>
          </dl>
          <a class="link-arrow" href="/cart">← Edit cart</a>
        </aside>
      </div>
      <div id="co-empty" hidden><div class="empty"><h2>Your cart is empty</h2><p>Add something beautiful to your cart first.</p><div class="btn-row btn-row--center"><a class="btn btn--primary" href="/shop">Explore Collection</a></div></div></div>
    </div>
    <noscript><p class="alert-box">Checkout needs JavaScript. Please enable it, or <a href="${V.waLink('Hello! I would like to place an order.')}">order on WhatsApp</a>.</p></noscript>
  </div></section>`;
  return { status: 200, html: page(c, { title: 'Checkout', content, path: '/checkout', active: '/cart' }) };
}

// ---------------------------------------------------------------------------
const STATUS = {
  awaiting_payment: ['Waiting for payment', 'Your items are being held for you while you complete the payment.', 'warn'],
  reserved: ['Reserved for pickup', 'Your items are reserved. Please collect and pay at our store.', 'ok'],
  paid: ['Payment received — thank you!', '', 'ok'],
  out_for_delivery: ['Out for delivery', 'Your order is on its way. Keep your phone nearby.', 'ok'],
  ready_for_pickup: ['Ready for pickup', 'Your order is ready. Please visit our store to collect it.', 'ok'],
  completed: ['Order completed', 'Thank you for shopping with us!', 'ok'],
  cancelled: ['Order cancelled', 'This order was cancelled. If you paid online, the refund is handled by us — message us on WhatsApp if you have questions.', 'bad'],
  expired: ['Order expired', 'This order expired because payment was not completed in time. No money was taken. You are welcome to place a new order.', 'bad'],
};

function orderPage(o, { reachable = true } = {}) {
  const c = ctx();
  const [title, baseText, tone] = STATUS[o.status] || [o.status, '', 'warn'];
  let text = baseText;
  if (o.status === 'paid') text = o.fulfilment === 'delivery' ? 'We will contact you on your phone to confirm delivery.' : 'We will message you when your order is ready to collect from our store.';
  const failed = o.status === 'awaiting_payment' && ['User canceled', 'Expired'].includes(o.lastPaymentStatus);
  const pickupShow = o.fulfilment === 'pickup';
  const wa = V.waLink(`Hello! I have a question about my order ${o.code}.`);
  const content = html`
  <section class="pagehead"><div class="container container--narrow"><p class="eyebrow">Order ${o.code}</p>
    <h1>${failed ? 'Payment not completed' : title}</h1>
    <p class="lead">${failed ? 'No money was taken. Your items are still being held — you can try the payment again.' : text}</p></div></section>
  <section class="section"><div class="container container--narrow">
    <div class="order" id="order-root" data-failed="${failed ? 1 : 0}" data-code="${o.code}" data-status="${o.status}" data-awaiting="${o.status === 'awaiting_payment' ? '1' : '0'}">
      <div class="status status--${failed ? 'bad' : tone}" role="status">
        <strong id="order-status-text">${failed ? 'Payment not completed' : title}</strong>
        <span>Order number <b>${o.code}</b> · placed ${when(o.createdAt)}</span>
      </div>
      ${!reachable ? html`<p class="alert-box">We could not confirm your payment with Khalti just now. If you completed the payment, this page will update automatically — you do not need to pay again.</p>` : ''}
      ${o.status === 'awaiting_payment' ? html`<div class="btn-row">
        ${o.payUrl ? html`<a class="btn btn--primary btn--lg" id="pay-now" href="${o.payUrl}">Continue to Khalti payment</a>` : ''}
        ${!o.payUrl && o.canRetryPayment ? html`<button class="btn btn--primary btn--lg" id="retry-pay" type="button">Try payment again</button>` : ''}
        <a class="btn btn--whatsapp btn--lg" href="${wa}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} Need help?</a></div>
        <p class="muted small-note" id="hold-note">Items held until ${when(o.reserveUntil)}.</p><p class="alert-box alert-box--error" id="retry-error" role="alert" hidden></p>` : ''}
      ${o.status === 'reserved' ? html`<p class="muted small-note">Held until ${when(o.reserveUntil)}. After that the reservation is released.</p>` : ''}
      <div class="co-card"><h2>Items</h2>
        <ul class="order-items" role="list">${o.items.map((i) => html`<li>${i.image ? html`<img src="${i.image}" alt="" width="64" height="64" loading="lazy">` : html`<span class="order-items__ph"></span>`}
          <span class="order-items__name">${i.slug ? html`<a href="/product/${i.slug}">${i.name}</a>` : i.name}<small>${formatNPR(i.price)} × ${i.qty}</small></span><b>${formatNPR(i.price * i.qty)}</b></li>`)}</ul>
        <dl class="totals"><div><dt>Subtotal</dt><dd>${formatNPR(o.subtotal)}</dd></div>
          ${o.fulfilment === 'delivery' ? html`<div><dt>Delivery</dt><dd>${o.deliveryFee > 0 ? formatNPR(o.deliveryFee) : 'Included'}</dd></div>` : ''}
          <div class="totals__grand"><dt>Total</dt><dd>${formatNPR(o.total)}</dd></div></dl>
        <p class="muted small-note">Payment: ${o.paymentMethod === 'khalti' ? 'Khalti (online)' : 'Pay at the store'} · ${o.paymentStatus === 'paid' ? 'Paid' : o.paymentStatus === 'refunded' ? 'Refunded' : 'Not paid yet'}</p></div>
      <div class="co-card"><h2>${pickupShow ? 'Pickup' : 'Delivery'}</h2>
        <p><b>${o.name}</b> · <a href="tel:${o.phone}">${o.phone}</a></p>
        ${pickupShow ? html`<p>${c.site.addressText}</p><div class="btn-row"><a class="btn btn--outline" href="${c.site.directions}" target="_blank" rel="noopener noreferrer">${icons.navigate} Get Directions</a></div>`
          : html`<p>${o.address}${o.landmark ? html`<br><span class="muted">Landmark: ${o.landmark}</span>` : ''}</p>${o.mapUrl ? html`<p><a href="${o.mapUrl}" target="_blank" rel="noopener noreferrer">View your shared location on Google Maps</a></p>` : ''}`}</div>
      <div class="btn-row"><a class="btn btn--whatsapp" href="${wa}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} Message us about this order</a><a class="btn btn--outline" href="/shop">Continue shopping</a></div>
      <p class="muted small-note">Save this page's link to check your order status any time.</p>
    </div>
  </div></section>`;
  return { status: 200, html: page(c, { title: `Order ${o.code}`, content, path: `/order/${o.code}` }) };
}

function paymentProblem(message) {
  const c = ctx();
  const content = html`<section class="section notfound"><div class="container container--narrow">
    <p class="eyebrow">Payment</p><h1>We couldn't find that payment</h1><p class="lead">${message}</p>
    <div class="btn-row btn-row--center"><a class="btn btn--primary" href="/shop">Back to shop</a>
    <a class="btn btn--whatsapp" href="${V.waLink('Hello! I need help with a payment on your website.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} WhatsApp Us</a></div></div></section>`;
  return { status: 404, html: page(c, { title: 'Payment', content, path: '/payment' }) };
}

function orderNotFound() {
  return paymentProblem('This order link is not valid. Please check the link you were given, or message us on WhatsApp with your order number.');
}

module.exports = { cartPage, checkoutPage, orderPage, paymentProblem, orderNotFound };
