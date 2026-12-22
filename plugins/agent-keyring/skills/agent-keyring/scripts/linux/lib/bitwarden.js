'use strict';
// agent-keyring Bitwarden 동기화 (리눅스 · Termux). 바탕 저장소(Secret Service · 암호화 파일)의 keyring/ 항목과 Bitwarden 금고를 양방향으로 맞춘다.
// macOS bw.js 와 같은 규칙 · 같은 로컬 사본 형식이다. 금고의 keyring 폴더는 양방향, 고른 다른 폴더는 Bitwarden -> 바탕 저장소 읽기 전용 사본.
// 서버가 준 암호문은 설정 폴더의 bitwarden/vault.json 에 그대로 두고(평문 저장 없음), 기준 상태(항목 ID · 수정 시각 · 값 해시)는 bitwarden/base.json 에 둔다.
// 바탕 저장소에는 사용자 항목과 함께 개인 API 키(keyring/KS_BW_API, 사용자 이름 = client_id, 암호 = client_secret),
// 복호화한 사용자 키(keyring/KS_BW_KEY), 만료 전 접근 토큰(keyring/KS_BW_TOKEN)을 둔다. 마스터 암호는 저장하지 않는다.
// 암호문은 EncString 형식 2(AES-256-CBC + HMAC-SHA256, MAC 먼저 확인)와 형식 7(v2, COSE · XAES-256-GCM)을 받는다. KDF 는 PBKDF2-SHA256 · Argon2id
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PREFIX, confDir, readConfig, writeConfig, readLedger, writeLedger, writeFileAtomic, ensureDir, nowIso } = require('./common');
const { readLocal, unreadableLine } = require('./store');
const vault = require('./vault');

const NAME_RE = /^[A-Z0-9_]+$/;
const KEY_ITEM = 'KS_BW_KEY';
const API_ITEM = 'KS_BW_API';
const TOKEN_ITEM = 'KS_BW_TOKEN';
// Bitwarden DeviceType.LinuxCLI
const DEVICE_TYPE = '25';
const CLIENT_VERSION = '2026.11.1';

/** 종료 코드를 담은 오류 (1 실패, 2 네트워크, 4 잠금 해제 필요, 5 마스터 암호 틀림, 44 항목 없음) */
class BwError extends Error {
  constructor(message, code) {
    super(message);
    this.ksCode = code;
  }
}

const vaultFile = () => path.join(confDir(), 'bitwarden', 'vault.json');
const baseFile = () => path.join(confDir(), 'bitwarden', 'base.json');

// ── 암호 ────────────────────────────────────────────────────

/** 64바이트 키(암호화 32 + MAC 32). Bitwarden 의 예전 형식(AES-CBC-HMAC) 키 */
function symKey(buf) {
  if (buf.length !== 64) {
    throw new BwError(`키 길이가 맞지 않습니다 (${buf.length})`, 1);
  }
  return { kind: 'legacy', enc: buf.subarray(0, 32), mac: buf.subarray(32), raw: buf };
}

// Bitwarden v2 암호화(형식 7, COSE · XAES-256-GCM) 처리기. macOS 와 같은 cose.js 에 노드 crypto 기본 연산을 넣는다
let COSE = null;
function cose() {
  if (COSE) {
    return COSE;
  }
  const { createCose } = require('../../cose.js');
  COSE = createCose({
    aesEcb: (k, b) => {
      const x = crypto.createCipheriv('aes-256-ecb', k, null);
      x.setAutoPadding(false);
      return new Uint8Array(Buffer.concat([x.update(b), x.final()]));
    },
    gcmEncrypt: (k, iv, aad, pt) => {
      const g = crypto.createCipheriv('aes-256-gcm', k, iv);
      g.setAAD(aad);
      const ct = Buffer.concat([g.update(pt), g.final()]);
      return { ct: new Uint8Array(ct), tag: new Uint8Array(g.getAuthTag()) };
    },
    gcmDecrypt: (k, iv, aad, ct, tag) => {
      try {
        const g = crypto.createDecipheriv('aes-256-gcm', k, iv);
        g.setAAD(aad);
        g.setAuthTag(tag);
        return new Uint8Array(Buffer.concat([g.update(ct), g.final()]));
      } catch (e) {
        throw new BwError('암호문 검증(AES-GCM)에 실패했습니다', 1);
      }
    },
    random: (n) => new Uint8Array(crypto.randomBytes(n)),
  });
  return COSE;
}

/** cose.js 의 일반 오류를 BwError 로 */
function coseCall(fn) {
  try {
    return fn();
  } catch (e) {
    throw e instanceof BwError ? e : new BwError(e.message, 1);
  }
}

/** 사용자 키 · 항목 키 바이트를 키 객체로. 64바이트는 예전 형식, 65바이트 이상은 v2(COSE 키) */
function keyFromBytes(buf) {
  return buf.length === 64 ? symKey(buf) : coseCall(() => cose().parseKeyBytes(new Uint8Array(buf)));
}

/** 항목 키 암호문을 풀어 키 객체로. 형식 7 은 내용 형식(COSE 키 · 예전 형식 키)에 따라 가른다 */
function unwrapKey(enc, key) {
  if (String(enc).startsWith('7.')) {
    const r = coseCall(() => cose().decrypt(enc, key));
    return r.format === 'cose-key' ? coseCall(() => cose().parseCoseKey(r.data)) : symKey(Buffer.from(r.data));
  }
  return symKey(decrypt(enc, key));
}

/** 새 항목 키(64바이트)를 사용자 키로 감싼다. v2 사용자 키면 형식 7(legacy-key) */
const wrapKey = (raw, key) => (key.kind === 'xaes' ? coseCall(() => cose().wrapLegacyKey(new Uint8Array(raw), key)) : encrypt(raw, key));

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** 마스터 키를 HKDF-Expand(extract 없음)로 늘린 키 */
function stretch(mk) {
  const expand = (info) => hmac(mk, Buffer.concat([Buffer.from(info), Buffer.from([1])]));
  return { kind: 'legacy', enc: expand('enc'), mac: expand('mac') };
}

/**
 * EncString 복호화. 형식 2 는 MAC 을 먼저 확인하고, 형식 7(v2)은 cose.js 로 푼다. 검증 실패 · 모르는 형식이면 값을 쓰지 않고 예외
 * @param {string} enc "2.iv|ct|mac"
 * @return {Buffer}
 */
function decrypt(enc, key) {
  if (String(enc).startsWith('7.')) {
    return Buffer.from(coseCall(() => cose().decrypt(enc, key)).data);
  }
  if (key.kind === 'xaes') {
    throw new BwError('형식 2 암호문에 v2 키를 쓸 수 없습니다', 1);
  }
  const m = /^(\d+)\.([^|]+)\|([^|]+)\|([^|]+)$/.exec(String(enc));
  if (!m) {
    const t = /^(\d+)\./.exec(String(enc));
    throw new BwError(t ? `지원하지 않는 암호문 형식입니다 (형식 ${t[1]})` : '암호문 형식이 아닙니다', 1);
  }
  if (m[1] !== '2') {
    throw new BwError(`지원하지 않는 암호문 형식입니다 (형식 ${m[1]})`, 1);
  }
  const iv = Buffer.from(m[2], 'base64');
  const ct = Buffer.from(m[3], 'base64');
  const mac = Buffer.from(m[4], 'base64');
  const calc = hmac(key.mac, Buffer.concat([iv, ct]));
  if (iv.length !== 16 || mac.length !== 32 || !crypto.timingSafeEqual(calc, mac)) {
    throw new BwError('암호문 검증(MAC)에 실패했습니다', 1);
  }
  const d = crypto.createDecipheriv('aes-256-cbc', key.enc, iv);
  return Buffer.concat([d.update(ct), d.final()]);
}

/** EncString 을 문자열로. 값이 없으면 빈 문자열 */
function decStr(enc, key) {
  return enc ? decrypt(enc, key).toString('utf8') : '';
}

/** EncString 암호화(형식 2) */
function encrypt(plain, key) {
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', key.enc, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return `2.${iv.toString('base64')}|${ct.toString('base64')}|${hmac(key.mac, Buffer.concat([iv, ct])).toString('base64')}`;
}

/** 문자열을 EncString 으로. 빈 값은 null */
const encStr = (s, key) => {
  if (!s) {
    return null;
  }
  return key.kind === 'xaes' ? coseCall(() => cose().encryptText(s, key)) : encrypt(Buffer.from(s, 'utf8'), key);
};

// Bitwarden 서버의 칸 한도(암호화한 문자열 길이). 넘으면 서버가 400 으로 거부한다(macOS bw.js 와 같음).
// 메모 · 웹사이트 · 이름은 저장 때 한도(메모 256자, 웹사이트 256바이트)가 더 작아 넘지 않는다
const BW_MAX_PW = 5000;
const BW_MAX_USER = 1000;

// 긴 암호 나누기(macOS bw.js 와 같음). 암호 칸 하나에 들어가지 않는 암호는 앞부분을 암호 칸에, 나머지를 숨김 사용자 지정 칸
// keyring-pw-2, keyring-pw-3, … 에 차례로 넣는다. keyring-pw-sha 에 전체 값의 SHA-256(base64)을 두어 폰 · 웹 금고에서 암호 칸만 고친 경우를 가린다.
// 메모 끝에는 폰 · 웹 금고에서 보는 사람을 위한 안내(PW_NOTE)를 붙이고, 받을 때 떼어 낸다
const PW_PART = 'keyring-pw-';
const PW_SHA = 'keyring-pw-sha';
const PW_PART_BYTES = 3000;
const PW_MAX_PARTS = 20;
const PW_NOTE = '[agent-keyring] 암호가 길어 나눠 저장함: 암호 칸 값 뒤에 숨김 칸 keyring-pw-2, keyring-pw-3 … 의 값을 차례로 이어 붙인 것이 전체 암호. 이 안내와 숨김 칸은 키링 동기화가 관리함';
const PW_NOTE_RE = /(?:\n\n)?\[agent-keyring\] 암호가 길어 나눠 저장함:[\s\S]*$/;

const sha256b64 = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('base64');

/** 칸 하나에 들어가면 [pw], 아니면 UTF-8 PW_PART_BYTES 바이트 이하 조각들(글자 중간에서 자르지 않음) */
function splitPw(pw, k) {
  const enc = encStr(pw, k);
  if (!enc || enc.length <= BW_MAX_PW) {
    return [pw];
  }
  const parts = [];
  let cur = '';
  let n = 0;
  Array.from(pw).forEach((ch) => {
    const b = Buffer.byteLength(ch, 'utf8');
    if (n + b > PW_PART_BYTES && cur) {
      parts.push(cur);
      cur = '';
      n = 0;
    }
    cur += ch;
    n += b;
  });
  parts.push(cur);
  return parts;
}

/** 우리가 쓰는 숨김 칸인지(이름을 풀어 봄) */
const isPwField = (x, k) => decStr(x.name, k).startsWith(PW_PART);

/** 나눈 암호의 숨김 칸(조각 2번부터 + 검사값). 나누지 않았으면 [] */
function pwFields(parts, pw, k) {
  if (parts.length < 2) {
    return [];
  }
  return parts.slice(1).map((p, i) => ({ type: 1, name: encStr(`${PW_PART}${i + 2}`, k), value: encStr(p, k), linkedId: null }))
    .concat([{ type: 1, name: encStr(PW_SHA, k), value: encStr(sha256b64(pw), k), linkedId: null }]);
}

/** Bitwarden 메모: 나눈 암호면 안내를 덧붙인다 */
const noteText = (memo, split) => (split ? (memo ? `${memo}\n\n${PW_NOTE}` : PW_NOTE) : memo);

/** 항목의 전체 암호. 숨김 칸 조각을 이어 붙이고, 검사값이 맞지 않으면(암호 칸만 고침) 암호 칸 값 */
function cipherPw(c, k) {
  const pw = decStr(c.password, k);
  const fields = (c.fields || []).map((x) => ({ name: decStr(x.name, k), value: decStr(x.value, k) }));
  const parts = fields.filter((x) => x.name.startsWith(PW_PART) && /^\d+$/.test(x.name.slice(PW_PART.length)))
    .sort((a, b) => Number(a.name.slice(PW_PART.length)) - Number(b.name.slice(PW_PART.length)));
  const sha = fields.find((x) => x.name === PW_SHA);
  if (!parts.length || !sha) {
    return pw;
  }
  const full = pw + parts.map((x) => x.value).join('');
  return sha256b64(full) === sha.value ? full : pw;
}

/** 항목의 메모(나눈 암호 안내를 뗌) */
const cipherMemo = (c, k) => decStr(c.notes, k).replace(PW_NOTE_RE, '');

/** 한도를 넘으면 오류(limit). 서버에 보내기 전에 확인해 매 동기화 실패로 남지 않게 한다 */
function checkLimits(user, pw, encUser, parts) {
  const fail = (m) => {
    const e = new BwError(m, 1);
    e.limit = true;
    throw e;
  };
  if (encUser && encUser.length > BW_MAX_USER) {
    fail(`사용자 이름 ${Buffer.byteLength(user, 'utf8')}바이트. Bitwarden 은 암호화 뒤 ${BW_MAX_USER}자(원문 약 ${Math.floor((BW_MAX_USER - 80) * 3 / 4)}바이트)까지 받음`);
  }
  if (parts.length > PW_MAX_PARTS) {
    fail(`암호 ${Buffer.byteLength(pw, 'utf8')}바이트. 나눠 담을 수 있는 크기(${PW_MAX_PARTS * PW_PART_BYTES}바이트)를 넘음`);
  }
}

/** 로그인 항목의 URI 한 칸. 공식 클라이언트는 uriChecksum 이 맞지 않는 URI 를 버리므로 함께 넣는다(macOS bw.js 와 같음) */
const uriEntry = (site, key) => ({
  uri: encStr(site, key), uriChecksum: encStr(crypto.createHash('sha256').update(site, 'utf8').digest('base64'), key), match: null,
});

// ── 설정 · HTTP ─────────────────────────────────────────────

/** config.json 의 bitwarden 설정. 기기 ID 가 없으면 만들어 저장한다 */
function config() {
  const c = readConfig();
  const bw = c.bitwarden || {};
  if (!bw.server) {
    throw new BwError('Bitwarden 서버 주소가 설정되지 않았습니다. "keyring.js bitwarden setup" 으로 설정하십시오.', 1);
  }
  if (!bw.deviceId) {
    bw.deviceId = crypto.randomUUID();
    c.bitwarden = bw;
    writeConfig(c);
  }
  return { server: bw.server, folder: bw.folder || 'keyring', extraFolders: Array.isArray(bw.extraFolders) ? bw.extraFolders : [], deviceId: bw.deviceId };
}

/** 서버 주소에서 API · identity 주소 (macOS bw.js urls 와 같음) */
function urls(server) {
  const s = String(server).trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+/.test(s)) {
    throw new BwError(`Bitwarden 서버 주소는 https:// 로 시작해야 합니다: ${s}`, 1);
  }
  const cloud = /^https:\/\/(?:vault\.)?bitwarden\.(com|eu)$/.exec(s);
  if (cloud) {
    return { api: `https://api.bitwarden.${cloud[1]}`, identity: `https://identity.bitwarden.${cloud[1]}` };
  }
  return { api: `${s}/api`, identity: `${s}/identity` };
}

/**
 * 웹 금고의 API 키 화면 주소. bitwarden.com · bitwarden.eu 는 vault 주소, 자체 서버는 그 주소 (macOS bw.js apiKeyPage 와 같음)
 * @param {string} server
 * @return {string}
 */
function apiKeyPage(server) {
  let s = String(server || '').trim().replace(/\/+$/, '');
  const cloud = /^https:\/\/(?:vault\.)?bitwarden\.(com|eu)$/.exec(s);
  if (cloud) {
    s = `https://vault.bitwarden.${cloud[1]}`;
  }
  return `${s || 'https://vault.bitwarden.com'}/#/settings/security/security-keys`;
}

/** 응답 필드. camelCase · PascalCase 둘 다 본다 */
function f(o, k) {
  if (!o) {
    return undefined;
  }
  return o[k] !== undefined ? o[k] : o[k[0].toUpperCase() + k.slice(1)];
}

/**
 * HTTPS 요청. 연결을 재사용하지 않는다(agent: false). fetch 는 연결을 붙잡아 명령이 몇 초 늦게 끝난다.
 * 자체 서명 서버의 인증서는 KS_BW_CACERT(macOS bw.js 와 같음)
 * @return {Promise<{status: number, body: *}>}
 */
function http(method, url, opt = {}) {
  const headers = {
    Accept: 'application/json', 'Device-Type': DEVICE_TYPE, 'Bitwarden-Client-Name': 'cli', 'Bitwarden-Client-Version': CLIENT_VERSION,
  };
  let body;
  if (opt.token) {
    headers.Authorization = `Bearer ${opt.token}`;
  }
  if (opt.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8';
    body = new URLSearchParams(opt.form).toString();
  } else if (opt.json) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    body = JSON.stringify(opt.json);
  }
  if (body !== undefined) {
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  const ca = process.env.KS_BW_CACERT ? fs.readFileSync(process.env.KS_BW_CACERT) : undefined;
  return new Promise((resolve, reject) => {
    const fail = (why) => reject(new BwError(`Bitwarden 서버에 연결하지 못했습니다 (${why})`, 2));
    let req;
    try {
      req = require('https').request(url, { method, headers, agent: false, ca, timeout: 20000 }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', (e) => fail(e.code || e.message));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = text;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch (e) {
            // JSON 이 아니면 문자열 그대로
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      });
    } catch (e) {
      fail(e.code || e.message);
      return;
    }
    req.on('timeout', () => req.destroy(new Error('시간 초과')));
    req.on('error', (e) => fail(e.code || e.message));
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function errText(res) {
  const b = res.body || {};
  const em = f(b, 'errorModel');
  const m = f(b, 'message') || f(b, 'error_description') || (em && f(em, 'message')) || f(b, 'error');
  return `${res.status}${m ? ` ${typeof m === 'string' ? m : JSON.stringify(m)}` : ''}`;
}

/** API 키로 접근 토큰을 새로 받는다. {t, exp(초)} */
async function requestToken(base, conf, u) {
  const api = base.get(API_ITEM, true);
  if (!api || !api.user || !api.pw) {
    throw new BwError(`Bitwarden API 키가 없습니다(${PREFIX}${API_ITEM}). "keyring.js bitwarden setup" 으로 입력하십시오.`, 4);
  }
  const res = await http('POST', `${u.identity}/connect/token`, {
    form: {
      grant_type: 'client_credentials', scope: 'api', client_id: api.user, client_secret: api.pw,
      deviceType: DEVICE_TYPE, deviceIdentifier: conf.deviceId, deviceName: 'agent-keyring',
    },
  });
  const t = f(res.body, 'access_token');
  if (res.status !== 200 || !t) {
    throw new BwError(`Bitwarden 로그인에 실패했습니다 (${errText(res)}). API 키를 확인하십시오.`, 1);
  }
  return { t, exp: Math.floor(Date.now() / 1000) + (Number(f(res.body, 'expires_in')) || 3600) };
}

let TOKEN = null;

/** 접근 토큰. 로그인 횟수 제한에 걸리지 않게 만료 1분 전까지 바탕 저장소(keyring/KS_BW_TOKEN, 사용자 이름 = 만료 시각)에 두고 다시 쓴다 */
async function accessToken(base, conf, u, fresh) {
  if (!fresh) {
    if (TOKEN) {
      return TOKEN;
    }
    const c = base.get(TOKEN_ITEM, true);
    if (c && Number(c.user) > Date.now() / 1000 + 60) {
      TOKEN = c.pw;
      return TOKEN;
    }
  }
  const r = await requestToken(base, conf, u);
  try {
    base.save(TOKEN_ITEM, { user: String(r.exp), pw: r.t, site: '', memo: 'agent-keyring 내부 항목: Bitwarden 접근 토큰' });
  } catch (e) {
    // 저장하지 못해도 이 명령에서는 그대로 쓴다
  }
  TOKEN = r.t;
  return TOKEN;
}

/** API 요청. 토큰이 거부되면(401) 한 번 새로 받아 다시 보낸다 */
async function api(base, conf, u, method, pathAndQuery, opt = {}) {
  const go = async (fresh) => http(method, `${u.api}${pathAndQuery}`, Object.assign({}, opt, { token: await accessToken(base, conf, u, fresh) }));
  const res = await go(false);
  return res.status === 401 ? go(true) : res;
}

/** 금고를 받아 keyring 폴더 항목이 들어 있을 수 있는 로그인 항목만 로컬 사본 형식으로 줄인다(암호문 그대로) */
async function fetchVault(base, conf, u) {
  const res = await api(base, conf, u, 'GET', '/sync?excludeDomains=true');
  if (res.status !== 200 || !res.body) {
    throw new BwError(`금고를 받지 못했습니다 (${errText(res)})`, 1);
  }
  const profile = f(res.body, 'profile') || {};
  return {
    version: 1,
    server: conf.server,
    email: f(profile, 'email'),
    userId: f(profile, 'id'),
    userKey: f(profile, 'key'),
    folders: (f(res.body, 'folders') || []).map((x) => ({ id: f(x, 'id'), name: f(x, 'name') })),
    ciphers: (f(res.body, 'ciphers') || [])
      .filter((c) => f(c, 'type') === 1 && !f(c, 'deletedDate') && !f(c, 'organizationId') && f(c, 'folderId'))
      .map((c) => {
        const l = f(c, 'login') || {};
        const uris = f(l, 'uris') || [];
        return {
          id: f(c, 'id'), folderId: f(c, 'folderId'), key: f(c, 'key') || null, name: f(c, 'name'), notes: f(c, 'notes') || null,
          username: f(l, 'username') || null, password: f(l, 'password') || null, uri: uris.length ? f(uris[0], 'uri') : null,
          // 사용자 지정 칸(나눈 암호의 조각이 들어 있을 수 있음. 암호문 그대로)
          fields: (f(c, 'fields') || []).map((x) => ({ name: f(x, 'name') || null, value: f(x, 'value') || null })),
          revisionDate: f(c, 'revisionDate'),
        };
      }),
    fetched: nowIso(),
  };
}

function loadVault() {
  try {
    return JSON.parse(fs.readFileSync(vaultFile(), 'utf8'));
  } catch (e) {
    throw new BwError('Bitwarden 금고를 아직 받지 않았습니다. "keyring.js bitwarden setup" 으로 잠금 해제하십시오.', 4);
  }
}

/** 로컬 사본은 고른 폴더(keyring + extraFolders)의 항목만 남겨 저장한다(폴더 목록은 폴더 선택에 쓰려고 모두 둔다) */
function saveVault(v, key, conf) {
  const folders = selectedFolders(v, key, conf);
  const trimmed = Object.assign({}, v, { ciphers: (v.ciphers || []).filter((c) => folders[c.folderId]) });
  ensureDir(path.dirname(vaultFile()));
  writeFileAtomic(vaultFile(), JSON.stringify(trimmed), 0o600);
}

/** 저장된 사용자 키. 없으면 종료 코드 4 */
function userKey(base) {
  const k = base.get(KEY_ITEM, true);
  if (!k || !k.pw) {
    throw new BwError('Bitwarden 잠금 해제가 필요합니다. "keyring.js bitwarden setup" 으로 마스터 암호를 입력하십시오.', 4);
  }
  return keyFromBytes(Buffer.from(k.pw, 'base64'));
}

/** 폴더 ID -> { name, primary, rank }. keyring 폴더(rank 0)와 고른 다른 폴더(extraFolders 순서) (macOS bw.js 와 같음) */
function selectedFolders(vault, key, conf) {
  const out = {};
  (vault.folders || []).forEach((x) => {
    let name;
    try {
      name = decStr(x.name, key);
    } catch (e) {
      return;
    }
    if (name === conf.folder) {
      out[x.id] = { name, primary: true, rank: 0 };
    } else if (conf.extraFolders.includes(name)) {
      out[x.id] = { name, primary: false, rank: conf.extraFolders.indexOf(name) + 1 };
    }
  });
  return out;
}

/** 다른 폴더 항목의 키링 이름(macOS bw.js derivedName 과 같음) */
function derivedName(title, id) {
  const n = String(title).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (n && !n.startsWith('KS_')) {
    return n;
  }
  return `ITEM_${String(id).replace(/[^0-9a-fA-F]/g, '').slice(0, 8).toUpperCase()}`;
}

/**
 * 로컬 사본에서 키링 항목들(macOS bw.js vaultItems 와 같은 규칙). 우선순위: keyring 폴더 > 다른 폴더(고른 순서).
 * keyring 폴더는 이름 규칙에 맞는 것만, 같은 이름이 여럿이면 빼고 알린다. 다른 폴더는 이름을 바꾸고, 겹치면 _2, _3 을 붙인다
 */
function vaultItems(vault, key, conf) {
  const folders = selectedFolders(vault, key, conf);
  const items = {};
  const dup = new Set();
  let skipped = 0;
  const entries = [];
  for (const c of vault.ciphers || []) {
    const f = folders[c.folderId];
    if (!f) {
      continue;
    }
    const k = c.key ? unwrapKey(c.key, key) : key;
    entries.push({ c, k, f, title: decStr(c.name, k) });
  }
  entries.filter((e) => e.f.primary).forEach((e) => {
    const name = e.title.startsWith(PREFIX) ? e.title.slice(PREFIX.length) : e.title;
    if (!NAME_RE.test(name) || name.startsWith('KS_')) {
      skipped++;
      return;
    }
    if (items[name]) {
      dup.add(name);
      return;
    }
    items[name] = { cipher: e.c, key: e.k, folder: e.f.name, primary: true };
  });
  dup.forEach((n) => delete items[n]);
  entries.filter((e) => !e.f.primary)
    .sort((a, b) => a.f.rank - b.f.rank || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0) || (a.c.id < b.c.id ? -1 : 1))
    .forEach((e) => {
      const base = derivedName(e.title, e.c.id);
      let name = base;
      for (let i = 2; items[name] || dup.has(name); i++) {
        name = `${base}_${i}`;
      }
      items[name] = { cipher: e.c, key: e.k, folder: e.f.name, primary: false };
    });
  return { items, skipped, dup: Array.from(dup).sort() };
}

/** keyring 폴더 밖 항목은 바꾸지 않는다 */
function ensureWritable(it, name) {
  if (it && !it.primary) {
    throw new BwError(`${PREFIX}${name} 은 ${it.folder} 폴더 항목이라 키링에서 바꾸지 않습니다. Bitwarden 앱에서 고치십시오.`, 1);
  }
}

// ── 잠금 해제 · 받기 ────────────────────────────────────────

/**
 * Argon2id 마스터 키(32바이트). 솔트는 이메일의 SHA-256, m 은 KiB.
 * 노드에 내장 Argon2(crypto.argon2Sync)가 있으면 쓰고, 없으면 macOS 와 같은 argon2.js(순수 JavaScript, 약 3.5초 실측)
 */
function argon2Key(pass, salt, t, m, p) {
  if (typeof crypto.argon2Sync === 'function') {
    return crypto.argon2Sync('argon2id', { message: pass, nonce: salt, parallelism: p, tagLength: 32, memory: m, passes: t });
  }
  const { argon2id } = require('../../argon2.js');
  return Buffer.from(argon2id(pass, salt, { t, m, p }));
}

/**
 * 마스터 암호로 사용자 키를 풀어 바탕 저장소에 두고 금고를 받는다
 * @return {Promise<string>} 결과 한 줄
 */
async function unlock(base, pw) {
  if (!pw) {
    throw new BwError('마스터 암호가 비어 있습니다', 1);
  }
  const conf = config();
  const u = urls(conf.server);
  const vault = await fetchVault(base, conf, u);
  if (!vault.email || !vault.userKey) {
    throw new BwError('금고 응답에 계정 정보가 없습니다', 1);
  }
  const pre = await http('POST', `${u.identity}/accounts/prelogin`, { json: { email: vault.email } });
  if (pre.status !== 200) {
    throw new BwError(`KDF 설정을 받지 못했습니다 (${errText(pre)})`, 1);
  }
  const kdf = f(pre.body, 'kdf');
  const email = Buffer.from(vault.email.trim().toLowerCase(), 'utf8');
  let mk;
  if (kdf === 0) {
    mk = crypto.pbkdf2Sync(Buffer.from(pw, 'utf8'), email, f(pre.body, 'kdfIterations'), 32, 'sha256');
  } else if (kdf === 1) {
    mk = argon2Key(Buffer.from(pw, 'utf8'), crypto.createHash('sha256').update(email).digest(),
      f(pre.body, 'kdfIterations'), f(pre.body, 'kdfMemory') * 1024, f(pre.body, 'kdfParallelism'));
  } else {
    throw new BwError(`지원하지 않는 KDF 입니다 (${kdf})`, 1);
  }
  let uk;
  try {
    uk = decrypt(vault.userKey, stretch(mk));
  } catch (e) {
    throw /MAC/.test(e.message) ? new BwError('마스터 암호가 맞지 않습니다', 5) : e;
  }
  const userK = keyFromBytes(uk);
  base.save(KEY_ITEM, { user: vault.email, pw: uk.toString('base64'), site: '', memo: 'agent-keyring 내부 항목: Bitwarden 사용자 키' });
  saveVault(vault, userK, conf);
  const { items } = vaultItems(vault, userK, conf);
  return `잠금 해제했습니다: ${vault.email} (${conf.folder} 폴더 항목 ${Object.keys(items).length}개)`;
}

/** 저장된 사용자 키로 금고를 풀 수 있는지(키 교체 확인). 못 풀면 종료 코드 4 */
function checkKey(vault, key) {
  const c = vault.ciphers[0];
  if (!c) {
    return;
  }
  try {
    if (c.key) {
      unwrapKey(c.key, key);
    } else {
      decrypt(c.name, key);
    }
  } catch (e) {
    throw new BwError('저장된 사용자 키로 금고를 풀지 못했습니다(키 교체). "keyring.js bitwarden setup" 으로 다시 잠금 해제하십시오.', 4);
  }
}

/** 셋업 값 저장: API 키는 바탕 저장소, 서버 주소는 설정 파일 */
function saveSetup(base, server, clientId, clientSecret) {
  urls(server);
  if (!/^user\.[\w-]+$/.test(clientId)) {
    throw new BwError('client_id 는 user. 으로 시작합니다', 1);
  }
  const old = base.get(API_ITEM, true);
  const secret = clientSecret || (old && old.user === clientId ? old.pw : '');
  if (!secret) {
    throw new BwError('client_secret 을 입력하십시오', 1);
  }
  base.save(API_ITEM, { user: clientId, pw: secret, site: '', memo: 'agent-keyring 내부 항목: Bitwarden API 키' });
  // API 키가 바뀌었을 수 있으므로 저장해 둔 접근 토큰은 버린다
  base.remove(TOKEN_ITEM);
  TOKEN = null;
  const c = readConfig();
  c.bitwarden = Object.assign({}, c.bitwarden, { server: server.trim().replace(/\/+$/, '') });
  writeConfig(c);
}

// ── 쓰기(온라인에서만) ──────────────────────────────────────

/** 서버에 쓰기 위한 준비: 사용자 키 · 최신 금고(로컬 사본도 바꿈) · keyring 폴더 항목 */
async function session(base) {
  const conf = config();
  const u = urls(conf.server);
  const key = userKey(base);
  const vault = await fetchVault(base, conf, u);
  checkKey(vault, key);
  saveVault(vault, key, conf);
  const r = vaultItems(vault, key, conf);
  return { base, conf, u, key, vault, items: r.items, skipped: r.skipped, dup: r.dup };
}

/** keyring 폴더 ID. 없으면 만든다 */
async function folderId(s) {
  const found = (s.vault.folders || []).find((x) => {
    try {
      return decStr(x.name, s.key) === s.conf.folder;
    } catch (e) {
      return false;
    }
  });
  if (found) {
    return found.id;
  }
  const res = await api(s.base, s.conf, s.u, 'POST', '/folders', { json: { name: encStr(s.conf.folder, s.key) } });
  if (res.status !== 200 || !f(res.body, 'id')) {
    throw new BwError(`${s.conf.folder} 폴더를 만들지 못했습니다 (${errText(res)})`, 1);
  }
  return f(res.body, 'id');
}

/** camelCase 로 맞춘 객체(Vaultwarden 예전 버전은 PascalCase) */
function camel(o) {
  if (Array.isArray(o)) {
    return o.map(camel);
  }
  if (o && typeof o === 'object') {
    const out = {};
    Object.keys(o).forEach((k) => {
      out[k[0].toLowerCase() + k.slice(1)] = camel(o[k]);
    });
    return out;
  }
  return o;
}

/** 서버의 항목 전체(다루지 않는 칸 포함). 고칠 때 다른 칸을 잃지 않게 받은 그대로 다시 보낸다 */
async function fullCipher(s, id) {
  const res = await api(s.base, s.conf, s.u, 'GET', `/ciphers/${id}`);
  if (res.status !== 200 || !res.body) {
    throw new BwError(`항목을 받지 못했습니다 (${errText(res)})`, 1);
  }
  return camel(res.body);
}

async function putCipher(s, method, pathOnly, body) {
  // encryptedFor: 이 계정의 사용자 키로 암호화했음을 알린다(서버가 확인)
  const res = await api(s.base, s.conf, s.u, method, pathOnly, { json: Object.assign({}, body, { encryptedFor: s.vault.userId }) });
  if (res.status !== 200) {
    throw new BwError(`Bitwarden 에 저장하지 못했습니다 (${errText(res)})`, 1);
  }
}

/**
 * 항목 하나를 서버에 쓴다. 같은 이름이 있으면 고치고(다른 칸 · 항목 키 유지, 암호가 바뀌면 암호 기록에 남김), 없으면 새 항목 키로 만든다
 * @return {Promise<boolean>} 고쳤으면 true
 */
async function putItem(s, name, item) {
  // 암호화된 값(ks1:)은 서버로 보내지 않는다(암호화하기 전에 확인)
  vault.assertPlain(name, item.pw);
  const now = new Date().toISOString();
  const old = s.items[name];
  ensureWritable(old, name);
  const user = item.user || '';
  const site = item.site || '';
  const memo = item.memo || '';
  if (old) {
    const c = await fullCipher(s, old.cipher.id);
    const k = old.key;
    const login = c.login || {};
    const oldPw = cipherPw(old.cipher, k);
    if (oldPw && oldPw !== item.pw) {
      // 칸 하나에 들어가지 않는 예전 값은 암호 기록에 남기지 않는다(기록 칸도 같은 한도)
      const h = encStr(oldPw, k);
      if (h.length <= BW_MAX_PW) {
        c.passwordHistory = [{ password: h, lastUsedDate: now }].concat(c.passwordHistory || []).slice(0, 5);
      }
      login.passwordRevisionDate = now;
    }
    const parts = splitPw(item.pw, k);
    login.username = encStr(user, k);
    checkLimits(user, item.pw, login.username, parts);
    login.password = encStr(parts[0], k);
    // 사용자가 더한 다른 사용자 지정 칸은 그대로 두고 우리 숨김 칸만 바꾼다
    c.fields = (c.fields || []).filter((x) => !isPwField(x, k)).concat(pwFields(parts, item.pw, k));
    const uris = login.uris || [];
    login.uris = site ? [Object.assign({}, uris[0] || {}, uriEntry(site, k), { match: uris[0] ? uris[0].match : null })].concat(uris.slice(1)) : uris.slice(1);
    c.login = login;
    c.notes = encStr(noteText(memo, parts.length > 1), k);
    c.lastKnownRevisionDate = c.revisionDate;
    // 응답의 data(고치기 전 칸을 담은 JSON)를 그대로 보내면 서버가 login · notes 대신 그 값을 써서 수정이 반영되지 않는다
    delete c.data;
    await putCipher(s, 'PUT', `/ciphers/${c.id}`, c);
    return true;
  }
  // 새 항목 키(64바이트)를 사용자 키로 감싸 두고, 칸은 항목 키로 암호화(공식 클라이언트와 같은 형식)
  const raw = crypto.randomBytes(64);
  const k = symKey(raw);
  const parts = splitPw(item.pw, k);
  const login = { username: encStr(user, k), password: encStr(parts[0], k), uris: site ? [uriEntry(site, k)] : [], totp: null };
  checkLimits(user, item.pw, login.username, parts);
  await putCipher(s, 'POST', '/ciphers', {
    type: 1, folderId: await folderId(s), key: wrapKey(raw, s.key), name: encStr(PREFIX + name, k), notes: encStr(noteText(memo, parts.length > 1), k),
    favorite: false, reprompt: 0, login, fields: pwFields(parts, item.pw, k),
  });
  return false;
}

// ── 연결 해지 ───────────────────────────────────────────────

/**
 * 이 기기의 Bitwarden 연결을 끊는다(macOS bw.js disconnect 와 같음): 바탕 저장소의 내부 항목(API 키 · 사용자 키 · 접근 토큰),
 * 로컬 사본, 설정의 bitwarden 부분을 지운다. Bitwarden 금고의 항목은 그대로 둔다
 * @return {string[]} 결과 줄
 */
function disconnect(base) {
  const removed = [API_ITEM, KEY_ITEM, TOKEN_ITEM].filter((n) => {
    try {
      return base.remove(n);
    } catch (e) {
      return false;
    }
  });
  TOKEN = null;
  [vaultFile(), baseFile()].forEach((x) => {
    try {
      fs.unlinkSync(x);
    } catch (e) {
      // 없으면 그대로
    }
  });
  const c = readConfig();
  delete c.bitwarden;
  writeConfig(c);
  return [`Bitwarden 연결을 해지했습니다. 지운 내부 항목: ${removed.length ? removed.map((n) => PREFIX + n).join(', ') : '없음'}, 로컬 사본 · 기준 상태 · 설정`,
    '바탕 저장소의 항목과 Bitwarden 금고의 항목은 그대로입니다. API 키를 더 쓰지 않으려면 Bitwarden 웹 금고에서 API 키를 교체(Rotate)하십시오.'];
}

// ── 동기화할 폴더 ───────────────────────────────────────────

/**
 * 폴더 선택에 쓸 정보: keyring 을 뺀 금고의 폴더 이름(가나다순)과 지금 고른 폴더. 오프라인이면 로컬 사본의 폴더 목록
 * @return {Promise<{names: string[], selected: string[], primary: string, offline: boolean, ctx: Object}>}
 */
async function folderChoices(base) {
  const conf = config();
  const u = urls(conf.server);
  const key = userKey(base);
  let vault;
  let offline = false;
  try {
    vault = await fetchVault(base, conf, u);
  } catch (e) {
    if (e.ksCode !== 2) {
      throw e;
    }
    vault = loadVault();
    offline = true;
  }
  const names = [];
  (vault.folders || []).forEach((x) => {
    try {
      const n = decStr(x.name, key);
      if (n !== conf.folder && !names.includes(n)) {
        names.push(n);
      }
    } catch (e) {
      // 풀 수 없는 폴더 이름은 뺀다
    }
  });
  names.sort((a, b) => a.localeCompare(b));
  return { names, selected: conf.extraFolders.filter((n) => names.includes(n)), primary: conf.folder, offline, ctx: { vault, key } };
}

/** 고른 폴더를 config.json 의 extraFolders 에 쓰고 로컬 사본을 다시 저장한다. 결과 줄 */
function applyFolders(choices, picked) {
  const c = readConfig();
  c.bitwarden = Object.assign({}, c.bitwarden, { extraFolders: picked });
  writeConfig(c);
  const conf = config();
  saveVault(choices.ctx.vault, choices.ctx.key, conf);
  const n = Object.keys(vaultItems(choices.ctx.vault, choices.ctx.key, conf).items).length;
  return `동기화할 폴더: ${[conf.folder].concat(picked).join(', ')} (항목 ${n}개)${choices.offline ? ' - 오프라인이라 저장된 사본 기준입니다. 다음 받기 때 반영됩니다.' : ''}`;
}

// ── 동기화(바탕 저장소 <-> Bitwarden, 3방향 병합) ──────────

/** 기준 상태의 값 해시 키(사용자 키에서 유도. 평문 대신 해시만 기준 파일에 둔다. macOS bw.js baseKey 와 같음) */
function baseKey(key) {
  const material = key.kind === 'xaes' ? Buffer.from(key.k) : key.raw;
  return hmac(material, Buffer.concat([Buffer.from('agent-keyring-base'), Buffer.from([1])]));
}

const valueHash = (hk, it) => hmac(hk, Buffer.from(JSON.stringify([it.user || '', it.pw || '', it.site || '', it.memo || '']), 'utf8')).toString('base64');
const timeOf = (iso) => {
  const t = Date.parse(iso || '');
  return Number.isNaN(t) ? 0 : t;
};

/** 바탕 저장소에 쓴다(수정 시각 mtime). 저장 확인까지 되면 true */
function writeLocal(base, name, item, mtime) {
  try {
    base.save(name, { user: item.user || '', pw: item.pw || '', site: item.site || '', memo: item.memo || '', mtime });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 바탕 저장소 keyring/ 항목과 Bitwarden(keyring 폴더 + 고른 다른 폴더)을 맞춘다(macOS bw.js cmdSync 와 같은 규칙).
 * keyring 폴더는 양방향(한쪽만 바뀌면 그쪽, 양쪽이 다르면 최근 수정 우선, 삭제는 다른 쪽이 그대로일 때만),
 * 다른 폴더는 Bitwarden -> 바탕 저장소 읽기 전용 사본. 기준 상태는 bitwarden/base.json(항목 ID · 수정 시각 · 값 해시)
 * 받아 쓴 항목은 원래 수정 시각 기록부(orig.json)에 (기록 직후 수정 시각, Bitwarden 수정 시각)으로 남기고, 충돌 비교에는 바탕 저장소 값의
 * 원래 수정 시각(기록부로 구함, ../../folder.js effectiveOrig)을 쓴다. 폴더에서 받은 값이 동기화가 쓴 시각이 아니라 실제로 고친 시각으로 비교되게 하기 위함이다
 * 목록에는 있지만 값을 읽지 못한 항목(store readLocal 의 unreadable)은 받지도 올리지도 지우지도 않는다(Bitwarden 휴지통으로 옮기지 않음). 기준은 그대로 둔다.
 * 기록부에 ro 가 붙은 항목(읽기 전용 사본)은 keyring 폴더에 올리지 않는다(폴더 선택을 뺀 뒤 사본이 남았거나 base.json 을 잃었을 때 개인 금고로 새지 않게).
 * 실패한 항목이 있으면 결과 줄을 담아 종료 코드 1 로 던진다
 * @param {Object} [ledger] 기록부(같은 실행의 폴더 받기와 함께 쓸 때). 없으면 orig.json 을 읽는다. 끝나면 orig.json 에 쓴다
 * @param {boolean} [noted] 읽지 못한 항목 줄을 부른 쪽이 이미 냈으면 true. 아니면 여기서 실패 줄을 내고 실패로 센다
 * @return {Promise<string[]>} 결과 줄
 */
async function sync(base, ledger, noted) {
  const s = await session(base);
  const book = ledger || readLedger();
  const { effectiveOrig } = require('./folder').lib();
  const hk = baseKey(s.key);
  let saved = null;
  try {
    saved = JSON.parse(fs.readFileSync(baseFile(), 'utf8'));
  } catch (e) {
    saved = null;
  }
  const b = saved && saved.userId === s.vault.userId ? saved.items || {} : {};
  const { items: local, unreadable } = readLocal(base);
  const remote = {};
  Object.keys(s.items).forEach((n) => {
    const { cipher: c, key: k, primary, folder } = s.items[n];
    remote[n] = {
      user: decStr(c.username, k), pw: cipherPw(c, k), site: decStr(c.uri, k), memo: cipherMemo(c, k),
      rev: c.revisionDate, id: c.id, primary, folder,
    };
  });
  const next = {};
  const pushed = [];
  const out = [];
  const count = { up: 0, down: 0, delLocal: 0, delRemote: 0, conflict: 0, fail: 0 };
  const names = Array.from(new Set(Object.keys(local).concat(Object.keys(remote), Object.keys(b)))).sort();
  const pull = (n, R, why) => {
    // 밀리초까지 둔다: 같은 초에 사용자가 고친 값(초 단위 수정 시각)을 기록부가 동기화가 쓴 값으로 잘못 보지 않게
    const mtime = new Date().toISOString();
    if (writeLocal(base, n, R, mtime)) {
      // 읽기 전용 사본은 기록부에 ro 를 붙인다. 바탕 저장소에서 그 항목이 없어질 때까지 남아 폴더 파일로 내보내지 않게 한다(lib/folder.js readOnlyNames)
      book[n] = { mtime, orig: R.rev, ro: !R.primary || Boolean(book[n] && book[n].ro) || undefined };
      next[n] = { id: R.id, rev: R.rev, h: valueHash(hk, R), ro: !R.primary || undefined };
      count.down++;
      if (why) {
        out.push(why);
      }
    } else {
      count.fail++;
      out.push(`실패: ${n} 바탕 저장소에 쓰지 못했습니다`);
      if (b[n]) {
        next[n] = b[n];
      }
    }
  };
  const push = async (n, L, why) => {
    if (book[n] && book[n].ro) {
      out.push(`읽기 전용 사본이라 Bitwarden ${s.conf.folder} 폴더에 올리지 않았습니다: ${n} (필요 없으면 바탕 저장소에서 지우십시오)`);
      if (b[n]) {
        next[n] = b[n];
      }
      return;
    }
    try {
      await putItem(s, n, L);
      pushed.push(n);
      count.up++;
      if (why) {
        out.push(why);
      }
    } catch (e) {
      if (e.limit) {
        // 값을 줄이기 전에는 다시 해도 같으므로 실패로 세지 않고 알리기만 한다
        out.push(`Bitwarden 한도를 넘어 올리지 않았습니다: ${n} (${e.message}). 바탕 저장소 · 동기화 폴더에는 그대로 있습니다`);
        if (b[n]) {
          next[n] = b[n];
        }
        return;
      }
      count.fail++;
      out.push(`실패: ${n} Bitwarden 에 올리지 못했습니다 (${e.message})`);
      if (b[n]) {
        next[n] = b[n];
      }
    }
  };
  if (s.skipped) {
    out.push(`Bitwarden ${s.conf.folder} 폴더에서 이름 규칙(keyring/ 뒤 영문 대문자 · 숫자 · _)에 맞지 않아 뺀 항목 ${s.skipped}개`);
  }
  if (s.dup.length) {
    out.push(`Bitwarden ${s.conf.folder} 폴더에 같은 이름이 여럿이라 동기화하지 않은 항목: ${s.dup.join(', ')} (Bitwarden 앱에서 하나만 남기십시오)`);
  }
  if (unreadable.length && !noted) {
    out.push(unreadableLine(unreadable));
    count.fail++;
  }
  for (const n of names) {
    const L = local[n];
    const R = remote[n];
    const B = b[n];
    if (unreadable.indexOf(n) >= 0) {
      // 값을 읽지 못한 항목: 받지도 올리지도 지우지도 않는다
      if (B) {
        next[n] = B;
      }
      continue;
    }
    if (s.dup.includes(n)) {
      // 어느 항목과 맞출지 정할 수 없으므로 양쪽 모두 그대로 둔다
      if (B) {
        next[n] = B;
      }
      continue;
    }
    const hL = L ? valueHash(hk, L) : null;
    const hR = R ? valueHash(hk, R) : null;
    if (R && !R.primary) {
      // 다른 폴더: 읽기 전용 사본
      if (L && !(B && B.ro) && hL !== hR) {
        out.push(`이름이 겹쳐 ${R.folder} 폴더 항목을 받지 않았습니다: ${n} (바탕 저장소 항목 유지)`);
        continue;
      }
      if (!L || hL !== hR) {
        pull(n, R, L && B && B.ro && hL !== B.h ? `읽기 전용(${R.folder}) 항목이라 Bitwarden 값으로 되돌렸습니다: ${n}` : '');
      } else {
        next[n] = { id: R.id, rev: R.rev, h: hR, ro: true };
        // 이 판 전에 받아 둔 사본도 기록부에 ro 를 붙인다
        book[n] = Object.assign({ mtime: L.mtime, orig: L.mtime }, book[n], { ro: true });
      }
      continue;
    }
    if (B && B.ro && !R) {
      // 읽기 전용 폴더에서 빠졌거나 폴더 선택에서 뺐다
      if (L) {
        base.remove(n);
        delete book[n];
        count.delLocal++;
      }
      continue;
    }
    if (L && R) {
      if (hL === hR) {
        next[n] = { id: R.id, rev: R.rev, h: hR };
        continue;
      }
      const lChanged = !B || hL !== B.h;
      const rChanged = !B || R.rev !== B.rev;
      if (lChanged && !rChanged) {
        await push(n, L);
      } else if (!lChanged && rChanged) {
        pull(n, R);
      } else if (!lChanged && !rChanged) {
        // 기준과 같은 수정 시각인데 서버 값이 기준 해시와 다르다: 전에 올린 수정이 서버에 반영되지 않은 것이므로 바탕 저장소 값을 다시 올린다
        await push(n, L, `Bitwarden 에 반영되지 않았던 수정을 다시 올렸습니다: ${n}`);
      } else if (timeOf(effectiveOrig(L, book[n])) >= timeOf(R.rev)) {
        count.conflict++;
        await push(n, L, `충돌: ${n} 양쪽에서 바뀌어 최근 수정(바탕 저장소)을 남겼습니다. Bitwarden 값은 암호 기록에 남습니다`);
      } else {
        count.conflict++;
        pull(n, R, `충돌: ${n} 양쪽에서 바뀌어 최근 수정(Bitwarden)을 남겼습니다`);
      }
    } else if (L) {
      if (!B) {
        await push(n, L);
      } else if (hL === B.h) {
        base.remove(n);
        delete book[n];
        count.delLocal++;
      } else {
        await push(n, L, `Bitwarden 에서 지워졌지만 바탕 저장소에서 바뀐 항목이라 다시 올렸습니다: ${n}`);
      }
    } else if (R) {
      if (!B) {
        pull(n, R);
      } else if (R.rev === B.rev) {
        try {
          const res = await api(s.base, s.conf, s.u, 'PUT', `/ciphers/${R.id}/delete`);
          if (res.status !== 200 && res.status !== 204) {
            throw new BwError(errText(res), 1);
          }
          count.delRemote++;
        } catch (e) {
          count.fail++;
          out.push(`실패: ${n} Bitwarden 휴지통으로 옮기지 못했습니다 (${e.message})`);
          next[n] = B;
        }
      } else {
        pull(n, R, `바탕 저장소에서 지워졌지만 Bitwarden 에서 바뀐 항목이라 다시 받았습니다: ${n}`);
      }
    }
  }
  // 올린 항목은 새 수정 시각 · ID 로 기준을 잡는다
  if (pushed.length || count.delRemote) {
    const v2 = await fetchVault(s.base, s.conf, s.u);
    saveVault(v2, s.key, s.conf);
    const items2 = vaultItems(v2, s.key, s.conf).items;
    pushed.forEach((n) => {
      const it = items2[n];
      if (!it) {
        return;
      }
      const { cipher: c, key: k } = it;
      const hL = valueHash(hk, local[n]);
      const hR = valueHash(hk, { user: decStr(c.username, k), pw: cipherPw(c, k), site: decStr(c.uri, k), memo: cipherMemo(c, k) });
      if (hR === hL) {
        next[n] = { id: c.id, rev: c.revisionDate, h: hL };
        return;
      }
      // 서버가 받았다고 답했지만 값이 다르다. 기준을 서버 값으로 잡아 바탕 저장소 값을 그대로 두고 다음 동기화가 다시 올리게 한다
      next[n] = { id: c.id, rev: c.revisionDate, h: hR };
      count.up--;
      count.fail++;
      out.push(`실패: ${n} Bitwarden 에 올렸지만 값이 반영되지 않았습니다(바탕 저장소 값은 그대로 둠)`);
    });
  }
  ensureDir(path.dirname(baseFile()));
  writeFileAtomic(baseFile(), JSON.stringify({ version: 1, userId: s.vault.userId, synced: nowIso(), items: next }), 0o600);
  // 어디에도 없는 이름은 기록부에서 뺀다(읽지 못한 항목은 남김)
  Object.keys(book).forEach((n) => {
    if (!local[n] && !next[n] && unreadable.indexOf(n) < 0) {
      delete book[n];
    }
  });
  writeLedger(book);
  out.unshift(`동기화했습니다: 올림 ${count.up}, 받음 ${count.down}, 바탕 저장소에서 지움 ${count.delLocal}, Bitwarden 휴지통 ${count.delRemote}, 충돌 ${count.conflict}, 실패 ${count.fail} (항목 ${Object.keys(next).length}개)`);
  if (count.fail) {
    throw new BwError(out.join('\n'), 1);
  }
  return out;
}

/** 기준 상태의 항목 수(상태 표시용). 없으면 null */
function syncedCount() {
  try {
    return Object.keys(JSON.parse(fs.readFileSync(baseFile(), 'utf8')).items || {}).length;
  } catch (e) {
    return null;
  }
}

module.exports = { putItem, BwError, urls, apiKeyPage, unlock, sync, syncedCount, saveSetup, folderChoices, applyFolders, disconnect, config, loadVault, vaultFile, baseFile, decrypt, stretch, symKey };
