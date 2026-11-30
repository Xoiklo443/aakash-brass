'use strict';
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const cfg = require('./config');

fs.mkdirSync(cfg.DATA_DIR, { recursive: true });
fs.mkdirSync(cfg.UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(cfg.DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL DEFAULT 0,
  category_id INTEGER REFERENCES categories(id),
  quantity INTEGER NOT NULL DEFAULT 0,
  featured INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  client_key TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  file TEXT NOT NULL,
  thumb TEXT,
  bytes INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  token TEXT NOT NULL,
  client_key TEXT UNIQUE,
  status TEXT NOT NULL,
  fulfilment TEXT NOT NULL CHECK (fulfilment IN ('delivery','pickup')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('khalti','store')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  landmark TEXT NOT NULL DEFAULT '',
  map_link TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  note TEXT NOT NULL DEFAULT '',
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  stock_held INTEGER NOT NULL DEFAULT 0,
  reserve_until INTEGER NOT NULL DEFAULT 0,
  flag TEXT NOT NULL DEFAULT '',
  admin_note TEXT NOT NULL DEFAULT '',
  accepted_pidx TEXT,
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER,
  slug TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  image TEXT
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  pidx TEXT UNIQUE NOT NULL,
  amount_paisa INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Initiated',
  transaction_id TEXT,
  fee INTEGER,
  payment_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders(phone, status);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_products_status ON products(status, category_id);
CREATE INDEX IF NOT EXISTS idx_images_product ON images(product_id, position);
`);

// ---- Seed categories (first run only). Slugs are what public URLs use. ----------
const SEED_CATEGORIES = [
  ['copperware', 'Copperware', 'Copper bottles, jugs and drinkware crafted for everyday wellness and gifting.'],
  ['murti', 'Murti & Statues', 'Hand-finished brass deity murti and sacred statues for temples and homes.'],
  ['brass-essentials', 'Brass Essentials', 'Pooja thali, lamps, bells and everyday brass utility pieces.'],
  ['pure-brass', 'Pure Brass', 'Solid brass heirloom pieces made to last for generations.'],
  ['wall-decor', 'Wall Decor', 'Statement brass wall pieces and plaques for homes, hotels and offices.'],
  ['souvenir', 'Souvenirs', 'Nepali metal-craft souvenirs and corporate gifts.'],
];
if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0) {
  const ins = db.prepare('INSERT INTO categories (slug, name, description, sort_order) VALUES (?,?,?,?)');
  SEED_CATEGORIES.forEach(([slug, name, desc], i) => ins.run(slug, name, desc, i + 1));
}
db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('catalog_version', '1')").run();

// ---- Helpers ----------------------------------------------------------------
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  }
}

function getSetting(key, fallback = '') {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

// Catalog version: bumped on every change that affects the public site.
// Page caches and browsers compare against it to avoid showing stale products.
let _version = Number(getSetting('catalog_version', '1'));
function catalogVersion() { return _version; }
function bumpCatalog() {
  _version += 1;
  setSetting('catalog_version', _version);
  return _version;
}

// ---- migrations for two-step login (safe to run on every start)
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('totp_secret')) db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT');
  if (!cols.includes('totp_pending')) db.exec('ALTER TABLE users ADD COLUMN totp_pending TEXT');
  if (!cols.includes('totp_enabled')) db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('totp_last_step')) db.exec('ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS recovery_codes (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at INTEGER
  ); CREATE INDEX IF NOT EXISTS idx_recovery_user ON recovery_codes(user_id);`);
}

module.exports = { db, tx, getSetting, setSetting, catalogVersion, bumpCatalog };
