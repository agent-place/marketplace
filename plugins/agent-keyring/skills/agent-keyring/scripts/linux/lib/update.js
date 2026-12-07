'use strict';
// agent-keyring 업데이트 (리눅스). macOS update.sh 와 같은 규칙 · 같은 출력.
//   update            새 버전이 있으면 받아 적용 (사용자가 요청했을 때). 플러그인 설치면 파일을 바꾸지 않고 안내
//   update --check    지금 GitHub 에서 확인하고 비교 결과 출력
//   update --notice   자동 확인. 목록이 부른다. 네트워크를 기다리지 않고, 알릴 것이 없으면 아무것도 출력하지 않는다
//                     GitHub 확인은 일주일에 한 번만, 백그라운드(--refresh)로 한다. 결과는 다음 --notice 가 읽는다
//   update --refresh  GitHub 에서 최신 버전 · 변경 내역을 받아 기록만 함
// --check · 적용의 출력 첫 줄: current=<이 스킬 버전> latest=<최신 버전> status=<up-to-date|update-available|updated|plugin|unknown>
// Claude Code 플러그인 캐시에서 실행 중이면 이 버전보다 낮은 버전 폴더를 지운다(쓰는 프로세스가 없을 때. pruneOldCache)
// 기록: ${XDG_CACHE_HOME:-~/.cache}/agent-keyring (seen-version · last-check · latest-CHANGELOG.md · notified), 이전 버전은 그 아래 backup/<버전>
// 바꿀 때: KS_UPDATE_REPO(기본 agent-place/marketplace), KS_UPDATE_REF(기본 main). 시험용: KS_UPDATE_RAW · KS_UPDATE_CODELOAD(주소 앞부분)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const C = require('./common');

const SKILL = path.resolve(__dirname, '..', '..', '..');
const SUB = 'plugins/agent-keyring/skills/agent-keyring';
const WEEK = 7 * 24 * 3600;

function cacheDir() {
  return path.join(process.env.XDG_CACHE_HOME || path.join(C.home(), '.cache'), 'agent-keyring');
}

function readTrim(f) {
  try {
    return fs.readFileSync(f, 'utf8').replace(/\s+/g, '');
  } catch (e) {
    return '';
  }
}

function readText(f) {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch (e) {
    return '';
  }
}

function writeQuiet(f, s) {
  try {
    C.ensureDir(path.dirname(f), 0o755);
    fs.writeFileSync(f, s);
  } catch (e) {
    // 기록하지 못해도 계속
  }
}

/** b 가 a 보다 높은 버전이면 참 (x.y.z 숫자 비교) */
function newer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pb[i] || 0) !== (pa[i] || 0)) {
      return (pb[i] || 0) > (pa[i] || 0);
    }
  }
  return false;
}

async function fetchText(url, sec) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), sec * 1000);
    const res = await fetch(url, { signal: ctl.signal });
    const body = res.ok ? await res.text() : '';
    clearTimeout(t);
    return body;
  } catch (e) {
    return '';
  }
}

/** 변경 내역 글에서 from < 버전 <= to 인 절만. from 이 - 이면 to 절만 */
function changesBetween(log, from, to) {
  const outLines = [];
  let on = false;
  String(log).split('\n').forEach((raw) => {
    const line = raw.replace(/\r$/, '');
    const m = line.match(/^## ([0-9]+\.[0-9]+\.[0-9]+)/);
    if (m) {
      on = from === '-' ? m[1] === to : newer(from, m[1]) && !newer(to, m[1]);
      if (on) {
        outLines.push(line);
      }
      return;
    }
    if (line.startsWith('#')) {
      on = false;
      return;
    }
    if (on && line) {
      outLines.push(line);
    }
  });
  return outLines.join('\n');
}

function printChanges(title, log, from, to) {
  const body = changesBetween(log, from, to);
  return body ? `${title}\n${body}` : '';
}

/** 프로세스가 살아 있으면 참. 다른 사용자의 프로세스(권한 없음)도 살아 있는 것으로 봄 */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * Claude Code 플러그인 캐시(<plugins>/cache/<마켓>/agent-keyring/<버전>)에서 실행 중이면 이 버전보다 낮은 버전 폴더를 지운다.
 * 그 버전을 쓰는 프로세스(폴더의 .in_use/<PID>)가 살아 있거나, installed_plugins.json 이 가리키는 폴더면 남긴다(다음 실행 때 다시 봄)
 */
function pruneOldCache(current) {
  try {
    const root = path.dirname(path.dirname(SKILL));
    const vdir = path.dirname(root);
    const cache = path.dirname(path.dirname(vdir));
    const pdir = path.dirname(cache);
    if (path.basename(vdir) !== 'agent-keyring' || path.basename(cache) !== 'cache' || path.basename(pdir) !== 'plugins') {
      return;
    }
    const installed = [];
    try {
      const j = JSON.parse(fs.readFileSync(path.join(pdir, 'installed_plugins.json'), 'utf8'));
      Object.values(j.plugins || {}).forEach((list) => [].concat(list).forEach((e) => e && e.installPath && installed.push(path.resolve(e.installPath))));
    } catch (e) {
      // 없으면 .in_use 만 봄
    }
    fs.readdirSync(vdir, { withFileTypes: true }).forEach((d) => {
      const sib = path.join(vdir, d.name);
      if (!d.isDirectory() || sib === root || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(d.name) || !newer(d.name, current) || installed.includes(sib)) {
        return;
      }
      let marks = [];
      try {
        marks = fs.readdirSync(path.join(sib, '.in_use'));
      } catch (e) {
        marks = [];
      }
      // PID 가 아닌 표시는 모르는 것이라 남김
      if (marks.some((m) => !/^[0-9]+$/.test(m) || alive(Number(m)))) {
        return;
      }
      fs.rmSync(sib, { recursive: true, force: true });
    });
  } catch (e) {
    // 정리는 덧붙는 것
  }
}

/**
 * 업데이트 명령
 * @param {string[]} args 인자
 * @param {(s: string) => void} say 표준 출력
 * @param {(s: string) => void} sayErr 표준 오류
 * @param {string[]} self 이 명령을 다시 부를 [node, keyring.js]
 * @return {Promise<number>} 종료 코드
 */
async function runUpdate(args, say, sayErr, self) {
  const mode = args[0] || '';
  if (!['', '--check', '--notice', '--refresh'].includes(mode) || args.length > 1) {
    sayErr('사용: keyring.js update [--check | --notice]');
    return 2;
  }
  const repo = process.env.KS_UPDATE_REPO || 'agent-place/marketplace';
  const ref = process.env.KS_UPDATE_REF || 'main';
  const raw = `${process.env.KS_UPDATE_RAW || 'https://raw.githubusercontent.com'}/${repo}/${ref}/${SUB}`;
  const current = readTrim(path.join(SKILL, 'VERSION')) || '0.0.0';
  const cdir = cacheDir();
  const seenFile = path.join(cdir, 'seen-version');
  const checkFile = path.join(cdir, 'last-check');
  const remoteLogFile = path.join(cdir, 'latest-CHANGELOG.md');
  const notifiedFile = path.join(cdir, 'notified');
  const now = Math.floor(Date.now() / 1000);
  let latest = '';

  // GitHub 에서 최신 버전을 받아 기록. 새 버전이면 변경 내역도 받아 둠. 받지 못해도 시각은 기록(자동 확인은 일주일 동안 다시 시도하지 않음)
  const fetchLatest = async () => {
    latest = (await fetchText(`${raw}/VERSION`, 10)).replace(/\s+/g, '');
    if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(latest)) {
      latest = '';
    }
    const log = latest && newer(current, latest) ? await fetchText(`${raw}/CHANGELOG.md`, 10) : '';
    writeQuiet(checkFile, `${now}\n${latest}\n`);
    if (log) {
      writeQuiet(remoteLogFile, log);
    } else {
      fs.rmSync(remoteLogFile, { force: true });
    }
  };

  if (mode === '--refresh') {
    await fetchLatest();
    return 0;
  }

  // 지난번 실행 뒤 버전이 바뀌었으면 그 사이 변경 내역. 기록이 없는데 예전에 쓰던 흔적(설정 파일 · 백업)이 있으면 현재 버전 절만
  let applied = '';
  const seen = readTrim(seenFile);
  const localLog = readText(path.join(SKILL, 'CHANGELOG.md'));
  if (seen) {
    if (newer(seen, current)) {
      applied = printChanges(`== 이번에 적용된 변경 내역 (${seen} → ${current}) ==`, localLog, seen, current);
    }
  } else if (fs.existsSync(path.join(C.confDir(), 'config.json')) || fs.existsSync(path.join(cdir, 'backup'))) {
    applied = printChanges(`== 이번에 적용된 변경 내역 (${current}) ==`, localLog, '-', current);
  }
  writeQuiet(seenFile, `${current}\n`);
  pruneOldCache(current);
  const showApplied = () => applied && say(applied);
  const upcoming = () => {
    const log = readText(remoteLogFile);
    return log ? printChanges(`== 새 버전 변경 내역 (${current} → ${latest}) ==`, log, current, latest) : '';
  };

  if (mode === '--notice') {
    const lines = readText(checkFile).split('\n');
    let last = Number(lines[0]);
    if (!Number.isInteger(last)) {
      last = 0;
    }
    latest = (lines[1] || '').trim();
    let notified = Number(readTrim(notifiedFile));
    if (!Number.isInteger(notified)) {
      notified = 0;
    }
    const o = applied ? [applied] : [];
    // 새 버전: GitHub 을 확인한 뒤 처음 한 번만 알림 (확인이 일주일에 한 번이므로 알림도 일주일에 한 번)
    if (latest && newer(current, latest) && last > notified) {
      o.push(`== 새 버전 ${latest} 있음 (현재 ${current}). 설치 방법 대신 "지금 이 세션에서 업데이트할까요?" 라고 묻고, 동의하면 keyring.js update ==`);
      const up = upcoming();
      if (up) {
        o.push(up);
      }
      writeQuiet(notifiedFile, `${now}\n`);
    }
    // 일주일에 한 번: 백그라운드로 GitHub 확인(결과는 다음 번에 읽음)
    if (now - last >= WEEK) {
      writeQuiet(checkFile, `${now}\n${latest}\n`);
      try {
        spawn(self[0], self.slice(1).concat(['update', '--refresh']), { detached: true, stdio: 'ignore' }).unref();
      } catch (e) {
        // 다음에 다시
      }
    }
    if (o.length) {
      say('[agent-keyring 알림] 하던 작업을 마친 뒤 사용자에게 짧게 전한다');
      say(o.join('\n'));
    }
    return 0;
  }

  await fetchLatest();
  if (!latest) {
    say(`current=${current} latest=? status=unknown`);
    showApplied();
    sayErr('최신 버전을 확인하지 못했습니다 (네트워크 또는 저장소 접근).');
    return 3;
  }
  if (!newer(current, latest)) {
    say(`current=${current} latest=${latest} status=up-to-date`);
    showApplied();
    return 0;
  }
  // 여기서 새 버전을 보여 주므로 자동 확인(--notice)이 같은 내용을 다시 알리지 않게 함
  writeQuiet(notifiedFile, `${now}\n`);
  if (mode === '--check') {
    say(`current=${current} latest=${latest} status=update-available`);
    showApplied();
    const up = upcoming();
    if (up) {
      say(up);
    }
    return 0;
  }
  // Claude Code 플러그인이면 claude CLI 로 마켓플레이스를 갱신하고 플러그인을 올린다.
  // 사용자가 업데이트에 동의한 뒤에만 적용 모드로 부르므로 묻지 않고 바로 실행한다.
  // 성공하면 '' , 실패하면 사유 (claude 가 없거나, 명령이 실패하거나, 설치 정보가 새 버전을 가리키지 않음)
  const claudeUpdate = () => {
    const root = path.dirname(path.dirname(SKILL));
    const mkt = path.basename(path.dirname(path.dirname(root)));
    const pdir = path.dirname(path.dirname(path.dirname(path.dirname(root))));
    if (!C.which('claude')) {
      return 'claude 명령을 찾지 못했습니다';
    }
    const run = (args) => spawnSync('claude', args, { stdio: ['ignore', 'ignore', 'ignore'] }).status === 0;
    if (!run(['plugin', 'marketplace', 'update', mkt])) {
      return `claude plugin marketplace update ${mkt} 실패`;
    }
    if (!run(['plugin', 'update', `agent-keyring@${mkt}`])) {
      return `claude plugin update agent-keyring@${mkt} 실패`;
    }
    let found = false;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(pdir, 'installed_plugins.json'), 'utf8'));
      for (const v of Object.values(j.plugins || {})) {
        for (const e of [].concat(v)) {
          if (e && typeof e.installPath === 'string' && e.installPath.replace(/[\\/]+$/, '').endsWith(`/agent-keyring/${latest}`)) {
            found = true;
          }
        }
      }
    } catch (e) {
      // 못 읽으면 실패로 봄
    }
    return found ? '' : `업데이트 뒤에도 설치 정보가 ${latest} 를 가리키지 않습니다`;
  };
  // 에이전트의 플러그인 관리자가 설치한 곳이면 파일을 바꾸지 않는다. Claude Code 는 위의 claudeUpdate 로 올리고,
  // 그 밖(Codex · Antigravity)이나 claudeUpdate 가 실패하면 그 관리자로 업데이트하게 안내한다
  let claudeWhy = '';
  if (SKILL.includes('/plugins/cache/')) {
    claudeWhy = claudeUpdate();
    if (!claudeWhy) {
      writeQuiet(seenFile, `${latest}\n`);
      say(`current=${current} latest=${latest} status=updated`);
      showApplied();
      const log = readText(remoteLogFile);
      const done = log ? printChanges(`== 적용한 변경 내역 (${current} → ${latest}) ==`, log, current, latest) : '';
      if (done) {
        say(done);
      }
      say(`Claude Code 플러그인을 ${latest} 로 올렸습니다. Claude Code 를 다시 시작하면 적용됩니다(지금 세션은 ${current} 로 동작).`);
      return 0;
    }
  }
  let hint = '';
  if (SKILL.includes('/.codex/plugins/')) {
    hint = 'Codex 플러그인으로 설치되어 있습니다. codex plugin marketplace upgrade agent-place 로 마켓플레이스를 갱신한 뒤 Codex 의 /plugins 에서 agent-keyring 를 업데이트하십시오.';
  } else if (SKILL.includes('/.gemini/config/plugins/')) {
    hint = 'Antigravity 플러그인으로 설치되어 있습니다. 저장소 최신본의 plugins/agent-keyring 폴더로 agy plugin install 을 다시 실행하십시오.';
  } else if (SKILL.includes('/plugins/cache/')) {
    hint = `플러그인으로 설치되어 있습니다. 자동 업데이트를 하지 못했습니다(${claudeWhy}). Claude Code 의 /plugin 에서 agent-place 마켓플레이스를 갱신한 뒤 agent-keyring 를 업데이트하십시오.`;
  }
  if (hint) {
    say(`current=${current} latest=${latest} status=plugin`);
    showApplied();
    const up = upcoming();
    if (up) {
      say(up);
    }
    say(hint);
    return 0;
  }

  const fail = (msg) => {
    say(`current=${current} latest=${latest} status=unknown`);
    showApplied();
    sayErr(msg);
    return 1;
  };
  if (!C.which('tar')) {
    return fail('tar 가 없어 내려받은 파일을 풀지 못합니다.');
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-keyring-'));
  try {
    const url = `${process.env.KS_UPDATE_CODELOAD || 'https://codeload.github.com'}/${repo}/tar.gz/refs/heads/${ref}`;
    let buf = null;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 60000);
      const res = await fetch(url, { signal: ctl.signal });
      buf = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
      clearTimeout(t);
    } catch (e) {
      buf = null;
    }
    if (!buf) {
      return fail('최신본을 내려받지 못했습니다.');
    }
    fs.writeFileSync(path.join(tmp, 'src.tar.gz'), buf);
    fs.mkdirSync(path.join(tmp, 'x'));
    if (C.run('tar', ['-xzf', path.join(tmp, 'src.tar.gz'), '-C', path.join(tmp, 'x')]).code !== 0) {
      return fail('최신본을 내려받지 못했습니다.');
    }
    const top = fs.readdirSync(path.join(tmp, 'x')).map((d) => path.join(tmp, 'x', d, SUB)).find((d) => fs.existsSync(d));
    if (!top || !fs.existsSync(path.join(top, 'SKILL.md')) || !fs.existsSync(path.join(top, 'VERSION'))) {
      return fail('내려받은 파일에 스킬이 없습니다.');
    }
    const backup = path.join(cdir, 'backup', current);
    try {
      fs.rmSync(backup, { recursive: true, force: true });
      C.ensureDir(path.dirname(backup), 0o755);
      fs.cpSync(SKILL, backup, { recursive: true, preserveTimestamps: true });
    } catch (e) {
      sayErr('이전 버전을 백업하지 못해 중단합니다.');
      return 1;
    }
    try {
      fs.readdirSync(SKILL).forEach((n) => fs.rmSync(path.join(SKILL, n), { recursive: true, force: true }));
      fs.cpSync(top, SKILL, { recursive: true, preserveTimestamps: true });
    } catch (e) {
      sayErr(`교체 중 실패했습니다. 이전 버전: ${backup}`);
      return 1;
    }
    const sdir = path.join(SKILL, 'scripts');
    (fs.existsSync(sdir) ? fs.readdirSync(sdir) : []).filter((n) => n.endsWith('.sh')).forEach((n) => {
      try {
        fs.chmodSync(path.join(sdir, n), 0o755);
      } catch (e) {
        // 그대로
      }
    });
    writeQuiet(seenFile, `${latest}\n`);
    say(`current=${current} latest=${latest} status=updated`);
    const done = printChanges(`== 적용한 변경 내역 (${current} → ${latest}) ==`, readText(path.join(SKILL, 'CHANGELOG.md')), current, latest);
    if (done) {
      say(done);
    }
    say(`이전 버전은 ${backup} 에 두었습니다. 다음 명령부터 반영됩니다.`);
    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { runUpdate, newer, changesBetween };
