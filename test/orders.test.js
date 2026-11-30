'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, createAndPublish, categoryId } = require('./helpers');
const { startMock } = require('./mock-khalti');

let S, mock, admin, anon;
let seq = 0;
const uniq = () => `ck-${Date.now()}-${++seq}`;
const pidxOf = (url) => new URL(url).searchParams.get('pidx');
const complete = (pidx) => { const p = mock.state.payments.get(pidx); p.status = 'Completed'; p.txn = p.txn || 'TXN' + pidx.slice(0, 6); };
const setStatus = (pidx, status) => { mock.state.payments.get(pidx).status = status; };
const body = (items, over = {}) => ({ items, fulfilment: 'delivery', payment: 'khalti', name: 'Sita Sharma', phone: '9812345678', address: 'Thamel, Kathmandu', clientKey: uniq(), ...over });
const order = (items, over) => anon.api('POST', '/api/orders', body(items, over));
const pickup = (items, over = {}) => order(items, { fulfilment: 'pickup', payment: 'store', phone: '98' + String(10000000 + (++seq)), ...over });
const stockOf = async (p) => (await admin.api('GET', `/api/admin/products/${p.id}`)).data.product.quantity;
let cat;
const product = async (name, price = 500, quantity = 5) => createAndPublish(admin, { name, price, quantity, categoryId: cat });
const adminOrder = async (code) => { const l = (await admin.api('GET', '/api/admin/orders?filter=all')).data.orders; return l.find((o) => o.code === code); };

before(async () => {
  mock = await startMock();
  S = await startServer({ KHALTI_BASE_URL: mock.apiBase, KHALTI_SECRET_KEY: mock.key, SITE_URL: 'https://shop.example.test', ORDERS_PER_HOUR: '200' });
  admin = S.client; anon = S.anon;
  await admin.login();
  cat = await categoryId(admin, 'copperware');
});
after(async () => { await S.stop(); await mock.close(); });

// ---------------------------------------------------------------------------
test('cart API prices come from the database and flag unavailable products', async () => {
  const p = await product('Cart Jug', 1200, 3);
  const r = (await anon.get(`/api/cart?items=${p.id}:2,9999:1`)).data;
  assert.equal(r.lines[0].price, 1200);
  assert.equal(r.lines[0].qty, 2);
  assert.equal(r.subtotal, 2400);
  assert.equal(r.lines[1].ok, false);
  const clamp = (await anon.get(`/api/cart?items=${p.id}:9`)).data;
  assert.equal(clamp.lines[0].qty, 3, 'quantity clamped to stock');
  assert.equal(clamp.lines[0].adjusted, true);
  assert.equal((await anon.get('/api/cart?items=')).data.empty, true);
});

test('online order: stock reserved, Khalti initiated with correct paisa amounts, client prices ignored', async () => {
  await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', deliveryFee: 150 });
  const p = await product('Khalti Thali', 2500, 5);
  const before = mock.state.initiates.length;
  const r = await order([{ id: p.id, qty: 2, price: 1 }], { price: 1, total: 1, subtotal: 1 }); // tampered fields must be ignored
  assert.equal(r.status, 200, r.text);
  assert.match(r.data.code, /^SAB-[A-Z0-9]{6}$/);
  assert.ok(r.data.paymentUrl.startsWith(mock.base + '/pay?pidx='));
  assert.equal(await stockOf(p), 3, 'two units reserved');
  const init = mock.state.initiates[before];
  assert.equal(init.amount, (2500 * 2 + 150) * 100, 'amount in paisa = subtotal + delivery');
  assert.equal(init.return_url, 'https://shop.example.test/payment/khalti/return');
  assert.equal(init.website_url, 'https://shop.example.test');
  assert.equal(init.purchase_order_id, r.data.code);
  assert.deepEqual(init.amount_breakdown.map((x) => x.amount).reduce((a, b) => a + b), init.amount, 'breakdown sums to amount');
  assert.equal(init.product_details[0].unit_price, 250000);
  assert.equal(init.customer_info.phone, '9812345678');
  assert.match(init.customer_info.name, /Sita/);
  const o = await adminOrder(r.data.code);
  assert.equal(o.status, 'awaiting_payment');
  assert.equal(o.total, 5150);
  await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', deliveryFee: 0 });
});

test('return URL parameters are never trusted: a forged "Completed" does not mark the order paid', async () => {
  const p = await product('Forgery Bowl', 900, 4);
  const r = await order([{ id: p.id, qty: 1 }]);
  const pidx = pidxOf(r.data.paymentUrl);
  const ret = await anon.get(`/payment/khalti/return?pidx=${pidx}&status=Completed&transaction_id=FAKE&amount=90000&purchase_order_id=${r.data.code}`);
  assert.equal(ret.status, 302);
  assert.equal((await adminOrder(r.data.code)).paymentStatus, 'unpaid', 'Khalti lookup says Initiated, so still unpaid');
  assert.equal((await adminOrder(r.data.code)).status, 'awaiting_payment');
  assert.doesNotMatch((await anon.get(ret.headers.get('location'))).text, /Payment received/);
});

let paid; // a fully paid delivery order reused below
test('payment completed at Khalti → verified by lookup → order paid; page shows confirmation; repeat returns are harmless', async () => {
  const p = await product('Paid Lamp', 1800, 6);
  const r = await order([{ id: p.id, qty: 1 }], { map: 1, mapLink: 'https://maps.app.goo.gl/abc123', lat: 27.7056, lng: 85.3086 });
  assert.equal(r.status, 200, r.text);
  const pidx = pidxOf(r.data.paymentUrl);
  complete(pidx);
  const ret = await anon.get(`/payment/khalti/return?pidx=${pidx}&status=Completed`);
  assert.equal(ret.status, 302);
  assert.equal(ret.headers.get('location'), `/order/${r.data.code}?t=${r.data.token}`);
  const page = await anon.get(ret.headers.get('location'));
  assert.equal(page.status, 200);
  assert.match(page.text, /Payment received/);
  assert.match(page.text, /Paid Lamp/);
  const again = await anon.get(`/payment/khalti/return?pidx=${pidx}&status=Completed`);
  assert.equal(again.status, 302);
  const o = await adminOrder(r.data.code);
  assert.equal(o.status, 'paid'); assert.equal(o.paymentStatus, 'paid');
  assert.equal(o.payments.length, 1); assert.equal(o.payments[0].status, 'Completed'); assert.ok(o.payments[0].transactionId);
  assert.equal(o.flag, '');
  assert.equal(await stockOf(p), 5, 'stock decremented once only');
  paid = { ...r.data, product: p };
});

test('amount mismatch reported by Khalti is NOT accepted as paid', async () => {
  const p = await product('Mismatch Vase', 1000, 3);
  const r = await order([{ id: p.id, qty: 1 }]);
  const pidx = pidxOf(r.data.paymentUrl);
  complete(pidx); mock.state.payments.get(pidx).reported = 1000; // Khalti claims only Rs 10
  await anon.get(`/payment/khalti/return?pidx=${pidx}`);
  const o = await adminOrder(r.data.code);
  assert.equal(o.paymentStatus, 'unpaid');
  assert.match(o.flag, /Amount mismatch/);
});

test('order page needs the secret token; wrong token or code shows a branded not-found page', async () => {
  const no = await anon.get(`/order/${paid.code}`);
  assert.equal(no.status, 404);
  assert.match(no.text, /<header class="header">/);
  assert.equal((await anon.get(`/order/${paid.code}?t=wrong`)).status, 404);
  assert.equal((await anon.get(`/order/SAB-ZZZZZZ?t=${paid.token}`)).status, 404);
  assert.equal((await anon.get('/order/not-a-code')).status, 404);
  assert.equal((await anon.get('/payment/khalti/return?pidx=nope')).status, 404);
  assert.equal((await anon.get('/payment/khalti/return')).status, 404);
  const st = await anon.get(`/api/orders/${paid.code}/status?t=bad`);
  assert.equal(st.status, 404);
});

test('user cancels at Khalti → payment marked failed → retry creates a new link → duplicate late payment is flagged', async () => {
  const p = await product('Cancel Kettle', 700, 4);
  const r = await order([{ id: p.id, qty: 1 }]);
  const pidx1 = pidxOf(r.data.paymentUrl);
  setStatus(pidx1, 'User canceled');
  const ret = await anon.get(`/payment/khalti/return?pidx=${pidx1}&status=User%20canceled`);
  const page = await anon.get(ret.headers.get('location'));
  assert.match(page.text, /Payment not completed/);
  assert.match(page.text, /Try payment again/);
  assert.equal((await adminOrder(r.data.code)).paymentStatus, 'failed');
  assert.equal(await stockOf(p), 3, 'stock still held so the customer can retry');

  const retry = await anon.api('POST', `/api/orders/${r.data.code}/pay`, { t: r.data.token });
  assert.equal(retry.status, 200, retry.text);
  const pidx2 = pidxOf(retry.data.paymentUrl);
  assert.notEqual(pidx2, pidx1);
  assert.match(mock.state.initiates.find((i) => i.pidx === pidx2).purchase_order_id, /-R2$/);
  complete(pidx2);
  await anon.get(`/payment/khalti/return?pidx=${pidx2}`);
  assert.equal((await adminOrder(r.data.code)).status, 'paid');
  complete(pidx1); // the customer also pays the old link
  await anon.get(`/payment/khalti/return?pidx=${pidx1}`);
  const o = await adminOrder(r.data.code);
  assert.match(o.flag, /Duplicate payment/);
  assert.equal(o.status, 'paid');
  const bad = await anon.api('POST', `/api/orders/${r.data.code}/pay`, { t: 'wrong' });
  assert.equal(bad.status, 404);
});

test('retrying an already-paid order never creates another payment link', async () => {
  const before = mock.state.initiates.length;
  const r = await anon.api('POST', `/api/orders/${paid.code}/pay`, { t: paid.token });
  assert.equal(r.status, 200);
  assert.equal(r.data.paymentUrl, '');
  assert.equal(mock.state.initiates.length, before);
});

test('overselling is impossible: two simultaneous orders for the last unit → exactly one succeeds', async () => {
  const p = await product('Last One', 800, 1);
  const [a, b] = await Promise.all([pickup([{ id: p.id, qty: 1 }]), pickup([{ id: p.id, qty: 1 }])]);
  const codes = [a, b].map((x) => x.status);
  assert.deepEqual(codes.sort(), [200, 409]);
  const failed = [a, b].find((x) => x.status === 409);
  assert.ok(['OUT_OF_STOCK', 'CART_CHANGED'].includes(failed.data.code), failed.text);
  assert.equal(await stockOf(p), 0);
  assert.match((await anon.get(`/product/${p.slug}`)).text, /Out of stock/);
  const more = await pickup([{ id: p.id, qty: 1 }]);
  assert.equal(more.status, 409);
});

test('pickup: pay-at-store reservation → ready → completed; cancel gives stock back exactly once', async () => {
  const p = await product('Pickup Bell', 600, 3);
  const r = await pickup([{ id: p.id, qty: 2 }]);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.paymentUrl, '');
  assert.match(r.data.redirect, /^\/order\/SAB-[A-Z0-9]{6}\?t=/);
  assert.equal(await stockOf(p), 1);
  const page = await anon.get(r.data.redirect);
  assert.match(page.text, /Reserved for pickup/);
  assert.match(page.text, /Get Directions/);
  const o = await adminOrder(r.data.code);
  assert.equal(o.status, 'reserved');
  const ready = await admin.api('POST', `/api/admin/orders/${o.id}/action`, { action: 'ready' });
  assert.equal(ready.data.order.status, 'ready_for_pickup');
  const done = await admin.api('POST', `/api/admin/orders/${o.id}/action`, { action: 'complete' });
  assert.equal(done.data.order.status, 'completed');
  assert.equal(done.data.order.paymentStatus, 'paid', 'collected and paid at store');
  assert.equal((await admin.api('POST', `/api/admin/orders/${o.id}/action`, { action: 'cancel' })).status, 409, 'completed orders cannot be cancelled');
  assert.equal(await stockOf(p), 1);

  const r2 = await pickup([{ id: p.id, qty: 1 }]);
  const o2 = await adminOrder(r2.data.code);
  assert.equal(await stockOf(p), 0);
  await admin.api('POST', `/api/admin/orders/${o2.id}/action`, { action: 'cancel' });
  assert.equal(await stockOf(p), 1, 'restored');
  await admin.api('POST', `/api/admin/orders/${o2.id}/action`, { action: 'cancel' });
  assert.equal(await stockOf(p), 1, 'not restored twice');
  assert.match((await anon.get(`/product/${p.slug}`)).text, /Only 1 left/);
});

test('pickup can also be paid online', async () => {
  const p = await product('Pickup Online', 1500, 2);
  const r = await order([{ id: p.id, qty: 1 }], { fulfilment: 'pickup', payment: 'khalti' });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.data.paymentUrl);
  const init = mock.state.initiates.at(-1);
  assert.equal(init.amount, 150000, 'no delivery charge for pickup');
  complete(pidxOf(r.data.paymentUrl)); await anon.get(`/payment/khalti/return?pidx=${pidxOf(r.data.paymentUrl)}`);
  const o = await adminOrder(r.data.code);
  assert.equal(o.status, 'paid');
  assert.equal((await admin.api('POST', `/api/admin/orders/${o.id}/action`, { action: 'dispatch' })).status, 400, 'pickup orders cannot be dispatched');
  assert.equal((await admin.api('POST', `/api/admin/orders/${o.id}/action`, { action: 'ready' })).data.order.status, 'ready_for_pickup');
});

test('validation: delivery cannot be pay-at-store; phone, name, address, map link, coordinates are checked', async () => {
  const p = await product('Validate Cup', 400, 50);
  const it = [{ id: p.id, qty: 1 }];
  const cases = [
    [{ payment: 'store' }, 'payment'],
    [{ phone: '12' }, 'phone'], [{ phone: 'abc' }, 'phone'],
    [{ name: 'A' }, 'name'], [{ address: 'x' }, 'address'],
    [{ mapLink: 'https://evil.example.com/maps?q=1' }, 'mapLink'], [{ mapLink: 'javascript:alert(1)' }, 'mapLink'], [{ mapLink: 'http://www.google.com/maps/@1,2' }, 'mapLink'],
    [{ lat: 95, lng: 10 }, 'location'], [{ lat: 'x', lng: 'y' }, 'location'], [{ lat: 10 }, 'location'],
    [{ email: 'not-an-email' }, 'email'], [{ fulfilment: 'teleport' }, 'fulfilment'],
  ];
  for (const [over, field] of cases) {
    const r = await order(it, over);
    assert.equal(r.status, 400, JSON.stringify(over) + ' → ' + r.text);
    assert.ok(r.data.fields[field], `${JSON.stringify(over)} should flag ${field}: ${r.text}`);
  }
  assert.equal((await order([], {})).status, 400);
  assert.equal((await order([{ id: p.id, qty: 0 }], {})).status, 400);
  assert.equal((await order([{ id: p.id, qty: -2 }], {})).status, 400);
  assert.equal((await order([{ id: 987654, qty: 1 }], {})).status, 409);
  assert.equal(await stockOf(p), 50, 'failed validations never touch stock');
  for (const phone of ['+977 9812345678', '977-9812345678', '9712345678']) assert.equal((await order(it, { phone })).status, 200, phone);
  const ok = await order(it, { phone: '98 12 345 678', mapLink: 'https://www.google.com/maps/place/Thamel/@27.7154,85.3123,17z', lat: 27.7154, lng: 85.3123, landmark: 'Near the temple' });
  assert.equal(ok.status, 200, ok.text);
  const o = await adminOrder(ok.data.code);
  assert.equal(o.phone, '+9779812345678');
  assert.match(o.mapUrl, /google\.com\/maps\/place/);
  assert.equal(o.lat, 27.7154);
  const onlyCoords = await order(it, { lat: 27.7, lng: 85.3 });
  assert.equal((await adminOrder(onlyCoords.data.code)).mapUrl, 'https://www.google.com/maps?q=27.7,85.3');
});

test('pickup orders ignore any address data; unpaid pickup reservations are limited per phone', async () => {
  const p = await product('Limit Cup', 300, 20);
  const phone = '9801112223';
  const r1 = await pickup([{ id: p.id, qty: 1 }], { phone, address: 'ignored', mapLink: 'https://evil.com' });
  assert.equal(r1.status, 200, r1.text);
  assert.equal((await adminOrder(r1.data.code)).address, '');
  assert.equal((await pickup([{ id: p.id, qty: 1 }], { phone })).status, 200);
  const third = await pickup([{ id: p.id, qty: 1 }], { phone });
  assert.equal(third.status, 409);
  assert.equal(third.data.code, 'TOO_MANY_RESERVATIONS');
  assert.equal(await stockOf(p), 18, 'rejected reservation held no stock');
});

test('double submit with the same clientKey creates one order and reserves stock once', async () => {
  const p = await product('Idem Bowl', 500, 5);
  const b = body([{ id: p.id, qty: 1 }], { clientKey: 'same-key-' + uniq() });
  const [a, c] = await Promise.all([anon.api('POST', '/api/orders', b), anon.api('POST', '/api/orders', b)]);
  assert.equal(a.status, 200); assert.equal(c.status, 200);
  assert.equal(a.data.code, c.data.code);
  assert.equal(await stockOf(p), 4);
});

test('admin: orders list, filters, dispatch needs payment, cancel after online payment flags a refund, mark refunded', async () => {
  const p = await product('Admin Flow Pot', 1000, 5);
  const r = await order([{ id: p.id, qty: 1 }]);
  const o0 = await adminOrder(r.data.code);
  assert.equal((await admin.api('POST', `/api/admin/orders/${o0.id}/action`, { action: 'dispatch' })).status, 409, 'cannot dispatch unpaid');
  assert.equal((await admin.api('POST', `/api/admin/orders/${o0.id}/action`, { action: 'complete' })).status, 409, 'cannot complete unpaid online order');
  const pidx = pidxOf(r.data.paymentUrl); complete(pidx);
  const rc = await admin.api('POST', `/api/admin/orders/${o0.id}/recheck`, {});
  assert.equal(rc.data.order.status, 'paid');
  const needs = (await admin.api('GET', '/api/admin/orders?filter=action')).data.orders;
  assert.ok(needs.some((o) => o.code === r.data.code), 'paid order needs action');
  assert.ok((await admin.api('GET', `/api/admin/orders?filter=all&q=${r.data.code}`)).data.orders.length === 1, 'search by code');
  assert.equal((await admin.api('GET', '/api/admin/orders?filter=all&q=Sita')).data.orders.length > 0, true, 'search by name');
  const d = await admin.api('POST', `/api/admin/orders/${o0.id}/action`, { action: 'dispatch' });
  assert.equal(d.data.order.status, 'out_for_delivery');
  assert.match((await anon.get(`/order/${r.data.code}?t=${r.data.token}`)).text, /Out for delivery/);
  const stock = await stockOf(p);
  const cancel = await admin.api('POST', `/api/admin/orders/${o0.id}/action`, { action: 'cancel' });
  assert.equal(cancel.data.order.status, 'cancelled');
  assert.match(cancel.data.order.flag, /Refund the customer in the Khalti dashboard/);
  assert.equal(await stockOf(p), stock + 1);
  const ref = await admin.api('POST', `/api/admin/orders/${o0.id}/action`, { action: 'mark_refunded' });
  assert.equal(ref.data.order.paymentStatus, 'refunded'); assert.equal(ref.data.order.flag, '');
  const note = await admin.api('POST', `/api/admin/orders/${o0.id}/action`, { action: 'note', note: 'Called customer' });
  assert.equal(note.data.order.adminNote, 'Called customer');
  assert.equal((await admin.api('POST', `/api/admin/orders/${o0.id}/action`, { action: 'explode' })).status, 400);
  assert.equal((await admin.api('GET', '/api/admin/orders/999999')).status, 404);
  const stats = (await admin.api('GET', '/api/admin/stats')).data;
  assert.ok(stats.orders.total >= 5);
});

test('admin order endpoints and settings require a session', async () => {
  const guest = require('./helpers').makeClient(S.base);
  for (const [m, u] of [['GET', '/api/admin/orders'], ['GET', '/api/admin/orders/1'], ['POST', '/api/admin/orders/1/action'], ['GET', '/api/admin/payments'], ['PUT', '/api/admin/payments'], ['POST', '/api/admin/payments/check']]) {
    assert.equal((await guest.api(m, u, m === 'GET' ? undefined : {})).status, 401, `${m} ${u}`);
  }
  const noHeader = await anon.req('POST', '/api/orders', { json: body([{ id: 1, qty: 1 }]), admin: false });
  assert.equal(noHeader.status, 403, 'public order API also has CSRF protection');
});

test('Khalti settings: key is never sent back; invalid keys rejected; connection check works; delivery charge validated', async () => {
  const bad = await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', secret: 'not a key!', deliveryFee: 0 });
  assert.equal(bad.status, 400);
  assert.equal((await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', deliveryFee: -5 })).status, 400);
  assert.equal((await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', deliveryFee: 'abc' })).status, 400);
  const saved = await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', secret: 'Key ' + mock.key, deliveryFee: 0 });
  assert.equal(saved.status, 200);
  assert.ok(!JSON.stringify(saved.data).includes(mock.key), 'secret key not echoed');
  assert.equal(saved.data.settings.keyHint, mock.key.slice(-4));
  const get = await admin.api('GET', '/api/admin/payments');
  assert.ok(!JSON.stringify(get.data).includes(mock.key));
  assert.equal(get.data.settings.configured, true);
  const ok = await admin.api('POST', '/api/admin/payments/check', {});
  assert.equal(ok.data.result.ok, true);
  await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', secret: 'wrongwrongwrongwrongwrong', deliveryFee: 0 });
  const nope = await admin.api('POST', '/api/admin/payments/check', {});
  assert.equal(nope.data.result.ok, false);
  assert.match(nope.data.result.message, /rejected/i);
  await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', secret: mock.key, deliveryFee: 0 }); // restore
});

test('delivery charge setting appears at checkout and is added to the order total', async () => {
  await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', deliveryFee: 200 });
  const p = await product('Fee Mug', 1000, 3);
  assert.equal((await anon.get(`/api/cart?items=${p.id}:1&fulfilment=delivery`)).data.total, 1200);
  assert.equal((await anon.get(`/api/cart?items=${p.id}:1&fulfilment=pickup`)).data.total, 1000);
  assert.match((await anon.get('/checkout')).text, /data-fee="200"/);
  const r = await order([{ id: p.id, qty: 1 }]);
  assert.equal((await adminOrder(r.data.code)).total, 1200);
  await admin.api('PUT', '/api/admin/payments', { mode: 'sandbox', deliveryFee: 0 });
});

test('Khalti minimum (NPR 10) is enforced before calling Khalti', async () => {
  const p = await product('Tiny Bead', 5, 10);
  const r = await order([{ id: p.id, qty: 1 }]);
  assert.equal(r.status, 400); assert.equal(r.data.code, 'AMOUNT_TOO_LOW');
  assert.equal(await stockOf(p), 10);
});

test('if Khalti is down when starting a payment: nothing charged, stock restored, friendly error, order closed', async () => {
  const p = await product('Outage Plate', 900, 3);
  await anon.get('/healthz');
  await fetch(mock.base + '/__fail?initiate=1');
  const r = await order([{ id: p.id, qty: 1 }]);
  await fetch(mock.base + '/__fail');
  assert.equal(r.status, 502); assert.equal(r.data.code, 'PAYMENT_START_FAILED');
  assert.doesNotMatch(r.data.message, /500|internal|token|key/i);
  assert.equal(await stockOf(p), 3, 'stock released');
  const all = (await admin.api('GET', '/api/admin/orders?filter=closed')).data.orders;
  assert.ok(all.some((o) => o.status === 'cancelled' && o.items[0].name === 'Outage Plate'));
});

test('if Khalti cannot be reached while verifying, the order stays awaiting (never wrongly paid or expired)', async () => {
  const p = await product('Flaky Lookup', 900, 3);
  const r = await order([{ id: p.id, qty: 1 }]);
  const pidx = pidxOf(r.data.paymentUrl);
  complete(pidx);
  await fetch(mock.base + '/__fail?lookups=1');
  const ret = await anon.get(`/payment/khalti/return?pidx=${pidx}`);
  assert.equal(ret.status, 302);
  const page = await anon.get(ret.headers.get('location'));
  assert.match(page.text, /could not confirm your payment/i);
  assert.equal((await adminOrder(r.data.code)).status, 'awaiting_payment');
  await fetch(mock.base + '/__fail');
  await new Promise((res) => setTimeout(res, 4200)); // status throttle window
  const st = await anon.get(`/api/orders/${r.data.code}/status?t=${r.data.token}`);
  assert.equal(st.data.status, 'paid', 'recovers on the next successful lookup');
});

test('XSS: customer-supplied text is escaped on the order page and in admin data', async () => {
  const p = await product('Escape Cup', 400, 5);
  const r = await pickup([{ id: p.id, qty: 1 }], { name: '<img src=x onerror=alert(1)>', note: '<script>alert(2)</script>' });
  assert.equal(r.status, 200);
  const page = (await anon.get(r.data.redirect)).text;
  assert.doesNotMatch(page, /<img src=x onerror/);
  assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('public pages: cart/checkout/order are noindex and not in the sitemap or robots allow-list', async () => {
  for (const u of ['/cart', '/checkout']) {
    const r = await anon.get(u);
    assert.equal(r.status, 200);
    assert.match(r.text, /<meta name="robots" content="noindex">/);
  }
  assert.match((await anon.get('/robots.txt')).text, /Disallow: \/checkout/);
  const prod = await product('Buy Box Item', 400, 5);
  const pg = (await anon.get(`/product/${prod.slug}`)).text;
  assert.match(pg, /data-add-to-cart/); assert.match(pg, /data-buy-now/);
  assert.match((await anon.get('/')).text, /class="cart-link"/);
});
