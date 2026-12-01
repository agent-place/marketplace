// agent-keyring 동기화 엔진 (macOS). 키체인 keyring/ 항목(옮기기 전 예전 접두어 aisecrets/ · env/ 포함)과 동기화 위치의 암호화 파일을 3방향 병합한다.
// 사용: osascript -l JavaScript sync.js <동기화 폴더> <base 파일>
//   동기화 폴더: secrets.json.age(전체 항목, 모든 PC 공개 키로 암호화) · recipients.txt(PC 별 공개 키)
//   base 파일: 마지막으로 동기화한 내용(이 PC 공개 키로만 암호화). 병합 기준
//   환경 변수 KS_SYNC_FILTER: 정규식에 맞는 이름만 다룸(시험용)
//   환경 변수 KS_KEYCHAIN: 기본 키체인 대신 쓸 키체인 파일(시험용. PC 두 대를 한 Mac 에서 흉내 낼 때)
// 값 · 비밀 키는 security · age 의 표준 입력으로만 넘기고 출력 · 인자 · 파일(암호화 파일 제외)에 남기지 않는다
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
    const pw = exec(sec(['find-generic-password', '-a', it.acct || '', '-s', svc, '-w']));
    if (pw.code !== 0) {
      return;
    }
    items[name] = {
      user: it.acct || '',
      pw: pw.out.replace(/\n$/, ''),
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
    return { items: {}, deleted: {} };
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

/** security -i 명령 줄의 큰따옴표 값으로 쓸 수 있는지 */
function quotable(item) {
  return [item.user, item.pw, item.site, item.memo].every((v) => !/["\\\n]/.test(v || ''));
}

function writeLocal(name, item, previous) {
  if (!quotable(item)) {
    return false;
  }
  let cmd = `add-generic-password -U -a "${item.user}" -s "${PREFIX}${name}" -l "${PREFIX}${name}"`;
  if (item.site) {
    cmd += ` -G "${item.site}"`;
  }
  if (item.memo) {
    cmd += ` -j "${item.memo}"`;
  }
  cmd += ` -w "${item.pw}"${KEYCHAIN ? ' "' + KEYCHAIN + '"' : ''}\n`;
  exec(['security', '-i'], cmd);
  const ok = exec(sec(['find-generic-password', '-a', item.user, '-s', PREFIX + name])).code === 0;
  if (!ok) {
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
  exec(sec(['delete-generic-password', '-s', PREFIX + name]));
  LEGACY_PREFIXES.forEach((p) => exec(sec(['delete-generic-password', '-s', p + name])));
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

  const remoteFile = dir + '/secrets.json.age';
  const base = decrypt(baseFile, identity);
  const remote = decrypt(remoteFile, identity, true);
  if (!remote) {
    // 이 PC 가 받는 사람에 들기 전에 암호화된 파일. 덮어쓰면 다른 PC 의 항목을 잃으므로 공개 키만 올리고 멈춤
    return [
      addedRecipient ? `이 PC 공개 키를 recipients.txt 에 추가 (${pub})` : '이 PC 공개 키는 이미 recipients.txt 에 있음',
      '원격 항목을 아직 읽을 수 없음. 다른 PC 에서 동기화하면 이 PC 도 읽도록 다시 암호화되니, 그 뒤 다시 동기화',
    ].join('\n');
  }
  const local = readLocal(filter);

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const result = {};
  const deleted = {};
  Object.keys(remote.deleted).forEach((n) => {
    deleted[n] = remote.deleted[n];
  });
  const log = [];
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
    const L = local[n];
    const R = remote.items[n];
    const localChanged = !(same(L, B) || (!L && !B));
    const remoteChanged = !(same(R, B) || (!R && !B));
    let take = 'local';
    if (localChanged && remoteChanged && !same(L, R)) {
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

    if (take === 'local') {
      if (L) {
        result[n] = L;
        delete deleted[n];
        if (localChanged && !same(L, R)) {
          log.push(`올림 ${n}`);
        }
      } else if (B || R) {
        deleted[n] = now;
        if (R) {
          log.push(`삭제 올림 ${n}`);
        }
      }
    } else if (R) {
      if (writeLocal(n, R, L)) {
        result[n] = R;
        delete deleted[n];
        log.push(`받음 ${n}`);
      } else {
        result[n] = L || R;
        log.push(`받기 실패 ${n} (" 또는 \\ 가 든 값은 키체인에 저장하지 않음)`);
      }
    } else {
      if (L) {
        deleteLocal(n);
        log.push(`삭제 받음 ${n}`);
      }
      deleted[n] = remote.deleted[n] || now;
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
  const bundle = JSON.stringify({ version: 1, updated: now, recipients: sortedRecipients, items: result, deleted });
  // 받는 PC 가 바뀌었으면(다른 PC 가 공개 키를 추가) 항목 변화가 없어도 다시 암호화
  const recipientsChanged = JSON.stringify((remote.recipients || []).slice().sort()) !== JSON.stringify(sortedRecipients);
  const changed = log.some((l) => !l.startsWith('받음') && !l.startsWith('삭제 받음') && !l.startsWith('받기 실패'))
    || addedRecipient || recipientsChanged || !fileExists(remoteFile);
  if (changed) {
    encrypt(remoteFile, recipients, bundle);
  }
  encrypt(baseFile, [pub], bundle);

  if (addedRecipient) {
    log.unshift(`이 PC 공개 키를 recipients.txt 에 추가 (${pub})`);
  }
  log.push(`항목 ${Object.keys(result).length}개, 받는 PC ${recipients.length}대`);
  return log.join('\n');
}
