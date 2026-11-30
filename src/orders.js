'use strict';
const crypto = require('crypto');
const cfg = require('./config');
const { db, tx, bumpCatalog, getSetting } = require('./db');
const { AppError } = require('./util');
const khalti = require('./khalti');

const RESERVE_MIN = Number(process.env.ORDER_RESERVE_MINUTES) || 70;          // Khalti links last 60 min
const PICKUP_HOLD_MS = (Number(process.env.PICKUP_HOLD_HOURS) || 48) * 3600 * 1000;
const MAX_LINES = 25;
const MAX_QTY = 20;
const MIN_ONLINE_NPR = 10;                                                    // Khalti minimum: 1000 paisa
const MAX_ACTIVE_RESERVATIONS_PER_PHONE = 2;
const ORDERS_PER_HOUR_PER_IP = Number(process.env.ORDERS_PER_HOUR) || 8;

const MAP_LINK_OK = /^https:\/\/((www\.|maps\.)?google\.com\/maps|maps\.app\.goo\.gl\/|goo\.gl\/maps|share\.google\/|g\.co\/kgs\/)/i;
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ACTIVE = ['awaiting_payment', 'reserved', 'paid', 'out_for_delivery', 'ready_for_pickup'];
const now = () => Date.now();

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
function deliveryFee() {
  const n = parseInt(getSetting('delivery_fee', '0'), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function paymentSettings() {
  const s = khalti.settings();
  return { mode: s.mode, configured: !!s.secret, keyHint: s.secret ? s.secret.slice(-4) : '', fromEnv: s.fromEnv, deliveryFee: deliveryFee(), reserveMinutes: RESERVE_MIN };
}

function savePaymentSettings(body) {
  const { setSetting } = require('./db');
  const mode = body.mode === 'live' ? 'live' : 'sandbox';
  const secret = String(body.secret || '').trim().replace(/^Key\s+/i, '');
  if (secret && !/^[A-Za-z0-9_-]{16,128}$/.test(secret)) {
    throw new AppError(400, 'VALIDATION', 'That does not look like a Khalti secret key. Paste only the key itself (letters and numbers).');
  }
  const fee = body.deliveryFee === '' || body.deliveryFee === undefined ? 0 : Number(body.deliveryFee);
  if (!Number.isInteger(fee) || fee < 0 || fee > 100000) throw new AppError(400, 'VALIDATION', 'Delivery charge must be a whole number of NPR (0 or more).');
  setSetting('khalti_mode', mode);
  if (secret) setSetting('khalti_secret', secret);
  if (body.removeKey === true) setSetting('khalti_secret', '');
  setSetting('delivery_fee', String(fee));
}

// ---------------------------------------------------------------------------
// Cart pricing (always from the database — the browser never supplies prices)
// ---------------------------------------------------------------------------
function normaliseItems(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw new AppError(400, 'EMPTY_CART', 'Your cart is empty.');
  if (raw.length > MAX_LINES) throw new AppError(400, 'BAD_CART', 'Too many different items in the cart.');
  const map = new Map();
  for (const it of raw) {
    const id = Number(it && it.id), qty = Number(it && it.qty);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(qty) || qty < 1) throw new AppError(400, 'BAD_CART', 'Some cart items are invalid.');
    map.set(id, Math.min(MAX_QTY, (map.get(id) || 0) + qty));
  }
  return [...map].map(([id, qty]) => ({ id, qty }));
}

function priceLines(items) {
  const ids = items.map((i) => i.id);
  const rows = db.prepare(
    `SELECT p.id, p.slug, p.name, p.price, p.quantity, p.status,
       (SELECT COALESCE(i.thumb, i.file) FROM images i WHERE i.product_id = p.id ORDER BY i.position LIMIT 1) AS img
     FROM products p WHERE p.id IN (${ids.map(() => '?').join(',')})`
  ).all(...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return items.map((it) => {
    const r = byId.get(it.id);
    if (!r || r.status !== 'published') return { id: it.id, slug: '', name: r ? r.name : 'Unavailable product', price: 0, qty: it.qty, available: 0, image: null, ok: false, problem: 'This product is no longer available.' };
    let problem = '', qty = it.qty;
    if (r.quantity <= 0) problem = 'Out of stock';
    else if (qty > r.quantity) { problem = `Only ${r.quantity} available`; qty = r.quantity; }
    return { id: r.id, slug: r.slug, name: r.name, price: r.price, qty, requested: it.qty, available: r.quantity, image: r.img ? `/uploads/${r.img}` : null, ok: problem === '' || (r.quantity > 0 && qty > 0 && problem.startsWith('Only')), problem, adjusted: qty !== it.qty };
  });
}

function totals(lines, fulfilment) {
  const subtotal = lines.reduce((n, l) => n + (l.ok ? l.price * l.qty : 0), 0);
  const fee = fulfilment === 'delivery' ? deliveryFee() : 0;
  return { subtotal, deliveryFee: fee, total: subtotal + fee };
}

// Public cart summary used by the cart and checkout pages.
function cartSummary(rawItems, fulfilment = 'delivery') {
  let items;
  try { items = normaliseItems(rawItems); } catch (_) { return { lines: [], subtotal: 0, deliveryFee: 0, total: 0, empty: true }; }
  const lines = priceLines(items);
  return { lines, ...totals(lines, fulfilment), empty: false };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------
function normalisePhone(raw) {
  const s = String(raw || '').replace(/[\s\-().]/g, '');
  const m = s.match(/^(?:\+?977)?(9[78]\d{8})$/);
  if (m) return '+977' + m[1];
  if (/^\+?\d{8,15}$/.test(s)) return s.startsWith('+') ? s : (s.startsWith('977') ? '+' + s : s);
  return null;
}

function cleanCustomer(b) {
  const f = {};
  const out = {};
  out.name = String(b.name || '').trim().replace(/\s+/g, ' ');
  if (out.name.length < 2 || out.name.length > 80) f.name = 'Please enter your full name.';
  out.phone = normalisePhone(b.phone);
  if (!out.phone) f.phone = 'Enter a valid phone number, e.g. 98XXXXXXXX.';
  out.email = String(b.email || '').trim();
  if (out.email && (!EMAIL_OK.test(out.email) || out.email.length > 120)) f.email = 'Enter a valid email address or leave it empty.';
  out.fulfilment = b.fulfilment === 'pickup' ? 'pickup' : b.fulfilment === 'delivery' ? 'delivery' : '';
  if (!out.fulfilment) f.fulfilment = 'Choose delivery or store pickup.';
  out.payment = b.payment === 'store' ? 'store' : b.payment === 'khalti' ? 'khalti' : '';
  if (!out.payment) f.payment = 'Choose how you would like to pay.';
  if (out.fulfilment === 'delivery' && out.payment === 'store') f.payment = 'Delivery orders must be paid online. Pay at the store is only available for store pickup.';
  out.note = String(b.note || '').trim().slice(0, 500);
  out.address = out.landmark = out.mapLink = '';
  out.lat = out.lng = null;
  if (out.fulfilment === 'delivery') {
    out.address = String(b.address || '').trim().replace(/[ \t]+/g, ' ');
    if (out.address.length < 5 || out.address.length > 300) f.address = 'Enter your delivery address (area, street, house number).';
    out.landmark = String(b.landmark || '').trim().slice(0, 120);
    out.mapLink = String(b.mapLink || '').trim();
    if (out.mapLink && (out.mapLink.length > 500 || !MAP_LINK_OK.test(out.mapLink))) f.mapLink = 'Paste a Google Maps link (open Google Maps → Share → Copy link), or use the “Share my current location” button.';
    const lat = b.lat === '' || b.lat == null ? null : Number(b.lat), lng = b.lng === '' || b.lng == null ? null : Number(b.lng);
    if (lat !== null || lng !== null) {
      if (!(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) f.location = 'The shared location was not valid. Please try again.';
      else { out.lat = Math.round(lat * 1e6) / 1e6; out.lng = Math.round(lng * 1e6) / 1e6; }
    }
  }
  if (Object.keys(f).length) throw new AppError(400, 'VALIDATION', Object.values(f)[0], { fields: f });
  return out;
}

// ---------------------------------------------------------------------------
// Abuse control: per-IP order creation limit
// ---------------------------------------------------------------------------
const ipHits = new Map();
function ipLimit(ip) {
  const t = now(), list = (ipHits.get(ip) || []).filter((x) => t - x < 3600000);
  if (list.length >= ORDERS_PER_HOUR_PER_IP) throw new AppError(429, 'TOO_MANY_ORDERS', 'You have placed several orders recently. Please wait a while, or contact us on WhatsApp to complete your order.');
  list.push(t); ipHits.set(ip, list);
  if (ipHits.size > 5000) ipHits.clear();
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------
function reserveStock(lines) {
  const t = now();
  for (const l of lines) {
    const r = db.prepare("UPDATE products SET quantity = quantity - ?, updated_at = ? WHERE id = ? AND status = 'published' AND quantity >= ?").run(l.qty, t, l.id, l.qty);
    if (r.changes !== 1) throw new AppError(409, 'OUT_OF_STOCK', `Sorry, “${l.name}” has just sold out or has fewer than ${l.qty} left. Please update your cart.`);
  }
}
function restoreStock(orderId) {
  const items = db.prepare('SELECT product_id, qty FROM order_items WHERE order_id = ?').all(orderId);
  for (const it of items) db.prepare('UPDATE products SET quantity = quantity + ?, updated_at = ? WHERE id = ?').run(it.qty, now(), it.product_id);
}

// ---------------------------------------------------------------------------
// Shaping
// ---------------------------------------------------------------------------
function orderCode() {
  for (let i = 0; i < 20; i++) {
    let c = 'SAB-';
    const b = crypto.randomBytes(6);
    for (let k = 0; k < 6; k++) c += CODE_CHARS[b[k] % CODE_CHARS.length];
    if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(c)) return c;
  }
  throw new AppError(500, 'SERVER_ERROR', 'Could not create an order number.');
}

function mapUrl(o) {
  if (o.map_link) return o.map_link;
  if (o.lat !== null && o.lng !== null && o.lat !== undefined) return `https://www.google.com/maps?q=${o.lat},${o.lng}`;
  return '';
}

function items(orderId) { return db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId); }
function paymentsOf(orderId) { return db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id').all(orderId); }
function byCode(code) { return db.prepare('SELECT * FROM orders WHERE code = ?').get(String(code || '')); }
function byId(id) { return db.prepare('SELECT * FROM orders WHERE id = ?').get(id); }

function tokenOk(o, token) {
  const a = Buffer.from(String(token || '')), b = Buffer.from(o.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function view(o, { admin = false } = {}) {
  const pays = paymentsOf(o.id);
  const last = pays[pays.length - 1] || null;
  const out = {
    id: o.id, code: o.code, status: o.status, fulfilment: o.fulfilment, paymentMethod: o.payment_method, paymentStatus: o.payment_status,
    name: o.name, phone: o.phone, email: o.email, address: o.address, landmark: o.landmark, mapUrl: mapUrl(o), lat: o.lat, lng: o.lng, note: o.note,
    subtotal: o.subtotal, deliveryFee: o.delivery_fee, total: o.total, reserveUntil: o.reserve_until, createdAt: o.created_at, paidAt: o.paid_at,
    items: items(o.id).map((i) => ({ id: i.id, productId: i.product_id, slug: i.slug, name: i.name, price: i.price, qty: i.qty, image: i.image ? `/uploads/${i.image}` : null })),
    payUrl: o.status === 'awaiting_payment' && last && ['Initiated', 'Pending'].includes(last.status) && o.reserve_until > now() ? last.payment_url : '',
    canRetryPayment: o.status === 'awaiting_payment' && o.stock_held === 1 && o.reserve_until > now() && o.payment_method === 'khalti',
    lastPaymentStatus: last ? last.status : '',
  };
  if (admin) {
    out.flag = o.flag; out.adminNote = o.admin_note; out.acceptedPidx = o.accepted_pidx; out.ip = o.ip; out.stockHeld = !!o.stock_held; out.updatedAt = o.updated_at;
    out.payments = pays.map((p) => ({ attempt: p.attempt, pidx: p.pidx, status: p.status, transactionId: p.transaction_id, fee: p.fee, amountPaisa: p.amount_paisa, createdAt: p.created_at }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Create order
// ---------------------------------------------------------------------------
async function createOrder(body, { ip = '', origin = '' } = {}) {
  const clientKey = body.clientKey ? String(body.clientKey).slice(0, 64) : null;
  if (clientKey) {
    const dup = db.prepare('SELECT * FROM orders WHERE client_key = ?').get(clientKey);
    if (dup) return { order: view(dup), token: dup.token, paymentUrl: view(dup).payUrl };
  }
  ipLimit(ip);
  const c = cleanCustomer(body);
  const cartItems = normaliseItems(body.items);
  if (c.payment === 'khalti' && !khalti.isConfigured()) {
    throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payment is not available right now. Please choose store pickup, or contact us on WhatsApp.');
  }

  const t = now();
  const code = orderCode(), token = crypto.randomBytes(24).toString('base64url');
  let orderId;
  try {
    orderId = tx(() => {
      const lines = priceLines(cartItems);
      const bad = lines.find((l) => !l.ok || l.adjusted);
      if (bad) throw new AppError(409, 'CART_CHANGED', bad.problem ? `“${bad.name}”: ${bad.problem}. Please review your cart.` : 'Your cart changed. Please review it.');
      const tt = totals(lines, c.fulfilment);
      if (c.payment === 'khalti' && tt.total < MIN_ONLINE_NPR) throw new AppError(400, 'AMOUNT_TOO_LOW', `Online payments must be at least NPR ${MIN_ONLINE_NPR}.`);
      if (c.payment === 'store') {
        const n = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE phone = ? AND status = 'reserved'").get(c.phone).n;
        if (n >= MAX_ACTIVE_RESERVATIONS_PER_PHONE) throw new AppError(409, 'TOO_MANY_RESERVATIONS', 'You already have pickup reservations waiting. Please collect them first, or contact us on WhatsApp.');
      }
      reserveStock(lines);
      const status = c.payment === 'khalti' ? 'awaiting_payment' : 'reserved';
      const until = t + (c.payment === 'khalti' ? RESERVE_MIN * 60000 : PICKUP_HOLD_MS);
      const r = db.prepare(`INSERT INTO orders (code, token, client_key, status, fulfilment, payment_method, payment_status, name, phone, email, address, landmark, map_link, lat, lng, note,
          subtotal, delivery_fee, total, stock_held, reserve_until, ip, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`)
        .run(code, token, clientKey, status, c.fulfilment, c.payment, 'unpaid', c.name, c.phone, c.email, c.address, c.landmark, c.mapLink, c.lat, c.lng, c.note,
          tt.subtotal, tt.deliveryFee, tt.total, until, String(ip).slice(0, 64), t, t);
      const oid = Number(r.lastInsertRowid);
      for (const l of lines) db.prepare('INSERT INTO order_items (order_id, product_id, slug, name, price, qty, image) VALUES (?,?,?,?,?,?,?)')
        .run(oid, l.id, l.slug, l.name, l.price, l.qty, l.image ? l.image.replace('/uploads/', '') : null);
      return oid;
    });
  } catch (e) {
    if (e && /UNIQUE constraint failed: orders.client_key/.test(String(e.message))) { // two identical submits raced
      const dup = db.prepare('SELECT * FROM orders WHERE client_key = ?').get(clientKey);
      if (dup) return { order: view(dup), token: dup.token, paymentUrl: view(dup).payUrl };
    }
    throw e;
  }
  bumpCatalog(); // availability changed

  let paymentUrl = '';
  if (c.payment === 'khalti') {
    try {
      paymentUrl = await startPayment(byId(orderId), origin);
    } catch (e) {
      releaseOrder(orderId, 'cancelled', `Payment could not be started: ${e.message}`);
      console.error('[khalti] initiate failed for', code, '-', e.message, e.body ? JSON.stringify(e.body).slice(0, 300) : '');
      throw new AppError(502, 'PAYMENT_START_FAILED', e.network
        ? 'We could not reach the payment service. Nothing was charged. Please try again in a moment or choose store pickup.'
        : 'We could not start the online payment. Nothing was charged. Please try again, choose store pickup, or message us on WhatsApp.');
    }
  }
  return { order: view(byId(orderId)), token, paymentUrl };
}

// ---------------------------------------------------------------------------
// Khalti: start / verify
// ---------------------------------------------------------------------------
function safeOrigin(origin) {
  if (cfg.SITE_URL) return cfg.SITE_URL;
  return /^https?:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?$/.test(origin || '') ? origin : '';
}

async function startPayment(o, origin) {
  const base = safeOrigin(origin);
  if (!base) throw new Error('The website address is not known. Set SITE_URL.');
  const attempt = paymentsOf(o.id).length + 1;
  const paisa = o.total * 100;
  const its = items(o.id);
  const lineSum = its.reduce((n, i) => n + i.price * i.qty * 100, 0);
  const payload = {
    return_url: `${base}/payment/khalti/return`,
    website_url: base,
    amount: paisa,
    purchase_order_id: attempt === 1 ? o.code : `${o.code}-R${attempt}`,
    purchase_order_name: `Order ${o.code}`,
    customer_info: { name: o.name, phone: o.phone.replace(/^\+977/, '') },
    product_details: its.map((i) => ({ identity: String(i.product_id), name: i.name, total_price: i.price * i.qty * 100, quantity: i.qty, unit_price: i.price * 100 })),
  };
  if (o.delivery_fee > 0) payload.amount_breakdown = [{ label: 'Products', amount: lineSum }, { label: 'Delivery charge', amount: o.delivery_fee * 100 }];
  const r = await khalti.initiate(payload);
  const t = now();
  db.prepare('INSERT INTO payments (order_id, attempt, pidx, amount_paisa, status, payment_url, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(o.id, attempt, r.pidx, paisa, 'Initiated', r.paymentUrl, t, t);
  db.prepare("UPDATE orders SET reserve_until = ?, payment_status = 'unpaid', updated_at = ? WHERE id = ?").run(t + RESERVE_MIN * 60000, t, o.id);
  return r.paymentUrl;
}

// Applies a verified Khalti lookup result to the order. Only "Completed" with a matching amount marks it paid.
function applyLookup(orderId, pay, r) {
  const t = now();
  return tx(() => {
    const o = byId(orderId);
    db.prepare('UPDATE payments SET status = ?, transaction_id = COALESCE(?, transaction_id), fee = COALESCE(?, fee), updated_at = ? WHERE id = ?')
      .run(r.status, r.transactionId, r.fee, t, pay.id);
    const setFlag = (text) => db.prepare('UPDATE orders SET flag = ?, updated_at = ? WHERE id = ?').run(text, t, o.id);

    if (r.status === 'Completed') {
      if (r.totalAmount !== pay.amount_paisa) { setFlag(`Amount mismatch: Khalti reports ${r.totalAmount} paisa but the order total is ${pay.amount_paisa}. Check the Khalti dashboard before shipping.`); return; }
      if (o.payment_status === 'paid') {
        if (o.accepted_pidx && o.accepted_pidx !== pay.pidx) setFlag(`Duplicate payment: a second Khalti payment (${pay.pidx}) also completed. Refund one of them in the Khalti dashboard.`);
        return;
      }
      let status = o.status, flag = o.flag.startsWith('Khalti reports') ? '' : o.flag;
      if (o.status === 'awaiting_payment') status = 'paid';
      else if (o.status === 'cancelled' || o.status === 'expired') {
        // Paid after the hold lapsed: try to take the stock back; otherwise flag for a refund.
        try { reserveStock(items(o.id).map((i) => ({ id: i.product_id, qty: i.qty, name: i.name }))); db.prepare('UPDATE orders SET stock_held = 1 WHERE id = ?').run(o.id); status = 'paid'; flag = 'Paid after the hold expired; stock was re-reserved automatically.'; }
        catch (_) { flag = 'Customer paid after the order was cancelled/expired and the stock is no longer available. Refund in the Khalti dashboard, or contact the customer.'; }
      }
      db.prepare("UPDATE orders SET status = ?, payment_status = 'paid', accepted_pidx = ?, paid_at = ?, flag = ?, updated_at = ? WHERE id = ?").run(status, pay.pidx, t, flag, t, o.id);
      return;
    }
    if (r.status === 'Pending') {
      if (o.payment_status !== 'paid') { db.prepare("UPDATE orders SET payment_status = 'pending', flag = ?, updated_at = ? WHERE id = ?").run('Khalti reports this payment as Pending. Do not ship until it shows Completed (check the Khalti dashboard).', t, o.id); }
      return;
    }
    if (r.status === 'Refunded') {
      db.prepare("UPDATE orders SET payment_status = 'refunded', updated_at = ? WHERE id = ?").run(t, o.id);
      if (ACTIVE.includes(o.status) && o.status !== 'out_for_delivery') cancelInternal(o.id, 'cancelled', 'Refunded in Khalti.');
      return;
    }
    if (r.status === 'Partially Refunded') { setFlag('Khalti reports a partial refund on this order. Review it in the Khalti dashboard.'); return; }
    if (r.status === 'Expired' || r.status === 'User canceled') {
      if (o.payment_status !== 'paid' && o.status === 'awaiting_payment') {
        const open = db.prepare("SELECT COUNT(*) AS n FROM payments WHERE order_id = ? AND id != ? AND status IN ('Initiated','Pending')").get(o.id, pay.id).n;
        if (!open) db.prepare("UPDATE orders SET payment_status = 'failed', flag = CASE WHEN flag LIKE 'Khalti reports%' THEN '' ELSE flag END, updated_at = ? WHERE id = ?").run(t, o.id);
      }
    }
  });
}

// Looks a payment up with Khalti and updates the order. Never throws on Khalti outages.
async function verifyPidx(pidx) {
  const pay = db.prepare('SELECT * FROM payments WHERE pidx = ?').get(String(pidx || ''));
  if (!pay) return null;
  try {
    const r = await khalti.lookup(pay.pidx);
    applyLookup(pay.order_id, pay, r);
    return { order: byId(pay.order_id), reachable: true, status: r.status };
  } catch (e) {
    console.error('[khalti] lookup failed for', pidx, '-', e.message);
    return { order: byId(pay.order_id), reachable: false, status: '', error: e.message };
  }
}

// Verifies the newest unfinished payment of an order (used by the order page and admin "re-check").
async function refreshOrder(o) {
  const pays = paymentsOf(o.id).filter((p) => ['Initiated', 'Pending'].includes(p.status) || p.pidx === (paymentsOf(o.id).slice(-1)[0] || {}).pidx);
  let reachable = true;
  for (const p of pays) { const r = await verifyPidx(p.pidx); if (r && !r.reachable) reachable = false; }
  return { order: byId(o.id), reachable };
}

async function retryPayment(code, token, origin) {
  let o = byCode(code);
  if (!o || !tokenOk(o, token)) throw new AppError(404, 'NOT_FOUND', 'Order not found.');
  if (o.payment_method !== 'khalti') throw new AppError(400, 'NOT_ONLINE', 'This order is not an online-payment order.');
  o = (await refreshOrder(o)).order;                   // never create a second link if the first one actually got paid
  if (o.payment_status === 'paid') return { order: view(o), paymentUrl: '' };
  if (o.status !== 'awaiting_payment' || !o.stock_held) throw new AppError(409, 'ORDER_CLOSED', 'This order can no longer be paid. Please place a new order.');
  const open = paymentsOf(o.id).slice(-1)[0];
  if (open && ['Initiated', 'Pending'].includes(open.status) && o.reserve_until > now()) return { order: view(o), paymentUrl: open.payment_url };
  if (!khalti.isConfigured()) throw new AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payment is not available right now.');
  try { const url = await startPayment(o, origin); return { order: view(byId(o.id)), paymentUrl: url }; }
  catch (e) { console.error('[khalti] retry failed', code, e.message); throw new AppError(502, 'PAYMENT_START_FAILED', 'We could not start the payment. Nothing was charged. Please try again or message us on WhatsApp.'); }
}

// ---------------------------------------------------------------------------
// Closing orders (always gives stock back exactly once)
// ---------------------------------------------------------------------------
function cancelInternal(orderId, status, flagText) {
  return tx(() => {
    const o = byId(orderId);
    if (!o) return;
    if (o.stock_held) restoreStock(o.id);
    db.prepare('UPDATE orders SET status = ?, stock_held = 0, flag = ?, updated_at = ? WHERE id = ?').run(status, flagText === undefined ? o.flag : flagText, now(), o.id);
  });
}
function releaseOrder(orderId, status, flagText) { cancelInternal(orderId, status, flagText); bumpCatalog(); }

// ---------------------------------------------------------------------------
// Background sweep: confirms or expires unpaid holds
// ---------------------------------------------------------------------------
let sweeping = false;
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const t = now();
    let changed = false;
    const due = db.prepare("SELECT * FROM orders WHERE status = 'awaiting_payment' AND reserve_until < ?").all(t);
    for (const o of due) {
      const pays = paymentsOf(o.id);
      let unreachable = false, pending = false;
      for (const p of pays) {
        if (p.status === 'Completed') continue;
        const r = await verifyPidx(p.pidx);
        if (r && !r.reachable) unreachable = true;
        if (r && r.status === 'Pending') pending = true;
      }
      const fresh = byId(o.id);
      if (fresh.status !== 'awaiting_payment' || fresh.payment_status === 'paid') { changed = true; continue; }
      if (unreachable || pending) continue;          // never release stock while a payment might still land
      cancelInternal(o.id, 'expired', fresh.flag.startsWith('Khalti reports') ? '' : fresh.flag);
      changed = true;
    }
    const lapsed = db.prepare("SELECT id FROM orders WHERE status = 'reserved' AND reserve_until < ?").all(t);
    for (const o of lapsed) { cancelInternal(o.id, 'expired'); changed = true; }
    if (changed) bumpCatalog();
  } catch (e) { console.error('[sweep]', e); } finally { sweeping = false; }
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
const NEEDS_ACTION = "(status IN ('paid','reserved') OR flag != '')";
function adminList({ filter = 'action', q = '' } = {}) {
  const where = [], params = [];
  if (filter === 'action') where.push(`${NEEDS_ACTION} AND status NOT IN ('cancelled','expired','completed')`);
  else if (filter === 'awaiting') where.push("status = 'awaiting_payment'");
  else if (filter === 'active') where.push("status IN ('paid','reserved','out_for_delivery','ready_for_pickup','awaiting_payment')");
  else if (filter === 'completed') where.push("status = 'completed'");
  else if (filter === 'closed') where.push("status IN ('cancelled','expired')");
  if (q) {
    // Phone matching only when the query looks like a phone number (mostly digits), so a code like "SAB-7K2" doesn't match every phone containing a 7.
    const s = String(q).trim();
    const digits = s.replace(/[^0-9]/g, '');
    const looksPhone = digits.length >= 4 && /^[0-9+\s()-]+$/.test(s);
    const parts = ['code LIKE ?', 'lower(name) LIKE ?'];
    params.push(`%${s.toUpperCase().replace(/[%_]/g, '')}%`, `%${s.toLowerCase().replace(/[%_]/g, '')}%`);
    if (looksPhone) { parts.push('phone LIKE ?'); params.push(`%${digits}%`); }
    where.push(`(${parts.join(' OR ')})`);
  }
  const rows = db.prepare(`SELECT * FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT 300`).all(...params);
  return rows.map((o) => { const v = view(o, { admin: true }); v.items = v.items.slice(0, 3); return v; });
}
function counts() {
  const n = (sql) => db.prepare(sql).get().n;
  return {
    action: n(`SELECT COUNT(*) AS n FROM orders WHERE ${NEEDS_ACTION} AND status NOT IN ('cancelled','expired','completed')`),
    awaiting: n("SELECT COUNT(*) AS n FROM orders WHERE status = 'awaiting_payment'"),
    total: n('SELECT COUNT(*) AS n FROM orders'),
  };
}
function adminGet(id) { const o = byId(id); return o ? view(o, { admin: true }) : null; }

function adminAction(id, action, body = {}) {
  const o = byId(id);
  if (!o) throw new AppError(404, 'NOT_FOUND', 'Order not found.');
  const t = now();
  const set = (status, extra = '') => db.prepare(`UPDATE orders SET status = ?, updated_at = ?${extra} WHERE id = ?`).run(status, t, o.id);
  const paidOnline = o.payment_method === 'khalti';
  switch (action) {
    case 'dispatch':
      if (o.fulfilment !== 'delivery') throw new AppError(400, 'BAD_ACTION', 'Only delivery orders can be sent out for delivery.');
      if (o.payment_status !== 'paid') throw new AppError(409, 'NOT_PAID', 'This order has not been paid yet.');
      if (!['paid'].includes(o.status)) throw new AppError(409, 'BAD_STATE', 'This order is not waiting to be dispatched.');
      set('out_for_delivery'); break;
    case 'ready':
      if (o.fulfilment !== 'pickup') throw new AppError(400, 'BAD_ACTION', 'Only pickup orders can be marked ready for pickup.');
      if (!['paid', 'reserved'].includes(o.status)) throw new AppError(409, 'BAD_STATE', 'This order is not waiting to be prepared.');
      set('ready_for_pickup'); break;
    case 'complete':
      if (!['paid', 'reserved', 'out_for_delivery', 'ready_for_pickup'].includes(o.status)) throw new AppError(409, 'BAD_STATE', 'This order cannot be completed from its current status.');
      if (paidOnline && o.payment_status !== 'paid') throw new AppError(409, 'NOT_PAID', 'Online payment has not been received for this order.');
      if (!paidOnline) db.prepare("UPDATE orders SET payment_status = 'paid', paid_at = COALESCE(paid_at, ?) WHERE id = ?").run(t, o.id);
      set('completed', ", stock_held = 0, flag = ''"); break;
    case 'cancel': {
      if (['completed', 'cancelled', 'expired'].includes(o.status)) throw new AppError(409, 'BAD_STATE', 'This order is already closed.');
      const flag = o.payment_status === 'paid' && paidOnline ? 'Cancelled after online payment. Refund the customer in the Khalti dashboard, then press “Mark refunded”.' : '';
      cancelInternal(o.id, 'cancelled', flag); bumpCatalog(); break;
    }
    case 'mark_refunded':
      db.prepare("UPDATE orders SET payment_status = 'refunded', flag = '', updated_at = ? WHERE id = ?").run(t, o.id); break;
    case 'clear_flag':
      db.prepare("UPDATE orders SET flag = '', updated_at = ? WHERE id = ?").run(t, o.id); break;
    case 'note':
      db.prepare('UPDATE orders SET admin_note = ?, updated_at = ? WHERE id = ?').run(String(body.note || '').slice(0, 1000), t, o.id); break;
    default: throw new AppError(400, 'BAD_ACTION', 'Unknown action.');
  }
  return adminGet(id);
}

module.exports = {
  cartSummary, createOrder, retryPayment, verifyPidx, refreshOrder, sweep, view, byCode, byId, tokenOk, mapUrl,
  adminList, adminGet, adminAction, counts, paymentSettings, savePaymentSettings, deliveryFee, normalisePhone,
  RESERVE_MIN, MIN_ONLINE_NPR, PICKUP_HOLD_MS,
};
