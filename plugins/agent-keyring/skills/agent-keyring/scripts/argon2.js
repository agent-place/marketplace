// Argon2id (RFC 9106, version 0x13) in plain JavaScript. No dependencies: runs in macOS JXA (bw.js loads it with eval) and in Node (require).
// Used once per unlock to turn the Bitwarden master password into the master key when the account KDF is Argon2id.
// 64-bit words are kept as two 32-bit halves (lo, hi) in Uint32Array because JXA has no fast 64-bit integers.
'use strict';

// Result of argon2Mul / argon2Mul2 (lo, hi). Kept in one array to avoid allocating per multiply
const ARGON2_MUL = new Uint32Array(2);

/** 64-bit product of two 32-bit numbers into ARGON2_MUL */
function argon2Mul(x, y) {
  const xl = x & 0xffff;
  const xh = x >>> 16;
  const yl = y & 0xffff;
  const yh = y >>> 16;
  const ll = xl * yl;
  const lh = xl * yh;
  const hl = xh * yl;
  const hh = xh * yh;
  const mid = (ll >>> 16) + (lh & 0xffff) + (hl & 0xffff);
  const lo = (((mid & 0xffff) << 16) | (ll & 0xffff)) >>> 0;
  ARGON2_MUL[0] = lo;
  ARGON2_MUL[1] = hh + (lh >>> 16) + (hl >>> 16) + Math.floor(mid / 0x10000);
}

/** 2 * x * y mod 2^64 (the BlaMka term) into ARGON2_MUL */
function argon2Mul2(x, y) {
  argon2Mul(x, y);
  const lo = ARGON2_MUL[0];
  ARGON2_MUL[1] = (ARGON2_MUL[1] << 1) | (lo >>> 31);
  ARGON2_MUL[0] = lo << 1;
}

// ── BLAKE2b ─────────────────────────────────────────────────

const ARGON2_B2_IV = new Uint32Array([
  0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a,
  0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19,
]);
const ARGON2_B2_SIGMA = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
  11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4, 7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
  9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13, 2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
  12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11, 13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
  6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5, 10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
];

/** v[a] += v[b] (64-bit, index of lo half) */
function argon2Add(v, a, b) {
  const lo = v[a] + v[b];
  v[a + 1] = (v[a + 1] + v[b + 1] + (lo > 0xffffffff ? 1 : 0)) >>> 0;
  v[a] = lo >>> 0;
}

/** v[a] += (lo, hi) */
function argon2AddC(v, a, lo0, hi0) {
  const lo = v[a] + lo0;
  v[a + 1] = (v[a + 1] + hi0 + (lo > 0xffffffff ? 1 : 0)) >>> 0;
  v[a] = lo >>> 0;
}

/** v[d] = rotr64(v[d] ^ v[a], n) */
function argon2XorRot(v, d, a, n) {
  let lo = v[d] ^ v[a];
  let hi = v[d + 1] ^ v[a + 1];
  if (n === 32) {
    v[d] = hi >>> 0;
    v[d + 1] = lo >>> 0;
    return;
  }
  if (n > 32) {
    const t = lo;
    lo = hi;
    hi = t;
    n -= 32;
  }
  v[d] = ((lo >>> n) | (hi << (32 - n))) >>> 0;
  v[d + 1] = ((hi >>> n) | (lo << (32 - n))) >>> 0;
}

function argon2B2G(v, m, a, b, c, d, x, y) {
  argon2Add(v, a, b);
  argon2AddC(v, a, m[x], m[x + 1]);
  argon2XorRot(v, d, a, 32);
  argon2Add(v, c, d);
  argon2XorRot(v, b, c, 24);
  argon2Add(v, a, b);
  argon2AddC(v, a, m[y], m[y + 1]);
  argon2XorRot(v, d, a, 16);
  argon2Add(v, c, d);
  argon2XorRot(v, b, c, 63);
}

/**
 * BLAKE2b (no key)
 * @param {Uint8Array} input
 * @param {number} outLen 1..64
 * @return {Uint8Array}
 */
function argon2Blake2b(input, outLen) {
  const h = new Uint32Array(ARGON2_B2_IV);
  h[0] ^= 0x01010000 ^ outLen;
  const v = new Uint32Array(32);
  const m = new Uint32Array(32);
  const blocks = Math.max(1, Math.ceil(input.length / 128));
  for (let bi = 0; bi < blocks; bi++) {
    const last = bi === blocks - 1;
    const block = new Uint8Array(128);
    block.set(input.subarray(bi * 128, Math.min(input.length, bi * 128 + 128)));
    for (let i = 0; i < 32; i++) {
      m[i] = block[i * 4] | (block[i * 4 + 1] << 8) | (block[i * 4 + 2] << 16) | (block[i * 4 + 3] << 24);
    }
    const t = last ? input.length : (bi + 1) * 128;
    for (let i = 0; i < 16; i++) {
      v[i] = h[i];
      v[i + 16] = ARGON2_B2_IV[i];
    }
    v[24] ^= t >>> 0;
    v[25] ^= Math.floor(t / 0x100000000);
    if (last) {
      v[28] = ~v[28];
      v[29] = ~v[29];
    }
    for (let r = 0; r < 12; r++) {
      const s = r * 16;
      argon2B2G(v, m, 0, 8, 16, 24, ARGON2_B2_SIGMA[s] * 2, ARGON2_B2_SIGMA[s + 1] * 2);
      argon2B2G(v, m, 2, 10, 18, 26, ARGON2_B2_SIGMA[s + 2] * 2, ARGON2_B2_SIGMA[s + 3] * 2);
      argon2B2G(v, m, 4, 12, 20, 28, ARGON2_B2_SIGMA[s + 4] * 2, ARGON2_B2_SIGMA[s + 5] * 2);
      argon2B2G(v, m, 6, 14, 22, 30, ARGON2_B2_SIGMA[s + 6] * 2, ARGON2_B2_SIGMA[s + 7] * 2);
      argon2B2G(v, m, 0, 10, 20, 30, ARGON2_B2_SIGMA[s + 8] * 2, ARGON2_B2_SIGMA[s + 9] * 2);
      argon2B2G(v, m, 2, 12, 22, 24, ARGON2_B2_SIGMA[s + 10] * 2, ARGON2_B2_SIGMA[s + 11] * 2);
      argon2B2G(v, m, 4, 14, 16, 26, ARGON2_B2_SIGMA[s + 12] * 2, ARGON2_B2_SIGMA[s + 13] * 2);
      argon2B2G(v, m, 6, 8, 18, 28, ARGON2_B2_SIGMA[s + 14] * 2, ARGON2_B2_SIGMA[s + 15] * 2);
    }
    for (let i = 0; i < 16; i++) {
      h[i] = h[i] ^ v[i] ^ v[i + 16];
    }
  }
  const out = new Uint8Array(outLen);
  for (let i = 0; i < outLen; i++) {
    out[i] = (h[i >> 2] >>> (8 * (i & 3))) & 0xff;
  }
  return out;
}

// ── Argon2 ──────────────────────────────────────────────────

function argon2Le32(n) {
  return new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
}

function argon2Concat(parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  parts.forEach((p) => {
    out.set(p, o);
    o += p.length;
  });
  return out;
}

/** H' (variable-length hash) */
function argon2Hprime(input, outLen) {
  const x = argon2Concat([argon2Le32(outLen), input]);
  if (outLen <= 64) {
    return argon2Blake2b(x, outLen);
  }
  const out = new Uint8Array(outLen);
  const r = Math.ceil(outLen / 32) - 2;
  let vi = argon2Blake2b(x, 64);
  out.set(vi.subarray(0, 32), 0);
  for (let i = 1; i < r; i++) {
    vi = argon2Blake2b(vi, 64);
    out.set(vi.subarray(0, 32), i * 32);
  }
  out.set(argon2Blake2b(vi, outLen - 32 * r), r * 32);
  return out;
}

/** BlaMka GB on the 16-word state v (word indexes of lo halves) */
function argon2GB(v, a, b, c, d) {
  argon2Mul2(v[a], v[b]);
  argon2Add(v, a, b);
  argon2AddC(v, a, ARGON2_MUL[0], ARGON2_MUL[1]);
  argon2XorRot(v, d, a, 32);
  argon2Mul2(v[c], v[d]);
  argon2Add(v, c, d);
  argon2AddC(v, c, ARGON2_MUL[0], ARGON2_MUL[1]);
  argon2XorRot(v, b, c, 24);
  argon2Mul2(v[a], v[b]);
  argon2Add(v, a, b);
  argon2AddC(v, a, ARGON2_MUL[0], ARGON2_MUL[1]);
  argon2XorRot(v, d, a, 16);
  argon2Mul2(v[c], v[d]);
  argon2Add(v, c, d);
  argon2AddC(v, c, ARGON2_MUL[0], ARGON2_MUL[1]);
  argon2XorRot(v, b, c, 63);
}

/** Permutation P on 16 64-bit words given by their word offsets in R (2 uint32 each) */
function argon2P(R, idx, v) {
  for (let i = 0; i < 16; i++) {
    v[2 * i] = R[idx[i]];
    v[2 * i + 1] = R[idx[i] + 1];
  }
  argon2GB(v, 0, 8, 16, 24);
  argon2GB(v, 2, 10, 18, 26);
  argon2GB(v, 4, 12, 20, 28);
  argon2GB(v, 6, 14, 22, 30);
  argon2GB(v, 0, 10, 20, 30);
  argon2GB(v, 2, 12, 22, 24);
  argon2GB(v, 4, 14, 16, 26);
  argon2GB(v, 6, 8, 18, 28);
  for (let i = 0; i < 16; i++) {
    R[idx[i]] = v[2 * i];
    R[idx[i] + 1] = v[2 * i + 1];
  }
}

// Row i: 64-bit words 16i..16i+15. Column i: registers i, i+8, ..., i+56 (2 words each)
const ARGON2_ROWS = [];
const ARGON2_COLS = [];
for (let i = 0; i < 8; i++) {
  const row = [];
  const col = [];
  for (let j = 0; j < 16; j++) {
    row.push((16 * i + j) * 2);
  }
  for (let j = 0; j < 8; j++) {
    col.push((2 * i + 16 * j) * 2, (2 * i + 16 * j + 1) * 2);
  }
  ARGON2_ROWS.push(row);
  ARGON2_COLS.push(col);
}

/**
 * Compression G: out = (with xor ? out ^ : ) P(X ^ Y) ^ (X ^ Y). Blocks are Uint32Array(256) views
 */
function argon2Fill(X, Y, out, withXor, R, Z, v) {
  for (let i = 0; i < 256; i++) {
    R[i] = X[i] ^ Y[i];
    Z[i] = R[i];
  }
  for (let i = 0; i < 8; i++) {
    argon2P(Z, ARGON2_ROWS[i], v);
  }
  for (let i = 0; i < 8; i++) {
    argon2P(Z, ARGON2_COLS[i], v);
  }
  if (withXor) {
    for (let i = 0; i < 256; i++) {
      out[i] ^= Z[i] ^ R[i];
    }
  } else {
    for (let i = 0; i < 256; i++) {
      out[i] = Z[i] ^ R[i];
    }
  }
}

/**
 * Argon2id
 * @param {Uint8Array} password
 * @param {Uint8Array} salt
 * @param {{t: number, m: number, p: number, tagLength?: number, secret?: Uint8Array, ad?: Uint8Array}} o m in KiB
 * @return {Uint8Array}
 */
function argon2id(password, salt, o) {
  const t = o.t;
  const p = o.p;
  const T = o.tagLength || 32;
  const K = o.secret || new Uint8Array(0);
  const X = o.ad || new Uint8Array(0);
  const mPrime = 4 * p * Math.floor(o.m / (4 * p));
  const q = mPrime / p;
  const seg = q / 4;
  const h0 = argon2Blake2b(argon2Concat([
    argon2Le32(p), argon2Le32(T), argon2Le32(o.m), argon2Le32(t), argon2Le32(0x13), argon2Le32(2),
    argon2Le32(password.length), password, argon2Le32(salt.length), salt, argon2Le32(K.length), K, argon2Le32(X.length), X,
  ]), 64);
  const mem = new Uint32Array(mPrime * 256);
  const block = (i) => mem.subarray(i * 256, i * 256 + 256);
  const toWords = (bytes, dst) => {
    for (let i = 0; i < 256; i++) {
      dst[i] = bytes[i * 4] | (bytes[i * 4 + 1] << 8) | (bytes[i * 4 + 2] << 16) | (bytes[i * 4 + 3] << 24);
    }
  };
  for (let l = 0; l < p; l++) {
    toWords(argon2Hprime(argon2Concat([h0, argon2Le32(0), argon2Le32(l)]), 1024), block(l * q));
    toWords(argon2Hprime(argon2Concat([h0, argon2Le32(1), argon2Le32(l)]), 1024), block(l * q + 1));
  }
  const R = new Uint32Array(256);
  const Z = new Uint32Array(256);
  const v = new Uint32Array(32);
  const zero = new Uint32Array(256);
  const input = new Uint32Array(256);
  const address = new Uint32Array(256);
  const tmp = new Uint32Array(256);
  // high 32 bits of a * b for 32-bit a, b
  const mulHi = (a, b) => {
    argon2Mul(a, b);
    return ARGON2_MUL[1];
  };
  for (let r = 0; r < t; r++) {
    for (let s = 0; s < 4; s++) {
      for (let l = 0; l < p; l++) {
        const dataIndependent = r === 0 && s < 2;
        let start = 0;
        if (dataIndependent) {
          input.fill(0);
          input[0] = r;
          input[2] = l;
          input[4] = s;
          input[6] = mPrime;
          input[8] = t;
          input[10] = 2;
        }
        const nextAddresses = () => {
          input[12] = (input[12] + 1) >>> 0;
          argon2Fill(zero, input, tmp, false, R, Z, v);
          argon2Fill(zero, tmp, address, false, R, Z, v);
        };
        if (r === 0 && s === 0) {
          start = 2;
          if (dataIndependent) {
            nextAddresses();
          }
        }
        let cur = l * q + s * seg + start;
        let prev = cur % q === 0 ? cur + q - 1 : cur - 1;
        for (let i = start; i < seg; i++, cur++, prev++) {
          if (cur % q === 1) {
            prev = cur - 1;
          }
          let j1;
          let j2;
          if (dataIndependent) {
            if (i % 128 === 0) {
              nextAddresses();
            }
            j1 = address[(i % 128) * 2];
            j2 = address[(i % 128) * 2 + 1];
          } else {
            j1 = mem[prev * 256];
            j2 = mem[prev * 256 + 1];
          }
          const refLane = r === 0 && s === 0 ? l : j2 % p;
          const sameLane = refLane === l;
          let area;
          if (r === 0) {
            if (s === 0) {
              area = i - 1;
            } else if (sameLane) {
              area = s * seg + i - 1;
            } else {
              area = s * seg + (i === 0 ? -1 : 0);
            }
          } else if (sameLane) {
            area = q - seg + i - 1;
          } else {
            area = q - seg + (i === 0 ? -1 : 0);
          }
          const x = mulHi(j1, j1);
          const y = mulHi(area, x);
          const rel = area - 1 - y;
          const startPos = r !== 0 && s !== 3 ? (s + 1) * seg : 0;
          const refIndex = (startPos + rel) % q;
          argon2Fill(block(prev), block(refLane * q + refIndex), block(cur), r !== 0, R, Z, v);
        }
      }
    }
  }
  const C = new Uint32Array(block(q - 1));
  for (let l = 1; l < p; l++) {
    const last = block(l * q + q - 1);
    for (let i = 0; i < 256; i++) {
      C[i] ^= last[i];
    }
  }
  const cb = new Uint8Array(1024);
  for (let i = 0; i < 256; i++) {
    cb[i * 4] = C[i] & 0xff;
    cb[i * 4 + 1] = (C[i] >>> 8) & 0xff;
    cb[i * 4 + 2] = (C[i] >>> 16) & 0xff;
    cb[i * 4 + 3] = (C[i] >>> 24) & 0xff;
  }
  return argon2Hprime(cb, T);
}

if (typeof module !== 'undefined') {
  module.exports = { argon2id, argon2Blake2b };
}
