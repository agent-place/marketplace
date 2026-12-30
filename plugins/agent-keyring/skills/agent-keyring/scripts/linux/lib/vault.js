'use strict';
/**
 * 잠금용 암호 기능(값 암호화, 마스터 키 감싸기, 시간 · PIN 규칙)
 * 외부 모듈 없이 node:crypto 만 쓴다. 파일 · 프로세스 입출력은 하지 않는다.
 */
const crypto = require('crypto');

const SEAL = 'ks1:';
const MAX_SEC = 2592000; // 30일
const KDF = { t: 3, m: 65536, p: 4 };
const AAD_HEAD = 'agent-keyring/ks1';
const KEK_INFO = 'agent-keyring/lock-kek';

/** 잠금 오류. code: tampered | badpin | duration | duration-max */
class VaultError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

/** 값이 잠금 형식(ks1:)인지 */
function isSealed(s) {
  return typeof s === 'string' && s.startsWith(SEAL);
}

/** 이름 · 사용자 · 사이트를 묶은 추가 인증 데이터 */
function aad(name, user, site) {
  return Buffer.from(`${AAD_HEAD}\0${name}\0${user}\0${site}`, 'utf8');
}

/** 마스터 키(32바이트) 새로 만들기 */
function newMasterKey() {
  return crypto.randomBytes(32);
}

/** 값을 ks1:base64(nonce 12 | 암호문 | 태그 16) 로 암호화 */
function seal(mk, name, user, site, pw) {
  for (const [k, x] of [['name', name], ['user', user], ['site', site], ['pw', pw]]) {
    if (typeof x !== 'string') throw new TypeError(`seal: ${k} 는 문자열이어야 함`);
  }
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', mk, nonce);
  c.setAAD(aad(name, user, site));
  const ct = Buffer.concat([c.update(pw, 'utf8'), c.final()]);
  return SEAL + Buffer.concat([nonce, ct, c.getAuthTag()]).toString('base64');
}

/** ks1: 값을 푼다. 키 · 이름 · 사용자 · 사이트 중 하나라도 다르거나 값이 바뀌면 tampered */
function open(mk, name, user, site, s) {
  const bad = () => new VaultError(`값을 풀 수 없음(변조 또는 키 불일치): ${name}`, 'tampered');
  if (!isSealed(s)) throw bad();
  const raw = Buffer.from(s.slice(SEAL.length), 'base64');
  if (raw.length < 28) throw bad();
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', mk, raw.subarray(0, 12));
    d.setAAD(aad(name, user, site));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8');
  } catch (e) {
    throw bad();
  }
}

/**
 * Argon2id(32바이트). 내장 crypto.argon2Sync 가 있으면 쓰고, 없으면 argon2.js(순수 JavaScript)
 * bitwarden.js 의 argon2Key 와 같은 방식. m 은 KiB
 */
function argon2(pin, salt, kdf) {
  const { t, m, p } = kdf || {};
  // 순수 JavaScript 구현은 값을 검사하지 않으므로 여기서 확인한다(RFC 9106: m >= 8p)
  if (![t, m, p].every(Number.isInteger) || t < 1 || p < 1 || m < 8 * p) {
    throw new RangeError(`KDF 값이 올바르지 않음: ${JSON.stringify(kdf)}`);
  }
  if (typeof crypto.argon2Sync === 'function') {
    return crypto.argon2Sync('argon2id', { message: pin, nonce: salt, parallelism: p, tagLength: 32, memory: m, passes: t });
  }
  const { argon2id } = require('../../argon2.js');
  return Buffer.from(argon2id(pin, salt, { t, m, p }));
}

/** PIN(과 hw 키)으로 마스터 키 감싸는 키 */
function kek(pin, salt, hw, kdf) {
  const parts = [argon2(pin, salt, kdf)];
  if (hw) parts.push(hw);
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.concat(parts), Buffer.alloc(0), KEK_INFO, 32));
}

/** 마스터 키를 PIN 으로 감싼다 -> {salt, iv, ct, tag}(hex) */
function wrap(mk, pin, hw, kdf) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', kek(pin, salt, hw || null, kdf), iv);
  const ct = Buffer.concat([c.update(mk), c.final()]);
  return { salt: salt.toString('hex'), iv: iv.toString('hex'), ct: ct.toString('hex'), tag: c.getAuthTag().toString('hex') };
}

/** 감싼 마스터 키를 푼다. PIN 이나 hw 키가 다르면 badpin */
function unwrap(w, pin, hw, kdf) {
  // 키 계산 오류(KDF 값 이상, argon2.js 없음)는 PIN 오류가 아니므로 그대로 던진다
  const key = kek(pin, Buffer.from(w.salt, 'hex'), hw || null, kdf);
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(w.iv, 'hex'));
    d.setAuthTag(Buffer.from(w.tag, 'hex'));
    return Buffer.concat([d.update(Buffer.from(w.ct, 'hex')), d.final()]);
  } catch (e) {
    throw new VaultError('PIN 이 맞지 않음', 'badpin');
  }
}

/**
 * 잠금 설정의 변조 방지 값. 키 순서를 고정한 JSON 의 HMAC-SHA256(hex).
 * 잠금 제외 항목(exempt)이 있으면 정렬한 이름 배열을 더한다(없으면 예전 형식이라 기존 KS_LOCK 의 mac 이 그대로 맞음)
 */
function settingsMac(mk, settings) {
  const o = { idleSec: settings.idleSec, maxSec: settings.maxSec, hw: settings.hw };
  const ex = normExempt(settings.exempt);
  if (ex) {
    o.exempt = ex;
  }
  return crypto.createHmac('sha256', mk).update(JSON.stringify(o)).digest('hex');
}

/** 잠금 제외로 지정할 수 있는 이름: 대문자 · 숫자 · _ (KS_ 내부 항목 제외) */
function exemptNameValid(n) {
  return typeof n === 'string' && n.length <= 200 && /^[A-Z0-9_]+$/.test(n) && !n.startsWith('KS_');
}

/** 잠금 제외 목록 정리: 중복 제거 · 정렬. 비었거나 배열이 아니면 null */
function normExempt(list) {
  if (!Array.isArray(list)) {
    return null;
  }
  const out = Array.from(new Set(list.filter((n) => typeof n === 'string'))).sort();
  return out.length ? out : null;
}

/** 일 · 시 · 분 칸(빈 값은 0, 숫자만)을 초로 */
function toSeconds(d, h, m) {
  const part = (s) => {
    const x = String(s == null ? '' : s).trim();
    if (x === '') return 0;
    if (!/^\d+$/.test(x)) throw new VaultError(`시간은 숫자만 입력: ${x}`, 'duration');
    return parseInt(x, 10);
  };
  const sec = part(d) * 86400 + part(h) * 3600 + part(m) * 60;
  if (sec > MAX_SEC) throw new VaultError('최대 30일을 넘을 수 없음', 'duration-max');
  return sec;
}

/** 초를 일 · 시 · 분 칸 문자열로(0 인 칸은 빈 문자열) */
function fromSeconds(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const f = (n) => (n ? String(n) : '');
  return { d: f(Math.floor(s / 86400)), h: f(Math.floor((s % 86400) / 3600)), m: f(Math.floor((s % 3600) / 60)) };
}

/** PIN 최소 자릿수. Keystore(hw)면 4, 아니면 8 */
function pinRule(hw) {
  return { min: hw ? 4 : 8 };
}

/** PIN 검사. 오류 문장 또는 null */
function checkPin(pin, hw) {
  const { min } = pinRule(hw);
  if (typeof pin !== 'string' || !/^\d+$/.test(pin)) return 'PIN 은 숫자만 입력';
  if (pin.length < min) return `PIN 은 ${min}자리 이상`;
  return null;
}

/** 기록된 연속 실패 횟수에 따른 대기 초. 9회까지 0, 10회째 기록부터 60초, 두 배씩 늘어 최대 3600 */
function backoffSec(fails) {
  if (!(fails >= 10)) return 0;
  return Math.min(60 * Math.pow(2, fails - 10), 3600);
}

/** 이미 암호화된 값(ks1:)은 Bitwarden · 폴더로 보내지 않는다 */
function assertPlain(name, pw) {
  if (isSealed(pw)) throw new Error(`암호화된 값은 보내지 않음: ${name}`);
}

module.exports = {
  SEAL, MAX_SEC, KDF, VaultError,
  isSealed, seal, open, newMasterKey, wrap, unwrap, settingsMac, exemptNameValid, normExempt,
  toSeconds, fromSeconds, pinRule, checkPin, backoffSec, assertPlain,
};
