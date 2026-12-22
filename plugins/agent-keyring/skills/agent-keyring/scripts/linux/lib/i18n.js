'use strict';
// 입력창 문구의 영문 지원. 창(저장 화면 · 셋업 화면 · 폴더 선택 · 해지 확인)에 보이는 문구만 옮기고, 표준 출력 · 표준 오류 줄은 한글 그대로 둔다.
// 언어: AGENT_KEYRING_LANG 이 ko · en 이면 그 언어, 아니면 LC_ALL · LC_MESSAGES · LANG 의 처음 비어 있지 않은 값이
//   ko 로 시작하거나 비었거나 C · POSIX · C.* 면 한글, 그 밖에는 영문(macOS · Windows 와 같은 규칙)
// 번역 목록: ../../i18n/linux.json. strings(한글 원문 -> 영문)에서 정확히 찾고, 없으면 patterns([정규식, 치환])를 차례로 적용한다.
// 다른 코드에서 온 동적 문장(창에 표시하는 오류)은 patterns 로 옮긴다
const fs = require('fs');
const path = require('path');

/**
 * 창 문구 언어
 * @param {Object} [env] 환경 변수(기본 process.env)
 * @return {string} 'ko' | 'en'
 */
function uiLang(env = process.env) {
  const want = String(env.AGENT_KEYRING_LANG || '').trim().toLowerCase();
  if (want === 'ko' || want === 'en') {
    return want;
  }
  const loc = [env.LC_ALL, env.LC_MESSAGES, env.LANG].map((v) => String(v || '').trim()).find((v) => v) || '';
  if (/^ko([-_.@]|$)/i.test(loc) || !loc || loc === 'C' || loc === 'POSIX' || loc.startsWith('C.')) {
    return 'ko';
  }
  return 'en';
}

let CATALOG = null;

/** 번역 목록(한 번만 읽음). 읽지 못하면 빈 목록(한글 그대로) */
function catalog() {
  if (CATALOG) {
    return CATALOG;
  }
  let c = {};
  try {
    c = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'i18n', 'linux.json'), 'utf8'));
  } catch (e) {
    c = {};
  }
  const patterns = [];
  (c.patterns || []).forEach((p) => {
    try {
      patterns.push([new RegExp(p[0]), p[1]]);
    } catch (e) {
      // 잘못된 정규식은 뺀다
    }
  });
  CATALOG = { strings: c.strings || {}, patterns };
  return CATALOG;
}

/**
 * 창 문구. 한글이면 그대로, 영문이면 번역 목록에서 찾는다(없으면 한글 그대로). 그 뒤 {0} {1} ... 을 인자로 바꾼다
 * @param {string} text 한글 원문
 * @param {...*} args {n} 자리에 넣을 값
 * @return {string}
 */
function tr(text, ...args) {
  let s = String(text);
  if (uiLang() === 'en') {
    const c = catalog();
    if (Object.prototype.hasOwnProperty.call(c.strings, s)) {
      s = c.strings[s];
    } else {
      const p = c.patterns.find(([re]) => re.test(s));
      if (p) {
        s = s.replace(p[0], p[1]);
      }
    }
  }
  return args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m)) : s;
}

module.exports = { uiLang, tr };
