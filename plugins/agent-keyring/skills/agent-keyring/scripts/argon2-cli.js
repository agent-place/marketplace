// jsc(JavaScriptCore 셸) 진입점. bw.js 가 argon2.js 와 함께 실행한다: jsc argon2.js argon2-cli.js
// 표준 입력 한 줄: {"pw": UTF-8 hex, "salt": hex, "t": 반복, "m": KiB, "p": 병렬}. 출력: 32바이트 키 hex. 암호는 인자에 넣지 않는다
const req = JSON.parse(readline());
const fromHex = (h) => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(h.substr(i * 2, 2), 16);
  }
  return out;
};
const key = argon2id(fromHex(req.pw), fromHex(req.salt), { t: req.t, m: req.m, p: req.p });
print(Array.from(key).map((b) => (b < 16 ? '0' : '') + b.toString(16)).join(''));
