// 저장 입력창. 암호 앱의 새 암호 창처럼 제목 · 사용자 이름 · 암호 · 웹사이트 · 메모를 한 창에서 받는다. 암호 칸 옆 눈 버튼으로 입력한 값을 평문으로 확인할 수 있다.
// 사용: osascript -l JavaScript prompt.js [제목] [사용자 이름] [웹사이트] [메모]
// 저장을 누르면 stdout 에 제목 · 사용자 이름 · 웹사이트 · 메모 · 암호를 한 줄씩 쓰고 종료 코드 0.
// 암호를 마지막 줄에 두어 앞 칸에 무엇이 들어가도 암호 줄 위치가 바뀌지 않게 함. 취소하면 출력 없이 종료 코드 1
// 상단 톱니바퀴 버튼(셋업)을 누르면 제목 · 사용자 이름 · 웹사이트 · 메모만 한 줄씩 쓰고 종료 코드 3. 암호는 쓰지 않는다
// 처음 저장을 누르면 암호 칸의 값을 이 창 안에서만 살펴(inspectSecret) 토큰 종류에 맞게 빈 칸을 채우거나 잘못 넣은 값을 알리고,
// 그런 것이 있으면 창을 다시 보여 준다. 다시 저장을 누르면 그대로 저장한다. 값은 밖으로 내지 않는다
ObjC.import('Cocoa');
ObjC.import('stdlib');

// ── 창 언어 (bw.js 와 같은 규칙) ─────────────────────────────
// 시스템 언어가 한국어가 아니면 창의 글을 영문(i18n/macos.json)으로 보인다. 표준 출력 줄은 그대로 둔다

/** 창 언어. AGENT_KEYRING_LANG(ko | en)이 있으면 그것, 없으면 로케일이 ko 로 시작하거나 비었거나 C · POSIX 면 ko, 그 밖에는 en */
function uiLangOf(override, locale) {
  const o = String(override || '').trim().toLowerCase();
  if (o === 'ko' || o === 'en') {
    return o;
  }
  const l = String(locale || '').trim();
  return !l || /^ko([-_.@]|$)/i.test(l) || /^(c|posix)$/i.test(l) || /^c\./i.test(l) ? 'ko' : 'en';
}

// 창 언어와 영문 목록. tr() 을 처음 부를 때 채운다
let UI_TEXT = null;

/** 창에 보일 글. ko 면 원문, en 이면 목록에서 찾아 바꾼다(없으면 원문). 그 뒤 {0} {1} … 을 인자로 바꾼다 */
function tr(ko, ...args) {
  if (!UI_TEXT) {
    const envOf = (k) => {
      const v = $.NSProcessInfo.processInfo.environment.objectForKey(k);
      return v.isNil() ? '' : v.js;
    };
    const first = $.NSLocale.preferredLanguages.firstObject;
    const lang = uiLangOf(envOf('AGENT_KEYRING_LANG'), first.isNil() ? '' : first.js);
    let cat = {};
    if (lang === 'en') {
      const self = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).find((x) => /(^|\/)prompt\.js$/.test(x)) || '';
      const dir = self.replace(/\/?prompt\.js$/, '') || '.';
      const text = $.NSString.stringWithContentsOfFileEncodingError(`${dir}/i18n/macos.json`, $.NSUTF8StringEncoding, null);
      try {
        cat = text.isNil() ? {} : JSON.parse(text.js);
      } catch (e) {
        cat = {};
      }
    }
    UI_TEXT = { lang, strings: cat.strings || {} };
  }
  let s = String(ko);
  if (UI_TEXT.lang === 'en' && Object.prototype.hasOwnProperty.call(UI_TEXT.strings, s)) {
    s = UI_TEXT.strings[s];
  }
  return s.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}

// 붙여 넣은 토큰의 앞부분으로 종류를 알아낸다. 웹사이트 · 메모(· 사용자 이름)가 비어 있을 때만 채운다
const TOKEN_KINDS = [
// 종류 · 인증 이름은 창 언어로 바꿔 둔다(메모 제안값에 들어감)
  { re: /^github_pat_/, kind: tr('GitHub fine-grained 토큰'), site: 'https://github.com', auth: 'Bearer' },
  { re: /^gh[pousr]_/, kind: tr('GitHub 토큰'), site: 'https://github.com', auth: 'Bearer' },
  { re: /^glpat-/, kind: tr('GitLab 액세스 토큰'), site: 'https://gitlab.com', auth: 'Bearer' },
  { re: /^xox[abp]-/, kind: tr('Slack 토큰'), site: 'https://slack.com', auth: 'Bearer' },
  { re: /^sk-ant-/, kind: tr('Anthropic API 키'), site: 'https://api.anthropic.com', auth: tr('x-api-key 헤더') },
  { re: /^sk-proj-/, kind: tr('OpenAI API 키'), site: 'https://api.openai.com', auth: 'Bearer' },
  { re: /^ATATT/, kind: tr('Atlassian API 토큰'), site: '', auth: tr('Basic, 사용자 이름은 Atlassian 이메일') },
  { re: /^npm_/, kind: tr('npm 액세스 토큰'), site: 'https://registry.npmjs.org', auth: 'Bearer' },
  { re: /^pypi-/, kind: tr('PyPI API 토큰'), site: 'https://upload.pypi.org', auth: tr('사용자 이름 __token__'), user: '__token__' },
  { re: /^eyJ[\w-]*\.[\w-]*\.[\w-]*$/, kind: tr('JWT 토큰'), site: '', auth: 'Bearer' },
];

/**
 * 암호 칸의 값을 살펴 빈 칸에 넣을 제안값과 알릴 점을 돌려준다. 값 자체는 돌려주지 않는다
 * windows/kc.ps1 의 Get-KsSecretHint 와 같은 규칙
 * @return {{user: string, site: string, memo: string, notes: string[], warnings: string[]}}
 */
function inspectSecret(pw, user, site, memo) {
  const r = { user, site, memo, notes: [], warnings: [] };
  if (!pw) {
    return r;
  }
  const k = TOKEN_KINDS.find((t) => t.re.test(pw));
  if (k) {
    const filled = [];
    if (!site && k.site) {
      r.site = k.site;
      filled.push(tr('웹사이트'));
    }
    if (!memo) {
      r.memo = tr('{0}. 인증: {1}', k.kind, k.auth);
      filled.push(tr('메모'));
    }
    if (!user && k.user) {
      r.user = k.user;
      filled.push(tr('사용자 이름'));
    }
    r.notes.push(filled.length ? tr('토큰 종류: {0}. {1} 칸을 채웠음', k.kind, filled.join(tr(' · '))) : tr('토큰 종류: {0}', k.kind));
  }
  if (/^https?:\/\//i.test(pw)) {
    r.warnings.push(tr('암호 칸에 URL 이 들어 있음'));
  }
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(pw)) {
    r.warnings.push(tr('암호 칸에 이메일 주소가 들어 있음'));
  }
  if (pw !== pw.trim()) {
    r.warnings.push(tr('암호 앞뒤에 공백이 있음'));
  }
  if (user && pw === user) {
    r.warnings.push(tr('암호가 사용자 이름과 같음'));
  }
  if (/^(AKIA|ASIA)[A-Z0-9]{16}$/.test(pw)) {
    r.warnings.push(tr('AWS 액세스 키 ID 로 보임. 키 ID 는 사용자 이름 칸, 비밀 액세스 키는 암호 칸에 넣음'));
  }
  if (/-----BEGIN [A-Z0-9 ]+-----/.test(pw)) {
    r.warnings.push(tr('키 · 인증서로 보임. 줄바꿈이 사라졌을 수 있으므로 base64 한 줄로 바꿔 저장'));
  }
  return r;
}

// 암호 칸의 가린 칸 · 평문 칸 · 눈 버튼. 눈 버튼 동작(toggleSecret:)이 쓴다
let KS_PW_PAIR = null;

function run(argv) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  installEditMenu(app);

  // 상단 오른쪽 셋업 버튼. 누르면 창을 닫고 종료 코드 3 으로 알려 save.sh 가 셋업 창을 띄운 뒤 이 창을 다시 연다
  const SETUP_RESPONSE = 1100;
  ObjC.registerSubclass({
    name: 'KSPromptController',
    methods: {
      'openSetup:': { types: ['void', ['id']], implementation: () => app.stopModalWithCode(SETUP_RESPONSE) },
      'toggleSecret:': {
        types: ['void', ['id']],
        implementation: () => {
          const p = KS_PW_PAIR;
          if (!p) {
            return;
          }
          // 보이는 칸의 값을 다른 칸으로 옮기고 바꿔 보인다
          const from = p.shown ? p.plain : p.secure;
          const to = p.shown ? p.secure : p.plain;
          to.stringValue = from.stringValue;
          from.hidden = true;
          to.hidden = false;
          p.shown = !p.shown;
          const img = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(p.shown ? 'eye.slash' : 'eye', tr('암호 보기'));
          if (img && !img.isNil()) {
            p.btn.image = img;
          }
          to.window.makeFirstResponder(to);
        },
      },
    },
  });
  const controller = $.KSPromptController.alloc.init;

  let values = { title: argv[0] || 'keyring/', user: argv[1] || '', pw: '', site: argv[2] || '', memo: argv[3] || '' };
  let info = '';
  let checked = false;
  for (;;) {
    const r = ask(app, controller, SETUP_RESPONSE, values, info);
    if (r.setup) {
      // 암호는 버리고 나머지만 넘김
      const keep = [r.values.title, r.values.user, r.values.site, r.values.memo].join('\n');
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($(keep + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
      $.exit(3);
    }
    if (!r.ok) {
      $.exit(1);
    }
    values = r.values;
    if (!checked) {
      checked = true;
      const x = inspectSecret(values.pw, values.user, values.site, values.memo);
      if (x.notes.length || x.warnings.length) {
        values.user = x.user;
        values.site = x.site;
        values.memo = x.memo;
        info = x.notes.concat(x.warnings, tr('확인한 뒤 다시 저장을 누름')).join('\n');
        continue;
      }
    }
    return [values.title, values.user, values.site, values.memo, values.pw].join('\n');
  }
}

/**
 * 입력창을 한 번 띄운다. 암호 칸에는 values.pw 를 다시 넣어 두어 경고 뒤 다시 입력하지 않게 한다
 * @return {{ok: boolean, setup: boolean, values: Object}}
 */
function ask(app, controller, setupResponse, values, info) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = tr('키링에 저장');
  alert.informativeText = info;
  alert.addButtonWithTitle(tr('저장'));
  alert.addButtonWithTitle(tr('취소'));
  const icon = $.NSWorkspace.sharedWorkspace.iconForFile('/System/Applications/Passwords.app');
  if (icon) {
    alert.icon = icon;
  }

  const fields = [
    { key: 'title', label: tr('제목'), secure: false },
    { key: 'user', label: tr('사용자 이름'), secure: false },
    { key: 'pw', label: tr('암호'), secure: true },
    { key: 'site', label: tr('웹사이트'), secure: false },
    // 메모는 긴 글이 보이게 5줄 높이로 줄을 바꿔 보인다(값은 한 줄. Return 은 저장)
    { key: 'memo', label: tr('메모'), secure: false, lines: 5 },
  ];
  const labelWidth = 90;
  const inputWidth = 300;
  const eyeWidth = 30;
  // 칸 사이 간격
  const gap = 6;
  const header = 28;
  const heightOf = (f) => (f.lines ? f.lines * 16 + 8 : 24);
  // 칸마다 아래쪽 y. 위 칸부터 쌓으므로 아래 칸의 높이를 더해 올라간다
  const tops = fields.map((f, i) => fields.slice(i + 1).reduce((y, g) => y + heightOf(g) + gap, 0));
  const body = tops[0] + heightOf(fields[0]) + gap;
  const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, labelWidth + inputWidth + eyeWidth, body + header));

  const gear = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription('gearshape', tr('셋업'));
  const setupButton = gear && !gear.isNil()
    ? $.NSButton.buttonWithImageTargetAction(gear, controller, 'openSetup:')
    : $.NSButton.buttonWithTitleTargetAction(tr('셋업'), controller, 'openSetup:');
  setupButton.bezelStyle = $.NSBezelStyleRecessed;
  setupButton.toolTip = tr('동기화 설정');
  setupButton.frame = $.NSMakeRect(labelWidth + inputWidth + eyeWidth - 28, body + 2, 28, 24);
  view.addSubview(setupButton);

  const inputs = fields.map((f, i) => {
    const top = tops[i];
    const height = heightOf(f);
    const label = $.NSTextField.labelWithString(f.label);
    label.frame = $.NSMakeRect(0, top + height - 21, labelWidth - 8, 18);
    const frame = $.NSMakeRect(labelWidth, top, inputWidth, height);
    const plain = $.NSTextField.alloc.initWithFrame(frame);
    plain.stringValue = values[f.key];
    if (f.lines) {
      plain.usesSingleLineMode = false;
      plain.cell.wraps = true;
      plain.cell.scrollable = false;
      plain.lineBreakMode = $.NSLineBreakByWordWrapping;
    }
    view.addSubview(label);
    view.addSubview(plain);
    if (!f.secure) {
      return plain;
    }
    // 암호 칸: 가린 칸과 평문 칸을 겹쳐 두고 오른쪽 눈 버튼으로 바꾼다
    const secure = $.NSSecureTextField.alloc.initWithFrame(frame);
    secure.stringValue = values[f.key];
    plain.hidden = true;
    view.addSubview(secure);
    const eye = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription('eye', tr('암호 보기'));
    const btn = eye && !eye.isNil()
      ? $.NSButton.buttonWithImageTargetAction(eye, controller, 'toggleSecret:')
      : $.NSButton.buttonWithTitleTargetAction(tr('보기'), controller, 'toggleSecret:');
    btn.bezelStyle = $.NSBezelStyleRecessed;
    btn.toolTip = tr('암호 보기 / 가리기');
    btn.frame = $.NSMakeRect(labelWidth + inputWidth + 4, top, eyeWidth - 4, 24);
    view.addSubview(btn);
    KS_PW_PAIR = { plain, secure, btn, shown: false };
    return { pair: KS_PW_PAIR };
  });
  // 지금 보이는 입력칸(암호 칸은 가린 칸 또는 평문 칸)
  const current = (x) => (x.pair ? (x.pair.shown ? x.pair.plain : x.pair.secure) : x);
  // Tab 순서. 암호 칸은 가린 칸 · 평문 칸을 모두 넣는다(숨긴 칸은 건너뜀)
  const chain = [];
  inputs.forEach((x) => (x.pair ? chain.push(x.pair.secure, x.pair.plain) : chain.push(x)));
  chain.forEach((input, i) => {
    input.nextKeyView = chain[(i + 1) % chain.length];
  });
  alert.accessoryView = view;
  // 비어 있는 첫 칸에서 시작. 모두 채워져 있으면 암호 칸
  alert.window.initialFirstResponder = inputs.map(current).find((input) => input.stringValue.js.length === 0) || current(inputs[2]);

  app.activateIgnoringOtherApps(true);
  const answer = alert.runModal;
  const out = {};
  fields.forEach((f, i) => {
    // 제목 · 사용자 이름 · 웹사이트 · 메모는 한 줄 값이라 줄바꿈을 공백으로 바꾼다. 암호는 바꾸지 않는다(맨 끝에 두어 save.sh 가 나머지 전부를 암호로 읽음)
    const v = current(inputs[i]).stringValue.js;
    out[f.key] = f.secure ? v : v.replace(/[\r\n]+/g, ' ');
  });
  // runModal 이 JXA 에서 문자열로 올 수 있어 숫자로 바꿔 비교
  return {
    ok: Number(answer) === Number($.NSAlertFirstButtonReturn),
    setup: Number(answer) === setupResponse,
    values: out,
  };
}

// ⌘X · ⌘C · ⌘V · ⌘A · ⌘Z 는 메뉴 막대의 편집 메뉴 단축키로 동작한다.
// osascript 로 띄운 창에는 메뉴 막대가 없어 이 메뉴를 직접 붙이지 않으면 단축키 붙여넣기가 되지 않는다
function installEditMenu(app) {
  const mainMenu = $.NSMenu.alloc.init;
  const editItem = $.NSMenuItem.alloc.init;
  const editMenu = $.NSMenu.alloc.initWithTitle(tr('편집'));
  [
    [tr('실행 취소'), 'undo:', 'z'],
    [tr('잘라내기'), 'cut:', 'x'],
    [tr('복사'), 'copy:', 'c'],
    [tr('붙여넣기'), 'paste:', 'v'],
    [tr('모두 선택'), 'selectAll:', 'a'],
  ].forEach(([title, action, key]) => {
    editMenu.addItemWithTitleActionKeyEquivalent(title, action, key);
  });
  editItem.submenu = editMenu;
  mainMenu.addItem(editItem);
  app.mainMenu = mainMenu;
}
