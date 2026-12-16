// agent-keyring 의 Bitwarden 동기화 (macOS). 키체인 keyring/ 항목(작업 저장소)과 Bitwarden 금고를 양방향으로 맞춘다.
// macOS 기본 JXA 와 CommonCrypto · URLSession 만 쓴다(노드 · bw CLI 불필요). Argon2id 는 macOS 의 jsc 로 argon2.js 를 실행한다.
// 금고의 keyring 폴더는 양방향, 셋업에서 고른 다른 폴더는 Bitwarden -> 키체인 읽기 전용 사본이다.
// 키체인에는 항목(keyring/NAME)과 내부 항목만 둔다: 개인 API 키(keyring/KS_BW_API, 계정 = client_id, 암호 = client_secret),
// 복호화한 사용자 키(keyring/KS_BW_KEY), 만료 전 접근 토큰(keyring/KS_BW_TOKEN). 마스터 암호는 저장하지 않는다.
// 설정 폴더의 bitwarden/ 에는 받은 금고 사본(vault.json, 암호문 그대로)과 동기화 기준(base.json, 항목 ID · 수정 시각 · 값 해시)을 둔다.
// 사용:
//   osascript -l JavaScript bw.js setup           셋업 창(서버 주소 · API 키 · 마스터 암호)으로 잠금을 풀고, 이어서 동기화할 폴더를 고른다
//   osascript -l JavaScript bw.js folders         동기화할 폴더 선택 창. keyring 폴더는 늘 포함, 다른 폴더는 읽기 전용(config.json 의 extraFolders)
//   osascript -l JavaScript bw.js disconnect      Bitwarden 연결 해지: 내부 항목 · 금고 사본 · 기준 · 설정을 지운다(키체인 항목 · Bitwarden 금고는 그대로)
//   osascript -l JavaScript bw.js unlock          표준 입력의 마스터 암호로 사용자 키를 풀어 키체인에 둔다(셋업을 마친 뒤 · 시험용)
//   osascript -l JavaScript bw.js sync            키체인과 Bitwarden 을 3방향 병합으로 맞춘다(sync.sh 가 부른다). 오프라인이면 종료 코드 2
//   osascript -l JavaScript bw.js pull            금고 사본만 받는다(동기화하지 않음)
//   osascript -l JavaScript bw.js status          서버 · 계정 · 잠금 해제 여부 · 동기화한 항목 수 · 마지막으로 받은 시각
// 종료 코드: 0 성공, 1 실패, 2 네트워크(오프라인), 4 잠금 해제 필요, 5 마스터 암호 틀림
// 시험용 환경 변수: KS_CONF_DIR(설정 폴더), KS_KEYCHAIN(키체인 파일), KS_BW_CACERT(자체 서명 서버의 인증서)
ObjC.import('Foundation');
ObjC.import('stdlib');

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

// Bitwarden v2 암호화(형식 7, COSE) 처리기. cose.js 를 처음 쓸 때 불러온다
let COSE = null;

/** cose.js 에 macOS CommonCrypto 기본 연산(AES-ECB 한 블록, AES-GCM)을 넣어 만든다 */
function cose() {
  if (COSE) {
    return COSE;
  }
  ObjC.bindFunction('CCCryptorGCMOneshotEncrypt', ['int', ['unsigned int', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'void *', 'unsigned long']]);
  ObjC.bindFunction('CCCryptorGCMOneshotDecrypt', ['int', ['unsigned int', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'unsigned long', 'void *', 'void *', 'unsigned long']]);
  const prim = {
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
    random: (n) => toU8(random(n)),
  };
  const src = $.NSString.stringWithContentsOfFileEncodingError(`${selfDir()}/cose.js`, $.NSUTF8StringEncoding, null);
  if (src.isNil()) {
    throw new KsError('cose.js 를 찾지 못했습니다', 1);
  }
  const lib = (0, eval)(`(function () {${src.js}\nreturn { createCose: createCose };\n})()`);
  COSE = lib.createCose(prim);
  return COSE;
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
 * 키체인 keyring/NAME 항목의 계정과 암호. 없으면 null
 * @param {string} name
 * @return {?{user: string, pw: string}}
 */
function kcRead(name) {
  const r = exec(sec(['find-generic-password', '-s', PREFIX + name, '-g']));
  if (r.code !== 0) {
    return null;
  }
  // -g 는 암호를 표준 오류로, 속성을 표준 출력으로 낸다. KS_ 항목 값은 ASCII(base64 · client_secret)라 평문 형식만 받는다
  const pw = /^password: "(.*)"$/m.exec(r.err);
  const acct = /"acct"<blob>="(.*)"/.exec(r.out);
  if (!pw) {
    throw new KsError(`키체인 값을 읽지 못했습니다: ${PREFIX}${name}`, 1);
  }
  return { user: acct ? acct[1] : '', pw: pw[1] };
}

/**
 * 키체인 keyring/NAME 항목 저장. 값은 security -i 의 표준 입력(-X hex)으로 넘겨 인자에 드러나지 않는다
 * @param {string} name
 * @param {string} user
 * @param {string} value
 */
function kcWrite(name, user, value) {
  const line = `add-generic-password -U -a ${secQ(user)} -s ${secQ(PREFIX + name)} -l ${secQ(PREFIX + name)} -X "${hex(utf8(value))}"${KEYCHAIN ? ' ' + secQ(KEYCHAIN) : ''}\n`;
  exec(['/usr/bin/security', '-i'], line);
  const back = kcRead(name);
  if (!back || back.pw !== value) {
    throw new KsError(`키체인에 저장하지 못했습니다: ${PREFIX}${name}`, 1);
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
  const now = new Date().toISOString();
  const old = s.items[name];
  ensureWritable(old, name);
  if (old) {
    const c = fullCipher(s, old.cipher.id);
    const k = old.key;
    const login = c.login || {};
    const oldPw = decStr(old.cipher.password, k);
    if (oldPw && oldPw !== pw) {
      c.passwordHistory = [{ password: encStr(oldPw, k), lastUsedDate: now }].concat(c.passwordHistory || []).slice(0, 5);
      login.passwordRevisionDate = now;
    }
    login.username = encStr(user, k);
    login.password = encStr(pw, k);
    const uris = login.uris || [];
    login.uris = site ? [Object.assign({}, uris[0] || {}, uriEntry(site, k), { match: uris[0] ? uris[0].match : null })].concat(uris.slice(1)) : uris.slice(1);
    c.login = login;
    c.notes = encStr(memo, k);
    c.lastKnownRevisionDate = c.revisionDate;
    // 응답의 data(고치기 전 칸을 담은 JSON)를 그대로 보내면 서버가 login · notes 대신 그 값을 써서 수정이 반영되지 않는다
    delete c.data;
    putCipher(s, 'PUT', `/ciphers/${c.id}`, c);
  } else {
    // 새 항목 키(64바이트)를 사용자 키로 감싸 두고, 칸은 항목 키로 암호화(공식 클라이언트와 같은 형식)
    const raw = random(64);
    const k = symKey(raw);
    putCipher(s, 'POST', '/ciphers', {
      type: 1, folderId: folderId(s), key: wrapKey(raw, s.key), name: encStr(PREFIX + name, k), notes: encStr(memo, k),
      favorite: false, reprompt: 0,
      login: { username: encStr(user, k), password: encStr(pw, k), uris: site ? [uriEntry(site, k)] : [], totp: null },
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
 * 키체인의 키링 항목 {이름: {user, pw, site, memo, mtime, svc}}. keyring/ 와 예전 접두어(aisecrets/ · env/), 같은 이름이면 keyring/ 우선. KS_ 는 뺀다
 */
function localItems() {
  const rows = {};
  exec(sec(['dump-keychain'])).out.split(/\n(?=keychain: )/).forEach((block) => {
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
  const out = {};
  Object.keys(rows).forEach((n) => {
    const pw = kcPassword(rows[n].svc);
    if (pw !== null) {
      out[n] = Object.assign({}, rows[n], { pw });
    }
  });
  return out;
}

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
 * 예전 계정 · 예전 접두어 항목은 지운다. 다시 읽어 같아야 성공
 * @return {boolean}
 */
function writeLocal(name, item, previous) {
  if ([item.user, item.site, item.memo].some((v) => /[\r\n]/.test(v || ''))) {
    return false;
  }
  const svc = PREFIX + name;
  const kc = KEYCHAIN ? ` ${secQ(KEYCHAIN)}` : '';
  const h = hex(utf8(item.pw || ''));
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
  return kcPassword(svc) === (item.pw || '');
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
 * @return {string} 결과 줄
 */
function cmdSync() {
  const s = session();
  const hk = baseKey(s.key);
  const saved = readJson(BASE, null);
  const b = saved && saved.userId === s.vault.userId ? saved.items || {} : {};
  const local = localItems();
  const remote = {};
  Object.keys(s.items).forEach((n) => {
    const it = s.items[n];
    const c = it.cipher;
    remote[n] = {
      user: decStr(c.username, it.key), pw: decStr(c.password, it.key), site: decStr(c.uri, it.key), memo: decStr(c.notes, it.key),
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
    try {
      putItem(s, n, L.user, L.site, L.memo, L.pw);
      pushed.push(n);
      count.up++;
      if (why) {
        out.push(why);
      }
    } catch (e) {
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
  for (const n of names) {
    const L = local[n];
    const R = remote[n];
    const B = b[n];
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
      }
      continue;
    }
    if (B && B.ro && !R) {
      // 읽기 전용 폴더에서 빠졌거나 폴더 선택에서 뺐다
      if (L) {
        deleteLocal(n);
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
      } else if (timeOf(L.mtime) >= timeOf(R.rev)) {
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
      const hR = valueHash(hk, { user: decStr(c.username, it.key), pw: decStr(c.password, it.key), site: decStr(c.uri, it.key), memo: decStr(c.notes, it.key) });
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
  const total = Object.keys(next).length;
  out.unshift(`동기화했습니다: 올림 ${count.up}, 받음 ${count.down}, 키체인에서 지움 ${count.delLocal}, Bitwarden 휴지통 ${count.delRemote}, 충돌 ${count.conflict}, 실패 ${count.fail} (항목 ${total}개)`);
  if (count.fail) {
    throw new KsError(out.join('\n'), 1);
  }
  return out.join('\n');
}


function cmdStatus() {
  const conf = config();
  const v = readJson(VAULT, null);
  const unlocked = Boolean(kcRead(KEY_ITEM));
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

/**
 * 셋업 창: 서버 주소 · API 키 · 마스터 암호를 받아 잠금을 푼다.
 * 값은 이 프로세스 안에서만 쓰고 출력하지 않는다(API 키는 키체인, 마스터 암호는 버림). 실패하면 이유를 창에 보여 주고 다시 받는다
 */
function cmdSetup() {
  ObjC.import('Cocoa');
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  installEditMenu(app);
  setupController();
  const bw0 = readJson(`${CONF_DIR}/config.json`, {}).bitwarden || {};
  const api0 = kcRead(API_ITEM);
  let values = { server: bw0.server || 'https://vault.bitwarden.com', id: api0 ? api0.user : '', secret: '', pw: '' };
  // 직전 시도의 실패 사유. 있으면 창 위쪽에 보인다
  let error = '';
  for (;;) {
    const r = askSetup(app, values, error, Boolean(api0 && api0.pw), Boolean(api0 || kcRead(KEY_ITEM) || readJson(VAULT, null)));
    if (r.disconnect) {
      if (confirmDisconnect(app)) {
        return disconnect();
      }
      continue;
    }
    if (!r.ok) {
      throw new KsError('취소했습니다', 1);
    }
    values = r.values;
    try {
      urls(values.server);
      if (!/^user\.[\w-]+$/.test(values.id)) {
        throw new KsError('client_id 는 user. 으로 시작합니다', 1);
      }
      const secret = values.secret || (api0 && api0.user === values.id ? api0.pw : '');
      if (!secret) {
        throw new KsError('client_secret 을 입력하십시오', 1);
      }
      kcWrite(API_ITEM, values.id, secret);
      // API 키가 바뀌었을 수 있으므로 저장해 둔 접근 토큰은 버린다
      exec(sec(['delete-generic-password', '-s', PREFIX + TOKEN_ITEM]));
      updateConfig((c) => {
        c.bitwarden = Object.assign({}, c.bitwarden, { server: values.server.trim().replace(/\/+$/, '') });
      });
      const res = unlock(values.pw);
      // 잠금 해제에 이어 동기화할 폴더를 고른다(다른 폴더가 있을 때만 창이 뜬다)
      let folders = '';
      try {
        folders = chooseFolders(app);
      } catch (e) {
        folders = `폴더 선택을 건너뛰었습니다 (${e.message})`;
      }
      return `${res}\n${folders}`;
    } catch (e) {
      if (!(e instanceof KsError)) {
        throw e;
      }
      error = e.message;
      values.pw = '';
    }
  }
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
 * 셋업 입력 창을 한 번 띄운다. 칸은 한 줄로 두고(긴 client_id 가 줄바꿈되지 않게), 암호 칸에는 평문 보기(눈) 버튼을 둔다.
 * 입력 칸 위의 링크 버튼은 서버 주소 칸에 맞는 웹 금고의 API 키 화면을 연다.
 * 버튼은 아래 한 줄에 둔다(왼쪽 연결 해지, 오른쪽 취소 · 저장. Windows 셋업 창과 같은 배치).
 * NSAlert 은 버튼이 셋이면 세로로 쌓으므로 창을 직접 구성한다
 * @param {string} error 직전 시도의 실패 사유. 있으면 창 위쪽에 빨간 글자로 보인다
 * @param {boolean} hasSecret 저장된 client_secret 이 있으면 비워 둬도 된다고 안내
 * @param {boolean} connected 연결돼 있으면 연결 해지 버튼을 둔다
 * @return {{ok: boolean, disconnect: boolean, values: Object}}
 */
function askSetup(app, values, error, hasSecret, connected) {
  const fields = [
    { key: 'server', label: '서버 주소', secure: false },
    { key: 'id', label: 'client_id', secure: false },
    { key: 'secret', label: 'client_secret', secure: true, hint: hasSecret ? '비워 두면 저장된 값 사용' : '' },
    { key: 'pw', label: '마스터 암호', secure: true, hint: '저장하지 않음' },
  ];
  const labelWidth = 100;
  const inputWidth = 380;
  const eyeWidth = 30;
  const row = 30;
  const linkRow = 26;
  const width = labelWidth + inputWidth + eyeWidth;
  const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, row * fields.length + linkRow));
  // 한 줄 입력칸: 줄바꿈하지 않고 가로로 밀어 보인다
  const oneLine = (input) => {
    input.usesSingleLineMode = true;
    input.cell.wraps = false;
    input.cell.scrollable = true;
    input.cell.lineBreakMode = $.NSLineBreakByClipping;
  };
  const pairs = {};
  const inputs = fields.map((fd, i) => {
    const top = row * (fields.length - 1 - i);
    const label = $.NSTextField.labelWithString(fd.label);
    label.frame = $.NSMakeRect(0, top + 3, labelWidth - 8, 18);
    view.addSubview(label);
    const frame = $.NSMakeRect(labelWidth, top, inputWidth, 24);
    const plain = $.NSTextField.alloc.initWithFrame(frame);
    oneLine(plain);
    plain.stringValue = values[fd.key];
    if (fd.hint) {
      plain.placeholderString = fd.hint;
    }
    view.addSubview(plain);
    if (!fd.secure) {
      return plain;
    }
    // 암호 칸: 가린 칸과 평문 칸을 겹쳐 두고 눈 버튼으로 바꾼다
    const secure = $.NSSecureTextField.alloc.initWithFrame(frame);
    oneLine(secure);
    secure.stringValue = values[fd.key];
    if (fd.hint) {
      secure.placeholderString = fd.hint;
    }
    plain.hidden = true;
    view.addSubview(secure);
    const eye = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription('eye', '암호 보기');
    const btn = eye && !eye.isNil()
      ? $.NSButton.buttonWithImageTargetAction(eye, KS_SETUP_CONTROLLER, 'toggleSecret:')
      : $.NSButton.buttonWithTitleTargetAction('보기', KS_SETUP_CONTROLLER, 'toggleSecret:');
    btn.bezelStyle = $.NSBezelStyleRecessed;
    btn.toolTip = '암호 보기 / 가리기';
    btn.tag = i;
    btn.frame = $.NSMakeRect(labelWidth + inputWidth + 4, top, eyeWidth - 4, 24);
    view.addSubview(btn);
    pairs[i] = { plain, secure, btn, shown: false };
    return { pair: pairs[i] };
  });
  KS_SETUP_PAIRS = pairs;
  const valueOf = (x) => (x.pair ? (x.pair.shown ? x.pair.plain : x.pair.secure) : x).stringValue.js;
  // 입력 칸 위 링크: 서버 주소 칸에 맞는 API 키 화면
  KS_SETUP_SERVER_INPUT = inputs[0];
  const link = $.NSButton.buttonWithTitleTargetAction('Bitwarden 웹 금고에서 API 키 보기 (설정 > 보안 > 키)', KS_SETUP_CONTROLLER, 'openApiKeyPage:');
  link.bordered = false;
  link.contentTintColor = $.NSColor.linkColor;
  link.frame = $.NSMakeRect(labelWidth - 4, row * fields.length + 2, inputWidth, 20);
  view.addSubview(link);
  const focusables = inputs.map((x) => (x.pair ? x.pair.secure : x));
  focusables.forEach((input, i) => {
    input.nextKeyView = focusables[(i + 1) % focusables.length];
  });
  // 창: 위에서부터 실패 사유(있을 때만), 입력 칸, 버튼 줄
  const pad = 20;
  const buttonHeight = 32;
  const formTop = pad + buttonHeight + 16;
  let top = formTop + row * fields.length + linkRow;
  let note = null;
  if (error) {
    note = $.NSTextField.wrappingLabelWithString(error);
    note.font = $.NSFont.systemFontOfSize($.NSFont.smallSystemFontSize);
    note.textColor = $.NSColor.systemRedColor;
    const noteHeight = Math.ceil(note.cell.cellSizeForBounds($.NSMakeRect(0, 0, width, 10000)).height);
    note.frame = $.NSMakeRect(pad, top + 10, width, noteHeight);
    top += 10 + noteHeight;
  }
  const win = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, width + pad * 2, top + pad), $.NSWindowStyleMaskTitled, $.NSBackingStoreBuffered, false);
  win.title = 'Bitwarden 저장소';
  view.setFrameOrigin($.NSMakePoint(pad, formTop));
  win.contentView.addSubview(view);
  if (note) {
    win.contentView.addSubview(note);
  }
  // 버튼마다 동작(창을 닫는 결과)을 따로 둔다. Return 은 저장, Esc 는 취소
  const addButton = (title, action, key) => {
    const button = $.NSButton.buttonWithTitleTargetAction(title, KS_SETUP_CONTROLLER, action);
    button.keyEquivalent = key;
    button.sizeToFit;
    win.contentView.addSubview(button);
    return { button, width: Math.max(Number(button.frame.size.width), 84) };
  };
  const ok = addButton('저장', 'setupSave:', '\r');
  const cancel = addButton('취소', 'setupCancel:', '\u001b');
  ok.button.frame = $.NSMakeRect(pad + width - ok.width, pad, ok.width, buttonHeight);
  cancel.button.frame = $.NSMakeRect(pad + width - ok.width - 8 - cancel.width, pad, cancel.width, buttonHeight);
  if (connected) {
    // 이 기기의 Bitwarden 연결을 끊는다(확인 창을 한 번 더 띄움). 잘못 누르지 않게 저장 버튼과 떨어진 왼쪽에 둔다
    const off = addButton('연결 해지', 'setupDisconnect:', '');
    off.button.frame = $.NSMakeRect(pad, pad, off.width, buttonHeight);
  }
  win.initialFirstResponder = focusables.find((input) => input.stringValue.js.length === 0) || focusables[3];
  win.center;
  app.activateIgnoringOtherApps(true);
  const answer = Number(app.runModalForWindow(win));
  win.orderOut($());
  const out = {};
  fields.forEach((fd, i) => {
    const v = valueOf(inputs[i]);
    out[fd.key] = fd.secure ? v : v.trim();
  });
  return { ok: answer === KS_SETUP_OK, disconnect: answer === KS_SETUP_DISCONNECT, values: out };
}

// 셋업 창의 버튼 동작(눈 · 링크 · 창 닫기). NSButton 의 대상은 Objective-C 객체여야 해서 클래스를 등록한다
// 아래 버튼 줄의 결과. 누르면 이 값으로 창이 닫힌다(askSetup 의 runModalForWindow 반환값)
const KS_SETUP_CANCEL = 0;
const KS_SETUP_OK = 1;
const KS_SETUP_DISCONNECT = 2;
let KS_SETUP_PAIRS = {};
let KS_SETUP_SERVER_INPUT = null;
let KS_SETUP_CONTROLLER = null;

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
          const img = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(p.shown ? 'eye.slash' : 'eye', '암호 보기');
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
      'setupSave:': endSetup(KS_SETUP_OK),
      'setupCancel:': endSetup(KS_SETUP_CANCEL),
      'setupDisconnect:': endSetup(KS_SETUP_DISCONNECT),
    },
  });
  KS_SETUP_CONTROLLER = $.KSBwSetupController.alloc.init;
  return KS_SETUP_CONTROLLER;
}

/**
 * 동기화할 폴더를 고르는 창. keyring 폴더는 늘 포함(바꿀 수 없음). 나머지 폴더는 체크 상자로 고른다
 * @param {string[]} names keyring 을 뺀 금고의 폴더 이름
 * @param {string[]} selected 지금 고른 폴더
 * @return {?string[]} 고른 폴더, 취소하면 null
 */
function askFolders(app, primary, names, selected) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = '동기화할 Bitwarden 폴더';
  alert.informativeText = `${primary} 폴더는 늘 포함하고, 키링으로 저장 · 변경 · 삭제합니다.\n다른 폴더의 항목은 읽기와 with-keyring 에만 쓰고 바꾸지 않습니다. 이름은 대문자와 _ 로 바꿔 쓰고(예: github.com -> GITHUB_COM), 겹치면 keyring 폴더 · 위쪽 폴더가 우선이며 나머지는 _2, _3 을 붙입니다.`;
  alert.addButtonWithTitle('저장');
  alert.addButtonWithTitle('취소');
  const row = 24;
  const width = 420;
  const all = [primary].concat(names);
  const inner = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, width, row * all.length));
  const boxes = all.map((n, i) => {
    const b = $.NSButton.checkboxWithTitleTargetAction(n === primary ? `${n} (늘 포함)` : n, $(), null);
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
  alert.messageText = 'Bitwarden 연결을 해지할까요?';
  alert.informativeText = '이 기기의 API 키 · 사용자 키 · 로컬 사본을 지웁니다. Bitwarden 금고의 항목은 그대로 남습니다.\n해지하면 다시 셋업할 때까지 키링으로 항목을 읽을 수 없습니다.';
  alert.addButtonWithTitle('해지');
  alert.addButtonWithTitle('취소');
  alert.alertStyle = $.NSAlertStyleWarning;
  app.activateIgnoringOtherApps(true);
  return Number(alert.runModal) === Number($.NSAlertFirstButtonReturn);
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
  const editMenu = $.NSMenu.alloc.initWithTitle('편집');
  [['실행 취소', 'undo:', 'z'], ['잘라내기', 'cut:', 'x'], ['복사', 'copy:', 'c'], ['붙여넣기', 'paste:', 'v'], ['모두 선택', 'selectAll:', 'a']]
    .forEach(([title, action, key]) => editMenu.addItemWithTitleActionKeyEquivalent(title, action, key));
  editItem.submenu = editMenu;
  mainMenu.addItem(editItem);
  app.mainMenu = mainMenu;
}

/**
 * @param {string[]} argv
 * @return {string|number} 출력할 문자열, 또는 with 의 종료 코드
 */
function main(argv) {
  const cmd = argv[0];
  const rest = argv.slice(1);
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
  throw new KsError('사용: bw.js setup | folders | disconnect | unlock | sync | pull | status', 2);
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
