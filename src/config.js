'use strict';
const path = require('path');
const fs = require('fs');

// Minimal .env loader (no dependency). Real environment variables always win.
try {
  const file = path.resolve(__dirname, '..', '.env');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !m[0].trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch (_) { /* ignore */ }
const env = process.env;

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(env.DATA_DIR || path.join(ROOT, 'data'));
const IS_PROD = env.NODE_ENV === 'production';

const PLACE_QUERY = 'Shree Aakash Bhairab Brass Traders, Indrachowk, Kathmandu, Nepal';

module.exports = {
  ROOT,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  DATA_DIR,
  UPLOAD_DIR: path.join(DATA_DIR, 'uploads'),
  DB_FILE: path.join(DATA_DIR, 'app.db'),
  PORT: Number(env.PORT) || 3000,
  HOST: env.HOST || '0.0.0.0',
  IS_PROD,
  // Public URL of the website, e.g. https://www.example.com (no trailing slash).
  // Only used for absolute links (sitemap, share text, SEO tags). Never defaults to localhost.
  SITE_URL: (env.SITE_URL || '').replace(/\/+$/, ''),
  ADMIN_USERNAME: env.ADMIN_USERNAME || 'admin',
  ADMIN_PASSWORD: env.ADMIN_PASSWORD || '',
  // Image storage budget. Uploads are refused once this much is used.
  STORAGE_LIMIT_MB: Number(env.STORAGE_LIMIT_MB) || 1024,
  MIN_FREE_DISK_MB: Number(env.MIN_FREE_DISK_MB) || 50,
  MAX_IMAGE_BYTES: (Number(env.MAX_IMAGE_MB) || 40) * 1024 * 1024,
  PAGE_SIZE: 12,
  SESSION_DAYS: 7,
  // Optional: sign in to the admin with Clerk (email link, Google, …). All four must be set to switch it on.
  CLERK_PUBLISHABLE_KEY: (env.CLERK_PUBLISHABLE_KEY || '').trim(),
  CLERK_SECRET_KEY: (env.CLERK_SECRET_KEY || '').trim(),
  CLERK_ADMIN_EMAILS: String(env.CLERK_ADMIN_EMAILS || '').split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean),
  CLERK_ALLOW_PASSWORD_LOGIN: /^(1|true|yes)$/i.test(env.CLERK_ALLOW_PASSWORD_LOGIN || ''),
  CLERK_EXTRA_ORIGINS: String(env.CLERK_EXTRA_ORIGINS || '').split(/[,;\s]+/).map((x) => x.trim().replace(/\/+$/, '')).filter(Boolean),
  CLERK_JWKS_URL: env.CLERK_JWKS_URL || '',   // tests only
  CLERK_API_URL: (env.CLERK_API_URL || 'https://api.clerk.com/v1').replace(/\/+$/, ''),
  STORAGE_FULL_MESSAGE: 'Storage ran out. Delete images or upgrade.',

  // Official business details. Do not change without the owner's approval.
  business: {
    name: 'Shree Aakash Bhairab Brass Traders',
    shortName: 'Aakash Bhairab Brass',
    phone: '+9779813412613',
    phoneDigits: '9779813412613',
    whatsapp: 'https://wa.me/9779813412613',
    instagram: 'https://www.instagram.com/brasscrafts_nepal/',
    instagramHandle: '@brasscrafts_nepal',
    facebook: 'https://www.facebook.com/p/Aakash-Vairab-Brass-Traders-100049662292188/',
    mapsShare: 'https://share.google/NWyKHZMuunAJdiMnY',
    // Printed on the shop logo.
    addressText: 'Indrachowk, Kathmandu, Nepal',
    tagline: 'Curators of Handcrafted Heritage',
    placeQuery: PLACE_QUERY,
    // Key-less Google Maps embed/directions built from the business name + area.
    // The owner can replace both from Admin → Settings with exact links.
    defaultMapEmbed: 'https://www.google.com/maps?q=' + encodeURIComponent(PLACE_QUERY) + '&output=embed',
    defaultDirections: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(PLACE_QUERY),
  },
};
