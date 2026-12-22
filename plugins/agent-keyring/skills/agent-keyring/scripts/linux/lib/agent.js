'use strict';
// PIN 잠금 상주 프로그램. 마스터 키(mk)를 메모리에만 두고 유닉스 소켓으로 값 열기 · 봉인을 처리한다.
// 구성: 서버(`node agent.js --serve`, 표준 입력으로 mk 수신) + start · sockPath · request(호출 쪽 API).
// 프로토콜: 연결마다 JSON 요청 한 줄 -> JSON 응답 한 줄. 평문은 소켓과 spawnSync 파이프로만 오가며 로그 · 인자에 넣지 않는다
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const common = require('./common');
const vault = require('./vault');

const MAX_REQ = 4 * 1024 * 1024; // 요청 한 줄 상한(바이트)
const RECENT_MAX = 20;

function sockPath() {
  return path.join(common.confDir(), 'agent.sock');
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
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
 * 상주 프로그램을 띄우고 mk 를 표준 입력으로 넘긴다. 소켓이 응답할 때까지 최대 3초 기다린다.
 * 이미 응답하는 프로그램이 있으면 먼저 lock 으로 종료시킨다
 */
function start(mk, settings) {
  const s = settings || {};
  if (request({ op: 'status' })) {
    request({ op: 'lock' });
    for (let i = 0; i < 40 && request({ op: 'status' }); i++) common.sleep(50);
  }
  common.ensureDir(common.confDir());
  const child = spawn(process.execPath, [__filename, '--serve'], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
    env: process.env,
  });
  child.on('error', () => {});
  child.unref();
  const line = JSON.stringify({ mk: Buffer.from(mk).toString('hex'), idleSec: s.idleSec || 0, maxSec: s.maxSec || 0 }) + '\n';
  child.stdin.on('error', () => {});
  child.stdin.write(line);
  child.stdin.end();
  const until = Date.now() + 3000;
  for (;;) {
    const r = request({ op: 'status' });
    if (r && r.ok) return;
    if (Date.now() >= until) break;
    common.sleep(50);
  }
  throw new Error('agent did not start');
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
  const recent = [];

  function cleanup() {
    if (mk) mk.fill(0);
    mk = null;
    try { fs.unlinkSync(sock); } catch (e) { /* 없음 */ }
    try { if (server) server.close(); } catch (e) { /* 무시 */ }
    process.exit(0);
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
  // 만료 시각에 맞춰 깨어난다(최대 60초 간격)
  function schedule() {
    clearTimeout(timer);
    const wait = Math.max(0, Math.min(60, deadline() - nowSec() + 1)) * 1000;
    timer = setTimeout(() => { if (expired()) cleanup(); else schedule(); }, wait);
  }

  function status() {
    return {
      ok: true, unlockedAt, lastUsed, idleSec, maxSec: limit(), expiresAt: deadline(),
      recent: recent.map((e) => ({ op: e.op, name: e.name, at: e.at })),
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
          if (req.op === 'seal') {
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
    let done = false;
    c.setTimeout(10000, () => c.destroy());
    c.on('error', () => {});
    c.on('data', (d) => {
      if (done) return;
      buf += d.toString('utf8');
      if (buf.length > MAX_REQ) { c.destroy(); return; }
      const i = buf.indexOf('\n');
      if (i < 0) return;
      done = true;
      // 만료됐으면 답하지 않고 정리한다(클라이언트는 연결 끊김으로 잠김 판정)
      if (expired()) { c.destroy(); cleanup(); return; }
      let req = null;
      try { req = JSON.parse(buf.slice(0, i)); } catch (e) { /* 아래에서 거부 */ }
      const [res, quit] = handle(req);
      c.end(JSON.stringify(res) + '\n', () => { if (quit) cleanup(); });
    });
  }

  function listen() {
    common.ensureDir(common.confDir());
    server = net.createServer(onConn);
    server.on('error', () => cleanup());
    process.umask(0o177);
    server.listen(sock, () => {
      try { fs.chmodSync(sock, 0o600); } catch (e) { /* 무시 */ }
      schedule();
    });
  }

  // 소켓 파일이 이미 있으면 응답 여부를 본다. 응답 없으면 죽은 파일이므로 지운다
  function claimSocket(next) {
    if (!fs.existsSync(sock)) return next();
    const probe = net.connect(sock);
    probe.on('connect', () => { probe.destroy(); process.exit(1); });
    probe.on('error', () => {
      try { fs.unlinkSync(sock); } catch (e) { /* 무시 */ }
      next();
    });
  }

  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, cleanup);

  // 표준 입력 첫 줄에서 mk 와 설정을 받는다
  let inp = '';
  let got = false;
  function gotInput() {
    if (got) return;
    got = true;
    let o = null;
    try { o = JSON.parse(inp.split('\n')[0]); } catch (e) { /* 아래 */ }
    inp = '';
    if (!o || typeof o.mk !== 'string' || !/^[0-9a-f]{64}$/.test(o.mk)) process.exit(2);
    mk = Buffer.from(o.mk, 'hex');
    idleSec = Number(o.idleSec) > 0 ? Number(o.idleSec) : 0;
    maxSec = Number(o.maxSec) > 0 ? Number(o.maxSec) : 0;
    unlockedAt = lastUsed = nowSec();
    claimSocket(listen);
  }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    inp += d;
    if (inp.includes('\n')) gotInput();
  });
  process.stdin.on('end', gotInput);
  process.stdin.on('error', () => process.exit(2));
}

if (require.main === module && process.argv[2] === '--serve') serve();

module.exports = { sockPath, start, request };
