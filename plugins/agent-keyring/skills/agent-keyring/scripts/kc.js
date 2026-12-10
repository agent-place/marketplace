// 키체인 keyring/<NAME> 항목의 속성을 읽는다. 암호(값)는 다루지 않는다. macOS 기본 JXA 만 쓴다(Python 불필요).
// 예전 접두어 aisecrets/ (1.3.0) · env/ (1.2.0 이하) 항목도 함께 읽는다(옮기기 전 호환). 같은 이름이 여럿이면 keyring/ · aisecrets/ · env/ 순으로 쓴다
// 사용:
//   osascript -l JavaScript kc.js list               이름 · 사용자 이름 · 웹사이트 · 메모를 탭으로 구분해 출력
//                                                    알릴 것(업데이트 · 변경 내역)이 있으면 update.sh --notice 의 출력을 표준 오류로 덧붙인다
//                                                    동기화 결과(실패 · 승인 대기) 알림은 sync.sh --notice
//                                                    자동 받기: 목록 전에 sync.sh --pull list (마지막 동기화가 하루보다 오래됐으면 받고 15초까지 기다림).
//                                                    거른 목록은 이 PC 에서 먼저 찾아, 있으면 받기를 기다리지 않고 뒤에서 돌리고(KS_PULL_WAIT=0),
//                                                    없으면 list(하루) · miss(1시간) 주기로 받기를 기다려 한 번 더 거른다. 결과는 표준 오류 "== 자동 받기 ==" 아래
//                                                    메모의 만료일이 지났거나 7일 안이면 [agent-keyring 알림] 만료 줄도 표준 오류로 덧붙인다
//                                                    (KS_NOTICE=0 이면 하지 않음. 이름만 쓰는 내부 호출용)
//   osascript -l JavaScript kc.js list [--site 주소] [--match 단어]
//                                                    거른 목록. --site: 웹사이트 호스트가 같거나 한쪽이 다른 쪽의 하위 도메인,
//                                                    --match: 이름 · 사용자 이름 · 웹사이트 · 메모에 든 글자(대소문자 무시). 맞는 항목이 없으면 종료 코드 1
//                                                    (list 단어 = list --match 단어. 만료 알림은 거른 항목만)
//                                                    --any: 웹사이트나 글자 중 하나만 맞아도 됨(한 번에 찾기)
//   osascript -l JavaScript kc.js list --query "자연어 요청" [--top N] [--site 주소] [--match 단어] [--any]
//                                                    순위 검색(search.js, BM25). 이름 · 사용자 이름 · 웹사이트 · 메모의 단어(한글은 두 글자씩)가 많이 맞는 순서로
//                                                    최대 N개(기본 10). --site · --match 는 거르기, --any 와 --site 를 함께 주면 웹사이트가 맞는 항목을 앞에 둔다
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

// 시험용 KS_KEYCHAIN: 기본 키체인 대신 쓸 키체인 파일(pw.zsh · bw.js 와 같음)
const KEYCHAIN = (() => {
  const v = $.NSProcessInfo.processInfo.environment.objectForKey('KS_KEYCHAIN');
  return v.isNil() ? null : v.js;
})();

/** security 명령(뒤에 시험용 키체인 파일을 붙임) */
const sec = (args) => ['/usr/bin/security'].concat(args, KEYCHAIN ? [KEYCHAIN] : []);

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
 * 둘 다 주면 둘 다 맞아야 한다. any 면 하나만 맞아도 된다(웹사이트로도 이름으로도 한 번에 찾기)
 * @param {{name: string, user: string, site: string, memo: string}} it
 * @param {string} site
 * @param {string} match
 * @param {boolean} [any]
 * @return {boolean}
 */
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

/** 이 스크립트가 있는 폴더 */
function selfDir() {
  const path = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).find((x) => /(^|\/)kc\.js$/.test(x)) || '';
  return path.replace(/\/?kc\.js$/, '') || '.';
}

/**
 * 순위 검색(search.js 의 ksSearchRank). 처음 쓸 때 불러온다
 * @return {function(Array, string): Array<{item: Object, score: number}>}
 */
function searchRank() {
  const src = $.NSString.stringWithContentsOfFileEncodingError(`${selfDir()}/search.js`, $.NSUTF8StringEncoding, null);
  if (src.isNil()) {
    throw new Error('search.js 를 찾지 못했습니다');
  }
  return (0, eval)(`(function () {${src.js}\nreturn ksSearchRank;\n})()`);
}

/**
 * 순위 검색으로 고른 이름(점수 순). --match 로 거르고, --site 는 거르기(any 면 웹사이트가 맞는 항목을 앞에)
 * @param {Object} rows 이름 -> 속성
 * @return {string[]}
 */
function rankNames(rows, query, site, match, any, top) {
  const items = Object.keys(rows).sort().map((n) => Object.assign({ name: n }, rows[n])).filter((it) => listMatches(it, any ? '' : site, match));
  const ranked = searchRank()(items, query).map((r) => r.item.name);
  let names = ranked;
  if (any && site) {
    const bySite = new Set(items.filter((it) => listMatches(it, site, '')).map((it) => it.name));
    names = ranked.filter((n) => bySite.has(n)).concat(items.map((it) => it.name).filter((n) => bySite.has(n) && !ranked.includes(n)),
      ranked.filter((n) => !bySite.has(n)));
  }
  return names.slice(0, top);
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

/** 이 스크립트(kc.js)의 경로. 못 찾으면 '' */
function selfPath() {
  return ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).find((a) => /(^|\/)kc\.js$/.test(a)) || '';
}

/**
 * 자동 받기(sync.sh --pull). 결과를 표준 오류로 낸다. KS_NOTICE=0 이면 하지 않는다
 * @param {string} mode list | miss
 * @param {boolean} [noWait] 기다리지 않고 뒤에서 받는다(거른 목록에 찾는 항목이 이미 있을 때)
 * @return {number} 0 받지 않음 · 3 끝남 · 4 뒤에서 계속
 */
function pull(mode, noWait) {
  try {
    const self = selfPath();
    if (noticeOff() || !self) {
      return 0;
    }
    const sync = ['/bin/zsh', self.replace(/kc\.js$/, 'sync.sh'), '--pull', mode];
    const res = exec(noWait ? ['/usr/bin/env', 'KS_PULL_WAIT=0'].concat(sync) : sync);
    if (res.out.trim()) {
      console.log(res.out.trim());
    }
    return res.code === 3 || res.code === 4 ? res.code : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 업데이트 · 변경 내역 알림(update.sh --notice)을 표준 오류로 낸다. 네트워크를 기다리지 않고, 알릴 것이 없으면 아무것도 내지 않는다
 * @param {boolean} pulled 방금 자동 받기를 했으면 true (그 결과에 동기화 알림이 들어 있으므로 sync.sh --notice 는 건너뜀)
 */
function notice(pulled) {
  try {
    if (noticeOff()) {
      return;
    }
    const self = selfPath();
    if (!self) {
      return;
    }
    // 업데이트 · 변경 내역, 그리고 동기화 결과(실패 · 승인 대기)
    (pulled ? ['update.sh'] : ['update.sh', 'sync.sh']).forEach((script) => {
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
 * 키체인의 keyring/ (예전 접두어 포함) 항목을 이름 → 행으로 읽는다. PREFIXES 앞쪽 접두어가 우선
 * @return {Object<string, {prefix: string, user: string, site: string, memo: string, line: string}>}
 */
function readRows() {
  const rows = {};
  parse(exec(sec(['dump-keychain'])).out).forEach((it) => {
    const svc = it.svce || '';
    const prefix = PREFIXES.find((p) => svc.startsWith(p));
    if (!prefix) {
      return;
    }
    const name = svc.slice(prefix.length);
    // 나눠 저장한 조각(<NAME>~2 …)은 본 항목에 딸린 것이라 목록에 넣지 않음. KS_ 는 스킬 내부 항목(Bitwarden API 키 등)이라 넣지 않음
    if (name.includes('~') || name.startsWith('KS_')) {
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
  return rows;
}

/**
 * 명령을 처리한다
 * @param {string[]} argv 명령 인자
 * @return {string} 출력할 문자열
 */
function main(argv) {
  const usage = '사용: kc.js list [--query 요청 [--top N]] [--site 주소] [--match 단어] [--any] | kc.js get NAME user|site|memo | kc.js svc NAME | kc.js legacy';
  if (argv[0] === 'list' || argv[0] === 'legacy') {
    let site = '';
    let match = '';
    let any = false;
    let query = '';
    let top = 10;
    for (let i = 1; argv[0] === 'list' && i < argv.length; i++) {
      if (argv[i] === '--any') {
        any = true;
      } else if (argv[i] === '--query' && i + 1 < argv.length) {
        query = argv[++i];
      } else if (argv[i] === '--top' && i + 1 < argv.length && /^[1-9][0-9]*$/.test(argv[i + 1])) {
        top = Number(argv[++i]);
      } else if ((argv[i] === '--site' || argv[i] === '--match') && i + 1 < argv.length) {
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
    const filtered = Boolean(site || match || query);
    // 자동 받기: 다른 PC 가 올린 항목을 목록 전에 받음. 거른 목록은 이 PC 에서 먼저 찾는다
    let pulled = argv[0] === 'list' && !filtered ? pull('list') : 0;
    let rows = readRows();
    if (argv[0] === 'legacy') {
      return Object.keys(rows).filter((n) => rows[n].prefix !== PREFIX).sort().map((n) => `${n}\t${rows[n].prefix}${n}`).join('\n');
    }
    const filter = () => (query ? rankNames(rows, query, site, match, any, top)
      : Object.keys(rows).sort().filter((n) => listMatches(Object.assign({ name: n }, rows[n]), site, match, any)));
    let names = filter();
    if (filtered && names.length) {
      // 찾는 항목이 있으면 받기(하루 주기)를 기다리지 않고 뒤에서 돌림
      pulled = pull('list', true);
    } else if (filtered) {
      // 없으면 받기를 기다려 한 번 더 거름. 하루 주기가 안 됐으면 1시간 주기(miss)로
      pulled = pull('list') || pull('miss');
      if (pulled === 3) {
        rows = readRows();
        names = filter();
      }
    }
    notice(pulled !== 0);
    if (!noticeOff()) {
      expiryNotes(names.map((n) => ({ name: n, memo: rows[n].memo }))).forEach((l) => console.log(l));
    }
    if (filtered && !names.length) {
      $.exit(1);
    }
    return names.map((n) => rows[n].line).join('\n');
  }
  if (argv[0] === 'svc' && argv.length === 2) {
    const prefix = PREFIXES.find((p) => exec(sec(['find-generic-password', '-s', p + argv[1]])).code === 0);
    if (!prefix) {
      $.exit(44);
    }
    return prefix + argv[1];
  }
  if (argv[0] === 'get' && argv.length === 3 && FIELDS[argv[2]]) {
    for (const p of PREFIXES) {
      const res = exec(sec(['find-generic-password', '-s', p + argv[1]]));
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
