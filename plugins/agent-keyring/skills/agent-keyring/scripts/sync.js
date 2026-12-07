// agent-keyring 동기화 엔진 (macOS). 키체인 keyring/ 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)과 동기화 위치의 암호화 파일을 3방향 병합한다.
// 사용: osascript -l JavaScript sync.js <동기화 폴더> <base 파일> [--approve=<키|이름>] [--remove=<키|이름>]
//   동기화 폴더: secrets.json.age(전체 항목, 승인된 PC 공개 키로만 암호화) · recipients.txt(PC 별 공개 키와 기기 이름 · OS · 추가 일시)
//   --approve: recipients.txt 에서 승인을 기다리는 PC 를 승인. --remove: 승인 취소(recipients.txt 에서도 지움). 사용자가 확인한 뒤에만 쓴다
//   base 파일: 마지막으로 동기화한 내용(이 PC 공개 키로만 암호화). 병합 기준
//   환경 변수 KS_SYNC_FILTER: 정규식에 맞는 이름만 다룸(시험용)
//   환경 변수 KS_KEYCHAIN: 기본 키체인 대신 쓸 키체인 파일(시험용. PC 두 대를 한 Mac 에서 흉내 낼 때)
//   환경 변수 KS_SYNC_TAIL: 승인 대기 · 승인 요청 안내(끝 안내)를 쓸 파일. sync.sh 가 주고, 올리기에 성공한 뒤 맨 끝에 출력한다.
//     없으면 처리 요약 뒤에 붙여 출력한다. 끝 안내 형식은 tailText 참고
// 값 · 비밀 키는 security · age 의 표준 입력으로만 넘기고 출력 · 인자 · 파일(암호화 파일 제외)에 남기지 않는다
// 암호 읽기 · 쓰기는 pw.zsh 와 같은 규칙: -X <hex> 로 쓰고 -g 출력으로 읽으며, CHUNK 바이트씩 <서비스>~2 … 에 나눠 담는다
// 묶음 형식(version 2): rev(쓸 때마다 1 증가) · id(쓸 때마다 새 값) · history(이전 id 목록) · writer · updated · recipients · approved · revoked · items · deleted
//   approved: {공개 키: {name, os, added, approvedAt, approvedBy}} 승인 목록. 없으면(2.1.x 이하가 쓴 파일) recipients 를 승인된 것으로 봄
//   revoked: {공개 키: 승인 취소 시각}
//   base 의 id 가 원격 id 또는 history 에 있으면 이어진 것으로 보고 3방향 병합, 아니면(클라우드 미반영 · 동시 쓰기 · 충돌 사본) 안전 병합
//   base 가 있는데 원격 파일이 없으면 멈춘다(받지 않은 파일을 "전부 삭제됨"으로 읽어 모든 PC 의 항목을 지우지 않게)
//   동기화는 양자 내성 키만 쓴다. X25519 로만 암호화된 예전 형식 원격 파일 · base · 충돌 사본은 버리고 다시 만든다
// 출력: 항목별 처리 요약(합니다체). 종료 코드: 0 성공(승인 대기 포함), 1 실패
ObjC.import('Foundation');
ObjC.import('stdlib');

const PREFIX = 'keyring/';
// 예전 접두어. 읽기만 하고, 그 항목을 고쳐 쓰거나 지울 때 함께 정리한다
const LEGACY_PREFIXES = ['aisecrets/', 'env/'];
const PREFIXES = [PREFIX].concat(LEGACY_PREFIXES);
const ATTR = /^\s*"(\w{4})"<blob>=(?:0x([0-9A-Fa-f]+)\s.*|"(.*)"|<NULL>)\s*$/;
const MDAT = /^\s*"mdat"<timedate>=0x([0-9A-Fa-f]+)/;
const TOMBSTONE_DAYS = 90;
const FORMAT_VERSION = 2;
const HISTORY_MAX = 100;
// pw.zsh 의 KS_PW_CHUNK · KS_PW_LINE_MAX 와 같은 값
const CHUNK = 1200;
const LINE_MAX = 4000;
const REMOTE_NAME = 'secrets.json.age';
// 클라우드 충돌 사본: 구글 드라이브 "secrets.json (1).age", iCloud "secrets.json 2.age" 등
const COPY_PATTERN = /^secrets\.json.+\.age$/;
// 양자 내성 키(age1pq1…)로 암호화한 파일 헤더의 수신자 종류. age 1.3 기준
const PQ_STANZA = 'mlkem768x25519';
const KEYCHAIN = (() => {
  const v = $.NSProcessInfo.processInfo.environment.objectForKey('KS_KEYCHAIN');
  return v.isNil() ? null : v.js;
})();

/** security 명령 인자 끝에 시험용 키체인 파일을 붙임 */
function sec(args) {
  return ['security'].concat(args, KEYCHAIN ? [KEYCHAIN] : []);
}

/**
 * 명령을 실행한다. input 이 있으면 표준 입력으로 넘긴다
 * @param {string[]} args 실행 파일과 인자 (/usr/bin/env 로 PATH 에서 찾음)
 * @param {string} [input] 표준 입력
 * @return {{out: string, err: string, code: number}}
 */
function exec(args, input) {
  const task = $.NSTask.alloc.init;
  task.launchPath = '/usr/bin/env';
  task.arguments = args;
  const outPipe = $.NSPipe.pipe;
  const errPipe = $.NSPipe.pipe;
  task.standardOutput = outPipe;
  task.standardError = errPipe;
  let inPipe = null;
  if (input !== undefined) {
    inPipe = $.NSPipe.pipe;
    task.standardInput = inPipe;
  }
  task.launch;
  if (inPipe) {
    inPipe.fileHandleForWriting.writeData($(input).dataUsingEncoding($.NSUTF8StringEncoding));
    inPipe.fileHandleForWriting.closeFile;
  }
  const out = outPipe.fileHandleForReading.readDataToEndOfFile;
  const err = errPipe.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  const str = (d) => {
    const s = $.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding);
    return s.isNil() ? '' : s.js;
  };
  return { out: str(out), err: str(err), code: task.terminationStatus };
}

function decodeHex(hex) {
  try {
    return decodeURIComponent(hex.replace(/(..)/g, '%$1'));
  } catch (e) {
    return '';
  }
}

/** security 의 mdat("20261126051234Z") 를 ISO 시각으로 */
function mdatToIso(hex) {
  const s = decodeHex(hex).replace(/\0/g, '');
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : '';
}

function parse(text) {
  const items = [];
  let cur = null;
  text.split(/\r?\n/).forEach((line) => {
    if (line.startsWith('keychain:')) {
      cur = {};
      items.push(cur);
      return;
    }
    if (!cur) {
      return;
    }
    const d = line.match(MDAT);
    if (d) {
      cur.mdat = mdatToIso(d[1]);
      return;
    }
    const m = line.match(ATTR);
    if (m) {
      cur[m[1]] = m[2] !== undefined ? decodeHex(m[2]) : (m[3] !== undefined ? m[3] : '');
    }
  });
  return items;
}

function fail(message) {
  console.log('실패: ' + message);
  $.exit(1);
}

function readFile(path) {
  const s = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);
  return s.isNil() ? null : s.js;
}

function writeFile(path, text) {
  $(text).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null);
}

function fileExists(path) {
  return $.NSFileManager.defaultManager.fileExistsAtPath(path);
}

/** 동기화 대상 이름인지. KS_ 내부용은 제외, KS_SYNC_FILTER 가 있으면 그 정규식에 맞는 것만 */
function inScope(name, filter) {
  return /^[A-Z0-9_]+$/.test(name) && !name.startsWith('KS_') && (!filter || filter.test(name));
}

/** 키체인의 동기화 대상 항목을 {이름: {user, pw, site, memo, mtime, svc}} 로 읽음. 같은 이름이면 keyring/ 우선 */
function readLocal(filter) {
  const items = {};
  parse(exec(sec(['dump-keychain'])).out).forEach((it) => {
    const svc = it.svce || '';
    const prefix = PREFIXES.find((p) => svc.startsWith(p));
    if (!prefix) {
      return;
    }
    const name = svc.slice(prefix.length);
    // 같은 이름이 여러 접두어에 있으면 PREFIXES 앞쪽 것을 씀
    if (!inScope(name, filter) || (items[name] && PREFIXES.indexOf(items[name].svc.slice(0, items[name].svc.length - name.length)) <= PREFIXES.indexOf(prefix))) {
      return;
    }
    const pw = readPw(svc, it.acct || '');
    if (pw === null) {
      return;
    }
    items[name] = {
      user: it.acct || '',
      pw,
      site: it.gena || '',
      memo: it.icmt || '',
      mtime: it.mdat || '',
      svc,
    };
  });
  return items;
}

/**
 * 양자 내성 키로는 읽을 수 없는 예전 형식(X25519 로만 암호화) age 파일인지. 헤더의 수신자 줄(`-> <종류> …`)만 읽는다.
 * age 는 양자 내성 수신자와 X25519 수신자를 한 파일에 섞지 않으므로 종류 하나로 가른다
 * @param {string} path age 파일
 * @return {boolean} 파일이 있고 수신자 줄 중 양자 내성 종류(PQ_STANZA)가 하나도 없으면 true
 */
function oldFormat(path) {
  if (!fileExists(path)) {
    return false;
  }
  const types = exec(['awk', '/^---/ { exit } /^-> / { print $2 }', path]).out.split('\n').filter((t) => t);
  return types.length > 0 && types.indexOf(PQ_STANZA) < 0;
}

/** age 로 복호화한 JSON. 파일이 없으면 빈 묶음. 복호화하지 못하면 soft 일 때 null, 아니면 실패로 끝냄 */
function decrypt(path, identity, soft) {
  if (!fileExists(path)) {
    return { items: {}, deleted: {}, history: [] };
  }
  const r = exec(['age', '-d', '-i', '-', path], identity + '\n');
  if (r.code !== 0) {
    if (soft) {
      return null;
    }
    fail(`복호화하지 못했습니다 (${path}): ${r.err.trim()}`);
  }
  const data = JSON.parse(r.out);
  data.items = data.items || {};
  data.deleted = data.deleted || {};
  data.history = data.history || [];
  return data;
}

function encrypt(path, recipients, plain) {
  const args = ['age', '-e', '-o', path];
  recipients.forEach((r) => args.push('-r', r));
  const r = exec(args, plain);
  if (r.code !== 0) {
    fail(`암호화하지 못했습니다 (${path}): ${r.err.trim()}`);
  }
}

function same(a, b) {
  return !!a && !!b && a.user === b.user && a.pw === b.pw && a.site === b.site && a.memo === b.memo;
}

/** security -i 명령 줄에 쓸 수 있는지. security -i 는 한 줄씩 읽으므로 줄바꿈만 막는다. 암호는 hex 로 넘기므로 보지 않음 */
function quotable(item) {
  return [item.user, item.site, item.memo].every((v) => !/[\r\n]/.test(v || ''));
}

/** security -i 명령 줄의 큰따옴표 값. security 는 큰따옴표 안의 \x 를 x 로 읽으므로 \ 와 " 앞에 \ 를 붙인다 */
function q(text) {
  return `"${String(text).replace(/[\\"]/g, '\\$&')}"`;
}

/** 문자열을 UTF-8 바이트의 소문자 hex 로 */
function toHex(text) {
  const bytes = unescape(encodeURIComponent(text));
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += ('0' + bytes.charCodeAt(i).toString(16)).slice(-2);
  }
  return hex;
}

/** UTF-8 바이트 hex 를 문자열로. UTF-8 이 아니면 null */
function fromHex(hex) {
  try {
    return decodeURIComponent(hex.replace(/(..)/g, '%$1'));
  } catch (e) {
    return null;
  }
}

/** 조각 하나의 값을 hex 로. 없으면 null. -w 는 출력할 수 없는 문자가 든 값을 hex 로 내보내 평문과 구분되지 않으므로 -g 를 읽음 */
function readPart(svc, acct) {
  const r = exec(sec(['find-generic-password'].concat(acct ? ['-a', acct] : [], ['-s', svc, '-g'])));
  if (r.code !== 0) {
    return null;
  }
  const line = (r.err + '\n' + r.out).split(/\r?\n/).find((l) => l.startsWith('password:'));
  if (!line) {
    return null;
  }
  const hex = line.match(/^password: 0x([0-9A-Fa-f]*)/);
  if (hex) {
    return hex[1].toLowerCase();
  }
  const text = line.match(/^password: "(.*)"$/);
  return text ? toHex(text[1]) : '';
}

/** 암호를 읽음. 조각이 CHUNK 바이트로 꽉 찼으면 다음 조각을 이어 읽음. 없거나 UTF-8 이 아니면 null */
function readPw(svc, acct) {
  let part = readPart(svc, acct);
  if (part === null) {
    return null;
  }
  let hex = part;
  for (let i = 2; part.length === CHUNK * 2; i++) {
    part = readPart(`${svc}~${i}`, acct);
    if (part === null) {
      break;
    }
    hex += part;
  }
  return fromHex(hex);
}

/** <서비스>~2 · ~3 … 조각을 모두 지움 */
function deleteParts(svc) {
  for (let i = 2; exec(sec(['find-generic-password', '-s', `${svc}~${i}`])).code === 0; i++) {
    while (exec(sec(['delete-generic-password', '-s', `${svc}~${i}`])).code === 0) {
      // 같은 이름이 여러 계정으로 있으면 모두 지움
    }
  }
}

/**
 * 암호를 -X <hex> 로 저장하고 다시 읽어 확인한다. security -i 는 긴 줄을 잘라 실행하므로 줄마다 길이를 먼저 확인한다
 * @return {boolean} 저장한 값을 다시 읽어 같으면 true
 */
function writePw(svc, item) {
  const hex = toHex(item.pw);
  const kc = KEYCHAIN ? ` ${q(KEYCHAIN)}` : '';
  let first = `add-generic-password -U -a ${q(item.user)} -s ${q(svc)} -l ${q(svc)}`;
  if (item.site) {
    first += ` -G ${q(item.site)}`;
  }
  if (item.memo) {
    first += ` -j ${q(item.memo)}`;
  }
  const size = CHUNK * 2;
  const lines = [`${first} -X "${hex.slice(0, size)}"${kc}`];
  for (let off = size, i = 2; off < hex.length; off += size, i++) {
    lines.push(`add-generic-password -U -a ${q(item.user)} -s ${q(`${svc}~${i}`)} -l ${q(`${svc}~${i}`)} -X "${hex.slice(off, off + size)}"${kc}`);
  }
  if (lines.some((l) => unescape(encodeURIComponent(l)).length > LINE_MAX)) {
    return false;
  }
  deleteParts(svc);
  lines.forEach((l) => exec(['security', '-i'], l + '\n'));
  return readPw(svc, item.user) === item.pw;
}

function writeLocal(name, item, previous) {
  if (!quotable(item)) {
    return false;
  }
  if (!writePw(PREFIX + name, item)) {
    return false;
  }
  // 사용자 이름이 바뀌었으면 같은 keyring/ 이름의 예전 계정 항목을 지움
  if (previous && previous.user !== item.user && previous.svc === PREFIX + name) {
    exec(sec(['delete-generic-password', '-a', previous.user, '-s', PREFIX + name]));
  }
  // 예전 접두어(aisecrets/ · env/)에 남은 같은 이름은 모두 지움 (keyring/ 로 옮겨짐)
  LEGACY_PREFIXES.forEach((p) => {
    while (exec(sec(['delete-generic-password', '-s', p + name])).code === 0) {
      // 같은 이름이 여러 계정으로 있으면 모두 지움
    }
  });
  return true;
}

function deleteLocal(name) {
  PREFIXES.forEach((p) => {
    while (exec(sec(['delete-generic-password', '-s', p + name])).code === 0) {
      // 같은 이름이 여러 계정으로 있으면 모두 지움
    }
  });
  deleteParts(PREFIX + name);
}

/** 폴더의 파일 이름 목록 */
function listDir(path) {
  const names = $.NSFileManager.defaultManager.contentsOfDirectoryAtPathError(path, null);
  return names.isNil() ? [] : names.js.map((n) => n.js);
}

function removeFile(path) {
  $.NSFileManager.defaultManager.removeItemAtPathError(path, null);
}

/** 중복을 빼고 앞에서부터 최대 HISTORY_MAX 개 */
function uniqueIds(ids) {
  return ids.filter((v, i) => v && ids.indexOf(v) === i).slice(0, HISTORY_MAX);
}

/**
 * 다른 묶음(충돌 사본)을 target 에 합침. 같은 이름은 최근 수정 값, 삭제 표시는 최근 시각.
 * 항목과 삭제 표시가 함께 있으면 더 최근 쪽만 남김
 */
function absorb(target, other) {
  Object.keys(other.items).forEach((n) => {
    const a = target.items[n];
    const b = other.items[n];
    if (!a || (!same(a, b) && (b.mtime || '') > (a.mtime || ''))) {
      target.items[n] = b;
    }
  });
  Object.keys(other.deleted).forEach((n) => {
    if (!target.deleted[n] || other.deleted[n] > target.deleted[n]) {
      target.deleted[n] = other.deleted[n];
    }
  });
  Object.keys(target.deleted).forEach((n) => {
    if (target.items[n]) {
      if ((target.items[n].mtime || '') >= target.deleted[n]) {
        delete target.deleted[n];
      } else {
        delete target.items[n];
      }
    }
  });
  target.history = uniqueIds([other.id].concat(other.history || [], target.history || []));
  target.rev = Math.max(target.rev || 0, other.rev || 0);
}

// ── 새 PC 승인 ──────────────────────────────────────────────────────────────
// recipients.txt 의 공개 키는 바로 받는 사람이 되지 않는다. 동기화 파일의 approved(승인 목록)에 든 키로만 암호화한다.
// 새 PC 는 recipients.txt 에 "# name: <기기 이름> | os: <OS> | added: <UTC 시각>" 줄과 공개 키 줄을 올리고 승인을 기다린다.
// 이미 승인된 PC 에서 사용자가 그 정보를 보고 승인(--approve)하면 다음 동기화부터 새 PC 도 읽는다. --remove 는 승인 취소.
// 아래 함수들은 Windows trust.ps1 과 같은 규칙이다(같은 시험 벡터로 확인)

/** 정보 칸 값 정리: 구분 문자(| #) · 줄바꿈을 공백으로, 80자까지 */
function cleanInfo(v) {
  return String(v || '').replace(/[|#\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** 주석 줄 내용을 {name, os, added} 로. 예전 형식("# <호스트>")은 이름으로 읽음 */
function parseInfo(s) {
  const r = { name: '', os: '', added: '' };
  if (!/^name:/.test(s)) {
    r.name = cleanInfo(s);
    return r;
  }
  s.split('|').forEach((part) => {
    const m = part.trim().match(/^(name|os|added):\s*(.*)$/);
    if (m) {
      r[m[1]] = cleanInfo(m[2]);
    }
  });
  return r;
}

/** recipients.txt 를 [{key, name, os, added}] 로. 키 줄 바로 앞의 주석 줄이 그 키의 정보. 같은 키는 처음 것만 */
function parseRecipients(text) {
  const out = [];
  let info = null;
  String(text || '').split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (line.startsWith('#')) {
      info = parseInfo(line.slice(1).trim());
    } else if (/^age1[0-9a-z]+$/.test(line)) {
      if (!out.some((e) => e.key === line)) {
        out.push(Object.assign({ key: line }, info || { name: '', os: '', added: '' }));
      }
      info = null;
    } else {
      info = null;
    }
  });
  return out;
}

/** recipients.txt 에 붙일 항목 두 줄 */
function formatEntry(e) {
  return `# name: ${cleanInfo(e.name)} | os: ${cleanInfo(e.os)} | added: ${cleanInfo(e.added)}\n${e.key}\n`;
}

/** recipients.txt 끝에 항목을 붙인 글 */
function appendEntry(text, e) {
  const t = String(text || '').replace(/\s*$/, '');
  return (t ? t + '\n' : '') + formatEntry(e);
}

/** recipients.txt 에서 keys 의 키 줄과 바로 앞 주석 줄을 지운 글 */
function removeEntries(text, keys) {
  const out = [];
  String(text || '').split(/\r?\n/).forEach((raw) => {
    if (keys.indexOf(raw.trim()) >= 0) {
      if (out.length && out[out.length - 1].trim().startsWith('#')) {
        out.pop();
      }
      return;
    }
    out.push(raw);
  });
  const t = out.join('\n').replace(/\s*$/, '');
  return t ? t + '\n' : '';
}

/** 출력에 쓰는 공개 키 앞부분(16자). --approve · --remove 에 그대로 넣어 고를 수 있다(… 제외) */
function shortKey(key) {
  return String(key || '').slice(0, 16) + '…';
}

/**
 * 끝 글자에 받침이 있는지(조사 을/를 · 이/가 고르기). 한글은 정확하고, 숫자는 읽는 소리로, 영문은 l · m · n · ng 로 끝나면 받침으로 본다
 * @param {string} word 기기 이름 등
 * @return {boolean}
 */
function hasFinal(word) {
  const m = String(word || '').match(/([가-힣A-Za-z0-9]+)[^가-힣A-Za-z0-9]*$/);
  if (!m) {
    return false;
  }
  const w = m[1];
  const c = w.charCodeAt(w.length - 1);
  if (c >= 0xAC00 && c <= 0xD7A3) {
    return (c - 0xAC00) % 28 !== 0;
  }
  if (/[0-9]$/.test(w)) {
    return '013678'.indexOf(w.slice(-1)) >= 0;
  }
  return /(l|m|n|ng)$/i.test(w);
}

/** 단어 뒤에 한 칸 띄우고 목적격 조사(을/를)를 붙임. 예: "ROG 를" */
function withObj(word) {
  return `${word} ${hasFinal(word) ? '을' : '를'}`;
}

/** 단어 뒤에 한 칸 띄우고 주격 조사(이/가)를 붙임 */
function withSubj(word) {
  return `${word} ${hasFinal(word) ? '이' : '가'}`;
}

/** 단어 뒤에 한 칸 띄우고 보조사(은/는)를 붙임 */
function withTopic(word) {
  return `${word} ${hasFinal(word) ? '은' : '는'}`;
}

/** 이 PC 의 시간대 약칭(KST 등). 처음 쓸 때 한 번 읽음 */
let tzName = null;

/**
 * UTC ISO 시각을 이 PC 의 현지 시각 "YYYY-MM-DD HH:MM <시간대>" 로. 읽을 수 없으면 원래 값
 * @param {string} iso recipients.txt 의 added 값
 * @return {string}
 */
function localTime(iso) {
  const d = new Date(iso || '');
  if (!iso || isNaN(d.getTime())) {
    return iso || '모름';
  }
  if (tzName === null) {
    tzName = exec(['date', '+%Z']).out.trim();
  }
  const p = (n) => ('0' + n).slice(-2);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
    + (tzName ? ` ${tzName}` : '');
}

/** 사람이 읽는 PC 설명 한 줄: 기기 이름 · OS · 요청 시각 · 키 앞부분 */
function describe(e) {
  return `${e.name || '(이름 없음)'} · ${e.os || 'OS 모름'} · 요청 ${localTime(e.added)} · 키 ${shortKey(e.key)}`;
}

/** 문장에 쓰는 PC 이름. 이름이 없으면 키 앞부분 */
function label(e) {
  return e.name || shortKey(e.key);
}

/**
 * 후보에서 고른 것 하나. 공개 키 전체, 공개 키 앞부분(age1 포함 10자 이상), 기기 이름(대소문자 무시) 중 하나로 고른다
 * @return {{entry?: object, error?: string}}
 */
function pickDevice(cands, sel) {
  const s = String(sel || '').trim();
  if (!s) {
    return { error: '고르는 값이 비어 있습니다.' };
  }
  let hits = cands.filter((c) => c.key === s);
  if (!hits.length && s.startsWith('age1') && s.length >= 10) {
    hits = cands.filter((c) => c.key.startsWith(s));
  }
  if (!hits.length) {
    hits = cands.filter((c) => c.name && c.name.toLowerCase() === s.toLowerCase());
  }
  if (!hits.length) {
    return { error: '맞는 PC 가 없습니다.' };
  }
  if (hits.length > 1) {
    return { error: `여러 PC 가 맞습니다 (${hits.map((h) => h.key.slice(0, 16)).join(', ')}). 공개 키 앞부분을 더 길게 주십시오.` };
  }
  return { entry: hits[0] };
}

/**
 * 승인 목록을 정한다 (파일을 읽고 쓰지 않는 순수 함수)
 * @param {object} o
 *   remote: 읽은 원격 묶음(원격 파일이 없으면 빈 묶음), remoteExists: 원격 파일이 있었는지,
 *   entries: parseRecipients 결과, self: {key, name, os, added}, approve · remove: 고르는 값 목록, now: UTC 시각, writer: 이 PC 이름
 * @return {{approved: object, revoked: object, pending: object[], removedKeys: string[], approvedNow: object[], errors: string[],
 *   log: string[]}} approvedNow: 이번에 승인한 PC(끝 안내에 씀)
 */
function resolveTrust(o) {
  const approved = {};
  const revoked = {};
  const errors = [];
  const log = [];
  const infoOf = (k) => o.entries.find((e) => e.key === k) || (k === o.self.key ? o.self : { key: k, name: '', os: '', added: '' });
  const record = (k, by) => {
    const e = infoOf(k);
    return { name: e.name || '', os: e.os || '', added: e.added || '', approvedAt: o.now, approvedBy: by };
  };
  const remote = o.remote || {};
  if (remote.approved && typeof remote.approved === 'object') {
    Object.keys(remote.approved).forEach((k) => {
      approved[k] = remote.approved[k];
    });
    Object.keys(remote.revoked || {}).forEach((k) => {
      revoked[k] = remote.revoked[k];
    });
  } else if (o.remoteExists) {
    // 승인 목록이 없는 이전 형식(2.1.x 이하가 쓴 파일): 그때 받는 사람이던 PC 를 승인된 것으로 봄
    const keys = (remote.recipients || []).filter((k) => /^age1/.test(k));
    keys.forEach((k) => {
      approved[k] = record(k, '이전 버전 파일');
    });
    if (keys.length) {
      log.push(`승인 목록이 없는 이전 형식 파일입니다. 지금 받는 PC ${keys.length}대를 승인된 것으로 봅니다.`);
    }
  }
  // 이 PC 는 원격 파일을 읽을 수 있으므로(또는 첫 PC) 승인된 것으로 둠
  if (!approved[o.self.key]) {
    approved[o.self.key] = record(o.self.key, o.writer);
    delete revoked[o.self.key];
    if (o.remoteExists && remote.approved) {
      log.push(`${withObj(o.writer)} 승인 목록에 넣었습니다 (원격 파일을 읽을 수 있음).`);
    }
  }
  const pendingOf = () => o.entries.filter((e) => !approved[e.key]);
  const approvedNow = [];
  (o.approve || []).forEach((sel) => {
    const m = pickDevice(pendingOf(), sel);
    if (m.error) {
      errors.push(`승인하지 못했습니다 (${sel}): ${m.error}`);
      return;
    }
    approved[m.entry.key] = record(m.entry.key, o.writer);
    delete revoked[m.entry.key];
    approvedNow.push(m.entry);
    log.push(`${withObj(label(m.entry))} 승인했습니다.`);
  });
  const removedKeys = [];
  (o.remove || []).forEach((sel) => {
    const cands = Object.keys(approved).sort().map((k) => ({
      key: k, name: approved[k].name || '', os: approved[k].os || '', added: approved[k].added || '',
    })).concat(pendingOf().filter((e) => removedKeys.indexOf(e.key) < 0));
    const m = pickDevice(cands, sel);
    if (m.error) {
      errors.push(`거절하거나 승인을 취소하지 못했습니다 (${sel}): ${m.error}`);
      return;
    }
    if (m.entry.key === o.self.key) {
      errors.push(`거절하거나 승인을 취소하지 못했습니다 (${sel}): ${withTopic(o.writer)} 자기 자신을 뺄 수 없습니다. `
        + '다른 PC 에서 빼십시오.');
      return;
    }
    // 승인 대기 중이던 PC 면 거절, 승인된 PC 면 승인 취소
    const wasApproved = !!approved[m.entry.key];
    delete approved[m.entry.key];
    revoked[m.entry.key] = o.now;
    removedKeys.push(m.entry.key);
    const i = infoOf(m.entry.key);
    const name = label({ key: m.entry.key, name: m.entry.name || i.name });
    log.push(wasApproved
      ? `${name} 의 승인을 취소했습니다. 다음 동기화부터 항목을 받지 못합니다.`
      : `${name} 의 승인 요청을 거절하고 요청 목록에서 지웠습니다.`);
  });
  const pending = pendingOf().filter((e) => removedKeys.indexOf(e.key) < 0)
    .map((e) => Object.assign({}, e, { revoked: !!revoked[e.key] }));
  return { approved, revoked, pending, removedKeys, approvedNow, errors, log };
}

/** 두 묶음의 승인 목록을 합침(충돌 사본). 같은 키는 승인 · 취소 중 최근 것 */
function absorbTrust(target, other) {
  if (!other.approved && !target.approved) {
    return;
  }
  if (!target.approved) {
    target.approved = {};
    (target.recipients || []).forEach((k) => {
      target.approved[k] = { name: '', os: '', added: '', approvedAt: '', approvedBy: '이전 버전 파일' };
    });
  }
  target.revoked = target.revoked || {};
  const oa = other.approved || {};
  if (!other.approved) {
    (other.recipients || []).forEach((k) => {
      oa[k] = { name: '', os: '', added: '', approvedAt: '', approvedBy: '이전 버전 파일' };
    });
  }
  Object.keys(oa).forEach((k) => {
    const a = target.approved[k];
    if (!a || (oa[k].approvedAt || '') > (a.approvedAt || '')) {
      target.approved[k] = oa[k];
    }
  });
  Object.keys(other.revoked || {}).forEach((k) => {
    if (!target.revoked[k] || other.revoked[k] > target.revoked[k]) {
      target.revoked[k] = other.revoked[k];
    }
  });
  Object.keys(target.revoked).forEach((k) => {
    if (target.approved[k]) {
      if ((target.approved[k].approvedAt || '') > target.revoked[k]) {
        delete target.revoked[k];
      } else {
        delete target.approved[k];
      }
    }
  });
}

/** 이 PC 의 기기 이름 · OS */
function deviceInfo() {
  let name = exec(['scutil', '--get', 'ComputerName']).out.trim();
  if (!name) {
    name = exec(['hostname', '-s']).out.trim();
  }
  const ver = exec(['sw_vers', '-productVersion']).out.trim();
  return { name: cleanInfo(name), os: cleanInfo(ver ? `macOS ${ver}` : 'macOS') };
}

/**
 * 이 PC 가 승인을 기다릴 때의 끝 안내. 마지막 줄은 에이전트가 사용자에게 물을 질문이다
 * @param {object} self recipients.txt 의 이 PC 항목
 * @return {string} "동기화 승인 대기 1건" 제목 · 기기 줄 · 빈 줄 · 질문
 */
function waitingTail(self) {
  return [
    '동기화 승인 대기 1건',
    `  ${describe(self)}`,
    '',
    `${label(self)} 에서 다시 동기화하시겠습니까?`,
  ].join('\n');
}

/**
 * 승인된 PC 의 끝 안내. 이번에 승인한 PC 가 할 일, 그 뒤 승인 요청 목록과 질문(요청이 있을 때)
 * @param {object[]} pending 승인을 기다리는 PC ({key, name, os, added, revoked})
 * @param {object[]} approvedNow 이번에 승인한 PC
 * @return {string} 없으면 빈 문자열. 요청이 1건이면 승인 여부를, 2건 이상이면 번호를 묻는다
 */
function requestTail(pending, approvedNow) {
  const out = [];
  if (approvedNow.length) {
    out.push(`${approvedNow.map(label).join(', ')} 에서 다시 "키링 동기화해줘" 하면 항목을 받습니다.`);
  }
  if (!pending.length) {
    return out.join('\n');
  }
  if (out.length) {
    out.push('');
  }
  const many = pending.length > 1;
  out.push(`동기화 승인 요청 ${pending.length}건`);
  pending.forEach((e, i) => {
    out.push(`  ${many ? `${i + 1}. ` : ''}${describe(e)}`);
    if (e.revoked) {
      out.push(`${many ? '     ' : '  '}주의: 전에 승인을 취소한 PC 입니다.`);
    }
  });
  out.push('', '승인하면 요청하는 PC 에 키링을 동기화합니다.');
  if (many) {
    out.push('승인할 번호를 고르십시오 (예: 1 · 1,2 · 전체). 거절하려면 번호 뒤에 "거절" 을 붙입니다 (예: 2 거절).',
      '고르지 않은 요청은 대기 상태로 남습니다.');
  } else {
    out.push(`${withObj(label(pending[0]))} 승인하시겠습니까? (승인 / 거절 / 나중에)`);
  }
  return out.join('\n');
}

/**
 * 처리 요약과 끝 안내를 내보낸다. KS_SYNC_TAIL 이 있으면 끝 안내는 그 파일에 쓰고(sync.sh 가 맨 끝에 출력), 없으면 요약 뒤에 붙인다
 * @param {string[]} lines 처리 요약
 * @param {string} tail 끝 안내(없으면 빈 문자열)
 * @return {string} 표준 출력으로 낼 글
 */
function finish(lines, tail) {
  const v = $.NSProcessInfo.processInfo.environment.objectForKey('KS_SYNC_TAIL');
  if (!v.isNil()) {
    if (tail) {
      writeFile(v.js, tail + '\n');
    }
    return lines.join('\n');
  }
  return lines.concat(tail ? (lines.length ? ['', tail] : [tail]) : []).join('\n');
}

/**
 * 동기화를 실행한다
 * @param {string[]} argv 동기화 폴더, base 파일, 그 뒤 --approve=<키|이름> · --remove=<키|이름> (여러 번, 쉼표로 여럿)
 */
function run(argv) {
  const [dir, baseFile] = argv;
  if (!dir || !baseFile) {
    fail('사용: sync.js <동기화 폴더> <base 파일> [--approve=<키|이름>] [--remove=<키|이름>]');
  }
  const approveSel = [];
  const removeSel = [];
  argv.slice(2).forEach((a) => {
    const m = a.match(/^--(approve|remove)=(.*)$/);
    if (!m) {
      fail(`모르는 인자입니다: ${a}`);
    }
    m[2].split(',').map((v) => v.trim()).filter((v) => v).forEach((v) => (m[1] === 'approve' ? approveSel : removeSel).push(v));
  });
  const env = $.NSProcessInfo.processInfo.environment;
  const filterText = env.objectForKey('KS_SYNC_FILTER');
  const filter = filterText.isNil() ? null : new RegExp(filterText.js);
  const device = deviceInfo();

  let key = exec(sec(['find-generic-password', '-s', PREFIX + 'KS_AGE_KEY', '-w']));
  if (key.code !== 0) {
    for (const p of LEGACY_PREFIXES) {
      key = exec(sec(['find-generic-password', '-s', p + 'KS_AGE_KEY', '-w']));
      if (key.code === 0) {
        break;
      }
    }
  }
  if (key.code !== 0) {
    fail(`${device.name} 의 age 키(keyring/KS_AGE_KEY)가 없습니다. 셋업에서 동기화를 켜면 만들어집니다.`);
  }
  const identity = key.out.trim();
  const pub = exec(['age-keygen', '-y'], identity + '\n').out.trim();
  if (!pub.startsWith('age1')) {
    fail('age 공개 키를 만들지 못했습니다.');
  }
  // 동기화는 양자 내성 키만 쓴다(age 는 예전 X25519 키와 섞어 암호화하지 않음)
  if (!pub.startsWith('age1pq1')) {
    fail(`${device.name} 의 age 키가 예전 형식(X25519)입니다. 동기화는 양자 내성 키만 씁니다. 셋업 창을 열어 저장하면 새 키로 바뀝니다.`);
  }

  // base 가 있는데 원격 파일이 없으면 멈춤. 받지 않은(또는 지워진) 파일을 "모두 삭제됨"으로 읽어
  // 이 PC 와 다른 PC 의 항목을 전부 지우지 않게 하기 위함. iCloud 가 내려 둔 파일이면 먼저 받아 봄
  const remoteFile = dir + '/' + REMOTE_NAME;
  const baseExists = fileExists(baseFile);
  if (baseExists && !fileExists(remoteFile)) {
    if (fileExists(`${dir}/.${REMOTE_NAME}.icloud`)) {
      exec(['brctl', 'download', remoteFile]);
      for (let i = 0; i < 60 && !fileExists(remoteFile); i++) {
        exec(['sleep', '1']);
      }
    }
    if (!fileExists(remoteFile)) {
      fail(`원격 파일(${REMOTE_NAME})이 없습니다. 클라우드 앱이 아직 받지 않았거나 지워졌을 수 있습니다. `
        + '동기화 폴더 · 저장소를 확인한 뒤 다시 실행하십시오. '
        + `${device.name} 의 항목으로 처음부터 다시 올리려면 설정 폴더의 sync-base.age 를 지운 뒤 동기화하십시오.`);
    }
  }

  // 예전 형식(X25519 로만 암호화) 파일은 양자 내성 키를 쓰는 어느 PC 도 읽을 수 없으므로 버리고 다시 만든다.
  // 원격을 버리면 base 도 함께 버린다. base 만 남기면 빈 원격을 "모두 삭제됨"으로 읽어 이 PC 항목을 지운다.
  // 버린 파일의 항목은 그 파일을 쓴 PC 의 키체인에 남아 있어, 그 PC 가 양자 내성 키로 바꾸고 승인받으면 다시 합쳐진다
  const discarded = [];
  if (oldFormat(remoteFile)) {
    removeFile(remoteFile);
    removeFile(baseFile);
    discarded.push(`예전 형식(X25519) 원격 파일을 버렸습니다: ${REMOTE_NAME}. `
      + `${device.name} 의 항목으로 양자 내성 키 암호화 파일을 다시 만듭니다.`);
  } else if (oldFormat(baseFile)) {
    removeFile(baseFile);
    discarded.push('예전 형식(X25519) base 를 버렸습니다. 원격과 처음 동기화하듯 병합합니다.');
  }
  listDir(dir).filter((f) => f !== REMOTE_NAME && COPY_PATTERN.test(f) && oldFormat(`${dir}/${f}`)).sort().forEach((f) => {
    removeFile(`${dir}/${f}`);
    discarded.push(`예전 형식(X25519) 충돌 사본을 버렸습니다: ${f}`);
  });

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const self = { key: pub, name: device.name, os: device.os, added: now };

  // 공개 키 목록: recipients.txt 에 이 PC 공개 키가 없으면 기기 이름 · OS · 추가 일시와 함께 추가
  const recipientsFile = dir + '/recipients.txt';
  let recipientsText = readFile(recipientsFile) || '';
  let entries = parseRecipients(recipientsText);
  let addedRecipient = false;
  if (!entries.some((e) => e.key === pub)) {
    recipientsText = appendEntry(recipientsText, self);
    writeFile(recipientsFile, recipientsText);
    entries = parseRecipients(recipientsText);
    addedRecipient = true;
  }
  const selfEntry = entries.find((e) => e.key === pub);

  const base = decrypt(baseFile, identity);
  const remote = decrypt(remoteFile, identity, true);
  if (!remote) {
    // 이 PC 가 승인되기 전에 암호화된 파일. 덮어쓰면 다른 PC 의 항목을 잃으므로 공개 키만 올리고 멈춤
    // 승인 · 거절은 원격 파일을 읽을 수 있는 승인된 PC 에서만 한다
    const notes = approveSel.length || removeSel.length
      ? [`${withTopic(device.name)} 아직 승인되지 않아 승인 · 거절을 할 수 없습니다. 승인된 PC 에서 하십시오.`]
      : [];
    return finish(discarded.concat(notes), waitingTail(selfEntry));
  }
  const log = discarded.slice();

  // 클라우드 충돌 사본을 원격에 합침. 읽을 수 없는 사본은 남겨 둠
  const copies = [];
  listDir(dir).filter((f) => f !== REMOTE_NAME && COPY_PATTERN.test(f)).sort().forEach((f) => {
    const copy = decrypt(`${dir}/${f}`, identity, true);
    if (!copy) {
      log.push(`충돌 사본을 읽지 못해 남겨 둡니다: ${f}`);
      return;
    }
    absorb(remote, copy);
    absorbTrust(remote, copy);
    copies.push(f);
  });

  // 승인 목록. 고르는 값이 틀리면 아무것도 쓰지 않고 멈춤
  const trust = resolveTrust({
    remote, remoteExists: fileExists(remoteFile), entries, self: selfEntry, approve: approveSel, remove: removeSel,
    now, writer: device.name,
  });
  if (trust.errors.length) {
    const lines = trust.errors.slice();
    trust.pending.forEach((e) => lines.push(`  승인 요청: ${describe(e)}`));
    Object.keys(trust.approved).forEach((k) => lines.push(`  승인된 PC: ${describe(Object.assign({ key: k }, trust.approved[k]))}`));
    fail(lines.join('\n'));
  }
  trust.log.forEach((l) => log.push(l));
  // 양자 내성 키만 받는 PC 로 둔다. 예전 형식(X25519) 키는 승인 목록 · 승인 대기 · recipients.txt 에서 뺌
  const oldKeys = Array.from(new Set(Object.keys(trust.approved).concat(trust.pending.map((e) => e.key))))
    .filter((k) => !k.startsWith('age1pq1')).sort();
  oldKeys.forEach((k) => {
    const info = trust.approved[k] || trust.pending.find((e) => e.key === k) || {};
    delete trust.approved[k];
    log.push(`예전 형식(X25519) 키라 승인 목록에서 뺐습니다: ${describe({
      key: k, name: info.name || '', os: info.os || '', added: info.added || '',
    })}. 그 PC 에서 다시 동기화하면 양자 내성 키로 승인을 다시 요청합니다.`);
  });
  trust.pending = trust.pending.filter((e) => e.key.startsWith('age1pq1'));
  const dropKeys = trust.removedKeys.concat(oldKeys);
  if (dropKeys.length) {
    writeFile(recipientsFile, removeEntries(recipientsText, dropKeys));
  }

  // base 와 원격이 이어져 있는지. base 가 예전 형식(id 없음)이면 확인할 수 없어 이어진 것으로 봄
  const linked = !base.id || remote.id === base.id || remote.history.includes(base.id);
  const safe = copies.length > 0 || (fileExists(remoteFile) && !linked);
  if (safe) {
    log.push(`안전 병합: 원격 파일이 ${withSubj(device.name)} 마지막으로 본 것과 이어지지 않습니다`
      + '(클라우드 미반영 · 동시 쓰기 · 충돌 사본). '
      + '양쪽 항목을 모두 남기고, 같은 이름은 최근 수정 값을 쓰며, 삭제는 그 뒤에 수정되지 않은 항목에만 반영합니다.');
  }

  const local = readLocal(filter);
  const result = {};
  const deleted = {};
  Object.keys(remote.deleted).forEach((n) => {
    deleted[n] = remote.deleted[n];
  });
  // 원격에 올릴 변화가 있는지
  let dirty = safe;
  const names = new Set([].concat(Object.keys(base.items), Object.keys(local), Object.keys(remote.items),
    Object.keys(remote.deleted)));

  Array.from(names).sort().forEach((n) => {
    if (!inScope(n, filter)) {
      if (remote.items[n]) {
        result[n] = remote.items[n];
      }
      return;
    }
    const B = base.items[n];
    // 마지막 동기화 뒤 이 PC 에서 고치지 않았으면 원래 수정 시각(base)을 씀. 키체인 시각은 받은 시각이라 충돌 판정을 흐림
    const L = local[n] && B && same(local[n], B) ? Object.assign({}, local[n], { mtime: B.mtime || local[n].mtime }) : local[n];
    const R = remote.items[n];
    let take;
    if (safe) {
      const tomb = remote.deleted[n];
      if (L && R) {
        take = same(L, R) || (L.mtime || '') >= (R.mtime || '') ? 'local' : 'remote';
      } else if (L) {
        take = tomb && tomb > (L.mtime || '') ? 'delete' : 'local';
      } else {
        take = R ? 'remote' : 'none';
      }
      if (L && R && !same(L, R)) {
        log.push(`충돌 ${n}: ${take === 'local' ? `${device.name} 의` : '원격'} 값을 씁니다 (최근 수정 우선).`);
      }
    } else {
      const localChanged = !(same(L, B) || (!L && !B));
      const remoteChanged = !(same(R, B) || (!R && !B));
      take = 'local';
      if (localChanged && remoteChanged && !same(L, R) && (L || R)) {
        if (!L) {
          take = 'remote';
        } else if (!R) {
          take = 'local';
        } else {
          take = (L.mtime || '') >= (R.mtime || '') ? 'local' : 'remote';
        }
        log.push(`충돌 ${n}: ${take === 'local' ? `${device.name} 의` : '원격'} 값을 씁니다 (최근 수정 · 삭제보다 남은 값 우선).`);
      } else if (!localChanged && remoteChanged) {
        take = 'remote';
      }
      if (take === 'local' && !L) {
        take = B || R ? 'delete-up' : 'none';
      } else if (take === 'remote' && !R) {
        take = L ? 'delete' : 'none';
      }
    }

    if (take === 'local') {
      result[n] = L;
      delete deleted[n];
      if (!same(L, R)) {
        log.push(`올렸습니다: ${n}`);
        dirty = true;
      }
    } else if (take === 'delete-up') {
      deleted[n] = now;
      if (R) {
        log.push(`삭제를 올렸습니다: ${n}`);
        dirty = true;
      }
    } else if (take === 'remote') {
      if (writeLocal(n, R, local[n])) {
        result[n] = R;
        delete deleted[n];
        log.push(`받았습니다: ${n}`);
      } else {
        result[n] = L || R;
        log.push(`받지 못했습니다: ${n} (사용자 이름 · 웹사이트 · 메모에 줄바꿈이 있거나 키체인 저장을 확인하지 못함)`);
      }
    } else if (take === 'delete') {
      deleteLocal(n);
      log.push(`삭제를 받았습니다: ${n}`);
      deleted[n] = remote.deleted[n] || now;
    } else if (remote.deleted[n]) {
      deleted[n] = remote.deleted[n];
    }
  });

  // 오래된 삭제 표시 정리
  const limit = new Date(Date.now() - TOMBSTONE_DAYS * 86400000).toISOString();
  Object.keys(deleted).forEach((n) => {
    if (deleted[n] < limit || result[n]) {
      delete deleted[n];
    }
  });

  // 승인된 PC 의 공개 키로만 암호화
  const sortedRecipients = Object.keys(trust.approved).sort();
  const approved = {};
  sortedRecipients.forEach((k) => {
    approved[k] = trust.approved[k];
  });
  const revoked = {};
  Object.keys(trust.revoked).sort().forEach((k) => {
    revoked[k] = trust.revoked[k];
  });
  // 받는 PC 나 승인 목록이 바뀌었으면 항목 변화가 없어도 다시 암호화
  const recipientsChanged = JSON.stringify((remote.recipients || []).slice().sort()) !== JSON.stringify(sortedRecipients)
    || JSON.stringify(remote.approved || null) !== JSON.stringify(approved)
    || JSON.stringify(remote.revoked || {}) !== JSON.stringify(revoked);
  const changed = dirty || recipientsChanged || !fileExists(remoteFile);
  // 새로 쓰면 rev · id 를 새로 매기고 이전 id 들을 history 에 남김. 쓰지 않으면 원격 것을 그대로 base 에 기록
  const meta = changed
    ? {
      rev: Math.max(remote.rev || 0, base.rev || 0) + 1,
      id: $.NSUUID.UUID.UUIDString.js.toLowerCase(),
      history: uniqueIds([remote.id, base.id].concat(remote.history, base.history)),
      writer: device.name,
    }
    : { rev: remote.rev || 0, id: remote.id || '', history: remote.history, writer: remote.writer || '' };
  const bundle = JSON.stringify(Object.assign({ version: FORMAT_VERSION }, meta,
    { updated: changed ? now : (remote.updated || now), recipients: sortedRecipients, approved, revoked, items: result, deleted }));
  if (changed) {
    encrypt(remoteFile, sortedRecipients, bundle);
    // 합친 충돌 사본은 원격에 반영됐으므로 지움
    copies.forEach((f) => {
      removeFile(`${dir}/${f}`);
      log.push(`충돌 사본을 합쳤습니다: ${f}`);
    });
  }
  encrypt(baseFile, [pub], bundle);

  if (addedRecipient) {
    log.unshift(`${device.name} 의 공개 키를 recipients.txt 에 올렸습니다 (${shortKey(pub)}).`);
  }
  log.push(`승인된 PC: ${sortedRecipients.map((k) => label({ key: k, name: approved[k].name })).join(', ')}`);
  log.push(`항목 ${Object.keys(result).length}개 · 받는 PC ${sortedRecipients.length}대 · rev ${meta.rev}`);
  // 승인을 기다리는 PC 는 끝 안내로 보여 주고 승인 여부를 묻는다(스스로 승인하지 않음)
  return finish(log, requestTail(trust.pending, trust.approvedNow));
}
