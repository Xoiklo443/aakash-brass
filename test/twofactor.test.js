'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const { startServer, makeClient, ROOT } = require('./helpers');
const totp = require('../src/totp');

let S, admin, secret, recovery;
const PW = 'test-password-123';
const cur = () => totp.stepNow();
const code = (step) => totp.hotp(secret, step);
const loginBody = (password = PW) => ({ username: 'admin', password });
const fresh = () => makeClient(S.base);

before(async () => { S = await startServer(); admin = S.client; await admin.login(); });
after(async () => { await S.stop(); });

test('TOTP matches the RFC 6238 test vector and rejects replay', () => {
  const rfc = totp.base32(Buffer.from('12345678901234567890'));
  assert.equal(totp.hotp(rfc, 1), '287082');           // RFC 4226 value for counter 1
  assert.equal(totp.hotp(rfc, Math.floor(59 / 30)), '287082'); // RFC 6238, T=59s (6 digits)
  assert.equal(totp.verify(rfc, '287082', 0, 59000), 1);
  assert.equal(totp.verify(rfc, '287082', 1, 59000), null, 'same step cannot be used twice');
  assert.equal(totp.verify(rfc, '000000', 0, 59000), null);
  assert.equal(totp.verify(rfc, 'abcdef', 0, 59000), null);
});

test('setup returns a secret, an authenticator link and a QR image; nothing is on yet', async () => {
  assert.equal((await admin.api('GET', '/api/admin/security')).data.enabled, false);
  const r = await admin.api('POST', '/api/admin/2fa/setup', {});
  assert.equal(r.status, 200, r.text);
  secret = r.data.secret;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.match(r.data.uri, /^otpauth:\/\/totp\/.+secret=[A-Z2-7]{32}/);
  assert.match(r.data.qr, /^<svg [^>]*viewBox/);
  // still no second step required
  assert.equal((await fresh().api('POST', '/api/admin/login', loginBody())).data.needs2fa, undefined);
});

test('a wrong code does not turn it on; a right code does and gives 8 recovery codes', async () => {
  const bad = await admin.api('POST', '/api/admin/2fa/enable', { code: '000000' });
  assert.equal(bad.status, 400);
  assert.equal((await admin.api('GET', '/api/admin/security')).data.enabled, false);
  const ok = await admin.api('POST', '/api/admin/2fa/enable', { code: code(cur() - 1) });
  assert.equal(ok.status, 200, ok.text);
  recovery = ok.data.recoveryCodes;
  assert.equal(recovery.length, 8);
  assert.ok(recovery.every((c) => /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/.test(c)));
  assert.equal(new Set(recovery).size, 8);
  const st = (await admin.api('GET', '/api/admin/security')).data;
  assert.deepEqual([st.enabled, st.recoveryLeft], [true, 8]);
});

test('with it on, the password alone gives no access', async () => {
  const c = fresh();
  const r = await c.api('POST', '/api/admin/login', loginBody());
  assert.equal(r.status, 200);
  assert.equal(r.data.needs2fa, true);
  assert.ok(r.data.ticket);
  assert.equal(r.data.user, undefined);
  assert.equal(r.headers.get('set-cookie'), null, 'no session cookie yet');
  assert.equal((await c.api('GET', '/api/admin/stats')).status, 401);
  assert.equal((await c.api('GET', '/api/admin/me')).data.user, null);
  // wrong password never reaches the second step
  assert.equal((await fresh().api('POST', '/api/admin/login', loginBody('nope-nope-nope'))).status, 401);
});

test('code check: wrong code, forged ticket, replayed code, then success', async () => {
  const c = fresh();
  const { ticket } = (await c.api('POST', '/api/admin/login', loginBody())).data;
  const wrong = await c.api('POST', '/api/admin/login/verify', { ticket, code: '123456' });
  assert.equal(wrong.status, 401); assert.equal(wrong.data.code, 'BAD_CODE');
  const forged = await c.api('POST', '/api/admin/login/verify', { ticket: 'x'.repeat(32), code: code(cur()) });
  assert.equal(forged.status, 401); assert.equal(forged.data.code, 'TWOFA_EXPIRED');
  const replay = await c.api('POST', '/api/admin/login/verify', { ticket, code: code(cur() - 1) });
  assert.equal(replay.status, 401, 'the code used to turn it on cannot be used again');
  const ok = await c.api('POST', '/api/admin/login/verify', { ticket, code: code(cur()) });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.data.user.username, 'admin');
  assert.equal((await c.api('GET', '/api/admin/stats')).status, 200);
  const again = await fresh().api('POST', '/api/admin/login/verify', { ticket, code: code(cur() + 1) });
  assert.equal(again.status, 401, 'a ticket works only once');
});

test('a ticket dies after 5 wrong codes', async () => {
  const c = fresh();
  const { ticket } = (await c.api('POST', '/api/admin/login', loginBody())).data;
  for (let i = 0; i < 5; i++) assert.equal((await c.api('POST', '/api/admin/login/verify', { ticket, code: '111111' })).status, 401);
  const r = await c.api('POST', '/api/admin/login/verify', { ticket, code: code(cur() + 1) });
  assert.equal(r.status, 401); assert.equal(r.data.code, 'TWOFA_EXPIRED');
});

test('recovery codes sign in exactly once', async () => {
  const c = fresh();
  const { ticket } = (await c.api('POST', '/api/admin/login', loginBody())).data;
  const lower = recovery[0].toLowerCase().replace('-', ' ');
  assert.equal((await c.api('POST', '/api/admin/login/verify', { ticket, code: lower })).status, 200, 'case and separator do not matter');
  const c2 = fresh();
  const t2 = (await c2.api('POST', '/api/admin/login', loginBody())).data.ticket;
  assert.equal((await c2.api('POST', '/api/admin/login/verify', { ticket: t2, code: recovery[0] })).status, 401, 'used code is dead');
  assert.equal((await c2.api('POST', '/api/admin/login/verify', { ticket: t2, code: recovery[1] })).status, 200);
  assert.equal((await admin.api('GET', '/api/admin/security')).data.recoveryLeft, 6);
});

test('turning off and making new codes need password + a valid code', async () => {
  const noPw = await admin.api('POST', '/api/admin/2fa/disable', { password: 'wrong-wrong-1', code: recovery[2] });
  assert.equal(noPw.status, 400);
  const noCode = await admin.api('POST', '/api/admin/2fa/disable', { password: PW, code: '000000' });
  assert.equal(noCode.status, 400);
  assert.equal((await admin.api('GET', '/api/admin/security')).data.enabled, true);
  const fresh8 = await admin.api('POST', '/api/admin/2fa/recovery-codes', { password: PW, code: recovery[2] });
  assert.equal(fresh8.status, 200);
  const nr = fresh8.data.recoveryCodes;
  assert.equal(nr.length, 8);
  assert.equal((await fresh().api('POST', '/api/admin/login/verify', { ticket: (await fresh().api('POST', '/api/admin/login', loginBody())).data.ticket, code: recovery[3] })).status, 401, 'old codes were replaced');
  const off = await admin.api('POST', '/api/admin/2fa/disable', { password: PW, code: nr[0] });
  assert.equal(off.status, 200, off.text);
  assert.equal((await admin.api('GET', '/api/admin/security')).data.enabled, false);
  const r = await fresh().api('POST', '/api/admin/login', loginBody());
  assert.equal(r.data.needs2fa, undefined);
  assert.equal(r.data.user.username, 'admin');
});

test('2FA routes need an admin session', async () => {
  const g = fresh();
  for (const [m, u] of [['GET', '/api/admin/security'], ['POST', '/api/admin/2fa/setup'], ['POST', '/api/admin/2fa/enable'], ['POST', '/api/admin/2fa/disable'], ['POST', '/api/admin/2fa/recovery-codes']]) {
    assert.equal((await g.api(m, u, m === 'GET' ? undefined : {})).status, 401, `${m} ${u}`);
  }
});

test('repeated wrong codes lock the code check for a while, and reset-admin switches 2FA off', async () => {
  const s2 = await startServer();
  try {
    const a = s2.client; await a.login();
    const st = (await a.api('POST', '/api/admin/2fa/setup', {})).data;
    secret = st.secret;
    assert.equal((await a.api('POST', '/api/admin/2fa/enable', { code: code(cur() - 1) })).status, 200);
    let last;
    for (let i = 0; i < 9; i++) {
      const c = makeClient(s2.base);
      const t = (await c.api('POST', '/api/admin/login', loginBody())).data.ticket;
      last = await c.api('POST', '/api/admin/login/verify', { ticket: t, code: '222222' });
      if (last.status === 429) break;
    }
    assert.equal(last.status, 429, 'locked out');
    // even the right code is refused while locked
    const c = makeClient(s2.base);
    const t = (await c.api('POST', '/api/admin/login', loginBody())).data;
    if (t.ticket) assert.equal((await c.api('POST', '/api/admin/login/verify', { ticket: t.ticket, code: code(cur() + 1) })).status, 429);
    // lock-out recovery: the command-line reset turns 2FA off
    const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/reset-admin.js', 'a-brand-new-password-1'], { cwd: ROOT, env: { ...process.env, DATA_DIR: s2.dir }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const after = await makeClient(s2.base).api('POST', '/api/admin/login', loginBody('a-brand-new-password-1'));
    assert.equal(after.status, 200); assert.equal(after.data.needs2fa, undefined); assert.ok(after.data.user);
  } finally { await s2.stop(); }
});
