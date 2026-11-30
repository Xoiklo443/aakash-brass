'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const { db } = require('./db');
const { AppError } = require('./util');
const totp = require('./totp');
const qr = require('./qr');
const clerk = require('./clerk');

const ISSUER = 'Aakash Brass';

const COOKIE = 'sab_session';

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch (_) {
    return false;
  }
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function isSecure(req) {
  return cfg.IS_PROD || req.headers['x-forwarded-proto'] === 'https';
}

function sessionCookie(req, token, maxAgeSec) {
  const attrs = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (isSecure(req)) attrs.push('Secure');
  return attrs.join('; ');
}

function createSession(req, res, userId, days = cfg.SESSION_DAYS) {
  const token = crypto.randomBytes(32).toString('base64url');
  const maxAge = Math.round(days * 86400);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)')
    .run(sha(token), userId, Date.now() + maxAge * 1000);
  res.setHeader('Set-Cookie', sessionCookie(req, token, maxAge));
}

function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const row = db.prepare(
    'SELECT u.id, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
  ).get(sha(token));
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
    return null;
  }
  return { id: row.id, username: row.username };
}

function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
}

function requireUser(req) {
  const user = currentUser(req);
  if (!user) throw new AppError(401, 'UNAUTHORIZED', 'Please sign in to continue.');
  return user;
}

// CSRF defence for state-changing requests: custom header + same-origin check.
function assertSameOrigin(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  if (req.headers['x-requested-with'] !== 'fetch') {
    throw new AppError(403, 'FORBIDDEN', 'Invalid request.');
  }
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === req.headers.host; } catch (_) { ok = false; }
    if (!ok) throw new AppError(403, 'FORBIDDEN', 'Cross-site request blocked.');
  }
}

// Simple in-memory login throttle: 10 failures / 15 minutes per IP.
const attempts = new Map();
function throttleCheck(ip) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (rec && rec.until > now) {
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many sign-in attempts. Please wait a few minutes and try again.');
  }
}
function throttleFail(ip) {
  const now = Date.now();
  const rec = attempts.get(ip) || { n: 0, first: now, until: 0 };
  if (now - rec.first > 15 * 60 * 1000) { rec.n = 0; rec.first = now; }
  rec.n += 1;
  if (rec.n >= 10) rec.until = now + 15 * 60 * 1000;
  attempts.set(ip, rec);
}
function throttleReset(ip) { attempts.delete(ip); }

// ---- two-step login ---------------------------------------------------------
// After the password is right but before the code is entered, the browser holds a short-lived ticket
// (kept in memory only). A ticket gives no access to anything by itself.
const tickets = new Map();
const TICKET_MS = 5 * 60 * 1000;
const twoFaFails = new Map(); // userId -> { n, until }   (limits code guessing even across new tickets)

function pruneTickets() { const now = Date.now(); for (const [k, v] of tickets) if (v.expires < now) tickets.delete(k); }
function twoFaLocked(userId) {
  const r = twoFaFails.get(userId);
  if (r && r.until > Date.now()) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Please wait 15 minutes and try again.');
}
function twoFaFail(userId) {
  const r = twoFaFails.get(userId) || { n: 0, until: 0 };
  r.n += 1;
  if (r.n >= 8) { r.until = Date.now() + 15 * 60 * 1000; r.n = 0; }
  twoFaFails.set(userId, r);
}

const normRecovery = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const recoveryHash = (c) => sha('recovery:' + normRecovery(c));

// True when `code` is a valid current authenticator code or an unused recovery code (which is then used up).
function checkSecondFactor(user, code) {
  const raw = String(code || '').trim();
  if (/^\d{3}\s?\d{3}$/.test(raw)) {
    const step = totp.verify(user.totp_secret, raw, user.totp_last_step);
    if (step === null) return false;
    // Atomic: a code can only be used once, even with two simultaneous requests.
    return db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?').run(step, user.id, step).changes === 1;
  }
  if (normRecovery(raw).length === 10) {
    return db.prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL').run(Date.now(), user.id, recoveryHash(raw)).changes === 1;
  }
  return false;
}

function login(req, res, username, password) {
  if (!clerk.info().localLogin) throw new AppError(403, 'USE_CLERK', 'Password sign-in is switched off. Please sign in with your account instead.');
  const ip = req.socket.remoteAddress || 'unknown';
  throttleCheck(ip);
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim().toLowerCase());
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    throttleFail(ip);
    throw new AppError(401, 'BAD_CREDENTIALS', 'Incorrect username or password.');
  }
  if (user.totp_enabled) {
    pruneTickets();
    const ticket = crypto.randomBytes(24).toString('base64url');
    tickets.set(sha(ticket), { userId: user.id, expires: Date.now() + TICKET_MS, fails: 0 });
    return { needs2fa: true, ticket };
  }
  throttleReset(ip);
  createSession(req, res, user.id);
  return { id: user.id, username: user.username };
}

function loginVerify(req, res, ticket, code) {
  const ip = req.socket.remoteAddress || 'unknown';
  throttleCheck(ip);
  const key = sha(String(ticket || ''));
  const t = tickets.get(key);
  if (!t || t.expires < Date.now()) { tickets.delete(key); throw new AppError(401, 'TWOFA_EXPIRED', 'That sign-in took too long. Please sign in again.'); }
  twoFaLocked(t.userId);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId);
  if (!user || !user.totp_enabled || !checkSecondFactor(user, code)) {
    throttleFail(ip); twoFaFail(t.userId);
    if (++t.fails >= 5) tickets.delete(key);
    throw new AppError(401, 'BAD_CODE', 'That code is not correct. Check the latest 6-digit code in your authenticator app.');
  }
  tickets.delete(key); throttleReset(ip); twoFaFails.delete(t.userId);
  createSession(req, res, user.id);
  return { id: user.id, username: user.username };
}

// ---- managing two-step login (signed-in admin) --------------------------------
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);

function securityStatus(userId) {
  const u = getUser(userId);
  const left = db.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').get(userId).n;
  return { enabled: !!u.totp_enabled, recoveryLeft: u.totp_enabled ? left : 0 };
}

function twoFaSetup(userId) {
  const u = getUser(userId);
  if (u.totp_enabled) throw new AppError(400, 'ALREADY_ON', 'Two-step login is already on.');
  const secret = totp.newSecret();
  db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(secret, userId);
  const uri = totp.otpauthUri(secret, u.username, ISSUER);
  return { secret, uri, qr: qr.svg(uri) };
}

function makeRecoveryCodes(userId) {
  db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
  const codes = [];
  const ins = db.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?,?)');
  for (let i = 0; i < 8; i++) { const c = totp.recoveryCode(); codes.push(c); ins.run(userId, recoveryHash(c)); }
  return codes;
}

function twoFaEnable(userId, code) {
  const u = getUser(userId);
  if (u.totp_enabled) throw new AppError(400, 'ALREADY_ON', 'Two-step login is already on.');
  if (!u.totp_pending) throw new AppError(400, 'NO_SETUP', 'Start the setup again to get a new QR code.');
  twoFaLocked(userId);
  const step = totp.verify(u.totp_pending, code, 0);
  if (step === null) { twoFaFail(userId); throw new AppError(400, 'BAD_CODE', 'That code is not correct. Make sure your phone’s clock is automatic, then try the newest code.'); }
  db.prepare('UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_enabled = 1, totp_last_step = ? WHERE id = ?').run(u.totp_pending, step, userId);
  return makeRecoveryCodes(userId);
}

function assertPasswordAndCode(userId, password, code) {
  const u = getUser(userId);
  twoFaLocked(userId);
  if (!verifyPassword(String(password || ''), u.password_hash)) { twoFaFail(userId); throw new AppError(400, 'BAD_CREDENTIALS', 'Your password is incorrect.'); }
  if (!checkSecondFactor(u, code)) { twoFaFail(userId); throw new AppError(400, 'BAD_CODE', 'That code is not correct.'); }
  return u;
}

function twoFaDisable(userId, password, code) {
  const u = getUser(userId);
  if (!u.totp_enabled) return;
  assertPasswordAndCode(userId, password, code);
  db.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled = 0, totp_last_step = 0 WHERE id = ?').run(userId);
  db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(userId);
}

function twoFaNewRecoveryCodes(userId, password, code) {
  const u = getUser(userId);
  if (!u.totp_enabled) throw new AppError(400, 'NOT_ON', 'Turn on two-step login first.');
  assertPasswordAndCode(userId, password, code);
  return makeRecoveryCodes(userId);
}

// ---- sign-in with Clerk ---------------------------------------------------------
// Clerk proves who the person is; we then start our own normal session (so everything else is unchanged).
// Clerk sessions last 1 day, so removing someone from CLERK_ADMIN_EMAILS locks them out within a day (immediately after a restart).
async function loginWithClerk(req, res, token, origins) {
  if (!clerk.enabled) throw new AppError(404, 'NOT_FOUND', 'Not found.');
  const ip = req.socket.remoteAddress || 'unknown';
  throttleCheck(ip);
  let who;
  try { who = await clerk.authenticate(token, origins); }
  catch (e) {
    if (!(e instanceof clerk.ClerkError)) throw e;
    if (e.status < 500) { throttleFail(ip); console.warn(`[clerk] sign-in refused (${e.code}) from ${ip}`); }
    else console.warn(`[clerk] ${e.code}: ${e.message}`);
    throw new AppError(e.status, e.code, e.message);
  }
  throttleReset(ip);
  let user = db.prepare('SELECT * FROM users WHERE username = ?').get(who.email);
  if (!user) {
    // Unusable password hash: this account can only ever sign in through Clerk.
    db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)').run(who.email, 'clerk$' + crypto.randomBytes(18).toString('base64'), Date.now());
    user = db.prepare('SELECT * FROM users WHERE username = ?').get(who.email);
  }
  createSession(req, res, user.id, 1);
  return { id: user.id, username: user.username };
}

// On start: with Clerk on, only people on the allow-list (and, if enabled, the local password admin) keep a session.
function pruneForClerk() {
  if (!clerk.enabled) return;
  const keep = new Set(cfg.CLERK_ADMIN_EMAILS);
  if (cfg.CLERK_ALLOW_PASSWORD_LOGIN) keep.add(cfg.ADMIN_USERNAME.toLowerCase());
  for (const u of db.prepare('SELECT id, username FROM users').all()) if (!keep.has(u.username)) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
}

function changePassword(userId, current, next) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!verifyPassword(String(current || ''), user.password_hash)) {
    throw new AppError(400, 'BAD_CREDENTIALS', 'Your current password is incorrect.');
  }
  if (String(next || '').length < 10) {
    throw new AppError(400, 'VALIDATION', 'New password must be at least 10 characters.');
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

// Creates the first admin account automatically. Uses ADMIN_PASSWORD if provided,
// otherwise generates one and prints it once to the server log.
function ensureAdmin() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0) return;
  const username = cfg.ADMIN_USERNAME.toLowerCase();
  let password = cfg.ADMIN_PASSWORD;
  let generated = false;
  if (!password) {
    password = crypto.randomBytes(9).toString('base64url');
    generated = true;
  }
  db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)')
    .run(username, hashPassword(password), Date.now());
  if (generated) {
    const file = path.join(cfg.DATA_DIR, 'FIRST_ADMIN_LOGIN.txt');
    fs.writeFileSync(file, `Admin login\nusername: ${username}\npassword: ${password}\n\nChange this password in Admin → Settings, then delete this file.\n`, { mode: 0o600 });
    console.log('\n==================== FIRST ADMIN LOGIN ====================');
    console.log(` username: ${username}`);
    console.log(` password: ${password}`);
    console.log(` (also saved to ${file} — change it in Admin → Settings)`);
    console.log('===========================================================\n');
  } else {
    console.log(`Admin account "${username}" created from ADMIN_PASSWORD.`);
  }
}

function purgeExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
}

module.exports = {
  hashPassword, verifyPassword, login, loginVerify, loginWithClerk, pruneForClerk, securityStatus, twoFaSetup, twoFaEnable, twoFaDisable, twoFaNewRecoveryCodes, destroySession, currentUser, requireUser,
  assertSameOrigin, changePassword, ensureAdmin, purgeExpiredSessions,
};
