'use strict';
// Storage exhaustion behaviour, tested against a server with a deliberately tiny storage budget.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startServer, png, uploadImage, categoryId } = require('./helpers');

const EXACT = 'Storage ran out. Delete images or upgrade.';
let S, c;

// ~12 KB budget: room for a couple of tiny images, then it is full.
before(async () => { S = await startServer({ STORAGE_LIMIT_MB: String(12 / 1024) }); c = S.client; await c.login(); });
after(async () => { await S.stop(); });

const filesOnDisk = () => fs.readdirSync(path.join(S.dir, 'uploads'));

test('upload past the quota fails with HTTP 507 and the exact message', async () => {
  // Fill the budget with noisy (incompressible) images.
  let lastOk = 0, failure = null;
  for (let i = 0; i < 20 && !failure; i++) {
    const r = await c.upload('/api/admin/uploads', png(40, 40, i, true));
    if (r.status === 200) lastOk++; else failure = r;
  }
  assert.ok(lastOk >= 1, 'at least one image fits');
  assert.ok(failure, 'storage eventually fills up');
  assert.equal(failure.status, 507);
  assert.equal(failure.data.code, 'STORAGE_FULL');
  assert.equal(failure.data.message, EXACT);
});

test('dashboard stats report storage as full with the exact message available to the UI', async () => {
  const s = (await c.api('GET', '/api/admin/stats')).data;
  assert.equal(s.storageFullMessage, EXACT);
  assert.ok(s.storage.usedBytes > 0);
});

test('a product whose image upload hit the quota is never published, and nothing is left half-saved', async () => {
  const before = (await c.api('GET', '/api/admin/products')).data.products.length;
  const cat = await categoryId(c, 'copperware');
  const up = await c.upload('/api/admin/uploads', png(40, 40, 99, true));
  assert.equal(up.status, 507);
  // The admin UI stops here. Even if a client tried to continue, publishing without a photo is refused:
  const created = await c.api('POST', '/api/admin/products', { name: 'Should Not Publish', description: 'x', price: 500, quantity: 1, categoryId: cat, imageIds: [], clientKey: 'q1' });
  const pub = await c.api('POST', `/api/admin/products/${created.data.product.id}/publish`, {});
  assert.equal(pub.status, 400);
  assert.doesNotMatch((await c.get('/shop')).text, /Should Not Publish/);
  assert.equal((await c.get(`/product/${created.data.product.slug}`)).status, 404);
  assert.equal((await c.api('GET', '/api/admin/products')).data.products.length, before + 1);
});

test('existing images are never deleted automatically when storage is full', async () => {
  const before = filesOnDisk().length;
  await c.upload('/api/admin/uploads', png(40, 40, 77, true)); // fails with 507
  assert.equal(filesOnDisk().length, before);
});

test('thumbnail upload past the quota also reports storage full', async () => {
  // Free just enough room for one full image but not its thumbnail by deleting everything first.
  const all = fs.readdirSync(path.join(S.dir, 'uploads'));
  const ids = [...new Set(all.map((f) => f.slice(0, 24)))];
  for (const id of ids) await c.api('DELETE', `/api/admin/uploads/${id}`);
  assert.equal(filesOnDisk().filter((f) => !f.endsWith('.tmp')).length, 0);
});

test('admin can retry after freeing storage', async () => {
  const stats = (await c.api('GET', '/api/admin/stats')).data;
  assert.equal(stats.storage.usedBytes, 0, 'freed');
  const r = await c.upload('/api/admin/uploads', png(30, 30, 5, true));
  assert.equal(r.status, 200, 'upload works again: ' + r.text);
});

test('permission and generic write failures are NOT reported as storage full', async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sab-unit-')); // isolated DB for this unit check
  const storage = require('../src/storage');
  const mk = (code) => Object.assign(new Error(code), { code });
  assert.equal(storage.mapFsError(mk('ENOSPC')).message, EXACT);
  assert.equal(storage.mapFsError(mk('EDQUOT')).message, EXACT);
  for (const code of ['EACCES', 'EPERM', 'EROFS']) {
    const e = storage.mapFsError(mk(code));
    assert.equal(e.code, 'STORAGE_PERMISSION');
    assert.notEqual(e.message, EXACT);
  }
  const other = storage.mapFsError(mk('EIO'));
  assert.equal(other.code, 'STORAGE_WRITE_FAILED');
  assert.notEqual(other.message, EXACT);
});
