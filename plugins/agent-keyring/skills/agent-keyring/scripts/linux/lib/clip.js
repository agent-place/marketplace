'use strict';
// 클립보드 넣기 · 읽기 · 비우기(keyring.js copy). 값은 도구의 표준 입력으로만 넘긴다(인자 · 환경 변수에 두지 않음)
// 도구: Termux termux-clipboard-set · get(termux-api 패키지와 Termux:API 앱), Wayland wl-copy · wl-paste(wl-clipboard), X11 xclip 또는 xsel
// 비우기는 그 사이 다른 것을 복사하지 않았을 때만 한다(넣은 값의 솔트 해시와 지금 클립보드를 비교)
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const C = require('./common');

// Termux:API 앱이 없으면 termux-clipboard-* 가 끝나지 않으므로 시간 제한
const TIMEOUT_MS = 10000;

const TOOLS = {
  termux: { need: ['termux-clipboard-set', 'termux-clipboard-get'], set: ['termux-clipboard-set'], get: ['termux-clipboard-get'], clear: null },
  wayland: { need: ['wl-copy', 'wl-paste'], set: ['wl-copy'], get: ['wl-paste', '--no-newline'], clear: ['wl-copy', '--clear'] },
  xclip: { need: ['xclip'], set: ['xclip', '-selection', 'clipboard', '-in'], get: ['xclip', '-selection', 'clipboard', '-out'], clear: null },
  xsel: { need: ['xsel'], set: ['xsel', '--clipboard', '--input'], get: ['xsel', '--clipboard', '--output'], clear: ['xsel', '--clipboard', '--clear'] },
};

const has = (name) => TOOLS[name].need.every((c) => C.which(c));

/** 쓸 도구 이름. 없으면 { error: 안내 문구 } */
function pickTool() {
  if (C.isTermux()) {
    return has('termux') ? { tool: 'termux' } : { error: '클립보드 도구가 없습니다. pkg install termux-api 로 설치하고 Termux:API 앱도 설치하십시오' };
  }
  const wayland = !!process.env.WAYLAND_DISPLAY;
  const x11 = !!process.env.DISPLAY;
  if (!wayland && !x11) {
    return { error: '화면(DISPLAY · WAYLAND_DISPLAY)이 없어 클립보드를 쓸 수 없습니다' };
  }
  if (wayland && has('wayland')) {
    return { tool: 'wayland' };
  }
  if (x11) {
    const t = ['xclip', 'xsel'].find(has);
    if (t) {
      return { tool: t };
    }
  }
  return { error: wayland ? '클립보드 도구가 없습니다. wl-clipboard 를 설치하십시오' : '클립보드 도구가 없습니다. xclip 이나 xsel 을 설치하십시오' };
}

// wl-copy · xclip 은 값을 내주려고 뒤에 남으므로 표준 출력 · 오류는 잇지 않는다(이으면 끝날 때까지 기다림)
function exec(argv, input, capture) {
  const r = spawnSync(argv[0], argv.slice(1), {
    input: input === undefined ? '' : input,
    encoding: 'utf8',
    stdio: ['pipe', capture ? 'pipe' : 'ignore', 'ignore'],
    timeout: TIMEOUT_MS,
  });
  if (r.error || r.status !== 0) {
    throw new Error(r.error && r.error.code === 'ETIMEDOUT' ? `${argv[0]} 응답 없음` : `${argv[0]} 실패`);
  }
  return capture ? r.stdout || '' : '';
}

function set(tool, value) {
  exec(TOOLS[tool].set, value);
}

function get(tool) {
  return exec(TOOLS[tool].get, '', true);
}

function clear(tool) {
  const t = TOOLS[tool];
  if (t.clear) {
    exec(t.clear);
  } else {
    exec(t.set, '');
  }
}

/** 비우기 확인값: "솔트:해시". 값 자체는 남기지 않는다 */
function checkOf(value) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${digest(salt, value)}`;
}

function digest(salt, value) {
  return crypto.createHash('sha256').update(salt).update(value, 'utf8').digest('hex');
}

/** 지금 클립보드가 확인값의 그 값이면 비운다. 비웠으면 true. 끝 줄바꿈 하나를 붙여 내는 도구(termux-clipboard-get)도 같은 값으로 본다 */
function clearIfSame(tool, check) {
  const [salt, want] = String(check || '').split(':');
  if (!salt || !want) {
    return false;
  }
  const now = get(tool);
  const same = digest(salt, now) === want || (now.endsWith('\n') && digest(salt, now.slice(0, -1)) === want);
  if (same) {
    clear(tool);
  }
  return same;
}

module.exports = { TOOLS, pickTool, set, get, clear, checkOf, clearIfSame };
