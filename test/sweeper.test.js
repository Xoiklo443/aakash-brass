'use strict';
// Stock-hold expiry, the background sweeper, late payments, and the per-IP order limit.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, createAndPublish, categoryId } = require('./helpers');
const { startMock } = require('./mock-khalti');

let S, mock, admin, anon, cat, seq = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pidxOf = (url) => new URL(url).searchParams.get('pidx');
const mockSet = (pidx, q) => fetch(`${mock.base}/__set?pidx=${pidx}&${q}`);
const body = (items, over = {}) => ({ items, fulfilment: 'delivery', payment: 'khalti', name: 'Ram Thapa', phone: '9811111111', address: 'Patan', clientKey: `sw-${Date.now()}-${++seq}`, ...over });
const stockOf = async (p) => (await admin.api('GET', `/api/admin/products/${p.id}`)).data.product.quantity;
const adminOrder = async (code) => (await admin.api('GET', '/api/admin/orders?filter=all')).data.orders.find((o) => o.code === code);
async function until(fn, ms = 8000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting'); await sleep(100); } }

before(async () => {
  mock = await startMock();
  // 0.03 min ≈ 1.8 s online hold; 0.0005 h ≈ 1.8 s pickup hold; sweep every second; small per-IP limit
  S = await startServer({ KHALTI_BASE_URL: mock.apiBase, KHALTI_SECRET_KEY: mock.key, SITE_URL: 'https://shop.example.test', ORDER_RESERVE_MINUTES: '0.03', PICKUP_HOLD_HOURS: '0.0005', ORDER_SWEEP_SECONDS: '1', ORDERS_PER_HOUR: '6' });
  admin = S.client; anon = S.anon;
  await admin.login();
  cat = await categoryId(admin, 'copperware');
});
after(async () => { await S.stop(); await mock.close(); });

const product = (name, qty = 3) => createAndPublish(admin, { name, price: 1000, quantity: qty, categoryId: cat });

test('unpaid online order expires on its own and the stock goes back', async () => {
  const p = await product('Expiry Pot', 3);
  const r = await anon.api('POST', '/api/orders', body([{ id: p.id, qty: 2 }]), { admin: false, headers: { 'X-Requested-With': 'fetch' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(await stockOf(p), 1);
  await until(async () => (await adminOrder(r.data.code)).status === 'expired');
  assert.equal(await stockOf(p), 3, 'stock restored exactly once');
  await sleep(2200); // more sweeps must not restore again
  assert.equal(await stockOf(p), 3);
});

test('a payment Khalti reports as Pending is never expired or released', async () => {
  const p = await product('Pending Jar', 2);
  const r = await anon.api('POST', '/api/orders', body([{ id: p.id, qty: 1 }]));
  mockSet(pidxOf(r.data.paymentUrl), 'status=Pending').catch(() => {});
  await sleep(500);
  await sleep(3500); // well past the hold and several sweeps
  const o = await adminOrder(r.data.code);
  assert.equal(o.status, 'awaiting_payment');
  assert.equal(await stockOf(p), 1, 'stock still held');
});

test('Khalti being unreachable never releases stock; it is released once Khalti answers', async () => {
  const p = await product('Outage Pan', 2);
  await fetch(`${mock.base}/__fail?lookups=1`);
  const r = await anon.api('POST', '/api/orders', body([{ id: p.id, qty: 1 }]));
  await sleep(3500);
  assert.equal((await adminOrder(r.data.code)).status, 'awaiting_payment');
  assert.equal(await stockOf(p), 1);
  await fetch(`${mock.base}/__fail?lookups=0`);
  await until(async () => (await adminOrder(r.data.code)).status === 'expired');
  assert.equal(await stockOf(p), 2);
});

test('paid just after the hold lapsed: order is revived and stock re-reserved when available', async () => {
  const p = await product('Late Plate', 2);
  const r = await anon.api('POST', '/api/orders', body([{ id: p.id, qty: 1 }]));
  const pidx = pidxOf(r.data.paymentUrl);
  await until(async () => (await adminOrder(r.data.code)).status === 'expired');
  assert.equal(await stockOf(p), 2);
  await mockSet(pidx, 'status=Completed');
  await anon.get(`/payment/khalti/return?pidx=${pidx}`);
  const o = await adminOrder(r.data.code);
  assert.equal(o.status, 'paid');
  assert.equal(o.paymentStatus, 'paid');
  assert.match(o.flag, /after the hold expired/);
  assert.equal(await stockOf(p), 1, 'unit taken again');
});

test('paid after expiry with the stock gone: stays closed, flagged for refund, stock not oversold', async () => {
  const p = await product('Gone Gong', 1);
  const r = await anon.api('POST', '/api/orders', body([{ id: p.id, qty: 1 }]));
  const pidx = pidxOf(r.data.paymentUrl);
  await until(async () => (await adminOrder(r.data.code)).status === 'expired');
  // someone else buys the only unit at the store
  await admin.api('PUT', `/api/admin/products/${p.id}`, { name: p.name, description: p.description, price: 1000, quantity: 0, categoryId: cat, imageIds: (await admin.api('GET', `/api/admin/products/${p.id}`)).data.product.images.map((i) => i.id) });
  await mockSet(pidx, 'status=Completed');
  await anon.get(`/payment/khalti/return?pidx=${pidx}`);
  const o = await adminOrder(r.data.code);
  assert.notEqual(o.status, 'paid');
  assert.equal(o.paymentStatus, 'paid', 'money was received, so it is recorded');
  assert.match(o.flag, /Refund/i);
  assert.equal(await stockOf(p), 0, 'never negative / oversold');
});

test('pay-at-store reservations lapse after the pickup hold and stock returns', async () => {
  const p = await product('Pickup Cup', 2);
  const r = await anon.api('POST', '/api/orders', body([{ id: p.id, qty: 1 }], { fulfilment: 'pickup', payment: 'store', phone: '9822222222' }));
  assert.equal(r.status, 200, r.text);
  assert.equal(await stockOf(p), 1);
  await until(async () => (await adminOrder(r.data.code)).status === 'expired');
  assert.equal(await stockOf(p), 2);
});

test('per-IP order limit answers 429 with a friendly message', async () => {
  const p = await product('Limit Lota', 50);
  let last;
  for (let i = 0; i < 12; i++) {
    last = await anon.api('POST', '/api/orders', body([{ id: p.id, qty: 1 }], { fulfilment: 'pickup', payment: 'store', phone: '98' + (30000000 + i) }));
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429);
  assert.match(last.data.message, /several orders/i);
});
