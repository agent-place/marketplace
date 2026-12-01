// agent-keyring 동기화 엔진 (macOS). 키체인 keyring/ 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)과 동기화 위치의 암호화 파일을 3방향 병합한다.
// 사용: osascript -l JavaScript sync.js <동기화 폴더> <base 파일>
//   동기화 폴더: secrets.json.age(전체 항목, 모든 PC 공개 키로 암호화) · recipients.txt(PC 별 공개 키)
//   base 파일: 마지막으로 동기화한 내용(이 PC 공개 키로만 암호화). 병합 기준
//   환경 변수 KS_SYNC_FILTER: 정규식에 맞는 이름만 다룸(시험용)
//   환경 변수 KS_KEYCHAIN: 기본 키체인 대신 쓸 키체인 파일(시험용. PC 두 대를 한 Mac 에서 흉내 낼 때)
// 값 · 비밀 키는 security · age 의 표준 입력으로만 넘기고 출력 · 인자 · 파일(암호화 파일 제외)에 남기지 않는다
// 암호 읽기 · 쓰기는 pw.zsh 와 같은 규칙: -X <hex> 로 쓰고 -g 출력으로 읽으며, CHUNK 바이트씩 <서비스>~2 … 에 나눠 담는다
// 묶음 형식(version 2): rev(쓸 때마다 1 증가) · id(쓸 때마다 새 값) · history(이전 id 목록) · writer · updated · recipients · items · deleted
//   base 의 id 가 원격 id 또는 history 에 있으면 이어진 것으로 보고 3방향 병합, 아니면(클라우드 미반영 · 동시 쓰기 · 충돌 사본) 안전 병합
//   base 가 있는데 원격 파일이 없으면 멈춘다(받지 않은 파일을 "전부 삭제됨"으로 읽어 모든 PC 의 항목을 지우지 않게)
// 출력: 항목별 처리 요약. 종료 코드: 0 성공, 1 실패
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
    fail(`${path} 복호화 실패: ${r.err.trim()}`);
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
    fail(`${path} 암호화 실패: ${r.err.trim()}`);
  }
}

function same(a, b) {
  return !!a && !!b && a.user === b.user && a.pw === b.pw && a.site === b.site && a.memo === b.memo;
}

/** security -i 명령 줄의 큰따옴표 값으로 쓸 수 있는지. 암호는 hex 로 넘기므로 보지 않음 */
function quotable(item) {
  return [item.user, item.site, item.memo].every((v) => !/["\\\n]/.test(v || ''));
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
  const kc = KEYCHAIN ? ` "${KEYCHAIN}"` : '';
  let first = `add-generic-password -U -a "${item.user}" -s "${svc}" -l "${svc}"`;
  if (item.site) {
    first += ` -G "${item.site}"`;
  }
  if (item.memo) {
    first += ` -j "${item.memo}"`;
  }
  const size = CHUNK * 2;
  const lines = [`${first} -X "${hex.slice(0, size)}"${kc}`];
  for (let off = size, i = 2; off < hex.length; off += size, i++) {
    lines.push(`add-generic-password -U -a "${item.user}" -s "${svc}~${i}" -l "${svc}~${i}" -X "${hex.slice(off, off + size)}"${kc}`);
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

/**
 * 동기화를 실행한다
 * @param {string[]} argv 동기화 폴더, base 파일
 */
function run(argv) {
  const [dir, baseFile] = argv;
  if (!dir || !baseFile) {
    fail('사용: sync.js <동기화 폴더> <base 파일>');
  }
  const env = $.NSProcessInfo.processInfo.environment;
  const filterText = env.objectForKey('KS_SYNC_FILTER');
  const filter = filterText.isNil() ? null : new RegExp(filterText.js);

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
    fail('이 PC 의 age 키(keyring/KS_AGE_KEY)가 없음. 셋업에서 동기화를 켜면 만들어짐');
  }
  const identity = key.out.trim();
  const pub = exec(['age-keygen', '-y'], identity + '\n').out.trim();
  if (!pub.startsWith('age1')) {
    fail('age 공개 키를 만들지 못함');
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
      fail(`원격 파일(${REMOTE_NAME})이 없음. 클라우드 앱이 아직 받지 않았거나 지워진 것일 수 있음. `
        + '동기화 폴더 · 저장소를 확인한 뒤 다시 실행. 이 PC 항목으로 처음부터 다시 올리려면 설정 폴더의 sync-base.age 를 지운 뒤 동기화');
    }
  }

  // 받는 사람 목록: recipients.txt 에 이 PC 공개 키가 없으면 추가
  const recipientsFile = dir + '/recipients.txt';
  const recipientsText = readFile(recipientsFile) || '';
  const recipients = recipientsText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('age1'));
  let addedRecipient = false;
  if (!recipients.includes(pub)) {
    const host = exec(['hostname', '-s']).out.trim();
    writeFile(recipientsFile, recipientsText.replace(/\s*$/, recipientsText ? '\n' : '') + `# ${host}\n${pub}\n`);
    recipients.push(pub);
    addedRecipient = true;
  }

  const base = decrypt(baseFile, identity);
  const remote = decrypt(remoteFile, identity, true);
  if (!remote) {
    // 이 PC 가 받는 사람에 들기 전에 암호화된 파일. 덮어쓰면 다른 PC 의 항목을 잃으므로 공개 키만 올리고 멈춤
    return [
      addedRecipient ? `이 PC 공개 키를 recipients.txt 에 추가 (${pub})` : '이 PC 공개 키는 이미 recipients.txt 에 있음',
      '원격 항목을 아직 읽을 수 없음. 다른 PC 에서 동기화하면 이 PC 도 읽도록 다시 암호화되니, 그 뒤 다시 동기화',
    ].join('\n');
  }
  const log = [];

  // 클라우드 충돌 사본을 원격에 합침. 읽을 수 없는 사본은 남겨 둠
  const copies = [];
  listDir(dir).filter((f) => f !== REMOTE_NAME && COPY_PATTERN.test(f)).sort().forEach((f) => {
    const copy = decrypt(`${dir}/${f}`, identity, true);
    if (!copy) {
      log.push(`충돌 사본 읽기 실패 ${f} (남겨 둠)`);
      return;
    }
    absorb(remote, copy);
    copies.push(f);
  });

  // base 와 원격이 이어져 있는지. base 가 예전 형식(id 없음)이면 확인할 수 없어 이어진 것으로 봄
  const linked = !base.id || remote.id === base.id || remote.history.includes(base.id);
  const safe = copies.length > 0 || (fileExists(remoteFile) && !linked);
  if (safe) {
    log.push('안전 병합: 원격 파일이 이 PC 가 마지막으로 본 것과 이어지지 않음(클라우드 미반영 · 동시 쓰기 · 충돌 사본). '
      + '양쪽 항목을 모두 남기고, 같은 이름은 최근 수정 값, 삭제는 그 뒤에 수정되지 않은 항목에만 반영');
  }

  const local = readLocal(filter);
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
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
        log.push(`충돌 ${n}: ${take === 'local' ? '이 PC' : '원격'} 값 사용 (최근 수정 우선)`);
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
        log.push(`충돌 ${n}: ${take === 'local' ? '이 PC' : '원격'} 값 사용 (최근 수정 · 삭제보다 남은 값 우선)`);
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
        log.push(`올림 ${n}`);
        dirty = true;
      }
    } else if (take === 'delete-up') {
      deleted[n] = now;
      if (R) {
        log.push(`삭제 올림 ${n}`);
        dirty = true;
      }
    } else if (take === 'remote') {
      if (writeLocal(n, R, local[n])) {
        result[n] = R;
        delete deleted[n];
        log.push(`받음 ${n}`);
      } else {
        result[n] = L || R;
        log.push(`받기 실패 ${n} (사용자 이름 · 웹사이트 · 메모에 " 또는 \\ 가 있거나 키체인 저장 확인 실패)`);
      }
    } else if (take === 'delete') {
      deleteLocal(n);
      log.push(`삭제 받음 ${n}`);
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

  const sortedRecipients = recipients.slice().sort();
  // 받는 PC 가 바뀌었으면(다른 PC 가 공개 키를 추가) 항목 변화가 없어도 다시 암호화
  const recipientsChanged = JSON.stringify((remote.recipients || []).slice().sort()) !== JSON.stringify(sortedRecipients);
  const changed = dirty || addedRecipient || recipientsChanged || !fileExists(remoteFile);
  // 새로 쓰면 rev · id 를 새로 매기고 이전 id 들을 history 에 남김. 쓰지 않으면 원격 것을 그대로 base 에 기록
  const meta = changed
    ? {
      rev: Math.max(remote.rev || 0, base.rev || 0) + 1,
      id: $.NSUUID.UUID.UUIDString.js.toLowerCase(),
      history: uniqueIds([remote.id, base.id].concat(remote.history, base.history)),
      writer: exec(['hostname', '-s']).out.trim(),
    }
    : { rev: remote.rev || 0, id: remote.id || '', history: remote.history, writer: remote.writer || '' };
  const bundle = JSON.stringify(Object.assign({ version: FORMAT_VERSION }, meta,
    { updated: changed ? now : (remote.updated || now), recipients: sortedRecipients, items: result, deleted }));
  if (changed) {
    encrypt(remoteFile, recipients, bundle);
    // 합친 충돌 사본은 원격에 반영됐으므로 지움
    copies.forEach((f) => {
      removeFile(`${dir}/${f}`);
      log.push(`충돌 사본 합침 ${f}`);
    });
  }
  encrypt(baseFile, [pub], bundle);

  if (addedRecipient) {
    log.unshift(`이 PC 공개 키를 recipients.txt 에 추가 (${pub})`);
  }
  log.push(`항목 ${Object.keys(result).length}개, 받는 PC ${recipients.length}대, rev ${meta.rev}`);
  return log.join('\n');
}
