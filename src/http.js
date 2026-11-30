'use strict';
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { AppError } = require('./util');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
};
const COMPRESSIBLE = /^(text\/|application\/(json|xml|javascript)|image\/svg)/;

const etagOf = (buf) => '"' + crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 22) + '"';

function acceptsGzip(req) { return /\bgzip\b/.test(req.headers['accept-encoding'] || ''); }

// Sends a buffer with ETag/304 support and gzip for text types.
function send(req, res, status, buf, type, headers = {}) {
  const etag = headers.ETag || (status === 200 ? etagOf(buf) : null);
  const h = { 'Content-Type': type, Vary: 'Accept-Encoding', ...headers };
  if (etag) h.ETag = etag;
  if (etag && status === 200 && req.headers['if-none-match'] === etag) {
    res.writeHead(304, h); res.end(); return;
  }
  let body = buf;
  if (COMPRESSIBLE.test(type) && buf.length > 1024 && acceptsGzip(req)) {
    body = zlib.gzipSync(buf);
    h['Content-Encoding'] = 'gzip';
  }
  h['Content-Length'] = body.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function sendHtml(req, res, status, html, headers = {}) {
  send(req, res, status, Buffer.from(html), MIME['.html'], { 'Cache-Control': 'no-cache', ...headers });
}

function sendJson(req, res, status, data, headers = {}) {
  send(req, res, status, Buffer.from(JSON.stringify(data)), MIME['.json'], { 'Cache-Control': 'no-store', ...headers });
}

function redirect(res, status, location) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-cache' });
  res.end();
}

// Reads a request body up to `max` bytes. An oversized body is drained (not stored) so the
// client receives a clean 413 response instead of a dropped connection; absurd sizes are cut off.
const DRAIN_CAP = 64 * 1024 * 1024;
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new AppError(413, 'FILE_TOO_LARGE',
      `This file is larger than the ${Math.round(max / 1048576)} MB limit. Please choose a smaller image.`);
    const chunks = [];
    let size = 0;
    let over = Number(req.headers['content-length'] || 0) > max;
    req.on('data', (c) => {
      size += c.length;
      if (size > DRAIN_CAP) { req.destroy(); reject(tooLarge()); return; }
      if (size > max) { over = true; chunks.length = 0; return; }
      if (!over) chunks.push(c);
    });
    req.on('end', () => (over ? reject(tooLarge()) : resolve(Buffer.concat(chunks))));
    req.on('error', () => reject(new AppError(400, 'UPLOAD_INTERRUPTED', 'The upload was interrupted. Please try again.')));
    req.on('aborted', () => reject(new AppError(400, 'UPLOAD_INTERRUPTED', 'The upload was interrupted. Please try again.')));
  });
}

async function readJson(req, max = 256 * 1024) {
  const buf = await readBody(req, max);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('bad');
    return v;
  } catch (_) {
    throw new AppError(400, 'BAD_JSON', 'The request was not valid JSON.');
  }
}

// Serves a file from `root` safely (no path traversal), with caching headers.
const staticCache = new Map(); // abs path -> { mtimeMs, buf, etag }
async function serveFile(req, res, root, rel, cacheControl) {
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch (_) { return false; }
  const abs = path.join(root, decoded);
  if (!abs.startsWith(root + path.sep)) return false;
  let st;
  try { st = await fsp.stat(abs); } catch (_) { return false; }
  if (!st.isFile()) return false;
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  let entry = staticCache.get(abs);
  if (!entry || entry.mtimeMs !== st.mtimeMs) {
    const buf = await fsp.readFile(abs);
    entry = { mtimeMs: st.mtimeMs, buf, etag: etagOf(buf) };
    if (buf.length < 2 * 1024 * 1024) staticCache.set(abs, entry);
  }
  send(req, res, 200, entry.buf, type, { 'Cache-Control': cacheControl, ETag: entry.etag });
  return true;
}

// Streams large immutable uploads without loading them into memory.
async function serveUpload(req, res, root, name) {
  if (!/^[a-f0-9]{24}(-t)?\.(jpg|png|webp)$/.test(name)) return false;
  const abs = path.join(root, name);
  let st;
  try { st = await fsp.stat(abs); } catch (_) { return false; }
  const etag = `"${name}"`;
  const headers = {
    'Content-Type': MIME[path.extname(name)] || 'application/octet-stream',
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
    'Content-Length': st.size,
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(abs).on('error', () => res.destroy()).pipe(res);
  return true;
}

module.exports = { send, sendHtml, sendJson, redirect, readBody, readJson, serveFile, serveUpload, MIME };
