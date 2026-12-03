// 키체인 keyring/<NAME> 항목의 속성을 읽는다. 암호(값)는 다루지 않는다. macOS 기본 JXA 만 쓴다(Python 불필요).
// 예전 접두어 aisecrets/ (1.3.0) · env/ (1.2.0 이하) 항목도 함께 읽는다(옮기기 전 호환). 같은 이름이 여럿이면 keyring/ · aisecrets/ · env/ 순으로 쓴다
// 사용:
//   osascript -l JavaScript kc.js list               이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 출력
//                                                    알릴 것(업데이트 · 변경 내역)이 있으면 update.sh --notice 의 출력을 표준 오류로 덧붙인다
//                                                    동기화 결과(실패 · 승인 대기) 알림과 자동 받기는 sync.sh --notice
//                                                    메모의 만료일이 지났거나 7일 안이면 [agent-keyring 알림] 만료 줄도 표준 오류로 덧붙인다
//                                                    (KS_NOTICE=0 이면 하지 않음. 이름만 쓰는 내부 호출용)
//   osascript -l JavaScript kc.js list [--site 주소] [--match 단어]
//                                                    거른 목록. --site: 웹사이트 호스트가 같거나 한쪽이 다른 쪽의 하위 도메인,
//                                                    --match: 이름 · 사용자 이름 · 웹사이트 · 메모에 든 글자(대소문자 무시). 맞는 항목이 없으면 종료 코드 1
//                                                    (list 단어 = list --match 단어. 만료 알림은 거른 항목만)
//   osascript -l JavaScript kc.js get NAME FIELD     한 항목의 속성 하나 출력 (FIELD: user | site | memo). 항목이 없으면 종료 코드 44
//   osascript -l JavaScript kc.js svc NAME           그 항목이 실제로 저장된 서비스 이름(keyring/NAME, 없으면 예전 접두어). 없으면 종료 코드 44
//   osascript -l JavaScript kc.js legacy             아직 예전 접두어로만 있는 항목. 이름 · 서비스 이름을 탭으로 구분(옮길 대상)
// security 는 UTF-8(한글 등) 속성을 0x<hex> "..." 형식으로 출력하므로 hex 를 풀어 읽는다
ObjC.import('Foundation');
ObjC.import('stdlib');

const PREFIX = 'keyring/';
const LEGACY_PREFIXES = ['aisecrets/', 'env/'];
// 앞일수록 우선
const PREFIXES = [PREFIX].concat(LEGACY_PREFIXES);
// security 출력의 속성 키: acct=계정, svce=서비스, icmt=설명(메모), gena=일반 속성(웹사이트)
const FIELDS = { user: 'acct', site: 'gena', memo: 'icmt' };
const ATTR = /^\s*"(\w{4})"<blob>=(?:0x([0-9A-Fa-f]+)\s.*|"(.*)"|<NULL>)\s*$/;

/**
 * 명령을 실행해 표준 출력과 종료 코드를 돌려준다. doShellScript 는 줄바꿈을 \r 로 바꾸므로 NSTask 를 쓴다
 * @param {string[]} args 실행 파일과 인자
 * @return {{out: string, code: number}}
 */
function exec(args) {
  const task = $.NSTask.alloc.init;
  task.launchPath = args[0];
  task.arguments = args.slice(1);
  const pipe = $.NSPipe.pipe;
  task.standardOutput = pipe;
  task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
  task.launch;
  const data = pipe.fileHandleForReading.readDataToEndOfFile;
  task.waitUntilExit;
  const out = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
  return { out: out.isNil() ? '' : out.js, code: task.terminationStatus };
}

/**
 * 메모의 "만료: YYYY-MM-DD" 가 지났거나 7일 안에 오는 항목의 알림 줄. windows/kc.ps1 의 Get-KsExpiryNotes 와 같은 규칙
 * @param {{name: string, memo: string}[]} items
 * @param {Date} today 시험용. 없으면 오늘
 * @return {string[]}
 */
function expiryNotes(items, today) {
  const t = today || new Date();
  const base = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
  const out = [];
  items.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).forEach((it) => {
    const m = /만료\s*[:：]?\s*(\d{4})-(\d{2})-(\d{2})/.exec(it.memo || '');
    if (!m) {
      return;
    }
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const when = new Date(Date.UTC(y, mo - 1, d));
    if (when.getUTCFullYear() !== y || when.getUTCMonth() !== mo - 1 || when.getUTCDate() !== d) {
      return;
    }
    const left = Math.round((when.getTime() - base) / 86400000);
    const ymd = `${m[1]}-${m[2]}-${m[3]}`;
    if (left < 0) {
      out.push(`[agent-keyring 알림] 만료 지남: ${it.name} (${ymd}). 새 값으로 저장하거나 지우기를 권함`);
    } else if (left <= 7) {
      out.push(`[agent-keyring 알림] 만료 임박: ${it.name} (${ymd}, ${left}일 남음)`);
    }
  });
  return out;
}

/**
 * 웹사이트 값(URL · 호스트 · jdbc:mysql://host:port/db 등)에서 호스트만 소문자로 꺼낸다. windows/kc.ps1 의 Get-KsSiteHost 와 같은 규칙
 * @param {string} site
 * @return {string}
 */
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

/**
 * 목록 거르기. windows/kc.ps1 의 Test-KsListMatch 와 같은 규칙
 * site: 호스트가 같거나 한쪽이 다른 쪽의 하위 도메인(짧은 쪽에 점이 있을 때만). match: 이름 · 사용자 이름 · 웹사이트 · 메모 중 하나에 든 글자(대소문자 무시).
 * 둘 다 주면 둘 다 맞아야 한다
 * @param {{name: string, user: string, site: string, memo: string}} it
 * @param {string} site
 * @param {string} match
 * @return {boolean}
 */
function listMatches(it, site, match) {
  if (site) {
    const q = siteHost(site);
    const h = siteHost(it.site);
    if (!q || !h) {
      return false;
    }
    const sub = (a, b) => a.endsWith('.' + b) && b.includes('.');
    if (!(q === h || sub(q, h) || sub(h, q))) {
      return false;
    }
  }
  if (match) {
    const w = match.toLowerCase();
    if (![it.name, it.user, it.site, it.memo].some((f) => String(f || '').toLowerCase().includes(w))) {
      return false;
    }
  }
  return true;
}

/**
 * KS_NOTICE=0 이면 알림(업데이트 · 변경 내역 · 만료)을 끈다. 이름만 쓰는 내부 호출용
 * $.getenv 는 설정되지 않은 변수에서 NULL cString 예외를 내므로 프로세스 환경 사전에서 읽는다
 * @return {boolean}
 */
function noticeOff() {
  const v = $.NSProcessInfo.processInfo.environment.objectForKey('KS_NOTICE');
  return !v.isNil() && v.js === '0';
}

/**
 * 업데이트 · 변경 내역 알림(update.sh --notice)을 표준 오류로 낸다. 네트워크를 기다리지 않고, 알릴 것이 없으면 아무것도 내지 않는다
 */
function notice() {
  try {
    if (noticeOff()) {
      return;
    }
    const self = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).find((a) => /(^|\/)kc\.js$/.test(a));
    if (!self) {
      return;
    }
    // 업데이트 · 변경 내역, 그리고 동기화 결과(실패 · 승인 대기)와 자동 받기
    ['update.sh', 'sync.sh'].forEach((script) => {
      const out = exec(['/bin/zsh', self.replace(/kc\.js$/, script), '--notice']).out.trim();
      if (out) {
        console.log(out);
      }
    });
  } catch (e) {
    // 알림은 목록에 덧붙는 것이라 실패해도 목록은 그대로 낸다
  }
}

/**
 * hex 문자열을 UTF-8 로 해석한다
 * @param {string} hex 0x 를 뺀 hex 문자열
 * @return {string}
 */
function decodeHex(hex) {
  try {
    return decodeURIComponent(hex.replace(/(..)/g, '%$1'));
  } catch (e) {
    return '';
  }
}

/**
 * security 출력을 항목별 속성 객체 목록으로 나눈다
 * @param {string} text dump-keychain · find-generic-password 출력
 * @return {Object[]}
 */
function parse(text) {
  const items = [];
  let cur = null;
  text.split(/\r?\n/).forEach((line) => {
    if (line.startsWith('keychain:')) {
      cur = {};
      items.push(cur);
      return;
    }
    const m = line.match(ATTR);
    if (m && cur) {
      cur[m[1]] = m[2] !== undefined ? decodeHex(m[2]) : (m[3] !== undefined ? m[3] : '');
    }
  });
  return items;
}

/**
 * 명령을 처리한다
 * @param {string[]} argv 명령 인자
 * @return {string} 출력할 문자열
 */
function main(argv) {
  const usage = '사용: kc.js list [--site 주소] [--match 단어] | kc.js get NAME user|site|memo | kc.js svc NAME | kc.js legacy';
  if (argv[0] === 'list' || argv[0] === 'legacy') {
    let site = '';
    let match = '';
    for (let i = 1; argv[0] === 'list' && i < argv.length; i++) {
      if ((argv[i] === '--site' || argv[i] === '--match') && i + 1 < argv.length) {
        if (argv[i] === '--site') {
          site = argv[++i];
        } else {
          match = argv[++i];
        }
      } else if (!argv[i].startsWith('-') && !match) {
        match = argv[i];
      } else {
        console.log(usage);
        $.exit(2);
      }
    }
    // 이름 → 행. PREFIXES 앞쪽 접두어가 우선
    const rows = {};
    parse(exec(['/usr/bin/security', 'dump-keychain']).out).forEach((it) => {
      const svc = it.svce || '';
      const prefix = PREFIXES.find((p) => svc.startsWith(p));
      if (!prefix) {
        return;
      }
      const name = svc.slice(prefix.length);
      // 나눠 저장한 조각(<NAME>~2 …)은 본 항목에 딸린 것이라 목록에 넣지 않음
      if (name.includes('~')) {
        return;
      }
      if (rows[name] && PREFIXES.indexOf(rows[name].prefix) <= PREFIXES.indexOf(prefix)) {
        return;
      }
      rows[name] = {
        prefix,
        user: it.acct || '',
        site: it.gena || '',
        memo: it.icmt || '',
        line: [name, it.acct || '', it.gena || '', it.icmt || ''].join('\t'),
      };
    });
    if (argv[0] === 'legacy') {
      return Object.keys(rows).filter((n) => rows[n].prefix !== PREFIX).sort().map((n) => `${n}\t${rows[n].prefix}${n}`).join('\n');
    }
    const names = Object.keys(rows).sort().filter((n) => listMatches(Object.assign({ name: n }, rows[n]), site, match));
    notice();
    if (!noticeOff()) {
      expiryNotes(names.map((n) => ({ name: n, memo: rows[n].memo }))).forEach((l) => console.log(l));
    }
    if ((site || match) && !names.length) {
      $.exit(1);
    }
    return names.map((n) => rows[n].line).join('\n');
  }
  if (argv[0] === 'svc' && argv.length === 2) {
    const prefix = PREFIXES.find((p) => exec(['/usr/bin/security', 'find-generic-password', '-s', p + argv[1]]).code === 0);
    if (!prefix) {
      $.exit(44);
    }
    return prefix + argv[1];
  }
  if (argv[0] === 'get' && argv.length === 3 && FIELDS[argv[2]]) {
    for (const p of PREFIXES) {
      const res = exec(['/usr/bin/security', 'find-generic-password', '-s', p + argv[1]]);
      if (res.code === 0) {
        const items = parse(res.out).filter((it) => Object.keys(it).length > 0);
        return items.length > 0 ? (items[0][FIELDS[argv[2]]] || '') : '';
      }
    }
    $.exit(44);
  }
  console.log(usage);
  $.exit(2);
}

/**
 * osascript 진입점. 결과 문자열이 비어 있으면 아무것도 출력하지 않는다
 * @param {string[]} argv 명령 인자
 */
function run(argv) {
  return main(argv);
}
