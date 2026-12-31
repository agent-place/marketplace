'use strict';
// 입력창 화면: 저장(제목 · 사용자 이름 · 암호 · 웹사이트 · 메모) · 셋업(키링 동기화: Bitwarden 탭 · 폴더 탭 · 잠금 탭) · Bitwarden 폴더 선택 · 잠금 해제(PIN).
// 화면 문구는 창 언어(lib/i18n.js tr)로, 화면에 보이는 오류는 다른 코드의 한글 문장을 그대로 tr 에 넣어 옮긴다(번역 목록의 patterns).
// 값(암호 · 토큰 · PIN)은 이 프로세스 안에서 바로 저장소에 넣고, 밖으로는 저장한 칸과 암호 길이만 돌려준다
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Field, Check, Link, Note, Tabs, runForm } = require('./form');
const { textWidth } = require('./width');
const { checkItem, inspectSecret, readConfig, writeConfig, reconnectHint, dropReconnect, home, openUrl, isTermux } = require('./common');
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

// ── 셋업 화면(키링 동기화: Bitwarden 탭 · 폴더 탭 · 잠금 탭) ─────────────

const BW_DEFAULT = 'https://vault.bitwarden.com';
// 탭 번호 순서(Tabs 의 labels 와 같은 순서)
const TABS = ['bitwarden', 'folder', 'lock'];

/**
 * PIN 확인(Argon2, 순수 JavaScript 면 몇 초)처럼 오래 걸리는 계산 전에 "처리 중…" 줄을 그리고 한 번 양보한다(그 사이 화면이 멈춰 보이지 않게)
 * @param {Object} form runForm 이 action 에 넘기는 양식 상태(notice 가 없으면 아무것도 하지 않음)
 */
async function showBusy(form) {
  if (form && typeof form.notice === 'function') {
    form.notice([{ text: tr('처리 중…'), style: 'dim' }]);
    await new Promise((r) => setImmediate(r));
  }
}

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
 * 잠금 탭의 처음 상태. 잠금을 쓰면 KS_LOCK 의 설정(평문)으로 시간 칸을 채운다(잠겨 있어도 읽을 수 있음).
 * 설정을 읽을 수 없으면(손상) 시간 칸을 비운다. Keystore 확인(termux-keystore 실행)은 잠금 탭을 그릴 때 한다(syncScreen)
 * @return {{connected: boolean, state: string, hw: boolean, status: string, values: Object}}
 *   state: off | open | locked, hw: 잠금을 켤 때 Keystore 를 썼는지(사용 안 함이면 false)
 */
function lockTabState(store) {
  const L = require('./lockstore');
  const vault = require('./vault');
  const st = L.lockState(store);
  let cfg = null;
  if (st !== 'off') {
    try {
      cfg = L.lockConfig(store);
    } catch (e) {
      cfg = null;
    }
  }
  const idle = vault.fromSeconds(cfg ? cfg.settings.idleSec : 0);
  const max = vault.fromSeconds(cfg ? cfg.settings.maxSec : 0);
  return {
    connected: st !== 'off',
    state: st,
    hw: Boolean(cfg && cfg.hw),
    phone: Boolean(cfg && cfg.phone),
    // 폰 승인 패스키 ID 앞 8자(상태 줄). 비밀 값 아님
    phoneCred: cfg && cfg.phone ? String(cfg.phone.cred).slice(0, 8) : '',
    status: st === 'off' ? tr('잠금 사용 안 함') : st === 'open' ? tr('잠금 사용 중 (열림)') : tr('잠금 사용 중 (잠김)'),
    // 잠금 제외 항목 이름(KS_LOCK 의 목록, 비밀 값 아님)
    exempt: cfg && Array.isArray(cfg.exempt) ? cfg.exempt.slice() : [],
    values: { pin: '', newPin: '', confirm: '', idleD: idle.d, idleH: idle.h, idleM: idle.m, maxD: max.d, maxH: max.h, maxM: max.m },
  };
}

/**
 * 셋업 화면의 처음 상태. 처음 열 탭은 want(bitwarden | folder | lock)가 있으면 그 탭, 없으면 폴더만 연결된 PC 는 폴더, 그 밖에는 Bitwarden(서버 접속은 확인하지 않음)
 * 잠긴 저장소(PIN 잠금)에서는 API 키 값을 열 수 없으므로 이름 · 사용자(client_id)만 읽는다
 * @return {{tab: string, bitwarden: Object, folder: Object, lock: Object}} 탭마다 connected(해지 버튼) · status(상태 줄) · values(칸 값),
 *   Bitwarden 은 hasSecret(저장된 client_secret), 폴더는 confirm(암호 확인 칸 표시) · keyed(폴더 키가 있는 연결), 잠금은 lockTabState
 */
function syncState(store, want) {
  const bw = require('./bitwarden');
  const folder = require('./folder');
  const c = readConfig();
  let api = null;
  let apiSealed = false;
  try {
    api = store.get('KS_BW_API', true);
  } catch (e) {
    if (e.ksCode !== 6) {
      throw e;
    }
    api = store.get('KS_BW_API', false);
    apiSealed = Boolean(api);
  }
  const bwOn = Boolean(api || store.get('KS_BW_KEY', false) || fs.existsSync(bw.vaultFile()));
  const f = c.folder || {};
  let st = null;
  try {
    st = f.path ? folder.state(store) : null;
  } catch (e) {
    st = null;
  }
  const folderOn = Boolean(f.path);
  // PIN 분실 초기화 뒤면 남겨 둔 연결 설정으로 칸을 채운다(연결된 탭은 지금 설정 그대로)
  const re = reconnectHint();
  const reBw = !bwOn && re.bitwarden ? re.bitwarden : {};
  const dir = folder.shown(f.path || (re.folder && re.folder.path) || expandHome(folder.DEFAULT_DIR));
  return {
    tab: TABS.includes(want) ? want : folderOn && !bwOn ? 'folder' : 'bitwarden',
    bitwarden: {
      connected: bwOn,
      hasSecret: Boolean(api && (api.pw || apiSealed)),
      status: bwStatusText(bwOn),
      values: { server: (c.bitwarden && c.bitwarden.server) || reBw.server || BW_DEFAULT, id: api ? api.user : reBw.id || '', secret: '', pw: '' },
    },
    folder: {
      connected: folderOn,
      keyed: Boolean(st),
      status: folder.statusText(store),
      confirm: !st && folder.needsConfirm(dir),
      values: { path: dir, name: (f.device && f.device.name) || os.hostname(), pass: '', confirm: '' },
    },
    lock: lockTabState(store),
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
  // PIN 분실 초기화 전과 같은 서버 · client_id 로 다시 연결하면 기기 ID · 금고 폴더 선택을 되살린다
  const re = reconnectHint().bitwarden;
  const c0 = readConfig();
  if (re && !c0.bitwarden && re.server === server && re.id === id) {
    c0.bitwarden = {};
    ['deviceId', 'folder', 'extraFolders'].forEach((k) => {
      if (re[k] !== undefined) {
        c0.bitwarden[k] = re[k];
      }
    });
    writeConfig(c0);
  }
  bw.saveSetup(store, server, id, secret);
  try {
    const message = await bw.unlock(store, v.pw);
    writeConfig(dropReconnect(readConfig(), 'bitwarden'));
    return { message, next: 'folders' };
  } catch (e) {
    // 마스터 암호 틀림(종료 코드 5)은 마스터 암호 칸
    e.field = e.ksCode === 5 ? 'pw' : '';
    throw e;
  }
}

/**
 * 잠금 탭 [저장]. 시간 칸은 일 · 시 · 분(숫자, 비우면 0)이고 묶음마다 합계 30일까지다. 최대 유지를 비우면 30일.
 * 사용 안 함: 여섯 시간 칸이 모두 비었으면 idleD 칸 오류. PIN 규칙(hw 면 4자리, 아니면 8자리)과 PIN 확인을 본 뒤 잠금을 켠다(lockstore.enable).
 * 사용 중: 현재 PIN 이 필요하다(틀리면 unlock 과 같이 실패를 센다). 새 PIN 을 채우면 새 PIN 확인과 같아야 하고 PIN 도 바꾼다(lockstore.changeSettings).
 * 칸이 정해진 실패는 e.field(pin · newPin · pinConfirm · idleD · maxD)
 * @param {Object} state syncState().lock
 * @param {{pin, newPin, confirm, idleD, idleH, idleM, maxD, maxH, maxM, exempt}} v 칸 값. exempt: 잠금 제외 항목 이름 배열(선택 창에서 고른 목록)
 * @param {boolean} hw 잠금을 켤 때 Keystore 를 쓸 수 있는지(PIN 자릿수)
 * @param {Function} [busy] 입력 확인을 마치고 PIN 계산(enable · changeSettings) 직전에 부를 함수(Promise 가능. "처리 중…" 표시)
 * @param {Object} [ph] 폰 승인 결과를 받을 객체. 폰 승인이 등록돼 있지 않으면 PIN 으로 연 마스터 키로 등록 요청을 시작해
 *   ph.request({id, url, exp})에 둔다(시작하지 못하면 ph.error).
 *   사용 중 + 폰 승인 등록됨 + 현재 PIN 을 비우고 새 PIN 을 넣었으면(PIN 분실) 저장하지 않고 ph.byPhone({newPin, idleSec, maxSec})에 두고 [] 를 돌려준다.
 *   부른 쪽이 폰 승인으로 mk 를 받아 lockstore.changeSettings({mk, ...})로 저장한다
 * @return {Promise<string[]>} 결과 줄
 */
async function saveLock(state, v, store, hw, busy, ph) {
  const L = require('./lockstore');
  const vault = require('./vault');
  const times = [v.idleD, v.idleH, v.idleM, v.maxD, v.maxH, v.maxM].map((x) => String(x || '').trim());
  if (!state.connected && times.every((x) => !x)) {
    throw setupError('PIN 과 시간을 입력하십시오', 'idleD');
  }
  const seconds = (d, h, m, field) => {
    try {
      return vault.toSeconds(d, h, m);
    } catch (e) {
      throw setupError(e.code === 'duration-max' ? '최대 30일입니다' : '숫자만 입력하십시오', field);
    }
  };
  const idleSec = seconds(times[0], times[1], times[2], 'idleD');
  const maxSec = seconds(times[3], times[4], times[5], 'maxD');
  // lockstore 의 PIN 오류(틀림 · 대기 · 규칙)는 PIN 칸
  const pinField = (e) => {
    if (!e.field && /^PIN /.test(e.message)) {
      e.field = 'pin';
    }
    return e;
  };
  if (!state.connected) {
    if (!v.pin) {
      throw setupError('PIN 을 입력하십시오', 'pin');
    }
    const bad = vault.checkPin(v.pin, hw);
    if (bad) {
      throw setupError(bad, 'pin');
    }
    if (v.confirm !== v.pin) {
      throw setupError('PIN 확인이 PIN 과 다릅니다', 'pinConfirm');
    }
    if (busy) {
      await busy();
    }
    try {
      return L.enable(store, { pin: v.pin, idleSec, maxSec, exempt: v.exempt, withKey: registerWith(store, ph) });
    } catch (e) {
      throw pinField(e);
    }
  }
  // PIN 분실 + 폰 승인 등록됨: 현재 PIN 대신 폰 승인으로 확인하고 새 PIN 을 저장한다
  const byPhone = !v.pin && state.phone && Boolean(v.newPin);
  if (!v.pin && !byPhone) {
    throw setupError(state.phone ? '현재 PIN 을 입력하십시오 (PIN 을 잊었으면 비워 두고 새 PIN 을 넣어 저장하면 폰 승인으로 확인합니다)' : '현재 PIN 을 입력하십시오', 'pin');
  }
  if (v.newPin) {
    const bad = vault.checkPin(v.newPin, state.hw);
    if (bad) {
      throw setupError(bad, 'newPin');
    }
  }
  if ((v.newPin || v.confirm) && v.confirm !== v.newPin) {
    throw setupError('새 PIN 확인이 새 PIN 과 다릅니다', 'pinConfirm');
  }
  if (byPhone) {
    if (ph) {
      ph.byPhone = { newPin: v.newPin, idleSec, maxSec, exempt: v.exempt };
    }
    return [];
  }
  if (busy) {
    await busy();
  }
  let lines;
  try {
    lines = L.changeSettings(store, {
      pin: v.pin, newPin: v.newPin || undefined, idleSec, maxSec, exempt: v.exempt,
      withKey: !state.phone ? registerWith(store, ph) : undefined,
    });
  } catch (e) {
    throw pinField(e);
  }
  return lines;
}

/** 잠금 켜기 · 설정 변경이 mk 를 지우기 전에 부를 폰 승인 등록 시작 함수. 실패는 ph.error 에 두고 잠금 결과는 그대로 */
function registerWith(store, ph) {
  return (mk, hw, cfg) => {
    try {
      const r = require('./phone').startRegister(require('./lockstore').baseOf(store), cfg, mk, hw);
      if (ph) {
        ph.request = r;
      }
    } catch (e) {
      if (ph) {
        ph.error = e.message;
      }
    }
  };
}

/**
 * 폰 승인 대기 화면: 링크와 터미널 QR(qrencode 가 있고 창이 넓을 때)을 보이고 결과를 기다린다.
 *   reg: 등록(결과 파일 phone.json). Esc · [나중에]는 요청을 취소한다(등록하지 않음)
 *   unlock: 잠금 해제(결과 파일). Esc · [닫기]로 닫아도 대기 프로세스가 응답을 받는다
 *   pin: PIN 분실 뒤 새 PIN 저장(req.wait 로 이 프로세스에서 mk 를 받음). Esc · [취소]는 요청을 취소한다
 * @param {{id, url, exp, wait?}} req phone.startRegister · startUnlock · startKey 결과
 * @param {string} kind 'reg' | 'unlock' | 'pin'
 * @param {string} [headline] 맨 위 줄(잠금 탭 [저장] 결과 등)
 * @return {Promise<{status: 'ok'|'fail'|'closed'|'later', message: string, mk?: Buffer}>} pin 이 ok 면 mk(부른 쪽이 0 으로 덮음)
 */
async function phoneScreen(req, kind, term, headline) {
  const phone = require('./phone');
  const qr = phone.qrLines(req.url);
  const cols = () => (term && term.screen && term.screen.cols) || process.stdout.columns || 80;
  const leftSec = () => Math.max(0, req.exp - Math.floor(Date.now() / 1000));
  const left = () => phone.minutes(leftSec());
  const head = kind === 'reg'
    ? tr('패스키를 쓸 폰으로 QR 을 찍거나 링크를 열고, 패스키를 고르거나 만든 뒤 지문으로 승인하십시오.')
    : kind === 'pin'
      ? tr('패스키를 등록한 폰으로 QR 을 찍거나 링크를 열고 지문으로 승인하십시오. 승인하면 새 PIN 을 저장합니다.')
      : tr('패스키를 등록한 폰으로 QR 을 찍거나 링크를 열고 지문으로 승인하십시오.');
  // pin: 이 프로세스에서 응답을 기다린다(취소하면 cancelled)
  let cancelled = false;
  let got = null;
  const waiting = kind === 'pin' ? req.wait(() => cancelled).then((x) => { got = x; return x; }) : null;
  const body = new Note({
    key: 'phoneBody',
    lines: () => {
      const out = [];
      if (headline) {
        headline.split('\n').forEach((l) => out.push({ text: tr(l), style: '' }));
        out.push({ text: '', style: '' });
      }
      if (kind === 'reg') {
        out.push({ text: tr('폰 승인을 등록하면 이 기기 앞에 없을 때도 폰 지문으로 키링을 열 수 있습니다. 원하지 않으면 [나중에] 를 누르십시오.'), style: 'dim' });
      }
      out.push({ text: head, style: '' });
      if (qr && textWidth(qr[0]) <= cols() - 4) {
        qr.forEach((l) => out.push({ text: l, style: '' }));
      } else {
        out.push({ text: qr ? tr('창이 좁아 QR 을 그리지 못했습니다. 창을 넓히거나 링크를 쓰십시오.') : tr('QR 을 그리려면 qrencode 를 설치하십시오 (링크는 아래).'), style: 'dim' });
      }
      out.push({ text: req.url, style: 'dim' });
      return out;
    },
  });
  const waitLine = () => {
    const sec = leftSec();
    return [{ text: sec >= 60 ? tr('폰 응답 기다리는 중 ({0}분 {1}초 남음)', Math.floor(sec / 60), sec % 60) : tr('폰 응답 기다리는 중 ({0}초 남음)', sec), style: 'dim' }];
  };
  const stopKind = kind === 'reg' || kind === 'pin';
  const r = await runForm({
    title: `agent-keyring  ${kind === 'reg' ? tr('폰 승인 등록') : kind === 'pin' ? tr('폰 승인으로 새 PIN 저장') : tr('폰 승인으로 잠금 해제')}`,
    items: [body],
    info: waitLine(),
    help: kind === 'reg' ? tr('Esc 나중에 (요청을 취소하고 등록하지 않음)') : kind === 'pin' ? tr('Esc 취소') : tr('Esc 닫기 (닫아도 {0}분 동안 응답을 받음)', left()),
    buttons: [{ label: kind === 'reg' ? tr('나중에') : kind === 'pin' ? tr('취소') : tr('닫기'), action: () => ({ done: null }) }],
    poll: {
      ms: 400,
      fn: async () => {
        if (kind === 'pin') {
          if (got) {
            return { done: { status: got.ok ? 'ok' : 'fail', message: got.msg, mk: got.mk } };
          }
          return { message: waitLine() };
        }
        const st = phone.readState();
        if (!st || st.id !== req.id) {
          return { done: { status: 'fail', message: '다른 폰 요청이 시작되어 이 요청은 끝났습니다' } };
        }
        if (st.state === 'ok' || st.state === 'fail') {
          return { done: { status: st.state, message: st.msg || '' } };
        }
        if (Math.floor(Date.now() / 1000) > req.exp + 15) {
          return { done: { status: 'fail', message: '폰 응답을 시간 안에 받지 못했습니다' } };
        }
        return { message: waitLine() };
      },
    },
  }, term);
  if (r) {
    return r;
  }
  if (kind === 'pin') {
    // 취소: 기다리는 쪽이 끝날 때까지 기다리고, 그 사이 받은 키는 지운다
    cancelled = true;
    const x = await waiting;
    if (x && x.mk) {
      x.mk.fill(0);
    }
    return { status: 'later', message: '폰 승인 요청을 취소했습니다' };
  }
  if (stopKind) {
    // [나중에]: 요청을 취소한다. 그 사이 등록이 끝났으면 그 결과
    phone.cancel(req.id);
    const st = phone.readState();
    if (st && st.id === req.id && st.state === 'ok') {
      return { status: 'ok', message: st.msg || '' };
    }
    return { status: 'later', message: '폰 승인을 등록하지 않았습니다' };
  }
  return { status: 'closed', message: '' };
}

/** 잠금 해제 대기 화면을 닫았을 때 결과 줄(링크와 확인 명령) */
function pendingLines(req) {
  return [
    `폰 승인 링크(${require('./phone').minutes(Math.max(0, req.exp - Math.floor(Date.now() / 1000)))}분 안에 폰에서 열고 지문으로 승인):`,
    req.url,
    '결과 확인: keyring.js phone wait',
  ];
}

/**
 * 잠금 제외 항목 선택 창. 찾기 칸(이름 · 사용자 · 웹사이트)과 항목 체크 목록(체크한 항목이 먼저, 화면보다 길면 양식이 스크롤).
 * 고른 항목은 잠긴 동안에도 PIN 없이 읽히고 값은 평문으로 저장된다. 적용은 잠금 탭 [저장]에서
 * @param {Object} store 저장소(이름 · 사용자 · 웹사이트만 읽음, 값 없음)
 * @param {string[]} selected 지금 고른 이름
 * @return {Promise<string[]|null>} [확인]이면 고른 이름(정렬), 취소면 null
 */
async function exemptScreen(store, selected, term) {
  const vault = require('./vault');
  const sel = new Set(selected || []);
  const rows = store.list().filter((r) => vault.exemptNameValid(r.name));
  // 고른 이름 중 지금 없는 항목도 목록에 둔다(해제할 수 있게)
  sel.forEach((n) => {
    if (!rows.some((r) => r.name === n)) {
      rows.push({ name: n, user: '', site: '' });
    }
  });
  rows.sort((a, b) => (sel.has(b.name) - sel.has(a.name)) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const filter = new Field({ key: 'exFilter', label: tr('찾기'), placeholder: tr('이름 · 사용자 · 웹사이트') });
  const hit = (r) => {
    const q = filter.value.trim().toLowerCase();
    return !q || [r.name, r.user || '', r.site || ''].some((x) => x.toLowerCase().includes(q));
  };
  const checks = rows.map((r, i) => {
    const sub = [r.user, r.site].filter(Boolean).join(' · ') || tr('(없음)');
    return new Check({ key: `ex${i}`, label: '', text: `${r.name}  ${sub}`, value: sel.has(r.name), show: () => hit(r) });
  });
  const count = new Note({
    key: 'exCount',
    lines: () => [{ text: rows.length ? tr('{0}개 선택 · 전체 {1}개', checks.filter((c) => c.value).length, rows.length) : tr('항목이 없습니다'), style: 'dim' }],
  });
  return runForm({
    title: `agent-keyring  ${tr('잠금 제외 항목')}`,
    items: [filter, count].concat(checks),
    info: [{ text: tr('체크한 항목은 키링이 잠겨 있어도 PIN 없이 쓰이고(SSH · 배치 포함), 값은 암호화하지 않고 저장합니다. 사람이 없는 배치 작업에 쓰는 항목만 고르십시오. [저장]을 눌러야 적용됩니다.'), style: 'warn' }],
    start: checks.length ? checks[0].key : 'exFilter',
    help: tr('Space 선택  Tab 다음  Ctrl+S 확인  Esc 취소'),
    buttons: [
      { key: 'ok', label: tr('확인'), action: () => ({ done: rows.filter((r, i) => checks[i].value).map((r) => r.name).sort() }) },
      { key: 'cancel', label: tr('취소'), action: () => ({ done: null }) },
    ],
  }, term);
}

/** 해지 확인 화면. 폴더는 체크(기본 해제)로 폴더의 이 PC 파일도 지울지 고른다. 잠금 탭은 잠금 끄기. 취소하면 null, 해지하면 {removeFile} */
async function confirmDisconnect(tab, term) {
  const folderTab = tab === 'folder';
  const items = folderTab ? [new Check({ key: 'removeFile', label: '', text: tr('이 PC 파일도 폴더에서 지우기'), value: false })] : [];
  const text = folderTab
    ? tr('이 PC 의 폴더 키 · 병합 기준 · 설정의 폴더 경로를 지웁니다. 바탕 저장소의 항목과 폴더 안의 다른 기기 파일은 그대로 남습니다.')
    : tab === 'lock'
      ? tr('모든 항목을 평문으로 되돌리고 잠금을 끕니다.')
      : tr('이 기기의 API 키 · 사용자 키 · 로컬 사본을 지웁니다. 바탕 저장소의 항목과 Bitwarden 금고의 항목은 그대로 남습니다.');
  const title = folderTab ? tr('폴더 동기화를 해지할까요?') : tab === 'lock' ? tr('잠금을 끌까요?') : tr('Bitwarden 연결을 해지할까요?');
  return runForm({
    title: `agent-keyring  ${title}`,
    items,
    info: [{ text, style: 'warn' }],
    start: 'cancel',
    help: folderTab ? tr('Space 선택  Tab 다음  Enter 확인  Esc 취소') : tr('←/→ 버튼  Enter 확인  Esc 취소'),
    buttons: [
      { key: 'ok', label: tab === 'lock' ? tr('끄기') : tr('해지'), action: () => ({ done: { removeFile: folderTab && items[0].value } }) },
      { key: 'cancel', label: tr('취소'), action: () => ({ done: null }) },
    ],
  }, term);
}

/**
 * 키링 삭제 준비(uninstall) 확인 화면. 할 일을 보이고, 체크(기본 해제)로 동기화 연결 정보와 설정도 지울지 고른다. 처음 커서는 [취소]
 * @return {Promise<Object>} {status: 'saved', settings: boolean} · {status: 'cancel'}
 */
async function uninstallScreen(req, store, term) {
  const box = new Check({ key: 'settings', label: '', text: tr('동기화 연결 정보와 설정도 지우기'), value: false });
  const r = await runForm({
    title: `agent-keyring  ${tr('키링을 삭제할 준비를 할까요?')}`,
    items: [box],
    info: [
      { text: tr('잠금을 끄고 모든 항목을 잠금 없이 읽을 수 있는 값으로 되돌립니다. git 연결을 해지하고 상주 프로그램을 끝냅니다.'), style: 'warn' },
      { text: tr('저장한 항목은 이 기기에 그대로 남고, 다시 설치하면 이어서 쓸 수 있습니다.'), style: '' },
      { text: tr('다른 에이전트에도 키링을 설치해 쓰고 있으면 그쪽의 잠금과 git 연결도 함께 풀립니다.'), style: '' },
    ],
    start: 'cancel',
    help: tr('Space 선택  Tab 다음  Enter 확인  Esc 취소'),
    buttons: [
      { key: 'ok', label: tr('진행'), action: () => ({ done: { status: 'saved', settings: Boolean(box.value) } }) },
      { key: 'cancel', label: tr('취소'), action: () => ({ done: null }) },
    ],
  }, term);
  return r || { status: 'cancel' };
}

/**
 * PIN 분실 확인 화면. 이 기기의 암호화된 항목을 모두 지우고 Bitwarden · 폴더 연결을 해지한다는 경고를 보인다(처음 커서는 [취소]).
 * 폰 승인을 등록했으면 초기화 대신 폰 승인으로 새 PIN 을 저장하는 길을 안내한다
 * @return {Promise<boolean>} [초기화]를 고르면 true
 */
async function confirmForgot(term, hasPhone) {
  const r = await runForm({
    title: `agent-keyring  ${tr('PIN 을 잊으셨나요?')}`,
    items: [],
    info: [
      { text: tr('이 기기의 암호화된 항목을 모두 지우고 Bitwarden · 폴더 연결을 해지한 뒤 잠금을 끕니다.'), style: 'warn' },
      { text: tr('Bitwarden 이나 동기화 폴더로 동기화하지 않은 항목은 복구할 수 없습니다.'), style: 'warn' },
    ].concat(hasPhone ? [
      { text: tr('폰 승인 등록도 지웁니다. 초기화 대신 [취소] 뒤 현재 PIN 칸을 비우고 새 PIN 을 넣어 [저장] 하면 폰 승인으로 새 PIN 을 저장합니다(항목 유지).'), style: '' },
    ] : []).concat([
      { text: tr('초기화한 뒤 셋업에서 Bitwarden 이나 폴더를 다시 연결해 항목을 받으십시오.'), style: 'dim' },
      { text: tr('서버 주소 · client_id · 폴더 경로는 남겨 두므로 비밀 값만 다시 입력합니다.'), style: 'dim' },
      { text: tr('폴더를 다시 연결하면 폴더에 남은 이 PC 의 예전 파일에 있던 항목도 돌아옵니다.'), style: 'dim' },
    ]),
    start: 'cancel',
    help: tr('←/→ 버튼  Enter 확인  Esc 취소'),
    buttons: [
      { key: 'ok', label: tr('초기화'), action: () => ({ done: true }) },
      { key: 'cancel', label: tr('취소'), action: () => ({ done: false }) },
    ],
  }, term);
  return r === true;
}

/**
 * 셋업 화면(키링 동기화): Bitwarden 탭(서버 주소 · API 키 · 마스터 암호로 잠금 해제), 폴더 탭(폴더 · 기기 이름 · 동기화 암호로 연결),
 * 잠금 탭(맨 위 [x] 잠금 사용 토글, PIN · 마지막 사용 후 시간 · 최대 유지 시간으로 PIN 잠금 켜기 · 설정 변경. 토글을 끄고 [저장]하면 잠금 끄기).
 * 토글을 켜면 PIN · 시간 칸이 보이고, 시간 칸이 모두 비었으면 권장값(마지막 사용 후 15분, 최대 유지 4시간)을 채운다.
 * 탭 머리줄에서 ←/→ 로 탭을 바꾼다. [저장]은 지금 탭만 처리한다(두 탭을 한 번에 저장하지 않음). [해지]는 연결된 Bitwarden · 폴더 탭에만 있고 확인 화면을 거친다.
 * 실패하면 이유를 화면에 보여 주고(칸이 정해진 실패는 그 칸 이름을 빨갛게) 다시 받는다. 다시 받을 암호 칸은 비운다
 * (마스터 암호는 늘, 동기화 암호 · 암호 확인은 그 칸이 틀렸을 때). 값은 이 프로세스 안에서만 쓰고 결과에 넣지 않는다.
 * 폴더 경로는 직접 입력한다(~ 는 홈 폴더). 암호 확인 칸은 폴더에 키링 파일이 없을 때만 보인다(화면을 열 때 · 폴더 칸을 고친 뒤 떠날 때 · [저장] 때 판정)
 * 잠금 탭의 PIN 칸은 잠금을 쓰지 않으면 PIN · PIN 확인, 쓰면 현재 PIN · 새 PIN · 새 PIN 확인이다. PIN · 시간 칸은 숫자만 받는다.
 * 잠금을 쓰면(열림 · 잠김 모두) 잠금 탭에 [PIN 분실]이 있다. 확인 화면을 거쳐 lockstore.resetLost 로 초기화한다(PIN 없이)
 * @param {{tab: (string|undefined)}} req tab: 처음 열 탭(bitwarden | folder | lock). 없으면 syncState 규칙
 * @return {Promise<Object>} {status: 'saved', tab, message, next: 'sync' | 'folders' | undefined, renamedFrom, disconnected} · {status: 'cancel'}
 */
async function syncScreen(req, store, term) {
  const bw = require('./bitwarden');
  const folder = require('./folder');
  const state = syncState(store, req && req.tab);
  const tabs = new Tabs({ key: 'tab', labels: ['Bitwarden', tr('폴더'), tr('잠금')], value: TABS.indexOf(state.tab) });
  const tabName = () => TABS[tabs.value];
  const b = state.bitwarden.values;
  const bf = {
    server: new Field({ key: 'server', label: tr('서버 주소'), value: b.server }),
    id: new Field({ key: 'id', label: 'client_id', value: b.id, placeholder: 'user.xxxxxxxx-...' }),
    secret: new Field({ key: 'secret', label: 'client_secret', secret: true, placeholder: state.bitwarden.hasSecret ? tr('비워 두면 저장된 값 사용') : tr('붙여 넣기 가능 (화면에는 * 로)') }),
    pw: new Field({ key: 'pw', label: tr('마스터 암호'), secret: true, placeholder: tr('저장하지 않음') }),
    // 연결된 경우만: 동기화할 Bitwarden 폴더 선택 화면(고르면 바로 저장)
    folders: new Link({ key: 'bwFolders', label: tr('동기화 폴더'), text: tr('선택...'), show: () => state.bitwarden.connected, action: () => ({ done: { status: 'foldersPick' } }) }),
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
  // 잠금 탭. 칸 key 는 다른 탭과 겹치지 않게(오류 칸 · 커서 이동이 key 로 칸을 찾음)
  const lk = state.lock;
  const lv = lk.values;
  const on = lk.connected;
  // Keystore 확인(termux-keystore 실행)은 잠금 탭을 처음 그릴 때 한 번. 잠금을 쓰면 켤 때의 값(KS_LOCK hw)
  let hwInfo = null;
  const hwNow = () => {
    if (!hwInfo) {
      hwInfo = on ? { termux: false, available: lk.hw, reason: lk.hw ? 'ok' : 'not-termux' } : require('./keystore').hwStatus();
    }
    return hwInfo;
  };
  const lockHint = () => {
    const h = hwNow();
    if (h.available) {
      return [{ text: tr('Android Keystore 사용: PIN 4자리 이상'), style: 'dim' }];
    }
    if (h.termux && (h.reason === 'no-package' || h.reason === 'no-app')) {
      return require('./keystore').installHint().map((t) => ({ text: tr(t), style: 'warn' }));
    }
    return [{ text: tr('PIN 8자리 이상 (숫자)'), style: 'dim' }];
  };
  // 잠금 사용 토글이 켜졌을 때만 PIN · 시간 칸과 안내 줄을 보인다
  const used = () => lf.use.value;
  // 잠금 제외 항목(이 기기 설정). 선택 창에서 고르고 [저장]에서 반영한다
  let exempt = (lk.exempt || []).slice();
  const lf = {
    // 맨 위: 잠금 사용 토글(처음 값은 지금 잠금을 쓰는지). 켜면 시간 칸이 모두 비었을 때 권장값을 채운다. 저장은 [저장]에서
    use: new Check({
      key: 'lockUse',
      label: tr('잠금 사용'),
      text: tr('사용'),
      value: on,
      onChange: (c) => {
        const times = [lf.idleD, lf.idleH, lf.idleM, lf.maxD, lf.maxH, lf.maxM];
        if (c.checked && times.every((x) => !String(x.value || '').trim())) {
          lf.idleM.value = '15';
          lf.maxH.value = '4';
        }
      },
    }),
    hint: new Note({ key: 'lockHint', lines: lockHint, show: used }),
    pin: new Field({ key: 'pin', label: on ? tr('현재 PIN') : tr('PIN'), secret: true, digits: true, placeholder: on && lk.phone ? tr('잊었으면 비우고 새 PIN -> 폰 승인') : '', show: used }),
    newPin: new Field({ key: 'newPin', label: tr('새 PIN'), secret: true, digits: true, placeholder: tr('비워 두면 바꾸지 않음'), show: () => on && used() }),
    confirm: new Field({ key: 'pinConfirm', label: on ? tr('새 PIN 확인') : tr('PIN 확인'), secret: true, digits: true, show: used }),
    idleD: new Field({ key: 'idleD', label: tr('마지막 사용 후 - 일'), value: lv.idleD, digits: true, show: used }),
    idleH: new Field({ key: 'idleH', label: tr('- 시간'), value: lv.idleH, digits: true, show: used }),
    idleM: new Field({ key: 'idleM', label: tr('- 분'), value: lv.idleM, digits: true, show: used }),
    maxD: new Field({ key: 'maxD', label: tr('최대 유지 - 일'), value: lv.maxD, digits: true, show: used }),
    maxH: new Field({ key: 'maxH', label: tr('- 시간'), value: lv.maxH, digits: true, show: used }),
    maxM: new Field({ key: 'maxM', label: tr('- 분'), value: lv.maxM, digits: true, show: used }),
    total: new Note({ key: 'lockTotal', lines: [{ text: tr('합계 최대 30일'), style: 'dim' }], show: used }),
    // 잠금 제외 항목 선택 창(Enter). 셋업 화면을 닫고 선택 창을 띄운 뒤 같은 칸 값으로 돌아온다
    exempt: new Link({ key: 'lockExempt', label: tr('잠금 제외'), text: tr('선택...'), show: used, action: () => ({ done: { status: 'exemptPick' } }) }),
    // 폰 승인 상태 줄(등록 칸은 없음: 등록 안 됐으면 [저장]에 이어 등록 화면이 뜬다. Mac 잠금 탭과 같음)
    phoneHint: new Note({
      key: 'lockPhoneHint',
      show: used,
      lines: () => [{
        text: lk.phone ? tr('폰 승인: 등록됨 (패스키 {0})', lk.phoneCred) : tr('폰 승인: 등록 안 됨 · 저장하면 등록 화면이 이어집니다'),
        style: '',
      }],
    }),
    lost: new Note({ key: 'lockLost', lines: [{ text: tr('PIN 을 잃으면 동기화하지 않은 항목은 복구할 수 없습니다.'), style: 'dim' }], show: used }),
    // Termux: Android 가 배경 프로세스를 정리하면 상주 프로그램이 끝나 잠긴다
    termux: new Note({
      key: 'lockTermux',
      show: () => used() && isTermux(),
      lines: [{ text: tr('Termux: 상주 프로그램이 종료되지 않게 termux-wake-lock 을 실행하고 Android 설정에서 Termux 를 배터리 최적화에서 제외하십시오.'), style: 'dim' }],
    }),
  };

  const save = async (form) => {
    const tab = tabName();
    try {
      if (tab === 'lock' && !lf.use.value) {
        // 잠금 사용을 끄고 [저장]: 잠금을 쓰고 있으면 잠금 끄기(확인 화면), 쓰지 않으면 바꿀 것이 없다
        return on ? { done: { status: 'disconnect', tab } } : { done: { status: 'saved', tab, message: '잠금을 사용하지 않습니다(바꾼 것 없음)' } };
      }
      if (tab === 'lock') {
        const v = {};
        ['pin', 'newPin', 'confirm', 'idleD', 'idleH', 'idleM', 'maxD', 'maxH', 'maxM'].forEach((k) => {
          v[k] = lf[k].value;
        });
        v.exempt = exempt;
        const ph = {};
        const lines = await saveLock(lk, v, store, Boolean(hwNow().available), () => showBusy(form), ph);
        if (ph.byPhone) {
          return { done: { status: 'pinByPhone', tab, req: ph.byPhone } };
        }
        if (ph.error) {
          lines.push(`폰 승인 등록을 시작하지 못했습니다: ${ph.error}`);
        }
        return { done: { status: 'saved', tab, message: lines.join('\n'), phone: ph.request } };
      }
      if (tab === 'folder') {
        judged = ff.path.value;
        const r = saveFolder(state, { path: expandHome(ff.path.value), name: ff.name.value, pass: ff.pass.value, confirm: ff.confirm.value }, store);
        return { done: { status: 'saved', tab, message: r.lines.join('\n'), next: 'sync', renamedFrom: r.renamedFrom } };
      }
      const r = await saveBitwarden({ server: bf.server.value, id: bf.id.value, secret: bf.secret.value, pw: bf.pw.value }, store);
      return { done: { status: 'saved', tab, message: r.message, next: r.next } };
    } catch (e) {
      const field = e.field || '';
      if (tab === 'lock') {
        // 다시 받을 PIN 칸은 비운다(시간 칸 오류면 PIN 은 그대로)
        if (field === 'pin') {
          lf.pin.value = '';
        } else if (field === 'newPin' || field === 'pinConfirm') {
          lf.newPin.value = '';
          lf.confirm.value = '';
          if (!on) {
            lf.pin.value = '';
          }
        }
      } else if (tab === 'bitwarden') {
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
  // 해지 실패(잠금 끄기 등)를 셋업 화면으로 돌아와 보일 안내 줄
  let info;
  for (;;) {
    const r = await runForm({
      title: `agent-keyring  ${tr('키링 동기화')}`,
      items: [tabs],
      groups: [
        [apiKeyLink, bf.server, bf.id, bf.secret, bf.pw, bf.folders],
        [ff.path, ff.name, ff.pass, ff.confirm],
        [lf.use, lf.hint, lf.pin, lf.newPin, lf.confirm, lf.idleD, lf.idleH, lf.idleM, lf.maxD, lf.maxH, lf.maxM, lf.total, lf.exempt, lf.phoneHint, lf.lost, lf.termux],
      ],
      start,
      info,
      status: () => state[tabName()].status,
      help: tr('Tab 다음 칸  ←/→ 탭  Ctrl+S 저장  Esc 닫기'),
      buttons: [
        { key: 'save', label: tr('저장'), action: save },
        { key: 'close', label: tr('닫기'), action: () => ({ done: { status: 'cancel' } }) },
        // 지금 탭의 연결을 끊는다(확인 화면을 한 번 더 띄움). 연결된 Bitwarden · 폴더 탭에만. 잠금 끄기는 잠금 사용 토글을 끄고 [저장]
        {
          key: 'off',
          label: tr('해지'),
          show: () => tabName() !== 'lock' && state[tabName()].connected,
          action: () => ({ done: { status: 'disconnect', tab: tabName() } }),
        },
        // 잠금을 쓸 때(열림 · 잠김) 잠금 탭에만. PIN 없이 초기화(확인 화면을 거침)
        {
          key: 'forgot',
          label: tr('PIN 분실'),
          show: () => tabName() === 'lock' && state.lock.connected,
          action: () => ({ done: { status: 'forgot', tab: 'lock' } }),
        },
      ],
    }, term);
    if (!r || r.status === 'cancel') {
      return { status: 'cancel' };
    }
    if (r.status === 'foldersPick') {
      start = 'bwFolders';
      let msg;
      try {
        const fr = await foldersScreen(null, store, term);
        msg = fr.status === 'saved' ? fr.message : '폴더 선택을 취소했습니다.';
      } catch (e) {
        msg = `폴더 선택을 건너뛰었습니다 (${e.message})`;
      }
      info = [{ text: tr(msg), style: '' }];
      continue;
    }
    if (r.status === 'exemptPick') {
      info = undefined;
      start = 'lockExempt';
      const picked = await exemptScreen(store, exempt, term);
      if (picked) {
        exempt = picked;
        info = [{ text: tr('잠금 제외 {0}개 선택. [저장]을 눌러야 적용됩니다.', picked.length), style: '' }];
      }
      continue;
    }
    if (r.status === 'forgot') {
      info = undefined;
      start = 'forgot';
      if (await confirmForgot(term, state.lock.phone)) {
        try {
          const lines = require('./lockstore').resetLost(store);
          return { status: 'saved', tab: 'lock', message: lines.join('\n'), disconnected: true };
        } catch (e) {
          info = [{ text: tr(e.message), style: 'err' }];
        }
      }
      continue;
    }
    if (r.status === 'pinByPhone') {
      // PIN 분실 + 폰 승인: 폰 승인으로 mk 를 받아 새 PIN 을 저장한다. 실패 · 취소면 셋업 화면으로 돌아와 이유를 보인다
      info = undefined;
      start = 'tab';
      const L = require('./lockstore');
      let req;
      try {
        req = require('./phone').startKey(L.baseOf(store));
      } catch (e) {
        info = [{ text: tr(e.message), style: 'err' }];
        continue;
      }
      const p = await phoneScreen(req, 'pin', term);
      if (p.status !== 'ok') {
        info = [{ text: tr(p.message), style: 'err' }];
        continue;
      }
      try {
        const lines = L.changeSettings(store, Object.assign({ mk: p.mk }, r.req));
        return { status: 'saved', tab: 'lock', message: [p.message].concat(lines).join('\n') };
      } catch (e) {
        info = [{ text: tr(e.message), style: 'err' }];
        continue;
      } finally {
        p.mk.fill(0);
      }
    }
    if (r.status !== 'disconnect') {
      if (r.phone) {
        // 잠금 탭 [저장]으로 시작한 폰 승인 등록: 등록 화면에서 결과를 받아 결과 줄에 더한다([나중에]는 요청 취소)
        const req = r.phone;
        delete r.phone;
        const p = await phoneScreen(req, 'reg', term, r.message);
        r.message = [r.message, p.status === 'ok' ? p.message : `${p.message} (나중에 등록: keyring.js phone add)`].filter(Boolean).join('\n');
      }
      return r;
    }
    const c = await confirmDisconnect(r.tab, term);
    info = undefined;
    if (c) {
      if (r.tab === 'lock') {
        // 잠금 끄기는 열린 상태가 필요하다. 실패하면(잠김 등) 셋업 화면으로 돌아와 이유를 보인다
        try {
          const lines = require('./lockstore').disable(store);
          return { status: 'saved', tab: r.tab, message: lines.join('\n'), disconnected: true };
        } catch (e) {
          info = [{ text: tr(e.message), style: 'err' }];
          start = 'tab';
          continue;
        }
      }
      const lines = r.tab === 'folder' ? folder.disconnect({ removeFile: c.removeFile }, store) : bw.disconnect(store);
      return { status: 'saved', tab: r.tab, message: lines.join('\n'), disconnected: true };
    }
    // 확인 화면에서 취소하면 셋업 화면으로 돌아온다(칸 값 · 탭 유지)
    start = r.tab === 'lock' ? 'tab' : 'off';
  }
}

/**
 * 동기화할 Bitwarden 폴더 선택 창. keyring 폴더는 기본값, 다른 폴더는 체크로 고른다(읽기 전용). 끝나면 {status: 'saved', message}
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
    info: [{ text: tr('{0} 폴더는 기본값이며 키링으로 저장 · 변경 · 삭제합니다. 다른 폴더는 읽기와 with 에만 쓰고, 이름은 대문자와 _ 로 바꾸며(github.com -> GITHUB_COM) 겹치면 _2, _3 을 붙입니다', choices.primary), style: 'dim' }],
    help: tr('Space 선택  Tab 다음  Enter 저장  Esc 취소'),
    buttons: [
      { label: tr('저장'), action: () => ({ done: { status: 'saved', message: bw.applyFolders(choices, choices.names.filter((n, i) => checks[i].value)) } }) },
      { label: tr('취소'), action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  return result || { status: 'cancel' };
}

/**
 * 잠금 해제 화면: PIN 칸 하나. 맞으면 상주 프로그램을 시작하고 {status: 'saved', message}, 취소하면 {status: 'cancel'}.
 * 틀리거나 대기 중이면(lockstore 오류 문장에 연속 실패 횟수 · 남은 초) 화면에 보이고 PIN 칸을 비워 다시 받는다.
 * 폰 승인을 등록했으면 [폰 승인] 버튼이 있고, PIN 을 비우고 Enter 해도 폰 승인으로 넘어간다(대기 화면).
 * 대기 화면을 닫으면 {status: 'pending', message: 링크와 확인 명령}. 폰 승인이 실패하면 이 화면으로 돌아와 이유를 보인다.
 * PIN 은 이 화면에서만 받는다(인자 · 환경 변수 · 표준 입력으로 받지 않음)
 */
async function unlockScreen(req, store, term) {
  const L = require('./lockstore');
  const phone = require('./phone');
  const base = L.baseOf(store);
  const hasPhone = phone.registered(base);
  let info = [{ text: tr('직접 요청하지 않은 잠금 해제 창이면 취소하십시오.'), style: 'dim' }];
  for (;;) {
    const pin = new Field({ key: 'pin', label: tr('PIN'), secret: true, digits: true, placeholder: hasPhone ? tr('비우고 Enter 면 폰 승인') : '' });
    const result = await runForm({
      title: `agent-keyring  ${tr('키링 잠금 해제')}`,
      items: [pin],
      info,
      help: hasPhone ? tr('Enter 잠금 해제 (PIN 을 비우면 폰 승인)  Esc 취소') : tr('Enter 잠금 해제  Esc 취소'),
      buttons: [
        {
          label: tr('잠금 해제'),
          action: async (form) => {
            if (!pin.value) {
              if (hasPhone) {
                return { done: { status: 'phone' } };
              }
              return { message: [{ text: tr('PIN 을 입력하십시오'), style: 'err' }], error: 'pin', focus: 'pin' };
            }
            await showBusy(form);
            try {
              return { done: { status: 'saved', message: L.unlock(store, pin.value) } };
            } catch (e) {
              pin.value = '';
              return { message: [{ text: tr(e.message), style: 'err' }], error: 'pin', focus: 'pin' };
            }
          },
        },
        { key: 'phone', label: tr('폰 승인'), show: () => hasPhone, action: () => ({ done: { status: 'phone' } }) },
        { label: tr('취소'), action: () => ({ done: { status: 'cancel' } }) },
      ],
    }, term);
    if (!result || result.status !== 'phone') {
      return result || { status: 'cancel' };
    }
    let r;
    try {
      r = phone.startUnlock(base);
    } catch (e) {
      info = [{ text: tr(e.message), style: 'err' }];
      continue;
    }
    const p = await phoneScreen(r, 'unlock', term);
    if (p.status === 'ok') {
      return { status: 'saved', message: p.message };
    }
    if (p.status === 'closed') {
      return { status: 'pending', message: pendingLines(r).join('\n') };
    }
    info = [{ text: tr(p.message), style: 'err' }];
  }
}

/**
 * 폰 승인 등록 화면(keyring.js phone add): PIN 화면 -> PIN 으로 연 마스터 키로 등록 요청 시작 -> 등록 화면(QR · 링크)
 * @param {{page?: string}} req 승인 페이지 주소(없으면 기본)
 * @return {Promise<{status: 'saved'|'later'|'fail'|'cancel', message?: string}>}
 */
async function phoneAddScreen(req, store, term) {
  const L = require('./lockstore');
  const pin = new Field({ key: 'pin', label: tr('PIN'), secret: true, digits: true });
  const result = await runForm({
    title: `agent-keyring  ${tr('폰 승인 등록')}`,
    items: [pin],
    info: [{ text: tr('PIN 으로 확인한 뒤 등록 QR 을 보입니다.'), style: 'dim' }],
    help: tr('Enter 다음  Esc 취소'),
    buttons: [
      {
        label: tr('다음'),
        action: async (form) => {
          if (!pin.value) {
            return { message: [{ text: tr('PIN 을 입력하십시오'), style: 'err' }], error: 'pin', focus: 'pin' };
          }
          await showBusy(form);
          try {
            const r = L.withPin(store, pin.value, (mk, hw, cfg) => require('./phone').startRegister(L.baseOf(store), cfg, mk, hw, { page: req && req.page }));
            return { done: { status: 'started', req: r } };
          } catch (e) {
            pin.value = '';
            return { message: [{ text: tr(e.message), style: 'err' }], error: 'pin', focus: 'pin' };
          }
        },
      },
      { label: tr('취소'), action: () => ({ done: { status: 'cancel' } }) },
    ],
  }, term);
  if (!result || result.status !== 'started') {
    return result || { status: 'cancel' };
  }
  const p = await phoneScreen(result.req, 'reg', term);
  return { status: p.status === 'ok' ? 'saved' : p.status === 'later' ? 'later' : 'fail', message: p.message };
}

/** ~ 로 시작하는 폴더 경로를 홈 폴더로 */
function expandHome(p) {
  const s = String(p || '').trim();
  return s === '~' ? home() : s.startsWith('~/') ? path.join(home(), s.slice(2)) : s;
}

module.exports = { saveScreen, exemptScreen, syncScreen, syncState, saveFolder, saveBitwarden, saveLock, foldersScreen, unlockScreen, phoneScreen, phoneAddScreen, uninstallScreen, expandHome };
