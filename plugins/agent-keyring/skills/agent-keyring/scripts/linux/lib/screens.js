'use strict';
// 입력창 화면: 저장(제목 · 사용자 이름 · 암호 · 웹사이트 · 메모) · 셋업(키링 동기화: Bitwarden 탭 · 폴더 탭) · Bitwarden 폴더 선택.
// 화면 문구는 창 언어(lib/i18n.js tr)로, 화면에 보이는 오류는 다른 코드의 한글 문장을 그대로 tr 에 넣어 옮긴다(번역 목록의 patterns).
// 값(암호 · 토큰)은 이 프로세스 안에서 바로 저장소에 넣고, 밖으로는 저장한 칸과 암호 길이만 돌려준다
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Field, Check, Link, Tabs, runForm } = require('./form');
const { checkItem, inspectSecret, readConfig, writeConfig, home, openUrl } = require('./common');
const { describeStore } = require('./store');
const { tr } = require('./i18n');

/** 저장 입력창. 저장하면 {status: 'saved', title, user, site, memo, pwLength}, 취소하면 {status: 'cancel'} */
async function saveScreen(req, store, term) {
  const fields = [
    new Field({ key: 'title', label: tr('제목'), value: req.title || 'keyring/' }),
    new Field({ key: 'user', label: tr('사용자 이름'), value: req.user || '' }),
    new Field({ key: 'pw', label: tr('암호'), secret: true, placeholder: tr('붙여 넣기 가능 (화면에는 * 로)') }),
    new Field({ key: 'site', label: tr('웹사이트'), value: req.site || '', placeholder: 'https://...' }),
    // 메모는 긴 글이 보이게 5줄 높이로 줄을 바꿔 보인다(값은 한 줄)
    new Field({ key: 'memo', label: tr('메모'), value: req.memo || '', placeholder: tr('용도. 인증: 방식. 범위: 권한. 만료: YYYY-MM-DD'), rows: 5 }),
  ];
  const f = (k) => fields.find((x) => x.key === k);
  // 처음 커서: 제목이 비었으면(keyring/ 만) 제목, 아니면 비어 있는 첫 칸, 모두 채워져 있으면 암호
  const firstEmpty = fields.find((x) => x.key !== 'title' && !x.value);
  const start = /^keyring\/?$/.test(f('title').value) ? 'title' : firstEmpty ? firstEmpty.key : 'pw';
  let checked = false;
  const result = await runForm({
    title: `agent-keyring  ${tr('키링에 저장')}`,
    items: fields,
    start,
    help: tr('Tab 다음 칸  Enter 다음/저장  Ctrl+S 저장  Esc 취소'),
    buttons: [
      {
        label: tr('저장'),
        action: async () => {
          let title = f('title').value.trim().replace(/^(env|aisecrets)\//, 'keyring/');
          if (!/^keyring\//.test(title) && /^[A-Za-z0-9_]+$/.test(title)) {
            title = `keyring/${title}`;
          }
          f('title').value = title;
          if (!/^keyring\/[A-Z0-9_]+$/.test(title)) {
            return { message: [{ text: tr('제목 규칙에 맞지 않음: {0} (keyring/ 뒤 영문 대문자, 숫자, _)', title), style: 'err' }], focus: 'title' };
          }
          const pw = f('pw').value;
          if (!checked) {
            checked = true;
            const x = inspectSecret(pw, f('user').value, f('site').value, f('memo').value);
            if (x.notes.length || x.warnings.length) {
              if (x.user !== f('user').value) {
                f('user').value = x.user;
              }
              if (x.site !== f('site').value) {
                f('site').value = x.site;
              }
              if (x.memo !== f('memo').value) {
                f('memo').value = x.memo;
              }
              return {
                message: x.notes.map((t) => ({ text: t, style: 'ok' }))
                  .concat(x.warnings.map((t) => ({ text: t, style: 'warn' })))
                  .concat([{ text: tr('확인한 뒤 다시 저장'), style: 'bold' }]),
              };
            }
          }
          const name = title.slice('keyring/'.length);
          const item = { user: f('user').value.trim(), pw, site: f('site').value.trim(), memo: f('memo').value.trim() };
          const err = checkItem(name, item);
          if (err) {
            return { message: [{ text: tr(err), style: 'err' }], focus: !item.user ? 'user' : !item.pw ? 'pw' : undefined };
          }
          try {
            store.save(name, item);
          } catch (e) {
            return { message: [{ text: tr(e.message), style: 'err' }] };
          }
          return { done: { status: 'saved', title, user: item.user, site: item.site, memo: item.memo, pwLength: Array.from(pw).length } };
        },
      },
      { label: tr('취소'), action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  return result || { status: 'cancel' };
}

// ── 셋업 화면(키링 동기화: Bitwarden 탭 · 폴더 탭) ─────────────

const BW_DEFAULT = 'https://vault.bitwarden.com';

/** 칸이 정해진 실패(셋업 화면이 그 칸 이름을 빨갛게 표시). message 는 한글(화면에 보일 때 tr 로 옮김) */
function setupError(message, field) {
  const e = new Error(message);
  e.field = field;
  return e;
}

/** Bitwarden 탭 상태 줄: 마지막 동기화 시각(bitwarden/base.json 의 synced) */
function bwStatusText(on) {
  if (!on) {
    return tr('연결 안 됨');
  }
  const bw = require('./bitwarden');
  let b = null;
  try {
    b = JSON.parse(fs.readFileSync(bw.baseFile(), 'utf8'));
  } catch (e) {
    b = null;
  }
  return b && b.synced ? tr('{0} 동기화', require('./folder').shortTime(b.synced)) : tr('연결됨');
}

/**
 * 셋업 화면의 처음 상태. 처음 열 탭은 want(bitwarden | folder)가 있으면 그 탭, 없으면 폴더만 연결된 PC 는 폴더, 그 밖에는 Bitwarden(서버 접속은 확인하지 않음)
 * @return {{tab: string, bitwarden: Object, folder: Object}} 탭마다 connected(해지 버튼) · status(상태 줄) · values(칸 값),
 *   Bitwarden 은 hasSecret(저장된 client_secret), 폴더는 confirm(암호 확인 칸 표시) · keyed(폴더 키가 있는 연결)
 */
function syncState(store, want) {
  const bw = require('./bitwarden');
  const folder = require('./folder');
  const c = readConfig();
  const api = store.get('KS_BW_API', true);
  const bwOn = Boolean(api || store.get('KS_BW_KEY', false) || fs.existsSync(bw.vaultFile()));
  const f = c.folder || {};
  let st = null;
  try {
    st = f.path ? folder.state(store) : null;
  } catch (e) {
    st = null;
  }
  const folderOn = Boolean(f.path);
  const dir = folder.shown(f.path || expandHome(folder.DEFAULT_DIR));
  return {
    tab: want === 'bitwarden' || want === 'folder' ? want : folderOn && !bwOn ? 'folder' : 'bitwarden',
    bitwarden: {
      connected: bwOn,
      hasSecret: Boolean(api && api.pw),
      status: bwStatusText(bwOn),
      values: { server: (c.bitwarden && c.bitwarden.server) || BW_DEFAULT, id: api ? api.user : '', secret: '', pw: '' },
    },
    folder: {
      connected: folderOn,
      keyed: Boolean(st),
      status: folder.statusText(store),
      confirm: !st && folder.needsConfirm(dir),
      values: { path: dir, name: (f.device && f.device.name) || os.hostname(), pass: '', confirm: '' },
    },
  };
}

/**
 * 폴더 탭 [저장](macOS saveFolder 와 같음). 연결돼 있고 동기화 암호를 비웠으면 경로 · 기기 이름만 바꾼다(folder.update).
 * 그 밖에는 폴더에 키링 파일이 없는데 암호 확인 칸이 숨어 있으면(경로를 직접 입력한 경우) 칸을 보이고(state.folder.confirm) confirm 칸 오류를 낸다.
 * 아니면 연결한다(folder.connect). 첫 동기화 · 이름 변경 정리는 부른 쪽(keyring.js cmdSetup)이 한다
 * @param {Object} state syncState()
 * @param {{path: string, name: string, pass: string, confirm: string}} v 칸 값
 * @return {{lines: string[], renamedFrom: string}} 결과 줄, 경로 · 이름 변경으로 기기 이름을 바꿨으면 예전 이름(아니면 '')
 */
function saveFolder(state, v, store) {
  const folder = require('./folder');
  let st = null;
  try {
    st = folder.state(store);
  } catch (e) {
    st = null;
  }
  if (st && !v.pass) {
    const lines = folder.update(st, v);
    const name = String(v.name || '').trim() || os.hostname();
    return { lines, renamedFrom: name !== st.device.name ? st.device.name : '' };
  }
  if (!state.folder.confirm && folder.needsConfirm(v.path)) {
    state.folder.confirm = true;
    throw setupError('폴더에 키링 파일이 없습니다. 암호 확인을 입력하십시오.', 'confirm');
  }
  const lines = folder.connect({ path: v.path, name: v.name, pass: v.pass, confirm: state.folder.confirm ? v.confirm : undefined }, store);
  return { lines, renamedFrom: '' };
}

/**
 * Bitwarden 탭 [저장](macOS saveBitwarden 과 같음): API 키를 바탕 저장소에 두고 잠금을 푼다. 이어서 동기화할 폴더를 고르게 next: 'folders'.
 * 연결돼 있고 마스터 암호를 비웠으면 서버 주소 · client_id 가 그대로이고 사용자 키가 있을 때만 client_secret 을 갱신한다.
 * 그 밖에는 아무것도 쓰기 전에 마스터 암호 칸 오류를 낸다(잠금을 다시 풀어야 함)
 * @param {{server: string, id: string, secret: string, pw: string}} v 칸 값
 * @return {Promise<{message: string, next: (string|undefined)}>}
 */
async function saveBitwarden(v, store) {
  const bw = require('./bitwarden');
  const api0 = store.get('KS_BW_API', true);
  const server = String(v.server || '').trim().replace(/\/+$/, '');
  try {
    bw.urls(server);
  } catch (e) {
    throw setupError(e.message, 'server');
  }
  const id = String(v.id || '').trim();
  if (!/^user\.[\w-]+$/.test(id)) {
    throw setupError('client_id 는 user. 으로 시작합니다', 'id');
  }
  const secret = String(v.secret || '').trim() || (api0 && api0.user === id ? api0.pw : '');
  if (!secret) {
    throw setupError('client_secret 을 입력하십시오', 'secret');
  }
  if (!v.pw) {
    const server0 = (readConfig().bitwarden || {}).server || '';
    if (!(api0 && api0.user === id && server0 === server && store.get('KS_BW_KEY', false))) {
      throw setupError('마스터 암호를 입력하십시오', 'pw');
    }
    if (secret === api0.pw) {
      return { message: 'Bitwarden 설정은 그대로입니다.' };
    }
    // 서버 주소 · client_id 가 같으므로 API 키만 바꾸고 접근 토큰을 버린다
    bw.saveSetup(store, server, id, secret);
    return { message: 'Bitwarden client_secret 을 바꿨습니다.' };
  }
  bw.saveSetup(store, server, id, secret);
  try {
    return { message: await bw.unlock(store, v.pw), next: 'folders' };
  } catch (e) {
    // 마스터 암호 틀림(종료 코드 5)은 마스터 암호 칸
    e.field = e.ksCode === 5 ? 'pw' : '';
    throw e;
  }
}

/** 해지 확인 화면. 폴더는 체크(기본 해제)로 폴더의 이 PC 파일도 지울지 고른다. 취소하면 null, 해지하면 {removeFile} */
async function confirmDisconnect(tab, term) {
  const folderTab = tab === 'folder';
  const items = folderTab ? [new Check({ key: 'removeFile', label: '', text: tr('이 PC 파일도 폴더에서 지우기'), value: false })] : [];
  const text = folderTab
    ? tr('이 PC 의 폴더 키 · 병합 기준 · 설정의 폴더 경로를 지웁니다. 바탕 저장소의 항목과 폴더 안의 다른 기기 파일은 그대로 남습니다.')
    : tr('이 기기의 API 키 · 사용자 키 · 로컬 사본을 지웁니다. 바탕 저장소의 항목과 Bitwarden 금고의 항목은 그대로 남습니다.');
  return runForm({
    title: `agent-keyring  ${folderTab ? tr('폴더 동기화를 해지할까요?') : tr('Bitwarden 연결을 해지할까요?')}`,
    items,
    info: [{ text, style: 'warn' }],
    start: 'cancel',
    help: folderTab ? tr('Space 선택  Tab 다음  Enter 확인  Esc 취소') : tr('←/→ 버튼  Enter 확인  Esc 취소'),
    buttons: [
      { key: 'ok', label: tr('해지'), action: () => ({ done: { removeFile: folderTab && items[0].value } }) },
      { key: 'cancel', label: tr('취소'), action: () => ({ done: null }) },
    ],
  }, term);
}

/**
 * 셋업 화면(키링 동기화): Bitwarden 탭(서버 주소 · API 키 · 마스터 암호로 잠금 해제)과 폴더 탭(폴더 · 기기 이름 · 동기화 암호로 연결).
 * 탭 머리줄에서 ←/→ 로 탭을 바꾼다. [저장]은 지금 탭만 처리한다(두 탭을 한 번에 저장하지 않음). [해지]는 연결된 탭에만 있고 확인 화면을 거친다.
 * 실패하면 이유를 화면에 보여 주고(칸이 정해진 실패는 그 칸 이름을 빨갛게) 다시 받는다. 다시 받을 암호 칸은 비운다
 * (마스터 암호는 늘, 동기화 암호 · 암호 확인은 그 칸이 틀렸을 때). 값은 이 프로세스 안에서만 쓰고 결과에 넣지 않는다.
 * 폴더 경로는 직접 입력한다(~ 는 홈 폴더). 암호 확인 칸은 폴더에 키링 파일이 없을 때만 보인다(화면을 열 때 · 폴더 칸을 고친 뒤 떠날 때 · [저장] 때 판정)
 * @param {{tab: (string|undefined)}} req tab: 처음 열 탭(bitwarden | folder). 없으면 syncState 규칙
 * @return {Promise<Object>} {status: 'saved', tab, message, next: 'sync' | 'folders' | undefined, renamedFrom, disconnected} · {status: 'cancel'}
 */
async function syncScreen(req, store, term) {
  const bw = require('./bitwarden');
  const folder = require('./folder');
  const state = syncState(store, req && req.tab);
  const tabs = new Tabs({ key: 'tab', labels: ['Bitwarden', tr('폴더')], value: state.tab === 'folder' ? 1 : 0 });
  const tabName = () => (tabs.value === 1 ? 'folder' : 'bitwarden');
  const b = state.bitwarden.values;
  const bf = {
    server: new Field({ key: 'server', label: tr('서버 주소'), value: b.server }),
    id: new Field({ key: 'id', label: 'client_id', value: b.id, placeholder: 'user.xxxxxxxx-...' }),
    secret: new Field({ key: 'secret', label: 'client_secret', secret: true, placeholder: state.bitwarden.hasSecret ? tr('비워 두면 저장된 값 사용') : tr('붙여 넣기 가능 (화면에는 * 로)') }),
    pw: new Field({ key: 'pw', label: tr('마스터 암호'), secret: true, placeholder: tr('저장하지 않음') }),
  };
  // 입력 칸 위 링크: 서버 주소 칸에 맞는 웹 금고의 API 키 화면(macOS 셋업 창의 링크와 같음). 브라우저를 열 수 없으면 주소만 보인다
  const apiKeyLink = new Link({
    key: 'apikey',
    text: tr('Bitwarden 웹 금고에서 API 키 보기 (설정 > 보안 > 키)'),
    action: () => {
      const url = bw.apiKeyPage(bf.server.value);
      return { message: [{ text: openUrl(url) ? tr('브라우저에서 열었음: {0}', url) : tr('브라우저에서 열 주소: {0}', url) }] };
    },
  });
  const fv = state.folder.values;
  // 폴더 칸을 고친 뒤 떠나면 암호 확인 칸을 다시 판정한다(폴더 키가 있는 연결은 경로만 바꾸므로 보이지 않음. [저장] 때 다시 판정)
  let judged = fv.path;
  const ff = {
    path: new Field({
      key: 'path',
      label: tr('폴더'),
      value: fv.path,
      onLeave: (x) => {
        if (x.value === judged) {
          return;
        }
        judged = x.value;
        state.folder.confirm = !state.folder.keyed && folder.needsConfirm(expandHome(x.value));
        if (!state.folder.confirm) {
          ff.confirm.value = '';
        }
      },
    }),
    name: new Field({ key: 'name', label: tr('기기 이름'), value: fv.name }),
    pass: new Field({ key: 'pass', label: tr('동기화 암호'), secret: true, placeholder: state.folder.keyed ? tr('비워 두면 저장된 값 사용') : '' }),
    confirm: new Field({ key: 'confirm', label: tr('암호 확인'), secret: true, show: () => state.folder.confirm }),
  };

  const save = async () => {
    const tab = tabName();
    try {
      if (tab === 'folder') {
        judged = ff.path.value;
        const r = saveFolder(state, { path: expandHome(ff.path.value), name: ff.name.value, pass: ff.pass.value, confirm: ff.confirm.value }, store);
        return { done: { status: 'saved', tab, message: r.lines.join('\n'), next: 'sync', renamedFrom: r.renamedFrom } };
      }
      const r = await saveBitwarden({ server: bf.server.value, id: bf.id.value, secret: bf.secret.value, pw: bf.pw.value }, store);
      return { done: { status: 'saved', tab, message: r.message, next: r.next } };
    } catch (e) {
      const field = e.field || '';
      if (tab === 'bitwarden') {
        bf.pw.value = '';
      } else if (field === 'pass') {
        ff.pass.value = '';
        ff.confirm.value = '';
      } else if (field === 'confirm') {
        ff.confirm.value = '';
      }
      return { message: [{ text: tr(e.message), style: 'err' }], error: field, focus: field || (tab === 'bitwarden' ? 'pw' : undefined) };
    }
  };

  let start = 'tab';
  for (;;) {
    const r = await runForm({
      title: `agent-keyring  ${tr('키링 동기화')}`,
      items: [tabs],
      groups: [[apiKeyLink, bf.server, bf.id, bf.secret, bf.pw], [ff.path, ff.name, ff.pass, ff.confirm]],
      start,
      status: () => state[tabName()].status,
      help: tr('Tab 다음 칸  ←/→ 탭  Ctrl+S 저장  Esc 닫기'),
      buttons: [
        { key: 'save', label: tr('저장'), action: save },
        { key: 'close', label: tr('닫기'), action: () => ({ done: { status: 'cancel' } }) },
        // 지금 탭의 연결을 끊는다(확인 화면을 한 번 더 띄움). 연결된 탭에만
        { key: 'off', label: tr('해지'), show: () => state[tabName()].connected, action: () => ({ done: { status: 'disconnect', tab: tabName() } }) },
      ],
    }, term);
    if (!r || r.status === 'cancel') {
      return { status: 'cancel' };
    }
    if (r.status !== 'disconnect') {
      return r;
    }
    const c = await confirmDisconnect(r.tab, term);
    if (c) {
      const lines = r.tab === 'folder' ? folder.disconnect({ removeFile: c.removeFile }, store) : bw.disconnect(store);
      return { status: 'saved', tab: r.tab, message: lines.join('\n'), disconnected: true };
    }
    // 확인 화면에서 취소하면 셋업 화면으로 돌아온다(칸 값 · 탭 유지)
    start = 'off';
  }
}

/**
 * 동기화할 Bitwarden 폴더 선택 창. keyring 폴더는 늘 포함, 다른 폴더는 체크로 고른다(읽기 전용). 끝나면 {status: 'saved', message}
 */
async function foldersScreen(req, store, term) {
  const bw = require('./bitwarden');
  const base = store;
  const choices = await bw.folderChoices(base);
  if (!choices.names.length) {
    return { status: 'saved', message: `${choices.primary} 폴더 밖의 폴더가 없습니다.` };
  }
  const checks = choices.names.map((n, i) => new Check({ key: `f${i}`, label: n, value: choices.selected.includes(n) }));
  const result = await runForm({
    title: `agent-keyring  ${tr('동기화할 Bitwarden 폴더')}`,
    items: checks,
    info: [{ text: tr('{0} 폴더는 늘 포함하고 키링으로 저장 · 변경 · 삭제합니다. 다른 폴더는 읽기와 with 에만 쓰고, 이름은 대문자와 _ 로 바꾸며(github.com -> GITHUB_COM) 겹치면 _2, _3 을 붙입니다', choices.primary), style: 'dim' }],
    help: tr('Space 선택  Tab 다음  Enter 저장  Esc 취소'),
    buttons: [
      { label: tr('저장'), action: () => ({ done: { status: 'saved', message: bw.applyFolders(choices, choices.names.filter((n, i) => checks[i].value)) } }) },
      { label: tr('취소'), action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  return result || { status: 'cancel' };
}

/** ~ 로 시작하는 폴더 경로를 홈 폴더로 */
function expandHome(p) {
  const s = String(p || '').trim();
  return s === '~' ? home() : s.startsWith('~/') ? path.join(home(), s.slice(2)) : s;
}

module.exports = { saveScreen, syncScreen, syncState, saveFolder, saveBitwarden, foldersScreen, expandHome };
