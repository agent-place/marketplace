// agent-keyring 의 Bitwarden 동기화 (macOS). 키체인 keyring/ 항목(작업 저장소)과 Bitwarden 금고를 양방향으로 맞춘다.
// macOS 기본 JXA 와 CommonCrypto · URLSession 만 쓴다(노드 · bw CLI 불필요). Argon2id 는 macOS 의 jsc 로 argon2.js 를 실행한다.
// 금고의 keyring 폴더는 양방향, 셋업에서 고른 다른 폴더는 Bitwarden -> 키체인 읽기 전용 사본이다.
// 키체인에는 항목(keyring/NAME)과 내부 항목만 둔다: 개인 API 키(keyring/KS_BW_API, 계정 = client_id, 암호 = client_secret),
// 복호화한 사용자 키(keyring/KS_BW_KEY), 만료 전 접근 토큰(keyring/KS_BW_TOKEN), 폴더 동기화 키(keyring/KS_FOLDER_KEY). 마스터 암호는 저장하지 않는다.
// 설정 폴더의 bitwarden/ 에는 받은 금고 사본(vault.json, 암호문 그대로)과 동기화 기준(base.json, 항목 ID · 수정 시각 · 값 해시)을 둔다.
// 사용:
//   osascript -l JavaScript bw.js setup           셋업 창(키링 동기화). Bitwarden 탭: 서버 주소 · API 키 · 마스터 암호로 잠금을 풀고 동기화할 폴더를 고른다.
//                                                 폴더 탭: 폴더 · 기기 이름 · 동기화 암호로 동기화 폴더를 연결하고 첫 동기화를 한다. [저장]은 지금 탭만 처리한다
//   osascript -l JavaScript bw.js folders         동기화할 폴더 선택 창. keyring 폴더는 기본값, 다른 폴더는 읽기 전용(config.json 의 extraFolders)
//   osascript -l JavaScript bw.js disconnect      Bitwarden 연결 해지: 내부 항목 · 금고 사본 · 기준 · 설정을 지운다(키체인 항목 · Bitwarden 금고는 그대로)
//   osascript -l JavaScript bw.js unlock          표준 입력의 마스터 암호로 사용자 키를 풀어 키체인에 둔다(셋업을 마친 뒤 · 시험용)
//   osascript -l JavaScript bw.js sync            키체인과 Bitwarden · 동기화 폴더를 맞춘다(sync.sh 가 부른다). 오프라인이면 종료 코드 2
//   osascript -l JavaScript bw.js pull            금고 사본만 받는다(동기화하지 않음)
//   osascript -l JavaScript bw.js status          서버 · 계정 · 잠금 해제 여부 · 동기화한 항목 수 · 마지막으로 받은 시각
// 동기화 폴더(인터넷이 닿지 않는 PC 와 사용자가 옮기는 암호화 파일 .keyring 로 주고받기. 리눅스와 같은 파일 · 규칙, 아래 "폴더 동기화" 참고):
//   osascript -l JavaScript bw.js folder-connect  표준 입력 JSON {path, name, pass, confirm} 으로 연결하고 첫 동기화를 한다. 입력이 틀리면 종료 코드 1
//   osascript -l JavaScript bw.js folder-disconnect [--remove-file]   연결 해지(폴더 키 · 병합 기준 · 설정의 폴더 경로). --remove-file 은 폴더의 이 PC 파일도 지운다
//   osascript -l JavaScript bw.js folder-status [--fresh]   폴더 · 기기 · 파일 목록. --fresh 는 출력 없이 새로 들어온 다른 기기 파일이 있으면 0, 없으면 1(sync.sh --pull)
//   sync 는 폴더가 연결돼 있으면 폴더 받기 -> Bitwarden(연결돼 있으면) -> 폴더 쓰기 순서로 한다. Bitwarden 없이 폴더만으로도 동작한다
// 키링 잠금(Touch ID): 키체인에 keyring/KS_LOCK 이 있으면 KS_LOCK 을 뺀 값은 ks1: 로 봉인돼 있다. mac/AgentKeyring.app/Contents/MacOS/keyring 으로 열고 봉인한다(값은 표준 입력 · 출력으로만).
//   KS_LOCK 이 없으면 keyring 을 실행하지 않고 ks1: 로 시작하는 값도 그대로 쓴다. ks1: 값은 Bitwarden 과 폴더 파일로 보내지 않는다(assertPlain).
//   KS_NO_PROMPT=1 이면 잠겨 있을 때 Touch ID 창 없이 종료 코드 6(자동 받기 · 자동 동기화가 시작한 동기화)
//   osascript -l JavaScript bw.js lock-enable    표준 입력 JSON {idleSec, maxSec}. keyring enable(Touch ID 로 잠금 해제를 한 번 확인) -> KS_LOCK 저장 -> 평문 항목 전부 봉인(키체인 한 번에, 셋업 창 잠금 탭이 부름)
//   osascript -l JavaScript bw.js lock-disable   모두 열어 평문으로 쓴 뒤 KS_LOCK 삭제(잠겨 있으면 Touch ID)
//   osascript -l JavaScript bw.js lock-settings  표준 입력 JSON {idleSec, maxSec}. keyring settings(Touch ID)가 새 설정으로 상주 프로그램을 시작한 뒤에 KS_LOCK 저장
//   osascript -l JavaScript bw.js lock-reseal    남은 평문 항목 봉인(sync.sh --after-unlock). osascript -l JavaScript bw.js lock-status: 상태 줄(lock.sh status)
//   osascript -l JavaScript bw.js lock-phone-save 표준 입력 {expect, next}. 폰 승인(mac/keyring phone-*)이 바꾼 KS_LOCK 을 예전 값과 같을 때만 저장
//   osascript -l JavaScript bw.js phone-add [--page URL]  폰 승인 등록(lock.sh phone add): Touch ID 뒤 등록 창(QR · 링크)을 띄우고 결과까지 기다린다.
//     잠금 탭 [저장]도 폰 승인이 등록돼 있지 않으면 같은 등록 창을 잇는다. 등록 0, [나중에] · 거부 · 시간 초과 6
//   키링 초기화(lockReset)는 명령이 없다. 셋업 창 잠금 탭의 [키링 초기화]만 부른다(리눅스 PIN 분실과 같음)
//   osascript -l JavaScript bw.js uninstall      플러그인을 지우기 전 정리(cmdUninstall): 확인 창 -> 잠금 끄기 -> git 연결 해지 -> 상주 프로그램 종료 -> (고르면) 동기화 · 설정 삭제
// 종료 코드: 0 성공, 1 실패, 2 네트워크(오프라인), 4 Bitwarden 잠금 해제 필요, 5 마스터 암호 틀림, 6 키링 잠금 해제(Touch ID)를 받지 못함
// 시험용 환경 변수: KS_CONF_DIR(설정 폴더), KS_KEYCHAIN(키체인 파일), KS_BW_CACERT(자체 서명 서버의 인증서),
//   KS_SETUP_TAB(셋업 창의 처음 탭 bitwarden | folder | lock), KS_SETUP_SCRIPT(셋업 창을 띄우지 않고 단계 JSON 실행, setupScriptStep),
//   KS_UNINSTALL_ANSWER(uninstall 확인 창 대신 ok | settings | cancel. KS_KEYCHAIN · KS_CONF_DIR 를 모두 준 때만),
//   KS_TEST_LIST_FAIL(1 이면 키체인 목록 읽기가 실패한 것으로), KS_TEST_UNREADABLE(쉼표로 나눈 이름. 목록에는 있지만 값을 읽지 못한 것으로)
ObjC.import('Foundation');
ObjC.import('stdlib');
ObjC.import('unistd');

ObjC.bindFunction('CCKeyDerivationPBKDF', ['int', ['unsigned int', 'void *', 'unsigned long', 'void *', 'unsigned long', 'unsigned int', 'unsigned int', 'void *', 'unsigned long']]);
ObjC.bindFunction('CCHmac', ['void', ['unsigned int', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *']]);
ObjC.bindFunction('CCCrypt', ['int', ['unsigned int', 'unsigned int', 'unsigned int', 'void *', 'unsigned long', 'void *', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *']]);
ObjC.bindFunction('CCRandomGenerateBytes', ['int', ['void *', 'unsigned long']]);
ObjC.bindFunction('CC_SHA256', ['void *', ['void *', 'unsigned int', 'void *']]);

const PREFIX = 'keyring/';
const NAME_RE = /^[A-Z0-9_]+$/;
const KEY_ITEM = 'KS_BW_KEY';
const API_ITEM = 'KS_BW_API';
const TOKEN_ITEM = 'KS_BW_TOKEN';
// Bitwarden DeviceType.MacOsCLI
const DEVICE_TYPE = '24';
const CLIENT_VERSION = '2026.11.1';

/** 종료 코드를 담은 오류 */
class KsError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/**
 * 프로세스 환경 변수. 없으면 null ($.getenv 는 없는 변수에서 예외를 냄)
 * @param {string} k
 * @return {?string}
 */
function env(k) {
  const v = $.NSProcessInfo.processInfo.environment.objectForKey(k);
  return v.isNil() ? null : v.js;
}

const KEYCHAIN = env('KS_KEYCHAIN');
const CONF_DIR = env('KS_CONF_DIR') || `${env('XDG_CONFIG_HOME') || env('HOME') + '/.config'}/agent-keyring`;
const VAULT = `${CONF_DIR}/bitwarden/vault.json`;
// 스파이크 때 쓰던 색인 캐시. 연결 해지 때 남아 있으면 지운다
const INDEX = `${CONF_DIR}/bitwarden/index.enc`;
const BASE = `${CONF_DIR}/bitwarden/base.json`;

// ── 바이트 ───────────────────────────────────────────────────

/** @return {NSData} UTF-8 바이트 */
const utf8 = (s) => $(s).dataUsingEncoding($.NSUTF8StringEncoding);

/** @return {string} base64 */
const toB64 = (d) => d.base64EncodedStringWithOptions(0).js;

/**
 * base64 를 바이트로. 형식이 틀리면 예외
 * @param {string} s
 * @return {NSData}
 */
function fromB64(s) {
  const d = $.NSData.alloc.initWithBase64EncodedStringOptions($(String(s)), 0);
  if (d.isNil()) {
    throw new KsError('base64 형식이 아닙니다', 1);
  }
  return d;
}

/**
 * UTF-8 바이트를 문자열로. 올바른 UTF-8 이 아니면 예외
 * @param {NSData} d
 * @return {string}
 */
function str(d) {
  const s = $.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding);
  if (s.isNil()) {
    throw new KsError('복호화한 값이 UTF-8 이 아닙니다', 1);
  }
  return s.js;
}

/** 바이트 배열(0~255). 작은 값(크기 · 키 hex)에만 쓴다 */
function bytes(d) {
  const t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out = [];
  let buf = 0;
  let bits = 0;
  for (const ch of toB64(d).replace(/=+$/, '')) {
    buf = ((buf << 6) | t.indexOf(ch)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 255);
    }
  }
  return out;
}

const hex = (d) => bytes(d).map((b) => (b < 16 ? '0' : '') + b.toString(16)).join('');
// NSData.length 는 JXA 에서 문자열로 돌아오므로 숫자로 바꿔 쓴다
const len = (d) => Number(d.length);
const sub = (d, off, len) => d.subdataWithRange($.NSMakeRange(off, len));

/** 바이트 잇기 */
function cat(...ds) {
  const m = $.NSMutableData.data;
  ds.forEach((d) => m.appendData(d));
  return m;
}

function random(n) {
  const out = $.NSMutableData.dataWithLength(n);
  if ($.CCRandomGenerateBytes(out.mutableBytes, n) !== 0) {
    throw new KsError('난수를 만들지 못했습니다', 1);
  }
  return out;
}

// ── 암호 (CommonCrypto) ─────────────────────────────────────

/**
 * PBKDF2-HMAC-SHA256
 * @param {NSData} pass
 * @param {NSData} salt
 * @param {number} iter
 * @return {NSData} 32바이트
 */
function pbkdf2(pass, salt, iter) {
  const out = $.NSMutableData.dataWithLength(32);
  // kCCPBKDF2 = 2, kCCPRFHmacAlgSHA256 = 3
  if ($.CCKeyDerivationPBKDF(2, pass.bytes, len(pass), salt.bytes, len(salt), 3, iter, out.mutableBytes, 32) !== 0) {
    throw new KsError('PBKDF2 실패', 1);
  }
  return out;
}

/** HMAC-SHA256 */
function hmac(key, data) {
  const out = $.NSMutableData.dataWithLength(32);
  // kCCHmacAlgSHA256 = 2
  $.CCHmac(2, key.bytes, len(key), data.bytes, len(data), out.mutableBytes);
  return out;
}

/** SHA-256 */
function sha256(data) {
  const out = $.NSMutableData.dataWithLength(32);
  $.CC_SHA256(data.bytes, len(data), out.mutableBytes);
  return out;
}

const JSC = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc';

/**
 * Argon2id 마스터 키(32바이트). macOS 의 jsc(JavaScriptCore 셸, JIT 사용)로 argon2.js 를 실행해 약 2.5초(실측, Bitwarden 기본값).
 * 암호 · 솔트는 표준 입력으로 넘겨 인자에 드러나지 않는다. jsc 가 없으면 이 프로세스(JIT 없음)에서 계산한다(약 90초)
 * @param {NSData} pass
 * @param {NSData} salt
 * @param {number} t 반복
 * @param {number} m 메모리(KiB)
 * @param {number} p 병렬
 * @return {NSData}
 */
function argon2Key(pass, salt, t, m, p) {
  const dir = selfDir();
  const fm = $.NSFileManager.defaultManager;
  if (fm.isExecutableFileAtPath(JSC)) {
    const r = exec([JSC, `${dir}/argon2.js`, `${dir}/argon2-cli.js`], JSON.stringify({ pw: hex(pass), salt: hex(salt), t, m, p }) + '\n');
    const h = r.out.trim();
    if (r.code === 0 && /^[0-9a-f]{64}$/.test(h)) {
      return hexData(h);
    }
    throw new KsError(`Argon2id 계산에 실패했습니다 (${(r.err || r.out).trim().split('\n').pop()})`, 1);
  }
  warn('jsc 를 찾지 못해 느린 방식으로 Argon2id 를 계산합니다(1~2분)');
  const src = $.NSString.stringWithContentsOfFileEncodingError(`${dir}/argon2.js`, $.NSUTF8StringEncoding, null).js;
  const lib = (0, eval)(`(function () {${src}\nreturn { argon2id: argon2id };\n})()`);
  const toU8 = (d) => new Uint8Array(bytes(d));
  const key = lib.argon2id(toU8(pass), toU8(salt), { t, m, p });
  return hexData(Array.from(key).map((b) => (b < 16 ? '0' : '') + b.toString(16)).join(''));
}

/** 이 스크립트(bw.js)가 있는 폴더 */
function selfDir() {
  const path = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).find((x) => /(^|\/)bw\.js$/.test(x)) || '';
  return path.replace(/\/?bw\.js$/, '') || '.';
}

// ── 창 언어 ─────────────────────────────────────────────────
// 셋업 창 · 폴더 선택 창 · 해지 확인 창의 글은 시스템 언어가 한국어가 아니면 영문(i18n/macos.json)으로 보인다.
// 표준 출력 · 오류 줄은 한글 그대로 둔다(SKILL.md · 시험이 그 문구로 판단)

/**
 * 창 언어. AGENT_KEYRING_LANG(ko | en)이 있으면 그것, 없으면 로케일이 ko 로 시작하거나 비었거나 C · POSIX 면 ko, 그 밖에는 en
 * @param {?string} override AGENT_KEYRING_LANG
 * @param {?string} locale 첫 번째 선호 언어(예: ko-KR, en-US)
 * @return {string} ko | en
 */
function uiLangOf(override, locale) {
  const o = String(override || '').trim().toLowerCase();
  if (o === 'ko' || o === 'en') {
    return o;
  }
  const l = String(locale || '').trim();
  return !l || /^ko([-_.@]|$)/i.test(l) || /^(c|posix)$/i.test(l) || /^c\./i.test(l) ? 'ko' : 'en';
}

// 창 언어와 영문 목록. tr() 을 처음 부를 때 채운다
let UI_TEXT = null;

/** 창 언어(ko | en) */
function uiLang() {
  return uiText().lang;
}

/** 창 언어와 영문 목록(처음 부를 때 읽음) */
function uiText() {
  if (!UI_TEXT) {
    const first = $.NSLocale.preferredLanguages.firstObject;
    const lang = uiLangOf(env('AGENT_KEYRING_LANG'), first.isNil() ? '' : first.js);
    const cat = (lang === 'en' && readJsonSafe(`${selfDir()}/i18n/macos.json`)) || {};
    UI_TEXT = { lang, strings: cat.strings || {}, patterns: (cat.patterns || []).map((p) => [new RegExp(p[0]), p[1]]) };
  }
  return UI_TEXT;
}

/**
 * 창에 보일 글. ko 면 원문, en 이면 목록의 strings 에서 찾고 없으면 patterns(처음 맞는 것)로 바꾸며, 그래도 없으면 원문.
 * 그 뒤 {0} {1} … 을 인자로 바꾼다
 * @param {string} ko 한글 원문
 * @return {string}
 */
function tr(ko, ...args) {
  uiText();
  let s = String(ko);
  if (UI_TEXT.lang === 'en') {
    if (Object.prototype.hasOwnProperty.call(UI_TEXT.strings, s)) {
      s = UI_TEXT.strings[s];
    } else {
      const p = UI_TEXT.patterns.find((x) => x[0].test(s));
      if (p) {
        s = s.replace(p[0], p[1]);
      }
    }
  }
  return s.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}

/** HKDF-Expand(SHA256) 32바이트. Bitwarden 은 마스터 키를 extract 없이 늘린다 */
const hkdfExpand = (prk, info) => hmac(prk, cat(utf8(info), fromB64('AQ==')));

/**
 * 같은 바이트인지 상수 시간으로 비교한다(무작위 키로 한 번 더 HMAC 한 값을 비교)
 * @return {boolean}
 */
function same(a, b) {
  const k = random(32);
  return hmac(k, a).isEqualToData(hmac(k, b));
}

/**
 * AES-256-CBC (PKCS7)
 * @param {number} op 0 암호화, 1 복호화
 * @return {NSData}
 */
function aesCbc(op, key, iv, input) {
  const out = $.NSMutableData.dataWithLength(len(input) + 16);
  const moved = $.NSMutableData.dataWithLength(8);
  // kCCAlgorithmAES = 0, kCCOptionPKCS7Padding = 1
  const rc = $.CCCrypt(op, 0, 1, key.bytes, len(key), iv.bytes, input.bytes, len(input), out.mutableBytes, len(out), moved.mutableBytes);
  if (rc !== 0) {
    throw new KsError(`AES ${op ? '복호화' : '암호화'} 실패 (${rc})`, 1);
  }
  const n = bytes(moved).reduce((acc, b, i) => acc + b * 2 ** (8 * i), 0);
  return sub(out, 0, n);
}

/**
 * 64바이트 키(암호화 32 + MAC 32). Bitwarden 의 예전 형식(AES-CBC-HMAC) 키
 * @param {NSData} d
 * @return {{kind: 'legacy', enc: NSData, mac: NSData, raw: NSData}}
 */
function symKey(d) {
  if (len(d) !== 64) {
    throw new KsError(`키 길이가 맞지 않습니다 (${len(d)})`, 1);
  }
  return { kind: 'legacy', enc: sub(d, 0, 32), mac: sub(d, 32, 32), raw: d };
}

/** 마스터 키를 HKDF 로 늘린 키(사용자 키 암호문을 풀 때 쓴다) */
const stretch = (mk) => ({ kind: 'legacy', enc: hkdfExpand(mk, 'enc'), mac: hkdfExpand(mk, 'mac') });

const toU8 = (d) => new Uint8Array(bytes(d));
const fromU8 = (u8) => hexData(Array.from(u8).map((b) => (b < 16 ? '0' : '') + b.toString(16)).join(''));

// 공용 모듈(cose.js · folder.js)에 넣는 기본 연산. 처음 쓸 때 만든다
let PRIM = null;

/**
 * 공용 모듈(cose.js · folder.js)에 넣는 macOS CommonCrypto 기본 연산. 바이트는 모두 Uint8Array.
 * aesEcb(키, 한 블록) · gcmEncrypt(키, iv, aad, 평문) -> {ct, tag} · gcmDecrypt(키, iv, aad, 암호문, 태그, 태그가 틀리면 예외) ·
 * hmac(키, 데이터, HMAC-SHA256) · random(n) · argon2id(암호, salt, {t, m, p}, 32바이트. argon2Key 와 같이 jsc 로 계산)
 */
function cryptoPrim() {
  if (PRIM) {
    return PRIM;
  }
  ObjC.bindFunction('CCCryptorGCMOneshotEncrypt', ['int', ['unsigned int', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'void *', 'unsigned long']]);
  ObjC.bindFunction('CCCryptorGCMOneshotDecrypt', ['int', ['unsigned int', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'void *', 'unsigned long']]);
  PRIM = {
    aesEcb: (k, block) => {
      const key = fromU8(k);
      const input = fromU8(block);
      const out = $.NSMutableData.dataWithLength(32);
      const moved = $.NSMutableData.dataWithLength(8);
      // kCCEncrypt = 0, kCCAlgorithmAES = 0, kCCOptionECBMode = 2 (덧붙임 없음)
      const rc = $.CCCrypt(0, 0, 2, key.bytes, 32, $.NSMutableData.dataWithLength(16).bytes, input.bytes, 16, out.mutableBytes, 32, moved.mutableBytes);
      if (rc !== 0) {
        throw new KsError(`AES 실패 (${rc})`, 1);
      }
      return toU8(sub(out, 0, 16));
    },
    gcmEncrypt: (k, iv, aad, pt) => {
      const key = fromU8(k);
      const ivd = fromU8(iv);
      const ad = fromU8(aad);
      const p = pt.length ? fromU8(pt) : $.NSMutableData.dataWithLength(1);
      const out = $.NSMutableData.dataWithLength(Math.max(1, pt.length));
      const tag = $.NSMutableData.dataWithLength(16);
      const rc = $.CCCryptorGCMOneshotEncrypt(0, key.bytes, 32, ivd.bytes, 12, ad.bytes, len(ad), p.bytes, pt.length, out.mutableBytes, tag.mutableBytes, 16);
      if (rc !== 0) {
        throw new KsError(`AES-GCM 암호화 실패 (${rc})`, 1);
      }
      return { ct: pt.length ? toU8(out) : new Uint8Array(0), tag: toU8(tag) };
    },
    gcmDecrypt: (k, iv, aad, ct, tag) => {
      const key = fromU8(k);
      const ivd = fromU8(iv);
      const ad = fromU8(aad);
      const c = ct.length ? fromU8(ct) : $.NSMutableData.dataWithLength(1);
      const out = $.NSMutableData.dataWithLength(Math.max(1, ct.length));
      const rc = $.CCCryptorGCMOneshotDecrypt(0, key.bytes, 32, ivd.bytes, 12, ad.bytes, len(ad), c.bytes, ct.length, out.mutableBytes, fromU8(tag).bytes, 16);
      if (rc !== 0) {
        throw new KsError('암호문 검증(AES-GCM)에 실패했습니다', 1);
      }
      return ct.length ? toU8(out) : new Uint8Array(0);
    },
    hmac: (k, data) => toU8(hmac(fromU8(k), fromU8(data))),
    random: (n) => toU8(random(n)),
    argon2id: (pass, salt, o) => toU8(argon2Key(fromU8(pass), fromU8(salt), o.t, o.m, o.p)),
  };
  return PRIM;
}

/**
 * 이 스크립트 폴더의 공용 모듈(cose.js · folder.js)을 불러와 names 의 전역 이름들을 돌려준다
 * @param {string} file
 * @param {string[]} names
 * @return {Object}
 */
function loadShared(file, names) {
  const src = $.NSString.stringWithContentsOfFileEncodingError(`${selfDir()}/${file}`, $.NSUTF8StringEncoding, null);
  if (src.isNil()) {
    throw new KsError(`${file} 를 찾지 못했습니다`, 1);
  }
  return (0, eval)(`(function () {${src.js}\nreturn { ${names.map((n) => `${n}: ${n}`).join(', ')} };\n})()`);
}

// Bitwarden v2 암호화(형식 7, COSE) 처리기. cose.js 를 처음 쓸 때 불러온다
let COSE = null;

/** cose.js 에 macOS CommonCrypto 기본 연산(AES-ECB 한 블록, AES-GCM)을 넣어 만든다 */
function cose() {
  if (!COSE) {
    COSE = loadShared('cose.js', ['createCose']).createCose(cryptoPrim());
  }
  return COSE;
}

// 폴더 동기화 파일 형식 · 병합 판정. folder.js 를 처음 쓸 때 불러온다
let FOLDER = null;

/**
 * folder.js(리눅스와 같은 파일 형식 · 병합 판정)에 기본 연산을 넣어 만든다. FolderError · MIN_PASS 를 함께 둔다
 * @return {Object} createFolder(cryptoPrim()) 의 결과 + { FolderError, MIN_PASS }
 */
function folderLib() {
  if (!FOLDER) {
    const lib = loadShared('folder.js', ['createFolder', 'FolderError', 'MIN_PASS']);
    FOLDER = Object.assign(lib.createFolder(cryptoPrim()), { FolderError: lib.FolderError, MIN_PASS: lib.MIN_PASS });
  }
  return FOLDER;
}

/**
 * 사용자 키 · 항목 키 바이트를 키 객체로. 64바이트는 예전 형식, 65바이트 이상은 Bitwarden v2(COSE 키, XAES-256-GCM)
 * @param {NSData} d
 */
function keyFromBytes(d) {
  if (len(d) === 64) {
    return symKey(d);
  }
  try {
    return cose().parseKeyBytes(toU8(d));
  } catch (e) {
    throw e instanceof KsError ? e : new KsError(e.message, 1);
  }
}

/**
 * 항목 키 암호문을 풀어 키 객체로. 형식 7 은 내용 형식(COSE 키 · 예전 형식 키)에 따라 가른다
 */
function unwrapKey(enc, key) {
  if (String(enc).startsWith('7.')) {
    const r = coseDecrypt(enc, key);
    return r.format === 'cose-key' ? cose().parseCoseKey(r.data) : symKey(fromU8(r.data));
  }
  return symKey(decrypt(enc, key));
}

/** 형식 7 복호화(오류는 KsError 로) */
function coseDecrypt(enc, key) {
  try {
    return cose().decrypt(enc, key);
  } catch (e) {
    throw e instanceof KsError ? e : new KsError(e.message, 1);
  }
}

/** 새 항목 키(64바이트)를 사용자 키로 감싼다. v2 사용자 키면 형식 7(legacy-key) */
function wrapKey(raw, key) {
  return key.kind === 'xaes' ? cose().wrapLegacyKey(toU8(raw), key) : encrypt(raw, key);
}

/**
 * EncString 복호화. 형식 2(AES-256-CBC + HMAC-SHA256)는 MAC 을 먼저 확인하고, 형식 7(Bitwarden v2, COSE · XAES-256-GCM)은 cose.js 로 푼다.
 * 검증에 실패하거나 모르는 형식이면 값을 쓰지 않고 예외
 * @param {string} enc "2.iv|ct|mac"
 * @param {{enc: NSData, mac: NSData}} key
 * @return {NSData}
 */
function decrypt(enc, key) {
  if (String(enc).startsWith('7.')) {
    return fromU8(coseDecrypt(enc, key).data);
  }
  if (key.kind === 'xaes') {
    throw new KsError('형식 2 암호문에 v2 키를 쓸 수 없습니다', 1);
  }
  const m = /^(\d+)\.([^|]+)\|([^|]+)\|([^|]+)$/.exec(String(enc));
  if (!m) {
    const t = /^(\d+)\./.exec(String(enc));
    throw new KsError(t ? `지원하지 않는 암호문 형식입니다 (형식 ${t[1]})` : '암호문 형식이 아닙니다', 1);
  }
  if (m[1] !== '2') {
    throw new KsError(`지원하지 않는 암호문 형식입니다 (형식 ${m[1]})`, 1);
  }
  const iv = fromB64(m[2]);
  const ct = fromB64(m[3]);
  const mac = fromB64(m[4]);
  if (len(iv) !== 16 || len(mac) !== 32 || !same(hmac(key.mac, cat(iv, ct)), mac)) {
    throw new KsError('암호문 검증(MAC)에 실패했습니다', 1);
  }
  return aesCbc(1, key.enc, iv, ct);
}

/** EncString 을 문자열로. 값이 없으면 빈 문자열 */
const decStr = (enc, key) => (enc ? str(decrypt(enc, key)) : '');

/**
 * EncString 암호화(형식 2)
 * @param {NSData} plain
 * @param {{enc: NSData, mac: NSData}} key
 * @return {string}
 */
function encrypt(plain, key) {
  const iv = random(16);
  const ct = aesCbc(0, key.enc, iv, plain);
  return `2.${toB64(iv)}|${toB64(ct)}|${toB64(hmac(key.mac, cat(iv, ct)))}`;
}

// ── 명령 실행 ───────────────────────────────────────────────

/**
 * 명령을 실행한다. input 이 있으면 표준 입력으로 넘긴다(비밀 값을 인자에 드러내지 않기 위해)
 * @param {string[]} args 실행 파일(절대 경로)과 인자
 * @param {string} [input]
 * @return {{out: string, err: string, code: number}}
 */
function exec(args, input) {
  const task = $.NSTask.alloc.init;
  task.launchPath = args[0];
  task.arguments = args.slice(1);
  const o = $.NSPipe.pipe;
  const e = $.NSPipe.pipe;
  const i = $.NSPipe.pipe;
  task.standardOutput = o;
  task.standardError = e;
  task.standardInput = input === undefined ? $.NSFileHandle.fileHandleWithNullDevice : i;
  task.launch;
  if (input !== undefined) {
    i.fileHandleForWriting.writeData(utf8(input));
    i.fileHandleForWriting.closeFile;
  }
  // 출력이 파이프 버퍼보다 클 수 있어 끝까지 읽은 뒤 기다림
  const out = o.fileHandleForReading.readDataToEndOfFile;
  const err = e.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  const s = (d) => {
    const v = $.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding);
    return v.isNil() ? '' : v.js;
  };
  return { out: s(out), err: s(err), code: task.terminationStatus };
}

/** 표준 오류로 한 줄 */
function warn(line) {
  $.NSFileHandle.fileHandleWithStandardError.writeData(utf8(line + '\n'));
}

/** 표준 입력 전체 */
function stdin() {
  const d = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  return str(d);
}

// ── 키체인 ──────────────────────────────────────────────────

const sec = (args) => ['/usr/bin/security'].concat(args, KEYCHAIN ? [KEYCHAIN] : []);

/** security -i 명령 줄의 큰따옴표 값 */
const secQ = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;

/**
 * 키체인 keyring/NAME 항목의 계정 · 암호(키체인에 있는 그대로, 봉인돼 있으면 ks1:) · 봉인에 묶인 사용자(acct) · 사이트(gena). 없으면 null
 * @param {string} name
 * @return {?{user: string, pw: string, acct: string, site: string}}
 */
function kcReadRaw(name) {
  const r = exec(sec(['find-generic-password', '-s', PREFIX + name, '-g']));
  if (r.code !== 0) {
    return null;
  }
  // -g 는 암호를 표준 오류로, 속성을 표준 출력으로 낸다. KS_ 항목 값은 ASCII(base64 · client_secret · ks1:)라 평문 형식만 받는다
  const pw = /^password: "(.*)"$/m.exec(r.err);
  const acct = /"acct"<blob>="(.*)"/.exec(r.out);
  if (!pw) {
    throw new KsError(`키체인 값을 읽지 못했습니다: ${PREFIX}${name}`, 1);
  }
  // 긴 값(봉인한 접근 토큰 등)은 kcWrite 가 KC_CHUNK 바이트씩 <이름>~2 · ~3 … 에 나눠 둔다. 조각이 KC_CHUNK 보다 짧으면 끝
  let value = pw[1];
  for (let i = 2, last = value; last.length === KC_CHUNK; i++) {
    const p = exec(sec(['find-generic-password', '-s', `${PREFIX}${name}~${i}`, '-g']));
    const m = p.code === 0 ? /^password: "(.*)"$/m.exec(p.err) : null;
    if (!m) {
      break;
    }
    last = m[1];
    value += last;
  }
  return { user: acct ? acct[1] : '', pw: value, acct: kcAttr(r.out, 'acct'), site: kcAttr(r.out, 'gena') };
}

/**
 * 키체인 keyring/NAME 항목의 계정과 암호. 없으면 null. 잠금을 쓰고 값이 ks1: 이면 열어서 돌려준다(잠겨 있으면 Touch ID, 받지 못하면 KsError 6)
 * @param {string} name
 * @return {?{user: string, pw: string}}
 */
function kcRead(name) {
  holdGuard();
  const it = kcReadRaw(name);
  if (!it) {
    return null;
  }
  let pw = it.pw;
  if (name !== LOCK_ITEM && isSealed(pw) && lockOn()) {
    pw = openOne(name, it.acct, it.site, pw);
  }
  return { user: it.user, pw };
}

/**
 * 키체인 keyring/NAME 항목의 계정 · 사이트(속성만, 값은 읽지 않음). 없으면 null
 * @return {?{user: string, site: string}}
 */
function kcInfo(name) {
  const r = exec(sec(['find-generic-password', '-s', PREFIX + name]));
  return r.code === 0 ? { user: kcAttr(r.out, 'acct'), site: kcAttr(r.out, 'gena') } : null;
}

/** 키체인 keyring/NAME 항목이 있는지(값은 읽지 않음. 잠겨 있어도 Touch ID 창 없음) */
function kcExists(name) {
  return exec(sec(['find-generic-password', '-s', PREFIX + name])).code === 0;
}

/**
 * 키체인 keyring/NAME 항목 저장. 값은 security -i 의 표준 입력(-X hex)으로 넘겨 인자에 드러나지 않는다.
 * 잠금을 쓰면(KS_LOCK 자신은 빼고) 값을 봉인해 쓰고(사이트는 빈 값), 키체인에 쓴 봉인 값이 그대로인지 확인한다
 * @param {string} name
 * @param {string} user
 * @param {string} value
 * @param {string} [storedValue] 저장 형태로 이미 만든 값(봉인 값 또는 풀어 쓸 평문). 있으면 잠금 상태와 관계없이 그대로 쓴다(lock-enable · lock-disable)
 */
function kcWrite(name, user, value, storedValue) {
  const seal = storedValue !== undefined ? isSealed(storedValue) : name !== LOCK_ITEM && lockOn();
  const stored = storedValue !== undefined ? storedValue : seal ? sealOne(name, user, '', value) : value;
  // 봉인 값은 사이트(빈 값)에 묶이므로 -G 로 사이트를 비운다
  const svc = PREFIX + name;
  const kc = KEYCHAIN ? ' ' + secQ(KEYCHAIN) : '';
  const h = hex(utf8(stored));
  const add = (s, extra, part) => `add-generic-password -U -a ${secQ(user)} -s ${secQ(s)} -l ${secQ(s)}${extra} -X "${part}"${kc}`;
  let lines = [add(svc, seal ? ' -G ""' : '', h)];
  // security -i 한 줄 한도를 넘으면(봉인한 접근 토큰 등) KC_CHUNK 바이트씩 <이름>~2 · ~3 … 에 나눈다(kcReadRaw 가 이어 읽음). KS_ 값은 ASCII 라 바이트 = 글자
  if (len(utf8(lines[0])) > KC_LINE_MAX && /^[\x20-\x7e]*$/.test(stored)) {
    const size = KC_CHUNK * 2;
    lines = [add(svc, seal ? ' -G ""' : '', h.slice(0, size))];
    for (let off = size, i = 2; off < h.length; off += size, i++) {
      lines.push(add(`${svc}~${i}`, '', h.slice(off, off + size)));
    }
  }
  if (lines.some((l) => len(utf8(l)) > KC_LINE_MAX)) {
    throw new KsError(`키체인에 저장하지 못했습니다: ${svc} (값이 너무 김)`, 1);
  }
  // 예전 조각이 남아 있으면 이어 읽히므로 먼저 지운다
  kcDeleteParts(svc);
  lines.forEach((l) => exec(['/usr/bin/security', '-i'], l + '\n'));
  const back = kcReadRaw(name);
  if (!back || back.pw !== stored) {
    throw new KsError(`키체인에 저장하지 못했습니다: ${PREFIX}${name}`, 1);
  }
}

// ── 키링 잠금(Touch ID) ─────────────────────────────────────
// keyring/KS_LOCK 이 있으면 KS_LOCK 을 뺀 값은 ks1: 로 봉인돼 있다. 열기 · 봉인은 mac/AgentKeyring.app/Contents/MacOS/keyring request 에 JSON 을 표준 입력으로 넘긴다
// (값을 인자에 드러내지 않고, NSTask 가 인자의 한글을 자모 분리형으로 바꿔 봉인에 묶인 사용자 · 사이트가 달라지지 않게)

const LOCK_ITEM = 'KS_LOCK';
const SEAL_PREFIX = 'ks1:';
// lockOn() 결과(한 프로세스에서 한 번만 확인)
let LOCK_ON = null;

/** 값이 봉인 형식(ks1:)인지 */
const isSealed = (v) => typeof v === 'string' && v.startsWith(SEAL_PREFIX);

// 임시 잠금(사용 차단)을 이 프로세스에서 이미 풀었거나 걸려 있지 않음을 확인했는지
let HOLD_OK = false;

/** 임시 잠금(사용 차단)이 걸려 있는지: 잠금을 쓰지 않고 설정 폴더에 hold.json 이 있다(lock.sh lock 이 건다. 값은 암호화하지 않음) */
function holdOn() {
  return !lockOn() && $.NSFileManager.defaultManager.fileExistsAtPath(`${CONF_DIR}/hold.json`);
}

/**
 * 값을 읽기 전에 부른다. 임시 잠금이 걸려 있으면 keyring hold-release 로 승인(Touch ID)을 받아 푼다.
 * 받지 못하면 KsError 6(KS_NO_PROMPT=1 이면 창 없이). 한 프로세스에서 한 번만 확인한다
 */
function holdGuard() {
  if (HOLD_OK) {
    return;
  }
  if (holdOn()) {
    agent(['hold-release']);
  }
  HOLD_OK = true;
}

/** 잠금을 쓰는지(keyring/KS_LOCK 항목이 있는지. 값은 읽지 않음) */
function lockOn() {
  if (LOCK_ON === null) {
    LOCK_ON = kcExists(LOCK_ITEM);
  }
  return LOCK_ON;
}

/** 이 파일 옆의 mac/AgentKeyring.app/Contents/MacOS/keyring 절대 경로(환경 변수로 바꾸지 않음) */
function agentPath() {
  let d = selfDir();
  if (!d.startsWith('/')) {
    d = `${$.NSFileManager.defaultManager.currentDirectoryPath.js}/${d}`;
  }
  return `${d}/mac/AgentKeyring.app/Contents/MacOS/keyring`;
}

/** 잠금 · 변조 오류(동기화가 실패 줄로 바꾸지 않고 그대로 멈춤) */
function lockError(message, code) {
  const e = new KsError(message, code);
  e.lock = true;
  return e;
}

/** 항목 변조(사용자 · 사이트가 바뀌었거나 값이 손상됨). 종료 코드 1 */
const tamperError = (name) => lockError(`항목이 변조됨: keyring/${name} (사용자 · 사이트가 바뀜)`, 1);

/**
 * keyring 을 실행한다. 종료 코드 6(잠금 해제를 받지 못함)은 KsError 6, 3(변조)은 KsError 1. KS_NO_PROMPT=1 이면 --no-prompt(bare 가 아닐 때)
 * @param {string[]} args
 * @param {string} [input] 표준 입력
 * @param {boolean} [bare] --no-prompt 를 붙이지 않는다(unlock)
 * @return {string} 표준 출력
 */
function agent(args, input, bare) {
  const r = exec([agentPath()].concat(args, !bare && env('KS_NO_PROMPT') === '1' ? ['--no-prompt'] : []), input);
  const why = r.err.trim();
  if (r.code === 6) {
    throw lockError(why || '키링이 잠겨 있습니다. Touch ID 로 잠금 해제를 승인한 뒤 다시 시도하십시오.', 6);
  }
  if (r.code === 3) {
    throw lockError(why || '항목이 변조됨', 1);
  }
  if (r.code !== 0) {
    throw new KsError(`키링 잠금을 처리하지 못했습니다 (keyring 종료 코드 ${r.code}${why ? `: ${why}` : ''})`, 1);
  }
  return r.out;
}

/**
 * request 한 번. items 수만큼 values 를 돌려준다
 * @return {{values: Array<?string>, tampered: string[]}}
 */
function agentRequest(op, items) {
  let res = null;
  try {
    res = JSON.parse(agent(['request'], JSON.stringify({ op, items })));
  } catch (e) {
    if (e instanceof KsError) {
      throw e;
    }
    res = null;
  }
  if (!res || res.ok !== true || !Array.isArray(res.values) || res.values.length !== items.length) {
    throw new KsError('키링 잠금 상주 프로그램의 응답이 올바르지 않습니다', 1);
  }
  return { values: res.values, tampered: Array.isArray(res.tampered) ? res.tampered : [] };
}

/**
 * 값들을 request 한 번으로 연다. rows = [{name, user, site, value}], ks1: 가 아닌 값은 그대로(keyring 을 부르지 않음)
 * @return {{values: Array<?string>, tampered: string[]}} 변조된 항목의 값은 null
 */
function openMany(rows) {
  const values = rows.map((r) => r.value);
  const idx = [];
  rows.forEach((r, i) => {
    if (isSealed(r.value)) {
      idx.push(i);
    }
  });
  const tampered = [];
  agentBatches(idx.map((i) => ({ i, item: { name: rows[i].name, user: rows[i].user || '', site: rows[i].site || '', value: rows[i].value } }))).forEach((batch) => {
    const res = agentRequest('open', batch.map((b) => b.item));
    batch.forEach((b, k) => {
      values[b.i] = res.tampered.indexOf(b.item.name) >= 0 ? null : res.values[k];
    });
    res.tampered.forEach((n) => {
      if (tampered.indexOf(n) < 0) {
        tampered.push(n);
      }
    });
  });
  return { values, tampered };
}

// 요청 하나의 크기 한도. 상주 프로그램은 4MB 를 넘는 요청을 받지 않으므로 넉넉히 1MB(JSON 길이의 3배로 어림) · 100개씩 나눈다
const AGENT_BATCH_BYTES = 1024 * 1024;
const AGENT_BATCH_ITEMS = 100;

/**
 * request 묶음으로 나눈다. 각 원소의 item(요청에 넣을 객체)의 JSON 길이로 크기를 어림한다
 * @param {Array<{item: Object}>} list
 * @return {Array<Array<{item: Object}>>}
 */
function agentBatches(list) {
  const out = [];
  let cur = [];
  let bytes = 0;
  list.forEach((x) => {
    const n = JSON.stringify(x.item).length * 3;
    if (cur.length && (cur.length >= AGENT_BATCH_ITEMS || bytes + n > AGENT_BATCH_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(x);
    bytes += n;
  });
  if (cur.length) {
    out.push(cur);
  }
  return out;
}

/** ks1: 값 하나를 연다. 변조면 KsError 1 */
function openOne(name, user, site, value) {
  const r = openMany([{ name, user, site, value }]);
  if (r.tampered.length || typeof r.values[0] !== 'string') {
    throw tamperError(name);
  }
  return r.values[0];
}

/** 평문 값 하나를 봉인한다(ks1:). 잠금 제외 항목이면 상주 프로그램이 평문을 그대로 돌려주고, 그 값을 그대로 쓴다 */
function sealOne(name, user, site, pw) {
  const v = agentRequest('seal', [{ name, user: user || '', site: site || '', pw: pw || '' }]).values[0];
  if (v === (pw || '') && !isSealed(v)) {
    return v;
  }
  if (!isSealed(v)) {
    throw new KsError(`키링 잠금으로 봉인하지 못했습니다: ${PREFIX}${name}`, 1);
  }
  return v;
}

/** 잠금을 쓰고 잠겨 있으면 잠금 해제(Touch ID)를 받는다. 받지 못하면 KsError 6. 되돌리기 어려운 단계(폴더 키 교체) 전에 부른다 */
function ensureUnlocked() {
  if (!lockOn()) {
    return;
  }
  if (env('KS_NO_PROMPT') === '1') {
    // unlock 은 늘 창을 띄우므로 창 없이 상태만 본다
    let st = null;
    try {
      st = JSON.parse(exec([agentPath(), 'status']).out).state;
    } catch (e) {
      st = null;
    }
    if (st !== 'open') {
      throw lockError(`키링이 잠겨 있습니다. Touch ID 로 잠금 해제를 승인한 뒤 다시 시도하십시오.${lockPhoneCred() ? '\n폰 승인으로 열려면: lock.sh unlock --phone' : ''}`, 6);
    }
    return;
  }
  agent(['unlock'], undefined, true);
}

/** 이미 봉인된 값(ks1:)은 Bitwarden · 폴더 파일로 보내지 않는다 */
function assertPlain(name, pw) {
  if (isSealed(pw)) {
    throw new KsError(`암호화된 값은 보내지 않음: ${name}`, 1);
  }
}

// ── 설정 · 로컬 사본 ────────────────────────────────────────

function readJson(path, fallback) {
  const s = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
  return s.isNil() ? fallback : JSON.parse(s.js);
}

/** 소유자만 읽고 쓰는 파일로 원자적으로 쓴다 */
function writePrivate(path, text) {
  const fm = $.NSFileManager.defaultManager;
  const dir = path.replace(/\/[^/]+$/, '');
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(dir, true, $({ NSFilePosixPermissions: 0o700 }), null);
  const tmp = `${path}.tmp`;
  if (!$(text).writeToFileAtomicallyEncodingError(tmp, false, $.NSUTF8StringEncoding, null)) {
    throw new KsError(`파일을 쓰지 못했습니다: ${path}`, 1);
  }
  fm.setAttributesOfItemAtPathError($({ NSFilePosixPermissions: 0o600 }), tmp, null);
  fm.removeItemAtPathError(path, null);
  if (!fm.moveItemAtPathToPathError(tmp, path, null)) {
    throw new KsError(`파일을 쓰지 못했습니다: ${path}`, 1);
  }
}

/**
 * config.json 의 bitwarden 설정. 기기 ID 가 없으면 만들어 저장한다
 * @return {{server: string, folder: string, deviceId: string}}
 */
function config() {
  const path = `${CONF_DIR}/config.json`;
  const conf = readJson(path, {});
  const bw = conf.bitwarden || {};
  if (!bw.server) {
    throw new KsError('Bitwarden 서버 주소가 설정되지 않았습니다. 셋업에서 설정하십시오.', 1);
  }
  if (!bw.deviceId) {
    bw.deviceId = $.NSUUID.UUID.UUIDString.js.toLowerCase();
    conf.bitwarden = bw;
    writePrivate(path, JSON.stringify(conf, null, 2) + '\n');
  }
  return { server: bw.server, folder: bw.folder || 'keyring', extraFolders: Array.isArray(bw.extraFolders) ? bw.extraFolders : [], deviceId: bw.deviceId };
}

/**
 * 서버 주소에서 API · identity 주소. bitwarden.com · bitwarden.eu 는 따로 둔 주소를, 자체 서버는 /api · /identity 를 쓴다
 * @param {string} server
 * @return {{api: string, identity: string}}
 */
function urls(server) {
  const s = String(server).trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+/.test(s)) {
    throw new KsError(`Bitwarden 서버 주소는 https:// 로 시작해야 합니다: ${s}`, 1);
  }
  const cloud = /^https:\/\/(?:vault\.)?bitwarden\.(com|eu)$/.exec(s);
  if (cloud) {
    return { api: `https://api.bitwarden.${cloud[1]}`, identity: `https://identity.bitwarden.${cloud[1]}` };
  }
  return { api: `${s}/api`, identity: `${s}/identity` };
}

// ── HTTP (curl) ─────────────────────────────────────────────

/** curl 설정 파일의 큰따옴표 값 */
const curlQ = (s) => `"${String(s).replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;

// 이 프로세스에서 재사용하는 URLSession
let URL_SESSION = null;

/**
 * HTTPS 요청. macOS URL 로딩 시스템(URLSession)을 쓴다. macOS 26 부터 TLS 키 교환에 양자 내성 하이브리드(X25519MLKEM768)를 쓴다
 * (ML-KEM 만 받는 시험 서버로 확인. /usr/bin/curl 의 LibreSSL 은 지원하지 않음). 값은 이 프로세스 안에서만 오가고 인자에 드러나지 않는다.
 * KS_BW_CACERT(자체 서명 시험 서버)가 있으면 그 인증서를 믿도록 curl 로 보낸다(JXA 에서 URLSession 의 신뢰 판단을 바꾸기 어려움)
 * @param {string} method
 * @param {string} url
 * @param {{form?: Object<string,string>, json?: Object, token?: string}} [opt]
 * @return {{status: number, body: *}} JSON 응답이면 파싱한 값
 */
function http(method, url, opt) {
  if (env('KS_BW_CACERT')) {
    return httpCurl(method, url, opt);
  }
  // URL 로딩 클래스(NSURLSession 등)는 Foundation 만 불러와서는 보이지 않아 네트워크를 쓸 때만 Cocoa 를 불러온다(약 0.02초)
  ObjC.import('Cocoa');
  const o = opt || {};
  const req = $.NSMutableURLRequest.requestWithURL($.NSURL.URLWithString(url));
  req.HTTPMethod = method;
  req.timeoutInterval = 20;
  const headers = {
    Accept: 'application/json', 'Device-Type': DEVICE_TYPE, 'Bitwarden-Client-Name': 'cli', 'Bitwarden-Client-Version': CLIENT_VERSION,
  };
  if (o.token) {
    headers.Authorization = `Bearer ${o.token}`;
  }
  let body = null;
  if (o.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8';
    body = Object.keys(o.form).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(o.form[k])}`).join('&');
  } else if (o.json) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    body = JSON.stringify(o.json);
  }
  Object.keys(headers).forEach((k) => req.setValueForHTTPHeaderField(headers[k], k));
  if (body !== null) {
    req.HTTPBody = utf8(body);
  }
  // 쿠키 · 캐시를 디스크에 남기지 않는 세션. 한 명령 안에서는 재사용해 TLS 연결을 다시 맺지 않는다(실측: 첫 요청 약 0.7초, 이후 약 0.23초)
  if (!URL_SESSION) {
    const conf = $.NSURLSessionConfiguration.ephemeralSessionConfiguration;
    conf.timeoutIntervalForRequest = 20;
    // 완료 콜백을 메인 큐에서 받는다. 아래 runUntilDate 가 메인 런루프를 돌릴 때 메인 스레드에서 실행되어, 대기 루프와 콜백이 서로 다른 스레드에서 동시에 JS 를 실행하지 않는다.
    // 기본 큐(백그라운드 스레드)로 받으면 드물게 대기 루프의 ObjC 호출이 "runUntilDate is not a function" 으로 실패했다(재현 안 됨)
    URL_SESSION = $.NSURLSession.sessionWithConfigurationDelegateDelegateQueue(conf, $(), $.NSOperationQueue.mainQueue);
  }
  const session = URL_SESSION;
  let done = null;
  const task = session.dataTaskWithRequestCompletionHandler(req, (data, resp, err) => {
    done = { data, resp, err };
  });
  task.resume;
  const until = Date.now() + 25000;
  while (done === null && Date.now() < until) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  }
  if (done === null) {
    throw new KsError('Bitwarden 서버에 연결하지 못했습니다 (시간 초과)', 2);
  }
  if (done.err && !done.err.isNil()) {
    throw new KsError(`Bitwarden 서버에 연결하지 못했습니다 (${done.err.localizedDescription.js})`, 2);
  }
  const status = Number(done.resp.statusCode);
  const text = done.data && !done.data.isNil() ? (() => {
    const v = $.NSString.alloc.initWithDataEncoding(done.data, $.NSUTF8StringEncoding);
    return v.isNil() ? '' : v.js;
  })() : '';
  let parsed = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (e) {
    // JSON 이 아니면 문자열 그대로
  }
  return { status, body: parsed };
}

/**
 * HTTPS 요청(curl). 자체 서명 시험 서버용(KS_BW_CACERT). 주소 · 헤더 · 본문은 curl 설정(-K -)으로 표준 입력에 넘겨 프로세스 인자에 드러나지 않는다
 * @return {{status: number, body: *}}
 */
function httpCurl(method, url, opt) {
  const o = opt || {};
  const lines = [
    `url = ${curlQ(url)}`, `request = ${curlQ(method)}`, 'silent', 'show-error', 'http1.1', 'max-time = 20', 'proto = "=https"',
    'write-out = "\\n%{http_code}"',
    `header = ${curlQ('Accept: application/json')}`,
    `header = ${curlQ('Device-Type: ' + DEVICE_TYPE)}`,
    `header = ${curlQ('Bitwarden-Client-Name: cli')}`,
    `header = ${curlQ('Bitwarden-Client-Version: ' + CLIENT_VERSION)}`,
  ];
  const ca = env('KS_BW_CACERT');
  if (ca) {
    lines.push(`cacert = ${curlQ(ca)}`);
  }
  if (o.token) {
    lines.push(`header = ${curlQ('Authorization: Bearer ' + o.token)}`);
  }
  if (o.form) {
    lines.push(`header = ${curlQ('Content-Type: application/x-www-form-urlencoded; charset=utf-8')}`);
    lines.push(`data-raw = ${curlQ(Object.keys(o.form).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(o.form[k])}`).join('&'))}`);
  } else if (o.json) {
    lines.push(`header = ${curlQ('Content-Type: application/json; charset=utf-8')}`);
    lines.push(`data-raw = ${curlQ(JSON.stringify(o.json))}`);
  }
  const r = exec(['/usr/bin/curl', '-K', '-'], lines.join('\n') + '\n');
  const cut = r.out.lastIndexOf('\n');
  const status = Number(r.out.slice(cut + 1)) || 0;
  if (r.code !== 0 || status === 0) {
    throw new KsError(`Bitwarden 서버에 연결하지 못했습니다 (${(r.err.trim().split('\n').pop() || 'curl ' + r.code)})`, 2);
  }
  const text = r.out.slice(0, cut);
  let body = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch (e) {
    // JSON 이 아니면 문자열 그대로
  }
  return { status, body };
}

/** 응답 필드. 서버에 따라 camelCase · PascalCase 가 섞여 둘 다 본다 */
function f(o, k) {
  if (!o) {
    return undefined;
  }
  return o[k] !== undefined ? o[k] : o[k[0].toUpperCase() + k.slice(1)];
}

/** 응답 오류 문구 */
function errText(res) {
  const b = res.body || {};
  const m = f(b, 'message') || f(b, 'error_description') || f(b, 'errorModel') && f(f(b, 'errorModel'), 'message') || f(b, 'error');
  return `${res.status}${m ? ' ' + (typeof m === 'string' ? m : JSON.stringify(m)) : ''}`;
}

/**
 * API 키로 접근 토큰을 새로 받는다
 * @return {{t: string, exp: number}} 토큰과 만료 시각(초)
 */
function requestToken(conf, u) {
  const api = kcRead(API_ITEM);
  if (!api || !api.user || !api.pw) {
    throw new KsError(`Bitwarden API 키가 없습니다(${PREFIX}${API_ITEM}). 셋업에서 입력하십시오.`, 4);
  }
  const res = http('POST', `${u.identity}/connect/token`, {
    form: {
      grant_type: 'client_credentials', scope: 'api', client_id: api.user, client_secret: api.pw,
      deviceType: DEVICE_TYPE, deviceIdentifier: conf.deviceId, deviceName: 'agent-keyring',
    },
  });
  const t = f(res.body, 'access_token');
  if (res.status !== 200 || !t) {
    throw new KsError(`Bitwarden 로그인에 실패했습니다 (${errText(res)}). API 키를 확인하십시오.`, 1);
  }
  return { t, exp: Math.floor(Date.now() / 1000) + (Number(f(res.body, 'expires_in')) || 3600) };
}

// 이 프로세스에서 쓰는 접근 토큰
let TOKEN = null;

/**
 * 접근 토큰. 로그인 횟수 제한에 걸리지 않게 만료 1분 전까지 키체인(keyring/KS_BW_TOKEN, 계정 = 만료 시각)에 두고 다시 쓴다
 * @param {boolean} fresh 새로 받기(서버가 401 로 거부했을 때)
 * @return {string}
 */
function accessToken(conf, u, fresh) {
  if (!fresh) {
    if (TOKEN) {
      return TOKEN;
    }
    const c = kcRead(TOKEN_ITEM);
    if (c && Number(c.user) > Date.now() / 1000 + 60) {
      TOKEN = c.pw;
      return TOKEN;
    }
  }
  const r = requestToken(conf, u);
  try {
    kcWrite(TOKEN_ITEM, String(r.exp), r.t);
  } catch (e) {
    // 키체인에 두지 못해도(값이 security -i 한 줄 한도를 넘는 등) 이 명령에서는 그대로 쓴다
  }
  TOKEN = r.t;
  return TOKEN;
}

/**
 * API 요청. 토큰이 거부되면(401) 한 번 새로 받아 다시 보낸다
 * @return {{status: number, body: *}}
 */
function api(conf, u, method, pathAndQuery, opt) {
  const go = (fresh) => http(method, `${u.api}${pathAndQuery}`, Object.assign({}, opt || {}, { token: accessToken(conf, u, fresh) }));
  const res = go(false);
  return res.status === 401 ? go(true) : res;
}

/**
 * 금고를 받아 keyring 폴더 항목만 로컬 사본 형식으로 줄인다(암호문 그대로)
 * @return {Object} 로컬 사본
 */
function fetchVault(conf, u) {
  const res = api(conf, u, 'GET', '/sync?excludeDomains=true');
  if (res.status !== 200 || !res.body) {
    throw new KsError(`금고를 받지 못했습니다 (${errText(res)})`, 1);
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
    fetched: new Date().toISOString(),
  };
}

/** 저장된 사용자 키. 없으면 종료 코드 4 */
function userKey() {
  const k = kcRead(KEY_ITEM);
  if (!k) {
    throw new KsError('Bitwarden 잠금 해제가 필요합니다. 셋업에서 마스터 암호를 입력하십시오.', 4);
  }
  return keyFromBytes(fromB64(k.pw));
}

/**
 * 폴더 ID → { name, primary, rank }. 쓰기 폴더(keyring, rank 0)와 셋업에서 고른 다른 폴더(extraFolders 순서대로 rank 1, 2, ...)만
 */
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

/**
 * 다른 폴더 항목의 키링 이름(환경 변수 <이름>_PW 등에 쓰므로 영문 대문자 · 숫자 · _).
 * 대문자로 바꾸고 영문 · 숫자가 아닌 글자는 _ (예: github.com -> GITHUB_COM). 남는 글자가 없으면(한글 이름 등) ITEM_<항목 ID 앞 8자리>
 */
function derivedName(title, id) {
  const n = String(title).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (n && !n.startsWith('KS_')) {
    return n;
  }
  return `ITEM_${String(id).replace(/[^0-9a-fA-F]/g, '').slice(0, 8).toUpperCase()}`;
}

/**
 * 로컬 사본에서 키링 항목들. 우선순위: keyring 폴더 > 다른 폴더(고른 순서).
 * keyring 폴더는 이름 규칙(keyring/NAME)에 맞는 것만 쓰고, 같은 이름이 여럿이면 모두 빼고 알린다(직접 관리하는 폴더의 실수로 본다).
 * 다른 폴더는 이름을 바꿔 쓰고(derivedName), 앞 순위가 이미 쓴 이름이면 _2, _3 을 붙인다(빼지 않음). 찾기는 웹사이트 · 메모로 한다
 * @return {{items: Object<string, {cipher: Object, key: Object, folder: string, primary: boolean}>, skipped: number, dup: string[]}}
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
    // 항목 키가 있으면 사용자 키로 풀어 그 항목의 칸을 연다
    const k = c.key ? unwrapKey(c.key, key) : key;
    entries.push({ c, k, f, title: decStr(c.name, k) });
  }
  // keyring 폴더 먼저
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
  // 다른 폴더: 고른 순서, 같은 폴더 안에서는 제목 · ID 순(이름이 매번 같게)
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

/** 로컬 사본은 고른 폴더(keyring + extraFolders)의 항목만 남겨 저장한다(폴더 목록은 폴더 선택 창에 쓰려고 모두 둔다) */
function saveVault(vault, key, conf) {
  const folders = selectedFolders(vault, key, conf);
  const trimmed = Object.assign({}, vault, { ciphers: (vault.ciphers || []).filter((c) => folders[c.folderId]) });
  writePrivate(VAULT, JSON.stringify(trimmed));
}

/** 키링 폴더 밖 항목은 바꾸지 않는다(사람이 쓰는 폴더를 AI 가 고치지 않게) */
function ensureWritable(it, name) {
  if (it && !it.primary) {
    throw new KsError(`${PREFIX}${name} 은 ${it.folder} 폴더 항목이라 키링에서 바꾸지 않습니다. Bitwarden 앱에서 고치십시오.`, 1);
  }
}

function loadVault() {
  const v = readJson(VAULT, null);
  if (!v) {
    throw new KsError('Bitwarden 금고를 아직 받지 않았습니다. 셋업에서 잠금 해제하십시오.', 4);
  }
  return v;
}

// ── 목록 거르기(kc.js 와 같은 규칙) ─────────────────────────

/** kc.js siteHost 와 같은 규칙 */
function siteHost(site) {
  let s = String(site || '').trim().toLowerCase();
  const i = s.indexOf('://');
  if (i >= 0) {
    s = s.slice(i + 3);
  }
  s = s.split(/[/?#]/)[0];
  s = s.slice(s.lastIndexOf('@') + 1);
  return s.replace(/:\d*$/, '').replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/** kc.js listMatches 와 같은 규칙 */
function listMatches(it, site, match, any) {
  if (any && site && match) {
    return listMatches(it, site, '') || listMatches(it, '', match);
  }
  if (site) {
    const q = siteHost(site);
    const h = siteHost(it.site);
    if (!q || !h) {
      return false;
    }
    const subd = (a, b) => a.endsWith('.' + b) && b.includes('.');
    if (!(q === h || subd(q, h) || subd(h, q))) {
      return false;
    }
  }
  if (match) {
    const w = match.toLowerCase();
    if (![it.name, it.user, it.site, it.memo].some((x) => String(x || '').toLowerCase().includes(w))) {
      return false;
    }
  }
  return true;
}

/** 목록 줄의 칸에서 탭 · 줄바꿈을 공백으로 */
const cell = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ');

// ── 명령 ────────────────────────────────────────────────────

/** 표준 입력의 마스터 암호로 잠금을 푼다 */
function cmdUnlock() {
  return unlock(stdin().replace(/\r?\n$/, ''));
}

/**
 * 마스터 암호로 사용자 키를 풀어 키체인에 두고 금고를 받는다
 * @param {string} pw 마스터 암호. 저장하지 않는다
 * @return {string} 결과 한 줄
 */
function unlock(pw) {
  if (!pw) {
    throw new KsError('마스터 암호가 비어 있습니다', 1);
  }
  const conf = config();
  const u = urls(conf.server);
  const vault = fetchVault(conf, u);
  if (!vault.email || !vault.userKey) {
    throw new KsError('금고 응답에 계정 정보가 없습니다', 1);
  }
  const pre = http('POST', `${u.identity}/accounts/prelogin`, { json: { email: vault.email } });
  if (pre.status !== 200) {
    throw new KsError(`KDF 설정을 받지 못했습니다 (${errText(pre)})`, 1);
  }
  const kdf = f(pre.body, 'kdf');
  const iter = f(pre.body, 'kdfIterations');
  const email = utf8(vault.email.trim().toLowerCase());
  let mk;
  if (kdf === 0) {
    mk = pbkdf2(utf8(pw), email, iter);
  } else if (kdf === 1) {
    // Argon2id: 솔트는 이메일의 SHA-256, 메모리는 MiB 단위로 온다
    mk = argon2Key(utf8(pw), sha256(email), iter, f(pre.body, 'kdfMemory') * 1024, f(pre.body, 'kdfParallelism'));
  } else {
    throw new KsError(`지원하지 않는 KDF 입니다 (${kdf})`, 1);
  }
  let uk;
  try {
    uk = decrypt(vault.userKey, stretch(mk));
  } catch (e) {
    // 키가 틀리면 MAC 검증에서 걸린다. 그 밖의 오류(형식 등)는 그대로 알린다
    throw /MAC/.test(e.message) ? new KsError('마스터 암호가 맞지 않습니다', 5) : e;
  }
  const userK = keyFromBytes(uk);
  kcWrite(KEY_ITEM, vault.email, toB64(uk));
  saveVault(vault, userK, conf);
  const { items } = vaultItems(vault, userK, conf);
  return `잠금 해제했습니다: ${vault.email} (${conf.folder} 폴더 항목 ${Object.keys(items).length}개)`;
}

/** 금고를 받아 로컬 사본을 바꾼다 */
function cmdPull() {
  const conf = config();
  const u = urls(conf.server);
  const key = userKey();
  const vault = fetchVault(conf, u);
  // 서버의 사용자 키 암호문이 바뀌어도(마스터 암호 변경) 사용자 키는 같다. 항목을 저장된 사용자 키로 풀 수 없으면(키 교체) 잠금 해제를 다시 받는다
  const check = vault.ciphers[0];
  if (check) {
    try {
      if (check.key) {
        unwrapKey(check.key, key);
      } else {
        decrypt(check.name, key);
      }
    } catch (e) {
      throw new KsError('저장된 사용자 키로 금고를 풀지 못했습니다(키 교체). 셋업에서 다시 잠금 해제하십시오.', 4);
    }
  }
  saveVault(vault, key, conf);
  const { items, skipped, dup } = vaultItems(vault, key, conf);
  const out = [`받았습니다: 항목 ${Object.keys(items).length}개 (${[conf.folder].concat(conf.extraFolders).join(', ')} 폴더)`];
  if (skipped) {
    out.push(`이름 규칙에 맞지 않아 뺀 항목 ${skipped}개`);
  }
  if (dup.length) {
    out.push(`같은 이름이 여럿이라 뺀 항목: ${dup.join(', ')}`);
  }
  return out.join('\n');
}


// ── 쓰기(온라인에서만) ──────────────────────────────────────

/** 문자열을 EncString 으로. 빈 값은 null */
const encStr = (s, key) => {
  if (!s) {
    return null;
  }
  return key.kind === 'xaes' ? cose().encryptText(s, key) : encrypt(utf8(s), key);
};

// Bitwarden 서버의 칸 한도(암호화한 문자열 길이). 넘으면 서버가 400 으로 거부한다.
// 메모 · 웹사이트 · 이름은 저장 때 한도(메모 256자, 웹사이트 256바이트)가 더 작아 넘지 않는다
const BW_MAX_PW = 5000;
const BW_MAX_USER = 1000;

// 긴 암호 나누기. 암호 칸 하나에 들어가지 않는 암호는 앞부분을 암호 칸에, 나머지를 숨김 사용자 지정 칸 keyring-pw-2, keyring-pw-3, … 에 차례로 넣는다.
// keyring-pw-sha 에 전체 값의 SHA-256(base64)을 두어 폰 · 웹 금고에서 암호 칸만 고친 경우를 가린다(그때는 암호 칸 값을 쓴다).
// 메모 끝에는 폰 · 웹 금고에서 보는 사람을 위한 안내(PW_NOTE)를 붙이고, 받을 때 떼어 낸다
const PW_PART = 'keyring-pw-';
const PW_SHA = 'keyring-pw-sha';
const PW_PART_BYTES = 3000;
const PW_MAX_PARTS = 20;
const PW_NOTE = '[agent-keyring] 암호가 길어 나눠 저장함: 암호 칸 값 뒤에 숨김 칸 keyring-pw-2, keyring-pw-3 … 의 값을 차례로 이어 붙인 것이 전체 암호. 이 안내와 숨김 칸은 키링 동기화가 관리함';
const PW_NOTE_RE = /(?:\n\n)?\[agent-keyring\] 암호가 길어 나눠 저장함:[\s\S]*$/;

/** UTF-8 바이트 수 */
const utf8Len = (t) => unescape(encodeURIComponent(t)).length;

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
    const b = utf8Len(ch);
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
    .concat([{ type: 1, name: encStr(PW_SHA, k), value: encStr(toB64(sha256(utf8(pw))), k), linkedId: null }]);
}

/** Bitwarden 메모: 나눈 암호면 안내를 덧붙인다 */
const noteText = (memo, split) => (split ? (memo ? `${memo}\n\n${PW_NOTE}` : PW_NOTE) : memo);

/** 항목의 전체 암호. 숨김 칸 조각을 이어 붙이고, 검사값이 맞지 않으면(암호 칸만 고침) 암호 칸 값 */
function cipherPw(c, k) {
  const pw = decStr(c.password, k);
  const fields = (c.fields || []).map((x) => ({ name: decStr(x.name, k), value: decStr(x.value, k) }));
  const parts = fields.filter((x) => /^\d+$/.test(x.name.slice(PW_PART.length)) && x.name.startsWith(PW_PART))
    .sort((a, b) => Number(a.name.slice(PW_PART.length)) - Number(b.name.slice(PW_PART.length)));
  const sha = fields.find((x) => x.name === PW_SHA);
  if (!parts.length || !sha) {
    return pw;
  }
  const full = pw + parts.map((x) => x.value).join('');
  return toB64(sha256(utf8(full))) === sha.value ? full : pw;
}

/** 항목의 메모(나눈 암호 안내를 뗌) */
const cipherMemo = (c, k) => decStr(c.notes, k).replace(PW_NOTE_RE, '');

/** 한도를 넘으면 오류(limit). 서버에 보내기 전에 확인해 매 동기화 실패로 남지 않게 한다 */
function checkLimits(user, pw, encUser, parts) {
  const fail = (m) => {
    const e = new KsError(m, 1);
    e.limit = true;
    throw e;
  };
  if (encUser && encUser.length > BW_MAX_USER) {
    fail(`사용자 이름 ${utf8Len(user)}바이트. Bitwarden 은 암호화 뒤 ${BW_MAX_USER}자(원문 약 ${Math.floor((BW_MAX_USER - 80) * 3 / 4)}바이트)까지 받음`);
  }
  if (parts.length > PW_MAX_PARTS) {
    fail(`암호 ${utf8Len(pw)}바이트. 나눠 담을 수 있는 크기(${PW_MAX_PARTS * PW_PART_BYTES}바이트)를 넘음`);
  }
}

/**
 * 로그인 항목의 URI 한 칸. 공식 클라이언트는 uriChecksum(URI 의 SHA-256 base64 를 암호화한 값)이 맞지 않는 URI 를 버리므로 함께 넣는다
 * @return {{uri: string, uriChecksum: string, match: null}}
 */
const uriEntry = (site, key) => ({ uri: encStr(site, key), uriChecksum: encStr(toB64(sha256(utf8(site))), key), match: null });

/**
 * 서버에 쓰기 위한 준비: 토큰 · 사용자 키 · 최신 금고 · keyring 폴더 항목
 * @return {{conf, u, key, vault, items}}
 */
function session() {
  const conf = config();
  const u = urls(conf.server);
  const key = userKey();
  const vault = fetchVault(conf, u);
  saveVault(vault, key, conf);
  const r = vaultItems(vault, key, conf);
  return { conf, u, key, vault, items: r.items, skipped: r.skipped, dup: r.dup };
}

/** keyring 폴더 ID. 없으면 만든다 */
function folderId(s) {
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
  const res = api(s.conf, s.u, 'POST', '/folders', { json: { name: encStr(s.conf.folder, s.key) } });
  if (res.status !== 200 || !f(res.body, 'id')) {
    throw new KsError(`${s.conf.folder} 폴더를 만들지 못했습니다 (${errText(res)})`, 1);
  }
  return f(res.body, 'id');
}

/** 서버의 항목 전체(우리가 다루지 않는 칸 포함). 고칠 때 다른 칸을 잃지 않게 받은 그대로 다시 보낸다 */
function fullCipher(s, id) {
  const res = api(s.conf, s.u, 'GET', `/ciphers/${id}`);
  if (res.status !== 200 || !res.body) {
    throw new KsError(`항목을 받지 못했습니다 (${errText(res)})`, 1);
  }
  const c = res.body;
  // 응답 필드 이름을 camelCase 로 맞춘다(Vaultwarden 예전 버전은 PascalCase)
  const camel = (o) => {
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
  };
  return camel(c);
}

/** 항목 저장 요청 보내기 */
function putCipher(s, method, pathOnly, body) {
  // encryptedFor: 이 계정의 사용자 키로 암호화했음을 알린다(서버가 확인)
  const res = api(s.conf, s.u, method, pathOnly, { json: Object.assign({}, body, { encryptedFor: s.vault.userId }) });
  if (res.status !== 200) {
    throw new KsError(`Bitwarden 에 저장하지 못했습니다 (${errText(res)})`, 1);
  }
  return res.body;
}


/**
 * 항목 하나를 서버에 쓴다. 같은 이름이 있으면 고치고(다른 칸 · 항목 키 유지, 암호가 바뀌면 암호 기록에 남김), 없으면 새 항목 키로 만든다
 * @return {boolean} 고쳤으면 true, 새로 만들었으면 false
 */
function putItem(s, name, user, site, memo, pw) {
  // 봉인된 값(ks1:)은 서버로 보내지 않는다(암호화하기 전에 확인)
  assertPlain(name, pw);
  const now = new Date().toISOString();
  const old = s.items[name];
  ensureWritable(old, name);
  if (old) {
    const c = fullCipher(s, old.cipher.id);
    const k = old.key;
    const login = c.login || {};
    const oldPw = cipherPw(old.cipher, k);
    if (oldPw && oldPw !== pw) {
      // 칸 하나에 들어가지 않는 예전 값은 암호 기록에 남기지 않는다(기록 칸도 같은 한도)
      const h = encStr(oldPw, k);
      if (h.length <= BW_MAX_PW) {
        c.passwordHistory = [{ password: h, lastUsedDate: now }].concat(c.passwordHistory || []).slice(0, 5);
      }
      login.passwordRevisionDate = now;
    }
    const parts = splitPw(pw, k);
    login.username = encStr(user, k);
    checkLimits(user, pw, login.username, parts);
    login.password = encStr(parts[0], k);
    // 사용자가 더한 다른 사용자 지정 칸은 그대로 두고 우리 숨김 칸만 바꾼다
    c.fields = (c.fields || []).filter((x) => !isPwField(x, k)).concat(pwFields(parts, pw, k));
    const uris = login.uris || [];
    login.uris = site ? [Object.assign({}, uris[0] || {}, uriEntry(site, k), { match: uris[0] ? uris[0].match : null })].concat(uris.slice(1)) : uris.slice(1);
    c.login = login;
    c.notes = encStr(noteText(memo, parts.length > 1), k);
    c.lastKnownRevisionDate = c.revisionDate;
    // 응답의 data(고치기 전 칸을 담은 JSON)를 그대로 보내면 서버가 login · notes 대신 그 값을 써서 수정이 반영되지 않는다
    delete c.data;
    putCipher(s, 'PUT', `/ciphers/${c.id}`, c);
  } else {
    // 새 항목 키(64바이트)를 사용자 키로 감싸 두고, 칸은 항목 키로 암호화(공식 클라이언트와 같은 형식)
    const raw = random(64);
    const k = symKey(raw);
    const parts = splitPw(pw, k);
    const login = { username: encStr(user, k), password: encStr(parts[0], k), uris: site ? [uriEntry(site, k)] : [], totp: null };
    checkLimits(user, pw, login.username, parts);
    putCipher(s, 'POST', '/ciphers', {
      type: 1, folderId: folderId(s), key: wrapKey(raw, s.key), name: encStr(PREFIX + name, k), notes: encStr(noteText(memo, parts.length > 1), k),
      favorite: false, reprompt: 0, login, fields: pwFields(parts, pw, k),
    });
  }
  return Boolean(old);
}

// ── 키체인 항목 옮기기(2.x 에서 3.0 으로) ───────────────────

// 2.x 키체인 항목의 접두어. 앞일수록 우선
const KC_PREFIXES = ['keyring/', 'aisecrets/', 'env/'];
// 2.x 가 긴 값을 나눠 저장한 조각 크기(바이트)
const KC_CHUNK = 1200;

/** hex 문자열을 바이트로 */
function hexData(h) {
  const t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  let buf = 0;
  let bits = 0;
  for (let i = 0; i + 1 < h.length; i += 2) {
    buf = ((buf << 8) | parseInt(h.substr(i, 2), 16)) & 0xffffff;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += t[(buf >> bits) & 63];
    }
  }
  if (bits > 0) {
    out += t[(buf << (6 - bits)) & 63];
  }
  while (out.length % 4) {
    out += '=';
  }
  return fromB64(out);
}

/** security 출력의 속성 값(0x<hex> "..." 또는 "...") */
function kcAttr(text, key) {
  const m = new RegExp(`"${key}"<blob>=(?:0x([0-9A-Fa-f]+)\\s.*|"(.*)"|<NULL>)\\s*$`, 'm').exec(text);
  if (!m) {
    return '';
  }
  return m[1] !== undefined ? str(hexData(m[1])) : (m[2] || '');
}

/**
 * 키체인 항목의 암호. 2.x 처럼 조각(<서비스>~2 · ~3 …)을 이어 읽는다
 * @return {?string}
 */
function kcPassword(svc) {
  holdGuard();
  let hexAll = '';
  for (let i = 1; ; i++) {
    // 계정(-a)으로 거르지 않는다. NSTask 가 한글 계정 이름을 자모 분리형으로 바꿔 찾지 못하고, 2.x 는 이름마다 항목 하나만 둔다
    const r = exec(sec(['find-generic-password', '-s', i === 1 ? svc : `${svc}~${i}`, '-g']));
    if (r.code !== 0) {
      if (i === 1) {
        return null;
      }
      break;
    }
    const line = (/^password: (.*)$/m.exec(r.err) || [])[1] || '';
    let partHex = '';
    const hx = /^0x([0-9A-Fa-f]+)/.exec(line);
    if (hx) {
      partHex = hx[1].toLowerCase();
    } else if (/^".*"$/.test(line)) {
      partHex = hex(utf8(line.slice(1, -1)));
    }
    hexAll += partHex;
    if (partHex.length / 2 !== KC_CHUNK) {
      break;
    }
  }
  return str(hexData(hexAll));
}

// ── 키체인 작업 저장소 (2.x sync.js 와 같은 읽기 · 쓰기) ─────

/** security -i 명령 줄의 한 줄 최대 길이(실측 약 4,096바이트)보다 조금 작게 */
const KC_LINE_MAX = 4000;

/** security 의 mdat("20261126051234Z") hex 를 ISO 시각으로 */
function kcMdat(block) {
  const m = /"mdat"<timedate>=0x([0-9A-Fa-f]+)/.exec(block);
  if (!m) {
    return '';
  }
  const t = str(hexData(m[1])).replace(/\0/g, '');
  const d = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(t);
  return d ? `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6]}Z` : '';
}

/**
 * 키체인의 키링 항목 속성(암호 제외) {이름: {prefix, svc, user, site, memo, mtime}}. dump-keychain 한 번.
 * keyring/ 와 예전 접두어(aisecrets/ · env/), 같은 이름이면 keyring/ 우선. KS_ 는 뺀다
 */
function kcRows() {
  const rows = {};
  const r = env('KS_TEST_LIST_FAIL') ? { code: 1, out: '' } : exec(sec(['dump-keychain']));
  if (r.code !== 0) {
    // 빈 목록으로 보면 모든 항목이 지워진 것으로 판정된다(폴더 파일의 삭제 기록 · Bitwarden 휴지통)
    throw new KsError(`키체인 항목 목록을 읽지 못했습니다 (security dump-keychain 종료 코드 ${r.code})`, 1);
  }
  r.out.split(/\n(?=keychain: )/).forEach((block) => {
    const svc = kcAttr(block, 'svce');
    const prefix = KC_PREFIXES.find((x) => svc.startsWith(x));
    if (!prefix) {
      return;
    }
    const name = svc.slice(prefix.length);
    if (!NAME_RE.test(name) || name.startsWith('KS_')) {
      return;
    }
    if (rows[name] && KC_PREFIXES.indexOf(rows[name].prefix) <= KC_PREFIXES.indexOf(prefix)) {
      return;
    }
    rows[name] = { prefix, svc, user: kcAttr(block, 'acct'), site: kcAttr(block, 'gena'), memo: kcAttr(block, 'icmt'), mtime: kcMdat(block) };
  });
  return rows;
}

/**
 * 키체인의 키링 항목. items = {이름: {user, pw, site, memo, mtime, svc}}. keyring/ 와 예전 접두어(aisecrets/ · env/), 같은 이름이면 keyring/ 우선. KS_ 는 뺀다.
 * unreadable = 목록에는 있지만 암호를 읽지 못한 이름(잠긴 키체인 · 접근 거부 등). 동기화는 이 이름을 지운 것으로 보지 않고 건드리지 않는다.
 * 목록 자체를 읽지 못하면 KsError(kcRows). 키링 잠금을 쓰면 ks1: 값을 열어 넣는다. 잠금 해제를 받지 못하면 KsError 6, 변조면 KsError 1(둘 다 lock 표시)
 * @return {{items: Object, unreadable: string[]}}
 */
function localItems() {
  const rows = kcRows();
  const fake = (env('KS_TEST_UNREADABLE') || '').split(',');
  const items = {};
  const unreadable = [];
  Object.keys(rows).sort().forEach((n) => {
    const pw = fake.indexOf(n) >= 0 ? null : kcPassword(rows[n].svc);
    if (pw !== null) {
      items[n] = Object.assign({}, rows[n], { pw });
    } else {
      unreadable.push(n);
    }
  });
  // 잠금을 쓰면 ks1: 값을 request 한 번으로 연다(잠겨 있으면 Touch ID 한 번). 변조된 항목이 있으면 동기화를 멈춘다(값 없이 넘기지 않음)
  if (lockOn()) {
    const names = Object.keys(items).filter((n) => isSealed(items[n].pw));
    if (names.length) {
      const r = openMany(names.map((n) => ({ name: n, user: items[n].user, site: items[n].site, value: items[n].pw })));
      if (r.tampered.length) {
        throw tamperError(r.tampered[0]);
      }
      // 문자열이 아닌 값(응답 이상)도 변조로 본다(openOne 과 같음)
      const bad = names.find((n, i) => typeof r.values[i] !== 'string');
      if (bad) {
        throw tamperError(bad);
      }
      names.forEach((n, i) => {
        items[n].pw = r.values[i];
      });
    }
  }
  return { items, unreadable };
}

/** 읽지 못한 항목 줄 */
const unreadableLine = (names) => `실패: 키체인에서 값을 읽지 못해 동기화하지 않은 항목: ${names.join(', ')} (키체인 접근 확인 뒤 다시 동기화하십시오)`;

/** 조각(<서비스>~2 · ~3 …)을 모두 지운다 */
function kcDeleteParts(svc) {
  for (let i = 2; exec(sec(['find-generic-password', '-s', `${svc}~${i}`])).code === 0; i++) {
    while (exec(sec(['delete-generic-password', '-s', `${svc}~${i}`])).code === 0) {
      // 같은 이름이 여러 계정으로 있으면 모두 지움
    }
  }
}

/**
 * 키체인 keyring/NAME 에 쓴다(2.x writeLocal 과 같음). 값은 security -i 의 표준 입력(-X hex)으로 넘기고, 긴 값은 조각으로 나눈다.
 * 예전 계정 · 예전 접두어 항목은 지운다. 다시 읽어 같아야 성공. 키링 잠금을 쓰면 값을 봉인해 쓴다(받지 못하면 KsError 6)
 * storedValue 가 있으면 저장 형태로 이미 만든 값이라 그대로 쓴다(lock-enable · lock-disable)
 * @return {boolean}
 */
function writeLocal(name, item, previous, storedValue) {
  if ([item.user, item.site, item.memo].some((v) => /[\r\n]/.test(v || ''))) {
    return false;
  }
  const svc = PREFIX + name;
  const kc = KEYCHAIN ? ` ${secQ(KEYCHAIN)}` : '';
  // 잠금을 쓰면 봉인해 쓴다(사용자 · 사이트에 묶임)
  const stored = storedValue !== undefined ? storedValue : lockOn() ? sealOne(name, item.user, item.site, item.pw) : (item.pw || '');
  const h = hex(utf8(stored));
  // 빈 웹사이트 · 메모도 넘긴다. 빼면 add -U 가 이미 있는 항목의 예전 값을 그대로 둔다(Bitwarden 에서 지운 칸이 키체인에 남음)
  const first = `add-generic-password -U -a ${secQ(item.user || '')} -s ${secQ(svc)} -l ${secQ(svc)} -G ${secQ(item.site || '')} -j ${secQ(item.memo || '')}`;
  const size = KC_CHUNK * 2;
  const lines = [`${first} -X "${h.slice(0, size)}"${kc}`];
  for (let off = size, i = 2; off < h.length; off += size, i++) {
    lines.push(`add-generic-password -U -a ${secQ(item.user || '')} -s ${secQ(`${svc}~${i}`)} -l ${secQ(`${svc}~${i}`)} -X "${h.slice(off, off + size)}"${kc}`);
  }
  if (lines.some((l) => len(utf8(l)) > KC_LINE_MAX)) {
    return false;
  }
  // 사용자 이름이 바뀌면 add -U 가 새 항목을 만들므로 같은 서비스의 예전 항목을 먼저 지운다
  if (previous && previous.svc === svc && previous.user !== item.user) {
    while (exec(sec(['delete-generic-password', '-s', svc])).code === 0) {
      // 같은 서비스의 항목을 모두 지움
    }
  }
  kcDeleteParts(svc);
  lines.forEach((l) => exec(['/usr/bin/security', '-i'], l + '\n'));
  KC_PREFIXES.filter((x) => x !== PREFIX).forEach((x) => {
    while (exec(sec(['delete-generic-password', '-s', x + name])).code === 0) {
      // 예전 접두어에 남은 같은 이름은 지움(keyring/ 로 옮겨짐)
    }
  });
  return kcPassword(svc) === stored;
}

/** 키체인의 키링 항목(모든 접두어 · 조각)을 지운다 */
function deleteLocal(name) {
  KC_PREFIXES.forEach((x) => {
    while (exec(sec(['delete-generic-password', '-s', x + name])).code === 0) {
      // 같은 이름이 여러 계정으로 있으면 모두 지움
    }
  });
  kcDeleteParts(PREFIX + name);
}

// ── 키링 잠금 켜기 · 끄기 · 설정 · 재봉인 · 상태(bw.js lock-*) ──
// 리눅스 lockstore.js 의 순서와 같다. 표준 출력 · 오류 줄은 한글 그대로(위 규칙)

const LOCK_MAX_SEC = 2592000;

/** 초 -> "1일 4시간 30분"(0 인 부분은 뺌). 0 초는 '사용 안 함' */
function durText(sec) {
  let n = Math.floor(Number(sec) || 0);
  if (n <= 0) {
    return '사용 안 함';
  }
  const parts = [];
  [['일', 86400], ['시간', 3600], ['분', 60]].forEach(([u, v]) => {
    if (n >= v) {
      parts.push(`${Math.floor(n / v)}${u}`);
      n %= v;
    }
  });
  return parts.length ? parts.join(' ') : '1분 미만';
}

/** 결과 줄 끝에 붙이는 잠금 제외 수(", 잠금 제외 N개"). 없으면 빈 문자열 */
const exemptText = (ex) => (Array.isArray(ex) && ex.length ? `, 잠금 제외 ${ex.length}개` : '');

/** 설정 요약 "마지막 사용 후 <기간>, 최대 <기간>" */
const lockSettingsText = (idleSec, maxSec) => `마지막 사용 후 ${durText(idleSec)}, 최대 ${durText(maxSec)}`;

/** 표준 입력 JSON {idleSec, maxSec[, kind]} 확인. maxSec 0(비움)은 최대 시간 없음(0 으로 저장) */
function lockInput() {
  let o = null;
  try {
    o = JSON.parse(stdin());
  } catch (e) {
    o = null;
  }
  const sec = (v, label) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > LOCK_MAX_SEC) {
      throw new KsError(`${label}은(는) 0~${LOCK_MAX_SEC} 초의 정수여야 합니다`, 1);
    }
    return v;
  };
  if (!o || typeof o !== 'object') {
    throw new KsError('입력 형식 오류: {idleSec, maxSec}', 1);
  }
  const idleSec = sec(o.idleSec, '마지막 사용 후 시간');
  const maxSec = sec(o.maxSec, '최대 시간');
  const input = { idleSec, maxSec };
  // kind 는 시험 빌드의 감싸기 종류를 고르는 전달용. 배포 keyring 은 test 를 거부한다
  if (o.kind !== undefined) {
    input.kind = o.kind;
  }
  if (o.exempt !== undefined) {
    if (!Array.isArray(o.exempt) || o.exempt.some((n) => typeof n !== 'string' || !NAME_RE.test(n) || n.startsWith('KS_'))) {
      throw new KsError('입력 형식 오류: exempt 는 항목 이름 배열', 1);
    }
    input.exempt = o.exempt;
  }
  return input;
}

/** pid 프로세스가 없다고 확인됐으면 false. 권한 없음 · 실행 실패 등 확인하지 못한 경우는 살아 있는 것으로 본다(불확실하면 회수하지 않음) */
function pidAlive(pid) {
  try {
    const r = exec(['/bin/kill', '-0', String(pid)]);
    return !(r.code !== 0 && /no such process/i.test(r.err));
  } catch (e) {
    return true;
  }
}

/** owner 파일 내용(공백 제거). 없거나 읽지 못하면 '' */
function syncLockOwner(dir) {
  const s = $.NSString.stringWithContentsOfFileEncodingError(`${dir}/owner`, $.NSUTF8StringEncoding, null);
  return s.isNil() ? '' : ObjC.unwrap(s).trim();
}

/** 폴더 수정 시각이 10초보다 오래됐는지 */
function syncLockOld(dir) {
  const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(dir, null);
  const mt = attrs.isNil() ? $() : attrs.objectForKey('NSFileModificationDate');
  return !mt.isNil() && -mt.timeIntervalSinceNow > 10;
}

/** owner 가 유효한 pid 면 그 프로세스가 없을 때, owner 가 없거나 pid 가 아니면 폴더가 10초보다 오래됐을 때 오래된 잠금 */
function syncLockStaleFor(dir, owner) {
  return /^[0-9]+$/.test(owner) && Number(owner) > 0 ? !pidAlive(owner) : syncLockOld(dir);
}

/**
 * 오래된 sync.lock 을 회수한다. 판단한 뒤 폴더 이름을 바꿔(원자적, 한 프로세스만 성공) 옮기고, 옮긴 폴더가 판단한 것과 같은지 다시 확인한 뒤 지운다.
 * 그 사이 다른 프로세스가 새로 잡았으면(다른 owner) sync.lock 이 비어 있을 때만 이름을 되돌리고, 아니면 그대로 둔다. 지웠으면 true
 */
function syncLockReclaim(dir) {
  const fm = $.NSFileManager.defaultManager;
  if (!fm.fileExistsAtPath(dir)) {
    return false;
  }
  const owner = syncLockOwner(dir);
  if (!syncLockStaleFor(dir, owner)) {
    return false;
  }
  const moved = `${dir}.stale.${$.NSProcessInfo.processInfo.processIdentifier}.${Math.floor(Math.random() * 1e9)}`;
  if (!fm.moveItemAtPathToPathError(dir, moved, null)) {
    return false;
  }
  if (syncLockOwner(moved) !== owner || !syncLockStaleFor(moved, owner)) {
    if (!fm.fileExistsAtPath(dir)) {
      fm.moveItemAtPathToPathError(moved, dir, null);
    }
    return false;
  }
  fm.removeItemAtPathError(moved, null);
  return true;
}

/** 설정 폴더의 sync.lock(sync.sh 와 같은 폴더 잠금)을 잡고 fn 을 실행한다. owner 에 내 pid 를 쓰고, 오래된 잠금은 회수한다. waitSec 초 안에 잡지 못하면 null */
function withSyncLock(waitSec, fn) {
  const fm = $.NSFileManager.defaultManager;
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(CONF_DIR, true, $({ NSFilePosixPermissions: 0o700 }), null);
  const dir = `${CONF_DIR}/sync.lock`;
  const mine = String($.NSProcessInfo.processInfo.processIdentifier);
  const take = () => fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(dir, false, $(), null);
  let got = false;
  for (let i = 0; i <= waitSec * 5 && !got; i++) {
    got = take() || (syncLockReclaim(dir) && take());
    if (!got && i < waitSec * 5) {
      $.NSThread.sleepForTimeInterval(0.2);
    }
  }
  if (!got) {
    return null;
  }
  if (!$(`${mine}\n`).writeToFileAtomicallyEncodingError(`${dir}/owner`, true, $.NSUTF8StringEncoding, null)) {
    $.rmdir(dir);
    throw new KsError(`동기화 잠금의 owner 를 쓰지 못했습니다 (${dir})`, 1);
  }
  try {
    return { value: fn() };
  } finally {
    // 내 owner 면 owner 와 폴더를 지운다. owner 가 없으면 폴더만(빈 폴더만 지워짐). 남의 owner 면 그대로 둔다
    const o = syncLockOwner(dir);
    if (o === mine) {
      fm.removeItemAtPathError(`${dir}/owner`, null);
    }
    if (o === mine || o === '') {
      $.rmdir(dir);
    }
  }
}

const syncBusy = () => new KsError(`다른 동기화가 진행 중입니다 (${CONF_DIR}/sync.lock). 끝난 뒤 다시 실행하십시오.`, 1);

/** 키체인의 KS_ 비밀 항목 이름(KS_BW_API · KS_FOLDER_KEY 등, KS_LOCK 제외). dump-keychain 은 값을 읽지 않는다 */
function kcKsNames() {
  const r = exec(sec(['dump-keychain']));
  if (r.code !== 0) {
    throw new KsError(`키체인 항목 목록을 읽지 못했습니다 (security dump-keychain 종료 코드 ${r.code})`, 1);
  }
  const names = [];
  r.out.split(/\n(?=keychain: )/).forEach((block) => {
    const m = /^keyring\/(KS_[A-Z0-9_]+)$/.exec(kcAttr(block, 'svce'));
    if (m && m[1] !== LOCK_ITEM && names.indexOf(m[1]) < 0) {
      names.push(m[1]);
    }
  });
  return names.sort();
}

/**
 * 잠금이 다루는 키체인 항목 전부(일반 항목 + KS_ 비밀, KS_LOCK 제외). pw 는 키체인에 있는 그대로(봉인돼 있으면 ks1:)
 * @return {{list: Array<{name: string, ks: boolean, user: string, site: string, memo: string, svc: string, mtime: string, row: ?Object, pw: string}>, unreadable: string[]}}
 */
function lockTargets() {
  const rows = kcRows();
  const fake = (env('KS_TEST_UNREADABLE') || '').split(',');
  const list = [];
  const unreadable = [];
  Object.keys(rows).sort().forEach((n) => {
    const pw = fake.indexOf(n) >= 0 ? null : kcPassword(rows[n].svc);
    if (pw === null) {
      unreadable.push(n);
    } else {
      list.push({ name: n, ks: false, user: rows[n].user, site: rows[n].site, memo: rows[n].memo, svc: rows[n].svc, mtime: rows[n].mtime, row: rows[n], pw });
    }
  });
  kcKsNames().forEach((n) => {
    const it = kcReadRaw(n);
    if (it) {
      list.push({ name: n, ks: true, user: it.acct, site: it.site, memo: '', svc: PREFIX + n, mtime: '', row: null, pw: it.pw });
    } else {
      unreadable.push(n);
    }
  });
  return { list, unreadable };
}

/** 항목 목록을 request 묶음(agentBatches)으로 봉인해 저장한다. 사용자 · 사이트 · 메모는 그대로. 쓰지 못한 이름을 돌려준다 */
function sealTargets(list) {
  const failed = [];
  agentBatches(list.map((t) => ({ t, item: { name: t.name, user: t.user || '', site: t.ks ? '' : t.site || '', pw: t.pw } }))).forEach((b) => {
    const batch = b.map((x) => x.t);
    const res = agentRequest('seal', b.map((x) => x.item));
    batch.forEach((t, k) => {
      const v = res.values[k];
      if (!t.ks && v === t.pw && !isSealed(v)) {
        // 잠금 제외 항목: 상주 프로그램이 평문을 그대로 돌려줌(봉인하지 않고 그대로 둠)
        t.exempt = true;
      } else if (!isSealed(v)) {
        failed.push(t.name);
      } else if (t.ks) {
        try {
          kcWrite(t.name, t.user, t.pw, v);
        } catch (e) {
          if (t.name !== TOKEN_ITEM) {
            failed.push(t.name);
          } else {
            // 접근 토큰은 봉인하면 security -i 한 줄 한도를 넘을 수 있다. 다시 받을 수 있는 캐시이므로 평문으로 두지 않고 지운다
            exec(sec(['delete-generic-password', '-s', PREFIX + TOKEN_ITEM]));
            kcDeleteParts(PREFIX + TOKEN_ITEM);
            t.dropped = true;
          }
        }
      } else if (!writeLocal(t.name, { user: t.user, site: t.site, memo: t.memo, pw: t.pw }, t.row, v)) {
        failed.push(t.name);
      }
    });
  });
  return failed;
}

/** 다시 쓴 항목의 키체인 mdat 가 바뀌므로, 기록부(orig.json)의 마지막 동기화 mdat 를 새 값으로 맞춘다(동기화가 로컬 수정으로 보지 않게) */
function ledgerFollow(list) {
  const before = {};
  list.forEach((t) => {
    if (!t.ks && t.mtime) {
      before[t.name] = t.mtime;
    }
  });
  const book = readLedger();
  let rows = null;
  try {
    rows = kcRows();
  } catch (e) {
    return;
  }
  let changed = false;
  Object.keys(before).forEach((n) => {
    if (book[n] && book[n].mtime === before[n] && rows[n] && rows[n].mtime && rows[n].mtime !== before[n]) {
      book[n].mtime = rows[n].mtime;
      changed = true;
    }
  });
  if (changed) {
    writeLedger(book);
  }
}

/**
 * 열린 상주 프로그램이 설정 HMAC 을 확인한 잠금 제외 목록. 열려 있지 않거나 예전 상주 프로그램이면 null
 * @return {?string[]}
 */
function agentExempt() {
  const st = agentJson(['status']);
  return st && st.state === 'open' && Array.isArray(st.exempt) ? st.exempt : null;
}

/**
 * KS_LOCK 의 잠금 제외 목록(표시용. HMAC 은 확인하지 않음). 잠금을 쓰지 않거나 읽지 못하면 빈 배열
 * @return {string[]}
 */
function lockExemptNames() {
  try {
    const cur = kcReadRaw(LOCK_ITEM);
    const ex = cur ? JSON.parse(cur.pw).exempt : null;
    return Array.isArray(ex) ? ex.filter((n) => typeof n === 'string') : [];
  } catch (e) {
    return [];
  }
}

/**
 * 봉인되지 않은 항목을 봉인한다(force 면 ks1: 로 시작하는 평문도 — 켜기 직전에는 모든 값이 평문). 잠금을 쓰고 열려 있어야 한다.
 * 잠금 제외 항목(상주 프로그램이 확인한 목록)은 봉인하지 않고, 봉인돼 있으면 열어 평문으로 쓴다(제외로 바꾼 뒤 · 중단된 저장을 다음 잠금 해제에서 맞춤).
 * sync.lock 안에서 부른다. 기다리는 동안 다른 프로세스가 잠금을 껐을 수 있으므로 KS_LOCK 을 다시 확인하고, 없으면 아무것도 하지 않는다
 * @return {{count: number, failed: string[], unreadable: string[], freed: number, freeFailed: string[]}}
 */
function sealPlainItems(force) {
  LOCK_ON = null;
  if (!lockOn()) {
    return { count: 0, failed: [], unreadable: [], freed: 0, freeFailed: [] };
  }
  const t = lockTargets();
  const ex = agentExempt() || [];
  const isEx = (x) => !x.ks && ex.indexOf(x.name) >= 0;
  // 평문이 우연히 ks1: 로 시작하는 항목을 먼저 봉인한다(도중에 멈춰도 남는 것은 보통 값). 잠금 제외라도 ks1: 로 시작하는 평문은 봉인한다(구분할 수 없음)
  const todo = t.list.filter((x) => (force ? !isEx(x) || isSealed(x.pw) : !isSealed(x.pw) && !isEx(x)))
    .sort((a, b) => Number(isSealed(b.pw)) - Number(isSealed(a.pw)));
  const failed = todo.length ? sealTargets(todo) : [];
  const sealed = todo.filter((x) => !x.exempt && !x.dropped);
  // 잠금 제외인데 봉인돼 있는 항목은 열어 평문으로 쓴다
  const free = force ? [] : t.list.filter((x) => isEx(x) && isSealed(x.pw));
  const freeFailed = [];
  if (free.length) {
    const r = openMany(free.map((x) => ({ name: x.name, user: x.user, site: x.site, value: x.pw })));
    free.forEach((x, i) => {
      const v = r.values[i];
      if (typeof v !== 'string' || isSealed(v) || !writeLocal(x.name, { user: x.user, site: x.site, memo: x.memo, pw: v }, x.row, v)) {
        freeFailed.push(x.name);
      }
    });
  }
  if (sealed.length || free.length) {
    ledgerFollow(sealed.concat(free));
  }
  return { count: sealed.length - failed.length, failed, unreadable: t.unreadable, freed: free.length - freeFailed.length, freeFailed };
}

function lockProblemLines(r) {
  const lines = [];
  if (r.failed.length) {
    lines.push(`실패: 암호화하지 못한 항목: ${r.failed.join(', ')}`);
  }
  if (r.unreadable.length) {
    lines.push(`실패: 값을 읽지 못해 암호화하지 못한 항목: ${r.unreadable.join(', ')}`);
  }
  if (r.freeFailed && r.freeFailed.length) {
    lines.push(`실패: 잠금 제외 항목을 평문으로 쓰지 못함: ${r.freeFailed.join(', ')}`);
  }
  return lines;
}

/**
 * lock-enable(셋업 창은 input 을 직접 넘김): sync.lock 안에서 KS_LOCK 재확인 -> keyring enable(Touch ID 로 잠금 해제 확인, 거부면 6 으로 아무것도 바꾸지 않음)
 * -> KS_LOCK 저장(실패하면 quit 후 중단) -> 평문 항목 전부 봉인
 */
function lockEnable(input0) {
  const input = input0 || lockInput();
  if (kcExists(LOCK_ITEM)) {
    throw new KsError('이미 잠금을 쓰고 있습니다', 1);
  }
  const res = withSyncLock(60, () => {
    // 기다리는 동안 다른 프로세스가 켰을 수 있다
    LOCK_ON = null;
    if (kcExists(LOCK_ITEM)) {
      throw new KsError('이미 잠금을 쓰고 있습니다', 1);
    }
    const lockJson = agent(['enable'], JSON.stringify(input), true).trim();
    try {
      kcWrite(LOCK_ITEM, '', lockJson);
    } catch (e) {
      try {
        agent(['quit'], undefined, true);
      } catch (e2) {
        // 상주 프로그램을 끝내지 못해도 원래 오류를 낸다
      }
      throw e;
    }
    LOCK_ON = true;
    return sealPlainItems(true);
  });
  if (!res) {
    throw syncBusy();
  }
  const line = `잠금을 켰습니다: 항목 ${res.value.count}개 암호화, ${lockSettingsText(input.idleSec, input.maxSec)}${exemptText(input.exempt)}`;
  const problems = lockProblemLines(res.value);
  if (problems.length) {
    throw new KsError([line].concat(problems, ['잠금은 켜졌습니다. 잠금 해제 때 남은 항목을 다시 암호화합니다']).join('\n'), 1);
  }
  return line + directReadNote();
}

/** 키체인을 직접 읽는 git · 셸 설정이 있으면 그 안내(앞에 줄바꿈). 잠금을 켜면 그 설정은 암호문을 읽는다. 없거나 찾지 못하면 빈 문자열 */
function directReadNote() {
  try {
    const r = exec(['/bin/sh', `${selfDir()}/git.sh`, 'check', '--quiet']);
    return r.code === 0 && r.out.trim() ? `\n${r.out.trimEnd()}` : '';
  } catch (e) {
    return '';
  }
}

/** lock-disable: 잠금 해제(잠겨 있으면 Touch ID) -> sync.lock 안에서 KS_LOCK 재확인 -> 모두 연 뒤에 평문으로 쓴다 -> KS_LOCK 삭제(실패하면 오류) -> keyring quit */
function lockDisable() {
  if (!kcExists(LOCK_ITEM)) {
    throw new KsError('잠금을 쓰지 않습니다', 1);
  }
  LOCK_ON = true;
  ensureUnlocked();
  const hadPhone = Boolean(lockPhoneCred());
  const res = withSyncLock(60, () => {
    // 기다리는 동안 다른 프로세스가 껐거나 초기화했을 수 있다
    LOCK_ON = null;
    if (!lockOn()) {
      throw new KsError('잠금을 쓰지 않습니다', 1);
    }
    const t = lockTargets();
    if (t.unreadable.length) {
      throw new KsError(`값을 읽지 못한 항목이 있어 잠금을 끌 수 없습니다: ${t.unreadable.join(', ')} (키체인 접근 확인 뒤 다시 실행하십시오)`, 1);
    }
    const sealed = t.list.filter((x) => isSealed(x.pw));
    // 모두 푼 뒤에 쓴다(변조된 항목이 있으면 아무것도 바꾸지 않음)
    const r = openMany(sealed.map((x) => ({ name: x.name, user: x.user, site: x.site, value: x.pw })));
    if (r.tampered.length) {
      throw tamperError(r.tampered[0]);
    }
    const bad = sealed.find((x, i) => typeof r.values[i] !== 'string');
    if (bad) {
      throw tamperError(bad.name);
    }
    const failed = [];
    sealed.forEach((x, i) => {
      if (x.ks) {
        kcWrite(x.name, x.user, r.values[i], r.values[i]);
      } else if (!writeLocal(x.name, { user: x.user, site: x.site, memo: x.memo, pw: r.values[i] }, x.row, r.values[i])) {
        failed.push(x.name);
      }
    });
    if (failed.length) {
      throw new KsError(`평문으로 쓰지 못한 항목이 있어 잠금을 끄지 않습니다: ${failed.join(', ')} (잠금은 그대로 켜져 있음)`, 1);
    }
    ledgerFollow(sealed);
    while (exec(sec(['delete-generic-password', '-s', PREFIX + LOCK_ITEM])).code === 0) {
      // 같은 이름이 여러 개여도 모두 지움
    }
    if (kcExists(LOCK_ITEM)) {
      throw new KsError(`잠금 설정을 지우지 못했습니다: ${PREFIX}${LOCK_ITEM} (값은 평문으로 저장됨, 다시 실행하십시오)`, 1);
    }
    LOCK_ON = false;
    // sync.lock 을 놓기 전에 상주 프로그램을 끝낸다(놓은 뒤 다른 프로세스가 열린 상주 프로그램으로 봉인하지 않게, 메뉴 막대 아이콘도 남지 않게)
    agent(['quit'], undefined, true);
    phoneForget();
    return sealed.length;
  });
  if (!res) {
    throw syncBusy();
  }
  return `잠금을 껐습니다: 항목 ${res.value}개 평문으로 되돌림${hadPhone ? '. 폰 승인 등록도 지웠습니다' : ''}`;
}

/** lock-settings: keyring settings(Touch ID, 새 설정으로 상주 프로그램 시작) 뒤에 KS_LOCK 저장(리눅스 R12). 시작에 실패하면 예전 KS_LOCK 그대로 */
function lockSettings(input0) {
  const input = input0 || lockInput();
  if (!kcExists(LOCK_ITEM)) {
    throw new KsError('잠금을 쓰지 않습니다', 1);
  }
  LOCK_ON = true;
  const cur = kcReadRaw(LOCK_ITEM);
  let lock = null;
  try {
    lock = JSON.parse(cur.pw);
  } catch (e) {
    lock = null;
  }
  if (!lock || typeof lock !== 'object') {
    throw new KsError('잠금 설정(keyring/KS_LOCK)을 읽지 못했습니다', 1);
  }
  const body = { lock, idleSec: input.idleSec, maxSec: input.maxSec };
  if (input.phoneReg) {
    body.phoneReg = true;
  }
  // 잠금 제외: 주지 않으면 keyring 이 지금 목록을 그대로 둔다
  if (input.exempt) {
    body.exempt = input.exempt;
  }
  const next = agent(['settings'], JSON.stringify(body), true).trim();
  kcWrite(LOCK_ITEM, cur.user, next);
  const res = withSyncLock(60, () => sealPlainItems(false));
  const line = `잠금 설정을 바꿨습니다: ${lockSettingsText(input.idleSec, input.maxSec)}${exemptText(input.exempt || lockExemptNames())}`;
  const problems = res ? lockProblemLines(res.value) : [];
  if (problems.length) {
    throw new KsError([line].concat(problems).join('\n'), 1);
  }
  return line;
}

/** lock-reseal: 남은 평문 항목을 봉인한다. 잠금을 쓰지 않으면(sync.lock 을 잡은 뒤 다시 확인) 아무것도 하지 않는다. 잠겨 있으면 KsError 6(KS_NO_PROMPT=1 이면 창 없음) */
function lockReseal() {
  if (!lockOn()) {
    return '';
  }
  const res = withSyncLock(60, () => sealPlainItems(false));
  if (!res) {
    return '동기화가 진행 중이라 남은 평문 항목 암호화를 건너뜀';
  }
  const problems = lockProblemLines(res.value);
  if (problems.length) {
    throw new KsError(problems.join('\n'), 1);
  }
  const out = [];
  if (res.value.count) {
    out.push(`남은 평문 항목 ${res.value.count}개를 암호화했습니다`);
  }
  if (res.value.freed) {
    out.push(`잠금 제외 항목 ${res.value.freed}개를 평문으로 바꿨습니다`);
  }
  return out.join('\n');
}

/**
 * lock-phone-save: 폰 승인(mac/keyring phone-*)이 바꾼 KS_LOCK 을 저장한다. 표준 입력 {expect, next}(둘 다 KS_LOCK JSON 원문).
 * sync.lock 안에서 지금 KS_LOCK 이 expect 와 같을 때만 next 로 바꾼다(그 사이 설정 변경 · 다른 잠금 해제의 salt 교체를 덮지 않음)
 */
function lockPhoneSave() {
  let o = null;
  try {
    o = JSON.parse(stdin());
  } catch (e) {
    o = null;
  }
  const parse = (v) => {
    try {
      const x = JSON.parse(v);
      return x && typeof x === 'object' && x.v === 1 ? x : null;
    } catch (e) {
      return null;
    }
  };
  if (!o || typeof o.expect !== 'string' || typeof o.next !== 'string' || !parse(o.expect) || !parse(o.next)) {
    throw new KsError('입력 형식 오류: {expect, next}', 1);
  }
  const res = withSyncLock(60, () => {
    const cur = kcReadRaw(LOCK_ITEM);
    if (!cur) {
      throw new KsError('잠금을 쓰지 않습니다', 1);
    }
    const c = parse(cur.pw);
    if (!c || JSON.stringify(c) !== JSON.stringify(parse(o.expect))) {
      throw new KsError('잠금 설정이 그 사이 바뀌어 저장하지 않았습니다', 1);
    }
    kcWrite(LOCK_ITEM, cur.user, o.next);
    return '';
  });
  if (!res) {
    throw syncBusy();
  }
  return res.value;
}

/** KS_LOCK 의 폰 승인 등록(패스키 ID 앞 8자). 등록돼 있지 않거나 읽지 못하면 빈 문자열 */
function lockPhoneCred() {
  try {
    const cur = kcReadRaw(LOCK_ITEM);
    const ph = cur ? JSON.parse(cur.pw).phone : null;
    return ph && typeof ph.cred === 'string' ? ph.cred.slice(0, 8) : '';
  } catch (e) {
    return '';
  }
}

/** KS_LOCK 을 지운 뒤(잠금 끄기 · 키링 초기화): 기다리는 폰 요청을 취소하고 등록 QR 그림을 지운다 */
function phoneForget() {
  try {
    exec([agentPath(), 'phone-cancel']);
  } catch (e) {
    // keyring 을 실행하지 못해도 KS_LOCK 이 없으면 대기 프로세스는 저장하지 못한다
  }
  removePath(`${CONF_DIR}/phone-qr.png`);
}

/** 임시 잠금용 폰 승인 등록(설정 폴더 phone-hold.json, keyring 이 씀)의 패스키 ID 앞 8자. 없으면 빈 문자열 */
function holdPhoneCred() {
  const ph = readJsonSafe(`${CONF_DIR}/phone-hold.json`);
  return ph && typeof ph.cred === 'string' ? ph.cred.slice(0, 8) : '';
}

/** 폰 승인 상태 줄(등록 여부 · 마지막 요청). 비밀 값 없음. 잠금을 쓰지 않으면 임시 잠금용 등록을 보인다 */
function phoneLines() {
  const lines = [];
  const hold = !lockOn();
  const cred = hold ? holdPhoneCred() : lockPhoneCred();
  lines.push(cred ? `폰 승인: 등록됨 (패스키 ${cred}${hold ? ', 임시 잠금용' : ''}, lock.sh unlock --phone)` : '폰 승인: 등록 안 됨 (lock.sh phone add)');
  const st = readJsonSafe(`${CONF_DIR}/phone.json`);
  if (st && st.state === 'waiting' && typeof st.exp === 'number' && st.exp > Math.floor(Date.now() / 1000)) {
    lines.push(`폰 응답 기다리는 중: ${shortTime(st.exp * 1000)}까지 (lock.sh phone wait)`);
  }
  return lines;
}

const LOCK_REASON = {
  idle: '미사용 시간 초과',
  max: '최대 시간 도달',
  lock: '지금 잠그기',
  sleep: '잠자기',
  screen: '화면 잠금',
  switch: '사용자 전환',
  signal: '종료 신호',
  running: '강제 종료됨',
  quit: '키링 끝내기',
};

/** lock-status: 상태 줄들(비밀 값 없음) */
function lockStatus() {
  const r = exec([agentPath(), 'status']);
  let st = null;
  try {
    st = JSON.parse(r.out);
  } catch (e) {
    st = null;
  }
  if (r.code !== 0 || !st) {
    throw new KsError(`키링 잠금 상태를 읽지 못했습니다 (keyring 종료 코드 ${r.code})`, 1);
  }
  const lines = [];
  if (st.state === 'off') {
    if (holdOn()) {
      const h = readJsonSafe(`${CONF_DIR}/hold.json`);
      const at = h && typeof h.at === 'number' ? ` (${shortTime(h.at * 1000)})` : '';
      return [`잠금: 사용 안 함, 임시 잠금(사용 차단) 걸림${at} (lock.sh unlock)`].concat(phoneLines()).join('\n');
    }
    return ['잠금: 사용 안 함'].concat(phoneLines()).join('\n');
  }
  // 잠금 제외 항목(잠겨 있어도 승인 없이 쓰임)
  const ex = lockExemptNames();
  const exLine = ex.length ? [`잠금 제외: ${ex.length}개 (${ex.join(', ')})`] : [];
  if (st.state === 'locked') {
    lines.push('잠금: 잠김 (lock.sh unlock)');
    if (st.last && st.last.reason) {
      lines.push(`마지막 잠김: ${LOCK_REASON[st.last.reason] || st.last.reason} (${shortTime(st.last.at * 1000)})`);
    }
    return lines.concat(exLine, phoneLines()).join('\n');
  }
  const idle = st.idleSec > 0 ? `마지막 사용 후 ${durText(st.idleSec)} 뒤 잠김, ` : '';
  // 최대 시각은 잠금 해제 시각 + 최대 시간(maxAt). 예전 keyring 응답에 없으면 다음 잠김 시각
  const maxAt = typeof st.maxAt === 'number' ? st.maxAt : st.expiresAt;
  lines.push(`잠금: 열림, ${idle}최대 ${shortTime(maxAt * 1000)}까지`);
  (Array.isArray(st.recent) ? st.recent : []).slice(-5).reverse().forEach((e) => {
    lines.push(`최근 요청: ${e.op} ${e.name} ${shortTime(e.at * 1000)}`);
  });
  const left = st.expiresAt - Math.floor(Date.now() / 1000);
  if (left > 0 && left < 3600) {
    lines.push(`${Math.max(1, Math.ceil(left / 60))}분 뒤 잠김`);
  } else if (left > 0 && left <= 86400) {
    lines.push(`${Math.ceil(left / 3600)}시간 뒤 잠김`);
  }
  return lines.concat(exLine, phoneLines()).join('\n');
}

/**
 * 키링 초기화(Secure Enclave 키를 잃은 경우, 예: 새 Mac 으로 옮김). 셋업 창 잠금 탭의 [키링 초기화]에서만 부른다(bw.js · lock.sh 명령 없음).
 * Touch ID · 마스터 키 없이 동작한다: keyring open · unlock 을 부르지 않고, 봉인 값은 열지 않은 채(키체인 원본의 ks1: 접두어만 보고) 지운다.
 * 리눅스 lockstore.resetLost 와 같은 순서다.
 *   0. 동기화 잠금(sync.lock)을 잡는다. 이미 있으면 거부한다(해지 뒤 기준 상태를 다시 쓰지 못하게). 모든 경로에서 놓는다
 *   1. 값을 읽지 못한 항목이 있으면(ks1: 인지 알 수 없음) 아무것도 바꾸지 않고 멈춘다
 *   2. Bitwarden · 폴더 연결 해지(내부 항목 · 기준 상태 · 설정, 원래 수정 시각 기록부). 다시 연결하면 첫 동기화(합치기)라 지운 항목이 다른 기기로 퍼지지 않는다.
 *      폴더는 초기화 표시(markReset)를 남겨, 다시 연결한 뒤 첫 동기화가 폴더의 이 PC 예전 파일에서 항목을 받게 한다
 *      해지 전에 비밀이 아닌 연결 설정(서버 · client_id · 기기 ID · 금고 폴더 선택 · 폴더 경로)을 reconnect 로 남긴다(reconnectKeep)
 *   3. ks1: 값 항목 · KS_BW_* · KS_FOLDER_KEY 를 지우고, 모두 지웠으면 KS_LOCK 을 지운다(평문 항목은 남김)
 *   4. 상주 프로그램 종료(keyring quit, 창 없음)
 * @return {string} 결과 줄
 */
function lockReset() {
  if (!kcExists(LOCK_ITEM)) {
    throw new KsError('잠금을 쓰지 않습니다', 1);
  }
  const res = withSyncLock(0, resetLocked);
  if (!res) {
    throw new KsError(`동기화가 진행 중입니다(${CONF_DIR}/sync.lock). 진행 중인 동기화가 없으면 이 폴더를 지운 뒤 다시 실행하십시오.`, 1);
  }
  return res.value;
}

/** 서비스 이름의 키체인 항목을 모두 지운다(같은 이름이 여러 계정으로 있어도). 남았으면 false */
function kcDeleteAll(svc) {
  while (exec(sec(['delete-generic-password', '-s', svc])).code === 0) {
    // 모두 지움
  }
  return exec(sec(['find-generic-password', '-s', svc])).code !== 0;
}

/**
 * 키링 초기화가 남기는 다시 연결용 설정(비밀 값 없음): config.json reconnect.
 *   bitwarden: {server, id(client_id), deviceId, folder, extraFolders}. client_id 는 KS_BW_API 의 계정 속성(봉인하지 않은 값)
 *   folder: {path}
 * client_secret · 마스터 암호 · 사용자 키 · 토큰 · 폴더 동기화 암호 · 폴더 키는 남기지 않는다.
 * config.bitwarden.server 가 있으면 동기화가 Bitwarden 연결로 보므로 따로 둔다
 * @param {Object} conf config.json
 * @param {?{user: string}} api KS_BW_API 의 속성(kcInfo)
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
const reconnectHint = () => readJson(`${CONF_DIR}/config.json`, {}).reconnect || {};

/** 다시 연결에 성공한 쪽(bitwarden | folder)의 다시 연결용 설정을 지운다 */
function clearReconnect(kind) {
  if (!reconnectHint()[kind]) {
    return;
  }
  updateConfig((c) => {
    delete c.reconnect[kind];
    if (!Object.keys(c.reconnect).length) {
      delete c.reconnect;
    }
  });
}

/** lockReset 의 본문(sync.lock 을 잡은 뒤) */
function resetLocked() {
  const rows = kcRows();
  const fake = (env('KS_TEST_UNREADABLE') || '').split(',');
  const sealed = [];
  const unreadable = [];
  Object.keys(rows).sort().forEach((n) => {
    // 키체인 원본(봉인돼 있으면 ks1:)만 본다. 열지 않는다
    const pw = fake.indexOf(n) >= 0 ? null : kcPassword(rows[n].svc);
    if (pw === null) {
      unreadable.push(n);
    } else if (isSealed(pw)) {
      sealed.push(n);
    }
  });
  if (unreadable.length) {
    throw new KsError(`값을 읽지 못한 항목이 있어 키링을 초기화하지 않았습니다: ${unreadable.join(', ')} (키체인 접근 확인 뒤 다시 실행하십시오)`, 1);
  }
  const hadPhone = Boolean(lockPhoneCred());
  // 비밀이 아닌 연결 설정은 다시 연결할 때 칸을 채우도록 남긴다(값을 열지 않음)
  const keep = reconnectKeep(readJson(`${CONF_DIR}/config.json`, {}), kcInfo(API_ITEM));
  // 해지는 키체인 내부 항목을 열지 않고 지운다
  disconnect();
  folderDisconnect(false);
  markReset();
  if (Object.keys(keep).length) {
    updateConfig((c) => {
      c.reconnect = Object.assign({}, c.reconnect, keep);
    });
  }
  removePath(LEDGER);
  const failed = [];
  sealed.forEach((n) => {
    const svc = rows[n].svc;
    const gone = kcDeleteAll(svc);
    kcDeleteParts(svc);
    if (!gone) {
      failed.push(n);
    }
  });
  kcKsNames().forEach((n) => {
    if (!/^KS_BW_/.test(n) && n !== FOLDER_KEY_ITEM && !isSealed(kcPassword(PREFIX + n))) {
      return;
    }
    if (!kcDeleteAll(PREFIX + n)) {
      failed.push(n);
    }
    kcDeleteParts(PREFIX + n);
  });
  if (failed.length) {
    // KS_LOCK 을 남겨 다시 실행할 수 있게 한다
    throw new KsError(`항목을 지우지 못했습니다: ${failed.join(', ')} (다시 실행하십시오)`, 1);
  }
  if (!kcDeleteAll(PREFIX + LOCK_ITEM)) {
    throw new KsError(`잠금 설정을 지우지 못했습니다: ${PREFIX}${LOCK_ITEM} (다시 실행하십시오)`, 1);
  }
  LOCK_ON = false;
  try {
    agent(['quit'], undefined, true);
  } catch (e) {
    // 상주 프로그램이 없거나 끝내지 못해도 초기화는 끝났다(KS_LOCK 이 없으면 값을 열지 않음)
  }
  phoneForget();
  return `키링을 초기화했습니다: 암호화 항목 ${sealed.length}개 삭제${hadPhone ? ', 폰 승인 등록 삭제' : ''}. 셋업에서 Bitwarden · 폴더를 다시 연결하십시오.${Object.keys(keep).length ? ' 서버 주소 · client_id · 폴더 경로는 칸에 채워 두었으니 비밀 값만 다시 입력하십시오.' : ''}`;
}

// ── 동기화(키체인 <-> Bitwarden, 3방향 병합) ────────────────

/** 기준 상태의 값 해시 키(사용자 키에서 유도. 평문 대신 해시만 기준 파일에 둔다) */
function baseKey(key) {
  const material = key.kind === 'xaes' ? fromU8(key.k) : key.raw;
  return hkdfExpand(material, 'agent-keyring-base');
}

const valueHash = (hk, it) => toB64(hmac(hk, utf8(JSON.stringify([it.user || '', it.pw || '', it.site || '', it.memo || '']))));
const timeOf = (iso) => {
  const t = Date.parse(iso || '');
  return Number.isNaN(t) ? 0 : t;
};

/**
 * 키체인 keyring/ 항목과 Bitwarden(keyring 폴더 + 고른 다른 폴더)을 맞춘다.
 * keyring 폴더는 양방향(한쪽만 바뀌면 그쪽, 양쪽이 다르면 최근 수정 우선, 삭제는 다른 쪽이 그대로일 때만),
 * 다른 폴더는 Bitwarden -> 키체인 읽기 전용 사본. 기준 상태는 bitwarden/base.json(항목 ID · 수정 시각 · 값 해시)
 * 받아 쓴 항목은 원래 수정 시각 기록부(book)에 (기록 직후 키체인 mdat, Bitwarden 수정 시각)으로 남기고, 충돌 비교에는 키체인 값의
 * 원래 수정 시각(기록부로 구함, folder.js effectiveOrig)을 쓴다. 폴더에서 받은 값이 동기화가 쓴 시각이 아니라 실제로 고친 시각으로 비교되게 하기 위함이다.
 * 읽기 전용 사본은 기록부에 ro 를 붙인다. 키체인에서 그 항목이 없어질 때까지 남아 폴더 파일로 내보내지 않게 한다(readOnlyNames)
 * 목록에는 있지만 값을 읽지 못한 항목(unreadable)은 받지도 올리지도 지우지도 않는다(Bitwarden 휴지통으로 옮기지 않음). 기준은 그대로 둔다.
 * 기록부에 ro 가 붙은 항목(읽기 전용 사본)은 keyring 폴더에 올리지 않는다(폴더 선택을 뺀 뒤 사본이 남았거나 base.json 을 잃었을 때 개인 금고로 새지 않게)
 * @param {Object} book 기록부(고침. 파일 저장은 부른 쪽 cmdSync)
 * @param {{items: Object, unreadable: string[]}} [shared] 같은 실행의 키체인 항목(localItems). 주면 키체인을 다시 읽지 않고, 받기 · 지우기 결과를 items 에 반영한다.
 *   읽지 못한 항목 줄은 부른 쪽이 낸다. 주지 않으면 여기서 읽고, 읽지 못한 항목이 있으면 실패 줄을 내고 실패로 센다
 * @return {string} 결과 줄
 */
function bwSync(book, shared) {
  const s = session();
  const { effectiveOrig } = folderLib();
  const hk = baseKey(s.key);
  const saved = readJson(BASE, null);
  const b = saved && saved.userId === s.vault.userId ? saved.items || {} : {};
  const own = shared || localItems();
  const local = own.items;
  const unreadable = own.unreadable;
  const remote = {};
  Object.keys(s.items).forEach((n) => {
    const it = s.items[n];
    const c = it.cipher;
    remote[n] = {
      user: decStr(c.username, it.key), pw: cipherPw(c, it.key), site: decStr(c.uri, it.key), memo: cipherMemo(c, it.key),
      rev: c.revisionDate, id: c.id, primary: it.primary, folder: it.folder,
    };
  });
  const next = {};
  const pushed = [];
  const out = [];
  const count = { up: 0, down: 0, delLocal: 0, delRemote: 0, conflict: 0, fail: 0 };
  const names = Array.from(new Set(Object.keys(local).concat(Object.keys(remote), Object.keys(b)))).sort();
  const pull = (n, R, L, why) => {
    if (writeLocal(n, R, L)) {
      // 키체인 mdat 는 병합 뒤 한 번에 읽어 채운다(refreshPending). 값은 writeLocal 이 다시 읽어 확인했다
      local[n] = Object.assign({}, L || {}, { user: R.user, pw: R.pw, site: R.site, memo: R.memo, prefix: PREFIX, svc: PREFIX + n, mtime: SYNC_PENDING });
      book[n] = { mtime: SYNC_PENDING, orig: R.rev, ro: !R.primary || Boolean(book[n] && book[n].ro) || undefined };
      next[n] = { id: R.id, rev: R.rev, h: valueHash(hk, R), ro: !R.primary || undefined };
      count.down++;
      if (why) {
        out.push(why);
      }
    } else {
      count.fail++;
      out.push(`실패: ${n} 키체인에 쓰지 못했습니다(사용자 이름 · 웹사이트 · 메모의 줄바꿈 또는 길이)`);
      if (b[n]) {
        next[n] = b[n];
      }
    }
  };
  const push = (n, L, why) => {
    if (book[n] && book[n].ro) {
      out.push(`읽기 전용 사본이라 Bitwarden ${s.conf.folder} 폴더에 올리지 않았습니다: ${n} (필요 없으면 키체인에서 지우십시오)`);
      if (b[n]) {
        next[n] = b[n];
      }
      return;
    }
    try {
      putItem(s, n, L.user, L.site, L.memo, L.pw);
      pushed.push(n);
      count.up++;
      if (why) {
        out.push(why);
      }
    } catch (e) {
      if (e.limit) {
        // 값을 줄이기 전에는 다시 해도 같으므로 실패로 세지 않고 알리기만 한다
        out.push(`Bitwarden 한도를 넘어 올리지 않았습니다: ${n} (${e.message}). 키체인 · 동기화 폴더에는 그대로 있습니다`);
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
  if (unreadable.length && !shared) {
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
        out.push(`이름이 겹쳐 ${R.folder} 폴더 항목을 받지 않았습니다: ${n} (키체인 항목 유지)`);
        continue;
      }
      if (!L || hL !== hR) {
        pull(n, R, L, L && B && B.ro && hL !== B.h ? `읽기 전용(${R.folder}) 항목이라 Bitwarden 값으로 되돌렸습니다: ${n}` : '');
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
        deleteLocal(n);
        // 지우지 못했으면 ro 표시를 남겨 폴더 파일로 내보내지 않는다
        if (kcGone(n)) {
          delete book[n];
          delete local[n];
        }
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
        push(n, L);
      } else if (!lChanged && rChanged) {
        pull(n, R, L);
      } else if (!lChanged && !rChanged) {
        // 기준과 같은 수정 시각인데 서버 값이 기준 해시와 다르다: 전에 올린 수정이 서버에 반영되지 않은 것이므로 키체인 값을 다시 올린다
        push(n, L, `Bitwarden 에 반영되지 않았던 수정을 다시 올렸습니다: ${n}`);
      } else if (timeOf(effectiveOrig(L, book[n])) >= timeOf(R.rev)) {
        count.conflict++;
        push(n, L, `충돌: ${n} 양쪽에서 바뀌어 최근 수정(키체인)을 남겼습니다. Bitwarden 값은 암호 기록에 남습니다`);
      } else {
        count.conflict++;
        pull(n, R, L, `충돌: ${n} 양쪽에서 바뀌어 최근 수정(Bitwarden)을 남겼습니다`);
      }
    } else if (L) {
      if (!B) {
        push(n, L);
      } else if (hL === B.h) {
        deleteLocal(n);
        if (kcGone(n)) {
          delete book[n];
          delete local[n];
        }
        count.delLocal++;
      } else {
        push(n, L, `Bitwarden 에서 지워졌지만 키체인에서 바뀐 항목이라 다시 올렸습니다: ${n}`);
      }
    } else if (R) {
      if (!B) {
        pull(n, R, null);
      } else if (R.rev === B.rev) {
        try {
          const res = api(s.conf, s.u, 'PUT', `/ciphers/${R.id}/delete`);
          if (res.status !== 200 && res.status !== 204) {
            throw new KsError(errText(res), 1);
          }
          count.delRemote++;
        } catch (e) {
          count.fail++;
          out.push(`실패: ${n} Bitwarden 휴지통으로 옮기지 못했습니다 (${e.message})`);
          next[n] = B;
        }
      } else {
        pull(n, R, null, `키체인에서 지워졌지만 Bitwarden 에서 바뀐 항목이라 다시 받았습니다: ${n}`);
      }
    }
  }
  refreshPending(local, book);
  // 올린 항목은 새 수정 시각 · ID 로 기준을 잡는다
  if (pushed.length || count.delRemote) {
    const v2 = fetchVault(s.conf, s.u);
    saveVault(v2, s.key, s.conf);
    const items2 = vaultItems(v2, s.key, s.conf).items;
    pushed.forEach((n) => {
      const it = items2[n];
      if (!it) {
        return;
      }
      const c = it.cipher;
      const hL = valueHash(hk, local[n]);
      const hR = valueHash(hk, { user: decStr(c.username, it.key), pw: cipherPw(c, it.key), site: decStr(c.uri, it.key), memo: cipherMemo(c, it.key) });
      if (hR === hL) {
        next[n] = { id: c.id, rev: c.revisionDate, h: hL };
        return;
      }
      // 서버가 받았다고 답했지만 값이 다르다. 기준을 서버 값으로 잡아 키체인 값을 그대로 두고 다음 동기화가 다시 올리게 한다
      next[n] = { id: c.id, rev: c.revisionDate, h: hR };
      count.up--;
      count.fail++;
      out.push(`실패: ${n} Bitwarden 에 올렸지만 값이 반영되지 않았습니다(키체인 값은 그대로 둠)`);
    });
  }
  writePrivate(BASE, JSON.stringify({ version: 1, userId: s.vault.userId, synced: new Date().toISOString(), items: next }));
  // 어디에도 없는 이름은 기록부에서 뺀다(읽지 못한 항목은 남김)
  Object.keys(book).forEach((n) => {
    if (!local[n] && !next[n] && unreadable.indexOf(n) < 0) {
      delete book[n];
    }
  });
  const total = Object.keys(next).length;
  out.unshift(`동기화했습니다: 올림 ${count.up}, 받음 ${count.down}, 키체인에서 지움 ${count.delLocal}, Bitwarden 휴지통 ${count.delRemote}, 충돌 ${count.conflict}, 실패 ${count.fail} (항목 ${total}개)`);
  if (count.fail) {
    throw new KsError(out.join('\n'), 1);
  }
  return out.join('\n');
}


// ── 동기화 순서(폴더 받기 -> Bitwarden -> 폴더 쓰기) ────────

/** 원래 수정 시각 기록부 {이름: {mtime, orig, ro}}(설정 폴더의 orig.json). 값은 두지 않는다 */
function readLedger() {
  const o = readJsonSafe(LEDGER);
  return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
}

function writeLedger(book) {
  writePrivate(LEDGER, JSON.stringify(book));
}

/**
 * 동기화. 폴더가 연결돼 있지 않으면 Bitwarden 동기화만 한다(예전과 같은 출력 · 종료 코드).
 * 폴더가 연결돼 있으면 (1) 폴더 받기 (2) Bitwarden 동기화(연결돼 있으면) (3) 폴더 쓰기 순서로 하고, 결과 줄을 표준 출력으로 낸 뒤 종료 코드를 돌려준다.
 * 출력: 요약 줄(Bitwarden 이 있으면 Bitwarden 요약 다음에 "폴더 받기:" 줄), 폴더 받기 줄, Bitwarden 줄, "폴더 <경로>" 와 기기 파일 목록.
 * 종료 코드는 Bitwarden 결과를 따른다(오프라인 2 등). 폴더에 접근할 수 없는 것은 경고 줄만 내고, 폴더에서 받은 항목을 쓰지 못하면 1.
 * 한 단계의 예외는 "실패:" 줄로 바꾸고 다음 단계를 계속한다. 기록부는 마지막에 늘 쓴다(중간에 실패한 Bitwarden 동기화가 붙인 ro 표시를 잃지 않게).
 * 키체인은 처음에 한 번만 읽고(localItems, 항목마다 security 한 번) 세 단계가 같은 맵을 고쳐 쓴다. 이번에 쓴 항목의 mdat 는 dump-keychain 한 번으로 채운다.
 * 키체인 목록을 읽지 못하면 세 단계를 모두 하지 않는다(빈 목록을 모두 지운 것으로 보지 않게). 목록에는 있지만 값을 읽지 못한 항목은 세 단계 모두 건드리지 않고 실패 줄을 낸다
 * @return {string|number} 폴더가 없으면 Bitwarden 결과 줄, 있으면 종료 코드(줄은 이미 냄)
 */
function cmdSync() {
  const conf = readJson(`${CONF_DIR}/config.json`, {});
  const book = readLedger();
  const before = JSON.stringify(book);
  const save = () => {
    if (JSON.stringify(book) !== before) {
      writeLedger(book);
    }
  };
  if (!(conf.folder && conf.folder.path)) {
    try {
      return bwSync(book);
    } finally {
      save();
    }
  }
  const bwOn = Boolean(conf.bitwarden && conf.bitwarden.server);
  const lines = [];
  let code = 0;
  let local = null;
  try {
    let st = null;
    try {
      st = folderState();
    } catch (e) {
      // 키링 잠금 해제를 받지 못했거나 변조면 동기화하지 않고 그대로 멈춘다
      if (e.lock) {
        throw e;
      }
      st = null;
    }
    let read;
    try {
      read = localItems();
    } catch (e) {
      if (e.lock) {
        throw e;
      }
      lines.push(`실패: 키체인 항목 목록을 읽지 못해 동기화하지 않았습니다 (${e.message})`);
      printOut(lines.join('\n'));
      return 1;
    }
    local = read.items;
    const unreadable = read.unreadable;
    let fin = null;
    if (st) {
      try {
        fin = folderIn(book, local, unreadable);
      } catch (e) {
        // 받은 값을 봉인하려다 잠금 해제를 받지 못했으면(자동 동기화 도중 잠김) 그대로 멈춘다
        if (e.lock) {
          throw e;
        }
        fin = { error: e.message };
      }
    }
    const bwLines = [];
    if (bwOn) {
      try {
        bwSync(book, read).split('\n').forEach((l) => bwLines.push(l));
      } catch (e) {
        if (e instanceof KsError) {
          // 첫 줄이 요약이면 그대로, 아니면 "실패:" 를 붙인다
          e.message.split('\n').forEach((l, i) => bwLines.push(i === 0 && !/^동기화했습니다/.test(l) ? `실패: ${l}` : l));
          code = e.code || 1;
        } else {
          bwLines.push(`실패: ${e.message}`);
          code = 1;
        }
      }
    }
    let head;
    if (!fin) {
      head = '실패: 폴더 키(keyring/KS_FOLDER_KEY)가 없어 폴더와 동기화하지 못했습니다. "bw.js folder-connect" 로 다시 연결하십시오.';
      code = code || 1;
    } else if (fin.error !== undefined) {
      head = `실패: 폴더에서 받지 못했습니다 (${fin.error})`;
      code = code || 1;
    } else if (fin.missing) {
      head = fin.lines[0];
    } else {
      const n = fin.counts;
      head = bwOn ? `폴더 받기: 받음 ${n.down}, 지움 ${n.delLocal}, 충돌 ${n.conflict}`
        : `동기화했습니다: 받음 ${n.down}, 키체인에서 지움 ${n.delLocal}, 충돌 ${n.conflict}, 실패 ${n.fail} (항목 ${fin.items}개)`;
      if (n.fail) {
        code = code || 1;
      }
    }
    bwLines.slice(0, 1).forEach((l) => lines.push(l));
    lines.push(head);
    if (unreadable.length) {
      lines.push(unreadableLine(unreadable));
      code = code || 1;
    }
    if (fin && fin.lines && !fin.missing) {
      fin.lines.forEach((l) => lines.push(l));
    }
    bwLines.slice(1).forEach((l) => lines.push(l));
    if (st) {
      try {
        folderOut(book, local, unreadable).forEach((l) => lines.push(l));
      } catch (e) {
        lines.push(`실패: 폴더에 쓰지 못했습니다 (${e.message})`);
        code = code || 1;
      }
    }
  } finally {
    // 앞 단계가 중간에 멈춰도 기록부에 "pending" 이 남지 않게 한다
    try {
      if (local) {
        refreshPending(local, book);
      }
    } finally {
      save();
    }
  }
  printOut(lines.join('\n'));
  return code;
}

// ── 폴더 동기화 ─────────────────────────────────────────────
// 인터넷이 닿지 않는 PC 와 사용자가 옮기는 암호화 파일(.keyring)로 항목을 주고받는다. 리눅스 linux/lib/folder.js 와 같은 규칙 · 같은 파일.
// 파일 형식과 병합 판정은 folder.js(공용), 여기서는 CommonCrypto 기본 연산 · 파일 입출력 · 키체인 기록만 한다.
// 기기마다 자기 파일 하나만 쓴다(<기기 이름>.keyring). 다른 기기 파일은 읽기만 하고, 병합 결과는 키체인과 이 PC 파일에 남긴다.
// 저장 위치
//   폴더 키: 키체인 keyring/KS_FOLDER_KEY (계정 = 키 ID, 암호 = 폴더 키 base64)
//   폴더 경로 · 기기 ID · 기기 이름: config.json 의 folder { path, device: { id, name } }. 해지하면 path 만 지운다
//   설정 폴더의 folder/: lock.json(감싼 폴더 키 · salt, 값 없음), self.keyring(이 PC 파일의 사본. 폴더에서 파일이 사라져도 삭제 기록 · 순번을 이음),
//     base/<기기 ID>.json(기기 파일별 병합 기준: 순번 · 항목별 값 해시), last-in(마지막으로 읽은 폴더 파일들의 수정 시각 · 크기. 자동 받기 판정용)
//   설정 폴더의 orig.json: 원래 수정 시각 기록부. 키체인 mdat 는 1초 단위라, 동기화가 쓴 같은 초 안에 사용자가 고친 값은 동기화가 쓴 값으로 본다
// 비밀 값과 항목 이름은 폴더 파일에 평문으로 남기지 않고, 결과 줄에도 값을 쓰지 않는다

const FOLDER_KEY_ITEM = 'KS_FOLDER_KEY';
const FOLDER_DEFAULT = '~/agent-keyring';
const FOLDER_DIR = `${CONF_DIR}/folder`;
const SELF_FILE = `${FOLDER_DIR}/self.keyring`;
const LOCK_FILE = `${FOLDER_DIR}/lock.json`;
const LAST_IN = `${FOLDER_DIR}/last-in`;
const BASE_DIR = `${FOLDER_DIR}/base`;
const LEDGER = `${CONF_DIR}/orig.json`;
// 읽는 파일 이름: .keyring 으로 끝나고 [A-Za-z0-9._-] 만. "._" 로 시작하는 것(USB 의 macOS 부속 파일)은 뺀다
const FOLDER_FILE_RE = /^[A-Za-z0-9._-]+\.keyring$/;
// 병합 기준 파일 이름으로 쓸 수 있는 기기 ID
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// 이보다 큰 파일은 키링 파일로 보지 않는다
const FOLDER_FILE_MAX = 32 * 1024 * 1024;
// 기록부에서 "이번 동기화가 방금 씀, mdat 는 병합 뒤 채움" 표시. 키체인 mdat 와 겹치지 않는다
const SYNC_PENDING = 'pending';
const HOME = env('HOME') || $.NSHomeDirectory().js;

/** 표준 출력으로 한 덩어리 */
function printOut(text) {
  if (text) {
    $.NSFileHandle.fileHandleWithStandardOutput.writeData(utf8(text + '\n'));
  }
}

/** 파일 내용(UTF-8). 없거나 읽지 못하면 null */
function readText(path) {
  const s = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
  return s.isNil() ? null : s.js;
}

/** JSON 파일. 없거나 형식이 틀리면 null */
function readJsonSafe(path) {
  try {
    return JSON.parse(readText(path));
  } catch (e) {
    return null;
  }
}

function isDir(path) {
  const r = Ref();
  return Boolean($.NSFileManager.defaultManager.fileExistsAtPathIsDirectory(path, r)) && Boolean(r[0]);
}

function removePath(path) {
  $.NSFileManager.defaultManager.removeItemAtPathError(path, null);
}

/** 파일의 종류 · 크기 · 수정 시각(초, 소수 포함). 없으면 null. 심볼릭 링크는 따라간다 */
function fileStat(path) {
  const a = $.NSFileManager.defaultManager.attributesOfItemAtPathError($(path).stringByResolvingSymlinksInPath, null);
  if (a.isNil()) {
    return null;
  }
  return {
    file: a.objectForKey('NSFileType').js === 'NSFileTypeRegular',
    size: Number(a.objectForKey('NSFileSize').js),
    mtime: Number(a.objectForKey('NSFileModificationDate').timeIntervalSince1970),
  };
}

let RENAME_BOUND = false;

/** 임시 파일에 쓴 뒤 rename(2)로 바꿔 넣는다(동기화 폴더에서 파일이 잠깐이라도 없어 보이지 않게). 소유자만 읽고 쓴다 */
function writeReplace(path, text) {
  if (!RENAME_BOUND) {
    ObjC.bindFunction('rename', ['int', ['char *', 'char *']]);
    RENAME_BOUND = true;
  }
  const fm = $.NSFileManager.defaultManager;
  const tmp = `${path}.${$.NSProcessInfo.processInfo.processIdentifier}.tmp`;
  if (!$(text).writeToFileAtomicallyEncodingError(tmp, false, $.NSUTF8StringEncoding, null)) {
    throw new KsError(`파일을 쓰지 못했습니다: ${path}`, 1);
  }
  fm.setAttributesOfItemAtPathError($({ NSFilePosixPermissions: 0o600 }), tmp, null);
  if ($.rename(tmp, path) !== 0) {
    fm.removeItemAtPathError(tmp, null);
    throw new KsError(`파일을 쓰지 못했습니다: ${path}`, 1);
  }
}

/** "~" 로 시작하는 경로를 홈 폴더 기준으로 */
function expandHome(p) {
  if (p === '~') {
    return HOME;
  }
  return p.startsWith('~/') ? `${HOME}/${p.slice(2)}` : p;
}

/** 출력용 경로. 홈 폴더 아래면 "~" 로 줄인다 */
function shown(p) {
  if (p === HOME) {
    return '~';
  }
  return p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p;
}

/** 절대 경로로(현재 폴더 기준, "." · ".." · 겹친 "/" 정리). 심볼릭 링크는 풀지 않는다 */
function resolvePath(p) {
  const abs = p.startsWith('/') ? p : `${$.NSFileManager.defaultManager.currentDirectoryPath.js}/${p}`;
  const out = [];
  abs.split('/').forEach((x) => {
    if (x === '..') {
      out.pop();
    } else if (x && x !== '.') {
      out.push(x);
    }
  });
  return `/${out.join('/')}`;
}

/** 기본 기기 이름: 로컬 호스트 이름(예: MacBook-Pro) */
function hostName() {
  const r = exec(['/usr/sbin/scutil', '--get', 'LocalHostName']);
  const n = r.code === 0 ? r.out.trim() : '';
  return n || $.NSProcessInfo.processInfo.hostName.js.replace(/\.local$/, '') || 'mac';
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

const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

/**
 * 폴더의 .keyring 파일들(이름순). 머리말을 읽지 못하면 header 는 null
 * @return {{file: string, full: string, text: string, header: (object|null), mtime: number, stamp: string}[]}
 */
function folderScan(dir) {
  const list = $.NSFileManager.defaultManager.contentsOfDirectoryAtPathError(dir, null);
  if (list.isNil()) {
    return [];
  }
  const F = folderLib();
  const out = [];
  ObjC.deepUnwrap(list).filter((n) => FOLDER_FILE_RE.test(n) && !n.startsWith('._')).sort().forEach((file) => {
    const full = `${dir}/${file}`;
    const st = fileStat(full);
    if (!st || !st.file) {
      return;
    }
    let text = '';
    let header = null;
    if (st.size <= FOLDER_FILE_MAX) {
      text = readText(full) || '';
      try {
        header = F.parse(text);
      } catch (e) {
        header = null;
      }
    }
    out.push({ file, full, text, header, mtime: st.mtime * 1000, stamp: `${st.mtime}:${st.size}` });
  });
  return out;
}

/**
 * 연결 상태. 설정의 폴더 경로 · 기기와 폴더 키가 모두 있을 때만
 * @param {boolean} [peek] 표시용. 키링 잠금을 쓰면 폴더 키를 열지 않고(잠겨 있어도 Touch ID 창 없음) 있는지만 본다. 이때 key 는 null
 * @return {{path: string, device: {id: string, name: string}, key: ?Uint8Array}|null}
 */
function folderState(peek) {
  const f = readJson(`${CONF_DIR}/config.json`, {}).folder || {};
  if (!f.path || !f.device || !f.device.id) {
    return null;
  }
  if (peek && lockOn()) {
    return kcExists(FOLDER_KEY_ITEM) ? { path: f.path, device: { id: f.device.id, name: f.device.name || hostName() }, key: null } : null;
  }
  const it = kcRead(FOLDER_KEY_ITEM);
  if (!it || !it.pw) {
    return null;
  }
  let key;
  try {
    key = toU8(fromB64(it.pw));
  } catch (e) {
    return null;
  }
  if (key.length !== 32) {
    return null;
  }
  return { path: f.path, device: { id: f.device.id, name: f.device.name || hostName() }, key };
}

/**
 * Bitwarden 다른 폴더의 읽기 전용 사본 이름. 폴더 파일에 넣지 않고 폴더에서 받지도 않는다.
 * bitwarden/base.json 의 ro 항목과 기록부(orig.json)의 ro 항목을 합친다. 기록부의 표시는 Bitwarden 이 사본을 받을 때 붙고
 * 키체인에서 그 항목이 없어질 때까지 남는다(Bitwarden 해지 · 동기화 중간 실패 · base.json 손상 때도 사본을 내보내지 않기 위함)
 */
function readOnlyNames(book) {
  const b = readJsonSafe(BASE);
  const items = (b && b.items) || {};
  const names = Object.keys(items).filter((n) => items[n] && items[n].ro);
  Object.keys(book || {}).forEach((n) => {
    if (book[n] && book[n].ro && names.indexOf(n) < 0) {
      names.push(n);
    }
  });
  return names.sort();
}

/**
 * 이번 동기화가 키체인에 쓴 항목(mtime 이 SYNC_PENDING)의 키체인 mdat 를 dump-keychain 한 번으로 키체인 항목 맵(local)과 기록부(book)에 채운다.
 * 값은 writeLocal 이 다시 읽어 확인했으므로 맵의 값을 그대로 둔다. 목록에서 찾지 못했거나 목록을 읽지 못하면 지금 시각으로 채운다
 * (항목을 맵에서 빼면 폴더 쓰기가 삭제로 내보낸다). 채울 것이 없으면 키체인을 읽지 않는다
 */
function refreshPending(local, book) {
  const todo = {};
  Object.keys(local).forEach((n) => {
    if (local[n].mtime === SYNC_PENDING) {
      todo[n] = true;
    }
  });
  Object.keys(book).forEach((n) => {
    if (book[n] && book[n].mtime === SYNC_PENDING) {
      todo[n] = true;
    }
  });
  const names = Object.keys(todo);
  if (!names.length) {
    return;
  }
  let rows = {};
  try {
    rows = kcRows();
  } catch (e) {
    rows = {};
  }
  const now = nowIso();
  names.forEach((n) => {
    const m = (rows[n] && rows[n].mtime) || now;
    if (local[n] && local[n].mtime === SYNC_PENDING) {
      local[n].mtime = m;
    }
    if (book[n] && book[n].mtime === SYNC_PENDING) {
      book[n].mtime = m;
    }
  });
}

/** 키체인에 keyring/NAME(예전 접두어 포함)이 하나도 없는지 */
function kcGone(name) {
  return KC_PREFIXES.every((x) => exec(sec(['find-generic-password', '-s', x + name])).code !== 0);
}

/**
 * 이 PC 가 마지막으로 쓴 파일: folder/self.keyring 과 폴더의 이 PC 기기 ID 파일 가운데 순번이 가장 큰 것.
 * seq 는 풀 수 없는 파일(다른 키)까지 포함한 가장 큰 순번이다(다시 연결한 뒤에도 순번이 줄지 않게)
 * @return {{seq: number, body: (object|null), header: (object|null)}}
 */
function ownPrev(st) {
  const F = folderLib();
  const texts = [];
  const self = readText(SELF_FILE);
  if (self) {
    texts.push(self);
  }
  folderScan(st.path).forEach((x) => {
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
  const F = folderLib();
  const kid = F.keyId(st.key);
  const saved = readJsonSafe(LOCK_FILE);
  if (saved && saved.keyId === kid) {
    return saved;
  }
  const texts = [readText(SELF_FILE)].concat(folderScan(st.path).map((x) => x.text)).filter(Boolean);
  for (const t of texts) {
    try {
      const h = F.parse(t);
      if (h.lock.keyId === kid) {
        writePrivate(LOCK_FILE, JSON.stringify(h.lock));
        return h.lock;
      }
    } catch (e) {
      // 다음 파일
    }
  }
  throw new KsError('폴더 키의 감싼 값(folder/lock.json)을 찾지 못했습니다. "bw.js folder-connect" 로 다시 연결하십시오.', 1);
}

const readFolderBase = (id) => {
  const b = readJsonSafe(`${BASE_DIR}/${id}.json`);
  return b && typeof b.seq === 'number' && b.items && typeof b.items === 'object' ? b : null;
};

const writeFolderBase = (id, b) => writePrivate(`${BASE_DIR}/${id}.json`, JSON.stringify({ seq: b.seq, items: b.items }));

/** 마지막으로 읽은 폴더 파일들의 {파일 이름: "수정 시각:크기"} */
const readSeen = () => {
  const s = readJsonSafe(LAST_IN);
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
};

const writeSeen = (seen) => writePrivate(LAST_IN, JSON.stringify(seen));

/** 입력 칸 오류. field 는 셋업 창이 표시할 칸(path · name · pass · confirm) */
function fieldError(message, code, field) {
  const e = new (folderLib().FolderError)(message, code);
  e.field = field;
  return e;
}

/** 키체인의 keyring/KS_FOLDER_KEY 를 모두 지운다. 남았으면 false */
function removeFolderKey() {
  while (exec(sec(['delete-generic-password', '-s', PREFIX + FOLDER_KEY_ITEM])).code === 0) {
    // 같은 이름이 여러 계정으로 있으면 모두 지움
  }
  return exec(sec(['find-generic-password', '-s', PREFIX + FOLDER_KEY_ITEM])).code !== 0;
}

/** 동기화 폴더가 없으면 만든다. 같은 경로에 파일이 있거나 만들지 못하면 FolderError('format', 칸 path) */
function makeFolderDir(dir) {
  if ($.NSFileManager.defaultManager.fileExistsAtPath(dir) && !isDir(dir)) {
    throw fieldError(`폴더가 아닙니다: ${shown(dir)}`, 'format', 'path');
  }
  if (!isDir(dir)) {
    const r = exec(['/bin/mkdir', '-p', dir]);
    if (!isDir(dir)) {
      const why = (r.err.trim().split('\n').pop() || '').replace(/^.*: /, '') || `mkdir ${r.code}`;
      throw fieldError(`폴더를 만들지 못했습니다: ${shown(dir)} (${why})`, 'format', 'path');
    }
  }
}

/**
 * 폴더를 연결한다. 폴더가 없으면 만든다. 폴더에 .keyring 파일이 없으면 confirm === pass 를 요구해 새 폴더 키를 만들고,
 * 있으면 동기화 암호로 풀리는 첫 파일의 키를 쓴다. 같은 이름 파일이 다른 기기 것이면 FolderError('name').
 * 기기 ID 는 설정에 있으면 다시 쓰고(해지 뒤 다시 연결해도 같은 파일을 이 PC 것으로 앎), 없으면 새로 만든다
 * @param {{path: string, name: string, pass: string, confirm: (string|undefined)}} o
 * @return {string[]} 결과 줄
 */
function folderConnect(o) {
  const F = folderLib();
  const pass = String(o.pass || '');
  if (Array.from(pass).length < F.MIN_PASS) {
    throw fieldError(`동기화 암호는 ${F.MIN_PASS}자 이상이어야 합니다`, 'badpass', 'pass');
  }
  const dir = resolvePath(expandHome(String(o.path || '').trim() || FOLDER_DEFAULT));
  const name = String(o.name || '').trim() || hostName();
  const confPath = `${CONF_DIR}/config.json`;
  const c = readJson(confPath, {});
  const old = c.folder || {};
  const id = (old.device && old.device.id) || $.NSUUID.UUID.UUIDString.js.toLowerCase();
  makeFolderDir(dir);
  const files = folderScan(dir).filter((x) => x.header);
  const mine = F.fileName(name);
  // 대소문자를 가리지 않는 파일 시스템(macOS 기본 · Windows · USB)에서는 대소문자만 다른 이름도 같은 파일이다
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
        if (!(e instanceof F.FolderError)) {
          throw e;
        }
      }
    }
    if (!key) {
      throw fieldError('동기화 암호가 맞지 않습니다', 'badpass', 'pass');
    }
  }
  const kid = F.keyId(key);
  // 키링 잠금을 쓰면 폴더 키를 바꾸기(지우고 봉인해 쓰기) 전에 잠금 해제를 받는다. 받지 못하면 아무것도 바꾸지 않고 종료 코드 6
  ensureUnlocked();
  let prev = null;
  try {
    // 계정(키 ID)만 본다(잠금을 쓰면 값을 열지 않음)
    prev = lockOn() ? kcInfo(FOLDER_KEY_ITEM) : kcRead(FOLDER_KEY_ITEM);
  } catch (e) {
    prev = null;
  }
  if (!prev || prev.user !== kid) {
    // 다른 폴더 키로 만든 병합 기준은 값 해시가 맞지 않으므로 버린다
    removePath(BASE_DIR);
  }
  // 계정(키 ID)이 바뀌면 add -U 가 새 항목을 만들므로 먼저 지운다
  removeFolderKey();
  kcWrite(FOLDER_KEY_ITEM, kid, toB64(fromU8(key)));
  writePrivate(LOCK_FILE, JSON.stringify(lock));
  c.folder = Object.assign({}, old, { path: dir, device: { id, name } });
  if (c.reconnect) {
    delete c.reconnect.folder;
    if (!Object.keys(c.reconnect).length) {
      delete c.reconnect;
    }
  }
  writePrivate(confPath, JSON.stringify(c, null, 2) + '\n');
  return [`폴더 동기화를 연결했습니다: ${shown(dir)} (기기 이름 ${name}, ${files.length ? '폴더에 있는 파일의 동기화 암호' : '새 동기화 암호'})`];
}

/**
 * 연결된 폴더의 경로 · 기기 이름만 바꾼다(셋업 창에서 동기화 암호를 비운 채 저장). 폴더 키 · 기기 ID 는 그대로 쓴다.
 * 폴더가 없으면 만든다. 새 폴더에 다른 폴더 키의 파일만 있으면 동기화 암호를 요구한다(FolderError, 칸 pass)
 * @param {{path: string, device: {id: string, name: string}, key: Uint8Array}} st folderState()
 * @param {{path: string, name: string}} o
 * @return {string[]} 결과 줄
 */
function folderUpdate(st, o) {
  const F = folderLib();
  const dir = resolvePath(expandHome(String(o.path || '').trim() || FOLDER_DEFAULT));
  const name = String(o.name || '').trim() || hostName();
  makeFolderDir(dir);
  const files = folderScan(dir).filter((x) => x.header);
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
  updateConfig((c) => {
    c.folder = Object.assign({}, c.folder, { path: dir, device: { id: st.device.id, name } });
  });
  return [`폴더 동기화 설정을 바꿨습니다: ${shown(dir)} (기기 이름 ${name})`];
}

/**
 * 기기 이름을 바꾼 뒤(folderUpdate 다음 첫 동기화가 새 이름으로 쓴 뒤) 폴더에 남은 예전 이름의 이 PC 파일을 지운다(리눅스 removeOldFile · Windows Remove-KsFolderOldFile 과 같은 조건).
 * 예전 · 새 파일 이름이 다르고(대소문자만 다르면 대소문자를 가리지 않는 파일 시스템에서 같은 파일이므로 지우지 않음),
 * 두 파일 머리말의 기기 ID 가 모두 이 PC 이고, 새 파일의 순번이 예전 파일보다 클 때만 지운다
 * @return {string[]} 결과 줄(지우지 않았으면 빈 배열)
 */
function removeOldFile(oldName) {
  const f = readJson(`${CONF_DIR}/config.json`, {}).folder || {};
  if (!f.path || !f.device || !f.device.id || !oldName) {
    return [];
  }
  const F = folderLib();
  const oldFile = F.fileName(oldName);
  const newFile = F.fileName(f.device.name || hostName());
  if (oldFile.toLowerCase() === newFile.toLowerCase()) {
    return [];
  }
  const oldFull = `${f.path}/${oldFile}`;
  let hOld;
  let hNew;
  try {
    hOld = F.parse(readText(oldFull));
    hNew = F.parse(readText(`${f.path}/${newFile}`));
  } catch (e) {
    return [];
  }
  if (hOld.device.id !== f.device.id || hNew.device.id !== f.device.id || !(hNew.seq > hOld.seq)) {
    return [];
  }
  if (!$.NSFileManager.defaultManager.removeItemAtPathError(oldFull, null)) {
    return [`실패: 예전 이름의 이 PC 파일을 폴더에서 지우지 못했습니다: ${oldFile}`];
  }
  return [`예전 이름의 이 PC 파일을 폴더에서 지웠습니다: ${oldFile}`];
}

/** 연결 직후 첫 동기화. sync.sh 가 잠금 · last-sync.log 를 맡는다. 출력(표준 출력 · 표준 오류)과 종료 코드 */
function firstSync() {
  const r = exec(['/bin/zsh', `${selfDir()}/sync.sh`]);
  return { text: `${r.out}${r.err}`.replace(/\n+$/, ''), code: r.code };
}

/**
 * 폴더 동기화를 해지한다: 폴더 키(keyring/KS_FOLDER_KEY), 병합 기준, 설정의 폴더 경로를 지운다. 기기 ID · 기기 이름, folder/self.keyring, 키체인 항목은 남긴다.
 * removeFile 이면 폴더의 이 PC 파일(기기 ID 가 이 PC 인 <기기 이름>.keyring)도 지운다
 * @return {string[]} 결과 줄
 */
function folderDisconnect(removeFile) {
  const F = folderLib();
  const confPath = `${CONF_DIR}/config.json`;
  const c = readJson(confPath, {});
  const f = c.folder || {};
  const lines = ['폴더 동기화를 해지했습니다. 지운 것: 폴더 키(keyring/KS_FOLDER_KEY), 병합 기준, 설정의 폴더 경로'];
  if (!removeFolderKey()) {
    lines.push(`실패: ${PREFIX}${FOLDER_KEY_ITEM} 을 지우지 못했습니다`);
  }
  [BASE_DIR, LOCK_FILE, LAST_IN].forEach(removePath);
  let removed = false;
  if (removeFile && f.path && f.device && f.device.id) {
    const file = F.fileName(f.device.name || '');
    const full = `${f.path}/${file}`;
    let mine = false;
    try {
      mine = F.parse(readText(full)).device.id === f.device.id;
    } catch (e) {
      mine = false;
    }
    if (mine && $.NSFileManager.defaultManager.removeItemAtPathError(full, null)) {
      removed = true;
      lines.push(`이 PC 파일을 폴더에서 지웠습니다: ${file}`);
    } else {
      lines.push(`폴더에서 이 PC 파일을 찾지 못했습니다: ${file}`);
    }
  }
  if (c.folder) {
    // 연결된 폴더를 해지하면 키링 초기화 표시도 지운다(lockReset 은 해지 뒤 표시를 남김).
    // 연결돼 있지 않으면(초기화가 이미 해지함) 지우지 않는다: 지우면 다시 연결할 때 예전 파일을 이전 기록으로 써 초기화로 지운 항목을 삭제로 기록한다
    if (c.folder.path) {
      delete c.folder.resetAt;
    }
    delete c.folder.path;
    writePrivate(confPath, JSON.stringify(c, null, 2) + '\n');
  }
  lines.push(`키체인의 항목과 폴더 안의 ${removed ? '다른 기기 ' : ''}파일은 그대로입니다.`);
  return lines;
}

// folderIn 이 모은 밀린 값(이름 -> [{user, pw, at}]). 같은 실행의 folderOut 이 이 PC 파일의 이전 값 기록에 넣는다
let FOLDER_HIST = {};
// 키링 초기화 표시가 있을 때 이 실행의 folderIn 결과. null 이면 folderIn 을 하지 않음, { block: [쓰지 않는 이유], merged: [합친 이 PC 파일 이름] } 이면 끝남
// (이유가 없으면 쓸 수 있음)
let RESET_IN = null;

/** 키링 초기화 표시(config.json folder.resetAt)가 있는지 */
function isReset() {
  const f = readJson(`${CONF_DIR}/config.json`, {}).folder || {};
  return Boolean(f.resetAt);
}

/**
 * 키링 초기화(lockReset)가 부른다. folder/self.keyring 을 지우고, 기기 ID 가 있으면 folder.resetAt 을 남긴다.
 * 표시가 있는 동안 다시 연결한 폴더의 첫 동기화가 이 PC 예전 파일의 항목을 되찾고 삭제 기록을 만들지 않는다(folderIn · folderOut)
 */
function markReset() {
  removePath(SELF_FILE);
  const c = readJson(`${CONF_DIR}/config.json`, {});
  if (c.folder && c.folder.device && c.folder.device.id) {
    c.folder.resetAt = nowIso();
    writePrivate(`${CONF_DIR}/config.json`, JSON.stringify(c, null, 2) + '\n');
  }
}

/**
 * 폴더 받기: 폴더의 다른 기기 파일을 키체인에 반영한다. 이 PC 기기 ID 의 파일은 이름과 관계없이 빼고,
 * 같은 기기 ID 의 파일이 여럿이면 순번이 가장 큰 것 하나만 병합한다. 읽지 못한 파일은 줄만 내고 그 기기의 기준을 바꾸지 않는다.
 * 키체인에 쓴 항목은 기록부(book)에 (기록 직후 키체인 mdat, 원래 수정 시각)으로 남긴다(mdat 는 병합 뒤 refreshPending 이 한 번에 읽어 채움)
 * @param {Object} book 기록부(고침)
 * @param {Object} local 같은 실행의 키체인 항목 맵(localItems().items). 쓰기 · 지우기 결과를 반영한다
 * @param {string[]} [unreadable] 목록에는 있지만 값을 읽지 못한 이름. 병합에서 빼고(쓰지도 지우지도 않음) 그 이름의 기준은 그대로 둔다
 * @return {{lines: string[], counts: {down: number, delLocal: number, conflict: number, fail: number}, readOnly: string[], missing: boolean, items: number}}
 */
function folderIn(book, local, unreadable) {
  FOLDER_HIST = {};
  RESET_IN = null;
  const counts = { down: 0, delLocal: 0, conflict: 0, fail: 0 };
  const res = { lines: [], counts, readOnly: [], missing: false, items: 0 };
  const st = folderState();
  if (!st) {
    return res;
  }
  if (!isDir(st.path)) {
    res.lines.push(`폴더에 접근할 수 없습니다: ${shown(st.path)}`);
    res.missing = true;
    return res;
  }
  const F = folderLib();
  const hk = F.hashKey(st.key);
  const ro = readOnlyNames(book);
  res.readOnly = ro;
  const own = ownPrev(st);
  const ownDeleted = own.body ? own.body.deleted : {};
  // 키링 초기화 뒤 첫 동기화: 이 PC 의 예전 파일도 기준 없이 합친다(그 파일에만 있던 항목을 되찾음)
  const reset = isReset();
  const block = [];
  const merged = [];
  const origOf = (n) => F.effectiveOrig(local[n], book[n]);
  const seen = {};
  const byDev = {};
  folderScan(st.path).forEach((x) => {
    seen[x.file] = x.stamp;
    if (!x.header || !DEVICE_ID_RE.test(x.header.device.id)) {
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
    const base = mine ? null : readFolderBase(id);
    const r = F.mergeDevice({
      local, origOf, readOnly: ro, ownDeleted, base, dev: { header: dev.header, body: { items: devItems } }, hk, label: F.label(dev.header.device.name), unreadable,
    });
    const failed = [];
    Object.keys(r.writes).forEach((n) => {
      const w = r.writes[n];
      if (writeLocal(n, w.item, local[n])) {
        // mdat 는 병합 뒤 채운다. 그때까지는 같은 표시로 맞춰 이 실행의 다른 기기 병합이 원래 수정 시각(w.orig)을 쓰게 한다
        local[n] = Object.assign({}, local[n] || {}, w.item, { prefix: PREFIX, svc: PREFIX + n, mtime: SYNC_PENDING });
        book[n] = { mtime: SYNC_PENDING, orig: w.orig };
        counts.down++;
      } else {
        failed.push(n);
        counts.fail++;
      }
    });
    r.deletes.forEach((n) => {
      deleteLocal(n);
      if (kcGone(n)) {
        delete local[n];
        delete book[n];
        counts.delLocal++;
      } else {
        failed.push(n);
        counts.fail++;
      }
    });
    counts.conflict += r.counts.conflict;
    r.lines.forEach((l) => res.lines.push(l));
    failed.forEach((n) => {
      res.lines.push(r.writes[n] ? `실패: ${n} 키체인에 쓰지 못했습니다` : `실패: ${n} 키체인에서 지우지 못했습니다`);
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
        block.push(`키링 초기화 뒤 이 PC 의 예전 파일에서 받은 항목을 키체인에 반영하지 못했습니다: ${failed.join(', ')}. 키체인을 확인한 뒤 다시 동기화하십시오`);
      }
    }
    Object.keys(r.hist).forEach((n) => {
      FOLDER_HIST[n] = (FOLDER_HIST[n] || []).concat(r.hist[n]);
    });
    if (mine) {
      // 이 PC 파일의 기준은 남기지 않는다(다음 동기화부터 이 PC 파일은 다시 받지 않음)
      merged.push(x.file);
      return;
    }
    writeFolderBase(id, r.base);
  });
  writeSeen(seen);
  res.items = Object.keys(local).length;
  const held = unreadable || [];
  if (reset && held.length) {
    // 이전 기록 없이 쓰면 읽지 못한 항목이 이 PC 파일에서 빠진다
    block.push(`키체인에서 값을 읽지 못한 항목이 있어 키링 초기화 뒤 첫 쓰기를 하지 않았습니다: ${held.join(', ')}. 키체인 접근 확인 뒤 다시 동기화하십시오`);
  }
  RESET_IN = reset ? { block, merged } : null;
  return res;
}

/** 폴더의 기기 파일 목록 줄. "  <파일>   MM-DD HH:mm (이 PC)" */
function folderFileLines(st) {
  const files = folderScan(st.path);
  const w = files.reduce((m, x) => Math.max(m, x.file.length), 0);
  return files.map((x) => `  ${x.file.padEnd(w)}   ${shortTime(x.header ? x.header.written : x.mtime)}${x.header && x.header.device.id === st.device.id ? ' (이 PC)' : ''}`);
}

/**
 * 폴더 쓰기: 키체인 상태(읽기 전용 사본 제외)로 이 PC 파일과 folder/self.keyring 을 쓴다(임시 파일 -> 이름 바꾸기).
 * 본문이 직전 파일과 같고 폴더에 그 파일이 그대로 있으면 다시 쓰지 않는다. 기록부에서 키체인에 없는 이름은 뺀다
 * @param {Object} book 기록부(고침)
 * @param {Object} local 같은 실행의 키체인 항목 맵(folderIn · bwSync 결과 반영). 이번에 쓴 항목의 mdat 는 여기서 채운다
 * @param {string[]} [unreadable] 목록에는 있지만 값을 읽지 못한 이름. 이 PC 파일의 직전 항목을 그대로 두고 삭제 기록을 만들지 않는다
 * @return {string[]} "폴더 <경로>" 와 기기 파일 목록 줄. 폴더에 접근할 수 없으면 빈 배열(folderIn 이 이미 알림)
 */
function folderOut(book, local, unreadable) {
  const st = folderState();
  if (!st || !isDir(st.path)) {
    FOLDER_HIST = {};
    return [];
  }
  const F = folderLib();
  const reset = isReset();
  if (reset && (!RESET_IN || RESET_IN.block.length)) {
    // 이 PC 예전 파일을 아직 되찾지 못했다. 덮어쓰면 그 파일에만 있던 항목을 잃으므로 쓰지 않는다
    const why = RESET_IN ? RESET_IN.block.join('. ') : '키링 초기화 뒤 이 PC 의 예전 파일에서 아직 받지 못해 쓰지 않았습니다. 다시 동기화하십시오';
    FOLDER_HIST = {};
    RESET_IN = null;
    throw new KsError(why, 1);
  }
  refreshPending(local, book);
  const own = ownPrev(st);
  const now = nowIso();
  const held = unreadable || [];
  // 초기화 뒤 첫 쓰기는 예전 파일을 이전 기록으로 쓰지 않는다(지운 항목을 삭제로 기록하지 않게). 순번은 이어 간다
  const body = F.snapshot({
    local, readOnly: readOnlyNames(book), origOf: (n) => F.effectiveOrig(local[n], book[n]), prev: reset ? null : own.body, hist: FOLDER_HIST, now, unreadable: held,
  });
  FOLDER_HIST = {};
  // 쓸 내용(현재 값, 이전 값 기록)에 봉인된 값(ks1:)이 있으면 파일을 쓰지 않는다
  Object.keys(body.items).forEach((n) => {
    assertPlain(n, body.items[n].pw);
    (body.items[n].hist || []).forEach((e) => assertPlain(n, e.pw));
  });
  Object.keys(book).forEach((n) => {
    if (!local[n] && held.indexOf(n) < 0) {
      delete book[n];
    }
  });
  const file = F.fileName(st.device.name);
  const target = `${st.path}/${file}`;
  let same = false;
  if (!reset && own.body && own.header.device.name === st.device.name && canon(own.body) === canon(body)) {
    try {
      const h = F.parse(readText(target));
      same = h.device.id === st.device.id && h.seq === own.seq;
    } catch (e) {
      same = false;
    }
  }
  const warnLines = [];
  if (reset && !same && $.NSFileManager.defaultManager.fileExistsAtPath(target) && RESET_IN.merged.indexOf(file) < 0) {
    // 이 실행에서 합치지 못한 파일(손상 · 읽기 오류 · 크기 초과)은 덮어쓰기 전에 복사한다. self.keyring 은 초기화가 지웠으므로 폴더 파일이 유일한 사본이다
    warnLines.push(backupPrev(target, file));
  }
  if (!same) {
    const text = F.encode({ key: st.key, lock: lockFor(st), device: st.device, written: now, seq: own.seq + 1, body });
    writeReplace(target, text);
    writePrivate(SELF_FILE, text);
  }
  if (reset) {
    updateConfig((c) => {
      if (c.folder) {
        delete c.folder.resetAt;
      }
    });
    RESET_IN = null;
  }
  // 이 PC 가 쓴 파일은 자동 받기 대상이 아니다
  const s = fileStat(target);
  if (s) {
    const seen = readSeen();
    seen[file] = `${s.mtime}:${s.size}`;
    writeSeen(seen);
  }
  return warnLines.concat([`폴더 ${shown(st.path)}`], folderFileLines(st));
}

// 복사 실패 원인(POSIX 오류 번호 -> 이름). 리눅스 백업 실패 문구의 e.code 와 같은 표기
const ERRNO_NAME = { 1: 'EPERM', 2: 'ENOENT', 5: 'EIO', 13: 'EACCES', 17: 'EEXIST', 28: 'ENOSPC', 30: 'EROFS', 69: 'EDQUOT' };

/** NSError 의 원인 표기(밑에 POSIX 오류가 있으면 그 이름) */
function nsErrorText(err) {
  if (!err || err.isNil()) {
    return 'unknown';
  }
  const u = err.userInfo.objectForKey('NSUnderlyingError');
  const posix = err.domain.js === 'NSPOSIXErrorDomain' ? err : u && !u.isNil() && u.domain.js === 'NSPOSIXErrorDomain' ? u : null;
  if (posix) {
    return ERRNO_NAME[Number(posix.code)] || `errno ${Number(posix.code)}`;
  }
  return err.localizedDescription.js;
}

/**
 * 키링 초기화 뒤 첫 쓰기 전에, 합치지 못한 이 PC 파일을 설정 폴더의 folder/reset-prev-<YYYYMMDD-HHMMSS>.keyring 으로 복사한다(권한 600, 바이트 그대로).
 * 복사하지 못하면 예외(쓰지 않음, 초기화 표시 유지)
 * @return {string} 경고 줄
 */
function backupPrev(target, file) {
  const fm = $.NSFileManager.defaultManager;
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const fail = (why) => {
    FOLDER_HIST = {};
    RESET_IN = null;
    return new KsError(`이 PC 의 예전 파일 ${file} 을 복사해 두지 못해 덮어쓰지 않았습니다 (${why}). 그 파일을 확인하거나 폴더 밖으로 옮긴 뒤 다시 동기화하십시오`, 1);
  };
  // NSError 출력 인자는 $() 로 받는다(Ref() 의 [0] 을 읽으면 osascript 비정상 종료, 실측 종료 코드 139)
  const err = $();
  const data = $.NSData.dataWithContentsOfFileOptionsError(target, 0, err);
  if (data.isNil()) {
    throw fail(nsErrorText(err));
  }
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(FOLDER_DIR, true, $({ NSFilePosixPermissions: 0o700 }), null);
  let dst = '';
  for (let i = 1; ; i++) {
    dst = `${FOLDER_DIR}/reset-prev-${stamp}${i > 1 ? `-${i}` : ''}.keyring`;
    if (!fm.fileExistsAtPath(dst)) {
      break;
    }
  }
  if (!fm.createFileAtPathContentsAttributes(dst, data, $({ NSFilePosixPermissions: 0o600 }))) {
    throw fail('쓰기 오류');
  }
  fm.setAttributesOfItemAtPathError($({ NSFilePosixPermissions: 0o600 }), dst, null);
  const back = $.NSData.dataWithContentsOfFile(dst);
  if (back.isNil() || !back.isEqualToData(data)) {
    fm.removeItemAtPathError(dst, null);
    throw fail('쓰기 확인 실패');
  }
  return `경고: 합치지 못한 이 PC 의 예전 파일 ${file} 을 덮어쓰기 전에 ${dst} 로 복사했습니다`;
}

/**
 * 자동 받기용(folder-status --fresh): 폴더에 이 PC 가 아닌 기기의 .keyring 파일 가운데 마지막 폴더 받기 이후 바뀐(새로 생겼거나 수정 시각 · 크기가 다른) 것이 있는지.
 * 복사 도구가 원래 수정 시각을 유지해도 알 수 있게 "이후" 가 아니라 "다른지" 로 본다. 폴더가 없으면 false
 */
function freshFiles() {
  const f = readJson(`${CONF_DIR}/config.json`, {}).folder || {};
  if (!f.path || !f.device || !f.device.id || !isDir(f.path)) {
    return false;
  }
  const seen = readSeen();
  const list = $.NSFileManager.defaultManager.contentsOfDirectoryAtPathError(f.path, null);
  if (list.isNil()) {
    return false;
  }
  const changed = ObjC.deepUnwrap(list).filter((n) => FOLDER_FILE_RE.test(n) && !n.startsWith('._')).some((n) => {
    const full = `${f.path}/${n}`;
    const s = fileStat(full);
    if (!s || !s.file || seen[n] === `${s.mtime}:${s.size}`) {
      return false;
    }
    try {
      return folderLib().parse(readText(full)).device.id !== f.device.id;
    } catch (e) {
      return true;
    }
  });
  // 폴더 키가 없으면 받아도 병합할 수 없다(있는지만 봄. 잠겨 있어도 Touch ID 창 없음)
  return changed && Boolean(folderState(true));
}

/** folder-status 출력 줄 */
function folderStatus() {
  const f = readJson(`${CONF_DIR}/config.json`, {}).folder || {};
  const st = f.path ? folderState(true) : null;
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
  folderScan(f.path).forEach((x) => {
    if (x.header) {
      ids[x.header.device.id] = true;
    }
  });
  lines.push(`기기: ${Object.keys(ids).length}대`);
  return lines.concat(folderFileLines({ path: f.path, device: f.device || {} }));
}

/** folder-connect: 표준 입력 JSON {path, name, pass, confirm}. 연결되면 첫 동기화(sync.sh)를 한다. 입력이 틀리면 종료 코드 1, JSON 이 아니면 2 */
function cmdFolderConnect() {
  let o = null;
  try {
    o = JSON.parse(stdin());
  } catch (e) {
    o = null;
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) {
    printOut('표준 입력에 JSON {"path", "name", "pass", "confirm"} 을 넣으십시오.');
    return 2;
  }
  let lines;
  try {
    lines = folderConnect(o);
  } catch (e) {
    if (e instanceof folderLib().FolderError) {
      printOut(e.message);
      return 1;
    }
    throw e;
  }
  printOut(lines.join('\n'));
  printOut(firstSync().text);
  return 0;
}

/** folder-vectors <cases.json>: 병합 판정 시험 사례의 결과를 "이름<TAB>정렬한 JSON" 줄로(시험용. node-merge.js --lines 와 같은 출력) */
function cmdFolderVectors(file) {
  const F = folderLib();
  const data = JSON.parse(readText(file));
  const hk = new Uint8Array(data.hk.match(/../g).map((x) => parseInt(x, 16)));
  const EPOCH = '1970-01-01T00:00:00Z';
  const mapObj = (o, fn) => {
    const r = {};
    Object.keys(o).forEach((k) => {
      r[k] = fn(o[k]);
    });
    return r;
  };
  return data.cases.map((c) => {
    const origOf = (n) => (c.orig[n] !== undefined ? c.orig[n] : EPOCH);
    let r;
    if (c.kind === 'effectiveOrig') {
      r = F.effectiveOrig(c.item, c.entry || undefined);
    } else if (c.kind === 'label') {
      r = F.label(c.input);
    } else if (c.kind === 'snapshot') {
      r = F.snapshot({ local: c.local, readOnly: c.readOnly, origOf, prev: c.prev, hist: c.hist, now: c.now, unreadable: c.unreadable });
    } else {
      const names = {};
      [c.local, c.base ? c.base.items : {}, c.dev.items].forEach((m) => Object.keys(m).forEach((k) => {
        names[F.valueHash(hk, m[k])] = m[k].pw;
      }));
      const base = c.base ? { seq: c.base.seq, items: mapObj(c.base.items, (v) => ({ h: F.valueHash(hk, v) })) } : null;
      const dev = { header: { seq: c.dev.seq, written: c.dev.written }, body: { items: c.dev.items, deleted: {} } };
      r = F.mergeDevice({ local: c.local, origOf, readOnly: c.readOnly, ownDeleted: c.ownDeleted, base, dev, hk, label: c.label, unreadable: c.unreadable });
      r.base = { seq: r.base.seq, items: mapObj(r.base.items, (b) => ({ h: names[b.h] !== undefined ? names[b.h] : b.h })) };
    }
    return `${c.name}\t${canon(r)}`;
  }).join('\n');
}

function cmdStatus() {
  const conf = config();
  const v = readJson(VAULT, null);
  // 있는지만 본다(키링 잠금으로 잠겨 있어도 Touch ID 창 없음)
  const unlocked = kcExists(KEY_ITEM);
  let count = '-';
  if (v && unlocked) {
    const base = readJson(BASE, null);
    count = base ? String(Object.keys(base.items || {}).length) : '-';
  }
  return [`서버: ${conf.server}`, `계정: ${v ? v.email : '-'}`, `잠금 해제: ${unlocked ? '됨' : '안 됨'}`,
    `동기화한 항목: ${count}`, `마지막으로 받은 시각: ${v ? v.fetched : '-'}`].join('\n');
}


/** config.json 을 읽어 고친 뒤 쓴다(다른 설정은 그대로) */
function updateConfig(fn) {
  const path = `${CONF_DIR}/config.json`;
  const conf = readJson(path, {});
  fn(conf);
  writePrivate(path, JSON.stringify(conf, null, 2) + '\n');
}

// ── 셋업 창(키링 동기화: Bitwarden 탭 · 폴더 탭) ─────────────

/**
 * 셋업 창: Bitwarden 탭(서버 주소 · API 키 · 마스터 암호로 잠금 해제)과 폴더 탭(폴더 · 기기 이름 · 동기화 암호로 연결 · 첫 동기화).
 * [저장]은 지금 탭만 처리한다(한쪽이 실패했을 때 결과 설명이 복잡해지지 않게 두 탭을 한 번에 저장하지 않음).
 * 값은 이 프로세스 안에서만 쓰고 출력하지 않는다(API 키 · 폴더 키는 키체인, 마스터 암호 · 동기화 암호는 버림).
 * 실패하면 이유를 창에 보여 주고(칸이 정해진 실패는 그 칸 이름을 빨갛게) 다시 받는다.
 * 시험용 환경 변수: KS_SETUP_TAB(처음 열 탭 bitwarden | folder | lock), KS_SETUP_SCRIPT(창을 띄우지 않고 단계 JSON 을 실행, setupScriptStep)
 */
function cmdSetup() {
  ObjC.import('Cocoa');
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  installEditMenu(app);
  setupController();
  if (env('KS_SETUP_SCRIPT')) {
    KS_SETUP_SCRIPT = JSON.parse(readText(env('KS_SETUP_SCRIPT')));
  }
  const state = syncState();
  let error = { text: '', field: '' };
  for (;;) {
    const r = askSync(app, state, error);
    state.tab = r.tab;
    state.bitwarden.values = r.values.bitwarden;
    state.folder.values = r.values.folder;
    state.folder.confirm = r.values.confirmShown;
    state.lock.values = r.values.lock;
    state.lock.use = r.values.lockUse;
    state.lock.exempt = r.values.lockExempt;
    error = { text: '', field: '' };
    if (r.action === 'cancel') {
      throw new KsError('취소했습니다', 1);
    }
    // 잠금 탭에서 잠금 사용을 끄고 [저장]: 잠금을 쓰고 있으면 잠금 끄기(확인 창), 쓰지 않으면 바꿀 것이 없다
    if (r.action === 'save' && r.tab === 'lock' && !r.values.lockUse) {
      if (!state.lock.connected) {
        return '잠금을 사용하지 않습니다(바꾼 것 없음)';
      }
      r.action = 'disconnect';
    }
    if (r.action === 'reset' || (r.action === 'disconnect' && r.tab === 'lock')) {
      // 잠금 끄기 · 키링 초기화: 확인 창 뒤에 실행한다. 실패하면(잠김 등) 이유를 창에 보이고 다시 받는다
      if (r.action === 'reset' ? confirmLockReset(app) : confirmLockOff(app)) {
        try {
          return r.action === 'reset' ? lockReset() : lockDisable();
        } catch (e) {
          if (!(e instanceof KsError)) {
            throw e;
          }
          error = { text: e.message, field: '' };
          refreshLockState(state);
        }
      }
      continue;
    }
    if (r.action === 'disconnect') {
      if (r.tab === 'folder') {
        const c = confirmFolderDisconnect(app);
        if (c) {
          return folderDisconnect(c.removeFile).join('\n');
        }
      } else if (confirmDisconnect(app)) {
        return disconnect();
      }
      continue;
    }
    const phoneBefore = phoneStateId();
    try {
      if (r.tab === 'lock') {
        return phoneAfterSave(app, saveLock(state), phoneBefore);
      }
      return r.tab === 'folder' ? saveFolder(state) : saveBitwarden(app, state);
    } catch (e) {
      if (!(e instanceof KsError)) {
        throw e;
      }
      if (r.tab === 'lock') {
        // 잠금은 켜졌지만 남은 항목 문제로 실패를 보이는 경우 등: 이어서 시작한 등록 요청은 창 없이 남기지 않는다
        phoneCancelNew(phoneBefore);
      }
      error = { text: e.message, field: e.field || '' };
      // 다시 받을 암호 칸은 비운다(마스터 암호는 늘, 동기화 암호 · 암호 확인은 그 칸이 틀렸을 때)
      if (r.tab === 'lock') {
        // 칸 검사 실패가 아니면(켜다 중단 등) 잠금 상태가 바뀌었을 수 있다
        if (!e.field) {
          refreshLockState(state);
        }
      } else if (r.tab === 'bitwarden') {
        state.bitwarden.values.pw = '';
      } else if (error.field === 'pass') {
        state.folder.values.pass = '';
        state.folder.values.confirm = '';
      } else if (error.field === 'confirm') {
        state.folder.values.confirm = '';
      }
    }
  }
}

/**
 * 셋업 창의 처음 상태. 처음 열 탭은 폴더만 연결된 PC 는 폴더, 그 밖에는 Bitwarden(서버 접속은 확인하지 않음)
 * @return {{tab: string, bitwarden: Object, folder: Object}} 탭마다 connected(해지 버튼) · status(상태 줄) · values(칸 값), 폴더는 confirm(암호 확인 칸 표시)도
 */
function syncState() {
  const conf = readJson(`${CONF_DIR}/config.json`, {});
  const bw = conf.bitwarden || {};
  const f = conf.folder || {};
  // 창을 여는 데는 값을 열지 않는다(키링 잠금으로 잠겨 있어도 Touch ID 창 없음). 잠금을 쓰면 API 키는 계정(client_id)만 읽는다
  const api = lockOn() || holdOn() ? kcInfo(API_ITEM) : kcRead(API_ITEM);
  const bwOn = Boolean(api || kcExists(KEY_ITEM) || readJson(VAULT, null));
  let st = null;
  try {
    st = f.path ? folderState(true) : null;
  } catch (e) {
    st = null;
  }
  const folderOn = Boolean(f.path);
  // 키링 초기화 뒤면 남겨 둔 연결 설정으로 칸을 채운다(연결된 탭은 지금 설정 그대로)
  const re = reconnectHint();
  const reBw = !bwOn && re.bitwarden ? re.bitwarden : {};
  const path = shown(f.path || (re.folder && re.folder.path) || expandHome(FOLDER_DEFAULT));
  const want = env('KS_SETUP_TAB');
  return {
    tab: want === 'bitwarden' || want === 'folder' || want === 'lock' ? want : folderOn && !bwOn ? 'folder' : 'bitwarden',
    bitwarden: {
      connected: bwOn,
      hasSecret: Boolean(api && (lockOn() || holdOn() || api.pw)),
      status: bwStatusText(bwOn),
      values: { server: bw.server || reBw.server || 'https://vault.bitwarden.com', id: api ? api.user : reBw.id || '', secret: '', pw: '' },
    },
    folder: {
      connected: folderOn,
      status: folderStatusText(f, st),
      confirm: !st && folderNeedsConfirm(path),
      values: { path, name: (f.device && f.device.name) || hostName(), pass: '', confirm: '' },
    },
    lock: lockTabState(),
  };
}

/** keyring 을 인자 · 표준 입력으로 실행해 JSON 출력을 읽는다. 실행하지 못하거나 JSON 이 아니면 null (창을 여는 데 쓰므로 Touch ID 창이 뜨는 명령은 쓰지 않음: check · status 만) */
function agentJson(args, input) {
  try {
    const r = exec([agentPath()].concat(args), input);
    return r.code === 0 ? JSON.parse(r.out) : null;
  } catch (e) {
    return null;
  }
}

/** 초를 일 · 시 · 분 칸 문자열로(0 인 칸은 빈 문자열) */
function secToParts(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const f = (n) => (n ? String(n) : '');
  return { d: f(Math.floor(s / 86400)), h: f(Math.floor((s % 86400) / 3600)), m: f(Math.floor((s % 3600) / 60)) };
}

/**
 * 잠금 탭의 처음 상태. 잠금을 쓰면 KS_LOCK 의 설정(평문)으로 시간 칸을 채운다(잠겨 있어도 읽을 수 있음, 설정이 손상됐으면 빈 칸).
 * keyring check(Secure Enclave 유무 · 키 사용 가능, 창 없음)와 status(열림 · 잠김)만 부른다
 * @return {{connected: boolean, state: string, phone: string, status: string, check: {se: boolean, keyUsable: boolean}, values: Object}}
 */
function lockTabState() {
  LOCK_ON = null;
  const on = lockOn();
  let raw = null;
  let cfg = null;
  if (on) {
    try {
      raw = kcReadRaw(LOCK_ITEM);
      cfg = JSON.parse(raw.pw);
    } catch (e) {
      cfg = null;
    }
  }
  const check = agentJson(['check'], raw ? raw.pw : '') || { se: true, keyUsable: true };
  const st = on ? (agentJson(['status']) || {}).state : 'off';
  const state = !on ? 'off' : st === 'open' ? 'open' : 'locked';
  const s = (cfg && cfg.settings) || {};
  const idle = secToParts(s.idleSec);
  const max = secToParts(s.maxSec);
  const ph = cfg && cfg.phone;
  return {
    connected: on,
    // 잠금 사용 토글의 처음 값(잠금을 쓰면 켜짐)
    use: on,
    state,
    // 폰 승인 등록(패스키 ID 앞 8자, 없으면 빈 문자열). 비밀 값 아님
    phone: ph && typeof ph.cred === 'string' ? ph.cred.slice(0, 8) : '',
    status: state === 'off' ? tr('잠금 사용 안 함') : state === 'open' ? tr('잠금 사용 중 (열림)') : tr('잠금 사용 중 (잠김)'),
    check: { se: check.se !== false, keyUsable: check.keyUsable !== false },
    values: { idleD: idle.d, idleH: idle.h, idleM: idle.m, maxD: max.d, maxH: max.h, maxM: max.m },
    // 잠금 제외 항목(KS_LOCK 의 목록, 표시 · 선택 창의 처음 값). [저장]하면 keyring 이 HMAC 과 함께 다시 쓴다
    exempt: cfg && Array.isArray(cfg.exempt) ? cfg.exempt.filter((n) => typeof n === 'string') : [],
  };
}

/**
 * 잠금 탭 [저장]. 시간 칸은 일 · 시 · 분(숫자, 비우면 0)이고 묶음마다 합계 30일까지다. 최대 유지를 비우면 최대 시간 없음(0).
 * 사용 안 함이고 여섯 칸이 모두 비었으면 idleD 칸 오류. 그 밖에 비워 둔 칸은 0 이다(사용 중이고 모두 비우면 마지막 사용 후 0 = 안 씀, 최대 시간 없음으로 바꿈).
 * 사용 안 함이면 lock-enable(keyring enable 이 잠금 해제를 확인하는 Touch ID 창을 띄움), 사용 중이면 lock-settings(Touch ID). 칸이 정해진 실패는 e.field(idleD · maxD).
 * 폰 승인이 등록돼 있지 않으면 phoneReg 를 넘겨 등록 요청도 시작한다
 * 시험 단계(KS_SETUP_SCRIPT)의 lockKind 는 keyring 시험 빌드의 감싸기 종류(배포 keyring 은 test 를 거부)
 * @return {string} 결과 줄
 */
function saveLock(state) {
  const v = state.lock.values;
  const keys = ['idleD', 'idleH', 'idleM', 'maxD', 'maxH', 'maxM'];
  const times = {};
  keys.forEach((k) => {
    times[k] = String(v[k] || '').trim();
  });
  if (!state.lock.connected && keys.every((k) => !times[k])) {
    throw setupError('시간을 입력하십시오', 'idleD');
  }
  const seconds = (group) => {
    let sec = 0;
    [86400, 3600, 60].forEach((unit, i) => {
      const x = times[group + 'DHM'[i]];
      if (x === '') {
        return;
      }
      if (!/^\d+$/.test(x)) {
        throw setupError('숫자만 입력하십시오', group + 'D');
      }
      sec += Number(x) * unit;
    });
    return sec;
  };
  const idleSec = seconds('idle');
  const maxSec = seconds('max');
  if (idleSec > LOCK_MAX_SEC || maxSec > LOCK_MAX_SEC) {
    throw setupError('최대 30일입니다', idleSec > LOCK_MAX_SEC ? 'idleD' : 'maxD');
  }
  // 잠금 제외 항목(선택 창에서 고른 이름). keyring 이 KS_LOCK 에 HMAC 과 함께 쓰고, 봉인 · 평문 전환은 저장 뒤 재봉인에서 한다
  const input = { idleSec, maxSec, exempt: (state.lock.exempt || []).filter((n) => NAME_RE.test(n) && !n.startsWith('KS_')) };
  // 폰 승인이 등록돼 있지 않으면 keyring 이 저장에 이어 등록 요청을 시작한다(같은 Touch ID, cmdSetup 이 등록 창을 띄움)
  if (!state.lock.phone) {
    input.phoneReg = true;
  }
  if (KS_SETUP_SCRIPT && KS_SETUP_STEP && KS_SETUP_STEP.lockKind) {
    input.kind = KS_SETUP_STEP.lockKind;
  }
  return state.lock.connected ? lockSettings(input) : lockEnable(input);
}

/** 창을 연 채 잠금 동작이 끝난 뒤(실패 포함) 잠금 탭 상태를 다시 읽는다. 사용자가 입력한 칸 값은 유지 */
function refreshLockState(state) {
  const typed = state.lock.values;
  const use = state.lock.use;
  const exempt = state.lock.exempt;
  state.lock = lockTabState();
  state.lock.values = typed;
  state.lock.use = use;
  state.lock.exempt = exempt;
}

/** Bitwarden 탭 상태 줄: 마지막 동기화 시각(bitwarden/base.json) */
function bwStatusText(on) {
  if (!on) {
    return tr('연결 안 됨');
  }
  const b = readJsonSafe(BASE);
  return b && b.synced ? tr('{0} 동기화', shortTime(b.synced)) : tr('연결됨');
}

/** 폴더 탭 상태 줄: 마지막 폴더 동기화 시각(folder/last-in, 폴더 받기 · 쓰기마다 씀)과 폴더의 기기 수 */
function folderStatusText(f, st) {
  if (!f.path) {
    return tr('연결 안 됨');
  }
  if (!st) {
    return tr('연결 안 됨 (폴더 키 없음)');
  }
  const s = fileStat(LAST_IN);
  const when = s ? tr('{0} 동기화', shortTime(s.mtime * 1000)) : tr('연결됨');
  if (!isDir(st.path)) {
    return `${when} / ${tr('폴더에 접근할 수 없음')}`;
  }
  const ids = {};
  folderScan(st.path).forEach((x) => {
    if (x.header) {
      ids[x.header.device.id] = true;
    }
  });
  const n = Object.keys(ids).length;
  return `${when} / ${n === 1 ? tr('기기 1대') : tr('기기 {0}대', n)}`;
}

/** 폴더 칸의 경로에 키링 파일(머리말을 읽을 수 있는 .keyring)이 없으면 true(폴더가 없어도). 이때 새 동기화 암호라 암호 확인 칸이 필요하다 */
function folderNeedsConfirm(p) {
  const dir = resolvePath(expandHome(String(p || '').trim() || FOLDER_DEFAULT));
  return !isDir(dir) || !folderScan(dir).some((x) => x.header);
}

/** 칸이 정해진 실패(셋업 창이 그 칸 이름을 빨갛게 표시) */
function setupError(message, field) {
  const e = new KsError(message, 1);
  e.field = field;
  return e;
}

/**
 * 폴더 탭 [저장]. 폴더에 키링 파일이 없는데 암호 확인 칸이 숨어 있으면(경로를 직접 입력한 경우) 칸을 보이고 창을 유지한다.
 * 연결돼 있고 동기화 암호를 비웠으면 경로 · 기기 이름만 바꾼다. 연결 · 변경 뒤 첫 동기화를 하고 연결 줄과 동기화 결과 줄을 모두 돌려준다(동기화가 실패해도 보이게)
 * @return {string} 결과 줄
 */
function saveFolder(state) {
  const v = state.folder.values;
  let st = null;
  try {
    st = folderState();
  } catch (e) {
    st = null;
  }
  let lines;
  // 경로 · 기기 이름만 바꾸는 경우의 예전 기기 이름(첫 동기화가 새 이름으로 쓴 뒤 예전 이름의 이 PC 파일을 지움. 다시 연결하는 경우는 지우지 않음)
  let renamedFrom = '';
  try {
    if (st && !v.pass) {
      lines = folderUpdate(st, v);
      renamedFrom = st.device.name;
    } else {
      if (!state.folder.confirm && folderNeedsConfirm(v.path)) {
        state.folder.confirm = true;
        throw setupError('폴더에 키링 파일이 없습니다. 암호 확인을 입력하십시오.', 'confirm');
      }
      lines = folderConnect({ path: v.path, name: v.name, pass: v.pass, confirm: state.folder.confirm ? v.confirm : undefined });
    }
  } catch (e) {
    if (e instanceof folderLib().FolderError) {
      throw setupError(e.message, e.field || '');
    }
    throw e;
  }
  const s = firstSync();
  lines.push(s.text);
  if (s.code !== 0) {
    lines.push(`첫 동기화 종료 코드: ${s.code}`);
  }
  removeOldFile(renamedFrom).forEach((l) => lines.push(l));
  return lines.filter(Boolean).join('\n');
}

/**
 * Bitwarden 탭 [저장]: API 키를 키체인에 두고 잠금을 푼 뒤 동기화할 폴더를 고른다.
 * 연결돼 있고 마스터 암호를 비웠으면 서버 주소 · client_id 가 그대로일 때만 client_secret 을 갱신한다(바뀌었으면 잠금을 다시 풀어야 함)
 * @return {string} 결과 줄
 */
function saveBitwarden(app, state) {
  const v = state.bitwarden.values;
  const api0 = kcRead(API_ITEM);
  try {
    urls(v.server);
  } catch (e) {
    e.field = 'server';
    throw e;
  }
  if (!/^user\.[\w-]+$/.test(v.id)) {
    throw setupError('client_id 는 user. 으로 시작합니다', 'id');
  }
  const secret = v.secret || (api0 && api0.user === v.id ? api0.pw : '');
  if (!secret) {
    throw setupError('client_secret 을 입력하십시오', 'secret');
  }
  const server = v.server.trim().replace(/\/+$/, '');
  if (!v.pw) {
    const bw0 = readJson(`${CONF_DIR}/config.json`, {}).bitwarden || {};
    if (!(api0 && api0.user === v.id && bw0.server === server && kcExists(KEY_ITEM))) {
      throw setupError('마스터 암호를 입력하십시오', 'pw');
    }
    if (secret === api0.pw) {
      return 'Bitwarden 설정은 그대로입니다.';
    }
    kcWrite(API_ITEM, v.id, secret);
    exec(sec(['delete-generic-password', '-s', PREFIX + TOKEN_ITEM]));
    kcDeleteParts(PREFIX + TOKEN_ITEM);
    return 'Bitwarden client_secret 을 바꿨습니다.';
  }
  kcWrite(API_ITEM, v.id, secret);
  // API 키가 바뀌었을 수 있으므로 저장해 둔 접근 토큰은 버린다
  exec(sec(['delete-generic-password', '-s', PREFIX + TOKEN_ITEM]));
  kcDeleteParts(PREFIX + TOKEN_ITEM);
  const re = reconnectHint().bitwarden;
  updateConfig((c) => {
    const back = {};
    // 키링 초기화 전과 같은 서버 · client_id 로 다시 연결하면 기기 ID · 금고 폴더 선택을 되살린다
    if (re && !c.bitwarden && re.server === server && re.id === v.id) {
      ['deviceId', 'folder', 'extraFolders'].forEach((k) => {
        if (re[k] !== undefined) {
          back[k] = re[k];
        }
      });
    }
    c.bitwarden = Object.assign({}, back, c.bitwarden, { server });
  });
  let res;
  try {
    res = unlock(v.pw);
  } catch (e) {
    if (e instanceof KsError && e.code === 5) {
      e.field = 'pw';
    }
    throw e;
  }
  clearReconnect('bitwarden');
  // 잠금 해제에 이어 동기화할 폴더를 고른다(다른 폴더가 있을 때만 창이 뜬다)
  let folders = '';
  try {
    folders = chooseFolders(app);
  } catch (e) {
    folders = `폴더 선택을 건너뛰었습니다 (${e.message})`;
  }
  return `${res}\n${folders}`;
}

/**
 * 웹 금고의 API 키 화면 주소. bitwarden.com · bitwarden.eu 는 vault 주소, 자체 서버는 그 주소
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

/**
 * 셋업 창(키링 동기화)을 한 번 띄운다. 위쪽 가운데 탭 전환(Bitwarden · 폴더)으로 칸 묶음 둘 가운데 하나를 보인다(syncShowTab).
 * 칸은 한 줄로 두고(긴 client_id 가 줄바꿈되지 않게), 암호 칸에는 평문 보기(눈) 버튼을 둔다. Bitwarden 칸 위의 링크 버튼은 서버 주소 칸에 맞는 웹 금고의 API 키 화면을 연다.
 * 폴더 칸 옆 선택... 은 폴더 선택 창을 연다. 암호 확인 칸은 폴더에 키링 파일이 없을 때만 보인다(창을 열 때 · 선택... 직후 · [저장] 때 판정).
 * 아래에서부터 버튼 줄(왼쪽 해지: 지금 탭이 연결된 경우만, 오른쪽 닫기 · 저장. Windows 셋업 창과 같은 배치), 상태 줄, 칸, 실패 사유(있을 때), 탭 전환.
 * NSAlert 은 버튼이 셋이면 세로로 쌓으므로 창을 직접 구성한다
 * @param {Object} state syncState()(탭 · 탭별 연결 여부 · 상태 줄 · 칸 값 · 암호 확인 칸 표시)
 * @param {{text: string, field: string}} error 직전 [저장]의 실패 사유와 칸. 사유는 그 탭에서 빨간 글자로 보이고 칸 이름도 빨갛게 표시한다
 * @return {{tab: string, action: string, values: {bitwarden: Object, folder: Object, confirmShown: boolean}}} action 은 save · cancel · disconnect
 */
function askSync(app, state, error) {
  // 영문 칸 이름(Master password · Confirm password)이 들어가게 이름 칸을 넓힌다
  const labelWidth = uiLang() === 'en' ? 130 : 100;
  const inputWidth = 380;
  const eyeWidth = 30;
  const pickWidth = 84;
  const row = 30;
  const linkRow = 26;
  const width = labelWidth + inputWidth + eyeWidth;
  const baseHeight = row * 4 + linkRow;
  // 한 줄 입력칸: 줄바꿈하지 않고 가로로 밀어 보인다
  const oneLine = (input) => {
    input.usesSingleLineMode = true;
    input.cell.wraps = false;
    input.cell.scrollable = true;
    input.cell.lineBreakMode = $.NSLineBreakByClipping;
  };
  KS_SETUP_PAIRS = {};
  const labels = {};
  const inputs = {};
  // 칸 한 줄: parent 의 top 위치에 이름과 입력 칸. 암호 칸은 가린 칸과 평문 칸을 겹쳐 두고 눈 버튼(tag)으로 바꾼다
  const addField = (parent, fd, top, tag, w) => {
    const label = $.NSTextField.labelWithString(fd.label);
    label.frame = $.NSMakeRect(0, top + 3, labelWidth - 8, 18);
    parent.addSubview(label);
    labels[fd.key] = label;
    const frame = $.NSMakeRect(labelWidth, top, w || inputWidth, 24);
    const plain = $.NSTextField.alloc.initWithFrame(frame);
    oneLine(plain);
    if (fd.hint) {
      plain.placeholderString = fd.hint;
    }
    parent.addSubview(plain);
    if (!fd.secure) {
      inputs[fd.key] = { focus: plain, get: () => plain.stringValue.js, set: (s) => { plain.stringValue = s; } };
      return;
    }
    const secure = $.NSSecureTextField.alloc.initWithFrame(frame);
    oneLine(secure);
    if (fd.hint) {
      secure.placeholderString = fd.hint;
    }
    plain.hidden = true;
    parent.addSubview(secure);
    const eye = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription('eye', tr('암호 보기'));
    const btn = eye && !eye.isNil()
      ? $.NSButton.buttonWithImageTargetAction(eye, KS_SETUP_CONTROLLER, 'toggleSecret:')
      : $.NSButton.buttonWithTitleTargetAction(tr('보기'), KS_SETUP_CONTROLLER, 'toggleSecret:');
    btn.bezelStyle = $.NSBezelStyleRecessed;
    btn.toolTip = tr('암호 보기 / 가리기');
    btn.tag = tag;
    btn.frame = $.NSMakeRect(labelWidth + inputWidth + 4, top, eyeWidth - 4, 24);
    parent.addSubview(btn);
    const p = { plain, secure, btn, shown: false };
    KS_SETUP_PAIRS[tag] = p;
    inputs[fd.key] = {
      focus: secure,
      get: () => (p.shown ? p.plain : p.secure).stringValue.js,
      set: (s) => {
        p.plain.stringValue = s;
        p.secure.stringValue = s;
      },
    };
  };
  // Bitwarden 칸 묶음: 링크 줄 아래 네 칸, 맨 아래 동기화 폴더 줄(연결된 경우만 보임)
  const bwView = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, baseHeight + row));
  const bwFields = [
    { key: 'server', label: tr('서버 주소') },
    { key: 'id', label: 'client_id' },
    { key: 'secret', label: 'client_secret', secure: true, hint: state.bitwarden.hasSecret ? tr('비워 두면 저장된 값 사용') : '' },
    { key: 'pw', label: tr('마스터 암호'), secure: true, hint: tr('저장하지 않음') },
  ];
  bwFields.forEach((fd, i) => addField(bwView, fd, row * (bwFields.length - i), i));
  // 동기화 폴더: [선택...] 으로 동기화할 Bitwarden 폴더 선택 창을 연다(고르면 바로 저장)
  const bwFoldersName = $.NSTextField.labelWithString(tr('동기화 폴더'));
  bwFoldersName.frame = $.NSMakeRect(0, 3, labelWidth - 8, 18);
  bwView.addSubview(bwFoldersName);
  labels.bwFolders = bwFoldersName;
  const bwFoldersButton = $.NSButton.buttonWithTitleTargetAction(tr('선택...'), KS_SETUP_CONTROLLER, 'bwFoldersPick:');
  bwFoldersButton.sizeToFit;
  bwFoldersButton.frame = $.NSMakeRect(labelWidth - 6, -2, Math.max(Number(bwFoldersButton.frame.size.width), 84), 28);
  bwView.addSubview(bwFoldersButton);
  bwFoldersName.hidden = !state.bitwarden.connected;
  bwFoldersButton.hidden = !state.bitwarden.connected;
  KS_SETUP_SERVER_INPUT = inputs.server.focus;
  const link = $.NSButton.buttonWithTitleTargetAction(tr('Bitwarden 웹 금고에서 API 키 보기 (설정 > 보안 > 키)'), KS_SETUP_CONTROLLER, 'openApiKeyPage:');
  link.bordered = false;
  link.contentTintColor = $.NSColor.linkColor;
  // 링크 글(영문은 더 김)이 잘리지 않게 글 폭만큼 넓히고, 창 폭을 넘으면 왼쪽으로 당긴다
  link.sizeToFit;
  const linkWidth = Math.min(width, Math.max(inputWidth, Math.ceil(Number(link.frame.size.width))));
  link.frame = $.NSMakeRect(Math.min(labelWidth - 4, width - linkWidth), row * (bwFields.length + 1) + 2, linkWidth, 20);
  bwView.addSubview(link);
  // 폴더 칸 묶음: Bitwarden 칸과 같은 줄 위치. 암호 확인 칸은 따로 묶어 숨긴다
  const fdView = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, baseHeight));
  addField(fdView, { key: 'path', label: tr('폴더') }, row * 3, 10, inputWidth + eyeWidth - pickWidth - 6);
  const pick = $.NSButton.buttonWithTitleTargetAction(tr('선택...'), KS_SETUP_CONTROLLER, 'chooseFolder:');
  pick.frame = $.NSMakeRect(width - pickWidth, row * 3 - 2, pickWidth, 28);
  fdView.addSubview(pick);
  addField(fdView, { key: 'name', label: tr('기기 이름') }, row * 2, 11);
  addField(fdView, { key: 'pass', label: tr('동기화 암호'), secure: true, hint: state.folder.connected ? tr('비워 두면 저장된 값 사용') : '' }, row, 12);
  const confirmRow = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, 24));
  addField(confirmRow, { key: 'confirm', label: tr('암호 확인'), secure: true }, 0, 13);
  fdView.addSubview(confirmRow);
  // 잠금 칸 묶음: 위에서부터 경고(Secure Enclave 없음 · 키 사용 불가, 있을 때만), 마지막 사용 후 · 최대 유지(일 · 시간 · 분 칸), 안내 줄
  const small = $.NSFont.systemFontOfSize($.NSFont.smallSystemFontSize);
  const wrapNote = (text, color) => {
    const n = $.NSTextField.wrappingLabelWithString(text);
    n.font = small;
    n.textColor = color;
    return n;
  };
  const noteHeight = (n) => Math.ceil(Number(n.cell.cellSizeForBounds($.NSMakeRect(0, 0, width, 10000)).height));
  const lockWarn = wrapNote(lockNoSe(), $.NSColor.systemRedColor);
  // 경고는 둘 가운데 긴 쪽 높이를 늘 잡아 둔다(창 크기가 바뀌지 않게)
  const warnHeight = Math.max(noteHeight(lockWarn), noteHeight(wrapNote(lockKeyLost(), $.NSColor.systemRedColor)));
  const lockNotes = [
    wrapNote(tr('합계 최대 30일'), $.NSColor.secondaryLabelColor),
    wrapNote(tr('잠금 사용을 켜면 비어 있는 시간 칸에 권장값(마지막 사용 후 15분, 최대 유지 4시간)을 채웁니다. [저장]을 눌러야 적용됩니다.'), $.NSColor.secondaryLabelColor),
    wrapNote(tr('잠금을 켜면 잠금 해제 때 Touch ID(또는 Apple Watch · 로그인 암호)로 승인합니다. 잠금을 해제한 동안은 승인 없이 값을 씁니다.'), $.NSColor.secondaryLabelColor),
    wrapNote(tr('요청하지 않은 잠금 해제 창은 취소하십시오.'), $.NSColor.secondaryLabelColor),
  ];
  // 폰 승인 상태 줄(등록 칸은 없음: 등록 안 됐으면 [저장]에 이어 등록 창이 뜬다)
  const phoneNote = wrapNote(phoneTabText(state.lock.phone), $.NSColor.labelColor);
  lockNotes.push(phoneNote);
  const lockHeight = row + warnHeight + 6 + row * 3 + 4 + lockNotes.reduce((h, n) => h + noteHeight(n) + 2, 0);
  const formHeight = Math.max(baseHeight + row, lockHeight);
  const lockView = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, formHeight));
  let lockTop = formHeight;
  // 맨 위 줄: 잠금 사용 토글. 켜면 시간 칸을 쓰고(비어 있으면 권장값을 채움), 끄고 [저장]하면 잠금 끄기(확인 창). 처음 상태는 지금 잠금을 쓰는지
  const useName = $.NSTextField.labelWithString(tr('잠금 사용'));
  useName.frame = $.NSMakeRect(0, lockTop - row + 3, labelWidth - 8, 18);
  lockView.addSubview(useName);
  labels.lockUse = useName;
  const useSwitch = $.NSSwitch.alloc.initWithFrame($.NSMakeRect(labelWidth, lockTop - row, 42, 24));
  useSwitch.target = KS_SETUP_CONTROLLER;
  useSwitch.action = 'lockUseChanged:';
  lockView.addSubview(useSwitch);
  lockTop -= row;
  lockWarn.frame = $.NSMakeRect(0, lockTop - warnHeight, width, warnHeight);
  lockView.addSubview(lockWarn);
  lockTop -= warnHeight + 6;
  // 시간 한 줄: 이름 칸 뒤에 일 · 시간 · 분 입력 칸과 단위
  const unitWidth = uiLang() === 'en' ? 62 : 40;
  const addTimeRow = (label, keys) => {
    const top = lockTop - row;
    const name = $.NSTextField.labelWithString(label);
    name.frame = $.NSMakeRect(0, top + 3, labelWidth - 8, 18);
    lockView.addSubview(name);
    labels[keys[0]] = name;
    [tr('일'), tr('시간'), tr('분')].forEach((unit, i) => {
      const x = labelWidth + i * (54 + 4 + unitWidth + 12);
      const f = $.NSTextField.alloc.initWithFrame($.NSMakeRect(x, top, 54, 24));
      oneLine(f);
      f.alignment = $.NSTextAlignmentRight;
      lockView.addSubview(f);
      inputs[keys[i]] = { focus: f, get: () => f.stringValue.js, set: (v) => { f.stringValue = v; } };
      const u = $.NSTextField.labelWithString(unit);
      u.frame = $.NSMakeRect(x + 58, top + 3, unitWidth, 18);
      lockView.addSubview(u);
    });
    lockTop -= row;
  };
  addTimeRow(tr('마지막 사용 후'), ['idleD', 'idleH', 'idleM']);
  addTimeRow(tr('최대 유지'), ['maxD', 'maxH', 'maxM']);
  // 잠금 제외: [선택...] 으로 고르는 창을 연다(잠겨 있어도 승인 없이 쓰는 항목, 값은 암호화하지 않음)
  const exName = $.NSTextField.labelWithString(tr('잠금 제외'));
  exName.frame = $.NSMakeRect(0, lockTop - row + 3, labelWidth - 8, 18);
  lockView.addSubview(exName);
  labels.lockExempt = exName;
  const exemptButton = $.NSButton.buttonWithTitleTargetAction(tr('선택...'), KS_SETUP_CONTROLLER, 'lockExemptPick:');
  exemptButton.sizeToFit;
  exemptButton.frame = $.NSMakeRect(labelWidth - 6, lockTop - row - 2, Math.max(Number(exemptButton.frame.size.width), 84), 28);
  lockView.addSubview(exemptButton);
  lockTop -= row;
  lockTop -= 4;
  lockNotes.forEach((n) => {
    const h = noteHeight(n);
    n.frame = $.NSMakeRect(0, lockTop - h, width, h);
    lockView.addSubview(n);
    lockTop -= h + 2;
  });
  // 칸 값
  Object.keys(state.bitwarden.values).forEach((k) => inputs[k].set(state.bitwarden.values[k]));
  Object.keys(state.folder.values).forEach((k) => inputs[k].set(state.folder.values[k]));
  Object.keys(state.lock.values).forEach((k) => inputs[k].set(state.lock.values[k]));
  // Tab 순서: 탭마다 칸끼리 돈다(숨은 칸은 건너뜀)
  const order = { bitwarden: ['server', 'id', 'secret', 'pw'], folder: ['path', 'name', 'pass', 'confirm'], lock: ['idleD', 'idleH', 'idleM', 'maxD', 'maxH', 'maxM'] };
  Object.keys(order).forEach((t) => order[t].forEach((k, i, a) => {
    inputs[k].focus.nextKeyView = inputs[a[(i + 1) % a.length]].focus;
  }));
  // 창: 아래에서부터 버튼 줄, 상태 줄, 칸, 실패 사유(있을 때만), 탭 전환
  const pad = 20;
  const buttonHeight = 32;
  const statusY = pad + buttonHeight + 12;
  const formY = statusY + 18 + 14;
  let top = formY + formHeight;
  let note = null;
  if (error.text) {
    // 실패 사유는 다른 코드가 한글로 낸 문장이라 창에 보일 때 줄마다 바꾼다(켜기 · 설정 변경의 실패 줄 등 여러 줄)
    note = $.NSTextField.wrappingLabelWithString(error.text.split('\n').map((l) => tr(l)).join('\n'));
    note.font = $.NSFont.systemFontOfSize($.NSFont.smallSystemFontSize);
    note.textColor = $.NSColor.systemRedColor;
    const noteHeight = Math.ceil(note.cell.cellSizeForBounds($.NSMakeRect(0, 0, width, 10000)).height);
    note.frame = $.NSMakeRect(pad, top + 10, width, noteHeight);
    top += 10 + noteHeight;
  }
  if (error.field && labels[error.field]) {
    labels[error.field].textColor = $.NSColor.systemRedColor;
  }
  const seg = $.NSSegmentedControl.segmentedControlWithLabelsTrackingModeTargetAction($(['Bitwarden', tr('폴더'), tr('잠금')]), $.NSSegmentSwitchTrackingSelectOne, KS_SETUP_CONTROLLER, 'tabChanged:');
  seg.setWidthForSegment(110, 0);
  seg.setWidthForSegment(110, 1);
  seg.setWidthForSegment(110, 2);
  seg.sizeToFit;
  const segWidth = Number(seg.frame.size.width);
  seg.frame = $.NSMakeRect(pad + Math.round((width - segWidth) / 2), top + 14, segWidth, Number(seg.frame.size.height));
  top += 14 + Number(seg.frame.size.height);
  const win = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, width + pad * 2, top + 16), $.NSWindowStyleMaskTitled, $.NSBackingStoreBuffered, false);
  win.title = tr('키링 동기화');
  // 칸 묶음은 모두 칸 영역 위쪽에 붙인다(잠금 묶음이 가장 높을 수 있음)
  [bwView, fdView, lockView].forEach((v) => {
    v.setFrameOrigin($.NSMakePoint(pad, formY + formHeight - Number(v.frame.size.height)));
    win.contentView.addSubview(v);
  });
  win.contentView.addSubview(seg);
  if (note) {
    win.contentView.addSubview(note);
  }
  const status = $.NSTextField.labelWithString('');
  status.font = $.NSFont.systemFontOfSize($.NSFont.smallSystemFontSize);
  status.textColor = $.NSColor.secondaryLabelColor;
  status.frame = $.NSMakeRect(pad, statusY, width, 18);
  win.contentView.addSubview(status);
  // 버튼마다 동작(창을 닫는 결과)을 따로 둔다. Return 은 저장, Esc 는 닫기
  const addButton = (title, action, key) => {
    const button = $.NSButton.buttonWithTitleTargetAction(title, KS_SETUP_CONTROLLER, action);
    button.keyEquivalent = key;
    button.sizeToFit;
    win.contentView.addSubview(button);
    return { button, width: Math.max(Number(button.frame.size.width), 84) };
  };
  const ok = addButton(tr('저장'), 'setupSave:', '\r');
  const cancel = addButton(tr('닫기'), 'setupCancel:', '\u001b');
  ok.button.frame = $.NSMakeRect(pad + width - ok.width, pad, ok.width, buttonHeight);
  cancel.button.frame = $.NSMakeRect(pad + width - ok.width - 8 - cancel.width, pad, cancel.width, buttonHeight);
  // 지금 탭의 연결을 끊는다(확인 창을 한 번 더 띄움). 잘못 누르지 않게 저장 버튼과 떨어진 왼쪽에 둔다
  const off = addButton(tr('해지'), 'setupDisconnect:', '');
  off.button.frame = $.NSMakeRect(pad, pad, off.width, buttonHeight);
  // 잠금 탭의 왼쪽 버튼(잠금을 쓸 때만): 키링 초기화(키를 잃은 경우). 잠금 끄기는 잠금 사용 토글을 끄고 [저장]
  const lockResetBtn = addButton(tr('키링 초기화'), 'setupReset:', '');
  lockResetBtn.button.frame = $.NSMakeRect(pad, pad, lockResetBtn.width, buttonHeight);
  KS_SYNC_UI = {
    win, seg, status, note, inputs, labels, confirmRow, lockWarn, phoneNote, okButton: ok.button, useSwitch, exemptButton,
    lockOn: state.lock.connected, lockBlocked: false, lockUse: false,
    // 잠금 제외로 고른 이름(선택 창에서 바꿈, [저장] 때 적용)
    exempt: (state.lock.exempt || []).slice(),
    groups: { bitwarden: bwView, folder: fdView, lock: lockView },
    statusText: { bitwarden: state.bitwarden.status, folder: state.folder.status, lock: state.lock.status },
    connected: { bitwarden: state.bitwarden.connected, folder: state.folder.connected, lock: state.lock.connected },
    order,
    errorTab: state.tab,
    errorField: error.field && labels[error.field] ? error.field : '',
    buttons: [['API 키 링크', link], ['동기화 폴더 선택...', bwFoldersButton], ['선택...', pick], ['잠금 제외 선택...', exemptButton], ['해지', off.button], ['키링 초기화', lockResetBtn.button], ['닫기', cancel.button], ['저장', ok.button]],
    tab: state.tab,
    confirmShown: false,
  };
  syncSetConfirm(Boolean(state.folder.confirm));
  lockSetUse(Boolean(state.lock.use), false);
  lockApplyCheck(state.lock.check);
  syncShowTab(state.tab);
  win.initialFirstResponder = inputs[syncFirstField(state.tab)].focus;
  let answer;
  if (KS_SETUP_SCRIPT) {
    answer = setupScriptStep();
  } else {
    win.center;
    app.activateIgnoringOtherApps(true);
    answer = Number(app.runModalForWindow(win));
    win.orderOut($());
  }
  const ui = KS_SYNC_UI;
  const value = (k, secure) => (secure ? inputs[k].get() : inputs[k].get().trim());
  const values = {
    bitwarden: { server: value('server'), id: value('id'), secret: value('secret', true), pw: value('pw', true) },
    folder: { path: value('path'), name: value('name'), pass: value('pass', true), confirm: ui.confirmShown ? value('confirm', true) : '' },
    lock: { idleD: value('idleD'), idleH: value('idleH'), idleM: value('idleM'), maxD: value('maxD'), maxH: value('maxH'), maxM: value('maxM') },
    lockUse: ui.lockUse,
    lockExempt: ui.exempt.slice(),
    confirmShown: ui.confirmShown,
  };
  const action = answer === KS_SETUP_OK ? 'save' : answer === KS_SETUP_DISCONNECT ? 'disconnect' : answer === KS_SETUP_RESET ? 'reset' : 'cancel';
  return { tab: ui.tab, action, values };
}

/** 탭 전환: 그 탭의 칸 묶음 · 상태 줄 · 해지 버튼(연결된 탭만) · 실패 사유(실패한 탭만)를 보이고 첫 칸에 커서를 둔다 */
function syncShowTab(tab) {
  const ui = KS_SYNC_UI;
  ui.tab = tab;
  ui.seg.selectedSegment = KS_SETUP_TABS.indexOf(tab);
  KS_SETUP_TABS.forEach((t) => {
    ui.groups[t].hidden = tab !== t;
  });
  ui.status.stringValue = ui.statusText[tab];
  // 해지는 Bitwarden · 폴더 탭, 키링 초기화는 잠금 탭(잠금을 쓸 때만). 잠금 끄기는 잠금 사용 토글
  const lockTab = tab === 'lock';
  ui.buttons.find((b) => b[0] === '해지')[1].hidden = lockTab || !ui.connected[tab];
  ui.buttons.find((b) => b[0] === '키링 초기화')[1].hidden = !(lockTab && ui.lockOn);
  ui.okButton.enabled = !(lockTab && ui.lockBlocked);
  if (ui.note) {
    ui.note.hidden = tab !== ui.errorTab;
  }
  ui.win.makeFirstResponder(ui.inputs[syncFirstField(tab)].focus);
}

/** 탭에서 커서를 둘 칸: 실패한 칸, 없으면 처음 빈 칸, 없으면 마지막 칸(암호) */
function syncFirstField(tab) {
  const ui = KS_SYNC_UI;
  const keys = ui.order[tab].filter((k) => k !== 'confirm' || ui.confirmShown);
  if (ui.errorField && keys.includes(ui.errorField)) {
    return ui.errorField;
  }
  return keys.find((k) => ui.inputs[k].get().length === 0) || keys[keys.length - 1];
}

const KS_SETUP_TABS = ['bitwarden', 'folder', 'lock'];
const lockNoSe = () => tr('이 Mac 은 Secure Enclave 가 없어 잠금을 사용할 수 없습니다.');
const lockKeyLost = () => tr('이 Mac 에서 잠금 키를 쓸 수 없습니다(다른 Mac 에서 옮겨 온 설정). [키링 초기화] 로 다시 설정하십시오.');

/**
 * keyring check 결과를 잠금 탭에 반영한다. 잠금을 쓰지 않는데 Secure Enclave 가 없으면 안내를 보이고 [저장]을 막는다.
 * 잠금을 쓰는데 키를 쓸 수 없으면(다른 Mac 에서 옮겨 온 설정 등) 초기화 안내를 보이고 [저장]을 막는다(설정 변경도 키가 필요)
 */
function lockApplyCheck(check) {
  const ui = KS_SYNC_UI;
  const text = ui.lockOn ? (check.keyUsable ? '' : lockKeyLost()) : check.se ? '' : lockNoSe();
  ui.lockBlocked = Boolean(text);
  ui.lockWarn.stringValue = text;
  ui.lockWarn.hidden = !text;
  ui.okButton.enabled = !(ui.tab === 'lock' && ui.lockBlocked);
  // Secure Enclave 가 없어 켤 수 없으면 토글도 막는다
  ui.useSwitch.enabled = !(ui.lockBlocked && !ui.lockOn);
}

const LOCK_TIME_KEYS = ['idleD', 'idleH', 'idleM', 'maxD', 'maxH', 'maxM'];

/**
 * 잠금 사용 토글을 반영한다. 끄면 시간 칸을 막고, 켜면 시간 칸을 쓴다.
 * fill 이면(사용자가 토글을 켬) 여섯 칸이 모두 비었을 때 권장값(마지막 사용 후 15분, 최대 유지 4시간)을 채운다. 저장은 [저장]에서
 */
function lockSetUse(on, fill) {
  const ui = KS_SYNC_UI;
  ui.lockUse = on;
  ui.useSwitch.state = on ? $.NSControlStateValueOn : $.NSControlStateValueOff;
  if (on && fill && LOCK_TIME_KEYS.every((k) => !ui.inputs[k].get().trim())) {
    ui.inputs.idleM.set('15');
    ui.inputs.maxH.set('4');
  }
  LOCK_TIME_KEYS.forEach((k) => {
    ui.inputs[k].focus.enabled = on;
  });
  ui.exemptButton.enabled = on;
}

/** 암호 확인 칸을 보이거나 숨긴다. 숨기면 값을 비운다 */
function syncSetConfirm(show) {
  const ui = KS_SYNC_UI;
  ui.confirmShown = show;
  ui.confirmRow.hidden = !show;
  if (!show) {
    ui.inputs.confirm.set('');
  }
}

/** 선택... 으로 고른 폴더를 폴더 칸에 넣고 암호 확인 칸이 필요한지 다시 판정한다 */
function syncPickFolder(dir) {
  KS_SYNC_UI.inputs.path.set(shown(dir));
  syncSetConfirm(folderNeedsConfirm(dir));
}

/** 시험용: 창 모습 한 줄(값은 폴더 · 기기 이름 칸만) */
function syncDescribe() {
  const ui = KS_SYNC_UI;
  const vis = (v) => !v.isHiddenOrHasHiddenAncestor;
  const keys = Object.keys(ui.labels).filter((k) => vis(ui.labels[k]));
  const lockTab = ui.tab === 'lock';
  const red = keys.filter((k) => ui.labels[k].textColor.isEqual($.NSColor.systemRedColor)).map((k) => ui.labels[k].stringValue.js);
  return [
    `제목=${ui.win.title.js}`,
    `탭=${ui.tab}`,
    `칸=${keys.map((k) => ui.labels[k].stringValue.js).join(',')}`,
    `버튼=${ui.buttons.filter((b) => vis(b[1])).map((b) => b[0]).join(',')}`,
    `상태=${ui.status.stringValue.js}`,
    `오류=${ui.note && vis(ui.note) ? ui.note.stringValue.js : '-'}`,
    `오류칸=${red.join(',') || '-'}`,
    `커서=${(ui.labels[syncFirstField(ui.tab)] || ui.labels[syncFirstField(ui.tab).slice(0, 4) + 'D']).stringValue.js}`,
    `폴더=${ui.inputs.path.get()}`,
    `기기=${ui.inputs.name.get()}`,
    `서버=${ui.inputs.server.get()}`,
    `client_id=${ui.inputs.id.get()}`,
  ].concat(lockTab ? [
    `잠금사용=${ui.lockUse ? '예' : '아니오'}`,
    `시간=${['idleD', 'idleH', 'idleM', 'maxD', 'maxH', 'maxM'].map((k) => ui.inputs[k].get()).join('/')}`,
    `제외=${ui.exempt.join(',') || '-'}${ui.exemptButton.enabled ? '' : '(막힘)'}`,
    `경고=${vis(ui.lockWarn) ? ui.lockWarn.stringValue.js : '-'}`,
    `폰=${ui.phoneNote.stringValue.js}`,
    `저장가능=${ui.okButton.enabled ? '예' : '아니오'}`,
  ] : []).join(' | ');
}

/**
 * 시험용(KS_SETUP_SCRIPT): 창을 띄우지 않고 단계 하나를 실행한다. 창 모습을 표준 오류에 "[창] 열림 ..." 으로 낸 뒤
 * 단계의 tab(탭 전환) · choose(선택... 으로 고른 폴더) · set(칸: 값)을 창 동작과 같은 함수로 적용하고 "[창] <action> ..." 으로 다시 낸다.
 * 단계: {tab?, choose?, set?, check?: {se, keyUsable}, lockKind?: 잠금 켜기의 시험 빌드 감싸기 종류, action: save | cancel | disconnect | reset, confirm?: 해지 · 끄기 · 초기화 확인, removeFile?: 체크 상자}
 * @return {number} 창을 닫는 결과(KS_SETUP_OK 등)
 */
function setupScriptStep() {
  const step = KS_SETUP_SCRIPT.shift();
  if (!step) {
    throw new KsError('시험 단계가 더 없습니다', 1);
  }
  KS_SETUP_STEP = step;
  warn(`[창] 열림 ${syncDescribe()}`);
  if (step.tab) {
    syncShowTab(step.tab);
  }
  if (step.choose) {
    syncPickFolder(step.choose);
  }
  // 시험용: keyring check 결과를 바꿔 반영(실제 Secure Enclave 가 없는 Mac 의 화면)
  if (step.check) {
    lockApplyCheck(Object.assign({ se: true, keyUsable: true }, step.check));
  }
  // 잠금 사용 토글을 누른 것과 같다(켜면 빈 시간 칸에 권장값)
  if (typeof step.lockUse === 'boolean') {
    lockSetUse(step.lockUse, true);
  }
  Object.keys(step.set || {}).forEach((k) => KS_SYNC_UI.inputs[k].set(step.set[k]));
  // 잠금 제외 선택 창: {filter?, toggle?: [이름], action?: 'ok' | 'cancel'}. 창을 띄우지 않고 같은 함수로 거르고 체크한다
  if (step.exemptPick) {
    const picked = askExempt(null, KS_SYNC_UI.exempt, step.exemptPick);
    if (picked) {
      KS_SYNC_UI.exempt = picked;
    }
  }
  warn(`[창] ${step.action} ${syncDescribe()}`);
  if (step.snapshot) {
    syncSnapshot(step.snapshot);
  }
  return { save: KS_SETUP_OK, disconnect: KS_SETUP_DISCONNECT, reset: KS_SETUP_RESET }[step.action] || KS_SETUP_CANCEL;
}

/** 시험용(단계의 snapshot): 창을 앞에 띄워 제목 막대를 포함한 창 그림을 밝은 모양 PNG 로 쓴다(화면이 잠겨 screencapture 를 쓸 수 없을 때 설명서 그림용) */
function syncSnapshot(path, w) {
  const win = w || KS_SYNC_UI.win;
  const app = $.NSApplication.sharedApplication;
  // 설명서의 다른 그림과 같은 밝은 모양
  win.appearance = $.NSAppearance.appearanceNamed($.NSAppearanceNameAqua);
  win.center;
  app.activateIgnoringOtherApps(true);
  win.makeKeyAndOrderFront($());
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.5));
  const view = win.contentView.superview;
  const rect = view.bounds;
  const rep = view.bitmapImageRepForCachingDisplayInRect(rect);
  view.cacheDisplayInRectToBitmapImageRep(rect, rep);
  const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
  if (!png.writeToFileAtomically(path, true)) {
    throw new KsError(`그림을 쓰지 못했습니다: ${path}`, 1);
  }
  win.orderOut($());
}

// 셋업 창의 버튼 동작(탭 · 눈 · 링크 · 폴더 선택 · 창 닫기). NSButton 의 대상은 Objective-C 객체여야 해서 클래스를 등록한다
// 아래 버튼 줄의 결과. 누르면 이 값으로 창이 닫힌다(askSync 의 runModalForWindow 반환값)
const KS_SETUP_CANCEL = 0;
const KS_SETUP_OK = 1;
const KS_SETUP_DISCONNECT = 2;
const KS_SETUP_RESET = 3;
let KS_SETUP_PAIRS = {};
let KS_SETUP_SERVER_INPUT = null;
let KS_SETUP_CONTROLLER = null;
// 지금 띄운 셋업 창의 칸 · 버튼(askSync 가 채움)
let KS_SYNC_UI = null;
// 시험용 단계 목록(KS_SETUP_SCRIPT)과 지금 단계
let KS_SETUP_SCRIPT = null;
let KS_SETUP_STEP = null;

/** 셋업 창 버튼 동작용 객체 */
function setupController() {
  if (KS_SETUP_CONTROLLER) {
    return KS_SETUP_CONTROLLER;
  }
  // 아래 버튼 줄의 동작: 정해진 결과로 셋업 창을 닫는다
  const endSetup = (code) => ({
    types: ['void', ['id']],
    implementation: () => {
      $.NSApplication.sharedApplication.stopModalWithCode(code);
    },
  });
  ObjC.registerSubclass({
    name: 'KSBwSetupController',
    methods: {
      'toggleSecret:': {
        types: ['void', ['id']],
        implementation: (sender) => {
          const p = KS_SETUP_PAIRS[Number(sender.tag)];
          if (!p) {
            return;
          }
          // 보이는 칸의 값을 다른 칸으로 옮기고 바꿔 보인다
          const from = p.shown ? p.plain : p.secure;
          const to = p.shown ? p.secure : p.plain;
          to.stringValue = from.stringValue;
          from.hidden = true;
          to.hidden = false;
          p.shown = !p.shown;
          const img = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(p.shown ? 'eye.slash' : 'eye', tr('암호 보기'));
          if (img && !img.isNil()) {
            p.btn.image = img;
          }
          to.window.makeFirstResponder(to);
        },
      },
      'openApiKeyPage:': {
        types: ['void', ['id']],
        implementation: () => {
          const server = KS_SETUP_SERVER_INPUT ? KS_SETUP_SERVER_INPUT.stringValue.js : '';
          $.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(apiKeyPage(server)));
        },
      },
      'tabChanged:': {
        types: ['void', ['id']],
        implementation: (sender) => {
          syncShowTab(KS_SETUP_TABS[Number(sender.selectedSegment)] || 'bitwarden');
        },
      },
      // 폴더 선택 창. 폴더 칸의 경로(없으면 홈 폴더)에서 시작한다
      'chooseFolder:': {
        types: ['void', ['id']],
        implementation: () => {
          const panel = $.NSOpenPanel.openPanel;
          panel.canChooseFiles = false;
          panel.canChooseDirectories = true;
          panel.canCreateDirectories = true;
          panel.allowsMultipleSelection = false;
          const cur = resolvePath(expandHome(KS_SYNC_UI.inputs.path.get().trim() || FOLDER_DEFAULT));
          panel.directoryURL = $.NSURL.fileURLWithPath(isDir(cur) ? cur : HOME);
          // NSModalResponseOK
          if (Number(panel.runModal) === 1) {
            syncPickFolder(panel.URL.path.js);
          }
        },
      },
      // 폰 승인 등록 창: 결과 확인 타이머 · 링크 복사 · [나중에]/[확인]
      'phoneTick:': {
        types: ['void', ['id']],
        implementation: () => {
          if (KS_PHONE_UI && phoneRegCheck() && KS_PHONE_UI.timer) {
            KS_PHONE_UI.timer.invalidate;
            KS_PHONE_UI.timer = null;
          }
        },
      },
      'phoneCopy:': {
        types: ['void', ['id']],
        implementation: () => {
          const pb = $.NSPasteboard.generalPasteboard;
          pb.clearContents;
          pb.setStringForType(KS_PHONE_UI.url, $.NSPasteboardTypeString);
          KS_PHONE_UI.copy.title = tr('복사함');
        },
      },
      'phoneLater:': {
        types: ['void', ['id']],
        implementation: () => {
          if (!KS_PHONE_UI.result) {
            phoneRegLater();
          }
          $.NSApplication.sharedApplication.stopModalWithCode(KS_PHONE_CLOSE);
        },
      },
      // Bitwarden 탭의 동기화 폴더 [선택...]: 폴더 선택 창(고르면 바로 저장), 결과는 상태 줄에
      'bwFoldersPick:': {
        types: ['void', ['id']],
        implementation: () => {
          KS_SYNC_UI.status.stringValue = tr(setupFoldersPick($.NSApplication.sharedApplication));
        },
      },
      // 잠금 제외 선택 창: 열기 · 찾기 칸 입력 · 체크
      'lockExemptPick:': {
        types: ['void', ['id']],
        implementation: () => {
          const picked = askExempt($.NSApplication.sharedApplication, KS_SYNC_UI.exempt, null);
          if (picked) {
            KS_SYNC_UI.exempt = picked;
          }
        },
      },
      'exemptFilter:': {
        types: ['void', ['id']],
        implementation: () => {
          exemptLayout();
        },
      },
      'exemptToggled:': {
        types: ['void', ['id']],
        implementation: () => {
          exemptCount();
        },
      },
      'lockUseChanged:': {
        types: ['void', ['id']],
        implementation: (sender) => {
          lockSetUse(Number(sender.state) === Number($.NSControlStateValueOn), true);
        },
      },
      'setupSave:': endSetup(KS_SETUP_OK),
      'setupCancel:': endSetup(KS_SETUP_CANCEL),
      'setupDisconnect:': endSetup(KS_SETUP_DISCONNECT),
      'setupReset:': endSetup(KS_SETUP_RESET),
    },
  });
  KS_SETUP_CONTROLLER = $.KSBwSetupController.alloc.init;
  return KS_SETUP_CONTROLLER;
}

// 지금 띄운 잠금 제외 선택 창(askExempt 가 채움)
let KS_EXEMPT_UI = null;
const EXEMPT_ROW = 22;
const EXEMPT_ROWS = 12;

/**
 * 잠금 제외 항목을 고르는 창. 찾기 칸 · 고정 높이 체크 목록(스크롤) · 선택 수 줄. 목록은 키체인 속성만 읽는다(값은 읽지 않음).
 * 고른 이름 가운데 키체인에 없는 이름도 "(없음)" 으로 보여 끌 수 있게 한다. 체크한 항목이 먼저, 그다음 이름순
 * @param {?Object} app NSApplication. script 가 있으면 쓰지 않음
 * @param {string[]} selected 지금 고른 이름
 * @param {?{filter?: string, toggle?: string[], action?: string}} script 시험용: 창을 띄우지 않고 찾기 · 체크를 적용한 뒤 창 모습을 표준 오류에 낸다
 * @return {?string[]} 고른 이름(이름순), 취소하면 null
 */
function askExempt(app, selected, script) {
  let rows = {};
  try {
    rows = kcRows();
  } catch (e) {
    rows = {};
  }
  const names = Object.keys(rows).concat(selected.filter((n) => !rows[n]));
  const on = (n) => selected.indexOf(n) >= 0;
  names.sort((a, b) => (on(a) === on(b) ? (a < b ? -1 : a > b ? 1 : 0) : on(a) ? -1 : 1));
  const width = 440;
  const listHeight = EXEMPT_ROW * EXEMPT_ROWS;
  const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, 24 + 6 + listHeight + 6 + 18));
  const search = $.NSSearchField.alloc.initWithFrame($.NSMakeRect(0, 6 + listHeight + 6 + 18, width, 24));
  search.placeholderString = tr('찾기 (이름 · 사용자 · 웹사이트)');
  search.target = KS_SETUP_CONTROLLER;
  search.action = 'exemptFilter:';
  view.addSubview(search);
  const scroll = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0, 18 + 6, width, listHeight));
  scroll.hasVerticalScroller = true;
  scroll.borderType = $.NSBezelBorder;
  const inner = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width - 20, listHeight));
  const small = $.NSFont.systemFontOfSize($.NSFont.smallSystemFontSize);
  const entries = names.map((n) => {
    const r = rows[n];
    const box = $.NSButton.checkboxWithTitleTargetAction(n, KS_SETUP_CONTROLLER, 'exemptToggled:');
    box.state = on(n) ? $.NSControlStateValueOn : $.NSControlStateValueOff;
    inner.addSubview(box);
    const subText = r ? [r.user, r.site].filter(Boolean).join(' · ') : tr('(없음)');
    const sub = $.NSTextField.labelWithString(subText);
    sub.font = small;
    sub.textColor = $.NSColor.secondaryLabelColor;
    sub.lineBreakMode = $.NSLineBreakByTruncatingTail;
    inner.addSubview(sub);
    return { name: n, box, sub, text: `${n} ${r ? `${r.user} ${r.site}` : ''}`.toLowerCase() };
  });
  scroll.documentView = inner;
  view.addSubview(scroll);
  const count = $.NSTextField.labelWithString('');
  count.font = small;
  count.textColor = $.NSColor.secondaryLabelColor;
  count.frame = $.NSMakeRect(0, 0, width, 16);
  view.addSubview(count);
  KS_EXEMPT_UI = { search, scroll, inner, entries, count, width, listHeight };
  exemptLayout();
  const picked = () => entries.filter((e) => Number(e.box.state) === Number($.NSControlStateValueOn)).map((e) => e.name).sort();
  if (script) {
    if (script.filter) {
      search.stringValue = script.filter;
      exemptLayout();
    }
    (script.toggle || []).forEach((n) => {
      const e = entries.find((x) => x.name === n);
      if (e && !e.box.isHidden) {
        e.box.state = Number(e.box.state) === Number($.NSControlStateValueOn) ? $.NSControlStateValueOff : $.NSControlStateValueOn;
      }
    });
    exemptCount();
    const shownNames = entries.filter((e) => !e.box.isHidden).map((e) => `${e.name}${Number(e.box.state) === Number($.NSControlStateValueOn) ? '+' : ''}(${e.sub.stringValue.js})`);
    warn(`[제외 창] 보임=${shownNames.join(',') || '-'} | ${count.stringValue.js} | 스크롤=${scroll.hasVerticalScroller ? '예' : '아니오'} 높이=${listHeight}`);
    return script.action === 'cancel' ? null : picked();
  }
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('잠금 제외 항목');
  alert.informativeText = tr('체크한 항목은 키링이 잠겨 있어도 Touch ID 없이 쓰이고(SSH · 배치 포함), 값은 암호화하지 않고 저장합니다. 사람이 없는 배치 작업에 쓰는 항목만 고르십시오. [저장]을 눌러야 적용됩니다.');
  alert.addButtonWithTitle(tr('확인'));
  alert.addButtonWithTitle(tr('취소'));
  alert.accessoryView = view;
  alert.window.initialFirstResponder = search;
  app.activateIgnoringOtherApps(true);
  const answer = Number(alert.runModal);
  KS_EXEMPT_UI = null;
  // NSAlertFirstButtonReturn
  return answer === 1000 ? picked() : null;
}

/** 잠금 제외 선택 창: 찾기 칸에 맞는 항목만 위에서부터 놓고(나머지는 숨김) 목록 높이를 맞춘다 */
function exemptLayout() {
  const ui = KS_EXEMPT_UI;
  if (!ui) {
    return;
  }
  const q = ui.search.stringValue.js.trim().toLowerCase();
  const shown = ui.entries.filter((e) => !q || e.text.indexOf(q) >= 0);
  const h = Math.max(ui.listHeight, shown.length * EXEMPT_ROW);
  ui.inner.setFrameSize($.NSMakeSize(ui.width - 20, h));
  ui.entries.forEach((e) => {
    const i = shown.indexOf(e);
    e.box.hidden = i < 0;
    e.sub.hidden = i < 0;
    if (i >= 0) {
      const y = h - (i + 1) * EXEMPT_ROW;
      e.box.frame = $.NSMakeRect(4, y + 2, 200, EXEMPT_ROW - 4);
      e.sub.frame = $.NSMakeRect(208, y + 4, ui.width - 20 - 212, EXEMPT_ROW - 6);
    }
  });
  ui.inner.scrollPoint($.NSMakePoint(0, h));
  exemptCount();
}

/** 잠금 제외 선택 창의 "N개 선택 · 전체 M개" 줄 */
function exemptCount() {
  const ui = KS_EXEMPT_UI;
  if (!ui) {
    return;
  }
  const n = ui.entries.filter((e) => Number(e.box.state) === Number($.NSControlStateValueOn)).length;
  ui.count.stringValue = ui.entries.length ? tr('{0}개 선택 · 전체 {1}개', n, ui.entries.length) : tr('항목이 없습니다');
}

/**
 * 동기화할 폴더를 고르는 창. keyring 폴더는 기본값(바꿀 수 없음). 나머지 폴더는 체크 상자로 고른다
 * @param {string[]} names keyring 을 뺀 금고의 폴더 이름
 * @param {string[]} selected 지금 고른 폴더
 * @return {?string[]} 고른 폴더, 취소하면 null
 */
function askFolders(app, primary, names, selected) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('동기화할 Bitwarden 폴더');
  alert.informativeText = tr('{0} 폴더는 기본값이며, 키링으로 저장 · 변경 · 삭제합니다.\n다른 폴더의 항목은 읽기와 with-keyring 에만 쓰고 바꾸지 않습니다. 이름은 대문자와 _ 로 바꿔 쓰고(예: github.com -> GITHUB_COM), 겹치면 keyring 폴더 · 위쪽 폴더가 우선이며 나머지는 _2, _3 을 붙입니다.', primary);
  alert.addButtonWithTitle(tr('저장'));
  alert.addButtonWithTitle(tr('취소'));
  const row = 24;
  const width = 420;
  const all = [primary].concat(names);
  const inner = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, row * all.length));
  const boxes = all.map((n, i) => {
    const b = $.NSButton.checkboxWithTitleTargetAction(n === primary ? tr('{0} (기본값)', n) : n, $(), null);
    b.frame = $.NSMakeRect(0, row * (all.length - 1 - i), width, row - 2);
    b.state = n === primary || selected.includes(n) ? $.NSControlStateValueOn : $.NSControlStateValueOff;
    if (n === primary) {
      b.enabled = false;
    }
    inner.addSubview(b);
    return b;
  });
  // 폴더가 많으면 스크롤
  const visible = Math.min(all.length, 12) * row;
  const scroll = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0, 0, width + 20, visible));
  scroll.hasVerticalScroller = all.length > 12;
  scroll.documentView = inner;
  inner.scrollPoint($.NSMakePoint(0, row * all.length));
  alert.accessoryView = scroll;
  app.activateIgnoringOtherApps(true);
  const answer = alert.runModal;
  if (Number(answer) !== Number($.NSAlertFirstButtonReturn)) {
    return null;
  }
  return names.filter((n, i) => Number(boxes[i + 1].state) === Number($.NSControlStateValueOn));
}

/** 셋업 창 Bitwarden 탭의 동기화 폴더 [선택...]: 폴더 선택 창을 띄우고 결과 한 줄(실패하면 사유)을 돌려준다 */
function setupFoldersPick(app) {
  try {
    return chooseFolders(app).split('\n')[0];
  } catch (e) {
    return `폴더 선택을 건너뛰었습니다 (${e.message})`;
  }
}

/**
 * 폴더 선택 창을 띄워 config.json 의 extraFolders 를 바꾸고 로컬 사본을 다시 받는다. 오프라인이면 설정만 바꾸고 다음 받기 때 반영
 * @return {string} 결과 줄
 */
function chooseFolders(app) {
  const conf = config();
  const u = urls(conf.server);
  const key = userKey();
  let vault;
  let offline = false;
  try {
    vault = fetchVault(conf, u);
  } catch (e) {
    if (!(e instanceof KsError) || e.code !== 2) {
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
  if (!names.length) {
    return `${conf.folder} 폴더 밖의 폴더가 없습니다.`;
  }
  const picked = askFolders(app, conf.folder, names, conf.extraFolders);
  if (!picked) {
    return '폴더 선택을 취소했습니다.';
  }
  updateConfig((c) => {
    c.bitwarden = Object.assign({}, c.bitwarden, { extraFolders: picked });
  });
  const next = config();
  saveVault(vault, key, next);
  const n = Object.keys(vaultItems(vault, key, next).items).length;
  return `동기화할 폴더: ${[conf.folder].concat(picked).join(', ')} (항목 ${n}개)${offline ? ' - 오프라인이라 저장된 사본 기준입니다. 다음 받기 때 반영됩니다.' : ''}`;
}

/**
 * 이 기기의 Bitwarden 연결을 끊는다: 키체인의 내부 항목(API 키 · 사용자 키 · 접근 토큰), 로컬 사본 · 색인, 설정의 bitwarden 부분을 지운다.
 * Bitwarden 금고의 항목은 그대로 둔다. 다시 쓰려면 셋업에서 연결한다
 * @return {string} 결과 줄
 */
function disconnect() {
  const removed = [API_ITEM, KEY_ITEM, TOKEN_ITEM].filter((n) => {
    let any = false;
    while (exec(sec(['delete-generic-password', '-s', PREFIX + n])).code === 0) {
      any = true;
    }
    kcDeleteParts(PREFIX + n);
    return any;
  });
  const fm = $.NSFileManager.defaultManager;
  [VAULT, INDEX, BASE].forEach((f) => fm.removeItemAtPathError(f, null));
  updateConfig((c) => {
    delete c.bitwarden;
  });
  return [`Bitwarden 연결을 해지했습니다. 지운 키체인 항목: ${removed.length ? removed.map((n) => PREFIX + n).join(', ') : '없음'}, 로컬 사본 · 색인 · 설정`,
    'Bitwarden 금고의 항목은 그대로입니다. API 키를 더 쓰지 않으려면 Bitwarden 웹 금고에서 API 키를 교체(Rotate)하십시오.'].join('\n');
}

/** 연결 해지 확인 창 */
function confirmDisconnect(app) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('Bitwarden 연결을 해지할까요?');
  alert.informativeText = tr('이 기기의 API 키 · 사용자 키 · 로컬 사본을 지웁니다. Bitwarden 금고의 항목은 그대로 남습니다.\n해지하면 다시 셋업할 때까지 키링으로 항목을 읽을 수 없습니다.');
  alert.addButtonWithTitle(tr('해지'));
  alert.addButtonWithTitle(tr('취소'));
  alert.alertStyle = $.NSAlertStyleWarning;
  if (KS_SETUP_SCRIPT) {
    warn(`[해지 확인] ${alert.messageText.js}`);
    return Boolean(KS_SETUP_STEP && KS_SETUP_STEP.confirm);
  }
  app.activateIgnoringOtherApps(true);
  return Number(alert.runModal) === Number($.NSAlertFirstButtonReturn);
}

/** 잠금 끄기 확인 창 */
function confirmLockOff(app) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('잠금을 끌까요?');
  alert.informativeText = tr('모든 항목을 평문으로 되돌리고 잠금을 끕니다. 항목과 동기화 연결은 그대로 둡니다. 폰 승인 등록은 지웁니다.');
  alert.addButtonWithTitle(tr('끄기'));
  alert.addButtonWithTitle(tr('취소'));
  alert.alertStyle = $.NSAlertStyleWarning;
  if (KS_SETUP_SCRIPT) {
    warn(`[끄기 확인] ${alert.messageText.js} | ${alert.informativeText.js}`);
    return Boolean(KS_SETUP_STEP && KS_SETUP_STEP.confirm);
  }
  app.activateIgnoringOtherApps(true);
  return Number(alert.runModal) === Number($.NSAlertFirstButtonReturn);
}

/** 키링 초기화 확인 창: 삭제 범위(암호화된 항목, Bitwarden · 폴더 연결 정보, 잠금 설정)와 되살릴 수 없음을 보인다 */
function confirmLockReset(app) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('키링을 초기화할까요?');
  alert.informativeText = [
    tr('이 Mac 의 암호화된 항목, Bitwarden · 폴더 연결 정보, 잠금 설정(폰 승인 등록 포함)을 모두 지우고 잠금을 끕니다.'),
    tr('동기화하지 않은 항목은 되살릴 수 없습니다.'),
    tr('초기화한 뒤 셋업에서 Bitwarden 이나 폴더를 다시 연결해 항목을 받으십시오.'),
    tr('서버 주소 · client_id · 폴더 경로는 남겨 두므로 비밀 값만 다시 입력합니다.'),
    tr('Touch ID 로 잠금을 풀 수 있으면 [잠금 사용] 을 끄고 [저장] 하십시오(데이터 유지).'),
  ].join('\n');
  alert.addButtonWithTitle(tr('초기화'));
  alert.addButtonWithTitle(tr('취소'));
  alert.alertStyle = $.NSAlertStyleCritical;
  if (KS_SETUP_SCRIPT) {
    warn(`[초기화 확인] ${alert.messageText.js} | ${alert.informativeText.js.replace(/\n/g, ' / ')}`);
    return Boolean(KS_SETUP_STEP && KS_SETUP_STEP.confirm);
  }
  app.activateIgnoringOtherApps(true);
  return Number(alert.runModal) === Number($.NSAlertFirstButtonReturn);
}

/**
 * 폴더 동기화 해지 확인 창. 체크 상자(기본 해제)로 폴더의 이 PC 파일도 지울지 고른다(folder-disconnect --remove-file)
 * @return {?{removeFile: boolean}} 취소하면 null
 */
function confirmFolderDisconnect(app) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('폴더 동기화를 해지할까요?');
  alert.informativeText = tr('이 PC 의 폴더 키 · 병합 기준 · 설정의 폴더 경로를 지웁니다. 키체인의 항목과 폴더 안의 다른 기기 파일은 그대로 남습니다.');
  alert.addButtonWithTitle(tr('해지'));
  alert.addButtonWithTitle(tr('취소'));
  alert.alertStyle = $.NSAlertStyleWarning;
  const box = $.NSButton.checkboxWithTitleTargetAction(tr('이 PC 파일도 폴더에서 지우기'), $(), null);
  box.state = $.NSControlStateValueOff;
  box.sizeToFit;
  alert.accessoryView = box;
  const checked = () => Number(box.state) === Number($.NSControlStateValueOn);
  if (KS_SETUP_SCRIPT) {
    warn(`[해지 확인] ${alert.messageText.js} | 체크 상자=${box.title.js} | 기본=${checked() ? '선택' : '해제'}`);
    const s = KS_SETUP_STEP || {};
    return s.confirm ? { removeFile: Boolean(s.removeFile) } : null;
  }
  app.activateIgnoringOtherApps(true);
  if (Number(alert.runModal) !== Number($.NSAlertFirstButtonReturn)) {
    return null;
  }
  return { removeFile: checked() };
}

// ---- 폰 승인 등록 창 ----
// 잠금 탭 [저장](폰 승인이 등록돼 있지 않을 때)과 phone-add 명령이 띄운다. 등록 요청은 keyring 이 이미 시작했다(phone.json waiting, phone-qr.png).
// 창은 phone.json 을 읽어 남은 시간을 보이고, 폰 응답으로 결과가 나오면 결과를 보인다. [나중에]는 요청을 취소한다(keyring phone-cancel)

const PHONE_STATE = `${CONF_DIR}/phone.json`;
const PHONE_QR = `${CONF_DIR}/phone-qr.png`;
// 창을 닫는 결과
const KS_PHONE_CLOSE = 20;
// 지금 띄운 등록 창(phoneRegWindow 가 채움)
let KS_PHONE_UI = null;

/** 잠금 탭의 폰 승인 상태 줄 */
function phoneTabText(cred) {
  return cred ? tr('폰 승인: 등록됨 (패스키 {0})', cred) : tr('폰 승인: 등록 안 됨 · 저장하면 등록 화면이 이어집니다');
}

/** 지금 phone.json 의 요청 id(없으면 빈 문자열) */
function phoneStateId() {
  const st = readJsonSafe(PHONE_STATE);
  return st && typeof st.id === 'string' ? st.id : '';
}

/** before 뒤에 새로 시작한 등록 요청이 기다리는 중이면 취소한다 */
function phoneCancelNew(before) {
  const st = readJsonSafe(PHONE_STATE);
  if (st && st.op === 'reg' && st.state === 'waiting' && st.id !== before) {
    exec([agentPath(), 'phone-cancel', st.id]);
  }
}

/**
 * 잠금 탭 [저장] 뒤: 저장이 등록 요청을 새로 시작했으면 등록 창을 띄우고 결과 줄을 덧붙인다
 * @param {string} line 저장 결과 줄
 * @param {string} before 저장 전 phone.json 요청 id
 */
function phoneAfterSave(app, line, before) {
  const st = readJsonSafe(PHONE_STATE);
  if (!st || st.op !== 'reg' || st.id === before) {
    return line;
  }
  if (st.state !== 'waiting') {
    // 등록 요청을 시작하지 못함(저장은 그대로)
    return `${line}\n${st.msg || '폰 승인 등록을 시작하지 못했습니다'}`;
  }
  const r = phoneRegWindow(app, line);
  return r.ok ? `${line}\n${r.msg}` : `${line}\n${r.msg} (나중에 등록: lock.sh phone add)`;
}

/** 남은 시간 문구 */
function phoneLeftText(left) {
  const s = Math.max(0, left);
  return s >= 60 ? tr('폰 응답 기다리는 중 ({0}분 {1}초 남음)', Math.floor(s / 60), s % 60) : tr('폰 응답 기다리는 중 ({0}초 남음)', s);
}

/**
 * 등록 창의 결과를 한 번 확인한다. 결과가 나왔으면 KS_PHONE_UI.result 를 채운다
 * @return {boolean} 결과가 나왔는지
 */
function phoneRegCheck() {
  const ui = KS_PHONE_UI;
  if (ui.result) {
    return true;
  }
  const st = readJsonSafe(PHONE_STATE);
  const now = Math.floor(Date.now() / 1000);
  if (!st || st.id !== ui.id) {
    // 다른 요청이 이 요청을 바꿨다
    ui.result = { ok: false, msg: '다른 폰 요청이 시작돼 이 등록을 멈췄습니다' };
  } else if (st.state === 'ok') {
    ui.result = { ok: true, msg: st.msg || '폰 승인을 등록했습니다' };
  } else if (st.state === 'fail') {
    ui.result = { ok: false, msg: st.msg || '폰 승인을 등록하지 못했습니다' };
  } else if (now > ui.exp + 15) {
    ui.result = { ok: false, msg: '폰 응답을 시간 안에 받지 못했습니다' };
  } else {
    ui.status.stringValue = phoneLeftText(ui.exp - now);
    return false;
  }
  phoneRegShowResult();
  return true;
}

/** 결과 화면: QR · 링크 · [링크 복사]를 숨기고 결과 줄과 [확인]을 보인다 */
function phoneRegShowResult() {
  const ui = KS_PHONE_UI;
  if (ui.timer) {
    ui.timer.invalidate;
    ui.timer = null;
  }
  [ui.qr, ui.link, ui.copy, ui.howto].forEach((v) => {
    if (v) {
      v.hidden = true;
    }
  });
  ui.status.stringValue = tr(ui.result.msg);
  ui.status.textColor = ui.result.ok ? $.NSColor.systemGreenColor : $.NSColor.secondaryLabelColor;
  ui.later.title = tr('확인');
  ui.later.keyEquivalent = '\r';
}

/** [나중에]: 기다리는 중이면 요청을 취소한다(그 사이 등록이 끝났으면 그 결과) */
function phoneRegLater() {
  const ui = KS_PHONE_UI;
  if (ui.result) {
    return;
  }
  exec([agentPath(), 'phone-cancel', ui.id]);
  if (!phoneRegCheck()) {
    ui.result = { ok: false, msg: '폰 승인을 등록하지 않았습니다' };
  }
}

/** 시험용: 등록 창 모습 한 줄 */
function phoneRegDescribe() {
  const ui = KS_PHONE_UI;
  const vis = (v) => Boolean(v) && !v.isHiddenOrHasHiddenAncestor;
  return [
    `제목=${ui.win.title.js}`,
    `머리=${ui.head ? ui.head.stringValue.js : '-'}`,
    `QR=${vis(ui.qr) ? '있음' : '없음'}`,
    `링크=${vis(ui.link) ? ui.link.stringValue.js : '-'}`,
    `상태=${ui.status.stringValue.js}`,
    `버튼=${[ui.copy, ui.later].filter(vis).map((b) => b.title.js).join(',')}`,
  ].join(' | ');
}

/**
 * 폰 승인 등록 창. phone.json 의 기다리는 등록 요청(링크 · 만료)과 phone-qr.png 를 보인다. 결과가 나오거나 [나중에]를 누를 때까지 연다
 * 시험(KS_SETUP_SCRIPT): 창을 띄우지 않는다. 다음 단계에 phone 이 있으면 꺼내 wait(결과를 기다림) · later([나중에]), 없으면 later. snapshot 이 있으면 처음 모습을 PNG 로
 * @param {string} headline 창 위쪽 줄(저장 결과). 없으면 빈 문자열
 * @return {{ok: boolean, msg: string}}
 */
function phoneRegWindow(app, headline) {
  setupController();
  const st = readJsonSafe(PHONE_STATE) || {};
  const width = 420;
  const pad = 20;
  const small = $.NSFont.systemFontOfSize($.NSFont.smallSystemFontSize);
  const wrap = (text, font, color) => {
    const n = $.NSTextField.wrappingLabelWithString(text);
    n.font = font;
    n.textColor = color;
    n.selectable = true;
    return n;
  };
  const height = (n) => Math.ceil(Number(n.cell.cellSizeForBounds($.NSMakeRect(0, 0, width, 10000)).height));
  const head = headline ? wrap(headline.split('\n').map((l) => tr(l)).join('\n'), $.NSFont.boldSystemFontOfSize($.NSFont.systemFontSize), $.NSColor.labelColor) : null;
  const why = wrap(tr('폰 승인을 등록하면 Mac 앞에 없을 때도 폰 지문으로 키링을 열 수 있습니다. 원하지 않으면 [나중에] 를 누르십시오.'), small, $.NSColor.secondaryLabelColor);
  const howto = wrap(tr('폰 카메라로 QR 을 찍거나 링크를 폰에서 여십시오. 패스키를 고르거나 만든 뒤 지문으로 승인하면 등록됩니다.'), small, $.NSColor.labelColor);
  const link = wrap(String(st.url || ''), $.NSFont.monospacedSystemFontOfSizeWeight(10, $.NSFontWeightRegular), $.NSColor.secondaryLabelColor);
  const qrSize = 220;
  const img = $.NSImage.alloc.initWithContentsOfFile(PHONE_QR);
  const qr = img.isNil() ? null : $.NSImageView.imageViewWithImage(img);
  const status = $.NSTextField.labelWithString(phoneLeftText(Number(st.exp || 0) - Math.floor(Date.now() / 1000)));
  status.font = small;
  status.textColor = $.NSColor.secondaryLabelColor;
  const buttonHeight = 32;
  // 아래에서부터: 버튼 줄, 상태 줄, 링크, QR, 안내, 설명, 머리 줄
  let y = pad + buttonHeight + 12;
  const place = [];
  const put = (v, h, x, w) => {
    if (v) {
      place.push([v, x === undefined ? pad : x, y, w || width, h]);
      y += h + 10;
    }
  };
  put(status, 18);
  put(link, height(link));
  if (qr) {
    qr.imageScaling = $.NSImageScaleProportionallyUpOrDown;
    put(qr, qrSize, pad + Math.round((width - qrSize) / 2), qrSize);
  }
  put(howto, height(howto));
  put(why, height(why));
  if (head) {
    put(head, height(head));
  }
  const win = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, width + pad * 2, y + 6), $.NSWindowStyleMaskTitled, $.NSBackingStoreBuffered, false);
  win.title = tr('폰 승인 등록');
  place.forEach(([v, x, vy, w, h]) => {
    v.frame = $.NSMakeRect(x, vy, w, h);
    win.contentView.addSubview(v);
  });
  const button = (title, action, key) => {
    const b = $.NSButton.buttonWithTitleTargetAction(title, KS_SETUP_CONTROLLER, action);
    b.keyEquivalent = key;
    b.sizeToFit;
    win.contentView.addSubview(b);
    return { b, w: Math.max(Number(b.frame.size.width), 84) };
  };
  const later = button(tr('나중에'), 'phoneLater:', '\u001b');
  later.b.frame = $.NSMakeRect(pad + width - later.w, pad, later.w, buttonHeight);
  const copy = button(tr('링크 복사'), 'phoneCopy:', '');
  copy.b.frame = $.NSMakeRect(pad, pad, copy.w, buttonHeight);
  KS_PHONE_UI = { win, head, howto, qr, link, status, copy: copy.b, later: later.b, id: String(st.id || ''), exp: Number(st.exp || 0), url: String(st.url || ''), result: null, timer: null };
  if (KS_SETUP_SCRIPT) {
    const step = KS_SETUP_SCRIPT.length && KS_SETUP_SCRIPT[0].phone ? KS_SETUP_SCRIPT.shift() : { phone: 'later' };
    warn(`[창] 폰 등록 열림 ${phoneRegDescribe()}`);
    if (step.snapshot) {
      syncSnapshot(step.snapshot, win);
    }
    if (step.phone === 'wait') {
      while (!phoneRegCheck()) {
        delay(0.2);
      }
    } else {
      phoneRegLater();
      phoneRegShowResult();
    }
    warn(`[창] 폰 등록 ${step.phone} ${phoneRegDescribe()}`);
    return KS_PHONE_UI.result;
  }
  // 0.5초마다 결과를 확인한다(창이 모달인 동안에도 도는 타이머)
  const timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.5, KS_SETUP_CONTROLLER, 'phoneTick:', $(), true);
  $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSModalPanelRunLoopMode);
  KS_PHONE_UI.timer = timer;
  win.center;
  app.activateIgnoringOtherApps(true);
  app.runModalForWindow(win);
  win.orderOut($());
  if (KS_PHONE_UI.timer) {
    KS_PHONE_UI.timer.invalidate;
  }
  return KS_PHONE_UI.result || { ok: false, msg: '폰 승인을 등록하지 않았습니다' };
}

/** 폰 승인 재등록 확인 창 */
function confirmPhoneReplace(app, cred) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('폰 승인이 이미 등록돼 있습니다 (패스키 {0})', cred);
  alert.informativeText = tr('다시 등록하면 예전 등록은 지워집니다. 새 등록을 끝내지 않으면 예전 등록을 그대로 씁니다.');
  alert.addButtonWithTitle(tr('다시 등록'));
  alert.addButtonWithTitle(tr('취소'));
  if (KS_SETUP_SCRIPT) {
    const step = KS_SETUP_SCRIPT.length && 'replace' in KS_SETUP_SCRIPT[0] ? KS_SETUP_SCRIPT.shift() : { replace: false };
    warn(`[재등록 확인] ${alert.messageText.js} | ${alert.informativeText.js}`);
    return Boolean(step.replace);
  }
  app.activateIgnoringOtherApps(true);
  return Number(alert.runModal) === Number($.NSAlertFirstButtonReturn);
}

/**
 * phone-add [--page URL] (lock.sh phone add): keyring phone-add(Touch ID 로 마스터 키를 열고 등록 요청 시작) 뒤 등록 창을 띄워 결과를 기다린다.
 * 이미 등록돼 있으면 재등록 확인 창 뒤 --replace. 등록하면 0, [나중에] · 거부 · 시간 초과 6, 화면 없는 세션 · 그 밖의 실패는 keyring 의 종료 코드
 */
function cmdPhoneAdd(args) {
  // 잠금을 쓰지 않으면 keyring phone-add 가 임시 잠금용으로 등록한다(Touch ID 승인 뒤, 등록은 설정 폴더 phone-hold.json)
  ObjC.import('Cocoa');
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  setupController();
  if (env('KS_SETUP_SCRIPT')) {
    KS_SETUP_SCRIPT = JSON.parse(readText(env('KS_SETUP_SCRIPT')));
  }
  const run = (extra) => exec([agentPath(), 'phone-add'].concat(extra, args));
  let r = run([]);
  if (r.code === 3) {
    // 이미 등록됨(화면 있는 세션 확인 뒤). Touch ID 전에 다시 등록할지 묻는다
    const m = /패스키 ([A-Za-z0-9_-]+)/.exec(r.err);
    if (!confirmPhoneReplace(app, m ? m[1] : '')) {
      throw new KsError('취소했습니다. 예전 폰 승인 등록을 그대로 씁니다', 6);
    }
    r = run(['--replace']);
  }
  if (r.code !== 0) {
    throw new KsError(r.err.trim() || `폰 승인 등록을 시작하지 못했습니다 (keyring 종료 코드 ${r.code})`, r.code);
  }
  const res = phoneRegWindow(app, '');
  if (!res.ok) {
    throw new KsError(res.msg, 6);
  }
  return res.msg;
}

/** folders 명령: 폴더 선택 창 */
function cmdFolders() {
  ObjC.import('Cocoa');
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  return chooseFolders(app);
}

/** osascript 창에는 메뉴 막대가 없어 편집 메뉴를 붙여야 단축키 붙여넣기가 된다(prompt.js 와 같음) */
function installEditMenu(app) {
  const mainMenu = $.NSMenu.alloc.init;
  const editItem = $.NSMenuItem.alloc.init;
  const editMenu = $.NSMenu.alloc.initWithTitle(tr('편집'));
  [[tr('실행 취소'), 'undo:', 'z'], [tr('잘라내기'), 'cut:', 'x'], [tr('복사'), 'copy:', 'c'], [tr('붙여넣기'), 'paste:', 'v'], [tr('모두 선택'), 'selectAll:', 'a']]
    .forEach(([title, action, key]) => editMenu.addItemWithTitleActionKeyEquivalent(title, action, key));
  editItem.submenu = editMenu;
  mainMenu.addItem(editItem);
  app.mainMenu = mainMenu;
}

// ---- 키링 삭제 준비(uninstall) ----

// 동기화 · 설정을 지울 때 지우는 설정 폴더의 이름. 모르는 파일과 2.x 가 남긴 파일(sync-repo 등)은 지우지 않고 알린다
const UNINSTALL_FILES = ['config.json', 'bitwarden', 'folder', 'orig.json', 'last-sync.log', 'last-sync.started', 'pull.out', 'pull.out.done',
  'phone.json', 'phone-qr.png', 'phone-hold.json', 'agent.sock', 'agent-exit.json', 'unlock.lock'];

/**
 * 삭제 준비 확인 창. 할 일을 보이고, 체크 상자(기본 해제)로 동기화 연결 정보와 설정도 지울지 고른다.
 * 시험용 KS_UNINSTALL_ANSWER(ok | settings | cancel)는 KS_KEYCHAIN · KS_CONF_DIR 를 모두 준 격리 환경에서만 따른다
 * @return {?{settings: boolean}} 취소하면 null
 */
function confirmUninstall() {
  ObjC.import('Cocoa');
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('키링을 삭제할 준비를 할까요?');
  alert.informativeText = [
    tr('잠금을 끄고 모든 항목을 암호화하지 않은 값으로 되돌립니다. git 연결을 해지하고 상주 프로그램을 끝냅니다.'),
    tr('저장한 항목은 이 Mac 의 키체인에 그대로 남고, 다시 설치하면 이어서 쓸 수 있습니다.'),
    tr('다른 에이전트에도 키링을 설치해 쓰고 있으면 그쪽의 잠금과 git 연결도 함께 풀립니다.'),
  ].join('\n');
  alert.addButtonWithTitle(tr('진행'));
  alert.addButtonWithTitle(tr('취소'));
  alert.alertStyle = $.NSAlertStyleWarning;
  const box = $.NSButton.checkboxWithTitleTargetAction(tr('동기화 연결 정보와 설정도 지우기'), $(), null);
  box.state = $.NSControlStateValueOff;
  box.sizeToFit;
  alert.accessoryView = box;
  const checked = () => Number(box.state) === Number($.NSControlStateValueOn);
  const answer = KEYCHAIN && env('KS_CONF_DIR') ? env('KS_UNINSTALL_ANSWER') : null;
  if (answer) {
    warn(`[삭제 준비 확인] ${alert.messageText.js} | ${alert.informativeText.js.replace(/\n/g, ' / ')} | 체크 상자=${box.title.js} | 기본=${checked() ? '선택' : '해제'}`);
    return answer === 'ok' || answer === 'settings' ? { settings: answer === 'settings' } : null;
  }
  app.activateIgnoringOtherApps(true);
  return Number(alert.runModal) === Number($.NSAlertFirstButtonReturn) ? { settings: checked() } : null;
}

/** 이 스킬을 지우는 방법 한 줄(설치 위치로 구분) */
function uninstallHow() {
  const skill = agentPath().replace(/\/scripts\/mac\/AgentKeyring\.app\/.*$/, '');
  const m = /\/\.claude\/plugins\/cache\/([^/]+)\/agent-keyring\//.exec(skill);
  return m ? `claude plugin uninstall agent-keyring@${m[1]}` : `설치한 도구에서 플러그인을 삭제하거나 스킬 폴더를 지웁니다: ${skill}`;
}

/** 동기화 연결 정보 · 설정 · 캐시를 지운다. git 연결 파일은 git.sh 가 맡는다. 결과 줄 */
function removeSettings() {
  const res = withSyncLock(60, () => {
    disconnect();
    folderDisconnect(false);
    UNINSTALL_FILES.forEach((f) => removePath(`${CONF_DIR}/${f}`));
  });
  if (!res) {
    throw syncBusy();
  }
  const cache = `${env('XDG_CACHE_HOME') || env('HOME') + '/.cache'}/agent-keyring`;
  ['seen-version', 'last-check', 'latest-CHANGELOG.md', 'notified'].forEach((f) => removePath(`${cache}/${f}`));
  // 빈 폴더만 지운다
  [CONF_DIR, cache].forEach((d) => exec(['/bin/rmdir', d]));
  const lines = ['동기화 연결 정보와 설정을 지웠습니다(Bitwarden 금고와 동기화 폴더의 파일은 그대로)'];
  const items = [API_ITEM, KEY_ITEM, TOKEN_ITEM, FOLDER_KEY_ITEM].filter(kcExists);
  if (items.length) {
    lines.push(`실패: 연결 정보를 지우지 못했습니다: ${items.map((n) => PREFIX + n).join(', ')}`);
  }
  const left = $.NSFileManager.defaultManager.contentsOfDirectoryAtPathError(CONF_DIR, null);
  const names = left.isNil() ? [] : ObjC.deepUnwrap(left);
  if (names.length) {
    lines.push(`설정 폴더에 남긴 파일: ${names.sort().join(', ')} (${CONF_DIR})`);
  }
  return lines;
}

/**
 * uninstall: 플러그인을 지우기 전 정리. 확인 창 -> 잠금 끄기(잠겨 있으면 Touch ID) -> 암호문이 남지 않았는지 확인 -> git 연결 해지 -> 상주 프로그램 종료 -> (고르면) 동기화 · 설정 삭제.
 * 값을 하나라도 되돌리지 못하면 그 자리에서 멈추고 플러그인을 지우지 말라고 알린다. keyring/ 항목은 지우지 않는다
 * @return {string} 결과 줄
 */
function cmdUninstall() {
  if (env('SSH_CONNECTION') || env('SSH_TTY')) {
    throw new KsError('SSH 접속에서는 확인 창을 띄울 수 없습니다. 이 Mac 앞에서 실행하십시오. 정리가 끝나기 전에는 플러그인을 삭제하지 마십시오', 1);
  }
  const c = confirmUninstall();
  if (!c) {
    throw new KsError('취소했습니다. 바꾼 것이 없습니다. 정리하지 않고 플러그인을 삭제하면 암호화된 항목을 읽을 수 없습니다', 1);
  }
  const lines = [];
  try {
    if (kcExists(LOCK_ITEM)) {
      lines.push(lockDisable());
    } else {
      // 임시 잠금(사용 차단)이 걸려 있으면 Touch ID 로 푼다
      holdGuard();
      lines.push('잠금을 쓰지 않습니다');
    }
    const sealed = lockTargets().list.filter((x) => isSealed(x.pw)).map((x) => x.name);
    if (sealed.length) {
      throw new KsError(`암호화된 채 남은 항목이 있습니다: ${sealed.join(', ')}`, 1);
    }
  } catch (e) {
    throw new KsError(`${e.message}\n정리를 멈췄습니다. 암호화된 항목이 남아 있을 수 있으니 플러그인을 삭제하지 마십시오`, e.code || 1);
  }
  const git = exec(['/bin/sh', `${selfDir()}/git.sh`, 'disconnect', '--all']);
  lines.push((git.out + git.err).trim() || 'git 연결 없음');
  try {
    agent(['quit'], undefined, true);
  } catch (e) {
    // 상주 프로그램이 없거나 이미 끝났다
  }
  if (c.settings) {
    lines.push.apply(lines, removeSettings());
  } else {
    lines.push(`동기화 연결 정보와 설정은 남겼습니다: ${CONF_DIR}`);
  }
  lines.push('저장한 항목은 키체인에 암호화하지 않은 값으로 남아 있습니다. 다시 설치하면 그대로 쓸 수 있습니다');
  if (lines.join('\n').indexOf('실패:') >= 0) {
    throw new KsError(lines.concat('위의 실패한 줄을 확인한 뒤 다시 실행하십시오').join('\n'), 1);
  }
  lines.push(`정리를 마쳤습니다. 이제 삭제할 수 있습니다: ${uninstallHow()}`);
  return lines.join('\n');
}

/**
 * @param {string[]} argv
 * @return {string|number} 출력할 문자열, 또는 with 의 종료 코드
 */
function main(argv) {
  const cmd = argv[0];
  const rest = argv.slice(1);
  if (cmd === 'lock-enable') {
    return lockEnable();
  }
  if (cmd === 'lock-disable') {
    return lockDisable();
  }
  if (cmd === 'lock-settings') {
    return lockSettings();
  }
  if (cmd === 'lock-reseal') {
    return lockReseal();
  }
  if (cmd === 'lock-status') {
    return lockStatus();
  }
  if (cmd === 'lock-phone-save') {
    return lockPhoneSave();
  }
  if (cmd === 'phone-add' && (!rest.length || (rest.length === 2 && rest[0] === '--page'))) {
    return cmdPhoneAdd(rest);
  }
  if (cmd === 'unlock') {
    return cmdUnlock();
  }
  if (cmd === 'pull') {
    return cmdPull();
  }
  if (cmd === 'status') {
    return cmdStatus();
  }
  if (cmd === 'setup') {
    return cmdSetup();
  }
  if (cmd === 'folders') {
    return cmdFolders();
  }
  if (cmd === 'sync') {
    return cmdSync();
  }
  if (cmd === 'disconnect') {
    return disconnect();
  }
  if (cmd === 'uninstall' && !rest.length) {
    return cmdUninstall();
  }
  if (cmd === 'folder-connect' && !rest.length) {
    return cmdFolderConnect();
  }
  if (cmd === 'folder-disconnect' && (!rest.length || (rest.length === 1 && rest[0] === '--remove-file'))) {
    return folderDisconnect(rest[0] === '--remove-file').join('\n');
  }
  if (cmd === 'folder-status' && !rest.length) {
    return folderStatus().join('\n');
  }
  if (cmd === 'folder-status' && rest.length === 1 && rest[0] === '--fresh') {
    try {
      return freshFiles() ? 0 : 1;
    } catch (e) {
      return 1;
    }
  }
  if (cmd === 'folder-vectors' && rest.length === 1) {
    return cmdFolderVectors(rest[0]);
  }
  throw new KsError('사용: bw.js setup | folders | disconnect | unlock | sync | pull | status | lock-enable | lock-disable | lock-settings | lock-reseal | lock-status | lock-phone-save | phone-add [--page URL] | folder-connect | folder-disconnect [--remove-file] | folder-status [--fresh] | uninstall', 2);
}

/**
 * osascript 진입점. 문자열은 출력하고, with 는 명령의 종료 코드로 끝낸다
 * @param {string[]} argv
 */
function run(argv) {
  let res;
  try {
    res = main(argv);
  } catch (e) {
    if (e instanceof KsError) {
      if (e.message) {
        warn(e.message);
      }
      $.exit(e.code);
    }
    warn(`오류: ${e.message}`);
    $.exit(1);
  }
  if (typeof res === 'number') {
    $.exit(res);
  }
  if (res) {
    $.NSFileHandle.fileHandleWithStandardOutput.writeData(utf8(res + '\n'));
  }
  $.exit(0);
}
