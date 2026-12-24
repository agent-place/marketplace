'use strict';
// agent-keyring 폴더 동기화 (리눅스 · Termux). 인터넷이 닿지 않는 PC 와 사용자가 옮기는 암호화 파일(.keyring)로 항목을 주고받는다.
// 파일 형식과 병합 판정은 macOS 와 같은 ../../folder.js 를 쓰고, 여기서는 node crypto 기본 연산 · 파일 입출력 · 바탕 저장소 기록만 한다.
// 기기마다 자기 파일 하나만 쓴다(<기기 이름>.keyring). 다른 기기 파일은 읽기만 하고, 병합 결과는 바탕 저장소와 이 PC 파일에 남긴다.
// 저장 위치
//   폴더 키: 바탕 저장소의 keyring/KS_FOLDER_KEY (사용자 이름 = 키 ID, 암호 = 폴더 키 base64)
//   폴더 경로 · 기기 ID · 기기 이름: config.json 의 folder { path, device: { id, name } }. 해지하면 path 만 지운다
//   PIN 분실 초기화(lockstore.resetLost)는 folder.resetAt 을 남기고 self.keyring 을 지운다(markReset). 표시가 있는 동안 syncIn 은 폴더의
//   이 PC 예전 파일을 다른 기기 파일처럼(기준 없이) 합쳐 항목을 되찾고, syncOut 은 그 파일을 이전 기록으로 쓰지 않는다(삭제 기록을 만들지 않음).
//   그 동기화의 syncIn 이 끝났을 때만 syncOut 이 쓰고 표시를 지운다. 예전 파일이 손상돼 풀 수 없으면 되찾을 것이 없으므로 경고 줄을 내고 쓴다.
//   다른 동기화 암호로 만든 예전 파일 · 값을 읽지 못한 항목 · 저장소에 쓰지 못한 항목이 있으면 원인을 밝혀 쓰지 않는다.
//   이 실행에서 합치지 못한 이 PC 파일(손상 · 읽기 오류 · 크기 초과)을 덮어쓸 때는 먼저 folder/reset-prev-<시각>.keyring 으로 복사한다(복사하지 못하면 쓰지 않음).
//   연결된 폴더를 해지하면 표시를 지운다(초기화가 이미 해지한 뒤의 해지는 표시를 남김)
//   설정 폴더의 folder/: lock.json(감싼 폴더 키 · salt, 값 없음), self.keyring(이 PC 파일의 사본. 폴더에서 파일이 사라져도 삭제 기록 · 순번을 이음),
//     base/<기기 ID>.json(기기 파일별 병합 기준: 순번 · 항목별 값 해시), last-in(마지막으로 읽은 폴더 파일들의 수정 시각 · 크기. 자동 받기 판정용)
// 동기화 한 번은 syncIn(다른 기기 파일 -> 바탕 저장소) -> Bitwarden 동기화(연결돼 있으면) -> syncOut(바탕 저장소 -> 이 PC 파일) 순서다(keyring.js cmdSync).
// 비밀 값과 항목 이름은 폴더 파일에 평문으로 남기지 않고, 결과 줄에도 값을 쓰지 않는다
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { confDir, home, readConfig, writeConfig, dropReconnect, writeFileAtomic, ensureDir, nowIso, NAME_RE, PREFIX } = require('./common');
const { openStore, readLocal } = require('./store');
const { createFolder, FolderError, MIN_PASS } = require('../../folder.js');
const { tr } = require('./i18n');
const vault = require('./vault');

const KEY_ITEM = 'KS_FOLDER_KEY';
const DEFAULT_DIR = '~/agent-keyring';
// 읽는 파일 이름: .keyring 으로 끝나고 [A-Za-z0-9._-] 만. "._" 로 시작하는 것(USB 의 macOS 부속 파일)은 뺀다
const FILE_RE = /^[A-Za-z0-9._-]+\.keyring$/;
// 병합 기준 파일 이름으로 쓸 수 있는 기기 ID
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// 이보다 큰 파일은 키링 파일로 보지 않는다
const MAX_FILE = 32 * 1024 * 1024;

const folderDir = () => path.join(confDir(), 'folder');
const selfFile = () => path.join(folderDir(), 'self.keyring');
const lockFile = () => path.join(folderDir(), 'lock.json');
const lastInFile = () => path.join(folderDir(), 'last-in');
const baseDir = () => path.join(folderDir(), 'base');

// ── 기본 연산 ───────────────────────────────────────────────

const u8 = (b) => new Uint8Array(b.buffer, b.byteOffset, b.length);

/** folder.js 에 넣는 node 기본 연산. Argon2id 는 노드 내장(crypto.argon2Sync)이 있으면 쓰고, 없으면 macOS 와 같은 argon2.js */
const prim = {
  gcmEncrypt: (key, iv, aad, pt) => {
    const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv));
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(Buffer.from(pt)), c.final()]);
    return { ct: u8(ct), tag: u8(c.getAuthTag()) };
  },
  gcmDecrypt: (key, iv, aad, ct, tag) => {
    const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag));
    return u8(Buffer.concat([d.update(Buffer.from(ct)), d.final()]));
  },
  hmac: (key, data) => u8(crypto.createHmac('sha256', Buffer.from(key)).update(Buffer.from(data)).digest()),
  random: (n) => u8(crypto.randomBytes(n)),
  argon2id: (pass, salt, o) => {
    if (typeof crypto.argon2Sync === 'function') {
      return u8(crypto.argon2Sync('argon2id', { message: Buffer.from(pass), nonce: Buffer.from(salt), parallelism: o.p, tagLength: 32, memory: o.m, passes: o.t }));
    }
    const { argon2id } = require('../../argon2.js');
    return argon2id(pass, salt, o);
  },
};

let LIB = null;
/** 파일 형식 · 병합 판정(folder.js createFolder) */
function lib() {
  if (!LIB) {
    LIB = createFolder(prim);
  }
  return LIB;
}

// ── 파일 · 경로 ─────────────────────────────────────────────

/** "~" 로 시작하는 경로를 홈 폴더 기준으로 */
function expandHome(p) {
  const h = home();
  if (p === '~') {
    return h;
  }
  return p.startsWith('~/') ? path.join(h, p.slice(2)) : p;
}

/** 출력용 경로. 홈 폴더 아래면 "~" 로 줄인다 */
function shown(p) {
  const h = home();
  if (p === h) {
    return '~';
  }
  return p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (e) {
    return false;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

/**
 * 폴더의 .keyring 파일들(이름순). 머리말을 읽지 못하면 header 는 null
 * @return {{file: string, full: string, text: string, header: (object|null), mtime: Date, stamp: string}[]}
 */
function scan(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    return [];
  }
  const out = [];
  names.filter((n) => FILE_RE.test(n) && !n.startsWith('._')).sort().forEach((file) => {
    const full = path.join(dir, file);
    let st;
    try {
      st = fs.statSync(full);
    } catch (e) {
      return;
    }
    if (!st.isFile()) {
      return;
    }
    let text = '';
    let header = null;
    try {
      if (st.size <= MAX_FILE) {
        text = fs.readFileSync(full, 'utf8');
        header = lib().parse(text);
      }
    } catch (e) {
      header = null;
    }
    out.push({ file, full, text, header, mtime: st.mtime, stamp: `${st.mtimeMs}:${st.size}` });
  });
  return out;
}

/** 시각을 "MM-DD HH:mm"(이 PC 시간대)로 */
function shortTime(t) {
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) {
    return '-';
  }
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 키를 정렬한 JSON(본문이 바뀌었는지 비교용) */
function canon(v) {
  if (Array.isArray(v)) {
    return `[${v.map(canon).join(',')}]`;
  }
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

// ── 상태 ────────────────────────────────────────────────────

/**
 * 연결 상태. 설정의 폴더 경로 · 기기와 폴더 키가 모두 있을 때만
 * @return {{path: string, device: {id: string, name: string}, key: Uint8Array}|null}
 */
function state(store) {
  const f = readConfig().folder || {};
  if (!f.path || !f.device || !f.device.id) {
    return null;
  }
  const it = (store || openStore()).get(KEY_ITEM, true);
  if (!it || !it.pw) {
    return null;
  }
  const key = u8(Buffer.from(it.pw, 'base64'));
  if (key.length !== 32) {
    return null;
  }
  return { path: f.path, device: { id: f.device.id, name: f.device.name || os.hostname() }, key };
}

/**
 * Bitwarden 다른 폴더의 읽기 전용 사본 이름. 폴더 파일에 넣지 않고 폴더에서 받지도 않는다.
 * bitwarden/base.json 의 ro 항목과 기록부(orig.json)의 ro 항목을 합친다. 기록부의 표시는 Bitwarden 이 사본을 받을 때 붙고
 * 바탕 저장소에서 그 항목이 없어질 때까지 남는다(Bitwarden 해지 · 동기화 중간 실패 · base.json 손상 때도 사본을 내보내지 않기 위함)
 */
function readOnlyNames(ledger) {
  const b = readJson(path.join(confDir(), 'bitwarden', 'base.json'));
  const items = (b && b.items) || {};
  const book = ledger || {};
  const names = Object.keys(items).filter((n) => items[n] && items[n].ro);
  Object.keys(book).forEach((n) => {
    if (book[n] && book[n].ro && names.indexOf(n) < 0) {
      names.push(n);
    }
  });
  return names.sort();
}

/**
 * 이 PC 가 마지막으로 쓴 파일: folder/self.keyring 과 폴더의 이 PC 기기 ID 파일 가운데 순번이 가장 큰 것.
 * seq 는 풀 수 없는 파일(다른 키)까지 포함한 가장 큰 순번이다(다시 연결한 뒤에도 순번이 줄지 않게)
 * @return {{seq: number, body: (object|null), header: (object|null)}}
 */
function ownPrev(st) {
  const F = lib();
  const texts = [];
  const self = readText(selfFile());
  if (self) {
    texts.push(self);
  }
  scan(st.path).forEach((x) => {
    if (x.header && x.header.device.id === st.device.id) {
      texts.push(x.text);
    }
  });
  const out = { seq: 0, body: null, header: null };
  texts.forEach((t) => {
    let h;
    try {
      h = F.parse(t);
    } catch (e) {
      return;
    }
    if (h.device.id !== st.device.id) {
      return;
    }
    out.seq = Math.max(out.seq, h.seq);
    if (out.header && h.seq <= out.header.seq) {
      return;
    }
    try {
      const d = F.decode(t, st.key);
      out.body = d.body;
      out.header = d.header;
    } catch (e) {
      // 다른 키 · 손상된 사본은 이전 기록으로 쓰지 않는다
    }
  });
  return out;
}

/** 이 PC 파일 머리말에 넣을 감싼 폴더 키. folder/lock.json, 없으면 같은 키 ID 의 파일 머리말에서 */
function lockFor(st) {
  const F = lib();
  const kid = F.keyId(st.key);
  const saved = readJson(lockFile());
  if (saved && saved.keyId === kid) {
    return saved;
  }
  const texts = [readText(selfFile())].concat(scan(st.path).map((x) => x.text)).filter(Boolean);
  for (const t of texts) {
    try {
      const h = F.parse(t);
      if (h.lock.keyId === kid) {
        ensureDir(folderDir());
        writeFileAtomic(lockFile(), JSON.stringify(h.lock), 0o600);
        return h.lock;
      }
    } catch (e) {
      // 다음 파일
    }
  }
  throw new Error('폴더 키의 감싼 값(folder/lock.json)을 찾지 못했습니다. "keyring.js folder connect" 로 다시 연결하십시오.');
}

const readBase = (id) => {
  const b = readJson(path.join(baseDir(), `${id}.json`));
  return b && typeof b.seq === 'number' && b.items && typeof b.items === 'object' ? b : null;
};

const writeBase = (id, b) => {
  ensureDir(baseDir());
  writeFileAtomic(path.join(baseDir(), `${id}.json`), JSON.stringify({ seq: b.seq, items: b.items }), 0o600);
};

/** 마지막으로 읽은 폴더 파일들의 {파일 이름: "수정 시각:크기"} */
const readSeen = () => {
  const s = readJson(lastInFile());
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
};

const writeSeen = (seen) => {
  ensureDir(folderDir());
  writeFileAtomic(lastInFile(), JSON.stringify(seen), 0o600);
};

// ── 연결 · 해지 ─────────────────────────────────────────────

/** 입력 칸 오류. field 는 셋업 화면이 표시할 칸(path · name · pass · confirm) */
function fieldError(message, code, field) {
  const e = new FolderError(message, code);
  e.field = field;
  return e;
}

/** 폴더 칸의 경로를 절대 경로로. 비었으면 기본 폴더(~/agent-keyring) */
function resolveDir(p) {
  return path.resolve(expandHome(String(p || '').trim() || DEFAULT_DIR));
}

/** 동기화 폴더가 없으면 만든다. 같은 경로에 파일이 있거나 만들지 못하면 FolderError('format', 칸 path) */
function makeDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    throw fieldError(`폴더를 만들지 못했습니다: ${shown(dir)} (${e.code || e.message})`, 'format', 'path');
  }
  if (!isDir(dir)) {
    throw fieldError(`폴더가 아닙니다: ${shown(dir)}`, 'format', 'path');
  }
}

/**
 * 폴더를 연결한다. 폴더가 없으면 만든다. 폴더에 .keyring 파일이 없으면 confirm === pass 를 요구해 새 폴더 키를 만들고,
 * 있으면 동기화 암호로 풀리는 첫 파일의 키를 쓴다. 같은 이름 파일이 다른 기기 것이면 FolderError('name').
 * 기기 ID 는 설정에 있으면 다시 쓰고(해지 뒤 다시 연결해도 같은 파일을 이 PC 것으로 앎), 없으면 새로 만든다
 * @param {{path: string, name: string, pass: string, confirm: (string|undefined)}} o
 * @return {string[]} 결과 줄
 */
function connect(o, store) {
  const s = store || openStore();
  const F = lib();
  const pass = String(o.pass || '');
  if (Array.from(pass).length < MIN_PASS) {
    throw fieldError(`동기화 암호는 ${MIN_PASS}자 이상이어야 합니다`, 'badpass', 'pass');
  }
  const dir = resolveDir(o.path);
  const name = String(o.name || '').trim() || os.hostname();
  const c = readConfig();
  const old = c.folder || {};
  const id = (old.device && old.device.id) || crypto.randomUUID();
  makeDir(dir);
  const files = scan(dir).filter((x) => x.header);
  const mine = F.fileName(name);
  // 대소문자를 가리지 않는 파일 시스템(USB 의 FAT · exFAT, macOS · Windows 와 나눠 쓰는 폴더)에서는 대소문자만 다른 이름도 같은 파일이다
  if (files.some((x) => x.file.toLowerCase() === mine.toLowerCase() && x.header.device.id !== id)) {
    throw fieldError(`폴더에 같은 이름의 다른 기기 파일이 있습니다: ${mine}. 기기 이름을 바꾸십시오.`, 'name', 'name');
  }
  let key = null;
  let lock = null;
  if (!files.length) {
    if (o.confirm !== pass) {
      throw fieldError('암호 확인이 동기화 암호와 다릅니다', 'badpass', 'confirm');
    }
    ({ key, lock } = F.createKey(pass));
  } else {
    // 키가 다른 파일이 섞여 있으면 풀리는 첫 파일의 키를 쓴다(키 ID 마다 한 번만 시도)
    const tried = {};
    for (const x of files) {
      const l = x.header.lock;
      if (tried[l.keyId]) {
        continue;
      }
      tried[l.keyId] = true;
      try {
        key = F.openKey(pass, l);
        lock = l;
        break;
      } catch (e) {
        if (!(e instanceof FolderError)) {
          throw e;
        }
      }
    }
    if (!key) {
      throw fieldError('동기화 암호가 맞지 않습니다', 'badpass', 'pass');
    }
  }
  const kid = F.keyId(key);
  const prev = s.get(KEY_ITEM, false);
  if (!prev || prev.user !== kid) {
    // 다른 폴더 키로 만든 병합 기준은 값 해시가 맞지 않으므로 버린다
    fs.rmSync(baseDir(), { recursive: true, force: true });
  }
  s.save(KEY_ITEM, { user: kid, pw: Buffer.from(key).toString('base64'), site: '', memo: 'agent-keyring 내부 항목: 폴더 동기화 키' });
  ensureDir(folderDir());
  writeFileAtomic(lockFile(), JSON.stringify(lock), 0o600);
  c.folder = Object.assign({}, old, { path: dir, device: { id, name } });
  // PIN 분실 초기화가 남긴 폴더 경로 칸 채움은 연결했으므로 지운다
  dropReconnect(c, 'folder');
  writeConfig(c);
  return [`폴더 동기화를 연결했습니다: ${shown(dir)} (기기 이름 ${name}, ${files.length ? '폴더에 있는 파일의 동기화 암호' : '새 동기화 암호'})`];
}

/**
 * 폴더 동기화를 해지한다: 폴더 키(keyring/KS_FOLDER_KEY), 병합 기준, 설정의 폴더 경로를 지운다. 기기 ID · 기기 이름과 바탕 저장소 항목은 남긴다.
 * removeFile 이면 폴더의 이 PC 파일(기기 ID 가 이 PC 인 <기기 이름>.keyring)도 지운다
 * @return {string[]} 결과 줄
 */
function disconnect(o, store) {
  const s = store || openStore();
  const removeFile = Boolean(o && o.removeFile);
  const c = readConfig();
  const f = c.folder || {};
  const lines = ['폴더 동기화를 해지했습니다. 지운 것: 폴더 키(keyring/KS_FOLDER_KEY), 병합 기준, 설정의 폴더 경로'];
  try {
    s.remove(KEY_ITEM);
  } catch (e) {
    lines.push(`실패: ${PREFIX}${KEY_ITEM} 을 지우지 못했습니다 (${e.message})`);
  }
  fs.rmSync(baseDir(), { recursive: true, force: true });
  [lockFile(), lastInFile()].forEach((x) => fs.rmSync(x, { force: true }));
  let removed = false;
  if (removeFile && f.path && f.device && f.device.id) {
    const file = lib().fileName(f.device.name || '');
    const full = path.join(f.path, file);
    try {
      if (lib().parse(fs.readFileSync(full, 'utf8')).device.id === f.device.id) {
        fs.unlinkSync(full);
        removed = true;
        lines.push(`이 PC 파일을 폴더에서 지웠습니다: ${file}`);
      }
    } catch (e) {
      lines.push(`폴더에서 이 PC 파일을 찾지 못했습니다: ${file}`);
    }
  }
  if (c.folder) {
    // 연결된 폴더를 해지하면 PIN 분실 초기화 표시도 지운다(resetLost 는 해지 뒤 표시를 남김).
    // 연결돼 있지 않으면(초기화가 이미 해지함) 지우지 않는다: 지우면 다시 연결할 때 예전 파일을 이전 기록으로 써 초기화로 지운 항목을 삭제로 기록한다
    if (c.folder.path) {
      delete c.folder.resetAt;
    }
    delete c.folder.path;
    writeConfig(c);
  }
  lines.push(`바탕 저장소의 항목과 폴더 안의 ${removed ? '다른 기기 ' : ''}파일은 그대로입니다.`);
  return lines;
}

// ── 셋업 화면 ───────────────────────────────────────────────

/** 폴더 칸의 경로에 키링 파일(머리말을 읽을 수 있는 .keyring)이 없으면 true(폴더가 없어도). 이때 새 동기화 암호라 암호 확인 칸이 필요하다 */
function needsConfirm(p) {
  const dir = resolveDir(p);
  return !isDir(dir) || !scan(dir).some((x) => x.header);
}

/**
 * 연결된 폴더의 경로 · 기기 이름만 바꾼다(셋업 화면에서 동기화 암호를 비운 채 저장). 폴더 키 · 기기 ID 는 그대로 쓴다.
 * 폴더가 없으면 만든다. 새 폴더에 다른 폴더 키의 파일만 있으면 동기화 암호를 요구한다(FolderError, 칸 pass)
 * @param {{path: string, device: {id: string, name: string}, key: Uint8Array}} st state()
 * @param {{path: string, name: string}} o
 * @return {string[]} 결과 줄
 */
function update(st, o) {
  const F = lib();
  const dir = resolveDir(o.path);
  const name = String(o.name || '').trim() || os.hostname();
  makeDir(dir);
  const files = scan(dir).filter((x) => x.header);
  const kid = F.keyId(st.key);
  if (files.length && !files.some((x) => x.header.lock.keyId === kid)) {
    throw fieldError('폴더의 파일과 동기화 암호가 다릅니다. 동기화 암호를 입력하십시오.', 'badpass', 'pass');
  }
  const mine = F.fileName(name);
  if (files.some((x) => x.file.toLowerCase() === mine.toLowerCase() && x.header.device.id !== st.device.id)) {
    throw fieldError(`폴더에 같은 이름의 다른 기기 파일이 있습니다: ${mine}. 기기 이름을 바꾸십시오.`, 'name', 'name');
  }
  if (dir === st.path && name === st.device.name) {
    return ['폴더 동기화 설정은 그대로입니다.'];
  }
  const c = readConfig();
  c.folder = Object.assign({}, c.folder, { path: dir, device: { id: st.device.id, name } });
  writeConfig(c);
  return [`폴더 동기화 설정을 바꿨습니다: ${shown(dir)} (기기 이름 ${name})`];
}

/**
 * 기기 이름을 바꾼 뒤(update 다음 첫 동기화가 새 이름으로 쓴 뒤) 폴더에 남은 예전 이름의 이 PC 파일을 지운다(Windows Remove-KsFolderOldFile 과 같은 조건).
 * 예전 · 새 파일 이름이 다르고(대소문자만 다르면 대소문자를 가리지 않는 USB 파일 시스템에서 같은 파일이므로 지우지 않음),
 * 두 파일 머리말의 기기 ID 가 모두 이 PC 이고, 새 파일의 순번이 예전 파일보다 클 때만 지운다
 * @return {string[]} 결과 줄(지우지 않았으면 빈 배열)
 */
function removeOldFile(oldName) {
  const f = readConfig().folder || {};
  if (!f.path || !f.device || !f.device.id || !oldName) {
    return [];
  }
  const F = lib();
  const oldFile = F.fileName(oldName);
  const newFile = F.fileName(f.device.name || os.hostname());
  if (oldFile.toLowerCase() === newFile.toLowerCase()) {
    return [];
  }
  const oldFull = path.join(f.path, oldFile);
  let hOld;
  let hNew;
  try {
    hOld = F.parse(fs.readFileSync(oldFull, 'utf8'));
    hNew = F.parse(fs.readFileSync(path.join(f.path, newFile), 'utf8'));
  } catch (e) {
    return [];
  }
  if (hOld.device.id !== f.device.id || hNew.device.id !== f.device.id || !(hNew.seq > hOld.seq)) {
    return [];
  }
  try {
    fs.unlinkSync(oldFull);
  } catch (e) {
    return [`실패: 예전 이름의 이 PC 파일을 폴더에서 지우지 못했습니다: ${oldFile} (${e.code || e.message})`];
  }
  return [`예전 이름의 이 PC 파일을 폴더에서 지웠습니다: ${oldFile}`];
}

/**
 * 셋업 화면 폴더 탭의 상태 줄: "MM-DD HH:mm 동기화 / 기기 N대"(마지막 폴더 받기 · 쓰기 시각 = folder/last-in 의 수정 시각, 폴더의 기기 수).
 * 연결되지 않았으면 "연결 안 됨", 폴더 키가 없으면 "연결 안 됨 (폴더 키 없음)", 폴더에 접근할 수 없으면 "... / 폴더에 접근할 수 없음".
 * 화면에만 보이므로 창 언어(lib/i18n.js tr)로 쓴다
 */
function statusText(store) {
  const f = readConfig().folder || {};
  if (!f.path) {
    return tr('연결 안 됨');
  }
  let st = null;
  try {
    st = state(store);
  } catch (e) {
    st = null;
  }
  if (!st) {
    return tr('연결 안 됨 (폴더 키 없음)');
  }
  let when = tr('연결됨');
  try {
    when = tr('{0} 동기화', shortTime(fs.statSync(lastInFile()).mtime));
  } catch (e) {
    // 아직 동기화하지 않음
  }
  if (!isDir(st.path)) {
    return tr('{0} / 폴더에 접근할 수 없음', when);
  }
  const ids = {};
  scan(st.path).forEach((x) => {
    if (x.header) {
      ids[x.header.device.id] = true;
    }
  });
  const n = Object.keys(ids).length;
  return n === 1 ? tr('{0} / 기기 1대', when) : tr('{0} / 기기 {1}대', when, n);
}

// ── 동기화 ─────────────────────────────────────────────────

// syncIn 이 모은 밀린 값(이름 -> [{user, pw, at}]). 같은 실행의 syncOut 이 이 PC 파일의 이전 값 기록에 넣는다
let HIST = {};
// PIN 분실 초기화 표시가 있을 때 이 실행의 syncIn 결과. null 이면 syncIn 을 하지 않음, { block: [쓰지 않는 이유], merged: [합친 이 PC 파일 이름] } 이면 끝남
// (이유가 없으면 쓸 수 있음)
let RESET_IN = null;

/**
 * 폴더 받기: 폴더의 다른 기기 파일을 바탕 저장소에 반영한다. 이 PC 기기 ID 의 파일은 이름과 관계없이 빼고,
 * 같은 기기 ID 의 파일이 여럿이면 순번이 가장 큰 것 하나만 병합한다. 읽지 못한 파일은 줄만 내고 그 기기의 기준을 바꾸지 않는다.
 * 바탕 저장소에 쓴 항목은 기록부(ledger)에 (기록 직후 수정 시각, 원래 수정 시각)으로 남긴다(ledger 를 고침. 파일 저장은 부른 쪽).
 * 목록에는 있지만 값을 읽지 못한 항목(store readLocal 의 unreadable)은 병합에서 빼고 그 기준을 그대로 둔다. 목록을 읽지 못하면 예외
 * @return {{lines: string[], counts: {down: number, delLocal: number, conflict: number, fail: number}, readOnly: string[], missing: boolean, items: number}}
 */
function syncIn(store, ledger) {
  HIST = {};
  RESET_IN = null;
  const counts = { down: 0, delLocal: 0, conflict: 0, fail: 0 };
  const res = { lines: [], counts, readOnly: [], missing: false, items: 0 };
  const st = state(store);
  if (!st) {
    return res;
  }
  if (!isDir(st.path)) {
    res.lines.push(`폴더에 접근할 수 없습니다: ${shown(st.path)}`);
    res.missing = true;
    return res;
  }
  const F = lib();
  const hk = F.hashKey(st.key);
  const ro = readOnlyNames(ledger);
  res.readOnly = ro;
  const { items: local, unreadable } = readLocal(store);
  const own = ownPrev(st);
  const ownDeleted = own.body ? own.body.deleted : {};
  // PIN 분실 초기화 뒤 첫 동기화: 이 PC 의 예전 파일도 기준 없이 합친다(그 파일에만 있던 항목을 되찾음)
  const reset = isReset();
  const block = [];
  const merged = [];
  const origOf = (n) => F.effectiveOrig(local[n], ledger[n]);
  const seen = {};
  const byDev = {};
  scan(st.path).forEach((x) => {
    seen[x.file] = x.stamp;
    if (!x.header || !ID_RE.test(x.header.device.id)) {
      res.lines.push(`손상된 파일을 건너뛰었습니다: ${x.file}`);
      return;
    }
    const id = x.header.device.id;
    if (id === st.device.id && !reset) {
      return;
    }
    if (!byDev[id] || x.header.seq > byDev[id].header.seq) {
      byDev[id] = x;
    }
  });
  Object.keys(byDev).map((id) => byDev[id]).sort((a, b) => (a.file < b.file ? -1 : 1)).forEach((x) => {
    const mine = x.header.device.id === st.device.id;
    let dev;
    try {
      dev = F.decode(x.text, st.key);
    } catch (e) {
      if (mine && e.code === 'keyid') {
        // 다른 동기화 암호로 만든 예전 파일: 그 암호로 다시 연결하면 되찾을 수 있으므로 쓰지 않는다
        block.push(`이 PC 의 예전 파일 ${x.file} 은 다른 동기화 암호로 만들어져 항목을 되찾지 못했습니다. 그 파일의 동기화 암호로 다시 연결하거나, 그 파일을 폴더 밖으로 옮긴 뒤 다시 동기화하십시오`);
      } else if (mine) {
        // 손상된 예전 파일: 되찾을 것이 없으므로 쓰기는 진행한다
        res.lines.push(`경고: 이 PC 의 예전 파일 ${x.file} 을 읽지 못해 그 파일의 항목은 되찾지 못했습니다`);
        return;
      }
      // 풀지 못한 파일의 기기 이름은 확인되지 않은 값이라 줄바꿈 · 제어 문자를 뺀다(F.label)
      res.lines.push(e.code === 'keyid' ? `다른 동기화 암호로 만든 파일을 건너뛰었습니다: ${F.label(x.header.device.name)}` : `손상된 파일을 건너뛰었습니다: ${x.file}`);
      return;
    }
    // 이름 규칙(영문 대문자 · 숫자 · _)에 맞지 않거나 내부용(KS_) 이름은 받지 않는다(다른 기기 파일이 내부 항목을 덮어쓰지 못하게). 기준에도 남기지 않는다
    const devItems = {};
    Object.keys(dev.body.items).forEach((n) => {
      if (NAME_RE.test(n) && !n.startsWith('KS_')) {
        devItems[n] = dev.body.items[n];
      }
    });
    const id = dev.header.device.id;
    const base = mine ? null : readBase(id);
    const r = F.mergeDevice({
      local, origOf, readOnly: ro, ownDeleted, base, dev: { header: dev.header, body: { items: devItems } }, hk, label: F.label(dev.header.device.name), unreadable,
    });
    const failed = [];
    Object.keys(r.writes).forEach((n) => {
      const w = r.writes[n];
      // 밀리초까지 둔다: 같은 초에 사용자가 고친 값(초 단위 수정 시각)을 기록부가 동기화가 쓴 값으로 잘못 보지 않게
      const mtime = new Date().toISOString();
      try {
        store.save(n, Object.assign({}, w.item, { mtime }));
        local[n] = Object.assign({ name: n, mtime }, w.item);
        ledger[n] = { mtime, orig: w.orig };
        counts.down++;
      } catch (e) {
        failed.push(n);
        counts.fail++;
      }
    });
    r.deletes.forEach((n) => {
      try {
        store.remove(n);
        delete local[n];
        delete ledger[n];
        counts.delLocal++;
      } catch (e) {
        failed.push(n);
        counts.fail++;
      }
    });
    counts.conflict += r.counts.conflict;
    res.lines.push(...r.lines);
    failed.forEach((n) => {
      res.lines.push(r.writes[n] ? `실패: ${n} 바탕 저장소에 쓰지 못했습니다` : `실패: ${n} 바탕 저장소에서 지우지 못했습니다`);
      // 반영하지 못한 항목은 예전 기준으로 둬서 다음 동기화가 다시 판정하게 한다
      if (base && base.items[n]) {
        r.base.items[n] = base.items[n];
      } else {
        delete r.base.items[n];
      }
    });
    if (failed.length) {
      // 순번을 올리면 다음 동기화가 같은 파일을 "변경 없음"으로 건너뛰어 다시 시도하지 않는다. 반영한 항목은 새 해시라 다시 받지 않는다
      r.base.seq = base ? base.seq : 0;
      if (mine) {
        block.push(`PIN 분실 초기화 뒤 이 PC 의 예전 파일에서 받은 항목을 바탕 저장소에 반영하지 못했습니다: ${failed.join(', ')}. 저장소를 확인한 뒤 다시 동기화하십시오`);
      }
    }
    if (mine) {
      merged.push(x.file);
      // 이 PC 파일의 기준은 남기지 않는다(다음 동기화부터 이 PC 파일은 다시 받지 않음)
      Object.keys(r.hist).forEach((n) => {
        HIST[n] = (HIST[n] || []).concat(r.hist[n]);
      });
      return;
    }
    writeBase(id, r.base);
    Object.keys(r.hist).forEach((n) => {
      HIST[n] = (HIST[n] || []).concat(r.hist[n]);
    });
  });
  writeSeen(seen);
  res.items = Object.keys(local).length;
  if (reset && unreadable.length) {
    // 이전 기록 없이 쓰면 읽지 못한 항목이 이 PC 파일에서 빠진다
    block.push(`바탕 저장소에서 값을 읽지 못한 항목이 있어 PIN 분실 초기화 뒤 첫 쓰기를 하지 않았습니다: ${unreadable.join(', ')}. 저장소 잠금을 푼 뒤 다시 동기화하십시오`);
  }
  RESET_IN = reset ? { block, merged } : null;
  return res;
}

/** PIN 분실 초기화 표시(config.json folder.resetAt)가 있는지 */
function isReset() {
  const f = readConfig().folder || {};
  return Boolean(f.resetAt);
}

/**
 * PIN 분실 초기화(lockstore.resetLost)가 부른다. folder/self.keyring 을 지우고, 기기 ID 가 있으면 folder.resetAt 을 남긴다.
 * 표시가 있는 동안 다시 연결한 폴더의 첫 동기화가 이 PC 예전 파일의 항목을 되찾고 삭제 기록을 만들지 않는다(syncIn · syncOut)
 */
function markReset() {
  fs.rmSync(selfFile(), { force: true });
  const c = readConfig();
  if (c.folder && c.folder.device && c.folder.device.id) {
    c.folder.resetAt = nowIso();
    writeConfig(c);
  }
}

/** 폴더의 기기 파일 목록 줄. "  <파일>   MM-DD HH:mm (이 PC)" */
function fileLines(st) {
  const files = scan(st.path);
  const w = files.reduce((m, x) => Math.max(m, x.file.length), 0);
  return files.map((x) => `  ${x.file.padEnd(w)}   ${shortTime(x.header ? x.header.written : x.mtime)}${x.header && x.header.device.id === st.device.id ? ' (이 PC)' : ''}`);
}

/**
 * 폴더 쓰기: 바탕 저장소 상태(읽기 전용 사본 제외)로 이 PC 파일과 folder/self.keyring 을 쓴다(임시 파일 -> 이름 바꾸기).
 * 본문이 직전 파일과 같고 폴더에 그 파일이 그대로 있으면 다시 쓰지 않는다. 기록부에서 바탕 저장소에 없는 이름은 뺀다.
 * 목록에는 있지만 값을 읽지 못한 항목은 직전 파일의 항목을 그대로 두고 삭제 기록을 만들지 않는다. 목록을 읽지 못하면 예외(파일을 쓰지 않음)
 * @return {string[]} "폴더 <경로>" 와 기기 파일 목록 줄. 폴더에 접근할 수 없으면 빈 배열(syncIn 이 이미 알림)
 */
function syncOut(store, ledger) {
  const st = state(store);
  if (!st || !isDir(st.path)) {
    HIST = {};
    return [];
  }
  const F = lib();
  let read;
  try {
    read = readLocal(store);
  } catch (e) {
    HIST = {};
    throw e;
  }
  const { items: local, unreadable } = read;
  const own = ownPrev(st);
  const reset = isReset();
  if (reset && (!RESET_IN || RESET_IN.block.length)) {
    // 이 PC 예전 파일을 아직 되찾지 못했다. 덮어쓰면 그 파일에만 있던 항목을 잃으므로 쓰지 않는다
    const why = RESET_IN ? RESET_IN.block.join('. ') : 'PIN 분실 초기화 뒤 이 PC 의 예전 파일에서 아직 받지 못해 쓰지 않았습니다. 다시 동기화하십시오';
    HIST = {};
    RESET_IN = null;
    throw new Error(why);
  }
  const now = nowIso();
  // 초기화 뒤 첫 쓰기는 예전 파일을 이전 기록으로 쓰지 않는다(지운 항목을 삭제로 기록하지 않게). 순번은 이어 간다
  const body = F.snapshot({
    local, readOnly: readOnlyNames(ledger), origOf: (n) => F.effectiveOrig(local[n], ledger[n]), prev: reset ? null : own.body, hist: HIST, now, unreadable,
  });
  HIST = {};
  // 쓸 내용(현재 값, 이전 값 기록)에 암호화된 값(ks1:)이 있으면 파일을 쓰지 않는다
  Object.keys(body.items).forEach((n) => {
    vault.assertPlain(n, body.items[n].pw);
    (body.items[n].hist || []).forEach((e) => vault.assertPlain(n, e.pw));
  });
  Object.keys(ledger).forEach((n) => {
    if (!local[n] && unreadable.indexOf(n) < 0) {
      delete ledger[n];
    }
  });
  const target = path.join(st.path, F.fileName(st.device.name));
  let same = false;
  if (!reset && own.body && own.header.device.name === st.device.name && canon(own.body) === canon(body)) {
    try {
      const h = F.parse(fs.readFileSync(target, 'utf8'));
      same = h.device.id === st.device.id && h.seq === own.seq;
    } catch (e) {
      same = false;
    }
  }
  const warn = [];
  if (reset && !same && fs.existsSync(target) && RESET_IN.merged.indexOf(path.basename(target)) < 0) {
    // 이 실행에서 합치지 못한 파일(손상 · 읽기 오류 · 크기 초과)은 덮어쓰기 전에 복사한다. self.keyring 은 초기화가 지웠으므로 폴더 파일이 유일한 사본이다
    warn.push(backupPrev(target));
  }
  if (!same) {
    const text = F.encode({ key: st.key, lock: lockFor(st), device: st.device, written: now, seq: own.seq + 1, body });
    writeFileAtomic(target, text, 0o600);
    ensureDir(folderDir());
    writeFileAtomic(selfFile(), text, 0o600);
  }
  if (reset) {
    const c = readConfig();
    if (c.folder) {
      delete c.folder.resetAt;
      writeConfig(c);
    }
    RESET_IN = null;
  }
  // 이 PC 가 쓴 파일은 자동 받기 대상이 아니다
  try {
    const seen = readSeen();
    const s = fs.statSync(target);
    seen[path.basename(target)] = `${s.mtimeMs}:${s.size}`;
    writeSeen(seen);
  } catch (e) {
    // 다음 받기 때 다시 기록
  }
  return warn.concat([`폴더 ${shown(st.path)}`], fileLines(st));
}

/**
 * PIN 분실 초기화 뒤 첫 쓰기 전에, 합치지 못한 이 PC 파일을 설정 폴더의 folder/reset-prev-<YYYYMMDD-HHMMSS>.keyring 으로 복사한다(권한 600).
 * 복사하지 못하면 예외(쓰지 않음, 초기화 표시 유지)
 * @return {string} 경고 줄
 */
function backupPrev(target) {
  const file = path.basename(target);
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  let dst = '';
  try {
    ensureDir(folderDir());
    for (let i = 1; ; i++) {
      dst = path.join(folderDir(), `reset-prev-${stamp}${i > 1 ? `-${i}` : ''}.keyring`);
      if (!fs.existsSync(dst)) {
        break;
      }
    }
    fs.copyFileSync(target, dst, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(dst, 0o600);
  } catch (e) {
    HIST = {};
    RESET_IN = null;
    throw new Error(`이 PC 의 예전 파일 ${file} 을 복사해 두지 못해 덮어쓰지 않았습니다 (${e.code || e.message}). 그 파일을 확인하거나 폴더 밖으로 옮긴 뒤 다시 동기화하십시오`);
  }
  return `경고: 합치지 못한 이 PC 의 예전 파일 ${file} 을 덮어쓰기 전에 ${dst} 로 복사했습니다`;
}

/**
 * 자동 받기용: 폴더에 이 PC 가 아닌 기기의 .keyring 파일 가운데 마지막 폴더 받기 이후 바뀐(새로 생겼거나 수정 시각 · 크기가 다른) 것이 있는지.
 * 복사 도구가 원래 수정 시각을 유지해도 알 수 있게 "이후" 가 아니라 "다른지" 로 본다. 폴더가 없으면 false
 */
function freshFiles(store) {
  const f = readConfig().folder || {};
  if (!f.path || !f.device || !f.device.id || !isDir(f.path)) {
    return false;
  }
  const seen = readSeen();
  let names;
  try {
    names = fs.readdirSync(f.path).filter((n) => FILE_RE.test(n) && !n.startsWith('._'));
  } catch (e) {
    return false;
  }
  const changed = names.some((n) => {
    const full = path.join(f.path, n);
    let s;
    try {
      s = fs.statSync(full);
    } catch (e) {
      return false;
    }
    if (!s.isFile() || seen[n] === `${s.mtimeMs}:${s.size}`) {
      return false;
    }
    try {
      return lib().parse(fs.readFileSync(full, 'utf8')).device.id !== f.device.id;
    } catch (e) {
      return true;
    }
  });
  // 폴더 키가 없으면 받아도 병합할 수 없다
  return changed && Boolean(state(store));
}

/** folder status 출력 줄 */
function status(store) {
  const f = readConfig().folder || {};
  const st = f.path ? state(store) : null;
  const lines = [
    `폴더: ${f.path ? shown(f.path) : '-'}`,
    `기기 이름: ${(f.device && f.device.name) || '-'}`,
    `기기 ID: ${(f.device && f.device.id) || '-'}`,
    `연결: ${st ? '됨' : f.path ? '안 됨 (폴더 키 없음)' : '안 됨'}`,
  ];
  if (!f.path) {
    return lines;
  }
  if (!isDir(f.path)) {
    lines.push(`폴더에 접근할 수 없습니다: ${shown(f.path)}`);
    return lines;
  }
  const ids = {};
  scan(f.path).forEach((x) => {
    if (x.header) {
      ids[x.header.device.id] = true;
    }
  });
  lines.push(`기기: ${Object.keys(ids).length}대`);
  return lines.concat(fileLines({ path: f.path, device: f.device || {} }));
}

module.exports = {
  KEY_ITEM, DEFAULT_DIR, lib, state, connect, disconnect, markReset, syncIn, syncOut, freshFiles, status,
  needsConfirm, update, removeOldFile, statusText, expandHome, shown, shortTime, FolderError,
};
