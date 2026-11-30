'use strict';
// Time-based one-time passwords (RFC 6238) — works with Google Authenticator, Microsoft Authenticator, Authy, 1Password…
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(str) {
  let bits = 0, value = 0; const out = [];
  for (const ch of String(str).toUpperCase().replace(/=+$/, '')) {
    const i = ALPHABET.indexOf(ch); if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

const newSecret = () => base32(crypto.randomBytes(20));

function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(buf).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1000000).padStart(6, '0');
}

const STEP = 30;
const stepNow = (now = Date.now()) => Math.floor(now / 1000 / STEP);

// Returns the matching time-step (so the caller can refuse to accept it twice), or null.
// Accepts the previous, current and next 30-second window to tolerate small clock drift.
function verify(secret, code, lastStep = 0, now = Date.now()) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = stepNow(now);
  let found = null;
  for (let s = cur - 1; s <= cur + 1; s++) {
    const expected = Buffer.from(hotp(secret, s));
    if (crypto.timingSafeEqual(expected, Buffer.from(c)) && s > lastStep) found = found === null || s > found ? s : found;
  }
  return found;
}

function otpauthUri(secret, account, issuer) {
  const label = encodeURIComponent(issuer) + ':' + encodeURIComponent(account);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters
function recoveryCode() {
  const b = crypto.randomBytes(10); let s = '';
  for (let i = 0; i < 10; i++) { s += CODE_CHARS[b[i] % CODE_CHARS.length]; if (i === 4) s += '-'; }
  return s;
}

module.exports = { newSecret, verify, hotp, stepNow, otpauthUri, recoveryCode, base32, unbase32 };
