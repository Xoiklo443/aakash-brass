'use strict';
// Resets (or creates) the admin login:  npm run reset-admin -- "new-password-here"
const { db } = require('../src/db');
const auth = require('../src/auth');
const password = process.argv[2];
if (!password || password.length < 10) { console.error('Usage: npm run reset-admin -- "<new password, 10+ characters>"'); process.exit(1); }
const username = (process.env.ADMIN_USERNAME || 'admin').toLowerCase();
const hash = auth.hashPassword(password);
const row = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (row) {
  db.prepare('UPDATE users SET password_hash = ?, totp_secret = NULL, totp_pending = NULL, totp_enabled = 0, totp_last_step = 0 WHERE id = ?').run(hash, row.id);
  db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(row.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
}
else db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)').run(username, hash, Date.now());
console.log(`Password updated for "${username}". Two-step login was switched off; set it up again in Admin → Settings → Two-step login.`);
