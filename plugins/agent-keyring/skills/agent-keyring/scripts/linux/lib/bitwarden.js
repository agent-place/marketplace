'use strict';
// Bitwarden 저장소 (config.json 의 store 가 "bitwarden"). macOS bw.js 와 같은 규칙 · 같은 로컬 사본 형식이다.
// 금고의 keyring 폴더 항목만 다룬다. 서버가 준 암호문을 설정 폴더의 bitwarden/vault.json 에 그대로 두고(평문 저장 없음), 읽을 때 필요한 칸만 복호화한다.
// 바탕 저장소(Secret Service · 암호화 파일)에는 개인 API 키(keyring/KS_BW_API, 사용자 이름 = client_id, 암호 = client_secret)와
// 복호화한 사용자 키(keyring/KS_BW_KEY)만 둔다. 마스터 암호는 저장하지 않는다.
// 암호문은 EncString 형식 2(AES-256-CBC + HMAC-SHA256)만 받고, MAC 을 먼저 확인한다. KDF 는 PBKDF2-SHA256 만 지원한다
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PREFIX, confDir, readConfig, writeConfig, writeFileAtomic, ensureDir, nowIso } = require('./common');

const NAME_RE = /^[A-Z0-9_]+$/;
const KEY_ITEM = 'KS_BW_KEY';
const API_ITEM = 'KS_BW_API';
// Bitwarden DeviceType.LinuxCLI
const DEVICE_TYPE = '25';
const CLIENT_VERSION = '2026.11.1';
const BLOCKED = '저장소가 Bitwarden 입니다. 아직 키링에서 Bitwarden 항목을 저장 · 변경 · 삭제할 수 없습니다. '
  + 'Bitwarden 앱에서 keyring 폴더의 항목을 고친 뒤 "키링 동기화해줘" 로 받으십시오.';

/** 종료 코드를 담은 오류 (1 실패, 2 네트워크, 4 잠금 해제 필요, 5 마스터 암호 틀림, 44 항목 없음) */
class BwError extends Error {
  constructor(message, code) {
    super(message);
    this.ksCode = code;
  }
}

const vaultFile = () => path.join(confDir(), 'bitwarden', 'vault.json');

// ── 암호 ────────────────────────────────────────────────────

/** 64바이트 키(암호화 32 + MAC 32) */
function symKey(buf) {
  if (buf.length !== 64) {
    throw new BwError(`키 길이가 맞지 않습니다 (${buf.length})`, 1);
  }
  return { enc: buf.subarray(0, 32), mac: buf.subarray(32) };
}

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** 마스터 키를 HKDF-Expand(extract 없음)로 늘린 키 */
function stretch(mk) {
  const expand = (info) => hmac(mk, Buffer.concat([Buffer.from(info), Buffer.from([1])]));
  return { enc: expand('enc'), mac: expand('mac') };
}

/**
 * EncString 복호화. 형식 2 만 받고 MAC 이 다르면 값을 쓰지 않고 예외
 * @param {string} enc "2.iv|ct|mac"
 * @return {Buffer}
 */
function decrypt(enc, key) {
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
  return { server: bw.server, folder: bw.folder || 'keyring', deviceId: bw.deviceId };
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

/** API 키로 접근 토큰을 받는다. 토큰은 저장하지 않는다 */
async function token(base, conf, u) {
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
  return t;
}

/** 금고를 받아 keyring 폴더 항목이 들어 있을 수 있는 로그인 항목만 로컬 사본 형식으로 줄인다(암호문 그대로) */
async function fetchVault(conf, u, tok) {
  const res = await http('GET', `${u.api}/sync?excludeDomains=true`, { token: tok });
  if (res.status !== 200 || !res.body) {
    throw new BwError(`금고를 받지 못했습니다 (${errText(res)})`, 1);
  }
  const profile = f(res.body, 'profile') || {};
  return {
    version: 1,
    server: conf.server,
    email: f(profile, 'email'),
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

function saveVault(v) {
  ensureDir(path.dirname(vaultFile()));
  writeFileAtomic(vaultFile(), JSON.stringify(v), 0o600);
}

/** 저장된 사용자 키. 없으면 종료 코드 4 */
function userKey(base) {
  const k = base.get(KEY_ITEM, true);
  if (!k || !k.pw) {
    throw new BwError('Bitwarden 잠금 해제가 필요합니다. "keyring.js bitwarden setup" 으로 마스터 암호를 입력하십시오.', 4);
  }
  return symKey(Buffer.from(k.pw, 'base64'));
}

/**
 * 로컬 사본에서 keyring 폴더의 항목들. 이름 규칙에 맞는 것만, 같은 이름이 여럿이면 뺀다 (macOS bw.js vaultItems 와 같음)
 * @return {{items: Object<string, {cipher: Object, key: Object}>, skipped: number, dup: string[]}}
 */
function vaultItems(vault, key, folderName) {
  const folder = (vault.folders || []).find((x) => {
    try {
      return decStr(x.name, key) === folderName;
    } catch (e) {
      return false;
    }
  });
  const items = {};
  const dup = new Set();
  let skipped = 0;
  if (!folder) {
    return { items, skipped, dup: [] };
  }
  for (const c of vault.ciphers || []) {
    if (c.folderId !== folder.id) {
      continue;
    }
    const k = c.key ? symKey(decrypt(c.key, key)) : key;
    const title = decStr(c.name, k);
    const name = title.startsWith(PREFIX) ? title.slice(PREFIX.length) : title;
    if (!NAME_RE.test(name) || name.startsWith('KS_')) {
      skipped++;
      continue;
    }
    if (items[name]) {
      dup.add(name);
      continue;
    }
    items[name] = { cipher: c, key: k };
  }
  dup.forEach((n) => delete items[n]);
  return { items, skipped, dup: Array.from(dup).sort() };
}

// ── 잠금 해제 · 받기 ────────────────────────────────────────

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
  const vault = await fetchVault(conf, u, await token(base, conf, u));
  if (!vault.email || !vault.userKey) {
    throw new BwError('금고 응답에 계정 정보가 없습니다', 1);
  }
  const pre = await http('POST', `${u.identity}/accounts/prelogin`, { json: { email: vault.email } });
  if (pre.status !== 200) {
    throw new BwError(`KDF 설정을 받지 못했습니다 (${errText(pre)})`, 1);
  }
  if (f(pre.body, 'kdf') !== 0) {
    throw new BwError('이 계정의 KDF 는 Argon2id 입니다. 아직 PBKDF2 계정만 지원합니다. Bitwarden 웹 금고의 보안 > 키에서 KDF 를 PBKDF2-SHA256 으로 바꾸십시오.', 1);
  }
  const mk = crypto.pbkdf2Sync(Buffer.from(pw, 'utf8'), Buffer.from(vault.email.trim().toLowerCase(), 'utf8'), f(pre.body, 'kdfIterations'), 32, 'sha256');
  let uk;
  try {
    uk = decrypt(vault.userKey, stretch(mk));
  } catch (e) {
    throw /MAC/.test(e.message) ? new BwError('마스터 암호가 맞지 않습니다', 5) : e;
  }
  symKey(uk);
  base.save(KEY_ITEM, { user: vault.email, pw: uk.toString('base64'), site: '', memo: 'agent-keyring 내부 항목: Bitwarden 사용자 키' });
  saveVault(vault);
  const { items } = vaultItems(vault, symKey(uk), conf.folder);
  return `잠금 해제했습니다: ${vault.email} (${conf.folder} 폴더 항목 ${Object.keys(items).length}개)`;
}

/**
 * 금고를 받아 로컬 사본을 바꾼다
 * @return {Promise<string[]>} 결과 줄
 */
async function pull(base) {
  const conf = config();
  const u = urls(conf.server);
  const key = userKey(base);
  const vault = await fetchVault(conf, u, await token(base, conf, u));
  const check = vault.ciphers[0];
  if (check) {
    try {
      decrypt(check.key || check.name, key);
    } catch (e) {
      throw new BwError('저장된 사용자 키로 금고를 풀지 못했습니다(키 교체). "keyring.js bitwarden setup" 으로 다시 잠금 해제하십시오.', 4);
    }
  }
  saveVault(vault);
  const { items, skipped, dup } = vaultItems(vault, key, conf.folder);
  const lines = [`받았습니다: ${conf.folder} 폴더 항목 ${Object.keys(items).length}개`];
  if (skipped) {
    lines.push(`이름 규칙에 맞지 않아 뺀 항목 ${skipped}개`);
  }
  if (dup.length) {
    lines.push(`같은 이름이 여럿이라 뺀 항목: ${dup.join(', ')}`);
  }
  return lines;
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
  const c = readConfig();
  c.bitwarden = Object.assign({}, c.bitwarden, { server: server.trim().replace(/\/+$/, '') });
  writeConfig(c);
}

function setStore(kind) {
  const c = readConfig();
  c.store = kind;
  writeConfig(c);
}

// ── 저장소 ──────────────────────────────────────────────────

/**
 * 바탕 저장소를 감싼 Bitwarden 저장소. 목록 · 조회는 로컬 사본에서 하고, KS_ 항목은 바탕 저장소로 넘긴다
 */
class BitwardenStore {
  constructor(base) {
    this.kind = 'bitwarden';
    this.base = base;
    this.notes = [];
  }

  /** keyring 폴더 항목. 알릴 것(규칙 위반 · 중복)은 this.notes 에 */
  items() {
    const conf = config();
    const r = vaultItems(loadVault(), userKey(this.base), conf.folder);
    this.notes = [];
    if (r.skipped) {
      this.notes.push(`[agent-keyring 알림] Bitwarden ${conf.folder} 폴더에 이름 규칙(영문 대문자 · 숫자 · _)에 맞지 않는 항목 ${r.skipped}개가 있어 뺐습니다`);
    }
    if (r.dup.length) {
      this.notes.push(`[agent-keyring 알림] Bitwarden ${conf.folder} 폴더에 같은 이름이 여럿이라 뺀 항목: ${r.dup.join(', ')}`);
    }
    return r.items;
  }

  list() {
    const items = this.items();
    return Object.keys(items).sort().map((n) => {
      const { cipher: c, key: k } = items[n];
      return { name: n, user: decStr(c.username, k), site: decStr(c.uri, k), memo: decStr(c.notes, k), mtime: c.revisionDate || '' };
    });
  }

  get(name, withPw) {
    if (name.startsWith('KS_')) {
      return this.base.get(name, withPw);
    }
    const it = this.items()[name];
    if (!it) {
      return null;
    }
    const { cipher: c, key: k } = it;
    const out = { name, user: decStr(c.username, k), site: decStr(c.uri, k), memo: decStr(c.notes, k), mtime: c.revisionDate || '' };
    if (withPw) {
      out.pw = decStr(c.password, k);
    }
    return out;
  }

  save(name, item) {
    if (name.startsWith('KS_')) {
      return this.base.save(name, item);
    }
    throw new BwError(BLOCKED, 1);
  }

  remove(name) {
    if (name.startsWith('KS_')) {
      return this.base.remove(name);
    }
    throw new BwError(BLOCKED, 1);
  }

  all() {
    throw new BwError('Bitwarden 저장소는 키링 동기화를 쓰지 않습니다', 1);
  }
}

module.exports = { BitwardenStore, BwError, BLOCKED, unlock, pull, saveSetup, setStore, config, loadVault, vaultFile, decrypt, stretch, symKey };
