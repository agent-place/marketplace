'use strict';
// 입력창 화면 두 가지: 저장(제목 · 사용자 이름 · 암호 · 웹사이트 · 메모) · 셋업(동기화 방식).
// 값(암호 · 토큰)은 이 프로세스 안에서 바로 저장소에 넣고, 밖으로는 저장한 칸과 암호 길이만 돌려준다
const path = require('path');
const { Field, Choice, Check, runForm } = require('./form');
const { checkItem, inspectSecret, readConfig, writeConfig, home } = require('./common');
const { describeStore } = require('./store');

/** 저장 입력창. 저장하면 {status: 'saved', title, user, site, memo, pwLength}, 취소하면 {status: 'cancel'} */
async function saveScreen(req, store, term) {
  const fields = [
    new Field({ key: 'title', label: '제목', value: req.title || 'keyring/' }),
    new Field({ key: 'user', label: '사용자 이름', value: req.user || '' }),
    new Field({ key: 'pw', label: '암호', secret: true, placeholder: '붙여 넣기 가능 (화면에는 * 로)' }),
    new Field({ key: 'site', label: '웹사이트', value: req.site || '', placeholder: 'https://...' }),
    new Field({ key: 'memo', label: '메모', value: req.memo || '', placeholder: '용도. 인증: 방식. 범위: 권한. 만료: YYYY-MM-DD' }),
  ];
  const f = (k) => fields.find((x) => x.key === k);
  // 처음 커서: 제목이 비었으면(keyring/ 만) 제목, 아니면 비어 있는 첫 칸, 모두 채워져 있으면 암호
  const firstEmpty = fields.find((x) => x.key !== 'title' && !x.value);
  const start = /^keyring\/?$/.test(f('title').value) ? 'title' : firstEmpty ? firstEmpty.key : 'pw';
  let checked = false;
  const result = await runForm({
    title: 'agent-keyring  키링에 저장',
    items: fields,
    start,
    info: [{ text: '제목은 keyring/ 로 시작 (keyring/ 뒤는 영문 대문자, 숫자, _). 값은 이 창에서 바로 저장소에 들어가고 AI 에게 가지 않음', style: 'dim' }],
    help: 'Tab 다음 칸  Enter 다음/저장  Ctrl+S 저장  Esc 취소',
    buttons: [
      {
        label: '저장',
        action: () => {
          let title = f('title').value.trim().replace(/^(env|aisecrets)\//, 'keyring/');
          if (!/^keyring\//.test(title) && /^[A-Za-z0-9_]+$/.test(title)) {
            title = `keyring/${title}`;
          }
          f('title').value = title;
          if (!/^keyring\/[A-Z0-9_]+$/.test(title)) {
            return { message: [{ text: `제목 규칙에 맞지 않음: ${title} (keyring/ 뒤 영문 대문자, 숫자, _)`, style: 'err' }], focus: 'title' };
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
                  .concat([{ text: '확인한 뒤 다시 저장', style: 'bold' }]),
              };
            }
          }
          const name = title.slice('keyring/'.length);
          const item = { user: f('user').value.trim(), pw, site: f('site').value.trim(), memo: f('memo').value.trim() };
          const err = checkItem(name, item);
          if (err) {
            return { message: [{ text: err, style: 'err' }], focus: !item.user ? 'user' : !item.pw ? 'pw' : undefined };
          }
          store.save(name, item);
          return { done: { status: 'saved', title, user: item.user, site: item.site, memo: item.memo, pwLength: Array.from(pw).length } };
        },
      },
      { label: '취소', action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  return result || { status: 'cancel' };
}

/**
 * Bitwarden 셋업 입력창: 서버 주소 · API 키 · 마스터 암호로 잠금을 풀고 저장소를 Bitwarden 으로 바꾼다.
 * 값은 이 창 안에서만 쓴다(API 키는 바탕 저장소, 마스터 암호는 버림). 끝나면 {status: 'saved', message}, 취소하면 {status: 'cancel'}
 */
async function bitwardenScreen(req, store, term) {
  const bw = require('./bitwarden');
  const base = store.base || store;
  const old = base.get('KS_BW_API', false);
  const fields = [
    new Field({ key: 'server', label: '서버 주소', value: req.server || 'https://vault.bitwarden.com' }),
    new Field({ key: 'id', label: 'client_id', value: req.clientId || '', placeholder: 'user.xxxxxxxx-...' }),
    new Field({ key: 'secret', label: 'client_secret', secret: true, placeholder: old ? '비워 두면 저장된 값 사용' : '붙여 넣기 가능 (화면에는 * 로)' }),
    new Field({ key: 'pw', label: '마스터 암호', secret: true, placeholder: '저장하지 않음' }),
  ];
  const f = (k) => fields.find((x) => x.key === k);
  const result = await runForm({
    title: 'agent-keyring  Bitwarden 저장소',
    items: fields,
    start: req.clientId ? (old ? 'pw' : 'secret') : 'id',
    info: [{ text: 'API 키: Bitwarden 웹 금고 > 설정 > 보안 > 키 > API 키 보기. 항목은 금고의 keyring 폴더에서만 읽음. 값은 이 창에서만 쓰고 AI 에게 가지 않음', style: 'dim' }],
    help: 'Tab 다음 칸  Enter 다음/잠금 해제  Ctrl+S 잠금 해제  Esc 취소',
    buttons: [
      {
        label: '잠금 해제',
        action: async () => {
          try {
            bw.saveSetup(base, f('server').value, f('id').value.trim(), f('secret').value.trim());
            const message = await bw.unlock(base, f('pw').value);
            bw.setStore('bitwarden');
            return { done: { status: 'saved', message } };
          } catch (e) {
            f('pw').value = '';
            const focus = /client_id/.test(e.message) ? 'id' : /client_secret|API 키/.test(e.message) ? 'secret' : /서버/.test(e.message) ? 'server' : 'pw';
            return { message: [{ text: e.message, style: 'err' }], focus };
          }
        },
      },
      { label: '취소', action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  return result || { status: 'cancel' };
}

/** ~ 로 시작하는 폴더 경로를 홈 폴더로 */
function expandHome(p) {
  const s = String(p || '').trim();
  return s === '~' ? home() : s.startsWith('~/') ? path.join(home(), s.slice(2)) : s;
}

/**
 * 셋업 입력창. 저장하면 설정 파일을 쓰고(토큰은 저장소 keyring/KS_GIT_TOKEN) {status: 'saved', tokenNote} 를 돌려준다
 */
async function setupScreen(req, store, term) {
  const c = readConfig();
  const sync = c.sync || {};
  const git = sync.git || {};
  const tokenItem = store.get('KS_GIT_TOKEN', false);
  const method = new Choice({
    key: 'method', label: '동기화 방식', value: ['git', 'folder'].includes(sync.method) ? sync.method : 'none',
    options: [{ value: 'none', label: '사용 안 함' }, { value: 'git', label: '비공개 git' }, { value: 'folder', label: '폴더' }],
  });
  const isGit = () => method.value === 'git';
  const auth = new Choice({
    key: 'auth', label: '인증', value: git.auth === 'token' ? 'token' : 'gh', show: isGit,
    options: [{ value: 'gh', label: 'GitHub 로그인' }, { value: 'token', label: '토큰 입력' }],
  });
  const isToken = () => isGit() && auth.value === 'token';
  const items = [
    method,
    new Field({ key: 'url', label: '저장소 주소', value: git.url || '', show: isGit, placeholder: 'https://github.com/<계정>/<저장소>.git' }),
    new Field({ key: 'branch', label: '브랜치', value: git.branch || 'main', show: isGit }),
    auth,
    new Field({ key: 'tokenUser', label: '토큰 사용자 이름', value: tokenItem ? tokenItem.user : '', show: isToken, placeholder: '저장소 계정 (GitHub 는 아무 값)' }),
    new Field({ key: 'token', label: '토큰', secret: true, show: isToken, placeholder: tokenItem ? '저장됨 (비우면 그대로)' : '저장소 읽기, 쓰기 권한의 액세스 토큰' }),
    new Field({ key: 'folder', label: '동기화 폴더', value: sync.folder || '', show: () => method.value === 'folder', placeholder: '예: ~/Sync/agent-keyring (Syncthing, rclone 등)' }),
    new Check({ key: 'autoPush', label: '자동 동기화', text: '저장, 이름 변경, 삭제할 때 자동으로 맞춤', value: sync.autoPush !== false, show: () => method.value !== 'none' }),
  ];
  const v = (k) => items.find((x) => x.key === k).value;
  const info = [{ text: `저장소: ${describeStore(store)}`, style: 'dim' }];
  if (!req.hasAge) {
    info.push({ text: '동기화에는 age 1.3 이상이 필요함 (Termux: pkg install age, 그 밖: github.com/FiloSottile/age/releases)', style: 'warn' });
  }
  const result = await runForm({
    title: 'agent-keyring  셋업',
    items,
    start: 'method',
    info,
    help: 'Tab 다음 칸  좌우/Space 고르기  Ctrl+S 저장  Esc 취소',
    buttons: [
      {
        label: '저장',
        action: () => {
          const m = method.value;
          const url = v('url').trim();
          const folder = expandHome(v('folder'));
          if (m === 'git' && !url) {
            return { message: [{ text: 'git 저장소 주소를 입력', style: 'err' }], focus: 'url' };
          }
          if (m === 'git' && auth.value === 'gh' && !/^https:\/\//.test(url)) {
            return { message: [{ text: 'GitHub 로그인 방식은 https 주소만 씀 (https://github.com/<계정>/<저장소>.git)', style: 'err' }], focus: 'url' };
          }
          if (m === 'folder' && !folder) {
            return { message: [{ text: '동기화 폴더를 입력', style: 'err' }], focus: 'folder' };
          }
          let tokenNote = '';
          if (m === 'git' && auth.value === 'token') {
            const token = v('token');
            const tokenUser = v('tokenUser').trim() || 'oauth2';
            const site = url.length <= 256 && !/[\r\n]/.test(url) ? url : '';
            const memo = 'agent-keyring git 동기화 토큰. 환경 변수, 동기화 대상 아님';
            if (token) {
              store.save('KS_GIT_TOKEN', { user: tokenUser, pw: token, site, memo });
              tokenNote = '새 토큰 저장함';
            } else if (tokenItem) {
              if (tokenItem.user !== tokenUser) {
                const old = store.get('KS_GIT_TOKEN', true);
                store.save('KS_GIT_TOKEN', { user: tokenUser, pw: old.pw, site, memo });
                tokenNote = '저장된 토큰 사용, 사용자 이름 바꿈';
              } else {
                tokenNote = '저장된 토큰 사용';
              }
            } else {
              return { message: [{ text: '토큰을 입력 (저장소 읽기, 쓰기 권한의 액세스 토큰)', style: 'err' }], focus: 'token' };
            }
          }
          const next = readConfig();
          next.version = 1;
          next.sync = {
            method: m,
            git: { url, branch: v('branch').trim() || 'main', auth: auth.value, credential: '' },
            folder,
            autoPush: v('autoPush'),
          };
          writeConfig(next);
          return { done: { status: 'saved', tokenNote } };
        },
      },
      { label: '취소', action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  return result || { status: 'cancel' };
}

module.exports = { saveScreen, setupScreen, bitwardenScreen, expandHome };
