// Bitwarden v2 encryption (EncString type 7 = COSE_Encrypt0) in plain JavaScript, shared by macOS bw.js (loaded with eval) and the Linux build (require).
// Follows bitwarden/sdk-internal (crates/bitwarden-crypto): COSE keys padded to at least 65 bytes, XAES-256-GCM (alg -70010, C2SP spec),
// protected header {alg, content type, kid}, unprotected {iv: 24-byte nonce}, AAD = Enc_structure("Encrypt0", protected, empty),
// "application/x.bitwarden.utf8-padded" content padded to a multiple of 32 bytes (PKCS7-like, 1..255 bytes).
// Unknown algorithms (XChaCha20-Poly1305 -70000, AES-256-GCM 3, AES-CBC-HMAC AEAD -70011) are refused, never guessed.
// Platform primitives are injected: createCose({ aesEcb(key32, block16), gcmEncrypt(key32, iv12, aad, pt) -> {ct, tag},
//   gcmDecrypt(key32, iv12, aad, ct, tag) -> Uint8Array (throws on tag mismatch), random(n) }). All bytes are Uint8Array.
'use strict';

const COSE_ALG_XAES_256_GCM = -70010;
const COSE_ALG_XCHACHA20_POLY1305 = -70000;
const CT_UTF8_PADDED = 'application/x.bitwarden.utf8-padded';
const CT_LEGACY_KEY = 'application/x.bitwarden.legacy-key';
const COAP_COSE_KEY = 101;
const TEXT_PAD_BLOCK = 32;

function createCose(prim) {
  // ── bytes ─────────────────────────────────────────────────
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const toB64 = (u8) => {
    let out = '';
    for (let i = 0; i < u8.length; i += 3) {
      const n = (u8[i] << 16) | ((u8[i + 1] || 0) << 8) | (u8[i + 2] || 0);
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < u8.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < u8.length ? B64[n & 63] : '=');
    }
    return out;
  };
  const fromB64 = (s) => {
    const clean = String(s).replace(/[^A-Za-z0-9+/]/g, '');
    const out = [];
    let buf = 0;
    let bits = 0;
    for (const ch of clean) {
      buf = ((buf << 6) | B64.indexOf(ch)) & 0xffffff;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((buf >> bits) & 255);
      }
    }
    return new Uint8Array(out);
  };
  const utf8Encode = (s) => {
    const out = [];
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      } else if (c < 0x10000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      } else {
        out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return new Uint8Array(out);
  };
  const utf8Decode = (u8) => {
    let s = '';
    for (let i = 0; i < u8.length;) {
      const b = u8[i];
      let c;
      let n;
      if (b < 0x80) {
        c = b;
        n = 1;
      } else if ((b & 0xe0) === 0xc0) {
        c = b & 0x1f;
        n = 2;
      } else if ((b & 0xf0) === 0xe0) {
        c = b & 0x0f;
        n = 3;
      } else if ((b & 0xf8) === 0xf0) {
        c = b & 0x07;
        n = 4;
      } else {
        throw new Error('복호화한 값이 UTF-8 이 아닙니다');
      }
      if (i + n > u8.length) {
        throw new Error('복호화한 값이 UTF-8 이 아닙니다');
      }
      for (let j = 1; j < n; j++) {
        if ((u8[i + j] & 0xc0) !== 0x80) {
          throw new Error('복호화한 값이 UTF-8 이 아닙니다');
        }
        c = (c << 6) | (u8[i + j] & 63);
      }
      s += String.fromCodePoint(c);
      i += n;
    }
    return s;
  };
  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    parts.forEach((p) => {
      out.set(p, o);
      o += p.length;
    });
    return out;
  };
  const equal = (a, b) => {
    if (!a || !b || a.length !== b.length) {
      return false;
    }
    let d = 0;
    for (let i = 0; i < a.length; i++) {
      d |= a[i] ^ b[i];
    }
    return d === 0;
  };

  // ── CBOR (subset: ints, byte/text strings, arrays, maps, tags) ──
  function cborDecode(u8) {
    let pos = 0;
    const readLen = (info) => {
      if (info < 24) {
        return info;
      }
      const n = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
      if (!n || pos + n > u8.length) {
        throw new Error('COSE(CBOR) 형식 오류');
      }
      let v = 0;
      for (let i = 0; i < n; i++) {
        v = v * 256 + u8[pos++];
      }
      return v;
    };
    const item = () => {
      if (pos >= u8.length) {
        throw new Error('COSE(CBOR) 형식 오류');
      }
      const b = u8[pos++];
      const major = b >> 5;
      const len = readLen(b & 31);
      if (major === 0) {
        return len;
      }
      if (major === 1) {
        return -1 - len;
      }
      if (major === 2 || major === 3) {
        if (pos + len > u8.length) {
          throw new Error('COSE(CBOR) 형식 오류');
        }
        const v = u8.slice(pos, pos + len);
        pos += len;
        return major === 2 ? v : utf8Decode(v);
      }
      if (major === 4) {
        const a = [];
        for (let i = 0; i < len; i++) {
          a.push(item());
        }
        return a;
      }
      if (major === 5) {
        const m = new Map();
        for (let i = 0; i < len; i++) {
          const k = item();
          m.set(k, item());
        }
        return m;
      }
      if (major === 6) {
        return item();
      }
      throw new Error('COSE(CBOR) 형식 오류');
    };
    const v = item();
    if (pos !== u8.length) {
      throw new Error('COSE(CBOR) 형식 오류');
    }
    return v;
  }

  function cborHead(major, n) {
    if (n < 24) {
      return [(major << 5) | n];
    }
    if (n < 0x100) {
      return [(major << 5) | 24, n];
    }
    if (n < 0x10000) {
      return [(major << 5) | 25, n >> 8, n & 255];
    }
    return [(major << 5) | 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  }

  function cborEncode(v) {
    if (typeof v === 'number') {
      return new Uint8Array(v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v));
    }
    if (v instanceof Uint8Array) {
      return concat(new Uint8Array(cborHead(2, v.length)), v);
    }
    if (typeof v === 'string') {
      const b = utf8Encode(v);
      return concat(new Uint8Array(cborHead(3, b.length)), b);
    }
    if (Array.isArray(v)) {
      return concat(new Uint8Array(cborHead(4, v.length)), ...v.map(cborEncode));
    }
    if (v instanceof Map) {
      const parts = [new Uint8Array(cborHead(5, v.size))];
      v.forEach((val, k) => parts.push(cborEncode(k), cborEncode(val)));
      return concat(...parts);
    }
    throw new Error('CBOR 로 쓸 수 없는 값');
  }

  // ── padding (SDK keys/utils.rs) ───────────────────────────
  const pad = (u8, minLength) => {
    const n = Math.max(1, minLength - u8.length);
    if (n > 255) {
      throw new Error('덧붙임 길이 초과');
    }
    const out = new Uint8Array(Math.max(minLength, u8.length + 1)).fill(n);
    out.set(u8);
    return out;
  };
  const unpad = (u8) => {
    const n = u8.length ? u8[u8.length - 1] : 0;
    if (n === 0 || n > u8.length) {
      throw new Error('덧붙임 형식 오류');
    }
    return u8.slice(0, u8.length - n);
  };

  // ── XAES-256-GCM (C2SP) ───────────────────────────────────
  function xaesDerive(key, nonce) {
    const L = prim.aesEcb(key, new Uint8Array(16));
    const K1 = new Uint8Array(16);
    let carry = 0;
    for (let i = 15; i >= 0; i--) {
      K1[i] = ((L[i] << 1) | carry) & 0xff;
      carry = L[i] >> 7;
    }
    if (L[0] & 0x80) {
      K1[15] ^= 0x87;
    }
    const block = (n) => {
      const m = concat(new Uint8Array([0, n, 0x58, 0]), nonce.subarray(0, 12));
      for (let i = 0; i < 16; i++) {
        m[i] ^= K1[i];
      }
      return prim.aesEcb(key, m);
    };
    return { key: concat(block(1), block(2)), iv: nonce.slice(12, 24) };
  }

  // ── keys ──────────────────────────────────────────────────

  /**
   * 키 바이트(64 = AES-CBC-HMAC, 65 이상 = 덧붙인 COSE 키)를 키 객체로
   * @return {{kind: 'legacy', raw: Uint8Array} | {kind: 'xaes', k: Uint8Array, kid: Uint8Array}}
   */
  function parseKeyBytes(u8) {
    if (u8.length === 64) {
      return { kind: 'legacy', raw: u8 };
    }
    if (u8.length > 64) {
      return parseCoseKey(unpad(u8));
    }
    throw new Error(`지원하지 않는 키 길이입니다 (${u8.length})`);
  }

  function parseCoseKey(u8) {
    const m = cborDecode(u8);
    if (!(m instanceof Map) || m.get(1) !== 4) {
      throw new Error('COSE 키 형식이 아닙니다');
    }
    const alg = m.get(3);
    if (alg === COSE_ALG_XAES_256_GCM) {
      const k = m.get(-1);
      const kid = m.get(2);
      if (!(k instanceof Uint8Array) || k.length !== 32 || !(kid instanceof Uint8Array)) {
        throw new Error('XAES-256-GCM 키 형식 오류');
      }
      return { kind: 'xaes', k, kid };
    }
    if (alg === COSE_ALG_XCHACHA20_POLY1305) {
      throw new Error('XChaCha20-Poly1305 키(Bitwarden v2)는 아직 지원하지 않습니다');
    }
    throw new Error(`지원하지 않는 키 알고리즘입니다 (${alg})`);
  }

  // ── EncString type 7 ──────────────────────────────────────

  const encStructure = (protectedBytes) => cborEncode(['Encrypt0', protectedBytes, new Uint8Array(0)]);

  /**
   * "7.<base64 COSE_Encrypt0>" 복호화
   * @return {{data: Uint8Array, format: string}} format: utf8 | cose-key | legacy-key | 기타(content type)
   */
  function decrypt(encString, key) {
    if (!key || key.kind !== 'xaes') {
      throw new Error('형식 7 암호문에 맞지 않는 키입니다');
    }
    const msg = cborDecode(fromB64(String(encString).slice(2)));
    if (!Array.isArray(msg) || msg.length !== 3 || !(msg[0] instanceof Uint8Array) || !(msg[2] instanceof Uint8Array)) {
      throw new Error('COSE_Encrypt0 형식이 아닙니다');
    }
    const prot = msg[0].length ? cborDecode(msg[0]) : new Map();
    const unprot = msg[1] instanceof Map ? msg[1] : new Map();
    const alg = prot.get(1);
    if (alg !== COSE_ALG_XAES_256_GCM) {
      throw new Error(`지원하지 않는 암호화 알고리즘입니다 (${alg})`);
    }
    if (!equal(prot.get(4), key.kid)) {
      throw new Error('암호문의 키 ID 가 맞지 않습니다');
    }
    const nonce = unprot.get(5);
    if (!(nonce instanceof Uint8Array) || nonce.length !== 24 || msg[2].length < 16) {
      throw new Error('COSE_Encrypt0 형식이 아닙니다');
    }
    const d = xaesDerive(key.k, nonce);
    const ct = msg[2].subarray(0, msg[2].length - 16);
    const tag = msg[2].subarray(msg[2].length - 16);
    const plain = prim.gcmDecrypt(d.key, d.iv, encStructure(msg[0]), ct, tag);
    const ctype = prot.get(3);
    if (ctype === CT_UTF8_PADDED) {
      return { data: unpad(plain), format: 'utf8' };
    }
    if (ctype === COAP_COSE_KEY) {
      return { data: plain, format: 'cose-key' };
    }
    if (ctype === CT_LEGACY_KEY) {
      return { data: plain, format: 'legacy-key' };
    }
    return { data: plain, format: String(ctype) };
  }

  function encrypt(plain, key, contentType) {
    const prot = cborEncode(new Map([[1, COSE_ALG_XAES_256_GCM], [3, contentType], [4, key.kid]]));
    const nonce = prim.random(24);
    const d = xaesDerive(key.k, nonce);
    const r = prim.gcmEncrypt(d.key, d.iv, encStructure(prot), plain);
    const msg = cborEncode([prot, new Map([[5, nonce]]), concat(r.ct, r.tag)]);
    return `7.${toB64(msg)}`;
  }

  return {
    parseKeyBytes,
    parseCoseKey,
    decrypt,
    /** 문자열을 형식 7 로 (utf8-padded) */
    encryptText: (text, key) => {
      const b = utf8Encode(text);
      return encrypt(pad(b, TEXT_PAD_BLOCK * (1 + Math.floor(b.length / TEXT_PAD_BLOCK))), key, CT_UTF8_PADDED);
    },
    /** 64바이트 AES-CBC-HMAC 키를 형식 7 로 감쌈 (legacy-key) */
    wrapLegacyKey: (raw64, key) => encrypt(raw64, key, CT_LEGACY_KEY),
    toB64,
    fromB64,
    utf8Decode,
    utf8Encode,
    _test: { cborEncode, cborDecode, pad, unpad, xaesDerive },
  };
}

if (typeof module !== 'undefined') {
  module.exports = { createCose };
}
