'use strict';
// Sign-in with Clerk (https://clerk.com) without their server SDK.
// The browser signs in on Clerk's pages and gets a short-lived signed token (JWT). This module:
//   1. verifies the token's signature against Clerk's public keys (JWKS) and its time/origin claims,
//   2. asks Clerk's Backend API who the user is (verified primary email, not banned/locked),
//   3. only lets people in whose email is listed in CLERK_ADMIN_EMAILS.
// Passing Clerk's sign-in alone is NOT enough: anyone can create a Clerk account, so the allow-list is the real gate.
const crypto = require('crypto');
const cfg = require('./config');

class ClerkError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

// A publishable key is "pk_test_" / "pk_live_" + base64("<frontend-api-host>$").
function frontendHost(pk = cfg.CLERK_PUBLISHABLE_KEY) {
  const m = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(pk || '');
  if (!m) return null;
  try {
    const d = Buffer.from(m[1], 'base64').toString('utf8');
    if (!d.endsWith('$')) return null;
    const host = d.slice(0, -1);
    return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(host) ? host.toLowerCase() : null;
  } catch (_) { return null; }
}

const host = frontendHost();
const enabled = !!(host && /^sk_(?:test|live)_/.test(cfg.CLERK_SECRET_KEY) && cfg.CLERK_ADMIN_EMAILS.length);
if (cfg.CLERK_PUBLISHABLE_KEY && !enabled) {
  console.warn('[clerk] Clerk is NOT active. Set CLERK_PUBLISHABLE_KEY (pk_…), CLERK_SECRET_KEY (sk_…) and CLERK_ADMIN_EMAILS together. Using the normal password login.');
}

const info = () => ({
  mode: enabled ? 'clerk' : 'local',
  localLogin: !enabled || cfg.CLERK_ALLOW_PASSWORD_LOGIN,
  ...(enabled ? { publishableKey: cfg.CLERK_PUBLISHABLE_KEY, frontendApi: `https://${host}` } : {}),
});

// Extra Content-Security-Policy sources the admin page needs to show Clerk's sign-in box (https://clerk.com/docs/guides/secure/best-practices/csp-headers).
function cspExtras() {
  if (!enabled) return null;
  return {
    script: [`https://${host}`, 'https://challenges.cloudflare.com', 'https://*.protect.clerk.com'],
    connect: [`https://${host}`, 'https://*.protect.clerk.com:*'],
    img: ['https://img.clerk.com'],
    frame: ['https://challenges.cloudflare.com', 'https://*.protect.clerk.com'],
  };
}

// ---- public keys (JWKS), cached; refetched at most once a minute when an unknown key id shows up
let keys = new Map(), fetchedAt = 0;
async function fetchJson(url, headers) {
  let res;
  try { res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(8000) }); }
  catch (_) { throw new ClerkError(502, 'CLERK_UNREACHABLE', 'Could not reach the sign-in service. Please try again in a moment.'); }
  let data = null;
  try { data = await res.json(); } catch (_) { /* handled below */ }
  return { status: res.status, data };
}
async function getKey(kid) {
  if (keys.has(kid)) return keys.get(kid);
  if (Date.now() - fetchedAt > 60 * 1000) {
    const url = cfg.CLERK_JWKS_URL || `https://${host}/.well-known/jwks.json`;
    const { status, data } = await fetchJson(url);
    if (status !== 200 || !data || !Array.isArray(data.keys)) throw new ClerkError(502, 'CLERK_UNREACHABLE', 'Could not load the sign-in keys. Please try again in a moment.');
    const next = new Map();
    for (const jwk of data.keys) { try { if (jwk.kid && jwk.kty === 'RSA') next.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' })); } catch (_) { /* skip bad key */ } }
    keys = next; fetchedAt = Date.now();
  }
  return keys.get(kid) || null;
}

const b64 = (s) => Buffer.from(String(s), 'base64url');
const bad = (why) => new ClerkError(401, 'BAD_TOKEN', 'Your sign-in could not be verified. Please try again.' + (cfg.IS_PROD ? '' : ` (${why})`));

// Verifies signature + claims. `origins` = websites allowed to have requested the token (the "azp" claim).
async function verifyToken(token, origins, now = Date.now()) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts.some((p) => !p) || token.length > 8192) throw bad('malformed token');
  let header, claims;
  try { header = JSON.parse(b64(parts[0]).toString()); claims = JSON.parse(b64(parts[1]).toString()); } catch (_) { throw bad('unreadable token'); }
  if (header.alg !== 'RS256' || !header.kid) throw bad('unexpected algorithm');
  const key = await getKey(header.kid);
  if (!key) throw bad('unknown signing key');
  if (!crypto.verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), key, b64(parts[2]))) throw bad('bad signature');
  const t = Math.floor(now / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + 5 < t) throw new ClerkError(401, 'EXPIRED', 'Your sign-in expired. Please try again.');
  if (typeof claims.nbf === 'number' && claims.nbf - 10 > t) throw bad('token not valid yet');
  if (String(claims.iss || '').replace(/\/+$/, '') !== `https://${host}`) throw bad('wrong issuer');
  if (!claims.sub || typeof claims.sub !== 'string') throw bad('no user');
  if (claims.azp && !origins.includes(String(claims.azp).replace(/\/+$/, ''))) throw bad('wrong website');
  return claims;
}

// Full check used at sign-in. Returns { email, sub }.
async function authenticate(token, origins) {
  const claims = await verifyToken(token, origins);
  const { status, data: u } = await fetchJson(`${cfg.CLERK_API_URL}/users/${encodeURIComponent(claims.sub)}`, { Authorization: `Bearer ${cfg.CLERK_SECRET_KEY}` });
  if (status === 401 || status === 403) throw new ClerkError(502, 'CLERK_CONFIG', 'The site’s Clerk secret key was refused by Clerk. Ask the site owner to check CLERK_SECRET_KEY.');
  if (status !== 200 || !u) throw new ClerkError(502, 'CLERK_UNREACHABLE', 'Could not check your account with the sign-in service. Please try again.');
  const denied = new ClerkError(403, 'NOT_ALLOWED', 'This account is not allowed to manage this website.');
  if (u.banned || u.locked) throw denied;
  const primary = (u.email_addresses || []).find((e) => e.id === u.primary_email_address_id);
  const email = primary && String(primary.email_address || '').toLowerCase();
  if (!email || !primary.verification || primary.verification.status !== 'verified') throw denied;
  if (!cfg.CLERK_ADMIN_EMAILS.includes(email)) throw denied;
  return { email, sub: claims.sub };
}

module.exports = { enabled, info, cspExtras, authenticate, verifyToken, frontendHost, ClerkError };
