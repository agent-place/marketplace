// agent-keyring folder-sync file format (".keyring") in plain JavaScript, shared by macOS bw.js (loaded with eval, like cose.js)
// and the Linux build (require). The Windows build (windows/folder.ps1) implements the same rules; keep the two in step.
// One file per device holds that device's whole keyring as an encrypted body, so a shared folder (iCloud, Syncthing, a USB stick) can carry it.
// File = JSON with keys in this fixed order: format, v, device {id, name}, written (ISO), seq, lock, data.
//   lock = { kdf: { alg: 'argon2id', t, m, p, salt }, wrap: { iv, ct, tag }, keyId }  (all binary values base64)
//   A random 32-byte folder key is wrapped (AES-256-GCM, AAD "agent-keyring-folder-wrap") by a key-encryption key derived from the
//   sync passphrase with Argon2id (t=3, m=65536 KiB, p=4, 32 bytes). Every device in one folder shares the same lock and folder key.
//   data = { iv, ct, tag }: the body JSON { items, deleted } encrypted with the folder key (AES-256-GCM, 12-byte IV, 16-byte tag).
//   Body AAD = utf8(JSON.stringify([FORMAT, VERSION, device.id, device.name, written, seq, lock.keyId])), so swapping a header fails to decrypt.
// No secret value or item name appears in the file in plaintext.
// Platform primitives are injected: createFolder({ gcmEncrypt(key32, iv12, aad, pt) -> {ct, tag},
//   gcmDecrypt(key32, iv12, aad, ct, tag) -> Uint8Array (throws on tag mismatch), hmac(key, data) -> Uint8Array(32, HMAC-SHA256),
//   random(n), argon2id(pass, salt, { t, m, p }) -> Uint8Array(32) }, { kdf }). All bytes are Uint8Array.
// The optional second argument { kdf: { t, m, p } } lowers the KDF cost for tests only. Production code uses the KDF constant.
// No Buffer, TextEncoder or require is used, because JXA has none of them.
'use strict';

const FORMAT = 'agent-keyring-folder';
const VERSION = 1;
const KDF = { t: 3, m: 65536, p: 4 };
const HIST_MAX = 5;
const TOMBSTONE_DAYS = 90;
const EXT = '.keyring';
const MIN_PASS = 12;
const NAME_MAX = 64;

// Upper bounds for KDF parameters read from a file, so a crafted lock cannot make the reader hang or run out of memory
const KDF_LIMIT = { t: 16, m: 262144, p: 16 };

/** code: 'format' | 'badpass' | 'keyid' | 'corrupt' | 'name' */
class FolderError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'FolderError';
    this.code = code;
  }
}

function createFolder(prim, options) {
  const kdf = (options && options.kdf) || KDF;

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
  const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
  const fromB64 = (s) => {
    const out = [];
    let buf = 0;
    let bits = 0;
    for (const ch of String(s)) {
      if (ch === '=') {
        break;
      }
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
      const c = ch.codePointAt(0);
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
        throw new Error('not UTF-8');
      }
      if (i + n > u8.length) {
        throw new Error('not UTF-8');
      }
      for (let j = 1; j < n; j++) {
        if ((u8[i + j] & 0xc0) !== 0x80) {
          throw new Error('not UTF-8');
        }
        c = (c << 6) | (u8[i + j] & 63);
      }
      s += String.fromCodePoint(c);
      i += n;
    }
    return s;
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

  // ── key ───────────────────────────────────────────────────
  const WRAP_AAD = utf8Encode('agent-keyring-folder-wrap');
  const ID_LABEL = utf8Encode('agent-keyring-folder-id');
  const BASE_LABEL = utf8Encode('agent-keyring-folder-base');

  /** Public identifier of a folder key (first 12 bytes of an HMAC), stored in lock.keyId to tell a wrong key from a damaged file */
  const keyId = (key) => toB64(prim.hmac(key, ID_LABEL).slice(0, 12));

  /** Derive the key-encryption key from a passphrase with the given KDF parameters */
  const deriveKek = (pass, k, salt) => prim.argon2id(utf8Encode(pass), salt, { t: k.t, m: k.m, p: k.p });

  /**
   * New folder key wrapped by a passphrase
   * @return {{key: Uint8Array, lock: object}}
   */
  function createKey(pass) {
    const key = prim.random(32);
    const salt = prim.random(16);
    const iv = prim.random(12);
    const kek = deriveKek(pass, kdf, salt);
    const w = prim.gcmEncrypt(kek, iv, WRAP_AAD, key);
    return {
      key,
      lock: {
        kdf: { alg: 'argon2id', t: kdf.t, m: kdf.m, p: kdf.p, salt: toB64(salt) },
        wrap: { iv: toB64(iv), ct: toB64(w.ct), tag: toB64(w.tag) },
        keyId: keyId(key),
      },
    };
  }

  /** Unwrap the folder key with a passphrase. A wrong passphrase throws FolderError('badpass') */
  function openKey(pass, lock) {
    const k = lock.kdf;
    const kek = deriveKek(pass, k, fromB64(k.salt));
    let key;
    try {
      key = prim.gcmDecrypt(kek, fromB64(lock.wrap.iv), WRAP_AAD, fromB64(lock.wrap.ct), fromB64(lock.wrap.tag));
    } catch (e) {
      throw new FolderError('동기화 암호가 맞지 않습니다', 'badpass');
    }
    if (key.length !== 32 || keyId(key) !== lock.keyId) {
      throw new FolderError('폴더 키가 파일의 키 ID 와 맞지 않습니다', 'corrupt');
    }
    return key;
  }

  // ── file ──────────────────────────────────────────────────
  const bodyAad = (h) => utf8Encode(JSON.stringify([FORMAT, VERSION, h.device.id, h.device.name, h.written, h.seq, h.lock.keyId]));

  const isStr = (v) => typeof v === 'string';
  const isB64 = (v, len) => isStr(v) && B64_RE.test(v) && (len === undefined || fromB64(v).length === len);
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isInt = (v, lo, hi) => typeof v === 'number' && Math.floor(v) === v && v >= lo && v <= hi;

  /** Check the shape of a parsed header. Throws FolderError('format') */
  function checkHeader(h) {
    const bad = (why) => {
      throw new FolderError(`키링 파일 형식이 아닙니다 (${why})`, 'format');
    };
    if (!isObj(h) || h.format !== FORMAT) {
      bad('format');
    }
    if (h.v !== VERSION) {
      bad(`v ${h.v}`);
    }
    if (!isObj(h.device) || !isStr(h.device.id) || !isStr(h.device.name)) {
      bad('device');
    }
    if (!isStr(h.written)) {
      bad('written');
    }
    if (!isInt(h.seq, 0, 9007199254740991)) {
      bad('seq');
    }
    const l = h.lock;
    if (!isObj(l) || !isObj(l.kdf) || !isObj(l.wrap) || !isStr(l.keyId)) {
      bad('lock');
    }
    const k = l.kdf;
    if (k.alg !== 'argon2id' || !isInt(k.t, 1, KDF_LIMIT.t) || !isInt(k.p, 1, KDF_LIMIT.p) || !isInt(k.m, 8 * k.p, KDF_LIMIT.m) || !isB64(k.salt)) {
      bad('lock.kdf');
    }
    if (!isB64(l.wrap.iv, 12) || !isB64(l.wrap.ct, 32) || !isB64(l.wrap.tag, 16)) {
      bad('lock.wrap');
    }
    if (!isObj(h.data) || !isB64(h.data.iv, 12) || !isB64(h.data.ct) || !isB64(h.data.tag, 16)) {
      bad('data');
    }
    return h;
  }

  /** Read the header (including the encrypted data) without decrypting. Throws FolderError('format') */
  function parse(text) {
    let h;
    try {
      h = JSON.parse(text);
    } catch (e) {
      throw new FolderError('키링 파일 형식이 아닙니다 (JSON)', 'format');
    }
    return checkHeader(h);
  }

  /**
   * Build file text. body = { items: { NAME: { user, pw, site, memo, orig, hist: [{ user, pw, at }] } }, deleted: { NAME: ISO } }
   * @return {string}
   */
  function encode(o) {
    const iv = prim.random(12);
    const h = { device: { id: o.device.id, name: o.device.name }, written: o.written, seq: o.seq, lock: o.lock };
    const e = prim.gcmEncrypt(o.key, iv, bodyAad(h), utf8Encode(JSON.stringify(o.body)));
    return `${JSON.stringify({
      format: FORMAT,
      v: VERSION,
      device: h.device,
      written: h.written,
      seq: h.seq,
      lock: h.lock,
      data: { iv: toB64(iv), ct: toB64(e.ct), tag: toB64(e.tag) },
    }, null, 2)}\n`;
  }

  /**
   * Decrypt file text with a folder key
   * @return {{header: object, body: object}} FolderError: 'format' (not a keyring file), 'keyid' (other folder key), 'corrupt' (tampered or damaged)
   */
  function decode(text, key) {
    const header = parse(text);
    if (keyId(key) !== header.lock.keyId) {
      throw new FolderError('이 파일은 다른 동기화 암호로 만든 것입니다', 'keyid');
    }
    let body;
    try {
      const plain = prim.gcmDecrypt(key, fromB64(header.data.iv), bodyAad(header), fromB64(header.data.ct), fromB64(header.data.tag));
      body = JSON.parse(utf8Decode(plain));
    } catch (e) {
      throw new FolderError('키링 파일이 손상되었거나 변조되었습니다', 'corrupt');
    }
    if (!checkBody(body)) {
      throw new FolderError('키링 파일 본문 형식이 맞지 않습니다', 'corrupt');
    }
    return { header, body };
  }

  const optStr = (o, k) => o[k] === undefined || isStr(o[k]);

  /**
   * Shape of a decrypted body: items { NAME: { user, pw, site, memo, orig: string (each optional), hist: [{ user, pw, at: string (optional)}] (optional) } },
   * deleted { NAME: string }. A body that fails is treated as a damaged file, so one bad peer cannot stop the merge of the others
   */
  function checkBody(body) {
    if (!isObj(body) || !isObj(body.items) || !isObj(body.deleted)) {
      return false;
    }
    const items = Object.keys(body.items).every((n) => {
      const it = body.items[n];
      if (!isObj(it) || !['user', 'pw', 'site', 'memo', 'orig'].every((k) => optStr(it, k))) {
        return false;
      }
      return it.hist === undefined || (Array.isArray(it.hist) && it.hist.every((e) => isObj(e) && optStr(e, 'user') && optStr(e, 'pw') && optStr(e, 'at')));
    });
    return items && Object.keys(body.deleted).every((n) => isStr(body.deleted[n]));
  }

  /** Device name to a file name: characters outside [A-Za-z0-9._-] become "_" (per UTF-16 unit), at most 64 characters, then ".keyring" */
  function fileName(deviceName) {
    const base = String(deviceName).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, NAME_MAX);
    return (base || 'device') + EXT;
  }

  /**
   * Device name for output lines: control characters (C0, DEL, C1, U+2028, U+2029) and bidirectional formatting characters removed,
   * at most 64 code points, "-" when nothing is left. The name of a file that was not decrypted is not authenticated, so it must not
   * start a new line (a forged "실패:" line) in the sync output or last-sync.log
   */
  function label(name) {
    const s = Array.from(String(name).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')).slice(0, NAME_MAX).join('');
    return s || '-';
  }

  // ── value hash (same formula as bw.js valueHash) ──────────
  const hashKey = (key) => prim.hmac(key, BASE_LABEL);
  const valueHash = (hk, it) => toB64(prim.hmac(hk, utf8Encode(JSON.stringify([it.user || '', it.pw || '', it.site || '', it.memo || '']))));

  // ── merge ─────────────────────────────────────────────────
  // Pure decisions, no I/O. Times are ISO strings compared through Date.parse (an unparsable time is never newer).
  // Names are processed in UTF-16 code-unit order so every port gives the same lines.
  const DAY_MS = 86400000;
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const ms = (s) => Date.parse(s);
  const pick = (it) => ({ user: it.user || '', pw: it.pw || '', site: it.site || '', memo: it.memo || '' });
  const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  /** newest first; ties by user, then pw, so the order never depends on the sort implementation */
  const histCmp = (a, b) => {
    const d = ms(b.at) - ms(a.at);
    return d || cmpStr(a.user, b.user) || cmpStr(a.pw, b.pw);
  };

  /**
   * Original modification time of a local item: the book entry's orig while its mtime still matches the item's mtime
   * (the item has not been edited since it was received), otherwise the item's own mtime
   * @param {{mtime: string}} item
   * @param {{mtime: string, orig: string}|undefined} entry
   */
  const effectiveOrig = (item, entry) => (entry && entry.mtime === item.mtime ? entry.orig : item.mtime);

  /**
   * Decide what to take from one device file. See the rule table in the folder-sync plan (Task 2).
   * Names in unreadable (listed in the local store but their value could not be read) are left out: no write, no delete, no history,
   * their base entry stays as it was, and the base seq does not move when such a name is in the device file or the base, so the next sync
   * decides them again once they can be read
   * @param {{local: object, origOf: function(string): string, readOnly: string[], ownDeleted: object, base: ({seq: number, items: object}|null),
   *   dev: {header: {seq: number}, body: {items: object}}, hk: Uint8Array, label: string, unreadable: (string[]|undefined)}} o
   * @return {{skip: ('stale'|'same'|null), writes: object, deletes: string[], hist: object, base: {seq: number, items: object},
   *   lines: string[], counts: {down: number, delLocal: number, conflict: number}}}
   *   hist[n] entries are { user, pw, at } where at = when the value was displaced = orig of the winning value
   *   (the loser's own orig may be old because of a slow clock and would be evicted from the capped history at once);
   *   entries carried from the device item's own hist keep their at
   */
  function mergeDevice(o) {
    const { dev, label } = o;
    const base = o.base || null;
    const baseItems = base ? base.items : {};
    const devItems = dev.body.items;
    const local = o.local;
    const own = o.ownDeleted || {};
    const ro = o.readOnly || [];
    const held = o.unreadable || [];
    const out = { skip: null, writes: {}, deletes: [], hist: {}, base: { seq: dev.header.seq, items: {} }, lines: [], counts: { down: 0, delLocal: 0, conflict: 0 } };

    if (base && dev.header.seq <= base.seq) {
      out.skip = dev.header.seq < base.seq ? 'stale' : 'same';
      Object.keys(baseItems).forEach((n) => {
        out.base.items[n] = { h: baseItems[n].h };
      });
      out.base.seq = base.seq;
      if (out.skip === 'stale') {
        out.lines.push(`오래된 파일을 건너뛰었습니다: ${label}`);
      }
      return out;
    }

    const vh = (it) => valueHash(o.hk, it);
    const addHist = (n, e) => {
      (out.hist[n] = out.hist[n] || []).push({ user: e.user || '', pw: e.pw || '', at: e.at });
    };
    const recv = (n, D) => {
      out.writes[n] = { item: pick(D), orig: D.orig };
      out.counts.down++;
    };

    const names = Object.keys(devItems).concat(Object.keys(baseItems).filter((n) => !has(devItems, n)));
    names.sort();
    let kept = false;
    names.forEach((n) => {
      const D = has(devItems, n) ? devItems[n] : null;
      const B = has(baseItems, n) ? baseItems[n] : null;
      if (held.indexOf(n) >= 0) {
        // the local value could not be read: decide nothing now
        if (B) {
          out.base.items[n] = { h: B.h };
        }
        kept = true;
        return;
      }
      const L = has(local, n) ? local[n] : null;
      const hD = D ? vh(D) : null;
      if (D) {
        out.base.items[n] = { h: hD };
      }

      if (ro.indexOf(n) >= 0) {
        // the read-only Bitwarden copy is never replaced or deleted from the folder
        if (D) {
          out.lines.push(`이름이 겹쳐 받지 않았습니다: ${n}`);
        }
      } else if (D) {
        if (B && hD === B.h) {
          // device item unchanged since the last merge
        } else if (!L) {
          if (!B) {
            if (!(has(own, n) && ms(own[n]) > ms(D.orig))) {
              recv(n, D);
            }
          } else {
            recv(n, D);
            out.lines.push(`이 PC에서 지워졌지만 ${label} 에서 바뀐 항목이라 다시 받았습니다: ${n}`);
          }
        } else {
          const hL = vh(L);
          if (hL === hD) {
            // same value on both sides
          } else if (B && hL === B.h) {
            recv(n, D);
          } else {
            const lOrig = o.origOf(n);
            const devWins = ms(D.orig) > ms(lOrig);
            if (devWins) {
              recv(n, D);
              addHist(n, { user: L.user, pw: L.pw, at: D.orig });
            } else {
              addHist(n, { user: D.user, pw: D.pw, at: lOrig });
            }
            if (B) {
              out.counts.conflict++;
              out.lines.push(`충돌: ${n} 양쪽에서 바뀌어 최근 수정(${devWins ? label : '이 PC'})을 남겼습니다`);
            }
          }
        }
      } else if (L) {
        if (vh(L) === B.h) {
          out.deletes.push(n);
          out.counts.delLocal++;
        } else {
          out.lines.push(`${label} 에서 지워졌지만 이 PC에서 바뀐 항목이라 남겼습니다: ${n}`);
        }
      }

      if (D && D.hist) {
        D.hist.forEach((e) => addHist(n, e));
      }
    });
    if (kept) {
      out.base.seq = base ? base.seq : 0;
    }
    return out;
  }

  /**
   * Body to write to this device's own file. A name in unreadable (listed in the local store but not read) keeps its previous entry
   * unchanged (item or deletion record) and never gets a new deletion record
   * @param {{local: object, readOnly: string[], origOf: function(string): string, prev: ({items: object, deleted: object}|null), hist: object, now: string,
   *   unreadable: (string[]|undefined)}} o
   * @return {{items: object, deleted: object}}
   */
  function snapshot(o) {
    const prev = o.prev || { items: {}, deleted: {} };
    const hist = o.hist || {};
    const ro = o.readOnly || [];
    const local = o.local;
    const held = (o.unreadable || []).filter((n) => !has(local, n));
    const items = {};
    Object.keys(local).concat(held).sort().forEach((n) => {
      if (ro.indexOf(n) >= 0) {
        return;
      }
      if (!has(local, n)) {
        if (has(prev.items, n)) {
          const p = prev.items[n];
          items[n] = { user: p.user || '', pw: p.pw || '', site: p.site || '', memo: p.memo || '', orig: p.orig, hist: (p.hist || []).map((e) => ({ user: e.user, pw: e.pw, at: e.at })) };
        }
        return;
      }
      const cur = pick(local[n]);
      const all = (has(prev.items, n) && prev.items[n].hist ? prev.items[n].hist : []).concat(has(hist, n) ? hist[n] : []);
      all.sort(histCmp);
      const seen = {};
      const kept = [];
      all.forEach((e) => {
        const k = JSON.stringify([e.user, e.pw]);
        if (!seen[k] && !(e.user === cur.user && e.pw === cur.pw) && kept.length < HIST_MAX) {
          seen[k] = true;
          kept.push({ user: e.user, pw: e.pw, at: e.at });
        }
      });
      items[n] = { user: cur.user, pw: cur.pw, site: cur.site, memo: cur.memo, orig: o.origOf(n), hist: kept };
    });
    const deleted = {};
    Object.keys(prev.deleted).forEach((n) => {
      if (!has(local, n) && ms(o.now) - ms(prev.deleted[n]) <= TOMBSTONE_DAYS * DAY_MS) {
        deleted[n] = prev.deleted[n];
      }
    });
    Object.keys(prev.items).forEach((n) => {
      if (!has(local, n) && ro.indexOf(n) < 0 && held.indexOf(n) < 0) {
        deleted[n] = o.now;
      }
    });
    return { items, deleted };
  }

  return { createKey, openKey, keyId, encode, parse, decode, fileName, label, hashKey, valueHash, effectiveOrig, mergeDevice, snapshot, KDF: kdf };
}

if (typeof module !== 'undefined') {
  module.exports = { createFolder, FolderError, FORMAT, VERSION, KDF, HIST_MAX, TOMBSTONE_DAYS, EXT, MIN_PASS };
}
