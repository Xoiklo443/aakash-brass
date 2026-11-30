'use strict';
// A tiny stand-in for Clerk: serves a JWKS and the Backend API "get user" call, and signs tokens like Clerk does.
const http = require('http');
const crypto = require('crypto');

const b64u = (b) => Buffer.from(b).toString('base64url');
function keypair(kid) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
}

async function startMockClerk({ host = 'clerk.shop.example.test' } = {}) {
  const main = keypair('ins_main'), other = keypair('ins_other');
  const state = { users: {}, failApi: false, badSecret: false, calls: 0 };
  const server = http.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/jwks') return send(200, { keys: [main.jwk] });
    const m = /^\/v1\/users\/([^/?]+)/.exec(req.url);
    if (m) {
      state.calls++;
      if (state.failApi) return send(503, { errors: [{ message: 'down' }] });
      if (req.headers.authorization !== 'Bearer sk_test_mocksecretkey1234567890' || state.badSecret) return send(401, { errors: [{ message: 'Invalid authentication' }] });
      const u = state.users[decodeURIComponent(m[1])];
      return u ? send(200, u) : send(404, { errors: [{ message: 'not found' }] });
    }
    send(404, {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const now = () => Math.floor(Date.now() / 1000);

  function token(over = {}, { key = main, alg = 'RS256', kid = key.kid } = {}) {
    const header = { alg, typ: 'JWT', kid };
    const claims = { azp: 'http://127.0.0.1', exp: now() + 60, iat: now(), nbf: now() - 5, iss: `https://${host}`, sub: 'user_owner', sid: 'sess_1', v: 2, ...over };
    for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
    const body = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
    if (alg === 'none') return body + '.';
    const sig = alg === 'HS256' ? crypto.createHmac('sha256', 'whatever').update(body).digest() : crypto.sign('sha256', Buffer.from(body), key.privateKey);
    return `${body}.${b64u(sig)}`;
  }
  const user = (id, email, { verified = true, banned = false, locked = false } = {}) => {
    state.users[id] = { id, banned, locked, primary_email_address_id: 'idn_1', email_addresses: [{ id: 'idn_1', email_address: email, verification: { status: verified ? 'verified' : 'unverified' } }] };
  };
  return {
    host, state, token, user, other, main,
    publishableKey: 'pk_test_' + Buffer.from(host + '$').toString('base64'),
    secretKey: 'sk_test_mocksecretkey1234567890',
    jwksUrl: `http://127.0.0.1:${port}/jwks`, apiUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((r) => server.close(r)),
  };
}
module.exports = { startMockClerk };
