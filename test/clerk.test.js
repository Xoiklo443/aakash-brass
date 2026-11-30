'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, makeClient } = require('./helpers');
const { startMockClerk } = require('./mock-clerk');
const clerk = require('../src/clerk');

let S, M, port;
const fresh = () => makeClient(S.base);
const exchange = (c, token) => c.api('POST', '/api/admin/login/clerk', { token });
// a successful sign-in; resets the IP failure counter so tests do not interfere
async function good() { const c = fresh(); const r = await exchange(c, M.token({ azp: S.base })); assert.equal(r.status, 200, r.text); return c; }

before(async () => {
  M = await startMockClerk();
  M.user('user_owner', 'Owner@Example.com');
  S = await startServer({ CLERK_PUBLISHABLE_KEY: M.publishableKey, CLERK_SECRET_KEY: M.secretKey, CLERK_ADMIN_EMAILS: 'owner@example.com, helper@example.com', CLERK_JWKS_URL: M.jwksUrl, CLERK_API_URL: M.apiUrl });
  port = S.base.split(':').pop();
});
after(async () => { await S.stop(); await M.close(); });

test('publishable key decodes to the Frontend API host', () => {
  assert.equal(clerk.frontendHost(M.publishableKey), 'clerk.shop.example.test');
  assert.equal(clerk.frontendHost('pk_live_' + Buffer.from('clerk.mybrass.com$').toString('base64')), 'clerk.mybrass.com');
  assert.equal(clerk.frontendHost('pk_test_' + Buffer.from('evil.com/path$').toString('base64')), null);
  assert.equal(clerk.frontendHost('nonsense'), null);
  assert.equal(clerk.frontendHost(''), null);
});

test('auth-config tells the page to use Clerk and never exposes the secret key', async () => {
  const r = await fresh().api('GET', '/api/admin/auth-config');
  assert.equal(r.data.mode, 'clerk'); assert.equal(r.data.localLogin, false);
  assert.equal(r.data.frontendApi, 'https://clerk.shop.example.test');
  assert.equal(r.data.publishableKey, M.publishableKey);
  assert.ok(!r.text.includes('sk_test'));
});

test('password login is switched off while Clerk is on', async () => {
  const r = await fresh().api('POST', '/api/admin/login', { username: 'admin', password: 'test-password-123' });
  assert.equal(r.status, 403); assert.equal(r.data.code, 'USE_CLERK');
});

test('a valid Clerk token from an allowed email signs in (case-insensitive) with a 1-day session', async () => {
  const c = fresh();
  const r = await exchange(c, M.token({ azp: S.base }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.user.username, 'owner@example.com');
  assert.match(r.headers.get('set-cookie'), /Max-Age=86400/);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.equal((await c.api('GET', '/api/admin/stats')).status, 200);
  assert.equal((await c.api('GET', '/api/admin/me')).data.user.username, 'owner@example.com');
  assert.equal((await fresh().api('GET', '/api/admin/stats')).status, 401, 'other browsers still have no access');
});

test('forged tokens are refused: wrong key, none/HS256 algorithm, tampered claims, garbage', async () => {
  const cases = {
    'signed with someone else’s key': M.token({ azp: S.base }, { key: M.other, kid: 'ins_main' }),
    'unknown key id': M.token({ azp: S.base }, { key: M.other }),
    'alg none': M.token({ azp: S.base }, { alg: 'none' }),
    'alg HS256': M.token({ azp: S.base }, { alg: 'HS256' }),
    'not a token': 'hello',
    'empty': '',
  };
  const t = M.token({ azp: S.base }).split('.');
  cases['tampered claims'] = `${t[0]}.${Buffer.from(JSON.stringify({ sub: 'user_owner', exp: 9999999999, iss: 'https://clerk.shop.example.test', azp: S.base })).toString('base64url')}.${t[2]}`;
  for (const [name, token] of Object.entries(cases)) {
    const c = fresh();
    const r = await exchange(c, token);
    assert.equal(r.status, 401, name);
    assert.equal((await c.api('GET', '/api/admin/stats')).status, 401, name + ' gave no session');
  }
  await good();
});

test('expired, not-yet-valid, wrong issuer and wrong website tokens are refused', async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await exchange(fresh(), M.token({ azp: S.base, exp: now - 120 }))).data.code, 'EXPIRED');
  assert.equal((await exchange(fresh(), M.token({ azp: S.base, nbf: now + 600 }))).status, 401);
  assert.equal((await exchange(fresh(), M.token({ azp: S.base, iss: 'https://clerk.other-site.com' }))).status, 401);
  assert.equal((await exchange(fresh(), M.token({ azp: 'https://evil.example.com' }))).status, 401, 'token minted for another website');
  assert.equal((await exchange(fresh(), M.token({ azp: S.base, sub: undefined }))).status, 401);
  assert.equal((await exchange(fresh(), M.token({ azp: undefined }))).status, 200, 'azp is optional in Clerk tokens');
  await good();
});

test('only allow-listed, verified, active accounts get in', async () => {
  M.user('user_stranger', 'stranger@gmail.com');          // signed up on Clerk, but not on the list
  M.user('user_unver', 'owner@example.com', { verified: false });
  M.user('user_banned', 'helper@example.com', { banned: true });
  M.user('user_locked', 'helper@example.com', { locked: true });
  for (const sub of ['user_stranger', 'user_unver', 'user_banned', 'user_locked', 'user_unknown']) {
    const r = await exchange(fresh(), M.token({ azp: S.base, sub }));
    assert.ok([403, 502].includes(r.status), `${sub}: ${r.status}`);
    assert.notEqual(r.status, 200, sub);
  }
  assert.equal((await exchange(fresh(), M.token({ azp: S.base, sub: 'user_stranger' }))).data.code, 'NOT_ALLOWED');
  M.user('user_helper', 'helper@example.com');
  assert.equal((await exchange(fresh(), M.token({ azp: S.base, sub: 'user_helper' }))).status, 200, 'second allowed email works');
  await good();
});

test('Clerk outage or a refused secret key gives a clear error and no access', async () => {
  M.state.failApi = true;
  let r = await exchange(fresh(), M.token({ azp: S.base }));
  assert.equal(r.status, 502); assert.equal(r.data.code, 'CLERK_UNREACHABLE');
  M.state.failApi = false; M.state.badSecret = true;
  r = await exchange(fresh(), M.token({ azp: S.base }));
  assert.equal(r.status, 502); assert.equal(r.data.code, 'CLERK_CONFIG');
  M.state.badSecret = false;
  await good();
});

test('the admin page allows Clerk in its security policy; the public site does not', async () => {
  const admin = await fetch(S.base + '/admin');
  const csp = admin.headers.get('content-security-policy');
  assert.match(csp, /script-src [^;]*https:\/\/clerk\.shop\.example\.test/);
  assert.match(csp, /connect-src [^;]*https:\/\/clerk\.shop\.example\.test/);
  assert.match(csp, /img-src [^;]*https:\/\/img\.clerk\.com/);
  const pub = (await fetch(S.base + '/')).headers.get('content-security-policy');
  assert.doesNotMatch(pub, /clerk/);
  assert.match(pub, /script-src 'self'(;|$)/);
});

test('repeated bad tokens are rate-limited', async () => {
  let last;
  for (let i = 0; i < 14; i++) { last = await exchange(fresh(), 'garbage.token.value'); if (last.status === 429) break; }
  assert.equal(last.status, 429);
});

test('without Clerk keys the site keeps the normal login, and the Clerk route does not exist', async () => {
  const s2 = await startServer({ CLERK_PUBLISHABLE_KEY: M.publishableKey /* incomplete on purpose */ });
  try {
    assert.match(s2.log(), /Clerk is NOT active/);
    const cfgr = await makeClient(s2.base).api('GET', '/api/admin/auth-config');
    assert.equal(cfgr.data.mode, 'local'); assert.equal(cfgr.data.localLogin, true);
    assert.equal((await s2.client.login()).status, 200);
    assert.equal((await makeClient(s2.base).api('POST', '/api/admin/login/clerk', { token: M.token() })).status, 404);
  } finally { await s2.stop(); }
});

test('CLERK_ALLOW_PASSWORD_LOGIN keeps a break-glass password login', async () => {
  const s3 = await startServer({ CLERK_PUBLISHABLE_KEY: M.publishableKey, CLERK_SECRET_KEY: M.secretKey, CLERK_ADMIN_EMAILS: 'owner@example.com', CLERK_ALLOW_PASSWORD_LOGIN: 'true', CLERK_JWKS_URL: M.jwksUrl, CLERK_API_URL: M.apiUrl });
  try {
    assert.equal((await makeClient(s3.base).api('GET', '/api/admin/auth-config')).data.localLogin, true);
    assert.equal((await s3.client.login()).status, 200);
  } finally { await s3.stop(); }
});
