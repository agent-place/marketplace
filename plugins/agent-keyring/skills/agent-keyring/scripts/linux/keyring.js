#!/usr/bin/env node
'use strict';
// agent-keyring 리눅스판 (데스크톱 리눅스 · 화면 없는 서버 · Android Termux). node 18 이상, 외부 모듈 없음.
// 명령은 macOS 스크립트와 같은 이름 · 같은 출력이다. 비밀 값은 출력 · 인자 · 로그에 남기지 않는다
//   list [--site 주소] [--match 단어] [--any] [단어]   이름 · 사용자 이름 · 웹사이트 · 메모(탭 구분). 알림은 표준 오류
//                                               --any: 웹사이트나 글자 중 하나만 맞아도 됨(한 번에 찾기)
//                                               자동 받기: 목록 전에(마지막 동기화가 하루보다 오래됐으면) · 거른 목록이 비면(1시간에 한 번까지) 동기화하고
//                                               15초까지 기다려 결과를 표준 오류 "== 자동 받기 ==" 아래에 낸다(autoPull). with 도 없는 항목이면 같게.
//                                               거른 목록에 찾는 항목이 이미 있으면 기다리지 않고 뒤에서 받는다
//   get NAME user|site|memo                    속성 하나. 없으면 종료 코드 44
//   save [keyring/NAME] [사용자 이름] [웹사이트] [메모]
//                                               입력창(TUI)을 사용자가 보는 터미널에 띄워 받는다(lib/launch.js).
//                                               띄울 터미널이 없으면 종료 코드 3 과 사용자가 직접 실행할 명령
//   rename OLD NEW · delete NAME               이름 변경 · 삭제 (자동 동기화를 켰으면 끝난 뒤 동기화)
//   with NAME[:칸+칸][,NAME...] 명령 [인자...]  고른 칸만 환경 변수(<NAME>_USER · _PW · _URL · _MEMO)로 넣고 명령 하나 실행
//   sync [--approve <키|이름>] [--remove <키|이름>] | sync --notice
//   setup                                       셋업 입력창 → 저장하면 동기화
//   gh-login [--check | --relogin] [호스트]     동기화용 GitHub 로그인(토큰은 keyring/KS_GH_TOKEN)
//   git-cred NAME get                           git 자격 증명 도우미(동기화가 등록)
//   tui <요청 파일>                             (내부) 보이는 터미널에서 입력창을 실행
//   store                                       쓰는 저장소 종류
//   import [--file 파일]... scan | apply [--remove-source (--backup | --no-backup)] 번호[=이름] ...
//                                               평문 파일(.env · ~/.netrc · ~/.pgpass · ~/.aws/credentials · ~/.git-credentials)의 값을 옮김 (lib/importer.js)
//   migrate [--dry-run]                         예전 접두어(aisecrets/ · env/) 항목 옮기기. 리눅스판은 처음부터 keyring/ 만 써서 대상이 없다
//   update [--check | --notice | --refresh]     업데이트 확인 · 적용 · 알림 (lib/update.js). 목록이 --notice 를 부른다
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const C = require('./lib/common');
const { openStore, describeStore } = require('./lib/store');
const { syncFolder, SyncFail, deviceInfo } = require('./lib/sync');
const { makeJob, cleanup, runVisible } = require('./lib/launch');

const SELF = __filename;
const NODE = process.execPath;

function out(s) {
  process.stdout.write(`${s}\n`);
}

function err(s) {
  process.stderr.write(`${s}\n`);
}

/** 이 명령을 사용자가 자기 터미널에서 칠 수 있는 형태로 */
function selfCommand(args) {
  return [NODE, SELF].concat(args).map(C.shq).join(' ');
}

// ── 목록 · 조회 ──────────────────────────────────────────────

async function cmdList(args) {
  let site = '';
  let match = '';
  let any = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--any') {
      any = true;
    } else if ((args[i] === '--site' || args[i] === '--match') && i + 1 < args.length) {
      if (args[i] === '--site') {
        site = args[++i];
      } else {
        match = args[++i];
      }
    } else if (!args[i].startsWith('-') && !match) {
      match = args[i];
    } else {
      out('사용: keyring.js list [--site 주소] [--match 단어] [--any]');
      return 2;
    }
  }
  const notice = process.env.KS_NOTICE !== '0';
  const filtered = Boolean(site || match);
  const read = () => {
    const store = openStore();
    let rows;
    try {
      rows = store.list();
    } catch (e) {
      // Bitwarden 잠금 해제가 필요하면 알림 줄로 내고 빈 목록(macOS kc.js 와 같음)
      if (e.ksCode !== 4) {
        throw e;
      }
      err(`[agent-keyring 알림] ${e.message}`);
      return [];
    }
    (store.notes || []).forEach(err);
    return rows.filter((r) => C.listMatches(r, site, match, any));
  };
  let pulled = 0;
  let rows;
  if (!filtered) {
    // 자동 받기: 다른 PC 가 올린 항목을 목록 전에 받음
    pulled = notice ? await autoPull('list') : 0;
    rows = read();
  } else {
    // 거른 목록은 이 PC 에서 먼저 찾는다. 있으면 받기(하루 주기)를 기다리지 않고 뒤에서 돌린다
    rows = read();
    if (notice && rows.length) {
      pulled = await autoPull('list', true);
    } else if (notice) {
      // 없으면 받기를 기다려 한 번 더 거름. 하루 주기가 안 됐으면 1시간 주기(miss)로
      pulled = (await autoPull('list')) || (await autoPull('miss'));
      if (pulled === 3) {
        rows = read();
      }
    }
  }
  if (notice) {
    // 방금 받았으면 그 결과에 동기화 알림이 들어 있음
    await updateNotice();
    if (!pulled) {
      syncNotice().forEach(err);
    }
    C.expiryNotes(rows).forEach(err);
  }
  rows.forEach((r) => out([r.name, r.user, r.site, r.memo].join('\t')));
  return (site || match) && !rows.length ? 1 : 0;
}

function cmdGet(args) {
  const fields = { user: 'user', site: 'site', memo: 'memo' };
  if (args.length !== 2 || !fields[args[1]]) {
    out('사용: keyring.js get NAME user|site|memo');
    return 2;
  }
  const it = openStore().get(C.nameOf(args[0]), false);
  if (!it) {
    return 44;
  }
  out(it[fields[args[1]]] || '');
  return 0;
}

// ── 저장 · 이름 변경 · 삭제 ──────────────────────────────────

/**
 * 보이는 터미널(tmux 새 창 · 터미널 앱)은 그 서버 · 앱의 환경으로 명령을 실행하므로, 이 명령과 같은 저장소 · 설정을 쓰도록
 * 넘길 환경 변수. 저장소 위치(HOME · XDG) · Secret Service 연결(DBUS) · PATH · KS_ 설정만 넘긴다(다른 비밀이 든 변수는 넘기지 않음)
 */
function screenEnv() {
  const keep = ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'PATH'];
  const env = {};
  Object.keys(process.env).forEach((k) => {
    if (keep.includes(k) || (k.startsWith('KS_') && !k.startsWith('KS_TUI_'))) {
      env[k] = process.env[k];
    }
  });
  return env;
}

/** 입력창 종류(save · setup · bitwarden)에 맞는 화면 함수 */
function screenFor(screens, kind) {
  return kind === 'save' ? screens.saveScreen : kind === 'bitwarden' ? screens.bitwardenScreen : screens.setupScreen;
}

/** 입력창을 띄운다. 터미널에 붙어 있으면 그 자리에서, 아니면 사용자가 보는 터미널에 */
async function showScreen(kind, req, manualArgs) {
  if (process.stdin.isTTY && process.stdout.isTTY) {
    const store = openStore();
    const screens = require('./lib/screens');
    return screenFor(screens, kind)(req, store);
  }
  const job = makeJob(Object.assign({ kind, env: screenEnv() }, req));
  try {
    const r = runVisible(job, [NODE, SELF, 'tui', job.req], kind === 'save' ? '키링 저장' : kind === 'bitwarden' ? '키링 Bitwarden 셋업' : '키링 셋업');
    if (r.result) {
      return r.result;
    }
    if (r.how === 'timeout') {
      return { status: 'error', message: `입력을 ${process.env.KS_TUI_TIMEOUT || 600}초 안에 마치지 못함` };
    }
    return {
      status: 'no-terminal',
      message: `입력창을 띄울 터미널을 찾지 못함${r.tried && r.tried.length ? ` (시도: ${r.tried.join(', ')})` : ''}. `
        + `사용자가 자기 터미널에서 직접 실행: ${selfCommand(manualArgs)}`,
    };
  } finally {
    cleanup(job);
  }
}

async function cmdSave(args) {
  let title = (args[0] || 'keyring/').replace(/^(env|aisecrets)\//, 'keyring/');
  const name = C.nameOf(title);
  let user = args[1] || '';
  let site = args[2] || '';
  let memo = args[3] || '';
  const old = name ? openStore().get(name, false) : null;
  if (old) {
    user = user || old.user;
    site = site || old.site;
    memo = memo || old.memo;
  }
  if (!/^keyring\//.test(title)) {
    title = `keyring/${title}`;
  }
  const r = await showScreen('save', { title, user, site, memo }, ['save', title, user, site, memo]);
  if (r.status === 'cancel') {
    out('취소됨');
    return 1;
  }
  if (r.status !== 'saved') {
    out(r.message || '저장하지 못함');
    return r.status === 'no-terminal' ? 3 : 1;
  }
  out(`제목: ${r.title}`);
  out(`사용자 이름: ${r.user}`);
  out(`웹사이트: ${r.site}`);
  out(`메모: ${r.memo}`);
  out(`암호 길이: ${r.pwLength}`);
  await autoSync();
  return 0;
}

async function cmdRename(args) {
  const [oldName, newName] = [C.nameOf(args[0]), C.nameOf(args[1])];
  if (!oldName || !newName) {
    out('사용: keyring.js rename OLD NEW');
    return 2;
  }
  if (!C.NAME_RE.test(newName)) {
    out(`이름 규칙에 맞지 않음: ${newName}`);
    return 1;
  }
  const store = openStore();
  if (store.get(newName, false)) {
    out(`이미 있음: ${newName}`);
    return 1;
  }
  const it = store.get(oldName, true);
  if (!it) {
    out(`없음: ${oldName}`);
    return 1;
  }
  try {
    store.save(newName, { user: it.user, pw: it.pw, site: it.site, memo: it.memo });
  } catch (e) {
    out(`새 이름 저장 실패, 기존 항목 유지: ${e.message}`);
    return 1;
  }
  store.remove(oldName);
  out(`변경됨: keyring/${oldName} -> keyring/${newName}`);
  await autoSync();
  return 0;
}

async function cmdDelete(args) {
  const name = C.nameOf(args[0]);
  if (!name) {
    out('사용: keyring.js delete NAME');
    return 2;
  }
  const store = openStore();
  if (!store.get(name, false)) {
    return 44;
  }
  store.remove(name);
  out(`삭제됨: keyring/${name}`);
  await autoSync();
  return 0;
}

// ── 명령 하나에 값 넣기 ─────────────────────────────────────

async function cmdWith(args) {
  if (args.length < 2) {
    err('사용: keyring.js with NAME[:칸+칸][,NAME...] 명령 [인자...]');
    return 2;
  }
  const specs = args[0].split(',').filter(Boolean);
  if (!specs.length) {
    err('항목 이름이 필요함 (예: JIRA, GITHUB:PW, JIRA,DB:USER+PW)');
    return 44;
  }
  const store = openStore();
  const env = Object.assign({}, process.env);
  for (const spec of specs) {
    const [name, f] = spec.split(':');
    const fields = f === undefined ? ['USER', 'PW', 'URL'] : f.toUpperCase().split('+').filter(Boolean);
    if (!C.NAME_RE.test(name) || name.startsWith('KS_')) {
      err(`쓸 수 없는 이름: ${name}`);
      return 44;
    }
    if (!fields.length) {
      err(`칸이 비어 있음: ${spec}`);
      return 44;
    }
    const bad = fields.find((x) => !['USER', 'PW', 'URL', 'MEMO'].includes(x));
    if (bad) {
      err(`모르는 칸: ${bad} (USER · PW · URL · MEMO)`);
      return 44;
    }
    let it = store.get(name, fields.includes('PW'));
    // 없으면 자동 받기(다른 PC 가 막 올렸을 수 있음) 뒤 한 번 더 찾음. 받기 결과는 표준 오류로
    if (!it && process.env.KS_NOTICE !== '0' && (await autoPull('miss')) === 3) {
      it = store.get(name, fields.includes('PW'));
    }
    if (!it) {
      err(`없음: keyring/${name}`);
      return 44;
    }
    fields.forEach((x) => {
      if (x === 'USER') {
        env[`${name}_USER`] = it.user;
      } else if (x === 'PW') {
        env[`${name}_PW`] = it.pw;
      } else if (x === 'URL' && it.site) {
        env[`${name}_URL`] = it.site;
      } else if (x === 'MEMO' && it.memo) {
        env[`${name}_MEMO`] = it.memo;
      }
    });
  }
  const r = spawnSync(args[1], args.slice(2), { stdio: 'inherit', env });
  if (r.error) {
    err(`실행하지 못함: ${args[1]} (${r.error.code || r.error.message})`);
    return 127;
  }
  return r.status === null ? 128 + (os.constants.signals[r.signal] || 1) : r.status;
}

// ── 동기화 ────────────────────────────────────────────────

function syncLogFile() {
  return path.join(C.confDir(), 'last-sync.log');
}

/** 마지막 동기화 결과에서 알릴 것(실패 · 승인 대기 · 승인 요청). sync.sh --notice 와 같은 규칙 */
function syncNotice() {
  const c = C.readConfig();
  const method = c.sync && c.sync.method;
  if (!method || method === 'none') {
    return [];
  }
  let lines;
  try {
    lines = fs.readFileSync(syncLogFile(), 'utf8').replace(/\n$/, '').split('\n');
  } catch (e) {
    return [];
  }
  const m = (lines[lines.length - 1] || '').match(/^== 결과: 종료 코드 (\d+) · (\S+) ==$/);
  if (!m) {
    return [];
  }
  const res = [];
  const body = lines.slice(0, -1);
  let reason = '';
  const waitNote = (d) => `[agent-keyring 알림] 동기화 승인 대기 중입니다. 승인된 PC 에서 승인한 뒤 다시 동기화하면 항목을 받습니다 (${d})`;
  const reqNote = (d) => `[agent-keyring 알림] 동기화 승인 요청이 있습니다. "키링 동기화해줘" 로 확인하십시오 (${d})`;
  // 끝 안내의 제목 줄 다음에 오는 들여쓴 기기 줄을 알림으로 냄(번호 · 주의 줄 제외). 2.3.x 이하가 남긴 기록 형식도 읽음
  let mode = '';
  body.forEach((l) => {
    if (/^동기화 승인 대기 .*건$/.test(l)) {
      mode = 'wait';
    } else if (/^동기화 승인 요청 .*건$/.test(l)) {
      mode = 'req';
    } else if (l.startsWith('  ')) {
      const d = l.trimStart().replace(/^[0-9]+\. /, '');
      if (d.startsWith('주의:')) {
        return;
      }
      if (mode === 'wait') {
        res.push(waitNote(d));
      } else if (mode === 'req') {
        res.push(reqNote(d));
      }
    } else if (l.startsWith('승인 대기(이 PC): ')) {
      res.push(waitNote(l.slice(l.indexOf(': ') + 2)));
    } else if (l.startsWith('승인 대기: ')) {
      res.push(reqNote(l.slice('승인 대기: '.length)));
    } else if (l.startsWith('실패: ')) {
      mode = '';
      reason = l.slice('실패: '.length);
    } else {
      mode = '';
    }
  });
  if (Number(m[1]) !== 0) {
    if (!reason) {
      reason = body.slice().reverse().find((l) => l.trim()) || '';
    }
    res.push(`[agent-keyring 알림] 동기화하지 못했습니다 (${m[2]}): ${reason}`);
  }
  return res;
}

/** 업데이트 · 변경 내역 알림(update --notice)을 표준 오류로. 네트워크를 기다리지 않고, 실패해도 목록은 그대로 */
async function updateNotice() {
  try {
    await require('./lib/update').runUpdate(['--notice'], err, () => {}, [NODE, SELF]);
  } catch (e) {
    // 알림은 덧붙는 것
  }
}

/**
 * 명령이 모두 있으면 참. 없고 Termux 면 pkg 로 자동 설치(sudo 가 필요 없음, macOS 의 Homebrew 자동 설치와 같음).
 * 그 밖의 리눅스는 설치하지 않는다(관리자 권한이 필요해 사용자에게 안내)
 */
function ensurePkg(pkg, cmds) {
  if (cmds.every((c) => C.which(c))) {
    return true;
  }
  if (!C.isTermux() || !C.which('pkg') || process.env.KS_NO_INSTALL === '1') {
    return false;
  }
  C.run('pkg', ['install', '-y', pkg], '', { stdio: ['ignore', 'ignore', 'ignore'], timeout: 300000 });
  return cmds.every((c) => C.which(c));
}

/** age · age-keygen 이 있으면 '' , 없으면 까닭. install 이면 Termux 에서 자동 설치를 시도 */
function ageMissing(install = true) {
  if (install ? ensurePkg('age', ['age', 'age-keygen']) : C.which('age') && C.which('age-keygen')) {
    return '';
  }
  return '동기화에 age 1.3 이상이 필요합니다 (양자 내성 키). Termux 는 pkg install age 로 설치하고, '
    + '그 밖의 리눅스는 https://github.com/FiloSottile/age/releases 의 linux 파일을 받아 PATH 에 두십시오.';
}

/**
 * 이 PC 의 동기화 age 키(양자 내성)를 준비한다. 없으면 만들고, 예전 형식(X25519)이면 바꾼다(sync-base.age 도 지움)
 * @return {{ok: boolean, created: boolean, pub: string, note: string}}
 */
function ensureAgeKey(store) {
  const name = deviceInfo().name;
  const old = store.get('KS_AGE_KEY', true);
  if (old && old.pw.startsWith('AGE-SECRET-KEY-PQ-')) {
    return { ok: true, created: false, pub: '', note: `${name} 의 동기화 키가 있습니다.` };
  }
  // age-keygen 은 -pq 없이는 X25519 키를 만든다(age 1.3 도 같음). -pq 를 모르는 1.2 이하는 빈 출력
  const secret = (C.run('age-keygen', ['-pq']).out.split('\n').find((l) => l.startsWith('AGE-SECRET-KEY-PQ-')) || '').trim();
  const pub = secret ? C.run('age-keygen', ['-y'], `${secret}\n`).out.trim() : '';
  if (!secret || !pub.startsWith('age1pq1')) {
    return { ok: false, created: false, pub: '', note: 'age 1.3 이상이 필요합니다 (양자 내성 키). age 를 올린 뒤 다시 실행하십시오.' };
  }
  try {
    store.save('KS_AGE_KEY', { user: os.hostname().split('.')[0] || 'linux', pw: secret, site: '', memo: 'agent-keyring 동기화용 age 비밀 키(양자 내성). 환경 변수, 동기화 대상 아님' });
  } catch (e) {
    return { ok: false, created: false, pub: '', note: `키를 저장소에 저장하지 못했습니다 (${e.message}).` };
  }
  if (old) {
    fs.rmSync(path.join(C.confDir(), 'sync-base.age'), { force: true });
  }
  const note = old
    ? `${name} 의 동기화 키를 양자 내성 키로 바꿨습니다. 예전 형식 키는 버렸습니다 (${pub.slice(0, 16)}…).`
    : `${name} 의 양자 내성 동기화 키를 만들었습니다 (${pub.slice(0, 16)}…).`;
  return { ok: true, created: true, pub, note };
}

/** GitHub 저장소가 공개 저장소면 '<계정>/<저장소>', 아니면 '' (로그인 없이 GitHub API 로 확인) */
async function githubPublic(url) {
  const m = String(url).match(/^(https:\/\/([^/@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/);
  if (!m) {
    return '';
  }
  const repo = `${m[3]}/${m[4].replace(/\.git$/, '')}`;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10000);
    const res = await fetch(`${process.env.KS_GITHUB_API || 'https://api.github.com'}/repos/${repo}`, { headers: { Accept: 'application/vnd.github+json' }, signal: ctl.signal });
    clearTimeout(t);
    return res.status === 200 ? repo : '';
  } catch (e) {
    return '';
  }
}

function httpsHost(url) {
  const m = String(url).match(/^https:\/\/([^/@]+@)?([A-Za-z0-9.-]+(:[0-9]+)?)\//);
  return m ? m[2] : '';
}

/**
 * 동기화 본체. say 로 줄을 낸다. 종료 코드를 돌려준다
 */
async function syncBody(args, say) {
  const approve = [];
  const remove = [];
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--(approve|remove)(?:=(.*))?$/);
    if (!m) {
      say(`모르는 인자입니다: ${args[i]}`);
      return 2;
    }
    let val = m[2];
    if (val === undefined) {
      if (i + 1 >= args.length) {
        say('사용법: keyring.js sync [--approve <키|이름>] [--remove <키|이름>]');
        return 2;
      }
      val = args[++i];
    }
    val.split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => (m[1] === 'approve' ? approve : remove).push(x));
  }
  const confFile = path.join(C.confDir(), 'config.json');
  if (!fs.existsSync(confFile)) {
    say('설정 파일이 없습니다. 셋업을 먼저 실행하십시오.');
    return 1;
  }
  const c = C.readConfig();
  const s = c.sync || {};
  const method = s.method || '';
  if (!method || method === 'none') {
    say('동기화가 꺼져 있습니다. 셋업에서 방식을 고르십시오.');
    return 0;
  }
  const missing = ageMissing();
  if (missing) {
    say(`실패: ${missing}`);
    return 1;
  }
  const store = openStore();
  const key = ensureAgeKey(store);
  if (!key.ok) {
    say(`실패: ${deviceInfo().name} 의 동기화 키를 준비하지 못했습니다. ${key.note}`);
    return 1;
  }
  if (key.created) {
    say(key.note);
  }
  const identity = store.get('KS_AGE_KEY', true).pw;
  const base = path.join(C.confDir(), 'sync-base.age');
  // 끝 안내(승인 대기 · 승인 요청)는 받아 두었다가 올리기에 성공한 뒤 맨 끝에 출력한다(마지막 줄이 질문이 되게)
  let tail = '';
  const merge = (dir) => {
    tail = '';
    fs.rmSync(`${base}.new`, { force: true });
    if (fs.existsSync(base)) {
      fs.copyFileSync(base, `${base}.new`);
    }
    const filter = process.env.KS_SYNC_FILTER ? new RegExp(process.env.KS_SYNC_FILTER) : null;
    try {
      const r = syncFolder({ dir, baseFile: `${base}.new`, approve, remove, store, identity, filter });
      if (r.log.trim()) {
        say(r.log);
      }
      tail = r.tail;
      return true;
    } catch (e) {
      say(e instanceof SyncFail ? `실패: ${e.message}` : `실패: ${e.message}`);
      return false;
    }
  };
  const commitBase = () => {
    if (fs.existsSync(`${base}.new`)) {
      fs.renameSync(`${base}.new`, base);
    }
  };
  // 승인 대기면 끝 안내만, 아니면 완료 줄 뒤에 끝 안내(승인 요청 · 승인한 PC 안내)를 붙임. 마지막 줄은 질문
  const finish = () => {
    if (tail.startsWith('동기화 승인 대기 ')) {
      say(tail);
      return 0;
    }
    say('동기화를 마쳤습니다.');
    if (tail) {
      say('');
      say(tail);
    }
    return 0;
  };

  if (method === 'folder' || method === 'gdrive' || method === 'icloud') {
    const folder = s.folder || '';
    if (!folder) {
      say('동기화 폴더가 비어 있습니다. 셋업에서 고르십시오.');
      return 1;
    }
    fs.mkdirSync(folder, { recursive: true });
    if (!merge(folder)) {
      return 1;
    }
    commitBase();
    return finish();
  }
  if (method !== 'git') {
    say(`알 수 없는 동기화 방식입니다: ${method}`);
    return 1;
  }
  const g = s.git || {};
  const url = g.url || '';
  const branch = g.branch || 'main';
  let auth = g.auth || (g.credential ? 'keyring' : 'system');
  if (!url) {
    say('git 저장소 주소가 비어 있습니다. 셋업에서 고르십시오.');
    return 1;
  }
  const pubRepo = await githubPublic(url);
  if (pubRepo) {
    say(`실패: 동기화 저장소 ${pubRepo} 가 공개 저장소입니다. 비공개로 바꾼 뒤 동기화하십시오 `
      + '(GitHub 저장소 Settings → General → Danger Zone → Change visibility).');
    return 1;
  }
  const repo = path.join(C.confDir(), 'sync-repo');
  const gitArgs = ['-C', repo];
  let cred = g.credential || '';
  if (auth === 'token' || auth === 'gh' || auth === 'keyring') {
    if (auth === 'token') {
      cred = 'KS_GIT_TOKEN';
      if (!store.get(cred, false)) {
        say('git 토큰이 없습니다. 셋업에서 토큰을 입력하십시오.');
        return 1;
      }
    } else if (auth === 'gh') {
      const host = httpsHost(url);
      if (!host) {
        say(`GitHub 로그인(gh) 방식은 https 주소만 씁니다 (예: https://github.com/<계정>/<저장소>.git): ${url}`);
        return 1;
      }
      cred = 'KS_GH_TOKEN';
      const t = store.get(cred, false);
      if (!t || t.site !== `https://${host}`) {
        say(`GitHub 로그인 필요 (${host}). 셋업에서 로그인하십시오.`);
        return 1;
      }
    }
    if (!C.NAME_RE.test(cred)) {
      say(`인증 항목 이름이 규칙에 맞지 않습니다: ${cred}`);
      return 1;
    }
    if (!store.get(cred, false)) {
      say(`인증 항목이 없습니다: keyring/${cred}`);
      return 1;
    }
    if ([NODE, SELF].some((p) => p.includes("'"))) {
      say(`node · 스킬 경로에 ' 가 있어 git 인증 도우미를 등록하지 못했습니다: ${SELF}`);
      return 1;
    }
    // 토큰은 git 이 요청할 때 git-cred 가 저장소에서 읽어 줌. 다른 자격 증명 도우미는 쓰지 않음
    gitArgs.push('-c', 'credential.helper=', '-c', `credential.helper=!${C.shq(NODE)} ${C.shq(SELF)} git-cred ${cred}`);
  } else if (auth !== 'system') {
    say(`알 수 없는 git 인증 방식입니다: ${auth}`);
    return 1;
  }
  const genv = Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0' });
  const git = (a, input) => C.run('git', gitArgs.concat(a), input, { env: genv });
  if (!C.which('git')) {
    say('실패: git 이 없습니다. git 을 설치한 뒤 다시 동기화하십시오.');
    return 1;
  }
  if (!fs.existsSync(path.join(repo, '.git'))) {
    fs.mkdirSync(repo, { recursive: true });
    C.run('git', ['-C', repo, 'init', '-q']);
    C.run('git', ['-C', repo, 'remote', 'add', 'origin', url]);
    C.run('git', ['-C', repo, 'config', 'user.name', 'agent-keyring']);
    C.run('git', ['-C', repo, 'config', 'user.email', `agent-keyring@${os.hostname().split('.')[0]}`]);
  }
  C.run('git', ['-C', repo, 'remote', 'set-url', 'origin', url]);
  // macOS · Windows 와 같은 저장소를 쓰므로 파일을 바이트 그대로 주고받게 고정
  ['core.autocrlf=false', 'core.eol=lf', 'core.safecrlf=false', 'core.filemode=false', 'core.quotepath=false',
    'core.precomposeunicode=true', 'commit.gpgsign=false'].forEach((kv) => {
    const i = kv.indexOf('=');
    C.run('git', ['-C', repo, 'config', kv.slice(0, i), kv.slice(i + 1)]);
  });
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (git(['ls-remote', '--exit-code', '--heads', 'origin', branch]).code === 0) {
      if (git(['fetch', '-q', 'origin', branch]).code !== 0) {
        say('git 저장소에서 받지 못했습니다. 권한 · 네트워크를 확인한 뒤 다시 동기화하십시오.');
        return 1;
      }
      git(['checkout', '-q', '-B', branch, 'FETCH_HEAD']);
      git(['reset', '-q', '--hard', 'FETCH_HEAD']);
    } else if (git(['rev-parse', '--verify', '-q', 'HEAD']).code !== 0) {
      git(['checkout', '-q', '--orphan', branch]);
    }
    if (!merge(repo)) {
      return 1;
    }
    git(['add', '-A']);
    if (git(['diff', '--cached', '--quiet']).code === 0) {
      commitBase();
      break;
    }
    git(['commit', '-q', '--no-verify', '-m', `sync: ${os.hostname().split('.')[0]} ${C.nowIso()}`]);
    if (git(['push', '-q', '--no-verify', 'origin', `HEAD:refs/heads/${branch}`]).code === 0) {
      commitBase();
      break;
    }
    fs.rmSync(`${base}.new`, { force: true });
    if (attempt === 2) {
      say('git 저장소에 올리지 못했습니다. 권한 · 네트워크를 확인한 뒤 다시 동기화하십시오.');
      return 1;
    }
  }
  return finish();
}

/**
 * 동기화. 출력을 화면과 last-sync.log 에 함께 남기고 끝에 "== 결과: 종료 코드 N · <UTC 시각> ==" 를 붙인다
 * (다른 동기화가 진행 중이라 멈춘 때는 기록하지 않음)
 */
async function cmdSync(args) {
  if (args[0] === '--notice') {
    syncNotice().forEach(out);
    return 0;
  }
  const lines = [];
  const say = (s) => {
    out(s);
    lines.push(s);
  };
  const dir = C.ensureDir(C.confDir());
  const lockDir = path.join(dir, 'sync.lock');
  if (!C.lock(lockDir, Number(process.env.KS_SYNC_LOCK_WAIT || 60))) {
    say(`다른 동기화가 진행 중입니다 (${lockDir}). 끝난 뒤 다시 실행하십시오.`);
    return 1;
  }
  let code;
  try {
    // Bitwarden 저장소: 키링 동기화(age · git · 폴더) 대신 Bitwarden 금고를 받는다
    code = C.readConfig().store === 'bitwarden' ? await bitwardenPull(say) : await syncBody(args, say);
  } catch (e) {
    say(`실패: ${e.message}`);
    code = 1;
  } finally {
    C.unlock(lockDir);
  }
  lines.push(`== 결과: 종료 코드 ${code} · ${C.nowIso()} ==`);
  C.writeFileAtomic(syncLogFile(), lines.join('\n') + '\n', 0o600);
  return code;
}

/**
 * 자동 받기. macOS sync.sh --pull 과 같은 규칙. list 는 목록 전, miss 는 찾는 항목이 없을 때 부른다.
 * 자동 동기화가 켜져 있고, 진행 중인 동기화가 없고, 마지막 동기화(또는 받기 시작)가 list 는 KS_PULL_EVERY 분(기본 1440, 하루), miss 는 KS_PULL_MISS 분(기본 60)보다
 * 오래됐으면 동기화를 따로 떠 있는 프로세스로 시작하고 KS_PULL_WAIT 초(기본 15)까지 기다린다. 결과는 표준 오류 "== 자동 받기 ==" 아래.
 * 시간 안에 끝나지 않으면 그 프로세스는 뒤에서 계속한다(출력은 파일로만 보내 부른 쪽의 출력 파이프를 붙잡지 않음)
 * noWait 면 기다리지 않고 뒤에서 받는다(거른 목록에 찾는 항목이 이미 있을 때. 결과는 다음 목록 때 알림)
 * @return {Promise<number>} 0 받지 않음 · 3 끝남 · 4 뒤에서 계속
 */
async function autoPull(mode, noWait) {
  const conf = C.readConfig();
  const s = conf.sync || {};
  // Bitwarden 저장소는 동기화 설정과 상관없이 받는다(sync 가 Bitwarden 금고를 받음)
  if (conf.store !== 'bitwarden' && (!s.method || s.method === 'none' || s.autoPush === false)) {
    return 0;
  }
  const dir = C.ensureDir(C.confDir());
  if (fs.existsSync(path.join(dir, 'sync.lock'))) {
    return 0;
  }
  const every = 60 * Number(mode === 'miss' ? process.env.KS_PULL_MISS || 60 : process.env.KS_PULL_EVERY || 1440);
  const started = path.join(dir, 'last-sync.started');
  for (const f of [syncLogFile(), started]) {
    try {
      if (Date.now() - fs.statSync(f).mtimeMs < every * 1000) {
        return 0;
      }
    } catch (e) {
      // 없으면 오래된 것으로 봄
    }
  }
  fs.writeFileSync(started, '');
  const outFile = path.join(dir, 'pull.out');
  const fd = fs.openSync(outFile, 'w', 0o600);
  const child = spawn(NODE, [SELF, 'sync'], { detached: true, stdio: ['ignore', fd, fd], env: process.env });
  fs.closeSync(fd);
  const wait = noWait ? 0 : Number(process.env.KS_PULL_WAIT || 15);
  const done = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), wait * 1000);
    child.on('exit', () => {
      clearTimeout(t);
      resolve(true);
    });
    child.on('error', () => {
      clearTimeout(t);
      resolve(true);
    });
  });
  err('== 자동 받기 ==');
  if (!done) {
    child.unref();
    err(noWait
      ? '뒤에서 받고 있습니다 (결과는 다음 목록 때 알립니다).'
      : `${wait}초 안에 끝나지 않아 뒤에서 계속합니다 (결과는 다음 목록 때 알립니다).`);
    return 4;
  }
  let text = '';
  try {
    text = fs.readFileSync(outFile, 'utf8');
    fs.unlinkSync(outFile);
  } catch (e) {
    text = '';
  }
  if (text) {
    process.stderr.write(text.endsWith('\n') ? text : `${text}\n`);
  }
  return 3;
}

/**
 * Bitwarden 금고 받기(sync 의 Bitwarden 저장소 경로). 오류는 "실패:" 줄로 남겨 목록 알림이 읽게 한다
 * @return {Promise<number>} 종료 코드
 */
async function bitwardenPull(say) {
  const bw = require('./lib/bitwarden');
  try {
    (await bw.pull(require('./lib/store').openBaseStore())).forEach(say);
    return 0;
  } catch (e) {
    if (!e.ksCode) {
      throw e;
    }
    say(`실패: ${e.message}`);
    return e.ksCode;
  }
}

// ── Bitwarden 저장소 ────────────────────────────────────────

/**
 * bitwarden setup | unlock | off | pull | status
 *   setup: 입력창(서버 주소 · API 키 · 마스터 암호)으로 잠금을 풀고 저장소를 Bitwarden 으로 바꾼다. 값은 입력창 안에서만 쓴다
 *   unlock: 표준 입력의 마스터 암호로 잠금 해제(셋업을 마친 뒤 다시 잠금 해제할 때 · 시험용)
 *   off: 저장소를 바탕 저장소(Secret Service · 암호화 파일)로 되돌린다. API 키 · 사용자 키는 지우지 않는다
 */
async function cmdBitwarden(args) {
  const bw = require('./lib/bitwarden');
  const sub = args[0];
  const base = require('./lib/store').openBaseStore();
  if (sub === 'setup') {
    const c = C.readConfig();
    const api = base.get('KS_BW_API', false);
    const r = await showScreen('bitwarden', { server: (c.bitwarden || {}).server || 'https://vault.bitwarden.com', clientId: api ? api.user : '' }, ['bitwarden', 'setup']);
    if (r.status === 'cancel') {
      out('취소됨');
      return 1;
    }
    if (r.status !== 'saved') {
      out(r.message || '셋업하지 못함');
      return r.status === 'no-terminal' ? 3 : 1;
    }
    out(r.message);
    out('저장소를 Bitwarden 으로 바꿨습니다.');
    return 0;
  }
  if (sub === 'unlock') {
    const pw = fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
    out(await bw.unlock(base, pw));
    return 0;
  }
  if (sub === 'off') {
    bw.setStore('keychain');
    out('저장소를 바탕 저장소로 바꿨습니다. Bitwarden 항목은 쓰지 않습니다.');
    return 0;
  }
  if (sub === 'pull') {
    return cmdSync([]);
  }
  if (sub === 'status') {
    const c = C.readConfig();
    let v = null;
    try {
      v = bw.loadVault();
    } catch (e) {
      v = null;
    }
    const unlocked = Boolean(base.get('KS_BW_KEY', false));
    out(`저장소: ${c.store === 'bitwarden' ? 'Bitwarden' : '바탕 저장소'}`);
    out(`서버: ${(c.bitwarden || {}).server || '-'}`);
    out(`계정: ${v ? v.email : '-'}`);
    out(`잠금 해제: ${unlocked ? '됨' : '안 됨'}`);
    out(`마지막으로 받은 시각: ${v ? v.fetched : '-'}`);
    return 0;
  }
  out('사용: keyring.js bitwarden setup | unlock | off | pull | status');
  return 2;
}

/** 셋업에서 자동 동기화를 켰으면 동기화를 마치고 결과를 붙인다. 실패해도 부른 명령의 결과는 바꾸지 않음 */
async function autoSync() {
  const s = C.readConfig().sync || {};
  if (!s.method || s.method === 'none' || s.autoPush === false) {
    return;
  }
  out('== 자동 동기화 ==');
  await cmdSync([]);
}

// ── 셋업 · GitHub 로그인 ────────────────────────────────────

async function cmdSetup() {
  const r = await showScreen('setup', { hasAge: !ageMissing(false) || (C.isTermux() && !!C.which('pkg')) }, ['setup']);
  if (r.status === 'cancel') {
    out('취소됨');
    return 1;
  }
  if (r.status !== 'saved') {
    out(r.message || '셋업하지 못함');
    return r.status === 'no-terminal' ? 3 : 1;
  }
  const store = openStore();
  const c = C.readConfig();
  const s = c.sync || {};
  const method = s.method || 'none';
  let ageNote = '필요 없음';
  if (method !== 'none') {
    const missing = ageMissing();
    if (missing) {
      ageNote = missing;
    } else {
      const k = ensureAgeKey(store);
      ageNote = k.note;
      if (k.created) {
        c.device = { name: os.hostname().split('.')[0], agePublicKey: k.pub };
        C.writeConfig(c);
      }
    }
  }
  let ghNote = '';
  if (method === 'git' && s.git && s.git.auth === 'gh') {
    const host = httpsHost(s.git.url);
    const g = host ? await ghLogin(host, {}) : { line: 'gh=failed', note: '저장소 주소가 https 가 아님' };
    ghNote = g.note;
  }
  out(`설정 파일: ${path.join(C.confDir(), 'config.json')}`);
  out(`저장소: ${describeStore(store)}`);
  out(`동기화 방식: ${method}`);
  if (method === 'git') {
    out(`  저장소: ${s.git.url} (${s.git.branch})`);
    const pub = await githubPublic(s.git.url);
    if (pub) {
      out(`  경고: ${pub} 는 공개 저장소임. 비공개로 바꾸기 전에는 동기화가 멈춘다`);
    }
    out(s.git.auth === 'gh' ? `  인증: GitHub 로그인 (gh) — ${ghNote || '확인 안 됨'}` : `  인증: 토큰 (keyring/KS_GIT_TOKEN) — ${r.tokenNote || ''}`);
  } else if (method === 'folder') {
    out(`  폴더: ${s.folder}`);
  }
  out(`자동 동기화: ${s.autoPush !== false}`);
  out(`age 키: ${ageNote}`);
  if (method !== 'none') {
    out('== 동기화 ==');
    return cmdSync([]);
  }
  return 0;
}

/**
 * 동기화용 GitHub 로그인. 이 PC 의 gh 로그인은 쓰지도 바꾸지도 않고, 전용 설정 폴더에서 gh auth login --web 을
 * 사용자가 보는 터미널에서 진행한 뒤 토큰을 keyring/KS_GH_TOKEN 으로 옮기고 폴더를 지운다(gh-login.sh 와 같은 방식)
 * @return {{line: string, note: string}} line: gh=ok user=<계정> | gh=login-needed | gh=missing | gh=timeout | gh=failed
 */
async function ghLogin(host, o) {
  const store = openStore();
  const tokenName = 'KS_GH_TOKEN';
  const site = `https://${host}`;
  const memo = 'agent-keyring GitHub 로그인 토큰 (셋업에서 로그인). 환경 변수, 동기화 대상 아님';
  const ghDir = path.join(C.confDir(), 'gh-login');
  const gh = process.env.KS_GH || (o.check ? C.which('gh') : ensurePkg('gh', ['gh']) && C.which('gh'));
  const tokenVar = host === 'github.com' ? 'GH_TOKEN' : 'GH_ENTERPRISE_TOKEN';
  const baseEnv = Object.assign({}, process.env);
  ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_HOST'].forEach((k) => delete baseEnv[k]);
  const ghRun = (args, env) => C.run(gh, args, '', { env: Object.assign({}, baseEnv, env) });

  const importLogin = () => {
    if (!gh || !fs.existsSync(ghDir)) {
      return '';
    }
    const env = { GH_CONFIG_DIR: ghDir };
    if (ghRun(['auth', 'status', '--hostname', host], env).code !== 0) {
      return '';
    }
    const login = ghRun(['api', '--hostname', host, 'user', '--jq', '.login'], env).out.trim();
    if (!/^[A-Za-z0-9-]+$/.test(login)) {
      return '';
    }
    const token = ghRun(['auth', 'token', '--hostname', host], env).out.replace(/\s+/g, '');
    if (!token) {
      return '';
    }
    store.save(tokenName, { user: login, pw: token, site, memo });
    fs.rmSync(ghDir, { recursive: true, force: true });
    return login;
  };
  const savedLogin = () => {
    const t = store.get(tokenName, true);
    if (!t || t.site !== site) {
      return '';
    }
    if (!gh) {
      return t.user;
    }
    const login = ghRun(['api', '--hostname', host, 'user', '--jq', '.login'], { [tokenVar]: t.pw }).out.trim();
    return login;
  };
  let login = importLogin();
  if (login && !o.relogin) {
    return { line: `gh=ok user=${login}`, note: `로그인됨 (${login})` };
  }
  if (!o.relogin && (login = savedLogin())) {
    return { line: `gh=ok user=${login}`, note: `로그인됨 (${login})` };
  }
  if (o.check) {
    return gh ? { line: 'gh=login-needed', note: '로그인 필요' } : { line: 'gh=missing', note: 'gh 없음' };
  }
  if (!gh) {
    return {
      line: 'gh=missing',
      note: 'GitHub 로그인에 gh 가 필요합니다. 설치하거나(Termux: pkg install gh, Debian/Ubuntu: apt install gh) '
        + '셋업에서 토큰 입력을 고르십시오.',
    };
  }
  fs.rmSync(ghDir, { recursive: true, force: true });
  C.ensureDir(ghDir);
  const job = makeJob({ kind: 'gh' });
  try {
    const script = [
      `touch ${C.shq(job.started)}`,
      `GH_CONFIG_DIR=${C.shq(ghDir)} ${C.shq(gh)} auth login --hostname ${C.shq(host)} --git-protocol ssh --skip-ssh-key --web --insecure-storage`,
      `echo '{"status":"done"}' > ${C.shq(job.res)}`,
    ].join('; ');
    const unsetVars = 'unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GH_HOST; ';
    const r = runVisible(job, ['sh', '-c', unsetVars + script], 'GitHub 로그인');
    if (!r.result) {
      const manual = `GH_CONFIG_DIR=${C.shq(ghDir)} gh auth login --hostname ${host} --git-protocol ssh --skip-ssh-key --web --insecure-storage`;
      return r.how === 'timeout'
        ? { line: 'gh=timeout', note: '로그인을 마치지 못했습니다. 로그인을 마친 뒤 셋업을 다시 실행하십시오.' }
        : { line: 'gh=failed', note: `로그인 터미널을 띄우지 못했습니다. 터미널에서 직접 실행한 뒤 셋업을 다시 실행하십시오: ${manual}` };
    }
  } finally {
    cleanup(job);
  }
  login = importLogin();
  return login ? { line: `gh=ok user=${login}`, note: `로그인됨 (${login})` } : { line: 'gh=failed', note: '로그인하지 못했습니다.' };
}

async function cmdGhLogin(args) {
  const o = { check: args[0] === '--check', relogin: args[0] === '--relogin' };
  const host = (o.check || o.relogin ? args[1] : args[0]) || 'github.com';
  if (!/^[A-Za-z0-9.-]+(:[0-9]+)?$/.test(host)) {
    out(`호스트 이름이 올바르지 않습니다: ${host}`);
    out('gh=failed');
    return 1;
  }
  const r = await ghLogin(host, o);
  if (!r.line.startsWith('gh=ok')) {
    out(r.note);
  }
  out(r.line);
  return r.line.startsWith('gh=ok') ? 0 : 1;
}

/** git 자격 증명 도우미: get 에만 응답. 줄바꿈이 든 값은 주지 않음 */
function cmdGitCred(args) {
  const [name, action] = args;
  if (action !== 'get') {
    return 0;
  }
  try {
    fs.readFileSync(0);
  } catch (e) {
    // 표준 입력 없음
  }
  if (!C.NAME_RE.test(name || '')) {
    return 0;
  }
  const it = openStore().get(name, true);
  if (!it) {
    return 0;
  }
  if (/[\r\n]/.test(it.user + it.pw)) {
    err(`keyring/${name} 의 사용자 이름 · 토큰에 줄바꿈이 있어 git 에 넘기지 않음`);
    return 0;
  }
  process.stdout.write(`username=${it.user}\npassword=${it.pw}\n`);
  return 0;
}

/** (내부) 보이는 터미널에서 입력창을 실행하고 결과를 결과 파일에 씀 */
async function cmdTui(args) {
  const reqFile = args[0];
  const dir = path.dirname(reqFile);
  const res = path.join(dir, 'result.json');
  fs.writeFileSync(path.join(dir, 'started'), '');
  let result;
  try {
    const req = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
    // 부른 명령의 저장소 · 설정 위치를 따름. 그 명령에 없던 변수(XDG_* 등)는 지움
    if (req.env) {
      ['XDG_CONFIG_HOME', 'XDG_DATA_HOME'].concat(Object.keys(process.env).filter((k) => k.startsWith('KS_') && !k.startsWith('KS_TUI_')))
        .forEach((k) => {
          if (!(k in req.env)) {
            delete process.env[k];
          }
        });
      Object.assign(process.env, req.env);
    }
    const store = openStore();
    const screens = require('./lib/screens');
    result = await screenFor(screens, req.kind)(req, store);
  } catch (e) {
    result = { status: 'error', message: e.message };
  }
  C.writeFileAtomic(res, JSON.stringify(result), 0o600);
  return 0;
}

// ── 옮기기 ─────────────────────────────────────────────────

async function cmdImport(args) {
  const r = require('./lib/importer').runImport(args, openStore(), out);
  if (r.moved > 0) {
    await autoSync();
  }
  return r.code;
}

/** 예전 접두어 항목 옮기기(macOS migrate.sh). 리눅스판 저장소에는 keyring/ 항목만 있어 옮길 것이 없다. 동기화 파일은 접두어 없는 이름이라 그대로 맞음 */
function cmdMigrate(args) {
  if (args.length > 1 || (args[0] && args[0] !== '--dry-run')) {
    out('사용: keyring.js migrate [--dry-run]');
    return 2;
  }
  openStore().list();
  out('옮길 예전 접두어 항목 없음');
  return 0;
}

async function main(argv) {
  const [cmd, ...args] = argv;
  // Bitwarden 저장소에서는 항목을 바꾸는 명령을 멈춘다(바탕 저장소에 쓰면 Bitwarden 목록에 나오지 않음. 쓰기는 2단계)
  if (['save', 'rename', 'delete', 'import', 'migrate'].includes(cmd) && C.readConfig().store === 'bitwarden') {
    err(require('./lib/bitwarden').BLOCKED);
    return 1;
  }
  switch (cmd) {
    case 'list': return cmdList(args);
    case 'get': return cmdGet(args);
    case 'save': return cmdSave(args);
    case 'rename': return cmdRename(args);
    case 'delete': return cmdDelete(args);
    case 'with': return cmdWith(args);
    case 'sync': return cmdSync(args);
    case 'setup': return cmdSetup(args);
    case 'gh-login': return cmdGhLogin(args);
    case 'git-cred': return cmdGitCred(args);
    case 'tui': return cmdTui(args);
    case 'store': out(describeStore(openStore())); return 0;
    case 'import': return cmdImport(args);
    case 'migrate': return cmdMigrate(args);
    case 'update': return require('./lib/update').runUpdate(args, out, err, [NODE, SELF]);
    case 'bitwarden': return cmdBitwarden(args);
    default:
      out('사용: keyring.js list | get | save | rename | delete | with | sync | setup | gh-login | store | import | migrate | update | bitwarden');
      return 2;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (e) => {
  // Bitwarden 저장소 오류는 정해진 종료 코드(2 네트워크 · 4 잠금 해제 필요 · 5 마스터 암호 틀림 등)로 끝낸다
  if (e.ksCode) {
    if (e.message) {
      err(e.message);
    }
    process.exitCode = e.ksCode;
    return;
  }
  out(`오류: ${e.message}`);
  process.exitCode = 1;
});
