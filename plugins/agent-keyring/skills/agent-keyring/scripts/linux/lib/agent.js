'use strict';
// PIN 잠금 상주 프로그램. 마스터 키(mk)를 메모리에만 두고 유닉스 소켓으로 값 열기 · 봉인을 처리한다.
// 구성: 서버(`node agent.js --serve`, 표준 입력으로 mk 수신) + start · sockPath · request(호출 쪽 API).
// 프로토콜: 연결마다 JSON 요청 한 줄 -> JSON 응답 한 줄. 평문은 소켓과 spawnSync 파이프로만 오가며 로그 · 인자에 넣지 않는다.
// 마지막 종료 원인은 설정 폴더의 agent-exit.json({reason, at}, 권한 600)에 남긴다(status 가 잠긴 상태에서 보여 줌, 비밀 없음).
//   reason: running(소켓을 연 뒤 실행 중. 상주 프로그램이 없는데 이 값이면 강제 종료 · 기기 재시작) | idle | max | lock | signal
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const common = require('./common');
const vault = require('./vault');

const MAX_REQ = 4 * 1024 * 1024; // 요청 한 줄 상한(바이트)
const RECENT_MAX = 20;
const LOCK_STALE_SEC = 10; // 시작 구간 잠금이 이보다 오래되면 죽은 잠금으로 본다
const LOCK_WAIT_MS = 5000;
const START_WAIT_MS = 15000; // 상주 프로그램이 소켓으로 응답할 때까지 기다리는 상한(느린 휴대폰 · 부하. 응답하면 바로 끝남)
const EXIT_REASONS = ['running', 'idle', 'max', 'lock', 'signal'];

function sockPath() {
  return path.join(common.confDir(), 'agent.sock');
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function exitFile() {
  return path.join(common.confDir(), 'agent-exit.json');
}

/** 마지막 종료 원인 {reason, at(초)}. 없거나 읽을 수 없으면 null */
function lastExit() {
  try {
    const o = JSON.parse(fs.readFileSync(exitFile(), 'utf8'));
    if (o && EXIT_REASONS.includes(o.reason) && Number.isInteger(o.at)) {
      return { reason: o.reason, at: o.at };
    }
  } catch (e) {
    // 없음
  }
  return null;
}

function writeExit(reason) {
  try {
    common.writeFileAtomic(exitFile(), JSON.stringify({ reason, at: nowSec() }), 0o600);
  } catch (e) {
    // 기록은 정보 제공용
  }
}

// ---------- 호출 쪽 ----------

/** 상주 프로그램에 요청 한 건을 보낸다. 소켓 없음 · 연결 거부 · 시간 초과 · 응답 이상이면 null(잠김으로 본다) */
function request(req) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'agent-client.js')], {
    input: JSON.stringify(req),
    timeout: 10000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (r.error || r.status !== 0 || !r.stdout) return null;
  try {
    const o = JSON.parse(r.stdout.toString('utf8'));
    return o && typeof o === 'object' ? o : null;
  } catch (e) {
    return null;
  }
}

/**
 * 상주 프로그램을 띄우고 mk 를 표준 입력으로 넘긴다. 소켓이 응답할 때까지 최대 15초 기다린다(응답하면 바로 돌아감).
 * 이미 응답하는 프로그램이 있으면 먼저 lock 으로 종료시킨다
 */
function start(mk, settings, exempt) {
  const s = settings || {};
  const ex = Array.isArray(exempt) ? exempt.filter((n) => typeof n === 'string') : [];
  if (request({ op: 'status' })) {
    request({ op: 'lock' });
    for (let i = 0; i < 40 && request({ op: 'status' }); i++) common.sleep(50);
  }
  common.ensureDir(common.confDir());
  const nonce = crypto.randomBytes(16).toString('hex');
  const child = spawn(process.execPath, [__filename, '--serve'], {
    cwd: '/',
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
    env: process.env,
  });
  child.on('error', () => {});
  child.unref();
  const line = JSON.stringify({ mk: Buffer.from(mk).toString('hex'), idleSec: s.idleSec || 0, maxSec: s.maxSec || 0, exempt: ex, nonce }) + '\n';
  child.stdin.on('error', () => {});
  child.stdin.write(line);
  child.stdin.end();
  const until = Date.now() + START_WAIT_MS;
  for (;;) {
    const r = request({ op: 'status' });
    // 방금 띄운 프로그램인지 nonce 로 확인한다(다른 프로그램이 답하면 계속 기다리다 실패)
    if (r && r.ok && r.nonce === nonce) return;
    if (Date.now() >= until) break;
    common.sleep(50);
  }
  throw new Error('잠금 상주 프로그램을 시작하지 못했습니다');
}

// ---------- 서버 ----------

function serve() {
  const sock = sockPath();
  let mk = null;
  let idleSec = 0;
  let maxSec = 0;
  let unlockedAt = 0;
  let lastUsed = 0;
  let server = null;
  let timer = null;
  let nonce = '';
  let owned = 0; // listen 에 성공한 소켓 파일의 inode(0 이면 소유 안 함)
  let holdLock = false;
  const lockDir = path.join(common.confDir(), 'agent.lock');
  const recent = [];
  // 잠금 제외 항목(설정 HMAC 을 확인한 KS_LOCK 의 목록). 이 이름의 평문 값은 seal 요청에 평문 그대로 돌려준다
  let exempt = new Set();

  // 모든 종료 경로: mk 를 0 으로 덮고, 시작 잠금을 놓고, 내가 만든 소켓 파일만 지운다.
  // 소켓을 연 뒤의 종료(reason 있음)는 종료 원인을 남긴다(시작 실패는 남기지 않음: 다른 상주 프로그램의 기록을 덮지 않게)
  function exitClean(code, reason) {
    if (mk) mk.fill(0);
    mk = null;
    if (owned) {
      if (reason) writeExit(reason);
      try { if (fs.statSync(sock).ino === owned) fs.unlinkSync(sock); } catch (e) { /* 없음 */ }
    }
    if (holdLock) { common.unlock(lockDir); holdLock = false; }
    try { if (server) server.close(); } catch (e) { /* 무시 */ }
    process.exit(code);
  }
  function cleanup(reason) { exitClean(0, reason); }

  // 시작 구간(소켓 확인 -> 지움 -> listen)을 프로세스 사이에서 직렬화하는 폴더 잠금. 오래된 잠금은 빼앗는다
  function takeLock(next, t0 = Date.now()) {
    try {
      fs.mkdirSync(lockDir);
      holdLock = true;
    } catch (e) {
      if (e.code !== 'EEXIST') return exitClean(1);
    }
    if (holdLock) return next();
    try {
      if (Date.now() - fs.statSync(lockDir).mtimeMs > LOCK_STALE_SEC * 1000) common.unlock(lockDir);
    } catch (e) { /* 그 사이 풀림 */ }
    if (Date.now() - t0 > LOCK_WAIT_MS) return exitClean(1);
    setTimeout(() => takeLock(next, t0), 20);
  }

  function limit() {
    return Math.min(maxSec > 0 ? maxSec : vault.MAX_SEC, vault.MAX_SEC);
  }
  function deadline() {
    let d = unlockedAt + limit();
    if (idleSec > 0) d = Math.min(d, lastUsed + idleSec);
    return d;
  }
  function expired() {
    const now = nowSec();
    return (idleSec > 0 && now - lastUsed > idleSec) || now - unlockedAt > limit();
  }
  // 만료 원인: 최대 시간이 지났으면 max, 아니면 마지막 사용 후 시간(idle)
  function expiredReason() {
    return nowSec() - unlockedAt > limit() ? 'max' : 'idle';
  }
  // 만료 시각에 맞춰 깨어난다(최대 60초 간격)
  function schedule() {
    clearTimeout(timer);
    const wait = Math.max(0, Math.min(60, deadline() - nowSec() + 1)) * 1000;
    timer = setTimeout(() => { if (expired()) cleanup(expiredReason()); else schedule(); }, wait);
  }

  function status() {
    return {
      ok: true, unlockedAt, lastUsed, idleSec, maxSec: limit(), expiresAt: deadline(),
      nonce, recent: recent.map((e) => ({ op: e.op, name: e.name, at: e.at })),
      exempt: Array.from(exempt).sort(),
    };
  }
  function note(op, items) {
    const at = nowSec();
    lastUsed = at;
    for (const it of items) {
      recent.push({ op, name: String(it.name), at });
      if (recent.length > RECENT_MAX) recent.shift();
    }
    schedule();
  }

  // 응답 객체를 만든다. 두 번째 값 true 면 응답 뒤 종료
  function handle(req) {
    if (!req || typeof req !== 'object') return [{ ok: false, error: 'bad request' }];
    if (req.op === 'status') return [status()];
    if (req.op === 'lock') return [{ ok: true }, true];
    if (req.op === 'open' || req.op === 'seal') {
      if (!Array.isArray(req.items)) return [{ ok: false, error: 'bad request' }];
      const values = [];
      const tampered = [];
      try {
        for (const it of req.items) {
          if (req.op === 'seal' && exempt.has(String(it.name)) && typeof it.pw === 'string' && !vault.isSealed(it.pw)) {
            // 잠금 제외: 평문으로 둔다(ks1: 로 시작하는 실제 값은 읽을 때 원래 값이 나오도록 암호화)
            values.push(it.pw);
          } else if (req.op === 'seal') {
            values.push(vault.seal(mk, it.name, it.user || '', it.site || '', it.pw));
          } else if (!vault.isSealed(it.value)) {
            values.push(it.value);
          } else {
            try {
              values.push(vault.open(mk, it.name, it.user || '', it.site || '', it.value));
            } catch (e) {
              if (!(e instanceof vault.VaultError)) throw e;
              values.push(null);
              tampered.push(it.name);
            }
          }
        }
      } catch (e) {
        return [{ ok: false, error: 'bad request' }];
      }
      note(req.op, req.items);
      const res = { ok: true, values };
      if (tampered.length) res.tampered = tampered;
      return [res];
    }
    return [{ ok: false, error: 'unknown op' }];
  }

  function onConn(c) {
    let buf = '';
    const chunks = [];
    let size = 0;
    let done = false;
    c.setTimeout(10000, () => c.destroy());
    c.on('error', () => {});
    c.on('data', (d) => {
      if (done) return;
      chunks.push(d);
      size += d.length;
      if (size > MAX_REQ) { c.destroy(); return; }
      if (d.indexOf(10) < 0) return;
      buf = Buffer.concat(chunks).toString('utf8'); // 청크 경계에서 다바이트 문자가 깨지지 않게 한 번에 해석
      const i = buf.indexOf('\n');
      done = true;
      // 만료됐으면 답하지 않고 정리한다(클라이언트는 연결 끊김으로 잠김 판정)
      if (expired()) { c.destroy(); cleanup(expiredReason()); return; }
      let req = null;
      try { req = JSON.parse(buf.slice(0, i)); } catch (e) { /* 아래에서 거부 */ }
      const [res, quit] = handle(req);
      c.end(JSON.stringify(res) + '\n', () => { if (quit) cleanup('lock'); });
    });
  }

  function listen() {
    common.ensureDir(common.confDir());
    server = net.createServer(onConn);
    server.on('error', () => exitClean(1)); // 소유 전이므로 남의 소켓 파일은 지우지 않는다
    process.umask(0o177);
    server.listen(sock, () => {
      try { fs.chmodSync(sock, 0o600); } catch (e) { /* 무시 */ }
      try { owned = fs.statSync(sock).ino; } catch (e) { return exitClean(1); }
      writeExit('running');
      common.unlock(lockDir);
      holdLock = false;
      schedule();
    });
  }

  // 소켓 파일이 이미 있으면 응답 여부를 본다. 응답 없으면 죽은 파일이므로 지운다
  function claimSocket(next) {
    if (!fs.existsSync(sock)) return next();
    const probe = net.connect(sock);
    probe.on('connect', () => { probe.destroy(); exitClean(1); });
    probe.on('error', () => {
      try { fs.unlinkSync(sock); } catch (e) { /* 무시 */ }
      next();
    });
  }

  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => cleanup('signal'));

  // 표준 입력 첫 줄에서 mk 와 설정을 받는다
  let inp = '';
  let got = false;
  function gotInput() {
    if (got) return;
    got = true;
    let o = null;
    try { o = JSON.parse(inp.split('\n')[0]); } catch (e) { /* 아래 */ }
    inp = '';
    if (!o || typeof o.mk !== 'string' || !/^[0-9a-f]{64}$/.test(o.mk)) exitClean(2);
    mk = Buffer.from(o.mk, 'hex');
    idleSec = Number(o.idleSec) > 0 ? Number(o.idleSec) : 0;
    maxSec = Number(o.maxSec) > 0 ? Number(o.maxSec) : 0;
    exempt = new Set(Array.isArray(o.exempt) ? o.exempt.filter((n) => typeof n === 'string') : []);
    unlockedAt = lastUsed = nowSec();
    nonce = typeof o.nonce === 'string' ? o.nonce : '';
    takeLock(() => claimSocket(listen));
  }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    inp += d;
    if (inp.includes('\n')) gotInput();
  });
  process.stdin.on('end', gotInput);
  process.stdin.on('error', () => exitClean(2));
}

if (require.main === module && process.argv[2] === '--serve') serve();

module.exports = { sockPath, start, request, lastExit, exitFile };
