'use strict';
// 상주 프로그램 연결기: 표준 입력의 요청 JSON 을 소켓으로 보내고 응답 JSON 을 표준 출력에 쓴다.
// 실패(소켓 없음 · 연결 거부 · 끊김 · 시간 초과)는 출력 없이 종료 코드 1
const net = require('net');
const path = require('path');
const common = require('./common');

// 터미널로 직접 실행하면 응답(평문 포함)이 화면에 찍히므로 거부한다
if (process.stdout.isTTY) process.exit(1);

const sock = path.join(common.confDir(), 'agent.sock');
let req = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { req += d; });
process.stdin.on('end', () => {
  const c = net.connect(sock);
  const chunks = [];
  const fail = () => process.exit(1);
  c.setTimeout(8000, fail);
  c.on('error', fail);
  c.on('connect', () => c.write(req.replace(/\n/g, ' ') + '\n'));
  c.on('data', (d) => { chunks.push(d); });
  c.on('end', () => {
    const res = Buffer.concat(chunks).toString('utf8'); // 청크 경계 다바이트 문자 보존
    if (!res.endsWith('\n')) return fail();
    process.stdout.write(res, () => process.exit(0));
  });
});
