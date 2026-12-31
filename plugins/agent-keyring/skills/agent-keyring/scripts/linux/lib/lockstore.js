'use strict';
// PIN 잠금 저장소. 기존 저장소(SecretStore · FileStore)를 감싸 값을 ks1: 형식으로 암호화해 두고,
// 읽기 · 쓰기 때 상주 프로그램(agent.js)에 풀기 · 암호화를 요청한다. 마스터 키(mk)는 PIN 을 입력한 직후에만 이 프로세스에 있다.
// 잠금 설정은 keyring/KS_LOCK 항목(평문 JSON)에 둔다:
//   {v:1, kdf, hw, alias, wrap:{salt,iv,ct,tag}, settings:{idleSec,maxSec}, mac}
//   mac = settingsMac(mk, {idleSec, maxSec, hw, exempt}) 로 설정 변조를 막는다
//   잠금 제외 항목이 있으면 exempt:[이름...] 이 더해진다. 그 항목의 값은 평문으로 두어 잠긴 동안에도 PIN 없이 읽힌다(이 기기 설정, 동기화하지 않음)
//   폰 승인을 등록하면 phone:{v, name, cred, s1, iv, ct, tag, page, share} 가 더해진다(phone.js. 설정 HMAC 에 넣지 않음:
//   바꿔 끼운 phone 항목으로 연 키는 HMAC 확인에서 멈춤)
// 연속 PIN 실패는 설정 폴더의 lock-fails.json({fails, until(ms)})에 남기고, 10회부터 대기 시간을 둔다.
// 이 모듈은 환경 변수를 읽지 않는다(시험용 우회 수단 없음). store.js 를 불러오지 않는다(store.js 가 이 모듈을 부름)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vault = require('./vault');
const keystore = require('./keystore');
const agent = require('./agent');
const { confDir, ensureDir, writeFileAtomic, sleep, readConfig, writeConfig, reconnectKeep, lock: dirLock, unlock: dirUnlock } = require('./common');

const LOCK_ITEM = 'KS_LOCK';
// 폰 승인 기기 쪽 키 조각(phone.js). 해제 전에 읽어야 하므로 KS_LOCK 처럼 봉인하지 않는다
const PHONE_KEY = 'KS_PHONE_KEY';
const plainOnly = (n) => n === LOCK_ITEM || n === PHONE_KEY;
const LOCK_MSG = '키링이 잠겨 있습니다. keyring.js unlock 으로 PIN 을 입력하십시오.';
const PTRACE_FILE = '/proc/sys/kernel/yama/ptrace_scope';
const RECENT_LINES = 5;

/** 값을 풀려면 잠금 해제가 필요함. 종료 코드 6 */
class LockError extends Error {
  constructor() {
    super(LOCK_MSG);
    this.name = 'LockError';
    this.ksCode = 6;
  }
}

/** 항목 변조(사용자 · 사이트가 바뀌었거나 값이 손상됨) */
function tamperError(name) {
  return new Error(`항목이 변조됨: keyring/${name} (사용자 · 사이트가 바뀜)`);
}

/** 상주 프로그램 응답을 확인한다. 응답 없음은 LockError */
function ask(req, count) {
  const r = agent.request(req);
  if (!r) {
    throw new LockError();
  }
  if (!r.ok || (count !== undefined && (!Array.isArray(r.values) || r.values.length !== count))) {
    throw new Error(`잠금 상주 프로그램 응답 오류: ${r.error || '값 개수가 다름'}`);
  }
  return r;
}

/** ks1: 값들을 한 번의 요청으로 푼다. 변조된 항목이 있으면 첫 이름으로 예외 */
function openValues(entries) {
  const r = ask({ op: 'open', items: entries.map((e) => ({ name: e.name, user: e.user || '', site: e.site || '', value: e.pw })) }, entries.length);
  if (Array.isArray(r.tampered) && r.tampered.length) {
    throw tamperError(r.tampered[0]);
  }
  return r.values;
}

/** 평문 값들을 한 번의 요청으로 ks1: 로 암호화한다 */
function sealValues(entries) {
  return ask({ op: 'seal', items: entries.map((e) => ({ name: e.name, user: e.user || '', site: e.site || '', pw: e.pw })) }, entries.length).values;
}

/** 잠금을 쓰는 저장소. list · get(이름만) · remove 는 잠금과 무관하게 동작한다 */
class LockedStore {
  constructor(inner) {
    this.inner = inner;
    this.kind = inner.kind;
    if (inner.file) {
      this.file = inner.file;
    }
    this.cache = {};
  }

  /**
   * 동기화용: 모든 ks1: 값을 한 번의 요청으로 풀어 이 프로세스에 둔다(푼 값과 그때의 암호문). 이어지는 get(이름, true)는
   * 저장소의 암호문이 캐시의 암호문과 같을 때만 요청 없이 캐시를 쓴다. 잠김 · 변조는 예외
   */
  prefetch() {
    this.cache = {};
    const raw = this.inner.all();
    const sealed = {};
    Object.keys(raw).forEach((n) => {
      if (!plainOnly(n) && vault.isSealed(raw[n].pw)) {
        sealed[n] = raw[n].pw;
      }
    });
    const out = this.open(raw);
    Object.keys(sealed).forEach((n) => {
      this.cache[n] = { sealed: sealed[n], pw: out[n].pw };
    });
  }

  list() {
    return this.inner.list();
  }

  get(name, withPw) {
    const it = this.inner.get(name, withPw);
    if (!it || !withPw || plainOnly(name) || !vault.isSealed(it.pw)) {
      return it;
    }
    const c = this.cache[name];
    if (c && c.sealed === it.pw) {
      // 캐시는 암호문이 같을 때만 쓴다(다른 프로세스가 값 · 사용자 · 사이트를 바꿨다면 암호문이 달라 다시 묻는다)
      it.pw = c.pw;
      return it;
    }
    it.pw = openValues([Object.assign({}, it, { name })])[0];
    return it;
  }

  /** KS_LOCK · KS_PHONE_KEY 가 아니면 값을 항상 암호화한다(ks1: 로 시작하는 실제 암호도 다시 암호화해 읽을 때 원래 값이 나오게) */
  save(name, item) {
    delete this.cache[name];
    if (plainOnly(name)) {
      return this.inner.save(name, item);
    }
    const [pw] = sealValues([{ name, user: item.user, site: item.site, pw: item.pw }]);
    return this.inner.save(name, Object.assign({}, item, { pw }));
  }

  remove(name) {
    delete this.cache[name];
    return this.inner.remove(name);
  }

  /** 동기화용: 모든 항목과 값. ks1: 값은 한 번의 요청으로 푼다. 변조된 항목이 있으면 예외(값 없이 넘기지 않음) */
  all() {
    return this.open(this.inner.all());
  }

  /** 바탕 저장소의 all() 결과에서 ks1: 값을 한 번의 요청으로 풀어 바꾼다 */
  open(out) {
    const names = Object.keys(out).filter((n) => !plainOnly(n) && vault.isSealed(out[n].pw));
    if (names.length) {
      const values = openValues(names.map((n) => Object.assign({}, out[n], { name: n })));
      names.forEach((n, i) => {
        out[n].pw = values[i];
      });
    }
    return out;
  }
}

/** LockedStore 를 받아도 바탕 저장소로 다룬다 */
function baseOf(s) {
  return s instanceof LockedStore ? s.inner : s;
}

/**
 * KS_LOCK 의 잠금 설정
 * @return {null|{v, kdf, hw, alias, wrap, settings:{idleSec, maxSec}, mac}}
 */
function lockConfig(inner) {
  const base = baseOf(inner);
  if (!base.get(LOCK_ITEM, false)) {
    return null;
  }
  const it = base.get(LOCK_ITEM, true);
  let c = null;
  try {
    c = JSON.parse(it && it.pw);
  } catch (e) {
    c = null;
  }
  if (!c || typeof c !== 'object' || !c.wrap || !c.settings || typeof c.mac !== 'string') {
    throw new Error(`잠금 설정을 읽을 수 없음: keyring/${LOCK_ITEM}`);
  }
  return c;
}

/** KS_LOCK 에 폰 승인 등록이 있는지(읽지 못하면 false) */
function phoneRegistered(base) {
  try {
    return Boolean((lockConfig(base) || {}).phone);
  } catch (e) {
    return false;
  }
}

/** 목록 표시용 잠금 제외 이름(KS_LOCK 그대로, 읽지 못하면 빈 배열) */
function exemptNames(inner) {
  try {
    return vault.normExempt((lockConfig(inner) || {}).exempt) || [];
  } catch (e) {
    return [];
  }
}

/** 잠금 상태: 'off'(사용 안 함) | 'locked' | 'open' */
function lockState(inner) {
  if (!baseOf(inner).get(LOCK_ITEM, false)) {
    return 'off';
  }
  const r = agent.request({ op: 'status' });
  return r && r.ok ? 'open' : 'locked';
}

// ---------- 시간 표시 ----------

/** 초 -> "7일", "4시간 30분" */
function dur(sec) {
  const f = vault.fromSeconds(sec);
  const parts = [];
  if (f.d) parts.push(`${f.d}일`);
  if (f.h) parts.push(`${f.h}시간`);
  if (f.m) parts.push(`${f.m}분`);
  return parts.length ? parts.join(' ') : `${Math.max(0, Math.floor(Number(sec) || 0))}초`;
}

/** 초 단위 시각 -> 지역 시각 "YYYY-MM-DD HH:MM" */
function when(sec) {
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 설정 요약: "마지막 사용 후 7일, 최대 30일" (마지막 사용 기준이 없으면 최대만) */
function settingsText(settings) {
  const parts = [];
  if (settings.idleSec > 0) parts.push(`마지막 사용 후 ${dur(settings.idleSec)}`);
  parts.push(`최대 ${dur(settings.maxSec > 0 ? settings.maxSec : vault.MAX_SEC)}`);
  return parts.join(', ');
}

/** 시간 값 확인(정수 초, 0~30일). 0 은 사용 안 함(최대 시간은 30일) */
function seconds(v, what) {
  const n = v === undefined || v === null || v === '' ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > vault.MAX_SEC) {
    throw new Error(`${what} 값이 올바르지 않음 (0~${vault.MAX_SEC}초)`);
  }
  return n;
}

// ---------- PIN 실패 상태 ----------

function failsFile() {
  return path.join(confDir(), 'lock-fails.json');
}

function readFails() {
  try {
    const o = JSON.parse(fs.readFileSync(failsFile(), 'utf8'));
    return { fails: Math.max(0, Math.floor(Number(o.fails) || 0)), until: Number(o.until) || 0 };
  } catch (e) {
    return { fails: 0, until: 0 };
  }
}

function writeFails(st) {
  ensureDir(confDir());
  writeFileAtomic(failsFile(), JSON.stringify(st), 0o600);
}

function clearFails() {
  try {
    fs.unlinkSync(failsFile());
  } catch (e) {
    // 없음
  }
}

// ---------- 마스터 키 ----------

/** 잠금 해제용 Keystore 비밀. 쓸 수 없으면 예외(PIN 실패로 세지 않음) */
function hwForUnlock() {
  let hw = null;
  try {
    // KS_LOCK 이 Keystore 를 쓰면 Termux 판정 없이 바로 부른다(SSH 접속 셸에는 TERMUX_VERSION 이 없을 수 있음)
    hw = keystore.hwSecret(false, { unlock: true });
  } catch (e) {
    throw new Error(`Android Keystore 를 쓸 수 없어 잠금을 해제할 수 없습니다: ${e.message}`);
  }
  if (!hw) {
    throw new Error('Android Keystore 를 쓸 수 없어 잠금을 해제할 수 없습니다 (Termux:API 앱과 termux-api 패키지 확인)');
  }
  return hw;
}

/**
 * PIN 으로 mk 를 풀어 fn(mk, hw) 를 실행한다. 대기 중이면 거부, 틀리면 실패 횟수를 늘린다.
 * 설정 변조를 확인한 뒤 실패 상태를 지운다. 끝나면 mk 와 hw 를 0 으로 덮는다
 */
function withMasterKey(cfg, pin, fn) {
  if (typeof pin !== 'string' || pin === '') {
    throw new Error('PIN 을 입력하십시오');
  }
  const st = readFails();
  const now = Date.now();
  if (now < st.until) {
    throw new Error(`PIN 을 여러 번 틀려 ${Math.ceil((st.until - now) / 1000)}초 뒤에 다시 시도할 수 있습니다`);
  }
  const hw = cfg.hw ? hwForUnlock() : null;
  let mk = null;
  try {
    try {
      mk = vault.unwrap(cfg.wrap, pin, hw, cfg.kdf);
    } catch (e) {
      if (!(e instanceof vault.VaultError && e.code === 'badpin')) {
        throw e;
      }
      // 동시에 시도한 다른 프로세스의 기록을 덮지 않도록 쓰기 직전에 다시 읽는다
      const fails = readFails().fails + 1;
      writeFails({ fails, until: Date.now() + vault.backoffSec(fails) * 1000 });
      throw new Error(`PIN 이 틀렸습니다 (연속 ${fails}회)`);
    }
    if (!macOk(cfg, mk)) {
      throw new Error('잠금 설정이 변조됨');
    }
    clearFails();
    return fn(mk, hw);
  } finally {
    if (mk) mk.fill(0);
    if (hw) hw.fill(0);
  }
}

/**
 * 폰 승인으로 받은 mk 로 fn(mk, hw) 를 실행한다(PIN 을 잊었을 때 새 PIN 저장). 설정 HMAC 이 맞아야 하고, 맞으면 PIN 실패 상태를 지운다.
 * mk 는 부른 쪽이 지운다. hw 는 끝나면 0 으로 덮는다
 */
function withGivenKey(cfg, mk, fn) {
  if (!macOk(cfg, mk)) {
    throw new Error('잠금 설정이 변조됨');
  }
  const hw = cfg.hw ? hwForUnlock() : null;
  try {
    clearFails();
    return fn(mk, hw);
  } finally {
    if (hw) hw.fill(0);
  }
}

/**
 * PIN 으로 mk 를 풀어 fn(mk, hw, cfg) 를 실행한다(폰 승인 등록: keyring.js phone add). 실패 횟수 · 대기는 unlock 과 같다
 * @return fn 의 결과
 */
function withPin(inner, pin, fn) {
  const cfg = lockConfig(baseOf(inner));
  if (!cfg) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  return withMasterKey(cfg, pin, (mk, hw) => fn(mk, hw, cfg));
}

/** KS_LOCK 의 설정 HMAC 이 이 mk 로 맞는지 */
function macOk(cfg, mk) {
  const mac = vault.settingsMac(mk, { idleSec: cfg.settings.idleSec, maxSec: cfg.settings.maxSec, hw: !!cfg.hw, exempt: cfg.exempt });
  const a = Buffer.from(mac, 'hex');
  const b = Buffer.from(String(cfg.mac), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 잠금 제외 입력 확인: undefined 는 그대로 undefined(지금 목록 유지), 배열이면 정리한 배열(빈 배열 가능) */
function exemptInput(v) {
  if (v === undefined) {
    return undefined;
  }
  if (!Array.isArray(v) || !v.every(vault.exemptNameValid)) {
    throw new Error('입력 형식 오류: exempt 는 항목 이름 배열(대문자 · 숫자 · _, KS_ 제외)');
  }
  return vault.normExempt(v) || [];
}

/** 잠금 제외 줄: "잠금 제외: 2개 (A, B)". 없으면 '' */
function exemptLine(list) {
  const ex = vault.normExempt(list);
  return ex ? `잠금 제외: ${ex.length}개 (${ex.join(', ')})` : '';
}

/** KS_LOCK 저장(평문 JSON) */
function saveConfig(base, cfg) {
  base.save(LOCK_ITEM, { user: '', site: '', memo: '', pw: JSON.stringify(cfg) });
}

/**
 * 남은 평문 값(KS_LOCK · KS_PHONE_KEY · 잠금 제외 항목 제외)을 한 번의 요청으로 암호화해 저장하고,
 * 잠금 제외 항목인데 암호화된 값은 평문으로 풀어 저장한다(제외 지정 · 중단된 저장 뒤 복구).
 * 사용자 · 사이트 · 메모 · 수정 시각은 그대로 둔다(수정 시각은 동기화 충돌 판정에 쓰므로 바꾸지 않는다).
 * 상주 프로그램이 열려 있어야 한다. 제외 목록은 상주 프로그램이 받은 목록(설정 HMAC 을 확인한 KS_LOCK)을 쓴다
 * @return {{sealed: number, freed: number}} 암호화한 항목 수 · 평문으로 바꾼 항목 수
 */
function sealPlain(base) {
  const st = ask({ op: 'status' });
  const ex = new Set(Array.isArray(st.exempt) ? st.exempt : []);
  const all = base.all();
  const keep = (n, it) => base.save(n, { user: it.user || '', site: it.site || '', memo: it.memo || '', mtime: it.mtime || '', pw: it.pw });
  const names = Object.keys(all).filter((n) => !plainOnly(n) && !ex.has(n) && typeof all[n].pw === 'string' && !vault.isSealed(all[n].pw));
  if (names.length) {
    const values = sealValues(names.map((n) => Object.assign({}, all[n], { name: n })));
    names.forEach((n, i) => keep(n, Object.assign({}, all[n], { pw: values[i] })));
  }
  const free = Object.keys(all).filter((n) => !plainOnly(n) && ex.has(n) && vault.isSealed(all[n].pw));
  if (free.length) {
    const values = openValues(free.map((n) => Object.assign({}, all[n], { name: n })));
    // 값 자체가 ks1: 로 시작하면 평문으로 둘 수 없어(읽을 때 풀기를 시도함) 암호화된 채로 둔다
    free.forEach((n, i) => {
      if (!vault.isSealed(values[i])) {
        keep(n, Object.assign({}, all[n], { pw: values[i] }));
      }
    });
  }
  return { sealed: names.length, freed: free.length };
}

// ---------- 켜기 · 해제 · 잠그기 · 끄기 · 설정 ----------

/**
 * 잠금을 켠다. 순서: KS_LOCK 저장 -> 상주 프로그램 시작 -> 평문 항목 암호화(도중에 멈추면 unlock 이 나머지를 암호화)
 * @param {Object} opts {pin, idleSec, maxSec, kdf?, withKey?}. kdf 는 코드에서만 지정(기본 vault.KDF).
 *   withKey(mk, hw, cfg): 켠 뒤 mk 를 지우기 전에 부른다(잠금 탭의 폰 승인 등록)
 * @return {string[]}
 */
function enable(inner, opts) {
  const o = opts || {};
  const base = baseOf(inner);
  if (base.get(LOCK_ITEM, false)) {
    throw new Error('이미 잠금을 쓰고 있습니다');
  }
  const settings = { idleSec: seconds(o.idleSec, '마지막 사용 후 시간'), maxSec: seconds(o.maxSec, '최대 시간') };
  const exempt = vault.normExempt(exemptInput(o.exempt));
  const kdf = o.kdf || vault.KDF;
  // 아무것도 만들기 전에 PIN 규칙을 확인한다
  const st = keystore.hwStatus();
  let bad = vault.checkPin(o.pin, st.available);
  if (bad) {
    throw new Error(bad);
  }
  const hw = st.available ? keystore.hwSecret(true) : null;
  const mk = vault.newMasterKey();
  try {
    bad = vault.checkPin(o.pin, !!hw);
    if (bad) {
      throw new Error(bad);
    }
    const cfg = {
      v: 1,
      kdf,
      hw: !!hw,
      alias: hw ? keystore.ALIAS : null,
      wrap: vault.wrap(mk, o.pin, hw, kdf),
      settings,
      mac: vault.settingsMac(mk, { idleSec: settings.idleSec, maxSec: settings.maxSec, hw: !!hw, exempt }),
    };
    if (exempt) {
      cfg.exempt = exempt;
    }
    saveConfig(base, cfg);
    try {
      agent.start(mk, settings, exempt);
    } catch (e) {
      // 아직 아무 값도 암호화하지 않았으므로 KS_LOCK 을 지워 잠금 전 상태로 되돌린다
      // (남겨 두면 저장 · 해제 · 끄기 · 다시 켜기가 모두 막힘)
      base.remove(LOCK_ITEM);
      throw e;
    }
    const n = sealPlain(base).sealed;
    if (o.withKey) {
      o.withKey(mk, hw, cfg);
    }
    return [`잠금을 켰습니다: 항목 ${n}개 암호화, ${settingsText(settings)}${exempt ? `, 잠금 제외 ${exempt.length}개` : ''}, ${hw ? 'Android Keystore 사용' : 'Android Keystore 사용 안 함 (PIN 8자리 이상)'}`].concat(directReadNote());
  } finally {
    mk.fill(0);
    if (hw) hw.fill(0);
  }
}

/** PIN 으로 잠금을 해제한다. 남은 평문 항목도 암호화한다 */
function unlock(inner, pin) {
  const base = baseOf(inner);
  const cfg = lockConfig(base);
  if (!cfg) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  withMasterKey(cfg, pin, (mk) => {
    agent.start(mk, cfg.settings, cfg.exempt);
  });
  sealPlain(base);
  return '잠금을 해제했습니다';
}

/**
 * 폰 승인으로 연 mk 로 잠금을 해제한다(phone.js). 지금 KS_LOCK 의 설정 HMAC 이 이 mk 로 맞아야 한다(아니면 예외).
 * 이미 열려 있으면 상주 프로그램을 다시 시작하지 않는다. PIN 실패 횟수는 건드리지 않는다
 * @return {string} 결과 줄
 */
function openWithKey(inner, mk) {
  const base = baseOf(inner);
  const cfg = lockConfig(base);
  if (!cfg) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  if (!macOk(cfg, mk)) {
    throw new Error('잠금 설정이 변조됨');
  }
  const r = agent.request({ op: 'status' });
  if (r && r.ok) {
    return '이미 잠금을 해제했습니다';
  }
  agent.start(mk, cfg.settings, cfg.exempt);
  sealPlain(base);
  return '잠금을 해제했습니다';
}

/** 지금 잠근다(상주 프로그램 종료) */
function lockNow() {
  const r = agent.request({ op: 'lock' });
  if (!r) {
    return '이미 잠겨 있습니다';
  }
  // 응답 뒤 종료하므로 더 이상 응답하지 않을 때까지 잠시 기다린다
  for (let i = 0; i < 40 && agent.request({ op: 'status' }); i++) sleep(50);
  return '잠갔습니다';
}

/**
 * 잠금을 끈다. 열린 상태가 필요하다. 모든 값을 평문으로 저장한 뒤 KS_LOCK 을 지우고 상주 프로그램을 끝낸다
 * (KS_LOCK 을 먼저 지우면 도중에 멈췄을 때 남은 ks1: 값을 풀 수 없으므로 이 순서)
 * @return {string[]}
 */
function disable(inner) {
  const base = baseOf(inner);
  if (!base.get(LOCK_ITEM, false)) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  ask({ op: 'status' });
  const all = base.all();
  const names = Object.keys(all).filter((n) => n !== LOCK_ITEM && vault.isSealed(all[n].pw));
  // 모두 푼 뒤에 쓴다(변조된 항목이 있으면 아무것도 바꾸지 않음)
  const values = names.length ? openValues(names.map((n) => Object.assign({}, all[n], { name: n }))) : [];
  names.forEach((n, i) => {
    const it = all[n];
    base.save(n, { user: it.user || '', site: it.site || '', memo: it.memo || '', mtime: it.mtime || '', pw: values[i] });
  });
  const hadPhone = phoneRegistered(base);
  if (!base.remove(LOCK_ITEM)) {
    throw new Error(`잠금 설정을 지우지 못했습니다: keyring/${LOCK_ITEM} (값은 암호화 전 값으로 저장됨, 다시 실행하십시오)`);
  }
  // 폰 승인 등록은 KS_LOCK 의 phone 항목과 함께 사라진다. 기기 쪽 키 조각도 지운다
  if (base.get(PHONE_KEY, false)) {
    base.remove(PHONE_KEY);
  }
  clearFails();
  lockNow();
  require('./phone').cancel();
  return [`잠금을 껐습니다: 항목 ${names.length}개를 암호화 전 값으로 저장${hadPhone ? '. 폰 승인 등록도 지웠습니다' : ''}`];
}

/**
 * 잠금 설정 변경. 현재 PIN 이 필요하다(실패는 unlock 과 같이 센다). PIN 을 잊었으면 PIN 대신 폰 승인으로 받은 mk(opts.mk)를 쓴다.
 * newPin 이 있으면 같은 mk 를 새 PIN 으로 다시 감싼다.
 * 빠진 idleSec · maxSec 는 지금 값을 쓴다. 상주 프로그램을 새 설정으로 먼저 시작하고, 시작하면 KS_LOCK 을 저장한다
 * (시작에 실패하면 저장하지 않으므로 예전 설정 · 예전 PIN 이 그대로 유효하다. 이때 키링은 잠길 수 있다)
 * @param {Object} opts {pin | mk, newPin?, idleSec?, maxSec?, withKey?}. withKey(mk, hw, cfg): 저장한 뒤 mk 를 지우기 전에 부른다
 * @return {string[]}
 */
function changeSettings(inner, opts) {
  const o = opts || {};
  const base = baseOf(inner);
  const cfg = lockConfig(base);
  if (!cfg) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  const newPin = o.newPin === undefined || o.newPin === null || o.newPin === '' ? null : o.newPin;
  if (newPin !== null) {
    const bad = vault.checkPin(newPin, !!cfg.hw);
    if (bad) {
      throw new Error(bad);
    }
  }
  const settings = {
    idleSec: o.idleSec === undefined ? cfg.settings.idleSec : seconds(o.idleSec, '마지막 사용 후 시간'),
    maxSec: o.maxSec === undefined ? cfg.settings.maxSec : seconds(o.maxSec, '최대 시간'),
  };
  // 빠지면 지금 목록 유지
  const given = exemptInput(o.exempt);
  const exempt = given === undefined ? vault.normExempt(cfg.exempt) : vault.normExempt(given);
  const withKey = o.mk ? (fn) => withGivenKey(cfg, o.mk, fn) : (fn) => withMasterKey(cfg, o.pin, fn);
  withKey((mk, hw) => {
    const next = Object.assign({}, cfg, {
      wrap: newPin !== null ? vault.wrap(mk, newPin, hw, cfg.kdf) : cfg.wrap,
      settings,
      mac: vault.settingsMac(mk, { idleSec: settings.idleSec, maxSec: settings.maxSec, hw: !!cfg.hw, exempt }),
    });
    if (exempt) {
      next.exempt = exempt;
    } else {
      delete next.exempt;
    }
    agent.start(mk, settings, exempt);
    saveConfig(base, next);
    if (o.withKey) {
      o.withKey(mk, hw, next);
    }
  });
  const r = sealPlain(base);
  const lines = [`잠금 설정을 바꿨습니다: ${settingsText(settings)}${exempt ? `, 잠금 제외 ${exempt.length}개` : ''}${newPin !== null ? ', PIN 변경' : ''}`];
  if (r.freed) {
    lines.push(`잠금 제외 항목 ${r.freed}개를 평문으로 바꿨습니다`);
  }
  return lines;
}

/** 상주 프로그램의 마지막 종료 원인 줄(잠긴 상태의 status). 기록이 없으면 '' */
function exitText(x) {
  if (!x) {
    return '';
  }
  const why = {
    idle: '미사용 시간 초과',
    max: '최대 유지 시간 도달',
    lock: '잠금 요청 (lock · 설정 변경)',
    signal: '종료 신호 (시스템 종료 · 로그아웃 등)',
  }[x.reason];
  if (why) {
    return `마지막 잠김: ${why} (${when(x.at)})`;
  }
  // running 인데 응답하지 않음: 종료 원인을 남기지 못하고 끝남(SIGKILL · Android 배경 프로세스 정리 · 기기 재시작)
  return `마지막 잠김: 상주 프로그램이 강제 종료됨 (Android 배경 프로세스 정리 · 기기 재시작 등, 시작 ${when(x.at)})`;
}

/** 잠금 상태 줄들 */
function status(inner) {
  const base = baseOf(inner);
  const cfg = lockConfig(base);
  if (!cfg) {
    return ['잠금: 사용 안 함'];
  }
  const lines = [];
  const r = agent.request({ op: 'status' });
  const open = !!(r && r.ok);
  if (!open) {
    lines.push('잠금: 잠김 (keyring.js unlock)');
    const why = exitText(agent.lastExit());
    if (why) {
      lines.push(why);
    }
  } else {
    const maxAt = r.unlockedAt + r.maxSec;
    const idle = r.idleSec > 0 ? `마지막 사용 후 ${dur(r.idleSec)} 뒤 잠김, ` : '';
    lines.push(`잠금: 열림, ${idle}최대 ${when(maxAt)}까지`);
    (Array.isArray(r.recent) ? r.recent : []).slice(-RECENT_LINES).reverse().forEach((e) => {
      lines.push(`최근 요청: ${e.op} ${e.name} ${when(e.at)}`);
    });
  }
  const exLine = exemptLine(cfg.exempt);
  if (exLine) {
    lines.push(exLine);
  }
  lines.push(cfg.hw ? 'Android Keystore: 사용' : 'Android Keystore: 사용 안 함 (PIN 8자리 이상)');
  require('./phone').statusLines(cfg).forEach((l) => lines.push(l));
  if (open) {
    // 최대 시간(30일 상한 포함)에 따라 PIN 을 다시 입력해야 하는 때가 1일 안이면 알린다
    const left = r.unlockedAt + r.maxSec - Math.floor(Date.now() / 1000);
    if (left > 0 && left <= 86400) {
      lines.push(`${Math.max(1, Math.ceil(left / 3600))}시간 뒤 잠김`);
    }
  }
  try {
    if (fs.readFileSync(PTRACE_FILE, 'utf8').trim() === '0') {
      lines.push('경고: kernel.yama.ptrace_scope 가 0 이라 같은 사용자의 다른 프로그램이 상주 프로그램 메모리를 읽을 수 있습니다');
    }
  } catch (e) {
    // 파일 없음(yama 없음)
  }
  return lines;
}

/**
 * PIN 분실 초기화. 셋업 화면 잠금 탭의 [PIN 분실](확인 화면을 거침)에서만 부른다(명령으로는 열지 않음: 에이전트가 실행할 수 없게).
 * PIN · Keystore 없이 동작한다(잠긴 상태 · Keystore 키를 잃은 경우 · 잠금 설정이 손상된 경우 포함). 순서:
 *   0. 동기화 잠금(sync.lock)을 잡는다. 진행 중인 동기화가 있으면 거부한다(해지 뒤 기준 상태를 다시 쓰지 못하게). 모든 경로에서 놓는다
 *   1. Bitwarden · 폴더 연결 해지(기존 disconnect: 내부 항목 · 기준 상태 · 설정, 그리고 원래 수정 시각 기록부).
 *      다시 연결하면 첫 동기화(합치기)라 이 PC 에서 지운 항목이 다른 기기로 퍼지지 않는다.
 *      폴더는 초기화 표시(folder.markReset)를 남겨, 다시 연결한 뒤 첫 동기화가 폴더의 이 PC 예전 파일에서 항목을 받게 한다.
 *      해지 전에 비밀이 아닌 연결 설정(서버 · client_id · 기기 ID · 금고 폴더 선택 · 폴더 경로)을 reconnect 로 남긴다(common.reconnectKeep)
 *   2. ks1: 값 항목 · KS_BW_* · KS_FOLDER_KEY · KS_PHONE_KEY(폰 승인 키 조각)를 지우고, 모두 지웠으면 KS_LOCK · lock-fails.json 을 지운다(평문 항목은 남김)
 *   3. 상주 프로그램 종료
 * @return {string[]} 결과 줄(지운 항목 이름 포함, 값 없음)
 */
function resetLost(inner) {
  const base = baseOf(inner);
  if (!base.get(LOCK_ITEM, false)) {
    throw new Error('잠금을 쓰지 않습니다');
  }
  const syncLock = path.join(ensureDir(confDir()), 'sync.lock');
  if (!dirLock(syncLock, 0)) {
    throw new Error(`동기화가 진행 중입니다 (${syncLock}). 동기화가 끝난 뒤 다시 실행하십시오. 진행 중인 동기화가 없으면 이 폴더를 지운 뒤 다시 실행하십시오.`);
  }
  try {
    return resetLocked(base);
  } finally {
    dirUnlock(syncLock);
  }
}

/** resetLost 의 본문(sync.lock 을 잡은 뒤) */
function resetLocked(base) {
  const hadPhone = phoneRegistered(base);
  const c = readConfig();
  const was = [c.bitwarden && c.bitwarden.server ? 'Bitwarden' : '', c.folder && c.folder.path ? '폴더' : ''].filter(Boolean);
  const folder = require('./folder');
  // 비밀이 아닌 연결 설정은 다시 연결할 때 칸을 채우도록 남긴다(값을 열지 않음)
  const keep = reconnectKeep(c, base.get('KS_BW_API', false));
  require('./bitwarden').disconnect(base);
  folder.disconnect({ removeFile: false }, base);
  folder.markReset();
  if (Object.keys(keep).length) {
    const c2 = readConfig();
    c2.reconnect = Object.assign({}, c2.reconnect, keep);
    writeConfig(c2);
  }
  fs.rmSync(path.join(confDir(), 'orig.json'), { force: true });
  const all = base.all();
  const sealed = Object.keys(all).filter((n) => !plainOnly(n) && vault.isSealed(all[n].pw)).sort();
  const internal = Object.keys(all).filter((n) => /^KS_BW_/.test(n) || n === 'KS_FOLDER_KEY' || n === PHONE_KEY);
  const failed = [];
  sealed.concat(internal.filter((n) => !sealed.includes(n))).forEach((n) => {
    let ok = false;
    try {
      ok = base.remove(n);
    } catch (e) {
      ok = false;
    }
    if (!ok && base.get(n, false)) {
      failed.push(n);
    }
  });
  if (failed.length) {
    // KS_LOCK 을 남겨 [PIN 분실]을 다시 실행할 수 있게 한다
    throw new Error(`항목을 지우지 못했습니다: ${failed.join(', ')} (다시 실행하십시오)`);
  }
  if (!base.remove(LOCK_ITEM) && base.get(LOCK_ITEM, false)) {
    throw new Error(`잠금 설정을 지우지 못했습니다: keyring/${LOCK_ITEM} (다시 실행하십시오)`);
  }
  clearFails();
  lockNow();
  const users = sealed.filter((n) => !n.startsWith('KS_'));
  const plain = Object.keys(all).filter((n) => !n.startsWith('KS_') && !sealed.includes(n)).length;
  require('./phone').cancel();
  const lines = [`PIN 분실 초기화: 암호화된 항목 ${users.length}개를 지우고 잠금을 껐습니다${users.length ? ` (${users.join(', ')})` : ''}`];
  if (hadPhone) {
    lines.push('폰 승인 등록도 지웠습니다');
  }
  lines.push(`연결 해지: ${was.length ? was.join(' · ') : '연결된 동기화 없음'} (내부 항목 · 기준 상태 · 설정)`);
  if (plain) {
    lines.push(`암호화되지 않은 항목 ${plain}개는 그대로입니다`);
  }
  lines.push('keyring.js setup 에서 Bitwarden 이나 동기화 폴더를 다시 연결해 항목을 받으십시오. 동기화하지 않은 항목은 복구할 수 없습니다.');
  if (Object.keys(keep).length) {
    lines.push('서버 주소 · client_id · 폴더 경로는 칸에 채워 두었으니 비밀 값만 다시 입력하십시오.');
  }
  return lines;
}

/** 저장소를 직접 읽는 git · 셸 설정이 있으면 그 안내 줄들(git.sh check). 없거나 찾지 못하면 빈 배열 */
function directReadNote() {
  const r = require('child_process').spawnSync('sh', [require('path').join(__dirname, '..', '..', 'git.sh'), 'check', '--quiet'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout ? r.stdout.trimEnd().split('\n') : [];
}

module.exports = {
  LOCK_ITEM, LockError, LockedStore,
  lockConfig, lockState, exemptNames, enable, unlock, openWithKey, withPin, lockNow, disable, changeSettings, status, resetLost, baseOf,
};
