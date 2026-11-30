'use strict';
const cfg = require('./config');
const icons = require('./icons');
const { html, raw, esc, formatNPR } = require('./util');

const B = cfg.business;

const waLink = (text) => B.whatsapp + (text ? '?text=' + encodeURIComponent(text) : '');
const abs = (p) => (cfg.SITE_URL ? cfg.SITE_URL + p : null);

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------
function img(image, alt, { sizes = '(min-width:1024px) 25vw, (min-width:640px) 33vw, 50vw', eager = false, cls = '' } = {}) {
  if (!image) return html`<div class="img-placeholder ${cls}" role="img" aria-label="${alt}"><span>${B.shortName}</span></div>`;
  const srcset = image.thumb !== image.url ? `${image.thumb} 900w, ${image.url} 3000w` : '';
  return html`<img class="${cls}" src="${image.thumb}" ${srcset ? raw(`srcset="${esc(srcset)}" sizes="${esc(sizes)}"`) : ''}
    alt="${alt}" loading="${eager ? 'eager' : 'lazy'}" decoding="async" ${eager ? raw('fetchpriority="high"') : ''}>`;
}

// ---------------------------------------------------------------------------
// Social buttons (official logos, brand colours)
// ---------------------------------------------------------------------------
function socialButtons({ labels = true, size = '' } = {}) {
  const items = [
    ['whatsapp', 'WhatsApp', B.whatsapp, icons.whatsapp],
    ['instagram', 'Instagram', B.instagram, icons.instagram],
    ['facebook', 'Facebook', B.facebook, icons.facebook],
  ];
  return html`<ul class="social ${size}" role="list">${items.map(([k, label, href, icon]) => html`
    <li><a class="social__btn social__btn--${k}" href="${href}" target="_blank" rel="noopener noreferrer"
      aria-label="${label}${k === 'instagram' ? ' ' + B.instagramHandle : ''} (opens in a new tab)" title="${label}">
      ${icon}${labels ? html`<span>${label}</span>` : ''}</a></li>`)}</ul>`;
}

// ---------------------------------------------------------------------------
// Product card + grid
// ---------------------------------------------------------------------------
function productCard(p) {
  const badges = [];
  if (p.availability.key === 'out') badges.push(html`<span class="badge badge--out">Out of stock</span>`);
  else {
    if (p.featured) badges.push(html`<span class="badge badge--featured">Featured</span>`);
    else if (p.isNew) badges.push(html`<span class="badge badge--new">New</span>`);
  }
  return html`<li class="card">
    <a class="card__media" href="/product/${p.slug}" tabindex="-1" aria-hidden="true">
      ${img(p.images[0], p.name)}
      ${badges.length ? html`<span class="card__badges">${badges}</span>` : ''}
    </a>
    <div class="card__body">
      ${p.category ? html`<a class="card__cat" href="/shop?category=${p.category.slug}">${p.category.name}</a>` : ''}
      <h3 class="card__title"><a href="/product/${p.slug}">${p.name}</a></h3>
      <div class="card__meta">
        <p class="price">${formatNPR(p.price)}</p>
        <p class="avail avail--${p.availability.key}"><span class="dot"></span>${p.availability.label}</p>
      </div>
      <a class="btn btn--outline btn--block" href="/product/${p.slug}">View Product ${icons.arrow}</a>
    </div>
  </li>`;
}

const productGrid = (items) => html`<ul class="grid" role="list">${items.map(productCard)}</ul>`;

function skeletonGrid(n = 8) {
  return html`<ul class="grid grid--skeleton" role="list" aria-hidden="true">${Array.from({ length: n }, () =>
    html`<li class="card card--skeleton"><div class="skel skel--img"></div><div class="card__body"><div class="skel skel--line"></div><div class="skel skel--line skel--short"></div><div class="skel skel--btn"></div></div></li>`)}</ul>`;
}

// ---------------------------------------------------------------------------
// Empty / unavailable states
// ---------------------------------------------------------------------------
function updatingCollection(category, categories) {
  const others = categories.filter((c) => !category || c.slug !== category.slug);
  return html`<section class="empty" aria-labelledby="empty-title">
    <div class="empty__icon">${icons.gift}</div>
    <h2 id="empty-title">We're currently updating this collection.</h2>
    <p>Products from this collection are not currently available for browsing. For personalized orders or availability inquiries, please contact us directly.</p>
    <div class="btn-row btn-row--center">
      <a class="btn btn--whatsapp" href="${waLink(category ? `Hello! I'd like to ask about the ${category.name} collection.` : 'Hello! I would like to ask about your collection.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} WhatsApp Us</a>
      <a class="btn btn--outline" href="/contact">Contact Us</a>
      <a class="btn btn--ghost" href="/shop">Explore Other Collections ${icons.arrow}</a>
    </div>
    ${others.length ? html`<ul class="chips chips--center" role="list">${others.map((c) => html`<li><a class="chip" href="/shop?category=${c.slug}">${c.name}</a></li>`)}</ul>` : ''}
  </section>`;
}

function noResults() {
  return html`<section class="empty empty--small">
    <h2>No products match your search</h2>
    <p>Try a different keyword, or clear the filters to see the full collection.</p>
    <div class="btn-row btn-row--center"><a class="btn btn--primary" href="/shop">Clear filters</a>
    <a class="btn btn--whatsapp" href="${waLink('Hello! I could not find a product on your website. Can you help?')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} Ask on WhatsApp</a></div>
  </section>`;
}

// ---------------------------------------------------------------------------
// Store location (map + directions)
// ---------------------------------------------------------------------------
function storeSection(site, { id = 'visit', heading = 'Visit Our Store' } = {}) {
  return html`<section class="section store" id="${id}" aria-labelledby="${id}-title">
    <div class="container">
      <header class="section__head"><p class="eyebrow">Find us</p><h2 id="${id}-title">${heading}</h2>
        <p class="lead">Come and see our full collection in person. We would be delighted to welcome you.</p></header>
      <div class="store__grid">
        <div class="store__card">
          <h3>${B.name}</h3>
          <ul class="contact-list" role="list">
            <li>${icons.pin}<span>${site.addressText}</span></li>
            <li>${icons.phone}<a href="tel:${B.phone}">${B.phone}</a></li>
          </ul>
          <div class="btn-row">
            <a class="btn btn--primary btn--lg" href="${site.directions}" target="_blank" rel="noopener noreferrer">${icons.navigate} Get Directions</a>
            <a class="btn btn--outline btn--lg" href="${B.mapsShare}" target="_blank" rel="noopener noreferrer">${icons.external} Open in Google Maps</a>
          </div>
          <p class="store__follow">Follow &amp; message us</p>
          ${socialButtons()}
        </div>
        <div class="store__map">
          <iframe title="Map showing the location of ${B.name}" src="${site.mapEmbed}" loading="lazy"
            referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe>
          <p class="store__mapnote">Map not loading? <a href="${B.mapsShare}" target="_blank" rel="noopener noreferrer">Open the location in Google Maps</a>.</p>
        </div>
      </div>
    </div>
  </section>`;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------
const NAV = [['/', 'Home'], ['/shop', 'Shop'], ['/about', 'About'], ['/contact', 'Contact']];

function layout({ title, description, content, path = '/', active = '', version = 0, image = null, jsonld = null, categories = [], noindex = false, status = 200 }) {
  const fullTitle = title ? `${title} | ${B.name}` : `${B.name} — Handcrafted Brass & Copper, Kathmandu`;
  const desc = description || `${B.name}: handcrafted brass, copper and metalware from Indrachowk, Kathmandu. Murti, copperware, pooja essentials, wall décor, corporate gifts and home décor. Delivery provided.`;
  const canon = abs(path);
  const ogImage = image ? abs(image) : abs('/img/logo.png');
  return html`<!doctype html>
<html lang="en" class="no-js">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${fullTitle}</title>
<meta name="description" content="${desc}">
<meta name="theme-color" content="#1c120c">
<meta name="catalog-version" content="${version}">
${noindex ? raw('<meta name="robots" content="noindex">') : ''}
${canon ? raw(`<link rel="canonical" href="${esc(canon)}">`) : ''}
<meta property="og:type" content="website"><meta property="og:site_name" content="${B.name}">
<meta property="og:title" content="${fullTitle}"><meta property="og:description" content="${desc}">
${ogImage ? raw(`<meta property="og:image" content="${esc(ogImage)}">`) : ''}
<link rel="icon" type="image/png" href="/img/favicon.png"><link rel="apple-touch-icon" href="/img/apple-touch-icon.png">
<link rel="preload" href="/fonts/lora-var.woff" as="font" type="font/woff" crossorigin>
<link rel="preload" href="/fonts/dmsans-var.woff" as="font" type="font/woff" crossorigin>
<link rel="stylesheet" href="/css/site.css">
<script src="/js/boot.js"></script>
${jsonld ? raw(`<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>`) : ''}
</head>
<body data-path="${path}">
<a class="skip" href="#main">Skip to main content</a>
<div class="topbar"><div class="container topbar__in">
  <span class="topbar__item">${icons.pin}${B.addressText}</span>
  <a class="topbar__item" href="tel:${B.phone}">${icons.phone}${B.phone}</a>
  <span class="topbar__item topbar__item--hide-sm">${icons.truck}Delivery provided</span>
</div></div>
<header class="header">
  <div class="container header__in">
    <a class="brand" href="/" aria-label="${B.name} — home">
      <img class="brand__logo" src="/img/logo.png" width="56" height="56" alt="">
      <span class="brand__text"><span class="brand__name">Shree Aakash Bhairab</span><span class="brand__sub">Brass Traders</span></span>
    </a>
    <a class="cart-link" href="/cart" aria-label="Cart"><span class="cart-link__icon">${icons.cart}</span><span class="cart-count" data-cart-count hidden>0</span></a>
    <button class="nav-toggle" type="button" aria-expanded="false" aria-controls="nav" aria-label="Open menu">${icons.menu}</button>
    <nav class="nav" id="nav" aria-label="Main">
      <ul role="list">${NAV.map(([href, label]) => html`<li><a href="${href}" ${active === href ? raw('aria-current="page"') : ''}>${label === 'Shop' ? 'Shop' : label}</a></li>`)}</ul>
      <a class="btn btn--primary nav__cta" href="/shop">Explore Collection</a>
    </nav>
  </div>
</header>
<main id="main" tabindex="-1">${content}</main>
<footer class="footer">
  <div class="container footer__grid">
    <div class="footer__brand">
      <img src="/img/logo.png" width="72" height="72" alt="${B.name} logo" loading="lazy">
      <h2>${B.name}</h2>
      <p>${B.tagline}. Tailored luxury in metalware — corporate gifts, hotel &amp; home décor.</p>
      ${socialButtons({ size: 'social--sm' })}
    </div>
    <nav class="footer__col" aria-label="Collections"><h3>Collections</h3>
      <ul role="list">${categories.map((c) => html`<li><a href="/shop?category=${c.slug}">${c.name}</a></li>`)}<li><a href="/shop">All products</a></li></ul></nav>
    <nav class="footer__col" aria-label="Company"><h3>Company</h3>
      <ul role="list"><li><a href="/">Home</a></li><li><a href="/about">About us</a></li><li><a href="/contact">Contact &amp; location</a></li></ul></nav>
    <div class="footer__col"><h3>Visit &amp; contact</h3>
      <ul class="contact-list" role="list">
        <li>${icons.pin}<span>${B.addressText}</span></li>
        <li>${icons.phone}<a href="tel:${B.phone}">${B.phone}</a></li>
        <li>${icons.instagram}<a href="${B.instagram}" target="_blank" rel="noopener noreferrer">${B.instagramHandle}</a></li>
      </ul>
      <a class="btn btn--primary" href="/contact#visit">${icons.navigate} Get Directions</a>
    </div>
  </div>
  <div class="footer__bar"><div class="container"><p>© ${new Date().getFullYear()} ${B.name}. All rights reserved.</p></div></div>
</footer>
<a class="fab" href="${waLink('Hello! I would like to know more about your products.')}" target="_blank" rel="noopener noreferrer" aria-label="Chat on WhatsApp">${icons.whatsapp}<span>Chat with us</span></a>
<script src="/js/site.js" defer></script><script src="/js/cart.js" defer></script>
</body></html>`.s;
}

module.exports = {
  layout, productCard, productGrid, skeletonGrid, updatingCollection, noResults, storeSection,
  socialButtons, img, waLink, abs,
};
