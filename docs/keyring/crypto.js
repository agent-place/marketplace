// agent-keyring 폰 잠금 해제: 승인 페이지와 시험(node)이 함께 쓰는 형식 · 암호 함수.
// 브라우저 WebCrypto 와 node globalThis.crypto 에서 같게 동작한다. 외부 라이브러리 없음.
'use strict';
var KS = (function () {
  var RELAYS = ['https://ppng.io/'];
  var INFO = 'agent-keyring/phone-resp/v1';
  var S2_INFO = 'agent-keyring/phone-s2';

  function enc(s) { return new TextEncoder().encode(s); }
  function b64u(buf) {
    var b = new Uint8Array(buf), s = '';
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64u(s) {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url');
    var t = s.replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    var bin = atob(t), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function rnd(n) { return crypto.getRandomValues(new Uint8Array(n)); }

  // 요청(v2, URL # 뒤 base64url 바이트) 해석과 검사. 형식이 하나라도 어긋나면 예외
  // [0]=2 [1]=op(1 reg · 2 unlock · 3 cfg) [2]=중계 번호(RELAYS) [3..18]=rid(중계 경로 = b64u(rid)) [19..22]=exp(u32 BE)
  // [23..87]=epk(65, 압축 안 함) [88..119]=s1(salt) [120]=n [121..]=기기 표시(UTF-8, n <= 96)
  // cfg 는 기기 표시 뒤에 16바이트: 지금 idleSec · maxSec, 새 idleSec · maxSec(각 u32 BE, 30일 이하)
  function parseRequest(hash, nowSec) {
    var b = fromB64u(hash);
    if (b.length < 121 || b[0] !== 2) throw new Error('version');
    var op = b[1] === 1 ? 'reg' : b[1] === 2 ? 'unlock' : b[1] === 3 ? 'cfg' : '';
    if (!op) throw new Error('op');
    if (b[2] >= RELAYS.length) throw new Error('relay');
    var rid = b.slice(3, 19);
    var exp = ((b[19] * 16777216) + (b[20] << 16) + (b[21] << 8) + b[22]);
    var epk = b.slice(23, 88);
    if (epk[0] !== 4) throw new Error('epk');
    var n = b[120];
    var extra = op === 'cfg' ? 16 : 0;
    if (n > 96 || b.length !== 121 + n + extra) throw new Error('name');
    var name = new TextDecoder('utf-8', { fatal: true }).decode(b.slice(121, 121 + n));
    var cfg = null;
    if (extra) {
      var u = function (i) { var o = 121 + n + i * 4; return (b[o] * 16777216) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; };
      cfg = { idleOld: u(0), maxOld: u(1), idle: u(2), max: u(3) };
      if ([cfg.idleOld, cfg.maxOld, cfg.idle, cfg.max].some(function (x) { return x > 2592000; }) || (!cfg.idle && !cfg.max)) throw new Error('cfg');
    }
    if (exp < nowSec) throw new Error('expired');
    return { v: 2, op: op, rid: b64u(rid), relay: RELAYS[b[2]] + b64u(rid), exp: exp, epk: b64u(epk), s1: b64u(b.slice(88, 120)), name: name, cfg: cfg };
  }

  // 다음 salt(s2) = SHA-256("agent-keyring/phone-s2" || rid). 링크에 담지 않고 양쪽이 계산한다
  async function deriveS2(ridB64u) {
    var a = enc(S2_INFO), r = fromB64u(ridB64u), m = new Uint8Array(a.length + r.length);
    m.set(a); m.set(r, a.length);
    return new Uint8Array(await crypto.subtle.digest('SHA-256', m));
  }

  // 응답 봉인: 페이지 일회용 키 x Mac 일회용 공개 키(ECDH P-256) -> HKDF(salt=rid) -> AES-256-GCM, AAD = op \0 rid
  async function sealResponse(req, payload) {
    var macPub = await crypto.subtle.importKey('raw', fromB64u(req.epk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    var eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    var bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: macPub }, eph.privateKey, 256);
    var hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    var key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: fromB64u(req.rid), info: enc(INFO) },
      hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    var iv = rnd(12);
    var body = Object.assign({ rid: req.rid, op: req.op }, payload);
    var ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: enc(req.op + '\u0000' + req.rid) },
      key, enc(JSON.stringify(body)));
    var epk = await crypto.subtle.exportKey('raw', eph.publicKey);
    return JSON.stringify({ v: 1, rid: req.rid, epk: b64u(epk), iv: b64u(iv), ct: b64u(ct) });
  }

  return { RELAYS: RELAYS, enc: enc, b64u: b64u, fromB64u: fromB64u, rnd: rnd, parseRequest: parseRequest, deriveS2: deriveS2, sealResponse: sealResponse };
})();
if (typeof module !== 'undefined') module.exports = KS;
