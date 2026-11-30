'use strict';
// Minimal QR Code generator (byte mode, error-correction level M, versions 1–10 = up to 213 bytes).
// Used only to draw the authenticator-app setup code, so there is no external dependency.

// version -> [EC codewords per block, [[blockCount, dataCodewordsPerBlock], ...]]  (level M)
const BLOCKS = {
  1: [10, [[1, 16]]], 2: [16, [[1, 28]]], 3: [26, [[1, 44]]], 4: [18, [[2, 32]]], 5: [24, [[2, 43]]],
  6: [16, [[4, 27]]], 7: [18, [[4, 31]]], 8: [22, [[2, 38], [2, 39]]], 9: [22, [[3, 36], [2, 37]]], 10: [26, [[4, 43], [1, 44]]],
};
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };

// ---- Reed–Solomon over GF(256), polynomial 0x11d
const EXP = new Array(512), LOG = new Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
function generator(deg) {
  let g = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); }
    g = next;
  }
  return g;
}
function rsRemainder(data, ecLen) {
  const g = generator(ecLen);
  const res = new Array(ecLen).fill(0);
  for (const b of data) {
    const factor = b ^ res.shift();
    res.push(0);
    for (let i = 0; i < ecLen; i++) res[i] ^= mul(g[i + 1], factor);
  }
  return res;
}

function capacity(v) { return BLOCKS[v][1].reduce((n, [c, d]) => n + c * d, 0); }

function encodeData(bytes, v) {
  const bits = [];
  const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const cap = capacity(v) * 8;
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) { let n = 0; for (let j = 0; j < 8; j++) n = (n << 1) | bits[i + j]; out.push(n); }
  for (let pad = 0xec; out.length < capacity(v); pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

function interleave(data, v) {
  const [ecLen, groups] = BLOCKS[v];
  const dataBlocks = [];
  let pos = 0;
  for (const [count, len] of groups) for (let i = 0; i < count; i++) { dataBlocks.push(data.slice(pos, pos + len)); pos += len; }
  const ecBlocks = dataBlocks.map((b) => rsRemainder(b, ecLen));
  const out = [];
  const maxLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxLen; i++) for (const b of dataBlocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ecLen; i++) for (const b of ecBlocks) out.push(b[i]);
  return out;
}

function baseMatrix(v) {
  const n = 17 + 4 * v;
  const m = Array.from({ length: n }, () => new Array(n).fill(null));
  const set = (r, c, val) => { if (r >= 0 && c >= 0 && r < n && c < n) m[r][c] = val; };
  for (const [fr, fc] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const dark = (r >= 0 && r <= 6 && (c === 0 || c === 6)) || (c >= 0 && c <= 6 && (r === 0 || r === 6)) || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
      set(fr + r, fc + c, dark);
    }
  }
  for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const pos = ALIGN[v];
  for (const r of pos) for (const c of pos) {
    if ((r === pos[0] && c === pos[0]) || (r === pos[0] && c === pos[pos.length - 1]) || (r === pos[pos.length - 1] && c === pos[0])) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  // reserve format-info and version-info areas
  for (let i = 0; i < 15; i++) {
    if (i < 6) set(i, 8, false); else if (i < 8) set(i + 1, 8, false); else set(n - 15 + i, 8, false);
    if (i < 8) set(8, n - i - 1, false); else if (i < 9) set(8, 15 - i - 1 + 1, false); else set(8, 15 - i - 1, false);
  }
  set(n - 8, 8, true); // always-dark module
  if (v >= 7) for (let i = 0; i < 18; i++) { set(Math.floor(i / 3), (i % 3) + n - 11, false); set((i % 3) + n - 11, Math.floor(i / 3), false); }
  return m;
}

const MASKS = [
  (i, j) => (i + j) % 2 === 0, (i) => i % 2 === 0, (i, j) => j % 3 === 0, (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0, (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0, (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
];

function formatBits(mask) {
  const data = mask; // error-correction level M = 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}
function versionBits(v) {
  let rem = v;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (v << 12) | rem;
}

function build(v, codewords, mask) {
  const n = 17 + 4 * v;
  const m = baseMatrix(v).map((row) => row.slice());
  const fixed = baseMatrix(v).map((row) => row.map((x) => x !== null));
  let inc = -1, row = n - 1, bit = 7, idx = 0;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (;;) {
      for (let c = 0; c < 2; c++) {
        if (m[row][col - c] === null) {
          let dark = idx < codewords.length ? ((codewords[idx] >>> bit) & 1) === 1 : false;
          if (MASKS[mask](row, col - c)) dark = !dark;
          m[row][col - c] = dark;
          if (--bit < 0) { idx++; bit = 7; }
        }
      }
      row += inc;
      if (row < 0 || row >= n) { row -= inc; inc = -inc; break; }
    }
  }
  const fb = formatBits(mask);
  for (let i = 0; i < 15; i++) {
    const b = ((fb >> i) & 1) === 1;
    if (i < 6) m[i][8] = b; else if (i < 8) m[i + 1][8] = b; else m[n - 15 + i][8] = b;
    if (i < 8) m[8][n - i - 1] = b; else if (i < 9) m[8][15 - i - 1 + 1] = b; else m[8][15 - i - 1] = b;
  }
  m[n - 8][8] = true;
  if (v >= 7) {
    const vb = versionBits(v);
    for (let i = 0; i < 18; i++) { const b = ((vb >> i) & 1) === 1; m[Math.floor(i / 3)][(i % 3) + n - 11] = b; m[(i % 3) + n - 11][Math.floor(i / 3)] = b; }
  }
  void fixed;
  return m;
}

function penalty(m) {
  const n = m.length;
  let p = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < n; a++) {
      let run = 1;
      for (let b = 1; b < n; b++) {
        const cur = pass ? m[b][a] : m[a][b], prev = pass ? m[b - 1][a] : m[a][b - 1];
        if (cur === prev) { run++; if (run === 5) p += 3; else if (run > 5) p += 1; } else run = 1;
      }
    }
  }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) p += 3;
  const pat = [true, false, true, true, true, false, true];
  const match = (get, start) => {
    for (let i = 0; i < 7; i++) if (get(start + i) !== pat[i]) return false;
    const light = (from, to) => { for (let i = from; i < to; i++) if (i >= 0 && i < n && get(i)) return false; return true; };
    return light(start - 4, start) || light(start + 7, start + 11);
  };
  for (let a = 0; a < n; a++) for (let s = 0; s <= n - 7; s++) { if (match((i) => m[a][i], s)) p += 40; if (match((i) => m[i][a], s)) p += 40; }
  let dark = 0;
  for (const row of m) for (const x of row) if (x) dark++;
  p += 10 * Math.floor(Math.abs((dark * 20) / (n * n) - 10));
  return p;
}

function matrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  let v = 1;
  while (v <= 10 && (bytes.length + (v < 10 ? 2 : 3)) > capacity(v)) v++;
  if (v > 10) throw new Error('QR text too long');
  const words = interleave(encodeData(bytes, v), v);
  let best = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = build(v, words, mask);
    const s = penalty(m);
    if (s < bestScore) { bestScore = s; best = m; }
  }
  return best;
}

// Returns an inline <svg> string (black on white, with the required 4-module quiet zone).
function svg(text, { size = 220 } = {}) {
  const m = matrix(text);
  const n = m.length, q = 4, total = n + q * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n;) {
      if (!m[r][c]) { c++; continue; }
      let e = c; while (e < n && m[r][e]) e++;
      d += `M${c + q} ${r + q}h${e - c}v1h-${e - c}z`;
      c = e;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" role="img" aria-label="QR code to scan with your authenticator app" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

module.exports = { svg, matrix };
