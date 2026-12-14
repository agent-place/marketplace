'use strict';
// 입력창 화면 두 가지: 저장(제목 · 사용자 이름 · 암호 · 웹사이트 · 메모) · 셋업(동기화 방식).
// 값(암호 · 토큰)은 이 프로세스 안에서 바로 저장소에 넣고, 밖으로는 저장한 칸과 암호 길이만 돌려준다
const path = require('path');
const { Field, Choice, Check, Link, runForm } = require('./form');
const { checkItem, inspectSecret, readConfig, writeConfig, home, openUrl } = require('./common');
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
    help: 'Tab 다음 칸  Enter 다음/저장  Ctrl+S 저장  Esc 취소',
    buttons: [
      {
        label: '저장',
        action: async () => {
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
          try {
            store.save(name, item);
          } catch (e) {
            return { message: [{ text: e.message, style: 'err' }] };
          }
          return { done: { status: 'saved', title, user: item.user, site: item.site, memo: item.memo, pwLength: Array.from(pw).length } };
        },
      },
      { label: '취소', action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  return result || { status: 'cancel' };
}

/**
 * Bitwarden 셋업 입력창: 서버 주소 · API 키 · 마스터 암호로 잠금을 푼다.
 * 값은 이 창 안에서만 쓴다(API 키는 바탕 저장소, 마스터 암호는 버림). 끝나면 {status: 'saved', message}, 취소하면 {status: 'cancel'}
 */
async function bitwardenScreen(req, store, term) {
  const bw = require('./bitwarden');
  const base = store;
  const old = base.get('KS_BW_API', false);
  const fields = [
    new Field({ key: 'server', label: '서버 주소', value: req.server || 'https://vault.bitwarden.com' }),
    new Field({ key: 'id', label: 'client_id', value: req.clientId || '', placeholder: 'user.xxxxxxxx-...' }),
    new Field({ key: 'secret', label: 'client_secret', secret: true, placeholder: old ? '비워 두면 저장된 값 사용' : '붙여 넣기 가능 (화면에는 * 로)' }),
    new Field({ key: 'pw', label: '마스터 암호', secret: true, placeholder: '저장하지 않음' }),
  ];
  const f = (k) => fields.find((x) => x.key === k);
  // 입력 칸 위 링크: 서버 주소 칸에 맞는 웹 금고의 API 키 화면(macOS 셋업 창의 링크와 같음). 브라우저를 열 수 없으면 주소만 보인다
  const apiKeyLink = new Link({
    key: 'apikey',
    text: 'Bitwarden 웹 금고에서 API 키 보기 (설정 > 보안 > 키)',
    action: () => {
      const url = bw.apiKeyPage(f('server').value);
      return { message: [{ text: openUrl(url) ? `브라우저에서 열었음: ${url}` : `브라우저에서 열 주소: ${url}` }] };
    },
  });
  let confirmDisconnect = false;
  const result = await runForm({
    title: 'agent-keyring  Bitwarden 저장소',
    items: [apiKeyLink].concat(fields),
    start: req.clientId ? (old ? 'pw' : 'secret') : 'id',
    help: 'Tab 다음 칸  Enter 다음/저장  Ctrl+S 저장  Esc 취소',
    buttons: [
      {
        label: '저장',
        action: async () => {
          try {
            bw.saveSetup(base, f('server').value, f('id').value.trim(), f('secret').value.trim());
            const message = await bw.unlock(base, f('pw').value);
            return { done: { status: 'saved', message, next: 'folders' } };
          } catch (e) {
            f('pw').value = '';
            const focus = /client_id/.test(e.message) ? 'id' : /client_secret|API 키/.test(e.message) ? 'secret' : /서버/.test(e.message) ? 'server' : 'pw';
            return { message: [{ text: e.message, style: 'err' }], focus };
          }
        },
      },
      { label: '취소', action: () => ({ done: { status: 'cancel' } }) },
    ].concat(old || req.connected ? [{
      // 연결 해지: 실수로 누르지 않게 두 번 눌러야 한다
      label: '연결 해지',
      action: () => {
        if (!confirmDisconnect) {
          confirmDisconnect = true;
          return { message: [{ text: '이 기기의 API 키 · 사용자 키 · 로컬 사본을 지웁니다(Bitwarden 금고는 그대로). 해지하려면 연결 해지를 한 번 더 누르십시오', style: 'warn' }] };
        }
        return { done: { status: 'saved', message: bw.disconnect(base).join('\n'), disconnected: true } };
      },
    }] : []),
  }, term);
  return result || { status: 'cancel' };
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
    title: 'agent-keyring  동기화할 Bitwarden 폴더',
    items: checks,
    info: [{ text: `${choices.primary} 폴더는 늘 포함하고 키링으로 저장 · 변경 · 삭제합니다. 다른 폴더는 읽기와 with 에만 쓰고, 이름은 대문자와 _ 로 바꾸며(github.com -> GITHUB_COM) 겹치면 _2, _3 을 붙입니다`, style: 'dim' }],
    help: 'Space 선택  Tab 다음  Enter 저장  Esc 취소',
    buttons: [
      { label: '저장', action: () => ({ done: { status: 'saved', message: bw.applyFolders(choices, choices.names.filter((n, i) => checks[i].value)) } }) },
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

module.exports = { saveScreen, bitwardenScreen, foldersScreen, expandHome };
