'use strict';
// 폰 지문 잠금 해제(리눅스). 승인 페이지(docs/keyring/) · 중계(ppng.io) · 요청 · 응답 형식은 macOS(mac/src/Phone.swift)와 같다.
// 마스터 키(mk)를 기기 쪽 키 조각(s_dev)과 폰 패스키 PRF 값을 함께 써서 한 번 더 감싸 KS_LOCK 의 phone 항목에 둔다.
//   KEK = HKDF-SHA256(ikm = s_dev || PRF(패스키, salt), info "agent-keyring/lock-kek-phone-linux")
//   s_dev: Android Keystore 를 쓰는 잠금(KS_LOCK hw)이면 잠금과 같은 Keystore 비밀(share "keystore"),
//          아니면 바탕 저장소 내부 항목 keyring/KS_PHONE_KEY 의 무작위 32바이트(share "item", 봉인하지 않음)
// 요청 명령은 링크를 출력하고 바로 끝난다. 응답은 분리 실행한 대기 프로세스(keyring.js phone-serve)가 받아 처리하고
// 결과를 설정 폴더 phone.json({id, op, state: waiting|ok|fail, exp, at, msg})에 쓴다. keyring.js phone wait 가 그 결과를 기다린다.
// 시험용 환경 변수: KS_TEST_RELAY_DIR(중계 대신 그 폴더의 <경로 이름> 파일), KS_PHONE_WAIT(기다리는 초).
// 둘 다 암호 확인을 건너뛰지 않는다(응답은 늘 요청마다 만든 일회용 키와 PRF 값으로 확인)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const vault = require('./vault');
const { confDir, ensureDir, writeFileAtomic, lock: dirLock, unlock: dirUnlock, run, which, isTermux } = require('./common');

const DEFAULT_PAGE = 'https://agent-place.github.io/marketplace/keyring/';
// 중계 목록. 요청에는 번호만 담는다. 승인 페이지(docs/keyring/crypto.js RELAYS) · macOS 와 같은 순서
const RELAYS = ['https://ppng.io/'];
const S2_INFO = 'agent-keyring/phone-s2';
// 요청의 기기 표시 최대 길이(UTF-8 바이트). QR 이 80칸 터미널에 들어가는 범위
const MAX_NAME = 96;
const KEK_INFO = 'agent-keyring/lock-kek-phone-linux';
const RESP_INFO = 'agent-keyring/phone-resp/v1';
const KEY_ITEM = 'KS_PHONE_KEY';
const LOCK_ITEM = 'KS_LOCK';
const MAX_RESP = 64 * 1024;

/** 폰 응답을 기다리는 시간(초) */
function waitSec() {
  const n = Number(process.env.KS_PHONE_WAIT);
  return Number.isInteger(n) && n > 0 ? n : 300;
}

const statePath = () => path.join(confDir(), 'phone.json');
const nowSec = () => Math.floor(Date.now() / 1000);
const minutes = (sec) => String(Math.max(1, Math.ceil(sec / 60)));

// ---------- 바이트 ----------

function b64u(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url 을 바이트로. 형식이 틀리면 null */
function fromB64u(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) {
    return null;
  }
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function hkdf(ikm, salt, info) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(info, 'utf8'), 32));
}

// ---------- 기기 쪽 키 조각 ----------

/**
 * 기기 쪽 키 조각(32바이트). share "keystore" 는 잠금과 같은 Keystore 비밀(hw 를 주면 그 값을 복사해 씀),
 * "item" 은 바탕 저장소의 KS_PHONE_KEY(create 면 없을 때 만든다). 쓸 수 없으면 예외
 */
function deviceShare(base, share, opts) {
  const o = opts || {};
  if (share === 'keystore') {
    if (o.hw) {
      return Buffer.from(o.hw);
    }
    const hw = require('./keystore').hwSecret(false, { unlock: true });
    if (!hw) {
      throw new Error('Android Keystore 를 쓸 수 없습니다 (Termux:API 앱과 termux-api 패키지 확인)');
    }
    return hw;
  }
  if (share !== 'item') {
    throw new Error(`알 수 없는 키 조각 종류: ${share}`);
  }
  const it = base.get(KEY_ITEM, true);
  const hex = it && typeof it.pw === 'string' ? it.pw : '';
  if (/^[0-9a-f]{64}$/.test(hex)) {
    return Buffer.from(hex, 'hex');
  }
  if (!o.create) {
    throw new Error(`기기 쪽 키 조각이 없습니다: keyring/${KEY_ITEM} (keyring.js phone remove 뒤 keyring.js phone add 로 다시 등록하십시오)`);
  }
  const k = crypto.randomBytes(32);
  base.save(KEY_ITEM, { user: '', site: '', memo: 'agent-keyring 폰 승인 키 조각 (지우면 폰 승인을 다시 등록)', pw: k.toString('hex') });
  return k;
}

// ---------- 감싸기 ----------

function kek(sdev, prf) {
  const ikm = Buffer.concat([sdev, prf]);
  try {
    return hkdf(ikm, Buffer.alloc(0), KEK_INFO);
  } finally {
    ikm.fill(0);
  }
}

/** mk 를 s_dev · PRF 로 감싼다 -> {iv, ct, tag}(hex) */
function wrap(mk, sdev, prf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', kek(sdev, prf), iv);
  const ct = Buffer.concat([c.update(mk), c.final()]);
  return { iv: iv.toString('hex'), ct: ct.toString('hex'), tag: c.getAuthTag().toString('hex') };
}

/** PRF 값 · 키 조각이 틀리면 null */
function unwrap(p, sdev, prf) {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', kek(sdev, prf), Buffer.from(p.iv, 'hex'));
    d.setAuthTag(Buffer.from(p.tag, 'hex'));
    const mk = Buffer.concat([d.update(Buffer.from(p.ct, 'hex')), d.final()]);
    return mk.length === 32 ? mk : null;
  } catch (e) {
    return null;
  }
}

/** KS_LOCK 설정 HMAC 이 이 mk 로 맞는지(폰 경로로 연 키가 실제 마스터 키인지) */
function macValid(cfg, mk) {
  const mac = vault.settingsMac(mk, { idleSec: cfg.settings.idleSec, maxSec: cfg.settings.maxSec, hw: !!cfg.hw, exempt: cfg.exempt });
  const a = Buffer.from(mac, 'hex');
  const b = Buffer.from(String(cfg.mac || ''), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------- 요청 · 응답 ----------

/** 승인 페이지 주소: https 이고 # · ? 가 없어야 한다 */
function validPage(s) {
  if (typeof s !== 'string' || !s.startsWith('https://') || s.includes('#') || s.includes('?') || s.length > 200) {
    return false;
  }
  try {
    return Boolean(new URL(s).host);
  } catch (e) {
    return false;
  }
}

/** 문자열을 UTF-8 n 바이트 이하로(글자 중간에서 자르지 않음) */
function clipUtf8(str, n) {
  let out = String(str);
  while (Buffer.byteLength(out, 'utf8') > n) {
    out = Array.from(out).slice(0, -1).join('');
  }
  return out;
}

/**
 * 승인 페이지에 보일 기기 표시. 링크의 # 뒤(서버로 가지 않음)에만 담긴다
 *   Termux: Termux · <제조사 모델> · Android <버전> · <표지>, 그 밖: <호스트 이름> · <배포판 이름> · <표지>
 * @param {string} tag 등록 때 만든 무작위 표지(16진 6자)
 */
function deviceName(tag) {
  const os = require('os');
  let head = '';
  let osName = '';
  if (isTermux()) {
    const prop = (k) => (run('getprop', [k], '', { timeout: 3000 }).out || '').trim();
    const model = [prop('ro.product.manufacturer'), prop('ro.product.model')].filter(Boolean).join(' ');
    const ver = prop('ro.build.version.release');
    head = model ? `Termux · ${model}` : 'Termux';
    osName = ver ? `Android ${ver}` : 'Android';
  } else {
    head = os.hostname() || 'Linux';
    try {
      const m = /^PRETTY_NAME=(?:"([^"]*)"|(.*))$/m.exec(fs.readFileSync('/etc/os-release', 'utf8'));
      osName = m ? (m[1] || m[2] || '').trim() : '';
    } catch (e) {
      osName = '';
    }
    osName = osName || 'Linux';
  }
  const tail = ` · ${osName} · ${tag}`;
  return clipUtf8(head, Math.max(1, MAX_NAME - Buffer.byteLength(tail, 'utf8'))) + tail;
}

/** 다음 salt(s2) = SHA-256("agent-keyring/phone-s2" || rid). 링크에 담지 않고 승인 페이지도 같은 값을 계산한다 */
function deriveS2(rid) {
  return crypto.createHash('sha256').update(Buffer.from(S2_INFO, 'utf8')).update(rid).digest();
}

/**
 * 요청(v2)을 만든다. 링크 # 뒤에 바이트를 이어 붙여 base64url 로 담는다(QR 을 작게)
 *   [0]=2 [1]=op(1 reg · 2 unlock) [2]=중계 번호 [3..18]=rid(중계 경로 = b64u(rid)) [19..22]=exp(u32 BE) [23..87]=epk(65) [88..119]=s1 [120]=n [121..]=기기 표시
 * @return {{eph: crypto.ECDH, rid: Buffer, op: string, relay: string, exp: number, url: string}}
 */
function makeRequest(page, op, s1, name) {
  const eph = crypto.createECDH('prime256v1');
  eph.generateKeys();
  const rid = crypto.randomBytes(16);
  const relay = RELAYS[0] + b64u(rid);
  const exp = nowSec() + waitSec();
  const nm = Buffer.from(clipUtf8(name, MAX_NAME), 'utf8');
  const head = Buffer.from([2, op === 'reg' ? 1 : 2, 0]);
  const e = Buffer.alloc(4);
  e.writeUInt32BE(exp >>> 0);
  const b = Buffer.concat([head, rid, e, eph.getPublicKey(), s1, Buffer.from([nm.length]), nm]);
  return { eph, rid, op, relay, exp, url: `${page}#${b64u(b)}` };
}

/** 응답 봉투 {v, rid, epk, iv, ct}. 이 요청의 것이 아니거나 풀리지 않으면 null(가짜 응답이면 계속 기다린다) */
function openResponse(data, eph, rid, op) {
  const ridS = b64u(rid);
  let o = null;
  try {
    o = JSON.parse(Buffer.from(data).toString('utf8'));
  } catch (e) {
    return null;
  }
  if (!o || o.v !== 1 || o.rid !== ridS) {
    return null;
  }
  const epk = fromB64u(o.epk);
  const iv = fromB64u(o.iv);
  const ct = fromB64u(o.ct);
  if (!epk || epk.length !== 65 || !iv || iv.length !== 12 || !ct || ct.length <= 16) {
    return null;
  }
  try {
    const ss = eph.computeSecret(epk);
    const key = hkdf(ss, rid, RESP_INFO);
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAAD(Buffer.from(`${op}\0${ridS}`, 'utf8'));
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    const body = JSON.parse(plain.toString('utf8'));
    if (!body || body.rid !== ridS || body.op !== op) {
      return null;
    }
    return body;
  } catch (e) {
    return null;
  }
}

// ---------- 중계 ----------

/** 중계에서 한 번 받는다. 받는 쪽 연결은 중계가 얼마 뒤 끊으므로 부르는 쪽이 다시 건다. 못 받으면 null */
async function relayFetch(relay, timeoutSec) {
  const dir = process.env.KS_TEST_RELAY_DIR || '';
  if (dir) {
    const f = path.join(dir, relay.slice(relay.lastIndexOf('/') + 1));
    const end = Date.now() + Math.min(timeoutSec, 2) * 1000;
    while (Date.now() < end) {
      try {
        const d = fs.readFileSync(f);
        if (d.length) {
          fs.rmSync(f, { force: true });
          return d;
        }
      } catch (e) {
        // 아직 없음
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }
  try {
    const r = await fetch(relay, { signal: AbortSignal.timeout(Math.max(1, timeoutSec) * 1000) });
    if (r.status !== 200) {
      return null;
    }
    const d = Buffer.from(await r.arrayBuffer());
    return d.length && d.length <= MAX_RESP ? d : null;
  } catch (e) {
    return null;
  }
}

// ---------- 결과 파일 ----------

function writeState(o) {
  ensureDir(confDir());
  writeFileAtomic(statePath(), JSON.stringify(o) + '\n', 0o600);
}

function readState() {
  try {
    const o = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    return o && typeof o === 'object' ? o : null;
  } catch (e) {
    return null;
  }
}

/** 이 대기 프로세스의 요청이 아직 기다리는 마지막 요청인지. 새 요청이 오거나 [나중에](cancel)로 취소되면 대기 프로세스는 조용히 끝난다 */
const current = (id) => {
  const s = readState();
  return Boolean(s && s.id === id && s.state === 'waiting');
};

/**
 * 기다리는 폰 요청을 취소한다(등록 화면의 [나중에] · Esc). 대기 프로세스는 응답을 받아도 적용하지 않는다. 취소했으면 true
 * @param {string} [only] 주면 그 요청일 때만 취소한다(그 사이 시작한 새 요청은 건드리지 않음)
 */
function cancel(only) {
  const s = readState();
  if (!s || s.state !== 'waiting' || typeof s.id !== 'string' || (only && s.id !== only)) {
    return false;
  }
  writeState({ id: s.id, op: s.op, state: 'fail', exp: s.exp || 0, at: nowSec(), msg: s.op === 'reg' ? '폰 승인을 등록하지 않았습니다' : '폰 승인 요청을 취소했습니다' });
  return true;
}

function finishState(id, op, ok, msg) {
  if (!current(id)) {
    return;
  }
  const s = readState() || {};
  writeState({ id, op, state: ok ? 'ok' : 'fail', exp: s.exp || 0, at: nowSec(), msg });
}

// ---------- KS_LOCK ----------

/** 바탕 저장소의 KS_LOCK 원문과 해석. 없거나 읽을 수 없으면 null */
function readLock(base) {
  const it = base.get(LOCK_ITEM, true);
  if (!it || typeof it.pw !== 'string') {
    return null;
  }
  try {
    const c = JSON.parse(it.pw);
    return c && typeof c === 'object' && c.wrap && c.settings ? { raw: it.pw, cfg: c } : null;
  } catch (e) {
    return null;
  }
}

/**
 * KS_LOCK 을 고친다. cfg-lock.lock 안에서 지금 값을 읽어 fn(cfg) 의 결과(새 cfg, 또는 바꾸지 않으면 null)를 저장한다.
 * @return {boolean} 저장했으면 true
 */
function updateLock(base, fn) {
  const lk = path.join(ensureDir(confDir()), 'cfg-lock.lock');
  if (!dirLock(lk, 10)) {
    throw new Error(`잠금 설정을 고치는 다른 작업이 끝나지 않았습니다 (${lk})`);
  }
  try {
    const cur = readLock(base);
    if (!cur) {
      return false;
    }
    const next = fn(cur.cfg);
    if (!next) {
      return false;
    }
    base.save(LOCK_ITEM, { user: '', site: '', memo: '', pw: JSON.stringify(next) });
    return true;
  } finally {
    dirUnlock(lk);
  }
}

// ---------- QR ----------

/**
 * 링크를 터미널 QR 줄로(qrencode 가 있을 때). 위아래 두 모듈을 한 글자(▀ ▄ █)로 그린다. 없거나 실패하면 null
 * @return {string[]|null}
 */
function qrLines(text) {
  if (!which('qrencode')) {
    return null;
  }
  const r = run('qrencode', ['-t', 'UTF8', '-l', 'L', '-m', '2', '-o', '-'], text, { timeout: 5000 });
  if (r.code !== 0 || !r.out.trim()) {
    return null;
  }
  return r.out.replace(/\n+$/, '').split('\n');
}

// ---------- 요청 시작 ----------

/** 대기 프로세스를 띄우고 결과 파일을 waiting 으로 쓴다 */
function spawnServe(r, extra) {
  const id = b64u(r.rid);
  writeState({ id, op: r.op, state: 'waiting', exp: r.exp, at: nowSec() });
  const o = Object.assign({}, extra, { op: r.op, rid: id, relay: r.relay, exp: r.exp, eph: r.eph.getPrivateKey().toString('hex') });
  const keyring = path.join(__dirname, '..', 'keyring.js');
  const child = spawn(process.execPath, [keyring, 'phone-serve'], { cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: process.env });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(o) + '\n');
  child.unref();
  return id;
}

/**
 * 등록 요청을 시작한다(잠금 탭 [저장]에서 PIN 으로 연 mk 로). 링크를 돌려주고 응답은 대기 프로세스가 받는다
 * @param {Object} base 바탕 저장소
 * @param {Object} cfg 저장된 KS_LOCK
 * @param {Buffer} mk 마스터 키
 * @param {Buffer|null} hw Keystore 비밀(잠금이 Keystore 를 쓸 때)
 * @return {{id: string, url: string, exp: number}}
 */
function startRegister(base, cfg, mk, hw, opts) {
  const page = (opts && opts.page) || DEFAULT_PAGE;
  if (!validPage(page)) {
    throw new Error('승인 페이지 주소는 https:// 로 시작하고 # · ? 가 없어야 합니다');
  }
  if (!macValid(cfg, mk)) {
    throw new Error('잠금 설정이 변조됨');
  }
  const share = cfg.hw ? 'keystore' : 'item';
  const sdev = deviceShare(base, share, { hw, create: true });
  const s1 = crypto.randomBytes(32);
  const tag = crypto.randomBytes(3).toString('hex');
  const r = makeRequest(page, 'reg', s1, deviceName(tag));
  try {
    const id = spawnServe(r, { mk: Buffer.from(mk).toString('hex'), sdev: sdev.toString('hex'), s1: b64u(s1), share, page, dev: tag });
    return { id, url: r.url, exp: r.exp };
  } finally {
    sdev.fill(0);
  }
}

/**
 * 해제 요청을 시작한다. 링크를 돌려주고 응답은 대기 프로세스가 받는다
 * @return {{id: string, url: string, exp: number}}
 */
function startUnlock(base) {
  const cur = readLock(base);
  if (!cur) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  const ph = cur.cfg.phone;
  if (!ph) {
    throw new Error('폰 승인이 등록돼 있지 않습니다. 기기 터미널에서 keyring.js phone add 로 등록하십시오 (PIN 화면 뒤 등록 화면).');
  }
  const s1 = fromB64u(ph.s1);
  if (!s1 || s1.length !== 32 || !validPage(ph.page) || typeof ph.cred !== 'string') {
    throw new Error('폰 승인 설정 형식 오류');
  }
  // 등록 때 만든 기기 표지(KS_LOCK phone.dev, 16진 6자)
  const tag = /^[0-9a-f]{6}$/.test(String(ph.dev || '')) ? ph.dev : '000000';
  const r = makeRequest(ph.page, 'unlock', s1, deviceName(tag));
  const id = spawnServe(r, { s2: b64u(deriveS2(r.rid)) });
  return { id, url: r.url, exp: r.exp };
}

/** 등록돼 있는지(KS_LOCK phone) */
function registered(base) {
  const cur = readLock(base);
  return Boolean(cur && cur.cfg.phone);
}

/** 폰 승인 등록을 지운다(KS_LOCK phone · KS_PHONE_KEY). 기다리는 요청도 취소한다(늦은 응답이 등록을 되살리지 않게). 지웠으면 true */
function remove(base) {
  cancel();
  const changed = updateLock(base, (cfg) => {
    if (!cfg.phone) {
      return null;
    }
    const next = Object.assign({}, cfg);
    delete next.phone;
    return next;
  });
  const had = Boolean(base.get(KEY_ITEM, false));
  if (had) {
    base.remove(KEY_ITEM);
  }
  return changed || had;
}

/** 상태 줄(등록 여부, 기다리는 요청이 있으면 한 줄 더). 잠금을 쓰지 않으면 없음 */
function statusLines(cfg) {
  const lines = [];
  if (!cfg) {
    return lines;
  }
  lines.push(cfg.phone ? `폰 승인: 등록됨 (패스키 ${String(cfg.phone.cred).slice(0, 8)}, keyring.js unlock --phone)` : '폰 승인: 등록 안 됨 (keyring.js phone add)');
  const s = readState();
  if (s && s.state === 'waiting' && nowSec() <= (s.exp || 0)) {
    lines.push(`폰 승인: ${s.op === 'reg' ? '등록' : '해제'} 응답 기다리는 중 (${minutes((s.exp || 0) - nowSec())}분 남음, keyring.js phone wait)`);
  }
  return lines;
}

/**
 * PIN 을 잊었을 때 새 PIN 저장용: 폰 승인으로 마스터 키를 이 프로세스에서 받는다(대기 프로세스 없음, 키를 다른 프로세스로 넘기지 않음).
 * 요청은 잠금 해제와 같은 모양(op unlock, 폰 화면 같음)이고 받으면 salt 를 교체한다. 결과는 phone.json 에도 남긴다
 * @return {{id: string, url: string, exp: number, wait: function(function(): boolean): Promise<{ok: boolean, msg: string, mk?: Buffer}>}}
 *   wait(cancelled): 응답 · 시간 초과 · 취소(cancelled() 가 true, 또는 다른 요청이 시작됨)까지 기다린다. ok 면 mk(쓴 뒤 0 으로 덮을 것)
 */
function startKey(base) {
  const cur = readLock(base);
  if (!cur) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  const ph = cur.cfg.phone;
  if (!ph) {
    throw new Error('폰 승인이 등록돼 있지 않습니다');
  }
  const s1 = fromB64u(ph.s1);
  if (!s1 || s1.length !== 32 || !validPage(ph.page) || typeof ph.cred !== 'string') {
    throw new Error('폰 승인 설정 형식 오류');
  }
  const tag = /^[0-9a-f]{6}$/.test(String(ph.dev || '')) ? ph.dev : '000000';
  const r = makeRequest(ph.page, 'unlock', s1, deviceName(tag));
  const id = b64u(r.rid);
  writeState({ id, op: 'unlock', state: 'waiting', exp: r.exp, at: nowSec() });
  const wait = async (cancelled) => {
    try {
      return await waitKey(cancelled);
    } catch (e) {
      finishState(id, 'unlock', false, e.message);
      return { ok: false, msg: e.message };
    }
  };
  const waitKey = async (cancelled) => {
    const stop = () => (cancelled && cancelled()) || !current(id);
    let body = null;
    while (!body && nowSec() < r.exp) {
      if (stop()) {
        // 다른 요청이 이 요청을 바꿨으면 그 요청은 건드리지 않는다
        cancel(id);
        return { ok: false, msg: '폰 승인 요청을 취소했습니다' };
      }
      // 취소를 빨리 알아채도록 짧게 기다린다
      const d = await relayFetch(r.relay, Math.min(5, Math.max(1, r.exp - nowSec())));
      if (d) {
        body = openResponse(d, r.eph, r.rid, 'unlock');
      }
    }
    if (!body) {
      finishState(id, 'unlock', false, '폰 응답을 시간 안에 받지 못했습니다');
      return { ok: false, msg: '폰 응답을 시간 안에 받지 못했습니다' };
    }
    if (stop()) {
      return { ok: false, msg: '폰 승인 요청을 취소했습니다' };
    }
    const res = keyFromResponse(base, ph, body, b64u(deriveS2(r.rid)));
    finishState(id, 'unlock', res.ok, res.ok ? '폰 승인으로 확인했습니다' : res.msg);
    return res;
  };
  return { id, url: r.url, exp: r.exp, wait };
}

/** 폰 응답으로 mk 를 열고 설정 HMAC 을 확인한 뒤 salt 를 교체한다(startKey). {ok, msg, mk?} */
function keyFromResponse(base, ph, b, s2) {
  const p1 = fromB64u(b.p1);
  const p2 = fromB64u(b.p2);
  if (b.cred !== ph.cred || !p1 || p1.length !== 32 || !p2 || p2.length !== 32) {
    return { ok: false, msg: '폰 승인 응답 형식 오류' };
  }
  const sdev = deviceShare(base, ph.share);
  try {
    const mk = unwrap(ph, sdev, p1);
    if (!mk) {
      return { ok: false, msg: '폰 승인 값으로 마스터 키를 열지 못했습니다' };
    }
    const cur = readLock(base);
    if (!cur || !macValid(cur.cfg, mk)) {
      mk.fill(0);
      return { ok: false, msg: '잠금 설정이 변조됨' };
    }
    const w = wrap(mk, sdev, p2);
    let note = '';
    try {
      const saved = updateLock(base, (cfg) => (cfg.phone && cfg.phone.cred === ph.cred && cfg.phone.s1 === ph.s1
        ? Object.assign({}, cfg, { phone: Object.assign({}, cfg.phone, { s1: s2, iv: w.iv, ct: w.ct, tag: w.tag }) }) : null));
      if (!saved) {
        note = ' (salt 교체를 저장하지 못함, 다음에 다시 교체)';
      }
    } catch (e) {
      note = ' (salt 교체를 저장하지 못함, 다음에 다시 교체)';
    }
    return { ok: true, msg: `폰 승인으로 확인했습니다${note}`, mk };
  } finally {
    sdev.fill(0);
  }
}

// ---------- 기다리기 ----------

/**
 * phone wait [초]: 마지막 요청의 결과를 기다린다. {code: 0 성공 · 6 거부 · 시간 초과 · 1 기다리는 요청 없음, msg}
 * 기본으로 기다리는 시간은 waitSec + 10
 */
async function waitResult(limitSec, id) {
  const limit = Number.isInteger(limitSec) && limitSec >= 0 ? limitSec : waitSec() + 10;
  const end = Date.now() + limit * 1000;
  for (;;) {
    const s = readState();
    if (!s || (id && s.id !== id)) {
      return { code: 1, msg: '기다리는 폰 요청이 없습니다' };
    }
    if (s.state === 'ok') {
      return { code: 0, msg: s.msg || '' };
    }
    if (s.state === 'fail') {
      return { code: 6, msg: s.msg || '폰 승인 실패' };
    }
    if (nowSec() > (s.exp || 0) + 15) {
      return { code: 6, msg: '폰 응답을 시간 안에 받지 못했습니다' };
    }
    if (Date.now() >= end) {
      return { code: 6, msg: '아직 폰 응답을 기다리는 중입니다' };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

// ---------- 대기 프로세스 ----------

/**
 * phone-serve(분리 실행): 표준 입력 JSON 을 받아 폰 응답을 기다리고 처리한다
 * @param {Object} o 표준 입력 JSON
 * @param {Object} base 바탕 저장소
 * @param {Function} afterUnlock 해제한 뒤 부를 함수(동기화 받기. 실패해도 결과는 그대로)
 */
async function serve(o, base, afterUnlock) {
  const rid = fromB64u(o && o.rid);
  if (!o || !rid || rid.length !== 16 || typeof o.relay !== 'string' || !Number.isInteger(o.exp) || typeof o.eph !== 'string') {
    return;
  }
  const id = o.rid;
  const eph = crypto.createECDH('prime256v1');
  try {
    eph.setPrivateKey(Buffer.from(o.eph, 'hex'));
  } catch (e) {
    finishState(id, o.op, false, '대기 프로세스 입력 형식 오류');
    return;
  }
  let body = null;
  while (!body && nowSec() < o.exp) {
    if (!current(id)) {
      return;
    }
    const left = o.exp - nowSec();
    const d = await relayFetch(o.relay, Math.min(30, Math.max(1, left)));
    if (d) {
      body = openResponse(d, eph, rid, o.op);
    } else {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  if (!body) {
    finishState(id, o.op, false, '폰 응답을 시간 안에 받지 못했습니다');
    return;
  }
  // 기다리는 사이 [나중에]로 취소했거나 새 요청이 왔으면 응답을 적용하지 않는다
  if (!current(id)) {
    return;
  }
  let res;
  try {
    res = o.op === 'reg' ? finishReg(o, base, body, id) : await finishUnlock(o, base, body, afterUnlock);
  } catch (e) {
    res = { ok: false, msg: e.message };
  }
  finishState(id, o.op, res.ok, res.msg);
}

function finishReg(o, base, b, id) {
  const cred = b.cred;
  const p1 = fromB64u(b.p1);
  const mk = Buffer.from(String(o.mk || ''), 'hex');
  const sdev = Buffer.from(String(o.sdev || ''), 'hex');
  try {
    if (typeof cred !== 'string' || !fromB64u(cred) || !cred.length || cred.length > 1400 || !p1 || p1.length !== 32
      || mk.length !== 32 || sdev.length !== 32 || !['item', 'keystore'].includes(o.share)) {
      return { ok: false, msg: '폰 등록 응답 형식 오류' };
    }
    const w = wrap(mk, sdev, p1);
    let bad = '';
    const saved = updateLock(base, (cfg) => {
      // 그 사이 다른 마스터 키로 잠금을 다시 켰으면 저장하지 않는다
      if (!macValid(cfg, mk)) {
        bad = '잠금 설정이 그 사이 바뀌어 저장하지 않았습니다';
        return null;
      }
      // 저장 잠금을 기다리는 사이 [나중에] · phone remove 로 취소됐으면 저장하지 않는다
      if (id && !current(id)) {
        bad = '폰 승인 요청이 취소됐습니다';
        return null;
      }
      return Object.assign({}, cfg, { phone: { v: 1, dev: o.dev, cred, s1: o.s1, iv: w.iv, ct: w.ct, tag: w.tag, page: o.page, share: o.share } });
    });
    if (!saved) {
      return { ok: false, msg: `폰 승인을 저장하지 못했습니다: ${bad || '잠금을 쓰지 않습니다'}` };
    }
    return { ok: true, msg: `폰 승인을 등록했습니다 (패스키 ${cred.slice(0, 8)})` };
  } finally {
    mk.fill(0);
    sdev.fill(0);
  }
}

async function finishUnlock(o, base, b, afterUnlock) {
  const cur = readLock(base);
  const ph = cur && cur.cfg.phone;
  const p1 = fromB64u(b.p1);
  const p2 = fromB64u(b.p2);
  if (!ph || b.cred !== ph.cred || !p1 || p1.length !== 32 || !p2 || p2.length !== 32 || typeof o.s2 !== 'string') {
    return { ok: false, msg: '폰 승인 응답 형식 오류' };
  }
  const sdev = deviceShare(base, ph.share);
  let mk = null;
  try {
    mk = unwrap(ph, sdev, p1);
    if (!mk) {
      return { ok: false, msg: '폰 승인 값으로 마스터 키를 열지 못했습니다' };
    }
    // 폰 경로로 연 키가 실제 마스터 키인지 설정 HMAC 으로 확인하고 상주 프로그램을 시작한다(lockstore.openWithKey)
    const msg = require('./lockstore').openWithKey(base, mk);
    // salt 교체: 다음 salt(p2)로 다시 감싼다. 지난 PRF 값은 이후 쓸 수 없다
    let note = '';
    const w = wrap(mk, sdev, p2);
    try {
      const saved = updateLock(base, (cfg) => {
        if (!cfg.phone || cfg.phone.cred !== ph.cred || cfg.phone.s1 !== ph.s1) {
          return null;
        }
        return Object.assign({}, cfg, { phone: Object.assign({}, cfg.phone, { s1: o.s2, iv: w.iv, ct: w.ct, tag: w.tag }) });
      });
      if (!saved) {
        note = ' (salt 교체를 저장하지 못함, 다음에 다시 교체)';
      }
    } catch (e) {
      note = ' (salt 교체를 저장하지 못함, 다음에 다시 교체)';
    }
    if (afterUnlock) {
      try {
        await afterUnlock();
      } catch (e) {
        // 받기는 덧붙는 것
      }
    }
    return { ok: true, msg: `${msg === '이미 잠금을 해제했습니다' ? msg : '폰 승인으로 키링 잠금을 해제했습니다'}${note}` };
  } finally {
    if (mk) mk.fill(0);
    sdev.fill(0);
  }
}

/** SSH 로 들어온, 터미널이 붙지 않은 명령인지(AI · 스크립트가 ssh host 명령 으로 실행). 이때는 PIN 화면을 띄우지 않고 폰 승인으로 넘긴다 */
function sshNoTty(env = process.env, stdinTty = Boolean(process.stdin.isTTY)) {
  return Boolean(env.SSH_CONNECTION || env.SSH_CLIENT) && !env.SSH_TTY && !stdinTty;
}

module.exports = {
  DEFAULT_PAGE, KEY_ITEM, MAX_NAME, waitSec, minutes, b64u, fromB64u, validPage, makeRequest, deriveS2, deviceName, openResponse, wrap, unwrap, macValid,
  readState, startRegister, startUnlock, startKey, cancel, registered, remove, statusLines, waitResult, serve, qrLines, sshNoTty,
};
