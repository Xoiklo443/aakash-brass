'use strict';
const { raw } = require('./util');
const brand = require('./brand-paths');

const svg = (inner, cls = 'icon', vb = '0 0 24 24', extra = '') =>
  raw(`<svg class="${cls}" viewBox="${vb}" aria-hidden="true" focusable="false" ${extra}>${inner}</svg>`);

const stroke = (inner) =>
  svg(inner, 'icon', '0 0 24 24', 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"');

const icons = {
  // Official brand logos (filled glyphs)
  whatsapp: svg(`<path fill="currentColor" d="${brand.whatsapp}"/>`),
  instagram: svg(`<path fill="currentColor" d="${brand.instagram}"/>`),
  facebook: svg(`<path fill="currentColor" d="${brand.facebook}"/>`),
  // UI icons
  phone: stroke('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>'),
  pin: stroke('<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>'),
  arrow: stroke('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  search: stroke('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  menu: stroke('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  close: stroke('<path d="M6 6l12 12M18 6 6 18"/>'),
  check: stroke('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  navigate: stroke('<path d="m3 11 18-8-8 18-2-8-8-2z"/>'),
  external: stroke('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  truck: stroke('<path d="M2 6h11v10H2zM13 9h4l4 4v3h-8M6.5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17.5 19a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z"/>'),
  gift: stroke('<path d="M20 12v9H4v-9M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z"/>'),
  home: stroke('<path d="m3 11 9-8 9 8M5 10v10h14V10"/>'),
  cart: stroke('<path d="M3 4h2.2l2 11h10.6l2-8H6.2M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM17 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"/>'),
  star: stroke('<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>'),
};

module.exports = icons;
