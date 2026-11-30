'use strict';
const http = require('http');
const path = require('path');
const cfg = require('./src/config');
const { db, catalogVersion } = require('./src/db');
const auth = require('./src/auth');
const storage = require('./src/storage');
const catalog = require('./src/catalog');
const pages = require('./src/pages');
const H = require('./src/http');
const { AppError } = require('./src/util');
const orders = require('./src/orders');
const khalti = require('./src/khalti');
const orderPages = require('./src/order-pages');
const clerk = require('./src/clerk');

// ---------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src https://www.google.com https://maps.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://wa.me",
  "frame-ancestors 'self'",
].join('; ');

// The admin page may load Clerk's sign-in box when Clerk login is on; the public site never does.
const ADMIN_CSP = (() => {
  const x = clerk.cspExtras();
  if (!x) return CSP;
  return CSP.split('; ').map((d) => {
    if (d.startsWith('script-src ')) return `${d} ${x.script.join(' ')}`;
    if (d.startsWith('connect-src ')) return `${d} ${x.connect.join(' ')}`;
    if (d.startsWith('img-src ')) return `${d} ${x.img.join(' ')}`;
    if (d.startsWith('frame-src ')) return `${d} ${x.frame.join(' ')}`;
    return d;
  }).concat(["worker-src 'self' blob:"]).join('; ');
})();

function securityHeaders(req, res) {
  const isAdminPage = req.url === '/admin' || req.url === '/admin/' || (req.url || '').startsWith('/admin?') || (req.url || '').startsWith('/admin#');
  res.setHeader('Content-Security-Policy', isAdminPage ? ADMIN_CSP : CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  if (cfg.IS_PROD || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
}

// ---------------------------------------------------------------------------
// Public page cache. Entries are only valid for the catalog version they were
// rendered with, so publishing/editing a product invalidates everything at once.
// ---------------------------------------------------------------------------
let cacheVersion = -1;
const pageCache = new Map();
function cachedPage(key, render) {
  const v = catalogVersion();
  if (v !== cacheVersion) { pageCache.clear(); cacheVersion = v; }
  let hit = pageCache.get(key);
  if (!hit) {
    hit = render();
    if (pageCache.size > 300) pageCache.clear();
    if (hit.status === 200 || hit.status === 404) pageCache.set(key, hit);
  }
  return hit;
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------
const intParam = (s) => {
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1) throw new AppError(400, 'BAD_ID', 'Invalid id.');
  return n;
};

function adminRoutes() {
  const R = [];
  const add = (method, re, fn, opts = {}) => R.push({ method, re, fn, ...opts });

  add('POST', /^\/api\/admin\/login$/, async ({ req, res, body }) => {
    const r = auth.login(req, res, body.username, body.password);
    return r.needs2fa ? { ok: true, needs2fa: true, ticket: r.ticket } : { ok: true, user: r };
  }, { public: true });
  add('GET', /^\/api\/admin\/auth-config$/, async () => ({ ok: true, ...clerk.info() }), { public: true });
  add('POST', /^\/api\/admin\/login\/clerk$/, async ({ req, res, body }) => {
    const origins = [originOf(req), ...(cfg.SITE_URL ? [cfg.SITE_URL] : []), ...cfg.CLERK_EXTRA_ORIGINS];
    return { ok: true, user: await auth.loginWithClerk(req, res, String(body.token || ''), origins) };
  }, { public: true });
  add('POST', /^\/api\/admin\/login\/verify$/, async ({ req, res, body }) => ({ ok: true, user: auth.loginVerify(req, res, body.ticket, body.code) }), { public: true });
  add('GET', /^\/api\/admin\/security$/, async ({ user }) => ({ ok: true, ...auth.securityStatus(user.id) }));
  add('POST', /^\/api\/admin\/2fa\/setup$/, async ({ user }) => ({ ok: true, ...auth.twoFaSetup(user.id) }));
  add('POST', /^\/api\/admin\/2fa\/enable$/, async ({ user, body }) => ({ ok: true, recoveryCodes: auth.twoFaEnable(user.id, body.code) }));
  add('POST', /^\/api\/admin\/2fa\/disable$/, async ({ user, body }) => { auth.twoFaDisable(user.id, body.password, body.code); return { ok: true }; });
  add('POST', /^\/api\/admin\/2fa\/recovery-codes$/, async ({ user, body }) => ({ ok: true, recoveryCodes: auth.twoFaNewRecoveryCodes(user.id, body.password, body.code) }));
  add('POST', /^\/api\/admin\/logout$/, async ({ req, res }) => { auth.destroySession(req, res); return { ok: true }; }, { public: true });
  add('GET', /^\/api\/admin\/me$/, async ({ req }) => {
    const user = auth.currentUser(req);
    return { ok: true, user };
  }, { public: true });

  add('GET', /^\/api\/admin\/stats$/, async () => {
    const n = (sql) => db.prepare(sql).get().n;
    return {
      ok: true,
      storage: await storage.usage(),
      counts: {
        products: n('SELECT COUNT(*) AS n FROM products'),
        published: n("SELECT COUNT(*) AS n FROM products WHERE status='published'"),
        drafts: n("SELECT COUNT(*) AS n FROM products WHERE status='draft'"),
        outOfStock: n("SELECT COUNT(*) AS n FROM products WHERE status='published' AND quantity <= 0"),
      },
      orders: orders.counts(),
      storageFullMessage: cfg.STORAGE_FULL_MESSAGE,
    };
  });

  // --- uploads ---
  add('POST', /^\/api\/admin\/uploads$/, async ({ req }) => {
    const buf = await H.readBody(req, cfg.MAX_IMAGE_BYTES);
    return { ok: true, ...(await storage.createUpload(buf)) };
  });
  add('POST', /^\/api\/admin\/uploads\/([a-f0-9]{24})\/thumb$/, async ({ req, params }) => {
    const buf = await H.readBody(req, cfg.MAX_IMAGE_BYTES);
    return { ok: true, ...(await storage.addThumb(params[0], buf)) };
  });
  add('DELETE', /^\/api\/admin\/uploads\/([a-f0-9]{24})$/, async ({ params }) => ({ ok: true, deleted: storage.deleteUnattached(params[0]) }));

  // --- products ---
  add('GET', /^\/api\/admin\/products$/, async ({ url }) => ({
    ok: true,
    products: catalog.adminList({ q: url.searchParams.get('q') || '', status: url.searchParams.get('status') || '', category: url.searchParams.get('category') || '' }),
  }));
  add('POST', /^\/api\/admin\/products$/, async ({ body }) => ({ ok: true, product: catalog.createProduct(body, body.clientKey) }));
  add('GET', /^\/api\/admin\/products\/(\d+)$/, async ({ params }) => {
    const p = catalog.adminGet(intParam(params[0]));
    if (!p) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
    return { ok: true, product: p };
  });
  add('PUT', /^\/api\/admin\/products\/(\d+)$/, async ({ params, body }) => ({ ok: true, product: catalog.updateProduct(intParam(params[0]), body) }));
  add('PATCH', /^\/api\/admin\/products\/(\d+)$/, async ({ params, body }) => ({ ok: true, product: catalog.quickUpdate(intParam(params[0]), body) }));
  add('DELETE', /^\/api\/admin\/products\/(\d+)$/, async ({ params }) => { catalog.deleteProduct(intParam(params[0])); return { ok: true }; });
  add('POST', /^\/api\/admin\/products\/(\d+)\/publish$/, async ({ params }) => {
    const p = catalog.publishProduct(intParam(params[0]));
    return { ok: true, product: p, publicUrl: `/product/${p.slug}` };
  });
  add('POST', /^\/api\/admin\/products\/(\d+)\/unpublish$/, async ({ params }) => ({ ok: true, product: catalog.unpublishProduct(intParam(params[0])) }));

  // --- categories ---
  add('GET', /^\/api\/admin\/categories$/, async () => ({ ok: true, categories: catalog.adminCategories() }));
  add('POST', /^\/api\/admin\/categories$/, async ({ body }) => ({ ok: true, category: catalog.createCategory(body) }));
  add('PUT', /^\/api\/admin\/categories\/(\d+)$/, async ({ params, body }) => { catalog.updateCategory(intParam(params[0]), body); return { ok: true }; });
  add('DELETE', /^\/api\/admin\/categories\/(\d+)$/, async ({ params }) => { catalog.deleteCategory(intParam(params[0])); return { ok: true }; });

  // --- orders ---
  add('GET', /^\/api\/admin\/orders$/, async ({ url }) => ({ ok: true, orders: orders.adminList({ filter: url.searchParams.get('filter') || 'action', q: url.searchParams.get('q') || '' }), counts: orders.counts() }));
  add('GET', /^\/api\/admin\/orders\/(\d+)$/, async ({ params }) => {
    const o = orders.adminGet(intParam(params[0]));
    if (!o) throw new AppError(404, 'NOT_FOUND', 'Order not found.');
    return { ok: true, order: o };
  });
  add('POST', /^\/api\/admin\/orders\/(\d+)\/action$/, async ({ params, body }) => ({ ok: true, order: orders.adminAction(intParam(params[0]), String(body.action || ''), body) }));
  add('POST', /^\/api\/admin\/orders\/(\d+)\/recheck$/, async ({ params }) => {
    const o = orders.byId(intParam(params[0]));
    if (!o) throw new AppError(404, 'NOT_FOUND', 'Order not found.');
    if (o.payment_method !== 'khalti') throw new AppError(400, 'NOT_ONLINE', 'This order is not an online-payment order.');
    const r = await orders.refreshOrder(o);
    return { ok: true, reachable: r.reachable, order: orders.adminGet(o.id) };
  });

  // --- online payments ---
  add('GET', /^\/api\/admin\/payments$/, async () => ({ ok: true, settings: orders.paymentSettings() }));
  add('PUT', /^\/api\/admin\/payments$/, async ({ body }) => { orders.savePaymentSettings(body); return { ok: true, settings: orders.paymentSettings() }; });
  add('POST', /^\/api\/admin\/payments\/check$/, async () => {
    if (!khalti.isConfigured()) return { ok: true, result: { ok: false, message: 'No Khalti secret key is saved yet.' } };
    return { ok: true, result: await khalti.checkKey() };
  });

  // --- settings / account ---
  add('GET', /^\/api\/admin\/settings$/, async () => ({ ok: true, settings: catalog.getSiteSettings(), defaults: { mapEmbed: cfg.business.defaultMapEmbed, directions: cfg.business.defaultDirections, addressText: cfg.business.addressText } }));
  add('PUT', /^\/api\/admin\/settings$/, async ({ body }) => { catalog.saveSiteSettings(body); return { ok: true }; });
  add('POST', /^\/api\/admin\/password$/, async ({ user, body }) => { auth.changePassword(user.id, body.current, body.next); return { ok: true }; });
  return R;
}
const ADMIN_ROUTES = adminRoutes();
const RAW_BODY = /\/uploads(\/|$)/;

async function handleAdminApi(req, res, url) {
  const route = ADMIN_ROUTES.find((r) => r.method === req.method && r.re.test(url.pathname));
  if (!route) {
    const known = ADMIN_ROUTES.some((r) => r.re.test(url.pathname));
    throw new AppError(known ? 405 : 404, known ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND', 'Not found.');
  }
  auth.assertSameOrigin(req);
  const user = route.public ? auth.currentUser(req) : auth.requireUser(req);
  const params = url.pathname.match(route.re).slice(1);
  const isRaw = RAW_BODY.test(url.pathname) && req.method === 'POST';
  const hasBody = ['POST', 'PUT', 'PATCH'].includes(req.method) && !isRaw;
  const body = hasBody ? await H.readJson(req) : {};
  const out = await route.fn({ req, res, url, params, body, user });
  H.sendJson(req, res, 200, out);
}

// ---------------------------------------------------------------------------
// Request handler
// ---------------------------------------------------------------------------
const ASSET_DIRS = { '/css/': 'no-cache', '/js/': 'no-cache', '/img/': 'public, max-age=86400', '/fonts/': 'public, max-age=2592000' };

function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (xf || req.socket.remoteAddress || 'unknown').slice(0, 64);
}
function originOf(req) {
  const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  return `${proto}://${req.headers.host || ''}`;
}
// Asks Khalti about an unpaid order at most once every few seconds, however often the page is opened.
const lastCheck = new Map();
async function throttledRefresh(o) {
  if (o.status !== 'awaiting_payment' && !(o.payment_method === 'khalti' && o.payment_status !== 'paid' && o.status !== 'cancelled' && o.status !== 'expired')) return o;
  const t = Date.now();
  if (t - (lastCheck.get(o.id) || 0) < 4000) return orders.byId(o.id);
  lastCheck.set(o.id, t);
  if (lastCheck.size > 2000) lastCheck.clear();
  const r = await orders.refreshOrder(o);
  const fresh = r.order; fresh.__reachable = r.reachable;
  return fresh;
}

async function route(req, res) {
  const url = new URL(req.url, 'http://local');
  const p = url.pathname;
  const isRead = req.method === 'GET' || req.method === 'HEAD';

  if (p === '/healthz') return H.sendJson(req, res, 200, { ok: true });

  // Uploaded product images (content-hashed names → safe to cache forever)
  if (p.startsWith('/uploads/') && isRead) {
    if (await H.serveUpload(req, res, cfg.UPLOAD_DIR, p.slice(9))) return;
    return notFound(req, res);
  }

  // Static assets
  for (const dir of Object.keys(ASSET_DIRS)) {
    if (p.startsWith(dir) && isRead) {
      if (await H.serveFile(req, res, cfg.PUBLIC_DIR, p, ASSET_DIRS[dir])) return;
      return notFound(req, res);
    }
  }
  if (p === '/favicon.ico' && isRead) return H.redirect(res, 301, '/img/favicon.png');

  // Admin
  if (p === '/admin' || p === '/admin/') {
    res.setHeader('X-Robots-Tag', 'noindex');
    if (await H.serveFile(req, res, cfg.PUBLIC_DIR, '/admin/index.html', 'no-store')) return;
  }
  if (p.startsWith('/admin/') && isRead) {
    res.setHeader('X-Robots-Tag', 'noindex');
    if (await H.serveFile(req, res, cfg.PUBLIC_DIR, p, 'no-cache')) return;
    return notFound(req, res);
  }

  // APIs
  if (p.startsWith('/api/admin/')) return handleAdminApi(req, res, url);
  if (p === '/api/catalog/version' && isRead) return H.sendJson(req, res, 200, { version: catalogVersion() });
  // ---- Cart, checkout, orders, Khalti return ----
  if (p === '/api/cart' && isRead) {
    const items = String(url.searchParams.get('items') || '').split(',').filter(Boolean).slice(0, 25)
      .map((s) => { const [id, qty] = s.split(':'); return { id: Number(id), qty: Number(qty) }; });
    return H.sendJson(req, res, 200, { ok: true, ...orders.cartSummary(items, url.searchParams.get('fulfilment') === 'pickup' ? 'pickup' : 'delivery') });
  }
  if (p === '/api/orders' && req.method === 'POST') {
    auth.assertSameOrigin(req);
    const body = await H.readJson(req);
    const r = await orders.createOrder(body, { ip: clientIp(req), origin: originOf(req) });
    return H.sendJson(req, res, 200, { ok: true, code: r.order.code, token: r.token, paymentUrl: r.paymentUrl, redirect: r.paymentUrl || `/order/${r.order.code}?t=${r.token}` });
  }
  let mo;
  if ((mo = p.match(/^\/api\/orders\/(SAB-[A-Z0-9]{6})\/pay$/)) && req.method === 'POST') {
    auth.assertSameOrigin(req);
    const body = await H.readJson(req);
    const r = await orders.retryPayment(mo[1], body.t, originOf(req));
    return H.sendJson(req, res, 200, { ok: true, paymentUrl: r.paymentUrl, redirect: r.paymentUrl || `/order/${mo[1]}?t=${body.t}` });
  }
  if ((mo = p.match(/^\/api\/orders\/(SAB-[A-Z0-9]{6})\/status$/)) && isRead) {
    const o = orders.byCode(mo[1]);
    if (!o || !orders.tokenOk(o, url.searchParams.get('t'))) throw new AppError(404, 'NOT_FOUND', 'Order not found.');
    const fresh = await throttledRefresh(o);
    const v = orders.view(fresh);
    return H.sendJson(req, res, 200, { ok: true, status: v.status, paymentStatus: v.paymentStatus, lastPaymentStatus: v.lastPaymentStatus, payUrl: v.payUrl, reachable: true });
  }
  if (p === '/payment/khalti/return' && isRead) {
    const pidx = String(url.searchParams.get('pidx') || '');
    const r = pidx ? await orders.verifyPidx(pidx) : null;
    if (!r) { const out = orderPages.paymentProblem('We could not match this payment to an order. If money was taken from your account, please message us on WhatsApp and we will sort it out.'); return H.sendHtml(req, res, out.status, out.html); }
    return H.redirect(res, 302, `/order/${r.order.code}?t=${r.order.token}`);
  }
  if (p === '/cart' && isRead) { const out = orderPages.cartPage(); return H.sendHtml(req, res, out.status, out.html); }
  if (p === '/checkout' && isRead) { const out = orderPages.checkoutPage(); return H.sendHtml(req, res, out.status, out.html); }
  if ((mo = p.match(/^\/order\/(SAB-[A-Z0-9]{6})$/)) && isRead) {
    const o = orders.byCode(mo[1]);
    if (!o || !orders.tokenOk(o, url.searchParams.get('t'))) { const out = orderPages.orderNotFound(); return H.sendHtml(req, res, out.status, out.html); }
    const f = await throttledRefresh(o);
    const out = orderPages.orderPage(orders.view(f), { reachable: f.__reachable !== false });
    return H.sendHtml(req, res, out.status, out.html);
  }
  if (p === '/api/shop' && isRead) {
    const out = pages.shopApi(url.searchParams);
    return H.sendJson(req, res, out.status, out.json, { 'Cache-Control': 'no-cache' });
  }
  if (p.startsWith('/api/')) return H.sendJson(req, res, 404, { error: 'NOT_FOUND', message: 'Not found.' });

  if (p === '/robots.txt' && isRead) {
    const lines = ['User-agent: *', 'Disallow: /admin', 'Disallow: /api/', 'Disallow: /cart', 'Disallow: /checkout', 'Disallow: /order/', 'Disallow: /payment/'];
    if (cfg.SITE_URL) lines.push(`Sitemap: ${cfg.SITE_URL}/sitemap.xml`);
    return H.send(req, res, 200, Buffer.from(lines.join('\n') + '\n'), H.MIME['.txt'], { 'Cache-Control': 'no-cache' });
  }
  if (p === '/sitemap.xml' && isRead && cfg.SITE_URL) {
    const urls = ['/', '/shop', '/about', '/contact',
      ...catalog.categoriesWithCounts().map((c) => `/shop?category=${c.slug}`),
      ...catalog.listProducts({ pageSize: 1000, sort: 'newest' }).items.map((x) => `/product/${x.slug}`)];
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${cfg.SITE_URL}${u.replace(/&/g, '&amp;')}</loc></url>`).join('\n')}\n</urlset>\n`;
    return H.send(req, res, 200, Buffer.from(xml), H.MIME['.xml'], { 'Cache-Control': 'no-cache' });
  }

  // Public pages (GET/HEAD only)
  if (!isRead) throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
  let out;
  const key = req.url;
  if (p === '/' ) out = cachedPage(key, () => pages.home());
  else if (p === '/shop') out = cachedPage(key, () => pages.shop(url.searchParams));
  else if (p === '/about') out = cachedPage(key, () => pages.about());
  else if (p === '/contact') out = cachedPage(key, () => pages.contact());
  else if (/^\/product\/[^/]+$/.test(p)) {
    let slug = '';
    try { slug = decodeURIComponent(p.slice(9)); } catch (_) { slug = ''; }
    out = cachedPage(key, () => pages.product(slug));
  } else if (/^\/(category|collection|collections)\/[^/]+$/.test(p)) {
    let slug = '';
    try { slug = decodeURIComponent(p.split('/')[2]); } catch (_) { slug = ''; }
    return H.redirect(res, 301, '/shop?category=' + encodeURIComponent(slug));
  } else if (p === '/home' || p === '/index.html') return H.redirect(res, 301, '/');
  else return notFound(req, res);

  if (out.status === 301) return H.redirect(res, 301, out.location);
  H.sendHtml(req, res, out.status, out.html);
}

function notFound(req, res) {
  const out = cachedPage('__404', () => pages.notFound());
  H.sendHtml(req, res, 404, out.html);
}

const server = http.createServer(async (req, res) => {
  securityHeaders(req, res);
  try {
    await route(req, res);
  } catch (e) {
    if (res.headersSent) { res.destroy(); return; }
    const isApi = req.url.startsWith('/api/');
    if (e instanceof AppError) {
      if (isApi) return H.sendJson(req, res, e.status, { ok: false, code: e.code, message: e.message, ...e.extra });
      if (e.status === 405) return H.sendJson(req, res, 405, { ok: false, code: e.code, message: e.message });
    }
    console.error('[error]', req.method, req.url, e && e.stack || e);
    if (isApi) return H.sendJson(req, res, 500, { ok: false, code: 'SERVER_ERROR', message: 'Something went wrong on the server. Please try again.' });
    try { H.sendHtml(req, res, 500, pages.serverError().html); } catch (_) { res.writeHead(500); res.end('Server error'); }
  }
});
server.requestTimeout = 15 * 60 * 1000; // large originals on slow mobile connections
server.headersTimeout = 20000;

function start(port = cfg.PORT, host = cfg.HOST) {
  auth.ensureAdmin();
  auth.pruneForClerk();
  if (clerk.enabled) console.log(`Admin sign-in: Clerk (${cfg.CLERK_ADMIN_EMAILS.length} allowed email${cfg.CLERK_ADMIN_EMAILS.length === 1 ? '' : 's'})${cfg.CLERK_ALLOW_PASSWORD_LOGIN ? ' + password login' : ''}`);
  auth.purgeExpiredSessions();
  storage.sweepOrphans();
  const timer = setInterval(() => { try { storage.sweepOrphans(); auth.purgeExpiredSessions(); } catch (e) { console.error(e); } }, 60 * 60 * 1000);
  timer.unref();
  const sweepTimer = setInterval(() => { orders.sweep(); }, (Number(process.env.ORDER_SWEEP_SECONDS) || 60) * 1000);
  sweepTimer.unref();
  orders.sweep();
  return new Promise((resolve) => server.listen(port, host, () => {
    console.log(`Shree Aakash Bhairab Brass Traders running on http://${host === '0.0.0.0' ? 'localhost' : host}:${server.address().port}`);
    console.log(`Admin dashboard: /admin   |   Data directory: ${cfg.DATA_DIR}`);
    resolve(server);
  }));
}

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { console.log(`${sig} received, shutting down`); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
}

if (require.main === module) start();
module.exports = { server, start };
