'use strict';
// Khalti ePayment (web checkout) client — https://docs.khalti.com/khalti-epayment/
//   Initiate: POST {base}/epayment/initiate/   Lookup: POST {base}/epayment/lookup/
//   Header:   Authorization: Key <secret>      Amounts are in paisa (min 1000 = Rs 10).
// Sandbox base: https://dev.khalti.com/api/v2   Live base: https://khalti.com/api/v2
const { getSetting } = require('./db');

class KhaltiError extends Error {
  constructor(message, { http = 0, body = null, network = false } = {}) {
    super(message);
    this.http = http; this.body = body; this.network = network;
  }
}

function settings() {
  const secret = (getSetting('khalti_secret', '') || process.env.KHALTI_SECRET_KEY || '').trim();
  const mode = (getSetting('khalti_mode', '') || process.env.KHALTI_ENV || 'sandbox') === 'live' ? 'live' : 'sandbox';
  const base = (process.env.KHALTI_BASE_URL || (mode === 'live' ? 'https://khalti.com/api/v2' : 'https://dev.khalti.com/api/v2')).replace(/\/+$/, '');
  const fromEnv = !getSetting('khalti_secret', '') && !!process.env.KHALTI_SECRET_KEY;
  return { secret, mode, base, fromEnv };
}
const isConfigured = () => !!settings().secret;

async function post(path, body) {
  const { secret, base } = settings();
  if (!secret) throw new KhaltiError('Khalti is not configured.');
  let res, text;
  try {
    res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Key ${secret}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    text = await res.text();
  } catch (e) {
    throw new KhaltiError('Could not reach Khalti.', { network: true });
  }
  let data = null;
  try { data = JSON.parse(text); } catch (_) { data = null; }
  return { http: res.status, body: data };
}

// Starts a payment. Returns { pidx, paymentUrl, expiresIn }.
async function initiate(payload) {
  const r = await post('/epayment/initiate/', payload);
  if (r.http === 401) throw new KhaltiError('Khalti rejected the secret key (401). Check Admin → Settings → Online payments.', r);
  if (r.http >= 200 && r.http < 300 && r.body && r.body.pidx && r.body.payment_url) {
    return { pidx: String(r.body.pidx), paymentUrl: String(r.body.payment_url), expiresIn: Number(r.body.expires_in) || 0 };
  }
  throw new KhaltiError(describe(r.body) || `Khalti returned HTTP ${r.http}.`, r);
}

// Looks up a payment. Khalti answers HTTP 400 for "Expired" / "User canceled" but still
// includes the status in the body, so the body is trusted over the HTTP code.
async function lookup(pidx) {
  const r = await post('/epayment/lookup/', { pidx });
  if (r.http === 401) throw new KhaltiError('Khalti rejected the secret key (401).', r);
  if (r.body && typeof r.body.status === 'string') {
    return { status: r.body.status, totalAmount: Number(r.body.total_amount), transactionId: r.body.transaction_id || null, fee: r.body.fee == null ? null : Number(r.body.fee), refunded: !!r.body.refunded };
  }
  throw new KhaltiError(describe(r.body) || `Khalti returned HTTP ${r.http}.`, r);
}

// Confirms the key works without creating a payment (an unknown pidx gets a "not found", a bad key gets 401).
async function checkKey() {
  try {
    const r = await post('/epayment/lookup/', { pidx: 'key-check-0000000000000' });
    if (r.http === 401) return { ok: false, message: 'Khalti rejected this key. Copy the secret key again from your Khalti merchant dashboard.' };
    return { ok: true, message: 'Khalti accepted the key.' };
  } catch (e) {
    return { ok: false, message: e.network ? 'Could not reach Khalti from this server.' : e.message };
  }
}

function describe(body) {
  if (!body || typeof body !== 'object') return '';
  const parts = [];
  for (const [k, v] of Object.entries(body)) {
    if (k === 'error_key' || k === 'status_code') continue;
    parts.push(Array.isArray(v) ? `${k}: ${v.join(' ')}` : typeof v === 'string' ? (k === 'detail' ? v : `${k}: ${v}`) : '');
  }
  return parts.filter(Boolean).join(' | ').slice(0, 300);
}

module.exports = { KhaltiError, settings, isConfigured, initiate, lookup, checkKey };
