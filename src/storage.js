'use strict';
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');
const { db } = require('./db');
const { AppError } = require('./util');

const MB = 1024 * 1024;

// ---- Image type detection (by content, never by file name) ----------------------
function sniff(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png', mime: 'image/png' };
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

// ---- Error classification ----------------------------------------------------------
function storageFull() {
  return new AppError(507, 'STORAGE_FULL', cfg.STORAGE_FULL_MESSAGE);
}

// Maps low-level filesystem errors to meaningful application errors.
// ENOSPC / EDQUOT mean the disk or quota is full. Permission problems and
// other failures are reported separately so they are never mistaken for "full".
function mapFsError(e) {
  if (e instanceof AppError) return e;
  switch (e && e.code) {
    case 'ENOSPC':
    case 'EDQUOT':
    case 'EFBIG':
      return storageFull();
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return new AppError(500, 'STORAGE_PERMISSION',
        'The server is not allowed to write to the image storage folder. Check folder permissions.');
    default:
      return new AppError(500, 'STORAGE_WRITE_FAILED',
        'The image could not be saved because of a storage error. Please try again.');
  }
}

// ---- Capacity ---------------------------------------------------------------------
function usedBytes() {
  return db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM images').get().n;
}

async function freeDiskBytes() {
  try {
    const s = await fsp.statfs(cfg.UPLOAD_DIR);
    return Number(s.bavail) * Number(s.bsize);
  } catch (_) {
    return Infinity;
  }
}

async function usage() {
  const used = usedBytes();
  const limit = cfg.STORAGE_LIMIT_MB * MB;
  return {
    usedBytes: used,
    limitBytes: limit,
    percent: Math.min(100, Math.round((used / limit) * 1000) / 10),
    freeDiskBytes: await freeDiskBytes(),
  };
}

async function assertCapacity(incoming) {
  if (usedBytes() + incoming > cfg.STORAGE_LIMIT_MB * MB) throw storageFull();
  const free = await freeDiskBytes();
  if (free - incoming < cfg.MIN_FREE_DISK_MB * MB) throw storageFull();
}

// ---- File operations --------------------------------------------------------------
function uploadPath(name) {
  if (!/^[a-f0-9]{24}(-t)?\.(jpg|png|webp)$/.test(name)) throw new AppError(400, 'BAD_FILE', 'Invalid file name.');
  return path.join(cfg.UPLOAD_DIR, name);
}

async function writeFile(name, buf) {
  const target = uploadPath(name);
  const tmp = target + '.tmp';
  try {
    await fsp.writeFile(tmp, buf);
    await fsp.rename(tmp, target);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    await fsp.rm(target, { force: true }).catch(() => {});
    throw mapFsError(e);
  }
}

function removeFiles(...names) {
  for (const n of names) {
    if (!n) continue;
    try { fs.rmSync(uploadPath(n), { force: true }); } catch (_) { /* ignore */ }
  }
}

function checkPayload(buf) {
  if (!buf || buf.length === 0) throw new AppError(400, 'INVALID_IMAGE', 'The uploaded file was empty.');
  if (buf.length > cfg.MAX_IMAGE_BYTES) {
    throw new AppError(413, 'FILE_TOO_LARGE',
      `This image is larger than the ${Math.round(cfg.MAX_IMAGE_BYTES / MB)} MB per-image limit.`);
  }
  const type = sniff(buf);
  if (!type) throw new AppError(415, 'INVALID_IMAGE', 'Unsupported image format. Please use JPEG, PNG or WebP.');
  return type;
}

// Stores the full-size image. The row stays unattached until a product claims it.
async function createUpload(buf) {
  const type = checkPayload(buf);
  await assertCapacity(buf.length);
  const id = crypto.randomBytes(12).toString('hex');
  const file = `${id}.${type.ext}`;
  await writeFile(file, buf);
  try {
    db.prepare('INSERT INTO images (id, product_id, file, thumb, bytes, position, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, null, file, null, buf.length, 0, Date.now());
  } catch (e) {
    removeFiles(file);
    throw new AppError(500, 'DB_ERROR', 'Could not record the uploaded image.');
  }
  return { id, url: `/uploads/${file}`, thumbUrl: `/uploads/${file}` };
}

// Stores a small thumbnail for an existing upload.
async function addThumb(id, buf) {
  const row = db.prepare('SELECT * FROM images WHERE id = ?').get(id);
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Upload not found.');
  if (row.thumb) throw new AppError(409, 'CONFLICT', 'This image already has a thumbnail.');
  const type = checkPayload(buf);
  await assertCapacity(buf.length);
  const file = `${id}-t.${type.ext}`;
  await writeFile(file, buf);
  try {
    db.prepare('UPDATE images SET thumb = ?, bytes = bytes + ? WHERE id = ?').run(file, buf.length, id);
  } catch (e) {
    removeFiles(file);
    throw new AppError(500, 'DB_ERROR', 'Could not record the thumbnail.');
  }
  return { id, url: `/uploads/${row.file}`, thumbUrl: `/uploads/${file}` };
}

// Deletes an upload that no product has claimed yet (used for cleanup/rollback).
function deleteUnattached(id) {
  const row = db.prepare('SELECT * FROM images WHERE id = ? AND product_id IS NULL').get(id);
  if (!row) return false;
  db.prepare('DELETE FROM images WHERE id = ?').run(id);
  removeFiles(row.file, row.thumb);
  return true;
}

function deleteImageRecords(rows) {
  for (const r of rows) {
    db.prepare('DELETE FROM images WHERE id = ?').run(r.id);
    removeFiles(r.file, r.thumb);
  }
}

// Removes uploads that were never attached to a product (abandoned forms, crashes).
function sweepOrphans(olderThanMs = 2 * 60 * 60 * 1000) {
  const rows = db.prepare('SELECT * FROM images WHERE product_id IS NULL AND created_at < ?').all(Date.now() - olderThanMs);
  deleteImageRecords(rows);
  return rows.length;
}

module.exports = {
  sniff, mapFsError, usage, assertCapacity, createUpload, addThumb,
  deleteUnattached, deleteImageRecords, removeFiles, sweepOrphans, uploadPath,
};
