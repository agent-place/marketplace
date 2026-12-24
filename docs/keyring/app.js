// agent-keyring 폰 잠금 해제 승인 페이지. 요청은 URL # 뒤에만 있고 서버로 보내지 않는다.
'use strict';
(function () {
  var KO = (navigator.language || '').toLowerCase().indexOf('ko') === 0;
  function T(ko, en) { return KO ? ko : en; }
  function $(id) { return document.getElementById(id); }
  function show(id, text, cls) { var e = $(id); e.textContent = text; if (cls) e.className = cls; }
  var req = null;
  // 이 페이지(이 폰 브라우저)가 마지막으로 쓴 패스키 ID. 비밀 값이 아니다. 두 번째 기기부터 같은 패스키로 등록하는 데 쓴다
  var CRED_KEY = 'agent-keyring.cred';
  function knownCred() { try { return localStorage.getItem(CRED_KEY) || ''; } catch (e) { return ''; } }
  function remember(raw) { try { localStorage.setItem(CRED_KEY, KS.b64u(raw)); } catch (e) { /* 저장 못 해도 등록은 됨 */ } }

  function describe(o) {
    var left = Math.max(0, o.exp - Math.floor(Date.now() / 1000));
    var what = o.op === 'reg' ? T('폰 승인 등록', 'Register phone approval') : T('잠금 해제', 'Unlock');
    // 요청한 기기를 확인할 수 있게 기기 표시(컴퓨터 이름 · OS · 키 지문)를 따로 한 줄로
    return what + '\n' + T('요청한 기기: ', 'Requesting device: ') + o.name + '\n' + T('남은 시간 ', 'Expires in ') + left + T('초', 's');
  }

  // credId 가 없으면 이 폰에 저장된 패스키 중에서 고른다(검색 가능한 패스키)
  async function getPrf(credId, s1, s2) {
    var ev = { first: s1 };
    if (s2) ev.second = s2;
    var a = await navigator.credentials.get({ publicKey: {
      challenge: KS.rnd(32), rpId: location.hostname, userVerification: 'required',
      allowCredentials: credId ? [{ type: 'public-key', id: credId }] : [], extensions: { prf: { eval: ev } } } });
    return { raw: a.rawId, prf: (a.getClientExtensionResults().prf || {}).results || {} };
  }

  // 등록 방식: known(이 페이지가 기억하는 패스키) · pick(이 폰의 패스키 고르기) · create(새 패스키)
  // 같은 패스키라도 기기마다 salt(s1)가 달라 PRF 값은 서로 무관하다
  var regMode = '';

  async function register(o) {
    var s1 = KS.fromB64u(o.s1);
    if (regMode !== 'create') {
      var known = regMode === 'known' ? KS.fromB64u(knownCred()) : null;
      var g = await getPrf(known, s1, null);
      if (!g.prf.first) throw new Error(T('이 패스키는 PRF 를 지원하지 않습니다. 새 패스키를 만드십시오', 'This passkey does not support PRF. Create a new passkey'));
      remember(g.raw);
      return { cred: KS.b64u(g.raw), p1: KS.b64u(g.prf.first) };
    }
    var c = await navigator.credentials.create({ publicKey: {
      rp: { id: location.hostname, name: 'agent-keyring' },
      user: { id: KS.rnd(16), name: 'agent-keyring', displayName: 'agent-keyring' },
      challenge: KS.rnd(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: { prf: { eval: { first: s1 } } } } });
    var ext = c.getClientExtensionResults().prf || {};
    if (!ext.enabled) throw new Error(T('이 폰 · 브라우저는 PRF 를 지원하지 않습니다', 'This phone or browser does not support PRF'));
    var p1 = ext.results && ext.results.first;
    if (!p1) p1 = (await getPrf(c.rawId, s1, null)).prf.first;
    if (!p1) throw new Error(T('PRF 값을 받지 못했습니다', 'No PRF value'));
    remember(c.rawId);
    return { cred: KS.b64u(c.rawId), p1: KS.b64u(p1) };
  }

  // 패스키 ID 는 링크에 없다. 이 페이지가 기억하는 패스키로 승인하고, 없으면(브라우저 데이터를 지움) 이 폰의 패스키 중에서 고른다.
  // 기기는 응답의 패스키 ID 가 등록한 것과 같은지 확인한다
  async function unlock(o) {
    var known = knownCred();
    var g = await getPrf(known ? KS.fromB64u(known) : null, KS.fromB64u(o.s1), await KS.deriveS2(o.rid));
    if (!g.prf.first || !g.prf.second) throw new Error(T('PRF 값을 받지 못했습니다', 'No PRF value'));
    remember(g.raw);
    return { cred: KS.b64u(g.raw), p1: KS.b64u(g.prf.first), p2: KS.b64u(g.prf.second) };
  }

  async function send(url, body) {
    for (var i = 1; i <= 10; i++) {
      try {
        var r = await fetch(url, { method: 'POST', body: body });
        if (r.ok) return;
      } catch (e) { /* 받는 쪽 대기 연결이 끊긴 사이. 다시 보냄 */ }
      show('state', T('기기로 보내는 중 (', 'Sending to the device (') + i + '/10)');
      await new Promise(function (x) { setTimeout(x, 1500); });
    }
    throw new Error(T('기기로 보내지 못했습니다. 기기에서 다시 요청하십시오', 'Could not reach the device. Request again on the device'));
  }

  async function approve(mode) {
    regMode = mode || regMode;
    $('go').disabled = true;
    $('alt').disabled = true;
    try {
      if (req.exp < Math.floor(Date.now() / 1000)) throw new Error(T('요청 시간이 지났습니다', 'The request has expired'));
      var payload = req.op === 'reg' ? await register(req) : await unlock(req);
      show('state', T('기기로 보내는 중', 'Sending to the device'));
      await send(req.relay, await KS.sealResponse(req, payload));
      show('state', T('완료. 이 창을 닫아도 됩니다', 'Done. You can close this page'), 'ok');
      $('alt').hidden = true;
    } catch (e) {
      show('state', String(e && e.message || e), 'err');
      $('go').disabled = false;
      $('alt').disabled = false;
    }
  }

  // 등록 화면의 두 버튼. 기억하는 패스키가 있으면 [그 패스키로 승인] + [새 패스키 만들기],
  // 없으면 [새 패스키 만들기] + [이 폰의 기존 패스키 쓰기](브라우저 데이터를 지운 경우)
  function setupReg() {
    var known = knownCred();
    var main = known ? 'known' : 'create';
    var other = known ? 'create' : 'pick';
    $('go').textContent = known ? T('기존 패스키 지문으로 승인', 'Approve with the existing passkey')
      : T('새 패스키 만들고 지문으로 승인', 'Create a passkey and approve');
    $('alt').textContent = known ? T('새 패스키 만들기', 'Create a new passkey') : T('이 폰의 기존 패스키 쓰기', 'Use an existing passkey on this phone');
    $('alt').hidden = false;
    $('go').onclick = function () { approve(main); };
    $('alt').onclick = function () { approve(other); };
  }

  function init() {
    // 화면 문구의 언어를 알린다(브라우저가 번역을 권하지 않게)
    document.documentElement.lang = KO ? 'ko' : 'en';
    document.title = 'agent-keyring';
    $('title').textContent = T('에이전트 키링 승인', 'Agent keyring approval');
    $('go').textContent = T('지문으로 승인', 'Approve with fingerprint');
    try {
      req = KS.parseRequest(location.hash.slice(1), Math.floor(Date.now() / 1000));
    } catch (e) {
      show('req', T('요청이 없거나 형식이 맞지 않습니다. 키링을 쓰는 기기에서 받은 링크로 여십시오', 'No valid request. Open the link from the keyring device'), 'err');
      $('go').hidden = true;
      return;
    }
    if (!window.PublicKeyCredential) { show('req', T('이 브라우저는 패스키를 지원하지 않습니다', 'This browser does not support passkeys'), 'err'); $('go').hidden = true; return; }
    show('req', describe(req));
    setInterval(function () { if ($('go').disabled === false) show('req', describe(req)); }, 1000);
    if (req.op === 'reg') setupReg(); else $('go').onclick = function () { approve(''); };
  }
  init();
})();
