'use strict';
// 시험용 폰 흉내: 승인 링크를 승인 페이지와 같은 코드(docs/keyring/crypto.js)로 풀고, 패스키 PRF 를 HMAC-SHA256(비밀, salt)로 흉내 내어
// 봉인한 응답을 중계 폴더(KS_TEST_RELAY_DIR)의 <rid> 파일로 쓴다. 실제 패스키 · 중계는 쓰지 않는다.
//   node phone-sim.js <링크> <중계 폴더> <PRF 비밀 16진> [패스키 ID] [--print]
//   --print: 응답을 쓰지 않고 요청 정보(JSON: op, name, exp, rid)만 출력
//   PRF 비밀 · 응답은 출력하지 않는다
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
const KS = require(path.join(__dirname, '..', '..', 'docs', 'keyring', 'crypto.js'));

async function main() {
  const [url, relayDir, secretHex, credArg] = process.argv.slice(2);
  const print = process.argv.includes('--print');
  const hash = String(url).split('#')[1] || '';
  const req = KS.parseRequest(hash, Math.floor(Date.now() / 1000));
  if (print) {
    console.log(JSON.stringify({ op: req.op, name: req.name, exp: req.exp, rid: req.rid, relay: req.relay }));
    return;
  }
  const secret = Buffer.from(secretHex, 'hex');
  const prf = (salt) => nodeCrypto.createHmac('sha256', secret).update(Buffer.from(salt)).digest();
  const cred = credArg && credArg !== '--print' ? credArg : 'c2ltLXBhc3NrZXktMDAwMQ';
  let payload;
  if (req.op === 'reg') {
    payload = { cred, p1: KS.b64u(prf(KS.fromB64u(req.s1))) };
  } else {
    const s2 = await KS.deriveS2(req.rid);
    payload = { cred, p1: KS.b64u(prf(KS.fromB64u(req.s1))), p2: KS.b64u(prf(s2)) };
  }
  const body = await KS.sealResponse(req, payload);
  fs.writeFileSync(path.join(relayDir, req.rid), body);
  console.log('sent ' + req.op);
}

main().catch((e) => {
  console.error('phone-sim: ' + e.message);
  process.exit(1);
});
