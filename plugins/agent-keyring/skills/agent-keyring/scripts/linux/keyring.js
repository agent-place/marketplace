#!/usr/bin/env node
'use strict';
// agent-keyring 리눅스판 (데스크톱 리눅스 · 화면 없는 서버 · Android Termux). node 18 이상, 외부 모듈 없음.
// 항목은 바탕 저장소(Secret Service · 암호화 파일, lib/store.js)에 두고, Bitwarden 이 연결돼 있으면 금고와 양방향으로 동기화한다(lib/bitwarden.js).
// 명령은 macOS 스크립트와 같은 이름 · 같은 출력이다. 비밀 값은 출력 · 인자 · 로그에 남기지 않는다
//   list [--site 주소] [--match 단어] [--any] [단어]   이름 · 사용자 이름 · 웹사이트 · 메모(탭 구분). 알림은 표준 오류
//                                               --any: 웹사이트나 글자 중 하나만 맞아도 됨(한 번에 찾기)
//   list [--site 주소] [--query "요청 단어"] [--match 단어] [--any] [--top N]
//                                               순위 목록(../search.js ksSearchList, macOS kc.js 와 같음). --site: 호스트가 같거나 하위 · 상위 도메인인 항목만,
//                                               주소 근접도(호스트 · 포트 · 경로) 다음 요청 단어 · 주소 토큰의 BM25 순. --any: 그 뒤에 "== 주소가 다른 후보 ==" 줄과
//                                               요청 단어 · --match 로만 찾은 항목. 주소가 맞는 항목이 없으면 종료 코드 1(다른 후보는 출력함)
//                                               자동 받기: Bitwarden 이 연결돼 있으면 목록 전에(마지막 동기화가 하루보다 오래됐으면) ·
//                                               거른 목록이 비면(1시간에 한 번까지) 동기화하고 15초까지 기다려 결과를 표준 오류 "== 자동 받기 ==" 아래에 낸다(autoPull).
//                                               with 도 없는 항목이면 같게. 거른 목록에 찾는 항목이 이미 있으면 기다리지 않고 뒤에서 동기화한다
//   get NAME user|site|memo                    속성 하나. 없으면 종료 코드 44
//   save [keyring/NAME] [사용자 이름] [웹사이트] [메모]
//                                               입력창(TUI)을 사용자가 보는 터미널에 띄워 받는다(lib/launch.js). 같은 이름이면 고친다.
//                                               띄울 터미널이 없으면 종료 코드 3 과 사용자가 직접 실행할 명령
//   edit NAME [--user U] [--site S] [--memo M] 준 칸만 고침. 입력창 없이, 암호는 그대로(빈 문자열은 그 칸을 비움, 사용자 이름은 비울 수 없음).
//                                               바뀐 칸이 없으면 "바뀐 칸 없음", 항목이 없으면 종료 코드 44
//   rename OLD NEW · delete NAME               이름 변경 · 삭제
//                                               save · edit · rename · delete · import 뒤에는 자동 동기화(Bitwarden 연결 · autoSync 가 false 가 아닐 때)
//   with NAME[:칸+칸][,NAME...] 명령 [인자...]  고른 칸만 환경 변수(<NAME>_USER · _PW · _URL · _MEMO)로 넣고 명령 하나 실행
//   sync | sync --notice                        Bitwarden 과 양방향 동기화 · 마지막 동기화 실패 알림
//   setup                                       Bitwarden 셋업 입력창(서버 주소 · API 키 · 마스터 암호)
//   bitwarden setup | folders | disconnect | unlock | sync | status
//                                               disconnect: Bitwarden 연결 해지(내부 항목 · 로컬 사본 · 기준 상태 · 설정을 지움, 바탕 저장소 항목과 금고는 그대로)
//                                               folders: 동기화할 폴더 선택 창(keyring 폴더는 늘 포함, 다른 폴더는 읽기 전용). unlock: 표준 입력의 마스터 암호로 잠금 해제
//   tui <요청 파일>                             (내부) 보이는 터미널에서 입력창을 실행
//   store                                       쓰는 저장소
//   import [--file 파일]... scan | apply [--remove-source (--backup | --no-backup)] 번호[=이름] ...
//                                               평문 파일(.env · ~/.netrc · ~/.pgpass · ~/.aws/credentials · ~/.git-credentials)의 값을 옮김 (lib/importer.js)
//   migrate [--dry-run]                         예전 접두어(aisecrets/ · env/) 항목 옮기기. 리눅스판은 처음부터 keyring/ 만 써서 대상이 없다
//   update [--check | --notice | --refresh]     업데이트 확인 · 적용 · 알림 (lib/update.js). 목록이 --notice 를 부른다
// 종료 코드: 0 성공, 1 실패, 2 오프라인 · 사용법 오류, 4 잠금 해제 필요, 5 마스터 암호 틀림, 44 항목 없음
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const C = require('./lib/common');
const { openStore, describeStore } = require('./lib/store');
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
  let query = '';
  let top = 0;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--any') {
      any = true;
    } else if (args[i] === '--query' && i + 1 < args.length) {
      query = args[++i];
    } else if (args[i] === '--top' && i + 1 < args.length && /^[1-9][0-9]*$/.test(args[i + 1])) {
      top = Number(args[++i]);
    } else if ((args[i] === '--site' || args[i] === '--match') && i + 1 < args.length) {
      if (args[i] === '--site') {
        site = args[++i];
      } else {
        match = args[++i];
      }
    } else if (!args[i].startsWith('-') && !match) {
      match = args[i];
    } else {
      out('사용: keyring.js list [--query 요청 [--top N]] [--site 주소] [--match 단어] [--any]');
      return 2;
    }
  }
  const notice = process.env.KS_NOTICE !== '0';
  const filtered = Boolean(site || match || query);
  // 거른 목록: 주소가 맞는 항목(rows)과 주소가 다른 후보(others, --site 와 --any 를 줄 때만)
  let others = [];
  const read = () => {
    const all = openStore().list().filter((r) => !r.name.startsWith('KS_'));
    if (!filtered) {
      return all;
    }
    const r = require('../search.js').ksSearchList(all, { site, match, query, any, top: top || (query || site ? 10 : 0) });
    others = r.others;
    return r.main;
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
    C.expiryNotes(rows.concat(others)).forEach(err);
  }
  rows.forEach((r) => out([r.name, r.user, r.site, r.memo].join('\t')));
  if (others.length) {
    out('== 주소가 다른 후보 ==');
    others.forEach((r) => out([r.name, r.user, r.site, r.memo].join('\t')));
  }
  return filtered && !rows.length ? 1 : 0;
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

/** 입력창 종류(save · bitwarden)에 맞는 화면 함수 */
function screenFor(screens, kind) {
  if (kind === 'save') {
    return screens.saveScreen;
  }
  return kind === 'folders' ? screens.foldersScreen : screens.bitwardenScreen;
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
    const r = runVisible(job, [NODE, SELF, 'tui', job.req], kind === 'save' ? '키링 저장' : kind === 'folders' ? '키링 Bitwarden 폴더' : '키링 Bitwarden 셋업');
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
  if (!C.NAME_RE.test(newName) || newName.startsWith('KS_')) {
    out(`이름 규칙에 맞지 않음: ${newName}`);
    return 1;
  }
  const store = openStore();
  if (store.get(newName, false)) {
    out(`이미 있음: ${newName}`);
    return 1;
  }
  const it = oldName.startsWith('KS_') ? null : store.get(oldName, true);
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

/** 사용자 이름 · 웹사이트 · 메모 중 준 칸만 고친다. 입력창 없이, 암호는 저장소에서 읽어 같은 값으로 다시 쓴다(macOS edit.sh 와 같음) */
async function cmdEdit(args) {
  const usage = '사용: keyring.js edit NAME [--user 사용자 이름] [--site 웹사이트] [--memo 메모]';
  const name = C.nameOf(args[0]);
  const set = {};
  for (let i = 1; i < args.length; i += 2) {
    const m = /^--(user|site|memo)$/.exec(args[i]);
    if (!m || i + 1 >= args.length) {
      out(usage);
      return 2;
    }
    set[m[1]] = args[i + 1];
  }
  if (!name || !Object.keys(set).length) {
    out(usage);
    return 2;
  }
  const store = openStore();
  const it = name.startsWith('KS_') ? null : store.get(name, true);
  if (!it) {
    out(`없음: keyring/${name}`);
    return 44;
  }
  const next = { user: it.user, pw: it.pw, site: it.site, memo: it.memo };
  Object.assign(next, set);
  if (!next.user) {
    out('사용자 이름은 비울 수 없음');
    return 1;
  }
  const bad = C.checkItem(name, next);
  if (bad) {
    out(bad.replace('저장하지 않음', '고치지 않음'));
    return 1;
  }
  const changed = [['user', '사용자 이름'], ['site', '웹사이트'], ['memo', '메모']].filter(([k]) => (next[k] || '') !== (it[k] || '')).map(([, label]) => label);
  if (!changed.length) {
    out(`바뀐 칸 없음: keyring/${name}`);
    return 0;
  }
  try {
    store.save(name, next);
  } catch (e) {
    out(`고치지 못함, 기존 항목 유지: ${e.message}`);
    return 1;
  }
  out(`고친 칸: ${changed.join(' · ')}`);
  out(`제목: keyring/${name}`);
  out(`사용자 이름: ${next.user}`);
  out(`웹사이트: ${next.site || ''}`);
  out(`메모: ${next.memo || ''}`);
  out(`암호 길이: ${Array.from(next.pw).length} (그대로)`);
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
  if (name.startsWith('KS_') || !store.get(name, false)) {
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

/** 마지막 동기화가 실패했으면 알림 줄(macOS sync.sh --notice 와 같음) */
function syncNotice() {
  let lines;
  try {
    lines = fs.readFileSync(syncLogFile(), 'utf8').replace(/\n$/, '').split('\n');
  } catch (e) {
    return [];
  }
  const m = (lines[lines.length - 1] || '').match(/^== 결과: 종료 코드 (\d+) · (\S+) ==$/);
  if (!m || Number(m[1]) === 0) {
    return [];
  }
  const reason = lines.slice(0, -1).reverse().find((l) => l.trim()) || '';
  return [`[agent-keyring 알림] Bitwarden 과 동기화하지 못했습니다 (${m[2]}): ${reason.replace(/^실패: /, '')}`];
}

/** 업데이트 · 변경 내역 알림(update --notice)을 표준 오류로. 네트워크를 기다리지 않고, 실패해도 목록은 그대로 */
async function updateNotice() {
  try {
    await require('./lib/update').runUpdate(['--notice'], err, () => {}, [NODE, SELF]);
  } catch (e) {
    // 알림은 덧붙는 것
  }
}

/** 동기화: 바탕 저장소와 Bitwarden 을 양방향으로 맞추고 결과를 last-sync.log 에 남긴다 */
async function cmdSync(args) {
  if (args[0] === '--notice') {
    syncNotice().forEach(out);
    return 0;
  }
  if (args.length) {
    out(`모르는 인자입니다: ${args[0]} (3.0.0 부터 PC 승인 · 동기화 방식 설정은 없습니다)`);
    return 2;
  }
  const lines = [];
  const say = (x) => {
    out(x);
    lines.push(x);
  };
  const dir = C.ensureDir(C.confDir());
  const lockDir = path.join(dir, 'sync.lock');
  if (!C.lock(lockDir, Number(process.env.KS_SYNC_LOCK_WAIT || 60))) {
    say(`다른 동기화가 진행 중입니다 (${lockDir}). 끝난 뒤 다시 실행하십시오.`);
    return 1;
  }
  let code;
  try {
    code = await bitwardenSync(say);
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
  if (!syncOn()) {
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
 * Bitwarden 동기화(sync 의 본문). 오류는 "실패:" 줄로 남겨 목록 알림이 읽게 한다
 * @return {Promise<number>} 종료 코드
 */
async function bitwardenSync(say) {
  const bw = require('./lib/bitwarden');
  try {
    (await bw.sync(openStore())).forEach(say);
    return 0;
  } catch (e) {
    if (!e.ksCode) {
      throw e;
    }
    // 첫 줄이 요약이면 그대로, 아니면 "실패:" 를 붙인다
    e.message.split('\n').forEach((l, i) => say(i === 0 && !/^동기화했습니다/.test(l) ? `실패: ${l}` : l));
    return e.ksCode;
  }
}

/** Bitwarden 이 연결돼 있고 자동 동기화를 끄지 않았는지(config.json 의 bitwarden.server · autoSync) */
function syncOn() {
  const c = C.readConfig();
  return Boolean(c.bitwarden && c.bitwarden.server) && c.autoSync !== false;
}

/** 저장 · 이름 변경 · 삭제 · 옮기기 뒤 자동 동기화. 실패해도 부른 명령의 결과는 바꾸지 않는다 */
async function autoSync() {
  if (!syncOn()) {
    return;
  }
  out('== 자동 동기화 ==');
  await cmdSync([]);
}

// ── Bitwarden 연결 ────────────────────────────────────────

/**
 * bitwarden setup | folders | disconnect | unlock | sync | status
 *   setup: 입력창(서버 주소 · API 키 · 마스터 암호)으로 잠금을 푼다. 값은 입력창 안에서만 쓴다
 *   unlock: 표준 입력의 마스터 암호로 잠금 해제(셋업을 마친 뒤 다시 잠금 해제할 때 · 시험용)
 */
async function cmdBitwarden(args) {
  const bw = require('./lib/bitwarden');
  const sub = args[0];
  const base = openStore();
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
    // 잠금 해제에 이어 동기화할 폴더를 고른다
    if (r.next === 'folders' && !r.disconnected) {
      return cmdBitwarden(['folders']);
    }
    return 0;
  }
  if (sub === 'disconnect') {
    bw.disconnect(base).forEach(out);
    return 0;
  }
  if (sub === 'folders') {
    const r = await showScreen('folders', {}, ['bitwarden', 'folders']);
    if (r.status === 'cancel') {
      out('폴더 선택을 취소했습니다.');
      return 1;
    }
    out(r.message || '폴더를 고르지 못했습니다');
    return r.status === 'saved' ? 0 : r.status === 'no-terminal' ? 3 : 1;
  }
  if (sub === 'unlock') {
    const pw = fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
    out(await bw.unlock(base, pw));
    return 0;
  }
  if (sub === 'sync' || sub === 'pull') {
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
    out(`서버: ${(c.bitwarden || {}).server || '-'}`);
    out(`계정: ${v ? v.email : '-'}`);
    const n = bw.syncedCount();
    out(`잠금 해제: ${unlocked ? '됨' : '안 됨'}`);
    out(`동기화한 항목: ${n === null ? '-' : n}`);
    out(`마지막으로 받은 시각: ${v ? v.fetched : '-'}`);
    return 0;
  }
  out('사용: keyring.js bitwarden setup | folders | disconnect | unlock | sync | status');
  return 2;
}

// ── 셋업 · GitHub 로그인 ────────────────────────────────────

/** 셋업: Bitwarden 서버 주소 · API 키 · 마스터 암호 입력창으로 잠금 해제 */
async function cmdSetup() {
  return cmdBitwarden(['setup']);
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
  const r = await require('./lib/importer').runImport(args, openStore(), out);
  if (r.moved) {
    await autoSync();
  }
  return r.code;
}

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
  switch (cmd) {
    case 'list': return cmdList(args);
    case 'get': return cmdGet(args);
    case 'save': return cmdSave(args);
    case 'rename': return cmdRename(args);
    case 'edit': return cmdEdit(args);
    case 'delete': return cmdDelete(args);
    case 'with': return cmdWith(args);
    case 'sync': return cmdSync(args);
    case 'setup': return cmdSetup(args);
    case 'tui': return cmdTui(args);
    case 'store': out(describeStore(openStore())); return 0;
    case 'import': return cmdImport(args);
    case 'migrate': return cmdMigrate(args);
    case 'update': return require('./lib/update').runUpdate(args, out, err, [NODE, SELF]);
    case 'bitwarden': return cmdBitwarden(args);
    default:
      out('사용: keyring.js list | get | save | edit | rename | delete | with | sync | setup | store | import | migrate | update | bitwarden');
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
