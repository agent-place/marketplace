// agent-keyring 폰 잠금 해제 승인 페이지. 요청은 URL # 뒤에만 있고 서버로 보내지 않는다.
'use strict';
(function () {
  var KO = (navigator.language || '').toLowerCase().indexOf('ko') === 0;
  function T(ko, en) { return KO ? ko : en; }
  function $(id) { return document.getElementById(id); }
  function show(id, text, cls) { var e = $(id); e.textContent = text; if (cls) e.className = cls; }
  // 진행 · 결과 줄. kind: busy(돌아가는 표시) · ok · err · ''(보통)
  function setState(text, kind) { var e = $('state'); e.textContent = text; e.className = 'state' + (kind ? ' ' + kind : ''); }
  // 머리의 자물쇠 표시: ok(열린 자물쇠, 초록) · err(빨강) · ''(기본)
  function mark(kind) { $('mark').className = 'mark' + (kind ? ' ' + kind : ''); }
  var req = null;
  var total = 1; // 페이지를 연 때의 남은 시간(초). 남은 시간 막대의 기준
  var done = false;
  // 이 페이지(이 폰 브라우저)가 마지막으로 쓴 패스키 ID. 비밀 값이 아니다. 두 번째 기기부터 같은 패스키로 등록하는 데 쓴다
  var CRED_KEY = 'agent-keyring.cred';
  function knownCred() { try { return localStorage.getItem(CRED_KEY) || ''; } catch (e) { return ''; } }
  function remember(raw) { try { localStorage.setItem(CRED_KEY, KS.b64u(raw)); } catch (e) { /* 저장 못 해도 등록은 됨 */ } }

  // 잠금 시간 표기. 0 은 사용 안 함
  function dur(sec) {
    if (!sec) return T('사용 안 함', 'off');
    var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), p = [];
    if (d) p.push(d + T('일', 'd'));
    if (h) p.push(h + T('시간', 'h'));
    if (m || !p.length) p.push(Math.max(1, m) + T('분', 'm'));
    return p.join(' ');
  }

  // 설정 변경 요청의 바뀌는 값을 줄마다 보인다(바뀌지 않는 칸은 그대로 표시)
  function showCfg(c) {
    var box = $('cfg');
    box.textContent = '';
    [[T('마지막 사용 후', 'After last use'), c.idleOld, c.idle], [T('최대 유지', 'Max hold'), c.maxOld, c.max]].forEach(function (r) {
      var line = document.createElement('div');
      line.className = r[1] === r[2] ? 'same' : 'changed';
      line.textContent = r[0] + ': ' + (r[1] === r[2] ? dur(r[2]) + T(' (그대로)', ' (unchanged)') : dur(r[1]) + ' → ' + dur(r[2]));
      box.appendChild(line);
    });
    $('cfgRow').hidden = false;
  }

  function secLeft(o) { return Math.max(0, o.exp - Math.floor(Date.now() / 1000)); }
  function fmt(sec) { var m = Math.floor(sec / 60), x = sec % 60; return m + ':' + (x < 10 ? '0' : '') + x; }

  // 요청 정보를 그린다. 요청한 기기를 확인할 수 있게 기기 표시(컴퓨터 이름 · OS · 키 지문)를 따로 보인다
  function render(o) {
    var left = secLeft(o);
    $('dev').textContent = o.name;
    $('left').textContent = fmt(left);
    var warn = left <= 30;
    $('left').className = 'left' + (warn ? ' warn' : '');
    $('fill').className = 'fill' + (warn ? ' warn' : '');
    $('fill').style.width = Math.min(100, left / total * 100) + '%';
    if (left === 0 && !done && $('go').disabled === false) {
      $('go').disabled = true;
      $('alt').disabled = true;
      mark('err');
      setState(T('요청 시간이 지났습니다. 기기에서 다시 요청하십시오', 'The request has expired. Request again on the device'), 'err');
    }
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
      setState(T('기기로 보내는 중 (', 'Sending to the device (') + i + '/10)', 'busy');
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
      setState('', '');
      var payload = req.op === 'reg' ? await register(req) : await unlock(req);
      // 설정 변경은 승인한 값을 응답에 함께 담는다. 기기는 요청 값과 같을 때만 저장한다
      if (req.op === 'cfg') { payload.idle = String(req.cfg.idle); payload.max = String(req.cfg.max); }
      setState(T('기기로 보내는 중', 'Sending to the device'), 'busy');
      await send(req.relay, await KS.sealResponse(req, payload));
      done = true;
      mark('ok');
      $('actions').hidden = true;
      $('info').hidden = true;
      $('title').textContent = req.op === 'reg' ? T('등록했습니다', 'Registered') : req.op === 'cfg' ? T('설정 변경을 승인했습니다', 'Settings change approved') : T('승인했습니다', 'Approved');
      closeLater(60);
    } catch (e) {
      setState(String(e && e.message || e), 'err');
      $('go').disabled = false;
      $('alt').disabled = false;
    }
  }

  // 완료 뒤 sec 초가 지나면 창을 닫는다. 완료 상자를 누르면(Enter · Space 포함) 바로 닫는다.
  // 브라우저가 막으면(스크립트가 연 창이 아니고 앞 기록이 있는 탭 등) 직접 닫도록 안내한다
  function closeLater(sec) {
    var left = sec;
    var st = $('state');
    var t = setInterval(tick, 1000);
    st.tabIndex = 0;
    st.onclick = closeNow;
    st.onkeydown = function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); closeNow(); }
    };
    function tick() {
      if (left > 0) {
        setState(T('완료. 눌러서 닫기 · ' + left + '초 뒤 자동으로 닫힘', 'Done. Tap to close · closes in ' + left + 's'), 'ok tap');
        left--;
        return;
      }
      closeNow();
    }
    function closeNow() {
      clearInterval(t);
      st.onclick = null;
      st.onkeydown = null;
      st.removeAttribute('tabindex');
      window.close();
      setTimeout(function () { setState(T('완료. 이 창을 닫아도 됩니다', 'Done. You can close this page'), 'ok'); }, 500);
    }
    tick();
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
    $('devL').textContent = T('요청한 기기', 'Requesting device');
    $('leftL').textContent = T('남은 시간', 'Expires in');
    $('foot').textContent = T('요청 내용은 링크의 # 뒤에만 있고 서버로 보내지 않습니다', 'The request lives only after # in the link and is never sent to a server');
    function stop(text) { show('req', text, 'msg err'); mark('err'); $('actions').hidden = true; }
    try {
      req = KS.parseRequest(location.hash.slice(1), Math.floor(Date.now() / 1000));
    } catch (e) {
      stop(T('요청이 없거나 형식이 맞지 않습니다. 키링을 쓰는 기기에서 받은 링크로 여십시오', 'No valid request. Open the link from the keyring device'));
      return;
    }
    if (!window.PublicKeyCredential) { stop(T('이 브라우저는 패스키를 지원하지 않습니다', 'This browser does not support passkeys')); return; }
    $('title').textContent = req.op === 'reg' ? T('폰 승인 등록', 'Register phone approval') : req.op === 'cfg' ? T('키링 잠금 설정 변경', 'Change keyring lock settings') : T('키링 잠금 해제', 'Unlock the keyring');
    $('cfgL').textContent = T('바뀌는 설정', 'New settings');
    if (req.op === 'cfg') showCfg(req.cfg);
    total = Math.max(1, secLeft(req));
    $('info').hidden = false;
    render(req);
    var tick = setInterval(function () { if (done) { clearInterval(tick); return; } render(req); }, 1000);
    if (req.op === 'reg') setupReg(); else $('go').onclick = function () { approve(''); };
  }
  init();
})();
