'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const net = require('net');

const ROOT = path.resolve(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

async function startServer(extraEnv = {}) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sab-test-'));
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'test-password-123', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + '/healthz'); if (r.ok) break; } catch (_) { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
    if (i === 59) throw new Error('server did not start: ' + log);
  }
  const client = makeClient(base);
  return {
    base, dir, client, anon: makeClient(base), log: () => log,
    stop: async () => { proc.kill('SIGTERM'); await new Promise((r) => proc.once('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

function makeClient(base) {
  let cookie = '';
  async function req(method, url, { json, body, headers = {}, raw = false, admin = true } = {}) {
    const h = { ...headers };
    if (cookie) h.Cookie = cookie;
    if (admin) h['X-Requested-With'] = 'fetch';
    let payload = body;
    if (json !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(json); }
    const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' });
    const sc = res.headers.get('set-cookie');
    if (sc) { const c = sc.split(';')[0]; cookie = c.endsWith('=') ? '' : c; }
    const text = await res.text();
    let data = null;
    if (!raw) { try { data = JSON.parse(text); } catch (_) { data = null; } }
    return { status: res.status, headers: res.headers, text, data };
  }
  return {
    get: (u, o) => req('GET', u, { admin: false, ...o }),
    api: (m, u, json, o) => req(m, u, { json, ...o }),
    upload: (u, buf, type = 'image/png') => req('POST', u, { body: buf, headers: { 'Content-Type': type } }),
    login: (password = 'test-password-123') => req('POST', '/api/admin/login', { json: { username: 'admin', password } }),
    clearCookie: () => { cookie = ''; },
    req,
  };
}

// ---- tiny PNG generator (valid, decodable) -------------------------------------
const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w = 32, h = 32, seed = 0, noisy = false) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      if (noisy) { raw[o] = (Math.random() * 256) | 0; raw[o + 1] = (Math.random() * 256) | 0; raw[o + 2] = (Math.random() * 256) | 0; }
      else { raw[o] = (seed * 40 + x * 3) & 255; raw[o + 1] = (seed * 70 + y * 3) & 255; raw[o + 2] = 120; }
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Uploads a full image + thumbnail like the admin UI does; returns the image id.
async function uploadImage(client, seed = 1) {
  const a = await client.upload('/api/admin/uploads', png(64, 64, seed));
  if (a.status !== 200) throw new Error('upload failed: ' + a.text);
  const b = await client.upload(`/api/admin/uploads/${a.data.id}/thumb`, png(16, 16, seed));
  if (b.status !== 200) throw new Error('thumb failed: ' + b.text);
  return a.data.id;
}

async function createAndPublish(client, fields, imageCount = 1) {
  const ids = [];
  for (let i = 0; i < imageCount; i++) ids.push(await uploadImage(client, i + 1));
  const c = await client.api('POST', '/api/admin/products', { description: 'A handcrafted piece.', price: 1000, quantity: 5, ...fields, imageIds: ids, clientKey: Math.random().toString(36).slice(2) });
  if (c.status !== 200) throw new Error('create failed: ' + c.text);
  const p = await client.api('POST', `/api/admin/products/${c.data.product.id}/publish`, {});
  if (p.status !== 200) throw new Error('publish failed: ' + p.text);
  return p.data.product;
}

async function categoryId(client, slug) {
  const r = await client.api('GET', '/api/admin/categories');
  return r.data.categories.find((c) => c.slug === slug).id;
}

module.exports = { makeClient, startServer, png, uploadImage, createAndPublish, categoryId, ROOT };
