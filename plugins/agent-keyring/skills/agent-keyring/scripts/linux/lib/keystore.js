'use strict';
// Termux 판정과 Android Keystore 비밀. termux-keystore(Termux:API)의 RSA 서명으로 기기 고정 32바이트를 만든다.
const crypto = require('crypto');
const { run, which, isTermux } = require('./common');

const ALIAS = 'agent-keyring-lock';
const CHALLENGE = 'agent-keyring/lock-challenge/v1';
// Termux:API 앱이 없으면 termux-keystore 가 응답 없이 멈추므로 제한 시간을 둔다(고정값).
// 화면의 Keystore 확인(hwStatus)은 3초, 잠금 해제(KS_LOCK hw 가 참일 때)는 SSH 접속 등에서 응답이 늦을 수 있어 10초
const TIMEOUT_MS = 3000;
const UNLOCK_TIMEOUT_MS = 10000;

/** list 출력(JSON 배열: 객체의 alias 칸 또는 문자열)에 별칭이 있는지 */
function hasAlias(list) {
  return list.some((e) => (typeof e === 'string' ? e : e && e.alias) === ALIAS);
}

/** termux-keystore list 를 실행해 JSON 배열로 돌려준다. 실패하면 null */
function listAliases(timeout) {
  const r = run('termux-keystore', ['list'], '', { timeout: timeout || TIMEOUT_MS, killSignal: 'SIGKILL' });
  if (r.code !== 0) {
    return null;
  }
  try {
    const v = JSON.parse(r.out);
    return Array.isArray(v) ? v : null;
  } catch (e) {
    return null;
  }
}

/**
 * 상태와 list 결과를 한 번의 list 실행으로 구한다.
 * unlock 이면 Termux 판정(환경 변수)을 건너뛰고 termux-keystore 를 바로 부르며 제한 시간을 10초로 둔다
 * (Keystore 로 켠 잠금을 SSH 접속처럼 TERMUX_VERSION 이 없는 셸에서 풀 때)
 */
function probe(unlock) {
  if (!unlock && !isTermux()) {
    return { status: { termux: false, available: false, reason: 'not-termux' }, list: null };
  }
  if (!which('termux-keystore')) {
    return { status: { termux: true, available: false, reason: 'no-package' }, list: null };
  }
  const list = listAliases(unlock ? UNLOCK_TIMEOUT_MS : TIMEOUT_MS);
  if (!list) {
    return { status: { termux: true, available: false, reason: 'no-app' }, list: null };
  }
  return { status: { termux: true, available: true, reason: 'ok' }, list };
}

/**
 * Keystore 사용 가능 여부. 환경 변수와 PATH 는 호출 시점에 읽는다.
 * @return {{termux: boolean, available: boolean, reason: string}} reason: not-termux | no-package | no-app | ok
 */
function hwStatus() {
  return probe().status;
}

/**
 * Keystore 서명으로 만든 32바이트 비밀. 챌린지는 표준 입력으로 넘기고 인자에 두지 않는다.
 * list 는 한 번만 실행한다(실패한 list 를 빈 목록으로 보고 기존 키를 다시 만들면 비밀이 바뀐다).
 * @param {boolean} create 별칭이 없으면 RSA 2048 키를 만들지 여부
 * @param {{unlock: boolean}} [opts] unlock: 잠금 해제용(Termux 판정 없이 바로 부르고 list 제한 시간 10초)
 * @return {Buffer|null} 사용할 수 없으면 null
 */
function hwSecret(create, opts) {
  const { list } = probe(Boolean(opts && opts.unlock));
  if (!list) {
    return null;
  }
  if (!hasAlias(list)) {
    if (!create) {
      throw new Error('Android Keystore 서명 실패: 키가 없습니다');
    }
    const g = run('termux-keystore', ['generate', ALIAS, '-a', 'RSA', '-s', '2048'], '', { timeout: 30000, killSignal: 'SIGKILL' });
    if (g.code !== 0) {
      throw new Error('Android Keystore 서명 실패: 키 생성 오류 ' + g.err.trim());
    }
  }
  const s = run('termux-keystore', ['sign', ALIAS, 'SHA256withRSA'], CHALLENGE, { timeout: 30000, killSignal: 'SIGKILL' });
  const sig = s.out.trim();
  if (s.code !== 0 || !sig) {
    throw new Error('Android Keystore 서명 실패: ' + (s.err.trim() || '종료 코드 ' + s.code));
  }
  return crypto.createHash('sha256').update(sig).digest();
}

/** Termux:API 설치 안내(두 줄) */
function installHint() {
  return [
    'Termux:API 앱(F-Droid)을 설치하고 Termux에서 pkg install termux-api 를 실행하면 PIN 4자리로 잠글 수 있습니다.',
    '설치하지 않으면 PIN은 8자리 이상입니다.',
  ];
}

module.exports = { ALIAS, hwStatus, hwSecret, installHint };
