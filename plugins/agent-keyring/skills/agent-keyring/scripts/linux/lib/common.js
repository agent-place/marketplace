'use strict';
// 리눅스판 공통: 경로 · 설정 파일 · 명령 실행 · 이름 규칙 · 목록 거르기 · 만료 알림 · 토큰 종류 알아내기.
// 규칙은 macOS(kc.js · prompt.js) · Windows(kc.ps1) 와 같다
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { tr } = require('./i18n');

const PREFIX = 'keyring/';
const NAME_RE = /^[A-Z0-9_]+$/;

function home() {
  return process.env.HOME || os.homedir();
}

/** 설정 폴더 (macOS 와 같은 위치) */
function confDir() {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'agent-keyring');
}

/** 파일 저장소 · 임시 폴더 위치 */
function dataDir() {
  return path.join(process.env.XDG_DATA_HOME || path.join(home(), '.local', 'share'), 'agent-keyring');
}

function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
  try {
    fs.chmodSync(dir, mode);
  } catch (e) {
    // 다른 사용자 소유면 그대로
  }
  return dir;
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(confDir(), 'config.json'), 'utf8'));
  } catch (e) {
    return {};
  }
}

/** 설정 파일을 원자적으로(임시 파일 → 이름 바꾸기) 쓴다 */
function writeConfig(c) {
  writeFileAtomic(path.join(ensureDir(confDir()), 'config.json'), JSON.stringify(c, null, 2) + '\n', 0o600);
}

/**
 * PIN 분실 초기화가 남기는 다시 연결용 설정(비밀 값 없음, macOS bw.js reconnectKeep 과 같은 형식): config.json reconnect.
 *   bitwarden: {server, id(client_id), deviceId, folder, extraFolders}. client_id 는 KS_BW_API 의 사용자(봉인하지 않은 값)
 *   folder: {path}
 * client_secret · 마스터 암호 · 사용자 키 · 토큰 · 폴더 동기화 암호 · 폴더 키는 남기지 않는다.
 * config.bitwarden.server 가 있으면 동기화가 Bitwarden 연결로 보므로 따로 둔다
 * @param {Object} conf config.json
 * @param {?{user: string}} api KS_BW_API 의 이름 · 사용자(값 없이 읽은 것)
 * @return {Object}
 */
function reconnectKeep(conf, api) {
  const out = {};
  const bw = conf.bitwarden || {};
  if (typeof bw.server === 'string' && bw.server) {
    const b = { server: bw.server };
    if (api && /^user\.[\w-]+$/.test(api.user)) {
      b.id = api.user;
    }
    ['deviceId', 'folder'].forEach((k) => {
      if (typeof bw[k] === 'string' && bw[k]) {
        b[k] = bw[k];
      }
    });
    if (Array.isArray(bw.extraFolders)) {
      b.extraFolders = bw.extraFolders.filter((x) => typeof x === 'string');
    }
    out.bitwarden = b;
  }
  const f = conf.folder || {};
  if (typeof f.path === 'string' && f.path) {
    out.folder = { path: f.path };
  }
  return out;
}

/** 다시 연결용 설정(없으면 빈 객체) */
const reconnectHint = () => readConfig().reconnect || {};

/** 설정 객체에서 다시 연결에 성공한 쪽(bitwarden | folder)의 다시 연결용 설정을 지운다(쓰지는 않음) */
function dropReconnect(c, kind) {
  if (c.reconnect) {
    delete c.reconnect[kind];
    if (!Object.keys(c.reconnect).length) {
      delete c.reconnect;
    }
  }
  return c;
}

/**
 * 원래 수정 시각 기록부(설정 폴더의 orig.json). 동기화가 바탕 저장소에 값을 쓸 때마다 항목별로 (기록 직후 수정 시각, 원래 수정 시각)을 남긴다.
 * 바탕 저장소의 수정 시각이 기록부의 mtime 과 같으면 그 값은 동기화가 쓴 뒤 바뀌지 않은 것이므로 orig 를 원래 수정 시각으로 쓴다. 값은 두지 않는다
 * @return {Object<string, {mtime: string, orig: string}>}
 */
function readLedger() {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(confDir(), 'orig.json'), 'utf8'));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch (e) {
    return {};
  }
}

function writeLedger(ledger) {
  writeFileAtomic(path.join(ensureDir(confDir()), 'orig.json'), JSON.stringify(ledger), 0o600);
}

function writeFileAtomic(file, data, mode = 0o600) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, file);
}

/**
 * 명령을 실행해 결과를 돌려준다. input 은 표준 입력으로 넘긴다(값 · 비밀 키를 인자에 넣지 않기 위함)
 * @return {{out: string, err: string, code: number}}
 */
function run(cmd, args, input, opts = {}) {
  const r = spawnSync(cmd, args, Object.assign({
    input: input === undefined ? '' : input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }, opts));
  return { out: r.stdout || '', err: r.stderr || (r.error ? r.error.message : ''), code: r.status === null ? (r.error ? 127 : 1) : r.status };
}

/** PATH 에서 실행 파일을 찾는다 */
function which(cmd) {
  for (const dir of (process.env.PATH || '').split(':')) {
    if (!dir) {
      continue;
    }
    const p = path.join(dir, cmd);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) {
        return p;
      }
    } catch (e) {
      // 다음 폴더
    }
  }
  return '';
}

function isTermux() {
  return !!process.env.TERMUX_VERSION || /com\.termux/.test(process.env.PREFIX || '');
}

/**
 * 주소를 사용자의 브라우저로 연다. Termux 는 termux-open-url, 데스크톱 세션(DISPLAY · WAYLAND_DISPLAY)은 xdg-open.
 * 열 수단이 없으면(화면 없는 서버 · SSH) false
 * @return {boolean} 여는 명령을 실행했으면 true
 */
function openUrl(url) {
  const { spawn } = require('child_process');
  const cmd = isTermux() ? which('termux-open-url') : (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) ? which('xdg-open') : '';
  if (!cmd) {
    return false;
  }
  try {
    const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d+Z$/, 'Z');
}

/** 제목(keyring/NAME, 예전 접두어 aisecrets/ · env/ 포함) 또는 이름에서 NAME 만 */
function nameOf(title) {
  return String(title || '').replace(/^(keyring|aisecrets|env)\//, '');
}

/** UTF-8 바이트 수 */
function byteLen(s) {
  return Buffer.byteLength(String(s || ''), 'utf8');
}

/** 글자 수(코드 포인트). Windows 메모 256자 한도와 맞춤 */
function charLen(s) {
  return Array.from(String(s || '')).length;
}

/**
 * 저장할 칸 확인. 문제가 있으면 까닭 문자열, 없으면 ''
 * 칸 한도는 macOS · Windows 와 같다(메모 256자, 웹사이트 256바이트). 사용자 이름 · 웹사이트 · 메모에는 줄바꿈을 넣지 않는다
 */
function checkItem(name, item) {
  if (!NAME_RE.test(name)) {
    return `제목 규칙에 맞지 않음: keyring/${name} (keyring/ 뒤 영문 대문자 · 숫자 · _)`;
  }
  if (!item.user || !item.pw) {
    return '사용자 이름 · 암호가 비어 있어 저장하지 않음';
  }
  if ([item.user, item.site, item.memo].some((v) => /[\r\n]/.test(v || ''))) {
    return '사용자 이름 · 웹사이트 · 메모에 줄바꿈이 있어 저장하지 않음';
  }
  if (charLen(item.memo) > 256) {
    return `메모가 256자를 넘어 저장하지 않음 (${charLen(item.memo)}자)`;
  }
  if (byteLen(item.site) > 256) {
    return '웹사이트가 256바이트를 넘어 저장하지 않음';
  }
  return '';
}

/** 메모의 만료일 알림 (kc.js expiryNotes 와 같은 규칙) */
function expiryNotes(items, today) {
  const t = today || new Date();
  const base = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
  const out = [];
  items.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).forEach((it) => {
    const m = /(?:만료|[Ee]xpires?)\s*[:：]?\s*(\d{4})-(\d{2})-(\d{2})/.exec(it.memo || '');
    if (!m) {
      return;
    }
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const when = new Date(Date.UTC(y, mo - 1, d));
    if (when.getUTCFullYear() !== y || when.getUTCMonth() !== mo - 1 || when.getUTCDate() !== d) {
      return;
    }
    const left = Math.round((when.getTime() - base) / 86400000);
    const ymd = `${m[1]}-${m[2]}-${m[3]}`;
    if (left < 0) {
      out.push(`[agent-keyring 알림] 만료 지남: ${it.name} (${ymd}). 새 값으로 저장하거나 지우기를 권함`);
    } else if (left <= 7) {
      out.push(`[agent-keyring 알림] 만료 임박: ${it.name} (${ymd}, ${left}일 남음)`);
    }
  });
  return out;
}

// 붙여 넣은 토큰의 앞부분으로 종류를 알아낸다 (prompt.js TOKEN_KINDS 와 같음). 종류 · 인증 방식은 창 언어로(메모 제안값에 들어감)
function tokenKinds() {
  return [
    { re: /^github_pat_/, kind: tr('GitHub fine-grained 토큰'), site: 'https://github.com', auth: 'Bearer' },
    { re: /^gh[pousr]_/, kind: tr('GitHub 토큰'), site: 'https://github.com', auth: 'Bearer' },
    { re: /^glpat-/, kind: tr('GitLab 액세스 토큰'), site: 'https://gitlab.com', auth: 'Bearer' },
    { re: /^xox[abp]-/, kind: tr('Slack 토큰'), site: 'https://slack.com', auth: 'Bearer' },
    { re: /^sk-ant-/, kind: tr('Anthropic API 키'), site: 'https://api.anthropic.com', auth: tr('x-api-key 헤더') },
    { re: /^sk-proj-/, kind: tr('OpenAI API 키'), site: 'https://api.openai.com', auth: 'Bearer' },
    { re: /^ATATT/, kind: tr('Atlassian API 토큰'), site: '', auth: tr('Basic, 사용자 이름은 Atlassian 이메일') },
    { re: /^npm_/, kind: tr('npm 액세스 토큰'), site: 'https://registry.npmjs.org', auth: 'Bearer' },
    { re: /^pypi-/, kind: tr('PyPI API 토큰'), site: 'https://upload.pypi.org', auth: tr('사용자 이름 __token__'), user: '__token__' },
    { re: /^eyJ[\w-]*\.[\w-]*\.[\w-]*$/, kind: tr('JWT 토큰'), site: '', auth: 'Bearer' },
  ];
}

/**
 * 암호 칸의 값을 살펴 빈 칸 제안값과 알릴 점 (prompt.js inspectSecret 와 같은 규칙). 값 자체는 돌려주지 않는다.
 * 알릴 점 · 메모 제안값은 저장 화면에 보이므로 창 언어로 쓴다
 */
function inspectSecret(pw, user, site, memo) {
  const r = { user, site, memo, notes: [], warnings: [] };
  if (!pw) {
    return r;
  }
  const k = tokenKinds().find((t) => t.re.test(pw));
  if (k) {
    const filled = [];
    if (!site && k.site) {
      r.site = k.site;
      filled.push(tr('웹사이트'));
    }
    if (!memo) {
      r.memo = tr('{0}. 인증: {1}', k.kind, k.auth);
      filled.push(tr('메모'));
    }
    if (!user && k.user) {
      r.user = k.user;
      filled.push(tr('사용자 이름'));
    }
    r.notes.push(filled.length ? tr('토큰 종류: {0}. {1} 칸을 채웠음', k.kind, filled.join(', ')) : tr('토큰 종류: {0}', k.kind));
  }
  if (/^https?:\/\//i.test(pw)) {
    r.warnings.push(tr('암호 칸에 URL 이 들어 있음'));
  }
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(pw)) {
    r.warnings.push(tr('암호 칸에 이메일 주소가 들어 있음'));
  }
  if (pw !== pw.trim()) {
    r.warnings.push(tr('암호 앞뒤에 공백이 있음'));
  }
  if (user && pw === user) {
    r.warnings.push(tr('암호가 사용자 이름과 같음'));
  }
  if (/^(AKIA|ASIA)[A-Z0-9]{16}$/.test(pw)) {
    r.warnings.push(tr('AWS 액세스 키 ID 로 보임. 키 ID 는 사용자 이름 칸, 비밀 액세스 키는 암호 칸에 넣음'));
  }
  if (/-----BEGIN [A-Z0-9 ]+-----/.test(pw)) {
    r.warnings.push(tr('키 · 인증서로 보임. 줄바꿈이 사라졌을 수 있으므로 base64 한 줄로 바꿔 저장'));
  }
  return r;
}

/** 셸 명령 문자열에 넣을 작은따옴표 인용 */
function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** pid 프로세스가 살아 있는지(권한이 없어도(EPERM) 살아 있음) */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** owner 파일 내용(공백 제거). 없거나 읽지 못하면 '' */
function lockOwner(dir) {
  try {
    return fs.readFileSync(path.join(dir, 'owner'), 'utf8').trim();
  } catch (e) {
    return '';
  }
}

/** owner 가 유효한 pid 면 그 프로세스가 없을 때, owner 가 없거나 pid 가 아니면 폴더가 10초보다 오래됐을 때 오래된 잠금 */
function lockStaleFor(dir, owner) {
  if (/^[0-9]+$/.test(owner) && Number(owner) > 0) {
    return !pidAlive(Number(owner));
  }
  try {
    return Date.now() - fs.statSync(dir).mtimeMs > 10000;
  } catch (e) {
    return false;
  }
}

/** 잠금 폴더가 오래된 잠금인지(폴더가 있고 lockStaleFor) */
function lockStale(dir) {
  return fs.existsSync(dir) && lockStaleFor(dir, lockOwner(dir));
}

/**
 * 오래된 잠금을 회수한다. 판단한 뒤 폴더 이름을 바꿔(원자적, 한 프로세스만 성공) 옮기고, 옮긴 폴더가 판단한 것과 같은지 다시 확인한 뒤 지운다.
 * 그 사이 다른 프로세스가 새로 잡았으면(다른 owner) 잠금 폴더가 없을 때만 이름을 되돌리고, 아니면 그대로 둔다. 지웠으면 true
 */
function lockReclaim(dir) {
  const owner = lockOwner(dir);
  if (!lockStale(dir)) {
    return false;
  }
  const moved = `${dir}.stale.${process.pid}.${Math.floor(Math.random() * 1e9)}`;
  try {
    fs.renameSync(dir, moved);
  } catch (e) {
    return false;
  }
  if (lockOwner(moved) !== owner || !lockStaleFor(moved, owner)) {
    if (!fs.existsSync(dir)) {
      try {
        fs.renameSync(moved, dir);
      } catch (e) {
        // 되돌리지 못하면 그대로 둠
      }
    }
    return false;
  }
  fs.rmSync(moved, { recursive: true, force: true });
  return true;
}

/** 잠금 폴더를 잡고 owner 에 내 pid 를 쓴다. 오래된 잠금은 회수한다. waitSec 동안 못 잡으면 false, owner 를 쓰지 못하면 오류 */
function lock(dir, waitSec) {
  for (let i = 0; i <= waitSec; i++) {
    for (let k = 0; k < 2; k++) {
      try {
        fs.mkdirSync(dir);
        try {
          fs.writeFileSync(path.join(dir, 'owner'), `${process.pid}\n`);
        } catch (e) {
          // owner 를 못 쓰면 잡은 것으로 보지 않는다(bw.js 와 같음): 폴더를 되돌리고 오류로 끝낸다
          try { fs.rmdirSync(dir); } catch (e2) { /* 무시 */ }
          throw new Error(`잠금의 owner 를 쓰지 못했습니다 (${dir})`);
        }
        return true;
      } catch (e) {
        if (e.code !== 'EEXIST') {
          throw e;
        }
        if (!lockReclaim(dir)) {
          break;
        }
      }
    }
    if (i === waitSec) {
      return false;
    }
    sleep(1000);
  }
  return false;
}

/** 잠금을 놓는다. 내 owner 면 owner 와 폴더를 지운다. owner 가 없으면 폴더만(빈 폴더만 지워짐). 남의 owner 면 그대로 둔다 */
function unlock(dir) {
  const o = lockOwner(dir);
  if (o === String(process.pid)) {
    try {
      fs.unlinkSync(path.join(dir, 'owner'));
    } catch (e) {
      // 이미 없음
    }
  }
  if (o === String(process.pid) || o === '') {
    try {
      fs.rmdirSync(dir);
    } catch (e) {
      // 이미 없음
    }
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

module.exports = {
  PREFIX, NAME_RE, home, confDir, dataDir, ensureDir, readConfig, writeConfig, reconnectKeep, reconnectHint, dropReconnect, readLedger, writeLedger, writeFileAtomic, run, which, isTermux, openUrl,
  nowIso, nameOf, byteLen, charLen, checkItem, expiryNotes, inspectSecret, shq, lock, unlock, lockStale, lockReclaim, sleep,
};
