'use strict';
const cfg = require('./config');
const catalog = require('./catalog');
const icons = require('./icons');
const V = require('./views');
const { html, raw, esc, formatNPR } = require('./util');
const { catalogVersion } = require('./db');

const B = cfg.business;

// Old / alternative category names that should map to a real collection.
const CATEGORY_ALIASES = {
  'copper-bottle': 'copperware', 'copper-bottles': 'copperware', 'copper-jug': 'copperware', 'copper-jugs': 'copperware',
  copper: 'copperware', murtis: 'murti', statues: 'murti', souvenirs: 'souvenir', 'wall-decoration': 'wall-decor',
  'brass-essential': 'brass-essentials', 'pure-brass-collection': 'pure-brass',
};

function ctx() {
  return { version: catalogVersion(), categories: catalog.categoriesWithCounts(), site: catalog.getSiteSettings() };
}

const page = (c, opts) => V.layout({ ...opts, version: c.version, categories: c.categories });

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
function categoryTile(c, cover) {
  return html`<li><a class="tile" href="/shop?category=${c.slug}">
    <span class="tile__media">${cover ? V.img(cover, c.name, { sizes: '(min-width:900px) 360px, 46vw' }) : html`<span class="tile__mono">${c.name.charAt(0)}</span>`}</span>
    <span class="tile__body"><span class="tile__name">${c.name}</span>
      <span class="tile__count">${c.count > 0 ? `${c.count} ${c.count === 1 ? 'piece' : 'pieces'}` : 'Enquire for availability'}</span></span>
  </a></li>`;
}

function home() {
  const c = ctx();
  const covers = catalog.categoryCovers();
  const featured = catalog.listProducts({ featured: true, sort: 'newest', pageSize: 8 }).items;
  const newest = catalog.listProducts({ sort: 'newest', pageSize: 8 });
  const newArrivals = newest.items.filter((p) => !featured.some((f) => f.id === p.id)).slice(0, 4);
  const hasProducts = newest.total > 0;

  const content = html`
  <section class="hero">
    <div class="container hero__in">
      <div class="hero__text">
        <p class="eyebrow eyebrow--light">${B.addressText}</p>
        <h1>${B.tagline}</h1>
        <p class="hero__lead">Tailored luxury in metalware. Handcrafted brass and copper pieces — from sacred murti to everyday copperware — for homes, hotels and thoughtful corporate gifting.</p>
        <div class="btn-row">
          <a class="btn btn--gold btn--lg" href="/shop">Explore Collection ${icons.arrow}</a>
          <a class="btn btn--whatsapp btn--lg" href="${V.waLink('Hello! I would like to know more about your products.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} WhatsApp Us</a>
        </div>
      </div>
      <div class="hero__art" aria-hidden="true">
        <div class="hero__medallion"><img src="/img/logo.png" width="150" height="150" alt=""></div>
      </div>
    </div>
  </section>

  <section class="trust" aria-label="Why choose us"><div class="container trust__in">
    <div class="trust__item">${icons.star}<span>Handcrafted metalware</span></div>
    <div class="trust__item">${icons.gift}<span>Corporate gifts</span></div>
    <div class="trust__item">${icons.home}<span>Hotel &amp; home décor</span></div>
    <div class="trust__item">${icons.truck}<span>Delivery provided</span></div>
  </div></section>

  <section class="section"><div class="container">
    <header class="section__head"><p class="eyebrow">Shop by collection</p><h2>Our Collections</h2>
      <p class="lead">From copper bottles to brass murti — explore every collection we craft and curate.</p></header>
    <ul class="tiles" role="list">${c.categories.map((cat) => categoryTile(cat, covers.get(cat.id)))}</ul>
  </div></section>

  ${featured.length ? html`<section class="section section--tint"><div class="container">
    <header class="section__head section__head--row"><div><p class="eyebrow">Hand-picked</p><h2>Featured Pieces</h2></div>
      <a class="link-arrow" href="/shop">View all ${icons.arrow}</a></header>
    ${V.productGrid(featured.slice(0, 4))}
  </div></section>` : ''}

  ${newArrivals.length ? html`<section class="section"><div class="container">
    <header class="section__head section__head--row"><div><p class="eyebrow">Just added</p><h2>New Arrivals</h2></div>
      <a class="link-arrow" href="/shop?sort=newest">See what's new ${icons.arrow}</a></header>
    ${V.productGrid(newArrivals)}
  </div></section>` : ''}

  ${!hasProducts ? html`<section class="section"><div class="container">${V.updatingCollection(null, c.categories)}</div></section>` : ''}

  <section class="section section--dark about-snip"><div class="container about-snip__in">
    <div><p class="eyebrow eyebrow--light">Our story</p><h2>Metalware with a heritage soul</h2></div>
    <div><p>${B.name} is a Kathmandu brass and copper house in Indrachowk. We curate handcrafted metalware — murti, copperware, pooja essentials and décor — and tailor pieces for gifting, hotels and homes.</p>
      <a class="btn btn--gold" href="/about">About us ${icons.arrow}</a></div>
  </div></section>

  ${V.storeSection(c.site)}`;

  return { status: 200, html: page(c, { title: '', content, path: '/', active: '/' }) };
}

// ---------------------------------------------------------------------------
// Shop
// ---------------------------------------------------------------------------
function parseShopQuery(sp) {
  const sort = ['recommended', 'newest', 'price-asc', 'price-desc', 'name'].includes(sp.get('sort')) ? sp.get('sort') : 'recommended';
  return {
    category: (sp.get('category') || '').trim().toLowerCase(),
    q: (sp.get('q') || '').trim().slice(0, 80),
    sort,
    avail: sp.get('avail') === 'in' ? 'in' : 'all',
    page: Math.max(1, Math.min(500, parseInt(sp.get('page'), 10) || 1)),
  };
}

function shopUrl(f, extra = {}) {
  const p = new URLSearchParams();
  const m = { ...f, ...extra };
  if (m.category) p.set('category', m.category);
  if (m.q) p.set('q', m.q);
  if (m.sort && m.sort !== 'recommended') p.set('sort', m.sort);
  if (m.avail && m.avail !== 'all') p.set('avail', m.avail);
  if (m.page && m.page > 1) p.set('page', m.page);
  const s = p.toString();
  return '/shop' + (s ? '?' + s : '');
}

function categoryNotFound(c, slug) {
  const content = html`<section class="section notfound"><div class="container container--narrow">
    <p class="eyebrow">Collection not found</p>
    <h1>We couldn't find that collection</h1>
    <p class="lead">The collection “${slug}” doesn't exist on our website. Please choose one of our collections below.</p>
    <ul class="chips chips--center" role="list">${c.categories.map((x) => html`<li><a class="chip" href="/shop?category=${x.slug}">${x.name}</a></li>`)}</ul>
    <div class="btn-row btn-row--center"><a class="btn btn--primary" href="/shop">Explore all products</a>
      <a class="btn btn--whatsapp" href="${V.waLink('Hello! I was looking for a collection that I could not find on your website.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} Ask on WhatsApp</a></div>
  </div></section>`;
  return { status: 404, html: page(c, { title: 'Collection not found', content, path: '/shop', active: '/shop', noindex: true }) };
}

function resultsBody(f, res, category, c) {
  const filtered = !!(f.q || f.avail === 'in');
  if (res.total === 0) {
    return { kind: filtered ? 'none' : 'updating', html: filtered ? V.noResults() : V.updatingCollection(category || null, c.categories) };
  }
  return { kind: 'grid', html: V.productGrid(res.items) };
}

function shop(sp) {
  const c = ctx();
  const f = parseShopQuery(sp);
  if (f.category) {
    const alias = CATEGORY_ALIASES[f.category];
    if (alias && !catalog.getCategory(f.category)) return { status: 301, location: shopUrl(f, { category: alias, page: 1 }) };
  }
  const category = f.category ? c.categories.find((x) => x.slug === f.category) : null;
  if (f.category && !category) return categoryNotFound(c, f.category);

  const res = catalog.listProducts(f);
  const isDefault = !f.category && !f.q && f.avail === 'all' && f.sort === 'recommended' && f.page === 1;
  const totalAll = c.categories.reduce((n, x) => n + x.count, 0);

  let featured = [], arrivals = [];
  if (isDefault && res.total > 0) {
    featured = catalog.listProducts({ featured: true, sort: 'newest', pageSize: 4 }).items;
    arrivals = catalog.listProducts({ sort: 'newest', pageSize: 8 }).items.filter((p) => !featured.some((x) => x.id === p.id)).slice(0, 4);
  }

  const body = resultsBody(f, res, category, c);
  const title = category ? category.name : (f.q ? `Search: ${f.q}` : 'Shop All Collections');
  const showing = Math.min(res.total, (res.page - 1) * res.pageSize + res.items.length);
  const hasFilters = !!(f.q || f.avail === 'in' || f.sort !== 'recommended');

  const content = html`
  <section class="pagehead"><div class="container">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span>${category ? html`<a href="/shop">Shop</a><span>/</span><span aria-current="page">${category.name}</span>` : html`<span aria-current="page">Shop</span>`}</nav>
    <h1>${category ? category.name : 'Explore Our Collection'}</h1>
    <p class="lead">${category ? (category.description || 'Browse this collection.') : 'Every collection, every category — handcrafted brass, copper and metalware from Kathmandu.'}</p>
  </div></section>

  <section class="section section--shop"><div class="container">
    <nav class="catnav" aria-label="Collections"><ul class="chips" role="list">
      <li><a class="chip ${!category ? 'is-active' : ''}" href="/shop" data-category="" ${!category ? raw('aria-current="true"') : ''}>All <small>${totalAll}</small></a></li>
      ${c.categories.map((x) => html`<li><a class="chip ${category && category.slug === x.slug ? 'is-active' : ''}" href="/shop?category=${x.slug}" data-category="${x.slug}" ${category && category.slug === x.slug ? raw('aria-current="true"') : ''}>${x.name} <small>${x.count}</small></a></li>`)}
    </ul></nav>

    <form class="filters" id="filters" method="get" action="/shop" role="search">
      <input type="hidden" name="category" value="${f.category}">
      <label class="field field--search"><span class="sr-only">Search products</span>${icons.search}
        <input type="search" name="q" value="${f.q}" placeholder="Search brass, copper, murti…" maxlength="80" autocomplete="off"></label>
      <label class="field"><span class="field__label">Sort by</span>
        <select name="sort">${[['recommended', 'Recommended'], ['newest', 'Newest first'], ['price-asc', 'Price: low to high'], ['price-desc', 'Price: high to low'], ['name', 'Name: A–Z']].map(([v, l]) => html`<option value="${v}" ${f.sort === v ? raw('selected') : ''}>${l}</option>`)}</select></label>
      <label class="field"><span class="field__label">Availability</span>
        <select name="avail"><option value="all" ${f.avail === 'all' ? raw('selected') : ''}>All items</option><option value="in" ${f.avail === 'in' ? raw('selected') : ''}>In stock only</option></select></label>
      <button class="btn btn--primary filters__apply" type="submit">Apply</button>
    </form>

    ${featured.length ? html`<div class="strip" id="strip-featured"><h2 class="strip__title">Featured</h2>${V.productGrid(featured)}</div>` : ''}
    ${arrivals.length ? html`<div class="strip" id="strip-new"><h2 class="strip__title">New Arrivals</h2>${V.productGrid(arrivals)}</div>` : ''}

    <div class="results" id="results" data-total="${res.total}" data-page="${res.page}" data-has-more="${res.hasMore ? '1' : '0'}" aria-live="polite">
      <div class="results__bar">
        <h2 class="results__title">${isDefault && (featured.length || arrivals.length) ? 'All Products' : (category ? 'Products' : 'Results')}</h2>
        <p class="results__count" id="count">${res.total > 0 ? `Showing ${showing} of ${res.total} ${res.total === 1 ? 'product' : 'products'}` : ''}</p>
        ${hasFilters || f.category ? html`<a class="link-arrow" id="clear" href="/shop">Clear filters</a>` : ''}
      </div>
      <div id="grid-wrap">${body.html}</div>
      ${res.hasMore ? html`<div class="loadmore">
        <button class="btn btn--outline btn--lg" type="button" id="load-more" hidden>Load more products</button>
        <nav class="pager" id="pager" aria-label="Pagination">
          ${res.page > 1 ? html`<a class="btn btn--outline" href="${shopUrl(f, { page: res.page - 1 })}" rel="prev">← Previous</a>` : ''}
          <span>Page ${res.page} of ${res.pages}</span>
          <a class="btn btn--primary" href="${shopUrl(f, { page: res.page + 1 })}" rel="next">Next →</a></nav>
      </div>` : (res.page > 1 ? html`<div class="loadmore"><nav class="pager"><a class="btn btn--outline" href="${shopUrl(f, { page: res.page - 1 })}" rel="prev">← Previous</a><span>Page ${res.page} of ${res.pages}</span></nav></div>` : '')}
    </div>
  </div></section>`;

  return { status: 200, html: page(c, { title, content, path: '/shop', active: '/shop', description: category ? `${category.name} — ${category.description} ${B.name}, Kathmandu.` : undefined }) };
}

// JSON used by the shop page for in-place filtering and "Load more".
function shopApi(sp) {
  const f = parseShopQuery(sp);
  const cats = catalog.categoriesWithCounts();
  const category = f.category ? cats.find((x) => x.slug === f.category) : null;
  if (f.category && !category) return { status: 404, json: { error: 'CATEGORY_NOT_FOUND', message: 'That collection does not exist.' } };
  const res = catalog.listProducts(f);
  const body = resultsBody(f, res, category, { categories: cats });
  const showing = Math.min(res.total, (res.page - 1) * res.pageSize + res.items.length);
  return {
    status: 200,
    json: {
      version: catalogVersion(),
      kind: body.kind,
      page: res.page, pages: res.pages, total: res.total, hasMore: res.hasMore,
      cards: res.items.map((p) => V.productCard(p).s).join(''),
      emptyHtml: body.kind === 'grid' ? '' : body.html.s,
      countText: res.total > 0 ? `Showing ${showing} of ${res.total} ${res.total === 1 ? 'product' : 'products'}` : '',
      url: shopUrl(f),
      category: category ? { slug: category.slug, name: category.name, description: category.description } : null,
      counts: Object.fromEntries(cats.map((x) => [x.slug, x.count])),
      total_all: cats.reduce((n, x) => n + x.count, 0),
    },
  };
}

// ---------------------------------------------------------------------------
// Product detail
// ---------------------------------------------------------------------------
function paragraphs(text) {
  return String(text || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    .map((p) => html`<p>${raw(esc(p).replace(/\n/g, '<br>'))}</p>`);
}

function product(slug) {
  const c = ctx();
  const p = catalog.getPublishedBySlug(slug);
  if (!p) return notFound(c, 'This product is no longer available or the link is incorrect.');
  const rel = catalog.related(p, 4);
  const waText = `Hello! I'm interested in "${p.name}" (${formatNPR(p.price)}).` + (cfg.SITE_URL ? `\n${cfg.SITE_URL}/product/${p.slug}` : '');
  const out = p.availability.key === 'out';
  const jsonld = {
    '@context': 'https://schema.org', '@type': 'Product', name: p.name, description: p.description.slice(0, 500),
    image: p.images.map((i) => V.abs(i.url) || i.url).filter((u) => u.startsWith('http')),
    brand: { '@type': 'Brand', name: B.name },
    offers: { '@type': 'Offer', priceCurrency: 'NPR', price: String(p.price), availability: out ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock' },
  };
  const content = html`
  <section class="section section--product"><div class="container">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><a href="/shop">Shop</a>
      ${p.category ? html`<span>/</span><a href="/shop?category=${p.category.slug}">${p.category.name}</a>` : ''}<span>/</span><span aria-current="page">${p.name}</span></nav>
    <div class="pdp">
      <div class="gallery" data-gallery>
        <div class="gallery__main">${p.images[0]
          ? html`<a class="gallery__zoom" href="${p.images[0].url}" target="_blank" rel="noopener" aria-label="Open full-size photo">${V.img(p.images[0], p.name, { eager: true, sizes: '(min-width:960px) 50vw, 100vw', cls: 'gallery__img' })}</a>`
          : V.img(null, p.name, { cls: 'gallery__img' })}</div>
        ${p.images.length > 1 ? html`<ul class="gallery__thumbs" role="list">${p.images.map((im, i) => html`<li><a href="${im.url}" data-full="${im.url}" data-thumb="${im.thumb}" ${i === 0 ? raw('aria-current="true"') : ''} aria-label="View photo ${i + 1}"><img src="${im.thumb}" alt="" loading="lazy" decoding="async"></a></li>`)}</ul>` : ''}
      </div>
      <div class="pdp__info">
        ${p.category ? html`<a class="card__cat card__cat--lg" href="/shop?category=${p.category.slug}">${p.category.name}</a>` : ''}
        <h1>${p.name}</h1>
        <p class="price price--lg">${formatNPR(p.price)}</p>
        <p class="avail avail--${p.availability.key} avail--lg"><span class="dot"></span>${p.availability.label}</p>
        <div class="prose">${paragraphs(p.description)}</div>
        ${out ? '' : html`<div class="buy" data-product-id="${p.id}" data-max="${p.quantity}">
          <div class="buy__row">
            <div class="qty" role="group" aria-label="Quantity"><button type="button" data-qty-minus aria-label="Decrease quantity">−</button><input type="number" inputmode="numeric" min="1" max="${Math.min(20, p.quantity)}" value="1" data-qty aria-label="Quantity"><button type="button" data-qty-plus aria-label="Increase quantity">+</button></div>
            <button class="btn btn--primary btn--lg" type="button" data-add-to-cart>${icons.cart} Add to cart</button>
            <button class="btn btn--gold btn--lg" type="button" data-buy-now>Buy now</button>
          </div>
          <p class="buy__msg" role="status" data-buy-msg></p>
        </div>`}
        <div class="btn-row btn-row--stack">
          <a class="btn btn--whatsapp btn--lg" href="${V.waLink(waText)}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} ${out ? 'Ask about availability' : 'Ask on WhatsApp'}</a>
          <a class="btn btn--outline btn--lg" href="tel:${B.phone}">${icons.phone} Call ${B.phone}</a>
        </div>
        <ul class="pdp__notes" role="list"><li>${icons.truck}<span>Delivery provided</span></li><li>${icons.gift}<span>Corporate gifting available</span></li></ul>
      </div>
    </div>
  </div></section>
  ${rel.length ? html`<section class="section section--tint"><div class="container"><header class="section__head"><h2>More from ${p.category.name}</h2></header>${V.productGrid(rel)}</div></section>` : ''}`;
  return { status: 200, html: page(c, { title: p.name, description: `${p.name} — ${formatNPR(p.price)}. ${p.description.slice(0, 140)}`, content, path: `/product/${p.slug}`, active: '/shop', image: p.images[0] && p.images[0].url, jsonld }) };
}

// ---------------------------------------------------------------------------
// About / Contact / 404
// ---------------------------------------------------------------------------
function about() {
  const c = ctx();
  const content = html`
  <section class="pagehead"><div class="container"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><span aria-current="page">About</span></nav>
    <h1>About ${B.name}</h1><p class="lead">${B.tagline}. Tailored luxury in metalware.</p></div></section>
  <section class="section"><div class="container about">
    <div class="about__logo"><img src="/img/logo.png" width="150" height="150" alt="${B.name} emblem" loading="lazy"></div>
    <div class="prose prose--lg">
      <p>${B.name} is a brass and copper house in Indrachowk, Kathmandu. We curate and tailor handcrafted metalware — from sacred murti and pooja essentials to copper bottles, jugs, wall décor and souvenirs.</p>
      <p>Whether you are furnishing a home, dressing a hotel lobby or choosing a meaningful corporate gift, we help you find or commission the right piece. Delivery is provided.</p>
      <p>The best way to see the detail in our work is in person. Visit our store in Indrachowk, or message us on WhatsApp with what you are looking for.</p>
      <div class="btn-row"><a class="btn btn--primary btn--lg" href="/shop">Explore Collection ${icons.arrow}</a>
        <a class="btn btn--whatsapp btn--lg" href="${V.waLink('Hello! I would like to know more about your products.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} WhatsApp Us</a></div>
    </div>
  </div></section>
  <section class="section section--tint"><div class="container"><header class="section__head"><h2>What we offer</h2></header>
    <ul class="tiles tiles--text" role="list">${c.categories.map((x) => html`<li><a class="tile tile--text" href="/shop?category=${x.slug}"><span class="tile__name">${x.name}</span><span class="tile__desc">${x.description}</span></a></li>`)}</ul>
  </div></section>`;
  return { status: 200, html: page(c, { title: 'About Us', content, path: '/about', active: '/about' }) };
}

function contact() {
  const c = ctx();
  const content = html`
  <section class="pagehead"><div class="container"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a><span>/</span><span aria-current="page">Contact</span></nav>
    <h1>Contact Us</h1><p class="lead">Questions, custom orders or availability? Message us on WhatsApp, call, or visit the store.</p></div></section>
  <section class="section"><div class="container contact">
    <div class="contact__cards">
      <a class="contact-card contact-card--wa" href="${V.waLink('Hello! I would like to know more about your products.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp}<span><strong>WhatsApp</strong><small>${B.phone}</small></span></a>
      <a class="contact-card" href="tel:${B.phone}">${icons.phone}<span><strong>Call us</strong><small>${B.phone}</small></span></a>
      <a class="contact-card contact-card--ig" href="${B.instagram}" target="_blank" rel="noopener noreferrer">${icons.instagram}<span><strong>Instagram</strong><small>${B.instagramHandle}</small></span></a>
      <a class="contact-card contact-card--fb" href="${B.facebook}" target="_blank" rel="noopener noreferrer">${icons.facebook}<span><strong>Facebook</strong><small>Aakash Vairab Brass Traders</small></span></a>
    </div>
    <form class="wa-form" action="${B.whatsapp}" method="get" target="_blank" id="wa-form">
      <h2>Send us a message on WhatsApp</h2>
      <p>Write your message below and it will open in WhatsApp, ready to send.</p>
      <label class="field"><span class="field__label">Your message</span>
        <textarea name="text" rows="5" required minlength="5" maxlength="1000">Hello! My name is </textarea></label>
      <button class="btn btn--whatsapp btn--lg" type="submit">${icons.whatsapp} Open in WhatsApp</button>
    </form>
  </div></section>
  ${V.storeSection(c.site)}`;
  return { status: 200, html: page(c, { title: 'Contact & Store Location', content, path: '/contact', active: '/contact', description: `Contact ${B.name} on WhatsApp ${B.phone}, or visit our store in ${B.addressText}.` }) };
}

function notFound(c = ctx(), message) {
  const content = html`<section class="section notfound"><div class="container container--narrow">
    <p class="eyebrow">Error 404</p><h1>Page not found</h1>
    <p class="lead">${message || 'The page you are looking for does not exist or may have moved.'}</p>
    <div class="btn-row btn-row--center"><a class="btn btn--primary" href="/">Back to home</a><a class="btn btn--outline" href="/shop">Explore Collection</a>
      <a class="btn btn--whatsapp" href="${V.waLink('Hello! I need some help on your website.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} WhatsApp Us</a></div>
  </div></section>`;
  return { status: 404, html: page(c, { title: 'Page not found', content, path: '/404', noindex: true }) };
}

function serverError() {
  let c;
  try { c = ctx(); } catch (_) { c = { version: 0, categories: [], site: {} }; }
  const content = html`<section class="section notfound"><div class="container container--narrow">
    <p class="eyebrow">Something went wrong</p><h1>We hit a snag</h1>
    <p class="lead">Please try again in a moment. If it keeps happening, message us on WhatsApp and we'll help right away.</p>
    <div class="btn-row btn-row--center"><a class="btn btn--primary" href="/">Back to home</a>
      <a class="btn btn--whatsapp" href="${V.waLink('Hello! I faced a problem on your website.')}" target="_blank" rel="noopener noreferrer">${icons.whatsapp} WhatsApp Us</a></div>
  </div></section>`;
  return { status: 500, html: page(c, { title: 'Something went wrong', content, path: '/error', noindex: true }) };
}

module.exports = { home, shop, shopApi, product, about, contact, notFound, serverError, ctx };
