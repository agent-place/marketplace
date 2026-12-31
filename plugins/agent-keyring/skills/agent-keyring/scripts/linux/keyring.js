#!/usr/bin/env node
'use strict';
// agent-keyring 리눅스판 (데스크톱 리눅스 · 화면 없는 서버 · Android Termux). node 18 이상, 외부 모듈 없음.
// 항목은 바탕 저장소(Secret Service · 암호화 파일, lib/store.js)에 두고, Bitwarden 이 연결돼 있으면 금고와 양방향으로 동기화한다(lib/bitwarden.js).
// 동기화 폴더가 연결돼 있으면 폴더의 다른 기기 파일과도 맞춘다(lib/folder.js, 인터넷이 닿지 않는 PC 와 파일로 주고받기).
// 명령은 macOS 스크립트와 같은 이름 · 같은 출력이다. 비밀 값은 출력 · 인자 · 로그에 남기지 않는다
//   list [--site 주소] [--match 단어] [--any] [단어]   이름 · 사용자 이름 · 웹사이트 · 메모(탭 구분). 알림은 표준 오류
//                                               --any: 웹사이트나 글자 중 하나만 맞아도 됨(한 번에 찾기)
//   list [--site 주소] [--query "요청 단어"] [--match 단어] [--any] [--top N]
//                                               순위 목록(../search.js ksSearchList, macOS kc.js 와 같음). --site: 호스트가 같거나 하위 · 상위 도메인인 항목만,
//                                               주소 근접도(호스트 · 포트 · 경로) 다음 요청 단어 · 주소 토큰의 BM25 순. --any: 그 뒤에 "== 주소가 다른 후보 ==" 줄과
//                                               요청 단어 · --match 로만 찾은 항목. 주소가 맞는 항목이 없으면 종료 코드 1(다른 후보는 출력함)
//                                               자동 받기: Bitwarden 이 연결돼 있으면 목록 전에(마지막 동기화가 하루보다 오래됐으면) ·
//                                               거른 목록이 비면(1시간에 한 번까지), 동기화 폴더에 다른 기기 파일이 새로 들어왔으면 주기와 관계없이
//                                               동기화하고 15초까지 기다려 결과를 표준 오류 "== 자동 받기 ==" 아래에 낸다(autoPull).
//                                               with 도 없는 항목이면 같게. 거른 목록에 찾는 항목이 이미 있으면 기다리지 않고 뒤에서 동기화한다
//   get NAME user|site|memo                    속성 하나. 없으면 종료 코드 44
//   save [keyring/NAME] [사용자 이름] [웹사이트] [메모]
//                                               입력창(TUI)을 사용자가 보는 터미널에 띄워 받는다(lib/launch.js). 같은 이름이면 고친다.
//                                               띄울 터미널이 없으면 종료 코드 3 과 사용자가 직접 실행할 명령
//   edit NAME [--user U] [--site S] [--memo M] 준 칸만 고침. 입력창 없이, 암호는 그대로(빈 문자열은 그 칸을 비움, 사용자 이름은 비울 수 없음).
//                                               바뀐 칸이 없으면 "바뀐 칸 없음", 항목이 없으면 종료 코드 44
//   rename OLD NEW · delete NAME               이름 변경 · 삭제
//                                               save · edit · rename · delete · import 뒤에는 자동 동기화(Bitwarden 또는 폴더 연결 · autoSync 가 false 가 아닐 때)
//   with NAME[:칸+칸][,NAME...] 명령 [인자...]  고른 칸만 환경 변수(<NAME>_USER · _PW · _URL · _MEMO)로 넣고 명령 하나 실행
//   copy NAME[:PW|USER] [--clear 초]           암호(기본) 또는 사용자 이름을 클립보드에 넣고 값은 출력하지 않는다(lib/clip.js). --clear 초 뒤(기본 30, 0 이면 비우지 않음, 최대 600)
//                                               그 사이 다른 것을 복사하지 않았으면 비운다. SSH 로 들어온 명령 · 클립보드 도구가 없으면 종료 코드 1
//   sync | sync --notice                        폴더 받기 -> Bitwarden 양방향 동기화 -> 폴더 쓰기 · 마지막 동기화 실패 알림
//   setup                                       셋업 화면(키링 동기화): Bitwarden 탭(서버 주소 · API 키 · 마스터 암호) · 폴더 탭(폴더 · 기기 이름 · 동기화 암호) ·
//                                               잠금 탭(PIN · 마지막 사용 후 시간 · 최대 유지 시간, [끄기]는 잠금 끄기).
//                                               [저장]은 지금 탭만 처리한다. 폴더 탭은 연결 줄 다음에 첫 동기화 결과 줄을, Bitwarden 탭은 잠금 해제 줄 다음에 폴더 선택 결과를,
//                                               잠금 탭은 켜기 · 설정 변경 · 끄기 결과 줄을 출력한다. 폰 승인이 등록돼 있지 않으면 잠금 탭 [저장]에 이어 등록 화면이 뜬다
//                                               ([나중에]는 요청 취소). PIN 을 잊었고 폰 승인이 등록돼 있으면 현재 PIN 을 비우고 새 PIN 을 넣어 저장하면 폰 승인으로 확인한다
//   unlock [--phone]                            PIN 잠금 해제 화면(PIN 은 이 화면에서만 받음). 잠금을 쓰지 않으면 "잠금을 쓰지 않습니다", 이미 열려 있으면 그 줄(종료 코드 0).
//                                               띄울 터미널이 없으면 종료 코드 3 과 사용자가 직접 실행할 명령. 풀면 동기화가 연결돼 있을 때 뒤에서 한 번 받는다.
//                                               폰 승인을 등록했으면 PIN 을 넣을 수 없을 때 폰 승인 링크를 출력하고 바로 끝난다(종료 코드 0):
//                                               --phone 이거나, SSH 로 들어온 터미널 없는 명령(SSH_CONNECTION 있음 · SSH_TTY 없음)이거나, 띄울 터미널이 없을 때.
//                                               KS_UNLOCK_METHOD=pin|phone 으로 방식을 정할 수 있다. 화면의 PIN 칸을 비우고 Enter 해도 폰 승인
//   phone add [--replace] [--page URL]          폰 승인 등록: PIN 화면 뒤 등록 화면(QR · 링크). 등록 0, [나중에] · 거부 · 시간 초과 6, 이미 등록됨 3,
//                                               터미널 없는 SSH 명령 · 띄울 터미널 없음 1
//   phone remove                                폰 승인 등록 삭제(인증 없음)
//   phone wait [초]                             마지막 폰 요청(해제 · 등록)의 결과를 기다린다. 0 성공, 6 거부 · 시간 초과, 1 기다리는 요청 없음
//                                               잠긴 상태에서 값이 필요한 명령(get · with · copy · save · edit · rename · delete · sync · import, bitwarden sync)은
//                                               표준 입력 · 출력이 모두 터미널이면 같은 잠금 해제 화면을 띄우고 풀리면 한 번 다시 실행한다(main).
//                                               터미널이 아니면(에이전트 · cron) 화면 없이 종료 코드 6. 화면을 취소해도 6
//   lock · status                               지금 잠금 · 잠금 상태 줄
//   bitwarden setup | folders | disconnect | unlock | sync | status
//                                               setup: 셋업 화면을 Bitwarden 탭으로 연다
//                                               disconnect: Bitwarden 연결 해지(내부 항목 · 로컬 사본 · 기준 상태 · 설정을 지움, 바탕 저장소 항목과 금고는 그대로)
//                                               folders: 동기화할 폴더 선택 창(keyring 폴더는 기본값, 다른 폴더는 읽기 전용). unlock: 표준 입력의 마스터 암호로 잠금 해제
//   folder connect | disconnect [--remove-file] | status
//                                               connect: 표준 입력 JSON {path, name, pass, confirm} 으로 동기화 폴더를 연결하고 첫 동기화를 한다
//                                               (폴더에 .keyring 파일이 없으면 confirm 이 pass 와 같아야 함). disconnect: 폴더 키 · 병합 기준 · 폴더 경로를 지움
//                                               (기기 ID 와 바탕 저장소 항목은 남김. --remove-file: 폴더의 이 PC 파일도 지움)
//   uninstall                                   플러그인을 지우기 전 정리: 확인 화면 -> 잠금 끄기(잠겨 있으면 PIN 화면) -> git 연결 해지 -> 상주 프로그램 종료 ->
//                                               (고르면) 동기화 연결 정보 · 설정 삭제. 저장한 항목은 남긴다. 값을 되돌리지 못하면 멈춘다. 띄울 터미널이 없으면 종료 코드 3
//   tui <요청 파일>                             (내부) 보이는 터미널에서 입력창을 실행
//   store                                       쓰는 저장소
//   import [--file 파일]... scan | apply [--remove-source (--backup | --no-backup)] 번호[=이름] ...
//                                               평문 파일(.env · ~/.netrc · ~/.pgpass · ~/.aws/credentials · ~/.git-credentials)의 값을 옮김 (lib/importer.js)
//   migrate [--dry-run]                         예전 접두어(aisecrets/ · env/) 항목 옮기기. 리눅스판은 처음부터 keyring/ 만 써서 대상이 없다
//   update [--check | --notice | --refresh]     업데이트 확인 · 적용 · 알림 (lib/update.js). 목록이 --notice 를 부른다
// 종료 코드: 0 성공, 1 실패, 2 오프라인 · 사용법 오류, 3 입력창을 띄울 터미널 없음, 4 잠금 해제 필요, 5 마스터 암호 틀림, 6 PIN 잠금 해제 필요, 44 항목 없음
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const C = require('./lib/common');
const { openStore, describeStore } = require('./lib/store');
const { makeJob, cleanup, runVisible } = require('./lib/launch');
const { tr, uiLang } = require('./lib/i18n');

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
    // 잠기기 1일 전이면 경고 한 줄(status 의 "N시간 뒤 잠김")
    lockWarning().forEach(err);
  }
  // 잠금 제외 항목은 다섯 번째 열에 "잠금 제외"(KS_LOCK 의 목록, 비밀 값 아님)
  const ex = require('./lib/lockstore').exemptNames(openStore());
  const line = (r) => [r.name, r.user, r.site, r.memo].concat(ex.includes(r.name) ? ['잠금 제외'] : []).join('\t');
  rows.forEach((r) => out(line(r)));
  if (others.length) {
    out('== 주소가 다른 후보 ==');
    others.forEach((r) => out(line(r)));
  }
  return filtered && !rows.length ? 1 : 0;
}

/** 잠금을 쓰고 잠기기 1일 전이면 status 의 "N시간 뒤 잠김" 줄. 아니면 빈 배열 */
function lockWarning() {
  try {
    const L = require('./lib/lockstore');
    const s = openStore();
    if (L.lockState(s) !== 'open') {
      return [];
    }
    return L.status(s).filter((l) => /^[0-9]+시간 뒤 잠김$/.test(l));
  } catch (e) {
    return [];
  }
}

/** lock: 지금 잠근다 */
function cmdLock() {
  const L = require('./lib/lockstore');
  if (L.lockState(openStore()) === 'off') {
    out('잠금을 쓰지 않습니다');
    return 0;
  }
  out(L.lockNow());
  return 0;
}

/**
 * unlock [--phone]: 잠금 해제 화면(lib/screens.js unlockScreen)으로 PIN 을 받는다. PIN 은 화면에서만 받고 인자 · 환경 변수 · 표준 입력으로 받지 않는다.
 * 잠금을 쓰지 않거나 이미 열려 있으면 화면을 띄우지 않는다. PIN 을 넣을 수 없는 환경이면 폰 승인으로 넘긴다(등록했을 때):
 *   --phone 또는 KS_UNLOCK_METHOD=phone, SSH 로 들어온 터미널 없는 명령(phone.sshNoTty), 띄울 터미널이 없음(no-terminal).
 *   KS_UNLOCK_METHOD=pin 이면 폰으로 넘기지 않는다
 */
async function cmdUnlock(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--phone')) {
    out('사용: keyring.js unlock [--phone] (PIN 은 잠금 해제 화면에서 입력)');
    return 2;
  }
  const L = require('./lib/lockstore');
  const phone = require('./lib/phone');
  const store = openStore();
  const st = L.lockState(store);
  if (st === 'off') {
    out('잠금을 쓰지 않습니다');
    return 0;
  }
  if (st === 'open') {
    out('이미 잠금을 해제했습니다');
    return 0;
  }
  const method = args[0] === '--phone' ? 'phone' : String(process.env.KS_UNLOCK_METHOD || '').trim();
  const base = L.baseOf(store);
  const hasPhone = phone.registered(base);
  if (method === 'phone' || (method !== 'pin' && hasPhone && phone.sshNoTty())) {
    return phoneLink(base);
  }
  const r = await showScreen('unlock', {}, ['unlock']);
  if (r.status === 'cancel') {
    out('취소했습니다');
    return 1;
  }
  if (r.status === 'pending') {
    out(r.message);
    return 0;
  }
  if (r.status !== 'saved') {
    if (r.status === 'no-terminal' && method !== 'pin' && hasPhone) {
      err('PIN 화면을 띄울 터미널이 없어 폰 승인으로 넘깁니다');
      return phoneLink(base);
    }
    out(r.message || '잠금을 해제하지 못했습니다');
    if (r.status === 'no-terminal' && !hasPhone) {
      out('폰 승인을 등록하면(기기 터미널에서 keyring.js phone add) 다음부터 PIN 화면 없이 폰 지문으로 풀 수 있습니다.');
    }
    return r.status === 'no-terminal' ? 3 : 1;
  }
  out(r.message);
  await pullAfterUnlock();
  return 0;
}

/** 폰 승인 해제 요청을 시작하고 링크를 출력한다(응답은 분리 실행한 대기 프로세스가 받음). 등록하지 않았으면 종료 코드 3 */
function phoneLink(base) {
  const phone = require('./lib/phone');
  let r;
  try {
    r = phone.startUnlock(base);
  } catch (e) {
    out(e.message);
    return 3;
  }
  out(`폰 승인 링크(${phone.minutes(r.exp - Math.floor(Date.now() / 1000))}분 안에 폰에서 열고 지문으로 승인):`);
  out(r.url);
  out('링크를 사용자에게 먼저 전달하십시오. 결과 확인: keyring.js phone wait (백그라운드로 실행)');
  return 0;
}

/**
 * phone add [--replace] [--page URL] | remove | wait [초]
 *   add: PIN 화면 뒤 등록 화면(QR · 링크). 터미널이 없으면 셋업처럼 보이는 터미널에 띄운다. 등록 0, [나중에] · 거부 · 시간 초과 6,
 *        이미 등록됨(--replace 없음) 3, 터미널 없는 SSH 명령 · 띄울 터미널 없음 1. --replace 는 새 등록이 끝날 때 예전 등록을 바꾼다
 *   remove: 등록을 지운다(인증 없음: 보안을 낮추지 않음)
 */
async function cmdPhone(args) {
  const usage = () => {
    out('사용: keyring.js phone add [--replace] [--page URL] | phone remove | phone wait [초]');
    return 2;
  };
  if (args[0] === 'wait' && (args.length === 1 || (args.length === 2 && /^\d+$/.test(args[1])))) {
    const r = await require('./lib/phone').waitResult(args.length === 2 ? Number(args[1]) : undefined);
    (r.code === 0 ? out : err)(r.msg);
    return r.code;
  }
  if (args[0] === 'remove' && args.length === 1) {
    const L = require('./lib/lockstore');
    const store = openStore();
    if (L.lockState(store) === 'off') {
      out('키링 잠금이 켜져 있지 않습니다');
      return 1;
    }
    out(require('./lib/phone').remove(L.baseOf(store)) ? '폰 승인 등록을 지웠습니다' : '폰 승인이 등록돼 있지 않습니다');
    return 0;
  }
  if (args[0] !== 'add') {
    return usage();
  }
  const a = args.slice(1);
  const replace = a[0] === '--replace';
  if (replace) {
    a.shift();
  }
  if (!(a.length === 0 || (a.length === 2 && a[0] === '--page'))) {
    return usage();
  }
  const phone = require('./lib/phone');
  const page = a.length ? a[1] : undefined;
  if (page !== undefined && !phone.validPage(page)) {
    out('승인 페이지 주소는 https:// 로 시작하고 # · ? 가 없어야 합니다');
    return 2;
  }
  const L = require('./lib/lockstore');
  const store = openStore();
  if (L.lockState(store) === 'off') {
    out('키링 잠금이 켜져 있지 않습니다. keyring.js setup 잠금 탭에서 잠금을 켜고 저장하면 폰 승인 등록 화면이 이어집니다');
    return 1;
  }
  const cfg = L.lockConfig(L.baseOf(store));
  if (cfg.phone && !replace) {
    out(`폰 승인이 이미 등록돼 있습니다 (패스키 ${String(cfg.phone.cred).slice(0, 8)}). 다시 등록하면 예전 등록은 지워집니다(새 등록을 끝내지 않으면 예전 등록 그대로).`);
    out('다시 등록하려면: keyring.js phone add --replace');
    return 3;
  }
  if (phone.sshNoTty()) {
    out('터미널이 없는 SSH 명령에서는 PIN 화면을 띄울 수 없어 등록할 수 없습니다. 기기 터미널(또는 ssh -t)에서 keyring.js phone add 를 실행하십시오.');
    return 1;
  }
  const r = await showScreen('phoneAdd', page ? { page } : {}, ['phone', 'add']);
  if (r.status === 'cancel') {
    out('취소했습니다');
    return 6;
  }
  if (r.status === 'saved') {
    out(r.message);
    return 0;
  }
  out(r.message || '폰 승인을 등록하지 못했습니다');
  return r.status === 'no-terminal' ? 1 : r.status === 'error' ? 1 : 6;
}

/** (내부) phone-serve: 폰 응답 대기 프로세스. 표준 입력 JSON 한 줄 */
async function cmdPhoneServe() {
  // 한 줄만 읽는다(띄운 쪽이 표준 입력을 닫기 전에 다른 동기 작업으로 넘어가도 기다리지 않게)
  let o = null;
  try {
    const chunks = [];
    const buf = Buffer.alloc(4096);
    for (;;) {
      let n = 0;
      try {
        n = fs.readSync(0, buf, 0, buf.length, null);
      } catch (e) {
        if (e.code === 'EAGAIN') {
          C.sleep(20);
          continue;
        }
        throw e;
      }
      if (n <= 0) {
        break;
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
      if (buf.subarray(0, n).includes(10)) {
        break;
      }
    }
    const all = Buffer.concat(chunks);
    o = JSON.parse(all.toString('utf8').split('\n')[0]);
    all.fill(0);
  } catch (e) {
    return 1;
  }
  const store = openStore();
  await require('./lib/phone').serve(o, store.inner || store, () => autoPull('unlock', true));
  return 0;
}

/** 잠금 해제 뒤 동기화가 연결돼 있으면 뒤에서 한 번 받는다(주기와 관계없이, 기다리지 않음, 화면 없음). 실패해도 부른 명령은 그대로 */
async function pullAfterUnlock() {
  try {
    await autoPull('unlock', true);
  } catch (e) {
    // 받기는 덧붙는 것
  }
}

/** status: 잠금 상태 줄들 */
function cmdStatus() {
  require('./lib/lockstore').status(openStore()).forEach(out);
  return 0;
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
 * 넘길 환경 변수. 저장소 위치(HOME · XDG) · Secret Service 연결(DBUS) · PATH · KS_ 설정만 넘긴다(다른 비밀이 든 변수는 넘기지 않음).
 * 창 언어는 이 명령이 정한 언어를 AGENT_KEYRING_LANG 으로 넘긴다(보이는 터미널의 로케일이 달라도 이 명령과 같은 언어)
 */
function screenEnv() {
  const keep = ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'PATH'];
  const env = {};
  Object.keys(process.env).forEach((k) => {
    if (keep.includes(k) || (k.startsWith('KS_') && !k.startsWith('KS_TUI_'))) {
      env[k] = process.env[k];
    }
  });
  env.AGENT_KEYRING_LANG = uiLang();
  return env;
}

/** 입력창 종류(save · sync · folders · unlock)에 맞는 화면 함수. 예전 종류 bitwarden 은 셋업 화면(sync) */
function screenFor(screens, kind) {
  if (kind === 'save') {
    return screens.saveScreen;
  }
  if (kind === 'unlock') {
    return screens.unlockScreen;
  }
  if (kind === 'phoneAdd') {
    return screens.phoneAddScreen;
  }
  if (kind === 'uninstall') {
    return screens.uninstallScreen;
  }
  return kind === 'folders' ? screens.foldersScreen : screens.syncScreen;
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
    // 팝업 제목(tmux display-popup -T)은 창 문구
    const title = kind === 'save' ? tr('키링 저장') : kind === 'folders' ? tr('키링 Bitwarden 폴더') : kind === 'unlock' ? tr('키링 잠금 해제') : kind === 'phoneAdd' ? tr('키링 폰 승인 등록') : kind === 'uninstall' ? tr('키링 삭제 준비') : tr('키링 동기화');
    const r = runVisible(job, [NODE, SELF, 'tui', job.req], title);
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

/** 잠금을 쓰고 잠겨 있으면 LockError(종료 코드 6). 값을 받는 화면 · 원본을 열기 전에 부른다 */
function assertUnlocked(store) {
  if (typeof store.prefetch !== 'function') {
    return;
  }
  const L = require('./lib/lockstore');
  if (L.lockState(store) === 'locked') {
    throw new L.LockError();
  }
}

async function cmdSave(args) {
  // 잠겨 있으면 입력창(암호 입력)을 띄우기 전에 멈춘다. 터미널이면 main 이 잠금 해제 화면을 띄운 뒤 다시 실행한다
  assertUnlocked(openStore());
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

// ── 클립보드 복사 ─────────────────────────────────────────

const COPY_USAGE = '사용: keyring.js copy NAME[:PW|USER] [--clear 초]';

/**
 * 항목의 암호(또는 사용자 이름)를 클립보드에 넣고, 정해진 시간 뒤(기본 30초, 0 이면 비우지 않음) 그 사이 다른 것을 복사하지 않았으면 비운다.
 * 값은 출력하지 않는다. SSH 로 들어온 명령이면 복사하지 않는다(클립보드가 이 기기의 것). 잠김은 with 와 같게 LockError(종료 코드 6)
 */
async function cmdCopy(args) {
  let spec = '';
  let secs = 30;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--clear') {
      if (i + 1 >= args.length) {
        err(COPY_USAGE);
        return 2;
      }
      secs = args[++i];
    } else if (args[i].startsWith('-')) {
      err(`모르는 옵션: ${args[i]}`);
      return 2;
    } else if (spec) {
      err(COPY_USAGE);
      return 2;
    } else {
      spec = args[i];
    }
  }
  if (!spec) {
    err(COPY_USAGE);
    return 2;
  }
  if (!/^[0-9]+$/.test(String(secs)) || Number(secs) > 600) {
    err(`--clear 는 0~600 초: ${secs}`);
    return 2;
  }
  secs = Number(secs);
  const [name, f] = spec.split(':');
  const field = f === undefined ? 'PW' : f.toUpperCase();
  if (!C.NAME_RE.test(name) || name.startsWith('KS_')) {
    err(`쓸 수 없는 이름: ${name}`);
    return 44;
  }
  if (!['PW', 'USER'].includes(field)) {
    err(`모르는 칸: ${field} (PW · USER)`);
    return 44;
  }
  if (process.env.SSH_CONNECTION || process.env.SSH_TTY) {
    err('SSH 접속에서는 복사하지 않습니다. 클립보드는 이 기기의 것이라 원격에서 붙여 넣을 수 없습니다');
    return 1;
  }
  const clip = require('./lib/clip');
  const pick = clip.pickTool();
  if (pick.error) {
    err(pick.error);
    return 1;
  }
  const store = openStore();
  let it = store.get(name, field === 'PW');
  if (!it && process.env.KS_NOTICE !== '0' && (await autoPull('miss')) === 3) {
    it = store.get(name, field === 'PW');
  }
  if (!it) {
    err(`없음: keyring/${name}`);
    return 44;
  }
  const value = field === 'PW' ? it.pw : it.user;
  it.pw = null;
  try {
    clip.set(pick.tool, value);
  } catch (e) {
    err(`클립보드에 넣지 못함: ${e.message}`);
    return 1;
  }
  const label = field === 'PW' ? '암호를' : '사용자 이름을';
  if (!secs) {
    out(`keyring/${name} 의 ${label} 클립보드에 복사했습니다. 자동으로 지우지 않습니다.`);
    return 0;
  }
  // 이 명령이 끝나도 남는 뒤 프로세스로 비운다. 확인값(솔트 해시)은 환경 변수로 넘긴다(값 자체는 넘기지 않음)
  const env = Object.assign({}, process.env, { KS_CLIP_CHECK: clip.checkOf(value) });
  spawn(NODE, [SELF, 'clip-clear', pick.tool, String(secs)], { detached: true, stdio: 'ignore', env, cwd: '/' }).unref();
  out(`keyring/${name} 의 ${label} 클립보드에 복사했습니다. ${secs}초 뒤 지웁니다.`);
  return 0;
}

/** (내부) clip-clear 도구 초: 기다린 뒤 클립보드가 복사한 그 값이면 비운다 */
async function cmdClipClear(args) {
  const clip = require('./lib/clip');
  const check = process.env.KS_CLIP_CHECK;
  delete process.env.KS_CLIP_CHECK;
  const [tool, secs] = args;
  if (!clip.TOOLS[tool] || !/^[0-9]+$/.test(secs || '') || !check) {
    return 2;
  }
  await new Promise((r) => setTimeout(r, Number(secs) * 1000));
  try {
    return clip.clearIfSame(tool, check) ? 0 : 1;
  } catch (e) {
    return 1;
  }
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
  // 까닭은 마지막 "실패:" 줄(폴더 목록 줄이 뒤에 붙으므로), 없으면 마지막 줄
  const body = lines.slice(0, -1).reverse();
  const reason = body.find((l) => /^실패: /.test(l)) || body.find((l) => l.trim()) || '';
  const c = C.readConfig();
  const what = c.bitwarden && c.bitwarden.server ? 'Bitwarden 과' : '폴더와';
  return [`[agent-keyring 알림] ${what} 동기화하지 못했습니다 (${m[2]}): ${reason.replace(/^실패: /, '')}`];
}

/** 업데이트 · 변경 내역 알림(update --notice)을 표준 오류로. 네트워크를 기다리지 않고, 실패해도 목록은 그대로 */
async function updateNotice() {
  try {
    await require('./lib/update').runUpdate(['--notice'], err, () => {}, [NODE, SELF]);
  } catch (e) {
    // 알림은 덧붙는 것
  }
}

/** 동기화: 바탕 저장소를 폴더의 다른 기기 파일 · Bitwarden 과 맞추고 결과를 last-sync.log 에 남긴다 */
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
    code = await syncAll(say);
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
 * 동기화 폴더에 다른 기기 파일이 새로 들어왔으면(lib/folder.js freshFiles, 로컬 파일 확인만) 주기와 관계없이 받는다.
 * 폴더만 연결된 PC 는 주기 받기를 하지 않는다(받을 것이 폴더 파일뿐이고, 폴더가 없을 때 받기를 시작하지 않기 위함)
 * mode 가 unlock(잠금 해제 직후)이면 주기 · 새 파일과 관계없이 받는다(잠긴 동안 건너뛴 받기를 한 번)
 * @return {Promise<number>} 0 받지 않음 · 3 끝남 · 4 뒤에서 계속
 */
async function autoPull(mode, noWait) {
  if (!syncOn()) {
    return 0;
  }
  // 잠겨 있으면 받지 않는다(받으려면 값을 열어야 함). 잠금을 쓰지 않으면 KS_LOCK 확인만 하고 지나간다
  const L = require('./lib/lockstore');
  if (L.lockState(openStore()) === 'locked') {
    // 거른 목록은 autoPull 을 두 번 부르므로 한 프로세스에서 한 번만 알린다
    if (!autoPull.skipNoted) {
      autoPull.skipNoted = true;
      err('잠겨 있어 동기화를 건너뜀');
    }
    return 0;
  }
  const dir = C.ensureDir(C.confDir());
  const syncLockDir = path.join(dir, 'sync.lock');
  if (fs.existsSync(syncLockDir) && !C.lockReclaim(syncLockDir)) {
    return 0;
  }
  const started = path.join(dir, 'last-sync.started');
  if (mode !== 'unlock' && !require('./lib/folder').freshFiles()) {
    const c = C.readConfig();
    if (!(c.bitwarden && c.bitwarden.server)) {
      return 0;
    }
    const every = 60 * Number(mode === 'miss' ? process.env.KS_PULL_MISS || 60 : process.env.KS_PULL_EVERY || 1440);
    for (const f of [syncLogFile(), started]) {
      try {
        if (Date.now() - fs.statSync(f).mtimeMs < every * 1000) {
          return 0;
        }
      } catch (e) {
        // 없으면 오래된 것으로 봄
      }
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
 * 동기화의 본문. 폴더가 연결돼 있으면 (1) 폴더 받기 (2) Bitwarden 동기화(연결돼 있으면) (3) 폴더 쓰기 순서로 한다(macOS bw.js cmdSync 와 같은 구조).
 * 출력: 요약 줄(Bitwarden 이 있으면 Bitwarden 요약 다음에 "폴더 받기:" 줄), 폴더 받기 줄, Bitwarden 줄, "폴더 <경로>" 와 기기 파일 목록.
 * 종료 코드는 Bitwarden 결과를 따른다(오프라인 2 등). 폴더에 접근할 수 없는 것은 경고 줄만 내고, 폴더에서 받은 항목을 쓰지 못하면 1.
 * 한 단계의 예외는 "실패:" 줄로 바꾸고 다음 단계를 계속한다(폴더 받기가 멈춰도 Bitwarden 동기화를 함). 기록부는 마지막에 늘 쓴다.
 * 바탕 저장소 목록을 읽지 못하면 세 단계를 모두 하지 않는다(빈 목록을 모두 지운 것으로 보지 않게). 목록에는 있지만 값을 읽지 못한 항목은 세 단계 모두 건드리지 않고 실패 줄을 낸다
 * @return {Promise<number>} 종료 코드
 */
async function syncAll(say) {
  const c = C.readConfig();
  if (!(c.folder && c.folder.path)) {
    return bitwardenSync(say);
  }
  const folder = require('./lib/folder');
  const { readLocal, unreadableLine } = require('./lib/store');
  const bwOn = Boolean(c.bitwarden && c.bitwarden.server);
  const store = openStore();
  const ledger = C.readLedger();
  const before = JSON.stringify(ledger);
  let code = 0;
  try {
    // PIN 잠금으로 잠겨 있으면(LockError) 아무 단계도 하지 않고 종료 코드 6
    let st = null;
    try {
      st = folder.state(store);
    } catch (e) {
      if (e.ksCode === 6) {
        say(`실패: ${e.message}`);
        return 6;
      }
      st = null;
    }
    let unreadable;
    try {
      ({ unreadable } = readLocal(store));
    } catch (e) {
      if (e.ksCode === 6) {
        say(`실패: ${e.message}`);
        return 6;
      }
      say(`실패: 바탕 저장소 항목 목록을 읽지 못해 동기화하지 않았습니다 (${e.message})`);
      return 1;
    }
    let fin = null;
    if (st) {
      try {
        fin = folder.syncIn(store, ledger);
      } catch (e) {
        fin = { error: e.message };
      }
    }
    const bwLines = [];
    if (bwOn) {
      try {
        code = await bitwardenSync((x) => bwLines.push(x), ledger, true);
      } catch (e) {
        bwLines.push(`실패: ${e.message}`);
        code = 1;
      }
    }
    let head;
    if (!st) {
      head = '실패: 폴더 키(keyring/KS_FOLDER_KEY)가 없어 폴더와 동기화하지 못했습니다. "keyring.js folder connect" 로 다시 연결하십시오.';
      code = code || 1;
    } else if (fin.error !== undefined) {
      head = `실패: 폴더에서 받지 못했습니다 (${fin.error})`;
      code = code || 1;
    } else if (fin.missing) {
      head = fin.lines[0];
    } else {
      const n = fin.counts;
      head = bwOn ? `폴더 받기: 받음 ${n.down}, 지움 ${n.delLocal}, 충돌 ${n.conflict}`
        : `동기화했습니다: 받음 ${n.down}, 바탕 저장소에서 지움 ${n.delLocal}, 충돌 ${n.conflict}, 실패 ${n.fail} (항목 ${fin.items}개)`;
      if (n.fail) {
        code = code || 1;
      }
    }
    bwLines.slice(0, 1).forEach(say);
    say(head);
    if (unreadable.length) {
      say(unreadableLine(unreadable));
      code = code || 1;
    }
    if (fin && fin.lines && !fin.missing) {
      fin.lines.forEach(say);
    }
    bwLines.slice(1).forEach(say);
    if (st) {
      try {
        folder.syncOut(store, ledger).forEach(say);
      } catch (e) {
        say(`실패: 폴더에 쓰지 못했습니다 (${e.message})`);
        code = code || 1;
      }
    }
  } finally {
    // 앞 단계가 중간에 멈춰도 기록부를 남긴다(Bitwarden 동기화가 붙인 ro 표시를 잃지 않게)
    if (JSON.stringify(ledger) !== before) {
      C.writeLedger(ledger);
    }
  }
  return code;
}

/**
 * Bitwarden 동기화. 오류는 "실패:" 줄로 남겨 목록 알림이 읽게 한다. ledger 는 같은 실행의 폴더 받기와 함께 쓰는 원래 수정 시각 기록부,
 * noted 는 읽지 못한 항목 줄을 부른 쪽(syncAll)이 낸다는 표시
 * @return {Promise<number>} 종료 코드
 */
async function bitwardenSync(say, ledger, noted) {
  const bw = require('./lib/bitwarden');
  try {
    (await bw.sync(openStore(), ledger, noted)).forEach(say);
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

/** Bitwarden 이나 동기화 폴더가 연결돼 있고 자동 동기화를 끄지 않았는지(config.json 의 bitwarden.server · folder.path · autoSync) */
function syncOn() {
  const c = C.readConfig();
  return Boolean((c.bitwarden && c.bitwarden.server) || (c.folder && c.folder.path)) && c.autoSync !== false;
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
 *   setup: 셋업 화면을 Bitwarden 탭으로 연다(cmdSetup)
 *   unlock: 표준 입력의 마스터 암호로 잠금 해제(셋업을 마친 뒤 다시 잠금 해제할 때 · 시험용)
 */
async function cmdBitwarden(args) {
  const bw = require('./lib/bitwarden');
  const sub = args[0];
  const base = openStore();
  if (sub === 'setup') {
    return cmdSetup([], 'bitwarden');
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

// ── 동기화 폴더 ───────────────────────────────────────────

/**
 * folder connect | disconnect [--remove-file] | status
 *   connect: 표준 입력 JSON {path, name, pass, confirm}. 연결되면 첫 동기화를 한다. 입력이 틀리면(암호 · 암호 확인 · 기기 이름) 종료 코드 1
 */
async function cmdFolder(args) {
  const folder = require('./lib/folder');
  const sub = args[0];
  if (sub === 'connect' && args.length === 1) {
    let o;
    try {
      o = JSON.parse(fs.readFileSync(0, 'utf8'));
    } catch (e) {
      o = null;
    }
    if (!o || typeof o !== 'object') {
      out('표준 입력에 JSON {"path", "name", "pass", "confirm"} 을 넣으십시오.');
      return 2;
    }
    try {
      folder.connect(o).forEach(out);
    } catch (e) {
      if (e instanceof folder.FolderError) {
        out(e.message);
        return 1;
      }
      throw e;
    }
    await cmdSync([]);
    return 0;
  }
  if (sub === 'disconnect' && (args.length === 1 || (args.length === 2 && args[1] === '--remove-file'))) {
    folder.disconnect({ removeFile: args[1] === '--remove-file' }).forEach(out);
    return 0;
  }
  if (sub === 'status' && args.length === 1) {
    folder.status().forEach(out);
    return 0;
  }
  out('사용: keyring.js folder connect | disconnect [--remove-file] | status');
  return 2;
}

// ── 셋업 · GitHub 로그인 ────────────────────────────────────

/**
 * 셋업: 셋업 화면(lib/screens.js syncScreen)을 띄우고 결과 줄을 출력한다. 값(암호 · API 키)은 화면 안에서만 쓴다.
 *   폴더 탭 [저장]: 연결(또는 경로 · 기기 이름 변경) 줄 -> 첫 동기화 결과 줄(실패하면 "첫 동기화 종료 코드: N" 도) -> 기기 이름을 바꿨으면 예전 이름 파일 정리 줄
 *   Bitwarden 탭 [저장]: 잠금 해제 줄 -> 동기화할 폴더 선택 화면. 해지: 해지 줄
 *   잠금 탭 [저장]: 잠금 켜기 · 설정 변경 줄. 해지: 잠금 끄기 줄(동기화하지 않음)
 *   닫으면 "취소했습니다"(종료 코드 1), 띄울 터미널이 없으면 종료 코드 3 과 사용자가 직접 실행할 명령
 * @param {string} [tab] 처음 열 탭(bitwarden | folder | lock). 없으면 폴더만 연결된 PC 는 폴더, 그 밖에는 Bitwarden
 */
async function cmdSetup(args, tab) {
  const r = await showScreen('sync', tab ? { tab } : {}, tab === 'bitwarden' ? ['bitwarden', 'setup'] : ['setup']);
  if (r.status === 'cancel') {
    out('취소했습니다');
    return 1;
  }
  if (r.status !== 'saved') {
    out(r.message || '셋업하지 못했습니다');
    return r.status === 'no-terminal' ? 3 : 1;
  }
  out(r.message);
  if (r.disconnected) {
    return 0;
  }
  if (r.next === 'sync') {
    // 첫 동기화: 실패해도 결과 줄이 보이게 출력하고 셋업은 성공으로 끝낸다(macOS · Windows 와 같음)
    const code = await cmdSync([]);
    if (code !== 0) {
      out(`첫 동기화 종료 코드: ${code}`);
    }
    // 경로 · 기기 이름만 바꾼 경우: 새 이름으로 쓴 뒤 예전 이름의 이 PC 파일을 지운다(다시 연결한 경우는 지우지 않음)
    if (r.renamedFrom) {
      require('./lib/folder').removeOldFile(r.renamedFrom).forEach(out);
    }
    return 0;
  }
  // 잠금 해제에 이어 동기화할 폴더를 고른다
  if (r.next === 'folders') {
    return cmdBitwarden(['folders']);
  }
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

// ── 삭제 준비 ───────────────────────────────────────────────

// 동기화 · 설정을 지울 때 지우는 설정 폴더의 이름. store.key 는 암호화 파일 저장소를 읽는 데 필요하므로 넣지 않는다
const UNINSTALL_FILES = ['bitwarden', 'folder', 'orig.json', 'last-sync.log', 'last-sync.started', 'pull.out', 'pull.out.done',
  'phone.json', 'agent.sock', 'agent-exit.json', 'lock-fails.json'];

/** 동기화 연결 정보 · 설정 · 캐시를 지운다. 설정의 linux 부분(저장소 종류)은 남긴 항목을 다시 찾는 데 필요하므로 남긴다. 결과 줄 */
function removeSettings(base) {
  const dir = C.confDir();
  require('./lib/bitwarden').disconnect(base);
  const lines = require('./lib/folder').disconnect({ removeFile: false }, base).filter((l) => /^실패:/.test(l));
  UNINSTALL_FILES.forEach((f) => fs.rmSync(path.join(dir, f), { recursive: true, force: true }));
  const keep = C.readConfig().linux;
  if (keep) {
    C.writeConfig({ linux: keep });
  } else {
    fs.rmSync(path.join(dir, 'config.json'), { force: true });
  }
  const cache = path.join(process.env.XDG_CACHE_HOME || path.join(C.home(), '.cache'), 'agent-keyring');
  ['seen-version', 'last-check', 'latest-CHANGELOG.md', 'notified'].forEach((f) => fs.rmSync(path.join(cache, f), { force: true }));
  lines.unshift('동기화 연결 정보와 설정을 지웠습니다(Bitwarden 금고와 동기화 폴더의 파일은 그대로)');
  const items = ['KS_BW_API', 'KS_BW_KEY', 'KS_BW_TOKEN', 'KS_FOLDER_KEY'].filter((n) => base.get(n, false));
  if (items.length) {
    lines.push(`실패: 연결 정보를 지우지 못했습니다: ${items.map((n) => `keyring/${n}`).join(', ')}`);
  }
  return lines;
}

/** uninstall: 플러그인을 지우기 전 정리(macOS bw.js cmdUninstall 과 같은 순서). 값을 되돌리지 못하면 멈추고 지우지 말라고 알린다 */
async function cmdUninstall(args) {
  if (args.length) {
    out('사용: keyring.js uninstall');
    return 2;
  }
  const L = require('./lib/lockstore');
  const stop = '정리를 멈췄습니다. 암호화된 항목이 남아 있을 수 있으니 플러그인을 삭제하지 마십시오';
  const c = await showScreen('uninstall', {}, ['uninstall']);
  if (c.status === 'cancel') {
    out('취소했습니다. 바꾼 것이 없습니다. 정리하지 않고 플러그인을 삭제하면 암호화된 항목을 읽을 수 없습니다');
    return 1;
  }
  if (c.status !== 'saved') {
    out(c.message || '확인 화면을 띄우지 못했습니다');
    return c.status === 'no-terminal' ? 3 : 1;
  }
  if (L.lockState(openStore()) === 'locked') {
    const u = await showScreen('unlock', {}, ['uninstall']);
    if (u.status !== 'saved') {
      out(u.status === 'cancel' ? '잠금을 해제하지 않았습니다' : u.message || '잠금을 해제하지 못했습니다');
      out(stop);
      return u.status === 'no-terminal' ? 3 : 6;
    }
  }
  const lines = [];
  const syncLock = path.join(C.ensureDir(C.confDir()), 'sync.lock');
  if (!C.lock(syncLock, 60)) {
    out(`동기화가 진행 중입니다 (${syncLock}). 끝난 뒤 다시 실행하십시오`);
    out(stop);
    return 1;
  }
  try {
    const store = openStore();
    const base = L.baseOf(store);
    try {
      if (L.lockState(store) === 'off') {
        lines.push('잠금을 쓰지 않습니다');
      } else {
        lines.push(...L.disable(store));
      }
      const all = base.all();
      const sealed = Object.keys(all).filter((n) => require('./lib/vault').isSealed(all[n].pw)).sort();
      if (sealed.length) {
        throw new Error(`암호화된 채 남은 항목이 있습니다: ${sealed.join(', ')}`);
      }
    } catch (e) {
      out(e.message);
      out(stop);
      return e.ksCode || 1;
    }
    const git = require('child_process').spawnSync('sh', [path.join(__dirname, '..', 'git.sh'), 'disconnect', '--all'], { encoding: 'utf8' });
    lines.push(`${git.stdout || ''}${git.stderr || ''}`.trim() || 'git 연결 없음');
    L.lockNow();
    if (c.settings) {
      lines.push(...removeSettings(base));
    } else {
      lines.push(`동기화 연결 정보와 설정은 남겼습니다: ${C.confDir()}`);
    }
  } finally {
    C.unlock(syncLock);
  }
  if (c.settings) {
    // 빈 폴더만 지운다. 남은 파일은 알린다
    let left = [];
    try {
      left = fs.readdirSync(C.confDir()).sort();
      if (!left.length) {
        fs.rmdirSync(C.confDir());
      }
    } catch (e) {
      left = [];
    }
    if (left.length) {
      lines.push(`설정 폴더에 남긴 파일: ${left.join(', ')} (${C.confDir()}). config.json · store.key 는 저장한 항목을 다시 읽는 데 필요합니다`);
    }
  }
  lines.push('저장한 항목은 이 기기에 그대로 남아 있습니다. 다시 설치하면 그대로 쓸 수 있습니다');
  lines.forEach((l) => out(l));
  if (lines.join('\n').includes('실패:')) {
    out('위의 실패한 줄을 확인한 뒤 다시 실행하십시오');
    return 1;
  }
  const skill = path.resolve(__dirname, '..', '..');
  const m = /\/\.claude\/plugins\/cache\/([^/]+)\/agent-keyring\//.exec(skill);
  out(`정리를 마쳤습니다. 이제 삭제할 수 있습니다: ${m ? `claude plugin uninstall agent-keyring@${m[1]}` : `설치한 도구에서 플러그인을 삭제하거나 스킬 폴더를 지웁니다: ${skill}`}`);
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

/** 잠긴 상태를 만나면 잠금 해제 화면을 띄울 수 있는 명령(값을 읽거나 쓰는 사용자 명령, 표준 입력을 읽지 않는 것) */
const LOCK_PROMPT = ['get', 'with', 'copy', 'save', 'edit', 'rename', 'delete', 'sync', 'import'];

/** 동기화 명령(잠기면 종료 코드 6 을 돌려줌. 예외가 아님) */
function isSyncCmd(cmd, args) {
  return (cmd === 'sync' && !args.length) || (cmd === 'bitwarden' && ['sync', 'pull'].includes(args[0]));
}

/** 이 명령이 잠긴 상태를 만나면 잠금 해제 화면을 띄울지: 표준 입력 · 출력이 모두 터미널이고 값을 다루는 명령 */
function canPromptUnlock(cmd, args) {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY) && (LOCK_PROMPT.includes(cmd) || isSyncCmd(cmd, args));
}

/**
 * 명령을 실행한다. 잠긴 상태(LockError, 동기화는 종료 코드 6)를 만나고 사용자 터미널에서 실행한 것이면 잠금 해제 화면을 띄우고,
 * 풀리면 동기화가 연결돼 있을 때 뒤에서 한 번 받은 뒤(동기화 명령은 제외) 명령을 한 번 다시 실행한다. 화면을 취소하면 종료 코드 6.
 * 터미널이 아니면(에이전트 · cron) 화면 없이 종료 코드 6. PIN 은 화면에서만 받는다
 */
async function main(argv) {
  const [cmd, ...args] = argv;
  let code = null;
  let lockErr = null;
  try {
    code = await dispatch(cmd, args);
  } catch (e) {
    if (e.ksCode !== 6 || !canPromptUnlock(cmd, args)) {
      throw e;
    }
    lockErr = e;
  }
  if (!lockErr && !(code === 6 && isSyncCmd(cmd, args) && canPromptUnlock(cmd, args))) {
    return code;
  }
  const L = require('./lib/lockstore');
  if (L.lockState(openStore()) !== 'locked') {
    // 지금은 잠겨 있지 않음(상주 프로그램 응답 지연 등): 화면 없이 그 결과대로
    if (lockErr) {
      throw lockErr;
    }
    return code;
  }
  const r = await showScreen('unlock', {}, ['unlock']);
  if (r.status !== 'saved') {
    throw new L.LockError();
  }
  err(r.message);
  if (!isSyncCmd(cmd, args)) {
    await pullAfterUnlock();
  }
  return dispatch(cmd, args);
}

async function dispatch(cmd, args) {
  switch (cmd) {
    case 'list': return cmdList(args);
    case 'get': return cmdGet(args);
    case 'save': return cmdSave(args);
    case 'rename': return cmdRename(args);
    case 'edit': return cmdEdit(args);
    case 'delete': return cmdDelete(args);
    case 'with': return cmdWith(args);
    case 'copy': return cmdCopy(args);
    case 'clip-clear': return cmdClipClear(args);
    case 'sync': return cmdSync(args);
    case 'lock': return cmdLock();
    case 'unlock': return cmdUnlock(args);
    case 'phone': return cmdPhone(args);
    case 'phone-serve': return cmdPhoneServe();
    case 'status': return cmdStatus();
    case 'setup': return cmdSetup(args);
    case 'tui': return cmdTui(args);
    case 'store': out(describeStore(openStore())); return 0;
    case 'import': return cmdImport(args);
    case 'migrate': return cmdMigrate(args);
    case 'update': return require('./lib/update').runUpdate(args, out, err, [NODE, SELF]);
    case 'bitwarden': return cmdBitwarden(args);
    case 'folder': return cmdFolder(args);
    case 'uninstall': return cmdUninstall(args);
    default:
      out('사용: keyring.js list | get | save | edit | rename | delete | with | copy | sync | lock | unlock | phone | status | setup | store | import | migrate | update | bitwarden | folder | uninstall');
      return 2;
  }
}

/** 잠김(종료 코드 6)으로 끝날 때 폰 승인을 등록했으면 안내 한 줄(표준 오류) */
function phoneHint() {
  try {
    const store = openStore();
    if (store.inner && require('./lib/phone').registered(store.inner)) {
      err('폰 승인으로 열려면: keyring.js unlock --phone');
    }
  } catch (e) {
    // 안내는 덧붙는 것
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
    if (e.ksCode === 6) {
      phoneHint();
    }
    process.exitCode = e.ksCode;
    return;
  }
  out(`오류: ${e.message}`);
  process.exitCode = 1;
});
