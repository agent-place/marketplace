'use strict';
// 상주 프로그램 연결기: 표준 입력의 요청 JSON 을 소켓으로 보내고 응답 JSON 을 표준 출력에 쓴다.
// 실패(소켓 없음 · 연결 거부 · 끊김 · 시간 초과)는 출력 없이 종료 코드 1
const net = require('net');
const path = require('path');
const common = require('./common');

const sock = path.join(common.confDir(), 'agent.sock');
let req = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { req += d; });
process.stdin.on('end', () => {
  const c = net.connect(sock);
  let res = '';
  const fail = () => process.exit(1);
  c.setTimeout(8000, fail);
  c.on('error', fail);
  c.on('connect', () => c.write(req.replace(/\n/g, ' ') + '\n'));
  c.on('data', (d) => { res += d.toString('utf8'); });
  c.on('end', () => {
    if (!res.endsWith('\n')) return fail();
    process.stdout.write(res, () => process.exit(0));
  });
});
