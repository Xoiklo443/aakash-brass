'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startServer, png, uploadImage, createAndPublish, categoryId } = require('./helpers');

let S, c;
const EXACT_STORAGE_MESSAGE = 'Storage ran out. Delete images or upgrade.';

before(async () => { S = await startServer({ MAX_IMAGE_MB: '8' }); c = S.client; });
after(async () => { await S.stop(); });

// ---------------------------------------------------------------------------
test('admin auth: wrong password rejected, correct password accepted, API needs a session', async () => {
  const anon = await c.api('GET', '/api/admin/products');
  assert.equal(anon.status, 401);
  const bad = await c.login('wrong-password');
  assert.equal(bad.status, 401);
  assert.equal(bad.data.message, 'Incorrect username or password.');
  const ok = await c.login();
  assert.equal(ok.status, 200);
  assert.equal((await c.api('GET', '/api/admin/products')).status, 200);
});

test('CSRF: state-changing admin requests without the custom header are refused', async () => {
  const r = await c.req('POST', '/api/admin/products', { json: { name: 'x' }, admin: false });
  assert.equal(r.status, 403);
});

// ---------------------------------------------------------------------------
test('empty catalogue: every page still renders, and an empty collection shows the "updating" state', async () => {
  for (const u of ['/', '/shop', '/about', '/contact']) assert.equal((await c.get(u)).status, 200, u);
  const r = await c.get('/shop?category=copperware');
  assert.equal(r.status, 200);
  assert.match(r.text, /We're currently updating this collection\./);
  assert.match(r.text, /Products from this collection are not currently available for browsing\. For personalized orders or availability inquiries, please contact us directly\./);
  assert.match(r.text, /WhatsApp Us/);
  assert.match(r.text, /Contact Us/);
  assert.match(r.text, /Explore Other Collections/);
});

test('invalid category: styled 404 inside the site design, never a raw error', async () => {
  const r = await c.get('/shop?category=does-not-exist');
  assert.equal(r.status, 404);
  assert.match(r.text, /<header class="header">/);
  assert.match(r.text, /We couldn't find that collection/);
  const j = await c.get('/api/shop?category=does-not-exist');
  assert.equal(j.status, 404);
  assert.equal(j.data.error, 'CATEGORY_NOT_FOUND');
  const p = await c.get('/product/not-a-product');
  assert.equal(p.status, 404);
  assert.match(p.text, /<footer class="footer">/);
  assert.equal((await c.get('/product/%E0%A4%A')).status, 404); // malformed URL escape must not crash
  assert.equal((await c.get('/no/such/page')).status, 404);
});

test('legacy category names redirect to the real collection (301)', async () => {
  const r = await c.get('/shop?category=copper-bottle');
  assert.equal(r.status, 301);
  assert.equal(r.headers.get('location'), '/shop?category=copperware');
  const r2 = await c.get('/category/murti');
  assert.equal(r2.status, 301);
  assert.equal(r2.headers.get('location'), '/shop?category=murti');
});

// ---------------------------------------------------------------------------
let first; // first published product
test('publish flow: draft is hidden, publishing makes it appear immediately without redeploy', async () => {
  const cat = await categoryId(c, 'copperware');
  const ids = [await uploadImage(c, 1), await uploadImage(c, 2), await uploadImage(c, 3)];
  const created = await c.api('POST', '/api/admin/products', { name: 'Pure Copper Bottle', description: 'Hand-hammered copper bottle.\n\nHolds 1 litre.', price: 2500, quantity: 10, categoryId: cat, imageIds: ids, clientKey: 'k-1' });
  assert.equal(created.status, 200);
  const p = created.data.product;
  assert.equal(p.status, 'draft');
  assert.equal(p.images.length, 3);

  // Draft must not be public anywhere
  assert.equal((await c.get(`/product/${p.slug}`)).status, 404);
  assert.doesNotMatch((await c.get('/shop')).text, /Pure Copper Bottle/);

  // Warm the page cache, then publish: the cached page must be invalidated
  await c.get('/shop'); await c.get('/');
  const v0 = (await c.get('/api/catalog/version')).data.version;
  const pub = await c.api('POST', `/api/admin/products/${p.id}/publish`, {});
  assert.equal(pub.status, 200);
  assert.equal(pub.data.publicUrl, `/product/${p.slug}`);
  const v1 = (await c.get('/api/catalog/version')).data.version;
  assert.ok(v1 > v0, 'catalog version must advance');

  const shop = await c.get('/shop');
  assert.match(shop.text, /Pure Copper Bottle/);
  assert.match(shop.text, /NPR 2,500/);
  assert.match((await c.get('/')).text, /Pure Copper Bottle|Copperware/);
  const page = await c.get(`/product/${p.slug}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /NPR 2,500/);
  assert.match(page.text, /<p>Hand-hammered copper bottle\.<\/p>/);
  assert.match(page.text, /<p>Holds 1 litre\.<\/p>/);
  assert.equal((page.text.match(/data-full=/g) || []).length, 3, 'all photographs in gallery');
  first = pub.data.product;
});

test('images are served with long-lived immutable caching and unsafe paths are refused', async () => {
  const url = first.images[0].url;
  const r = await c.get(url);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /immutable/);
  assert.equal(r.headers.get('content-type'), 'image/png');
  for (const bad of ['/uploads/../server.js', '/uploads/%2e%2e%2fserver.js', '/css/../server.js', '/css/%2e%2e/%2e%2e/server.js', '/uploads/app.db']) {
    const x = await c.get(bad);
    assert.equal(x.status, 404, bad);
    assert.doesNotMatch(x.text, /require\(/);
  }
});

test('editing price and quantity updates the public site immediately (availability labels too)', async () => {
  let r = await c.api('PATCH', `/api/admin/products/${first.id}`, { price: 3100 });
  assert.equal(r.status, 200);
  let page = (await c.get(`/product/${first.slug}`)).text;
  assert.match(page, /NPR 3,100/);
  assert.doesNotMatch(page, /NPR 2,500/);
  assert.match(page, /avail--in/);

  await c.api('PATCH', `/api/admin/products/${first.id}`, { quantity: 2 });
  page = (await c.get(`/product/${first.slug}`)).text;
  assert.match(page, /Only 2 left/);

  await c.api('PATCH', `/api/admin/products/${first.id}`, { quantity: 0 });
  page = (await c.get(`/product/${first.slug}`)).text;
  assert.match(page, /Out of stock/);
  assert.match(page, /Ask about availability/);
  const inStock = await c.get('/api/shop?avail=in');
  assert.equal(inStock.data.total, 0, 'out-of-stock product excluded by availability filter');

  await c.api('PATCH', `/api/admin/products/${first.id}`, { quantity: 6, price: 2800 });
  const full = await c.api('PUT', `/api/admin/products/${first.id}`, { name: 'Pure Copper Bottle 1L', description: 'Updated.', price: 2800, quantity: 6, categoryId: first.categoryId, imageIds: first.images.map((i) => i.id) });
  assert.equal(full.status, 200);
  assert.equal(full.data.product.slug, first.slug, 'live URL must not change when renamed');
  assert.match((await c.get(`/product/${first.slug}`)).text, /Pure Copper Bottle 1L/);

  const bad = await c.api('PATCH', `/api/admin/products/${first.id}`, { price: -5 });
  assert.equal(bad.status, 400);
  const bad2 = await c.api('PATCH', `/api/admin/products/${first.id}`, { quantity: 'abc' });
  assert.equal(bad2.status, 400);
});

// ---------------------------------------------------------------------------
test('Explore Collection: products from several categories, featured, new arrivals, search, sort, filters, pagination', async () => {
  const cats = { murti: await categoryId(c, 'murti'), pb: await categoryId(c, 'pure-brass'), wall: await categoryId(c, 'wall-decor') };
  await createAndPublish(c, { name: 'Ganesh Murti', price: 9000, categoryId: cats.murti, featured: true });
  await createAndPublish(c, { name: 'Brass Diya Lamp', price: 800, categoryId: cats.pb });
  await createAndPublish(c, { name: 'Sun Wall Plaque', price: 4500, categoryId: cats.wall, quantity: 0 });
  for (let i = 1; i <= 12; i++) await createAndPublish(c, { name: `Copper Cup ${i}`, price: 300 + i, categoryId: first.categoryId });

  const shop = await c.get('/shop');
  assert.equal(shop.status, 200);
  assert.match(shop.text, /id="strip-featured"/, 'featured strip');
  assert.match(shop.text, /id="strip-new"/, 'new arrivals strip');
  assert.match(shop.text, /Ganesh Murti/);
  for (const name of ['Copperware', 'Murti &amp; Statues', 'Brass Essentials', 'Pure Brass', 'Wall Decor', 'Souvenirs']) assert.ok(shop.text.includes(name), 'category chip ' + name);

  // Default "recommended" first page mixes categories even though copperware has 13 products
  const api1 = (await c.get('/api/shop')).data;
  assert.equal(api1.kind, 'grid');
  const slugsOnPage1 = new Set([...api1.cards.matchAll(/href="\/shop\?category=([a-z-]+)"/g)].map((m) => m[1]));
  assert.ok(slugsOnPage1.size >= 4, 'first page shows at least 4 categories, got ' + [...slugsOnPage1]);

  // Pagination: 16 products, 12 per page
  assert.equal(api1.total, 16);
  assert.equal(api1.hasMore, true);
  const api2 = (await c.get('/api/shop?page=2')).data;
  assert.equal(api2.hasMore, false);
  const ids1 = [...api1.cards.matchAll(/\/product\/([a-z0-9-]+)"/g)].map((m) => m[1]);
  const ids2 = [...api2.cards.matchAll(/\/product\/([a-z0-9-]+)"/g)].map((m) => m[1]);
  assert.equal(new Set([...ids1, ...ids2]).size, 16, 'no duplicates or gaps across pages');
  assert.match((await c.get('/shop?page=2')).text, /Page 2 of 2/);

  // Price sort
  const asc = (await c.get('/api/shop?sort=price-asc&pageSize=50')).data;
  const prices = [...asc.cards.matchAll(/class="price">NPR ([\d,]+)</g)].map((m) => Number(m[1].replace(/,/g, '')));
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b), 'ascending');
  const desc = (await c.get('/api/shop?sort=price-desc')).data;
  const dp = [...desc.cards.matchAll(/class="price">NPR ([\d,]+)</g)].map((m) => Number(m[1].replace(/,/g, '')));
  assert.deepEqual(dp, [...dp].sort((a, b) => b - a), 'descending');
  assert.equal(dp[0], 9000);

  // Search + availability + category filters
  assert.equal((await c.get('/api/shop?q=ganesh')).data.total, 1);
  assert.equal((await c.get('/api/shop?q=copper')).data.total, 13, 'search matches name and category');
  assert.equal((await c.get('/api/shop?q=zzzzzz')).data.kind, 'none');
  assert.equal((await c.get('/api/shop?avail=in')).data.total, 15, 'out-of-stock wall plaque excluded');
  assert.equal((await c.get('/api/shop?category=murti')).data.total, 1);
  assert.match((await c.get('/shop?q=zzzzzz')).text, /No products match your search/);
  assert.equal((await c.get('/api/shop?q=%25')).data.total, 0, 'LIKE wildcards are escaped');
});

test('every category link works, including direct open and refresh; empty collections show the updating state', async () => {
  const home = (await c.get('/')).text;
  const links = new Set([...home.matchAll(/href="(\/shop\?category=[a-z-]+)"/g)].map((m) => m[1]));
  assert.ok(links.size >= 6, 'all six collections linked from home');
  for (const l of links) {
    const r1 = await c.get(l), r2 = await c.get(l);
    assert.equal(r1.status, 200, l);
    assert.equal(r2.status, 200, l + ' (refresh)');
    assert.doesNotMatch(r1.text, /ERR_|undefined|\[object/, l);
  }
  const empty = await c.get('/shop?category=souvenir');
  assert.match(empty.text, /currently updating this collection/);
  const populated = await c.get('/shop?category=copperware');
  assert.doesNotMatch(populated.text, /currently updating this collection/);
  assert.match(populated.text, /Copper Cup/);
  // Every internal link on the shop page resolves
  const shop = (await c.get('/shop')).text;
  const internal = new Set([...shop.matchAll(/href="(\/[^"#]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&')));
  for (const l of internal) {
    const r = await c.get(l);
    assert.ok([200, 301].includes(r.status), `${l} -> ${r.status}`);
  }
});

// ---------------------------------------------------------------------------
test('business details: exact WhatsApp / Instagram / Facebook / Maps links, no localhost, no invented contacts', async () => {
  const WA = 'https://wa.me/9779813412613';
  const IG = 'https://www.instagram.com/brasscrafts_nepal/';
  const FB = 'https://www.facebook.com/p/Aakash-Vairab-Brass-Traders-100049662292188/';
  const MAPS = 'https://share.google/NWyKHZMuunAJdiMnY';
  for (const u of ['/', '/shop', '/about', '/contact', `/product/${first.slug}`]) {
    const t = (await c.get(u)).text;
    assert.ok(t.includes(`href="${WA}`), u + ' has WhatsApp');
    assert.ok(t.includes(`href="${IG}"`), u + ' has Instagram (footer)');
    assert.ok(t.includes(`href="${FB}"`), u + ' has Facebook (footer)');
    assert.ok(t.includes('tel:+9779813412613'), u + ' has phone link');
    assert.doesNotMatch(t, /localhost|127\.0\.0\.1/i, u + ' must not contain localhost');
    // every external link opens safely
    for (const m of t.matchAll(/<a [^>]*href="https?:\/\/[^"]+"[^>]*>/g)) {
      assert.match(m[0], /rel="noopener noreferrer"/, m[0]);
      assert.match(m[0], /target="_blank"/, m[0]);
    }
    // only the official numbers appear
    const phones = new Set([...t.matchAll(/\+977\d{9,10}/g)].map((m) => m[0]));
    assert.deepEqual([...phones], ['+9779813412613'], u);
  }
  for (const u of ['/', '/contact']) {
    const t = (await c.get(u)).text;
    assert.ok(t.includes('id="visit"'), u + ' has store-location section');
    assert.match(t, /Get Directions/);
    assert.match(t, /Open in Google Maps/);
    assert.ok(t.includes(`href="${MAPS}"`), u + ' links the supplied Google Maps link');
    assert.match(t, /<iframe title="Map showing the location of Shree Aakash Bhairab Brass Traders" src="https:\/\/www\.google\.com\/maps\?q=[^"]+&amp;output=embed"/);
    assert.match(t, /Shree Aakash Bhairab Brass Traders/);
  }
  // Social buttons use the official glyph (WhatsApp glyph begins with this path data)
  assert.ok((await c.get('/contact')).text.includes('M17.472 14.382'), 'official WhatsApp logo path');
  assert.ok((await c.get('/contact')).text.includes('M7.03.084'), 'official Instagram logo path');
  assert.ok((await c.get('/contact')).text.includes('M9.101 23.691'), 'official Facebook logo path');
});

test('store location settings: owner can pin exact map; unsafe URLs are rejected', async () => {
  const bad = await c.api('PUT', '/api/admin/settings', { mapEmbed: 'https://evil.example.com/maps?x=1', directions: '', addressText: '' });
  assert.equal(bad.status, 400);
  const bad2 = await c.api('PUT', '/api/admin/settings', { mapEmbed: '', directions: 'javascript:alert(1)', addressText: '' });
  assert.equal(bad2.status, 400);
  const ok = await c.api('PUT', '/api/admin/settings', { mapEmbed: 'https://www.google.com/maps/embed?pb=TESTPIN', directions: 'https://www.google.com/maps/place/Test', addressText: 'Test Address, Kathmandu' });
  assert.equal(ok.status, 200);
  const t = (await c.get('/contact')).text;
  assert.match(t, /maps\/embed\?pb=TESTPIN/);
  assert.match(t, /Test Address, Kathmandu/);
  assert.match(t, /href="https:\/\/www\.google\.com\/maps\/place\/Test"/);
  await c.api('PUT', '/api/admin/settings', { mapEmbed: '', directions: '', addressText: '' });
  assert.doesNotMatch((await c.get('/contact')).text, /TESTPIN/);
});

test('typography: CSS meets the requested size hierarchy', async () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/site.css'), 'utf8');
  assert.match(css, /--h1: clamp\(2\.5rem, 1\.4rem \+ 4\.4vw, 4rem\)/, 'hero 40→64px');
  assert.match(css, /--h2: clamp\(1\.875rem, 1\.35rem \+ 2vw, 2\.625rem\)/, 'sections 30→42px');
  assert.match(css, /--h3: clamp\(1\.125rem, 1\.05rem \+ \.3vw, 1\.375rem\)/, 'product names 18→22px');
  assert.match(css, /body \{[^}]*font-size: 1\.0625rem/, 'body 17px');
  assert.match(css, /\.nav a:not\(\.btn\) \{[^}]*font-size: 1\.0625rem/, 'nav 17px');
  assert.match(css, /\.btn \{[^}]*font: 600 1rem/, 'buttons 16px');
  assert.match(css, /--serif: 'Lora'/);
  assert.doesNotMatch(css.replace(/@font-face[^}]*}/g, ''), /font-weight:\s*(100|200|300)\s*[;}]/, 'no thin weights');
});

// ---------------------------------------------------------------------------
test('publish validation: incomplete products cannot go live and stay drafts', async () => {
  const noImg = await c.api('POST', '/api/admin/products', { name: 'No Photo Item', description: 'x', price: 100, quantity: 1, categoryId: first.categoryId, imageIds: [], clientKey: 'np' });
  assert.equal(noImg.status, 200);
  const pub = await c.api('POST', `/api/admin/products/${noImg.data.product.id}/publish`, {});
  assert.equal(pub.status, 400);
  assert.match(pub.data.message, /photograph/i);
  assert.equal((await c.get(`/product/${noImg.data.product.slug}`)).status, 404);
  assert.doesNotMatch((await c.get('/shop')).text, /No Photo Item/);

  const noPrice = await c.api('POST', '/api/admin/products', { name: 'Free Thing', description: 'x', price: 0, quantity: 1, categoryId: first.categoryId, imageIds: [await uploadImage(c, 9)], clientKey: 'fp' });
  const pub2 = await c.api('POST', `/api/admin/products/${noPrice.data.product.id}/publish`, {});
  assert.equal(pub2.status, 400);
  assert.ok(pub2.data.fields.price);

  const badName = await c.api('POST', '/api/admin/products', { name: ' ', price: 1 });
  assert.equal(badName.status, 400);
  assert.ok(badName.data.fields.name);
  const badCat = await c.api('POST', '/api/admin/products', { name: 'Ghost', categoryId: 9999 });
  assert.equal(badCat.status, 400);
});

test('double-clicking Publish cannot create duplicates (idempotent clientKey)', async () => {
  const id = await uploadImage(c, 4);
  const body = { name: 'Idempotent Bell', description: 'd', price: 700, quantity: 2, categoryId: first.categoryId, imageIds: [id], clientKey: 'same-key' };
  const [a, b] = await Promise.all([c.api('POST', '/api/admin/products', body), c.api('POST', '/api/admin/products', body)]);
  const ok = [a, b].filter((r) => r.status === 200);
  assert.ok(ok.length >= 1);
  const list = (await c.api('GET', '/api/admin/products?q=Idempotent')).data.products;
  assert.equal(list.length, 1, 'exactly one product');
});

test('unpublish and delete remove the product from the public site and delete its image files', async () => {
  const p = await createAndPublish(c, { name: 'Temporary Item', categoryId: first.categoryId }, 2);
  const files = p.images.map((i) => path.join(S.dir, i.url.replace(/^\//, '').replace('uploads/', 'uploads/')));
  assert.equal((await c.get(`/product/${p.slug}`)).status, 200);
  await c.api('POST', `/api/admin/products/${p.id}/unpublish`, {});
  assert.equal((await c.get(`/product/${p.slug}`)).status, 404);
  await c.api('POST', `/api/admin/products/${p.id}/publish`, {});
  assert.equal((await c.get(`/product/${p.slug}`)).status, 200);
  for (const f of files) assert.ok(fs.existsSync(f), 'file exists before delete');
  const del = await c.api('DELETE', `/api/admin/products/${p.id}`);
  assert.equal(del.status, 200);
  assert.equal((await c.get(`/product/${p.slug}`)).status, 404);
  for (const f of files) assert.ok(!fs.existsSync(f), 'file removed after delete');
});

test('image upload validation: wrong format (415), oversized (413), empty (400); never reported as storage full', async () => {
  const notImage = await c.upload('/api/admin/uploads', Buffer.from('<html>not an image</html>'.repeat(5)), 'image/png');
  assert.equal(notImage.status, 415);
  assert.equal(notImage.data.code, 'INVALID_IMAGE');
  assert.notEqual(notImage.data.message, EXACT_STORAGE_MESSAGE);
  const empty = await c.upload('/api/admin/uploads', Buffer.alloc(0));
  assert.equal(empty.status, 400);
  const gif = await c.upload('/api/admin/uploads', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64)]), 'image/gif');
  assert.equal(gif.status, 415);
  const big = await c.upload('/api/admin/uploads', Buffer.concat([png(8, 8), Buffer.alloc(9 * 1024 * 1024)]));
  assert.equal(big.status, 413);
  assert.equal(big.data.code, 'FILE_TOO_LARGE');
  assert.notEqual(big.data.message, EXACT_STORAGE_MESSAGE);
  const anon = require('./helpers');
  const S2 = S.client; S2.clearCookie();
  const noAuth = await S2.upload('/api/admin/uploads', png());
  assert.equal(noAuth.status, 401);
  await S2.login();
});

test('XSS: product text is escaped everywhere on the public site', async () => {
  const p = await createAndPublish(c, { name: '<script>alert(1)</script> Lamp', description: '<img src=x onerror=alert(2)>\n\n"quoted" & more', categoryId: first.categoryId });
  for (const u of ['/shop', '/', `/product/${p.slug}`, '/api/shop?q=lamp']) {
    const r = await c.get(u);
    const body = r.data ? r.data.cards : r.text;
    assert.doesNotMatch(body, /<script>alert\(1\)/, u);
    assert.doesNotMatch(body, /<img src=x onerror/, u);
  }
  assert.match((await c.get(`/product/${p.slug}`)).text, /&lt;script&gt;alert\(1\)&lt;\/script&gt; Lamp/);
});

test('security headers and robots', async () => {
  const r = await c.get('/');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const robots = await c.get('/robots.txt');
  assert.match(robots.text, /Disallow: \/admin/);
  assert.equal((await c.get('/admin')).status, 200);
  assert.match((await c.get('/admin')).text, /Admin/);
});

test('conditional requests: ETag returns 304 for unchanged pages', async () => {
  const r1 = await c.get('/about');
  const etag = r1.headers.get('etag');
  assert.ok(etag);
  const r2 = await c.get('/about', { headers: { 'If-None-Match': etag } });
  assert.equal(r2.status, 304);
});

test('categories admin: create, rename, cannot delete a category that has products', async () => {
  const created = await c.api('POST', '/api/admin/categories', { name: 'Bells & Gongs', description: 'Ringing brass.' });
  assert.equal(created.status, 200);
  const slug = created.data.category.slug;
  assert.equal(slug, 'bells-and-gongs');
  assert.match((await c.get(`/shop?category=${slug}`)).text, /currently updating this collection/);
  const inUse = await c.api('DELETE', `/api/admin/categories/${first.categoryId}`);
  assert.equal(inUse.status, 409);
  const del = await c.api('DELETE', `/api/admin/categories/${created.data.category.id}`);
  assert.equal(del.status, 200);
  assert.equal((await c.get(`/shop?category=${slug}`)).status, 404);
});

test('password change requires the current password and revokes sessions', async () => {
  const wrong = await c.api('POST', '/api/admin/password', { current: 'nope', next: 'a-new-long-password' });
  assert.equal(wrong.status, 400);
  const short = await c.api('POST', '/api/admin/password', { current: 'test-password-123', next: 'short' });
  assert.equal(short.status, 400);
  const ok = await c.api('POST', '/api/admin/password', { current: 'test-password-123', next: 'a-new-long-password' });
  assert.equal(ok.status, 200);
  assert.equal((await c.api('GET', '/api/admin/products')).status, 401);
  assert.equal((await c.login('test-password-123')).status, 401);
  assert.equal((await c.login('a-new-long-password')).status, 200);
});
