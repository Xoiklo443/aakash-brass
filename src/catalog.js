'use strict';
const fs = require('fs');
const cfg = require('./config');
const { db, tx, bumpCatalog, getSetting, setSetting } = require('./db');
const { AppError, slugify } = require('./util');
const storage = require('./storage');

const NEW_DAYS = 21;
const LOW_STOCK = 3;
const MAX_IMAGES = 12;

// ---------------------------------------------------------------------------
// Shaping
// ---------------------------------------------------------------------------
function availability(qty) {
  if (qty <= 0) return { key: 'out', label: 'Out of stock' };
  if (qty <= LOW_STOCK) return { key: 'low', label: `Only ${qty} left` };
  return { key: 'in', label: 'In stock' };
}

function loadImages(productIds) {
  const map = new Map();
  if (!productIds.length) return map;
  const rows = db.prepare(
    `SELECT * FROM images WHERE product_id IN (${productIds.map(() => '?').join(',')}) ORDER BY position, created_at`
  ).all(...productIds);
  for (const r of rows) {
    if (!map.has(r.product_id)) map.set(r.product_id, []);
    map.get(r.product_id).push({
      id: r.id,
      url: `/uploads/${r.file}`,
      thumb: `/uploads/${r.thumb || r.file}`,
    });
  }
  return map;
}

function shape(rows) {
  const images = loadImages(rows.map((r) => r.id));
  const now = Date.now();
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    price: r.price,
    quantity: r.quantity,
    availability: availability(r.quantity),
    featured: !!r.featured,
    status: r.status,
    isNew: !!r.published_at && now - r.published_at < NEW_DAYS * 86400000,
    categoryId: r.category_id,
    category: r.cslug ? { slug: r.cslug, name: r.cname } : null,
    images: images.get(r.id) || [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    publishedAt: r.published_at,
  }));
}

const BASE_SELECT = `
  SELECT p.*, c.slug AS cslug, c.name AS cname
  FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

// ---------------------------------------------------------------------------
// Public queries
// ---------------------------------------------------------------------------
function categoriesWithCounts() {
  return db.prepare(`
    SELECT c.id, c.slug, c.name, c.description, c.sort_order,
      (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.status = 'published') AS count
    FROM categories c ORDER BY c.sort_order, c.name`).all();
}

function getCategory(slug) {
  return db.prepare('SELECT * FROM categories WHERE slug = ?').get(String(slug || ''));
}

function escapeLike(s) { return s.replace(/[\\%_]/g, '\\$&'); }

const SORTS = {
  newest: 'p.published_at DESC, p.id DESC',
  'price-asc': 'p.price ASC, p.id DESC',
  'price-desc': 'p.price DESC, p.id DESC',
  name: 'p.name COLLATE NOCASE ASC',
};

function listProducts(opts = {}) {
  const pageSize = opts.pageSize || cfg.PAGE_SIZE;
  const page = Math.max(1, parseInt(opts.page, 10) || 1);
  const sort = opts.sort && (SORTS[opts.sort] || opts.sort === 'recommended') ? opts.sort : 'recommended';
  const where = ["p.status = 'published'"];
  const params = [];

  if (opts.category) { where.push('c.slug = ?'); params.push(opts.category); }
  if (opts.avail === 'in') where.push('p.quantity > 0');
  if (opts.featured) where.push('p.featured = 1');
  const terms = String(opts.q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  for (const t of terms) {
    const like = '%' + escapeLike(t) + '%';
    where.push("(lower(p.name) LIKE ? ESCAPE '\\' OR lower(p.description) LIKE ? ESCAPE '\\' OR lower(IFNULL(c.name,'')) LIKE ? ESCAPE '\\')");
    params.push(like, like, like);
  }
  const whereSql = where.join(' AND ');
  const from = 'FROM products p LEFT JOIN categories c ON c.id = p.category_id';
  const total = db.prepare(`SELECT COUNT(*) AS n ${from} WHERE ${whereSql}`).get(...params).n;

  let sql;
  if (sort === 'recommended') {
    // Featured first within each collection, then round-robin across collections
    // so the first page always shows a varied mix of categories.
    sql = `SELECT * FROM (
        SELECT p.*, c.slug AS cslug, c.name AS cname, c.sort_order AS csort,
          ROW_NUMBER() OVER (PARTITION BY p.category_id ORDER BY p.featured DESC, p.published_at DESC, p.id DESC) AS rn
        ${from} WHERE ${whereSql}
      ) ORDER BY rn ASC, featured DESC, csort ASC, published_at DESC LIMIT ? OFFSET ?`;
  } else {
    sql = `SELECT p.*, c.slug AS cslug, c.name AS cname ${from} WHERE ${whereSql}
           ORDER BY ${SORTS[sort]} LIMIT ? OFFSET ?`;
  }
  const rows = db.prepare(sql).all(...params, pageSize, (page - 1) * pageSize);
  return {
    items: shape(rows),
    total,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    hasMore: page * pageSize < total,
  };
}

function getPublishedBySlug(slug) {
  const row = db.prepare(`${BASE_SELECT} WHERE p.slug = ? AND p.status = 'published'`).get(String(slug || ''));
  return row ? shape([row])[0] : null;
}

function related(product, limit = 4) {
  if (!product.category) return [];
  const rows = db.prepare(
    `${BASE_SELECT} WHERE p.status = 'published' AND p.category_id = ? AND p.id != ?
     ORDER BY p.featured DESC, p.published_at DESC LIMIT ?`
  ).all(product.categoryId, product.id, limit);
  return shape(rows);
}

// Newest published product image per category, used as collection tile covers.
function categoryCovers() {
  const rows = db.prepare(`
    SELECT p.category_id AS cid, p.id AS pid FROM products p
    WHERE p.status = 'published' AND p.id = (
      SELECT p2.id FROM products p2 WHERE p2.category_id = p.category_id AND p2.status = 'published'
      ORDER BY p2.featured DESC, p2.published_at DESC LIMIT 1)`).all();
  const imgs = loadImages(rows.map((r) => r.pid));
  const out = new Map();
  for (const r of rows) { const l = imgs.get(r.pid); if (l && l[0]) out.set(r.cid, l[0]); }
  return out;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------
function toInt(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : NaN;
  if (typeof v === 'string' && v.trim() !== '' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Math.trunc(Number(v));
  return NaN;
}

function cleanInput(body, { requireName = true } = {}) {
  const errors = {};
  const out = {};
  const name = String(body.name ?? '').trim();
  if (requireName && name.length < 2) errors.name = 'Enter a product name (at least 2 characters).';
  if (name.length > 120) errors.name = 'Product name is too long (max 120 characters).';
  out.name = name;

  const description = String(body.description ?? '').trim();
  if (description.length > 5000) errors.description = 'Description is too long (max 5000 characters).';
  out.description = description;

  const price = body.price === undefined || body.price === '' ? 0 : toInt(body.price);
  if (!Number.isFinite(price) || price < 0 || price > 100000000) errors.price = 'Enter a valid price in NPR.';
  out.price = price;

  const qty = body.quantity === undefined || body.quantity === '' ? 0 : toInt(body.quantity);
  if (!Number.isFinite(qty) || qty < 0 || qty > 1000000) errors.quantity = 'Enter a valid quantity (0 or more).';
  out.quantity = qty;

  out.featured = body.featured ? 1 : 0;

  let categoryId = null;
  if (body.categoryId !== undefined && body.categoryId !== null && body.categoryId !== '') {
    categoryId = toInt(body.categoryId);
    if (!Number.isFinite(categoryId) || !db.prepare('SELECT 1 FROM categories WHERE id = ?').get(categoryId)) {
      errors.categoryId = 'Choose a valid category.';
      categoryId = null;
    }
  }
  out.categoryId = categoryId;

  if (Object.keys(errors).length) {
    throw new AppError(400, 'VALIDATION', Object.values(errors)[0], { fields: errors });
  }
  return out;
}

function assertPublishable(p) {
  const errors = {};
  if (!p.name || p.name.length < 2) errors.name = 'A product name is required to publish.';
  if (!p.description) errors.description = 'A description is required to publish.';
  if (!(p.price > 0)) errors.price = 'Enter a price greater than 0 to publish.';
  if (!p.category_id && !p.categoryId) errors.categoryId = 'Choose a category to publish.';
  const imgs = db.prepare('SELECT * FROM images WHERE product_id = ? ORDER BY position').all(p.id);
  if (imgs.length === 0) errors.images = 'Add at least one photograph to publish.';
  else if (imgs.some((i) => !fs.existsSync(storage.uploadPath(i.file)))) errors.images = 'An uploaded image file is missing. Please re-upload your photographs.';
  if (Object.keys(errors).length) {
    throw new AppError(400, 'VALIDATION', Object.values(errors)[0], { fields: errors });
  }
}

// ---------------------------------------------------------------------------
// Admin: products
// ---------------------------------------------------------------------------
function uniqueSlug(base, ignoreId = 0) {
  let slug = base, n = 1;
  while (db.prepare('SELECT 1 FROM products WHERE slug = ? AND id != ?').get(slug, ignoreId)) {
    n += 1;
    slug = `${base}-${n}`;
  }
  return slug;
}

function adminGet(id) {
  const row = db.prepare(`${BASE_SELECT} WHERE p.id = ?`).get(id);
  return row ? shape([row])[0] : null;
}

function adminList({ q = '', status = '', category = '' } = {}) {
  const where = ['1=1'], params = [];
  if (status === 'draft' || status === 'published') { where.push('p.status = ?'); params.push(status); }
  if (category) { where.push('c.slug = ?'); params.push(category); }
  if (q) { where.push("lower(p.name) LIKE ? ESCAPE '\\'"); params.push('%' + escapeLike(String(q).toLowerCase()) + '%'); }
  const rows = db.prepare(`${BASE_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.updated_at DESC LIMIT 500`).all(...params);
  return shape(rows);
}

// Attaches images (in order) to a product. Throws if an id is unknown or owned by another product.
function attachImages(productId, imageIds) {
  if (!Array.isArray(imageIds)) throw new AppError(400, 'VALIDATION', 'imageIds must be a list.');
  if (imageIds.length > MAX_IMAGES) throw new AppError(400, 'VALIDATION', `You can add up to ${MAX_IMAGES} photographs.`);
  const unique = [...new Set(imageIds.map(String))];
  const removed = [];
  for (const id of unique) {
    const r = db.prepare('SELECT product_id FROM images WHERE id = ?').get(id);
    if (!r) throw new AppError(409, 'IMAGE_MISSING', 'An uploaded image is no longer available. Please upload it again.');
    if (r.product_id !== null && r.product_id !== productId) throw new AppError(409, 'IMAGE_IN_USE', 'An image belongs to another product.');
  }
  const current = db.prepare('SELECT * FROM images WHERE product_id = ?').all(productId);
  for (const img of current) if (!unique.includes(img.id)) removed.push(img);
  const setPos = db.prepare('UPDATE images SET product_id = ?, position = ? WHERE id = ?');
  unique.forEach((id, i) => setPos.run(productId, i, id));
  for (const img of removed) db.prepare('DELETE FROM images WHERE id = ?').run(img.id);
  return removed; // files deleted by the caller after the transaction commits
}

function createProduct(body, clientKey) {
  if (clientKey) {
    const existing = db.prepare('SELECT id FROM products WHERE client_key = ?').get(String(clientKey));
    if (existing) return adminGet(existing.id); // idempotent: repeated submits never duplicate
  }
  const data = cleanInput(body);
  const now = Date.now();
  let removed = [];
  const id = tx(() => {
    const r = db.prepare(
      `INSERT INTO products (slug, name, description, price, category_id, quantity, featured, status, client_key, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?, 'draft', ?, ?, ?)`
    ).run(uniqueSlug(slugify(data.name)), data.name, data.description, data.price, data.categoryId,
      data.quantity, data.featured, clientKey ? String(clientKey) : null, now, now);
    const pid = Number(r.lastInsertRowid);
    removed = attachImages(pid, body.imageIds || []);
    return pid;
  });
  storage.removeFiles(...removed.flatMap((i) => [i.file, i.thumb]));
  return adminGet(id);
}

function updateProduct(id, body) {
  const cur = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!cur) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
  const data = cleanInput(body);
  let removed = [];
  tx(() => {
    let slug = cur.slug;
    if (cur.status === 'draft' && data.name !== cur.name) slug = uniqueSlug(slugify(data.name), id); // never change a live URL
    db.prepare(
      `UPDATE products SET slug=?, name=?, description=?, price=?, category_id=?, quantity=?, featured=?, updated_at=? WHERE id=?`
    ).run(slug, data.name, data.description, data.price, data.categoryId, data.quantity, data.featured, Date.now(), id);
    if (Array.isArray(body.imageIds)) removed = attachImages(id, body.imageIds);
    if (cur.status === 'published') {
      assertPublishable({ ...db.prepare('SELECT * FROM products WHERE id = ?').get(id) });
    }
  });
  storage.removeFiles(...removed.flatMap((i) => [i.file, i.thumb]));
  if (cur.status === 'published') bumpCatalog();
  return adminGet(id);
}

function quickUpdate(id, body) {
  const cur = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!cur) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
  const next = { price: cur.price, quantity: cur.quantity, featured: cur.featured };
  if (body.price !== undefined) {
    const v = toInt(body.price);
    if (!Number.isFinite(v) || v < 0 || v > 100000000 || (cur.status === 'published' && v === 0)) throw new AppError(400, 'VALIDATION', 'Enter a valid price in NPR.');
    next.price = v;
  }
  if (body.quantity !== undefined) {
    const v = toInt(body.quantity);
    if (!Number.isFinite(v) || v < 0 || v > 1000000) throw new AppError(400, 'VALIDATION', 'Enter a valid quantity (0 or more).');
    next.quantity = v;
  }
  if (body.featured !== undefined) next.featured = body.featured ? 1 : 0;
  db.prepare('UPDATE products SET price=?, quantity=?, featured=?, updated_at=? WHERE id=?')
    .run(next.price, next.quantity, next.featured, Date.now(), id);
  if (cur.status === 'published') bumpCatalog();
  return adminGet(id);
}

// Publishing only reports success after the product is confirmed visible to the public.
function publishProduct(id) {
  const cur = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!cur) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
  assertPublishable(cur);
  const now = Date.now();
  db.prepare("UPDATE products SET status='published', published_at=COALESCE(published_at, ?), updated_at=? WHERE id=?").run(now, now, id);
  bumpCatalog();
  const live = getPublishedBySlug(cur.slug);
  if (!live) {
    db.prepare("UPDATE products SET status='draft' WHERE id=?").run(id);
    bumpCatalog();
    throw new AppError(500, 'PUBLISH_VERIFY_FAILED', 'The product was saved but could not be confirmed on the public website. It remains a draft.');
  }
  return live;
}

function unpublishProduct(id) {
  const cur = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!cur) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
  db.prepare("UPDATE products SET status='draft', updated_at=? WHERE id=?").run(Date.now(), id);
  bumpCatalog();
  return adminGet(id);
}

function deleteProduct(id) {
  const cur = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!cur) throw new AppError(404, 'NOT_FOUND', 'Product not found.');
  const imgs = db.prepare('SELECT * FROM images WHERE product_id = ?').all(id);
  tx(() => {
    for (const i of imgs) db.prepare('DELETE FROM images WHERE id = ?').run(i.id);
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
  });
  storage.removeFiles(...imgs.flatMap((i) => [i.file, i.thumb]));
  bumpCatalog();
}

// ---------------------------------------------------------------------------
// Admin: categories
// ---------------------------------------------------------------------------
function adminCategories() { return categoriesWithCounts().map((c) => ({ ...c, total: db.prepare('SELECT COUNT(*) AS n FROM products WHERE category_id = ?').get(c.id).n })); }

function cleanCategory(body) {
  const name = String(body.name || '').trim();
  if (name.length < 2 || name.length > 60) throw new AppError(400, 'VALIDATION', 'Category name must be 2–60 characters.');
  const description = String(body.description || '').trim().slice(0, 300);
  const sort = toInt(body.sortOrder);
  return { name, description, sortOrder: Number.isFinite(sort) ? sort : 100 };
}

function createCategory(body) {
  const d = cleanCategory(body);
  let slug = slugify(body.slug || d.name), n = 1;
  const base = slug;
  while (db.prepare('SELECT 1 FROM categories WHERE slug = ?').get(slug)) { n += 1; slug = `${base}-${n}`; }
  db.prepare('INSERT INTO categories (slug, name, description, sort_order) VALUES (?,?,?,?)').run(slug, d.name, d.description, d.sortOrder);
  bumpCatalog();
  return getCategory(slug);
}

function updateCategory(id, body) {
  if (!db.prepare('SELECT 1 FROM categories WHERE id = ?').get(id)) throw new AppError(404, 'NOT_FOUND', 'Category not found.');
  const d = cleanCategory(body);
  db.prepare('UPDATE categories SET name=?, description=?, sort_order=? WHERE id=?').run(d.name, d.description, d.sortOrder, id);
  bumpCatalog();
}

function deleteCategory(id) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM products WHERE category_id = ?').get(id).n;
  if (n > 0) throw new AppError(409, 'CATEGORY_IN_USE', 'This category still contains products. Move or delete them first.');
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  bumpCatalog();
}

// ---------------------------------------------------------------------------
// Settings (map links and address text editable by the owner)
// ---------------------------------------------------------------------------
const MAP_EMBED_OK = /^https:\/\/(www\.google\.com|maps\.google\.com)\/maps/i;
const MAP_LINK_OK = /^https:\/\/((www\.|maps\.)?google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps|share\.google)/i;

function getSiteSettings() {
  const b = cfg.business;
  return {
    mapEmbed: getSetting('map_embed_url', '') || b.defaultMapEmbed,
    directions: getSetting('map_directions_url', '') || b.defaultDirections,
    addressText: getSetting('address_text', '') || b.addressText,
    customMapEmbed: getSetting('map_embed_url', ''),
    customDirections: getSetting('map_directions_url', ''),
    customAddress: getSetting('address_text', ''),
  };
}

function saveSiteSettings(body) {
  const embed = String(body.mapEmbed || '').trim();
  const dir = String(body.directions || '').trim();
  const addr = String(body.addressText || '').trim().slice(0, 200);
  if (embed && !MAP_EMBED_OK.test(embed)) throw new AppError(400, 'VALIDATION', 'The map embed link must be a google.com/maps link. Use the "Embed a map" → src address from Google Maps.');
  if (dir && !MAP_LINK_OK.test(dir)) throw new AppError(400, 'VALIDATION', 'The directions link must be a Google Maps link.');
  setSetting('map_embed_url', embed);
  setSetting('map_directions_url', dir);
  setSetting('address_text', addr);
  bumpCatalog();
}

module.exports = {
  availability, listProducts, getPublishedBySlug, related, categoriesWithCounts, getCategory, categoryCovers,
  adminGet, adminList, createProduct, updateProduct, quickUpdate, publishProduct, unpublishProduct, deleteProduct,
  adminCategories, createCategory, updateCategory, deleteCategory, getSiteSettings, saveSiteSettings,
};
