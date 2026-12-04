'use strict';
// 사용자가 보고 입력할 수 있는 터미널에 명령(입력창 TUI · gh 로그인)을 띄우고 끝날 때까지 기다린다.
// AI 에이전트가 실행한 명령에는 키보드가 연결되지 않으므로(표준 입력이 터미널이 아님) 다른 터미널이 필요하다.
// 고르는 순서:
//   1. 지금 프로세스가 터미널에 붙어 있으면(사용자가 직접 실행) 그 자리에서
//   2. tmux 안이면 팝업(display-popup, tmux 3.2 이상) → 안 되면 새 창(new-window)
//   3. Termux 면 새 세션(RUN_COMMAND. ~/.termux/termux.properties 에 allow-external-apps = true 필요)
//   4. 데스크톱 세션(DISPLAY · WAYLAND_DISPLAY)이면 터미널 창($TERMINAL, x-terminal-emulator, gnome-terminal 등)
//   5. 모두 안 되면 사용자가 자기 터미널에서 실행할 명령을 돌려준다
// 띄운 쪽이 시작 표시 파일(started)을 만들어야 띄운 것으로 본다(터미널 프로그램이 조용히 실패해도 오래 기다리지 않음).
// 주고받는 파일은 권한 700 인 임시 폴더에 두고, 값(암호)은 넣지 않는다
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { dataDir, ensureDir, which, isTermux, shq, sleep, run } = require('./common');

/** 요청 · 결과를 주고받을 임시 폴더 */
function makeJob(request) {
  const root = ensureDir(path.join(dataDir(), 'run'));
  // 하루 넘은 작업 폴더는 정리
  for (const d of fs.readdirSync(root)) {
    try {
      const p = path.join(root, d);
      if (Date.now() - fs.statSync(p).mtimeMs > 86400000) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    } catch (e) {
      // 무시
    }
  }
  const dir = path.join(root, crypto.randomBytes(8).toString('hex'));
  fs.mkdirSync(dir, { mode: 0o700 });
  const job = {
    dir,
    req: path.join(dir, 'request.json'),
    res: path.join(dir, 'result.json'),
    started: path.join(dir, 'started'),
  };
  fs.writeFileSync(job.req, JSON.stringify(request), { mode: 0o600 });
  return job;
}

function readResult(job) {
  try {
    return JSON.parse(fs.readFileSync(job.res, 'utf8'));
  } catch (e) {
    return null;
  }
}

function cleanup(job) {
  fs.rmSync(job.dir, { recursive: true, force: true });
}

/** 시작 표시를 startWait 초, 결과를 timeout 초 기다림. 결과(객체) · 'no-start' · 'timeout' */
function waitJob(job, startWait, timeout) {
  const t0 = Date.now();
  while (!fs.existsSync(job.started)) {
    if (fs.existsSync(job.res)) {
      return readResult(job);
    }
    if (Date.now() - t0 > startWait * 1000) {
      return 'no-start';
    }
    sleep(200);
  }
  while (Date.now() - t0 < timeout * 1000) {
    const r = readResult(job);
    if (r) {
      return r;
    }
    sleep(300);
  }
  return 'timeout';
}

// 데스크톱 터미널 프로그램과 "명령 실행" 인자
const TERMINALS = [
  ['x-terminal-emulator', ['-e']],
  ['gnome-terminal', ['--wait', '--']],
  ['konsole', ['-e']],
  ['xfce4-terminal', ['-x']],
  ['kitty', []],
  ['alacritty', ['-e']],
  ['wezterm', ['start', '--']],
  ['foot', []],
  ['tilix', ['-e']],
  ['xterm', ['-e']],
];

/**
 * argv(실행 파일과 인자)를 사용자가 볼 수 있는 터미널에서 실행하고 결과 파일을 기다린다
 * argv 는 job.started 를 만들고 job.res 에 결과를 써야 한다
 * @return {{result: object|null, how: string, manual?: string}} result 가 null 이면 how 가 까닭(no-terminal · timeout)
 */
/**
 * 이 명령을 부른 tmux 세션(TMUX_PANE 의 세션, 없으면 TMUX 의 세션 번호). 대상을 주지 않으면 tmux 는
 * 가장 최근에 쓴 세션에 새 창을 열어 사용자가 보지 않는 세션에 뜰 수 있다
 * @return {{session: string, pane: string}}
 */
function tmuxTarget() {
  const pane = process.env.TMUX_PANE || '';
  if (pane) {
    const r = run('tmux', ['display-message', '-p', '-t', pane, '#{session_id}']);
    if (r.code === 0 && /^\$\d+$/.test(r.out.trim())) {
      return { session: r.out.trim(), pane };
    }
  }
  const idx = String(process.env.TMUX || '').split(',')[2];
  return { session: /^\d+$/.test(idx || '') ? `$${idx}` : '', pane: '' };
}

function runVisible(job, argv, title) {
  const timeout = Number(process.env.KS_TUI_TIMEOUT || 600);
  const startWait = Number(process.env.KS_TUI_START_WAIT || 20);
  const cmd = argv.map(shq).join(' ');
  const tried = [];
  const method = process.env.KS_TUI_METHOD || '';
  const allow = (m) => !method || method === m;

  if (allow('tmux') && process.env.TMUX && which('tmux')) {
    // 팝업은 대화 화면 위에 겹쳐 뜬다. 끝나면 저절로 닫힘(-E). tmux 판에 따라 팝업이 닫힐 때까지 기다리기도 하고
    // 바로 돌아오기도 하므로, 끝난 뒤 결과 파일을 본다. 팝업을 지원하지 않으면(3.2 미만) 바로 실패로 돌아옴
    const t = tmuxTarget();
    const p = spawnSync('tmux', ['display-popup'].concat(t.pane ? ['-t', t.pane] : [], ['-E', '-w', '90%', '-h', '90%', '-T', ` ${title} `, cmd]),
      { stdio: 'ignore', timeout: timeout * 1000 });
    if (p.status === 0 || fs.existsSync(job.started)) {
      const r = waitJob(job, startWait, timeout);
      if (typeof r === 'object' && r) {
        return { result: r, how: 'tmux 팝업' };
      }
      if (r === 'timeout') {
        return { result: null, how: 'timeout' };
      }
    }
    tried.push('tmux 팝업');
    if (run('tmux', ['new-window'].concat(t.session ? ['-t', `${t.session}:`] : [], ['-n', 'agent-keyring', cmd])).code === 0) {
      const r2 = waitJob(job, startWait, timeout);
      if (typeof r2 === 'object' && r2) {
        return { result: r2, how: 'tmux 새 창' };
      }
      if (r2 === 'timeout') {
        return { result: null, how: 'timeout' };
      }
    }
    tried.push('tmux 새 창');
  }

  if (allow('termux') && isTermux() && which('am')) {
    // 쉼표는 인자 구분자라 \, 로 바꿈
    const esc = (s) => String(s).replace(/,/g, '\\,');
    const r = run('am', ['startservice', '--user', '0', '-n', 'com.termux/com.termux.app.RunCommandService',
      '-a', 'com.termux.RUN_COMMAND',
      '--es', 'com.termux.RUN_COMMAND_PATH', argv[0],
      '--esa', 'com.termux.RUN_COMMAND_ARGUMENTS', argv.slice(1).map(esc).join(','),
      '--ez', 'com.termux.RUN_COMMAND_BACKGROUND', 'false',
      '--es', 'com.termux.RUN_COMMAND_SESSION_ACTION', '0']);
    if (r.code === 0 && !/error|exception/i.test(r.out + r.err)) {
      const r2 = waitJob(job, startWait, timeout);
      if (typeof r2 === 'object' && r2) {
        return { result: r2, how: 'Termux 새 세션' };
      }
      if (r2 === 'timeout') {
        return { result: null, how: 'timeout' };
      }
    }
    tried.push('Termux 새 세션 (allow-external-apps 필요)');
  }

  if (allow('gui') && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    const list = TERMINALS.slice();
    if (process.env.TERMINAL) {
      list.unshift([process.env.TERMINAL, ['-e']]);
    }
    for (const [prog, pre] of list) {
      if (!which(prog)) {
        continue;
      }
      const child = spawn(prog, pre.concat(argv), { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
      const r = waitJob(job, startWait, timeout);
      if (typeof r === 'object' && r) {
        return { result: r, how: `터미널 창 (${prog})` };
      }
      if (r === 'timeout') {
        return { result: null, how: 'timeout' };
      }
      tried.push(prog);
    }
  }
  return { result: null, how: 'no-terminal', tried };
}

module.exports = { makeJob, readResult, cleanup, runVisible, waitJob };
