'use strict';
// Photos must be stored byte-for-byte as uploaded (no recompression or resizing).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { startServer, png } = require('./helpers');

let S, c;
before(async () => { S = await startServer(); c = S.client; await c.login(); });
after(async () => { await S.stop(); });

test('a large high-resolution original (~12 MB) is accepted and served back byte-for-byte identical', async () => {
  const big = png(2200, 1800, 3, true); // noisy => incompressible, ~12 MB
  assert.ok(big.length > 10 * 1024 * 1024, 'fixture is large: ' + big.length);
  const up = await c.upload('/api/admin/uploads', big);
  assert.equal(up.status, 200, up.text.slice(0, 200));
  const res = await fetch(S.base + up.data.url);
  const got = Buffer.from(await res.arrayBuffer());
  assert.equal(got.length, big.length, 'same size');
  assert.equal(crypto.createHash('sha256').update(got).digest('hex'), crypto.createHash('sha256').update(big).digest('hex'), 'identical bytes');
});

test('default per-image limit is generous enough for iPhone originals (40 MB)', async () => {
  const tooBig = Buffer.concat([png(8, 8), Buffer.alloc(41 * 1024 * 1024)]);
  const r = await c.upload('/api/admin/uploads', tooBig);
  assert.equal(r.status, 413);
  assert.match(r.data.message, /40 MB/);
});
