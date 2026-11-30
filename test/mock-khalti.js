'use strict';
// A stand-in for Khalti's ePayment API, built from https://docs.khalti.com/khalti-epayment/ .
// Used only by the automated tests. Run standalone:  node test/mock-khalti.js 4010
const http = require('http');
const crypto = require('crypto');

function startMock({ key = 'test_secret_key_1234567890abcd', port = 0 } = {}) {
  const payments = new Map();      // pidx -> { amount, status, order, returnUrl, txn, lookups }
  const initiates = [];            // every accepted initiate payload
  const state = { key, payments, initiates, lookupCalls: 0, failLookups: false, failInitiate: false };

  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch (_) { r({}); } }); });
  const validUrl = (u) => { try { new URL(u); return true; } catch (_) { return false; } };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    // ---- test controls
    if (p === '/__set') {
      const pay = payments.get(url.searchParams.get('pidx'));
      if (!pay) return json(res, 404, { error: 'unknown pidx' });
      if (url.searchParams.get('status')) pay.status = url.searchParams.get('status');
      if (url.searchParams.get('amount')) pay.reported = Number(url.searchParams.get('amount'));
      if (pay.status === 'Completed' && !pay.txn) pay.txn = 'TXN' + crypto.randomBytes(4).toString('hex').toUpperCase();
      return json(res, 200, { ok: true });
    }
    if (p === '/__state') return json(res, 200, { initiates, lookupCalls: state.lookupCalls, payments: [...payments].map(([pidx, v]) => ({ pidx, ...v })) });
    if (p === '/__fail') { state.failLookups = url.searchParams.get('lookups') === '1'; state.failInitiate = url.searchParams.get('initiate') === '1'; return json(res, 200, { ok: true }); }

    // ---- hosted payment page used by browser tests
    if (p === '/pay') {
      const pay = payments.get(url.searchParams.get('pidx'));
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!doctype html><title>Mock Khalti</title><h1>Mock Khalti payment</h1><p id="amt">Rs. ${pay ? pay.amount / 100 : '?'}</p>
        <a id="pay" href="/__complete?pidx=${url.searchParams.get('pidx')}&outcome=Completed">Pay with Khalti</a> |
        <a id="cancel" href="/__complete?pidx=${url.searchParams.get('pidx')}&outcome=User%20canceled">Cancel</a>`);
    }
    if (p === '/__complete') {
      const pidx = url.searchParams.get('pidx'), pay = payments.get(pidx), outcome = url.searchParams.get('outcome');
      if (!pay) { res.writeHead(404); return res.end('unknown'); }
      pay.status = outcome;
      if (outcome === 'Completed') pay.txn = 'TXN' + crypto.randomBytes(4).toString('hex').toUpperCase();
      const q = new URLSearchParams({ pidx, status: outcome, transaction_id: outcome === 'Completed' ? pay.txn : '', tidx: outcome === 'Completed' ? pay.txn : '', amount: String(pay.amount), total_amount: String(pay.amount), mobile: outcome === 'Completed' ? '9800000000' : '', purchase_order_id: pay.order, purchase_order_name: pay.name });
      res.writeHead(302, { Location: `${pay.returnUrl}?${q}` });
      return res.end();
    }

    // ---- the documented API
    if (req.method === 'POST' && (p === '/api/v2/epayment/initiate/' || p === '/api/v2/epayment/lookup/')) {
      if (req.headers.authorization !== `Key ${state.key}`) return json(res, 401, { detail: 'Invalid token.', status_code: 401 });
      const body = await readBody(req);
      if (p.endsWith('initiate/')) {
        if (state.failInitiate) return json(res, 500, { detail: 'Internal error' });
        const errors = {};
        for (const f of ['return_url', 'website_url']) { if (!body[f]) errors[f] = ['This field may not be blank.']; else if (!validUrl(body[f])) errors[f] = ['Enter a valid URL.']; }
        if (!Number.isInteger(body.amount)) errors.amount = ['A valid integer is required.'];
        else if (body.amount < 1000) errors.amount = ['Amount should be greater than Rs. 10, that is 1000 paisa.'];
        for (const f of ['purchase_order_id', 'purchase_order_name']) if (!body[f]) errors[f] = ['This field may not be blank.'];
        if (Array.isArray(body.amount_breakdown) && body.amount_breakdown.reduce((n, x) => n + x.amount, 0) !== body.amount) errors.amount_breakdown = ['Amount Breakdown mismatch.'];
        if (Object.keys(errors).length) return json(res, 400, { ...errors, error_key: 'validation_error' });
        const pidx = crypto.randomBytes(11).toString('base64url');
        payments.set(pidx, { amount: body.amount, status: 'Initiated', order: body.purchase_order_id, name: body.purchase_order_name, returnUrl: body.return_url });
        initiates.push({ pidx, ...body });
        const base = `http://127.0.0.1:${server.address().port}`;
        return json(res, 200, { pidx, payment_url: `${base}/pay?pidx=${pidx}`, expires_at: new Date(Date.now() + 1800000).toISOString(), expires_in: 1800 });
      }
      state.lookupCalls++;
      if (state.failLookups) return json(res, 503, { detail: 'Service unavailable' });
      const pay = payments.get(body.pidx);
      if (!pay) return json(res, 404, { detail: 'Not found.', error_key: 'validation_error' });
      const http400 = pay.status === 'Expired' || pay.status === 'User canceled';
      return json(res, http400 ? 400 : 200, { pidx: body.pidx, total_amount: pay.reported !== undefined ? pay.reported : pay.amount, status: pay.status, transaction_id: pay.status === 'Completed' ? pay.txn : null, fee: 0, refunded: pay.status === 'Refunded' });
    }
    json(res, 404, { detail: 'Not found.' });
  });

  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    const p = server.address().port;
    resolve({ port: p, base: `http://127.0.0.1:${p}`, apiBase: `http://127.0.0.1:${p}/api/v2`, key: state.key, state, close: () => new Promise((r) => server.close(r)) });
  }));
}

if (require.main === module) startMock({ port: Number(process.argv[2]) || 0 }).then((m) => console.log(JSON.stringify({ port: m.port, key: m.key })));
module.exports = { startMock };
