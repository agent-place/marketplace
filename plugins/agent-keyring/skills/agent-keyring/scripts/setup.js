// agent-keyring 셋업 창 (macOS). 동기화 방식을 고른다. 비밀 값은 받지 않는다(토큰은 keyring/ 항목 이름으로 고름).
// 2.2.0 부터 셸 연동(셸 시작 때 환경 변수로 올림) 선택이 없다. 비밀 값은 with-keyring.sh 로 명령 하나에만 넣는다
// git 인증: gh(GitHub 로그인, 브라우저 OAuth) · keyring(토큰이 든 keyring/ 항목) · system(이 PC 의 git 설정). 저장 뒤 settings.sh 가 gh 로그인을 진행
// 사용: osascript -l JavaScript setup.js '<현재 설정 JSON>' '<env 항목 이름 탭 구분>' '<자동 감지 JSON>'
//   자동 감지 JSON: {"gdrive": "<구글 드라이브 폴더>", "icloud": "<iCloud Drive 폴더>", "age": true|false}
// 저장을 누르면 새 설정 JSON 을 stdout 에 한 줄로 쓰고 종료 코드 0. 취소하면 출력 없이 종료 코드 1
ObjC.import('Cocoa');
ObjC.import('stdlib');

// 구글 드라이브 · iCloud Drive 는 둘 다 데스크톱 앱이 동기화하는 로컬 폴더라 '폴더 동기화' 하나로 둔다.
// 예전 설정의 gdrive · icloud 는 folder 로 읽는다
const METHODS = [
  ['none', '사용 안 함'],
  ['git', '비공개 git 저장소'],
  ['folder', '폴더 동기화 (구글 드라이브 · iCloud Drive 등)'],
];
const AUTHS = [
  ['gh', 'GitHub 로그인 (gh · 브라우저에서 승인)'],
  ['keyring', 'keyring/ 항목의 토큰'],
  ['system', '이 PC 의 git 설정 그대로'],
];
const NO_CREDENTIAL = '(인증 없음)';

/**
 * 셋업 창을 띄운다
 * @param {string[]} argv 현재 설정 JSON, env 항목 이름(탭 구분), 자동 감지 JSON
 * @return {string} 새 설정 JSON
 */
function run(argv) {
  const config = argv[0] ? JSON.parse(argv[0]) : {};
  const names = (argv[1] || '').split('\t').filter((n) => n && !n.startsWith('KS_'));
  const detected = argv[2] ? JSON.parse(argv[2]) : {};
  const sync = config.sync || {};
  const git = sync.git || {};
  const currentMethod = ['gdrive', 'icloud'].includes(sync.method) ? 'folder' : (sync.method || 'none');
  // 예전 설정(auth 없음): 인증 항목이 있으면 keyring, 저장소만 있으면 system(이전 동작 유지), 처음이면 gh
  const currentAuth = git.auth || (git.credential ? 'keyring' : (git.url ? 'system' : 'gh'));

  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  installEditMenu(app);

  const alert = $.NSAlert.alloc.init;
  alert.messageText = 'agent-keyring 셋업';
  alert.informativeText = '';
  alert.addButtonWithTitle('저장');
  alert.addButtonWithTitle('취소');
  const icon = $.NSWorkspace.sharedWorkspace.iconForFile('/System/Applications/Passwords.app');
  if (icon) {
    alert.icon = icon;
  }

  const labelWidth = 120;
  const inputWidth = 360;
  const rowHeight = 30;

  const method = popup(METHODS.map((m) => m[1]), Math.max(0, METHODS.findIndex((m) => m[0] === currentMethod)));
  const gitUrl = textField(git.url || '', 'https://github.com/<계정>/<저장소>.git');
  const gitBranch = textField(git.branch || 'main', 'main');
  const auth = popup(AUTHS.map((a) => a[1]), Math.max(0, AUTHS.findIndex((a) => a[0] === currentAuth)));
  const credential = filterCombo(names, git.credential || '', '토큰이 든 항목 · 입력하면 keyring/ 항목을 걸러 보여 줌');
  const folderOptions = [detected.gdrive, detected.icloud].filter((p) => p);
  const folder = comboField(folderOptions, folderValue(sync, detected), '동기화 폴더 경로 (목록에서 고르거나 직접 입력)');
  const autoPush = checkbox('저장 · 이름 변경 · 삭제할 때 자동으로 올림', sync.autoPush !== false);

  // show: 그 동기화 방식에서 보일 행인지
  const rows = [
    { label: '동기화 방식', control: method, show: () => true },
    { label: 'git 저장소', control: gitUrl, show: (m) => m === 'git' },
    { label: 'git 브랜치', control: gitBranch, show: (m) => m === 'git' },
    { label: 'git 인증', control: auth, show: (m) => m === 'git' },
    { label: 'git 인증 항목', control: credential.combo, show: (m) => m === 'git' && selectedAuth() === 'keyring' },
    { label: '동기화 폴더', control: folder, show: (m) => m === 'folder' },
    { label: '자동 동기화', control: autoPush, show: (m) => m !== 'none' },
  ];
  const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, labelWidth + inputWidth, rowHeight));
  rows.forEach((r) => {
    r.labelView = $.NSTextField.labelWithString(r.label);
    view.addSubview(r.labelView);
    view.addSubview(r.control);
  });

  const selectedMethod = () => METHODS[method.indexOfSelectedItem][0];
  const selectedAuth = () => AUTHS[auth.indexOfSelectedItem][0];
  const ageWarning = (m) => (m !== 'none' && !detected.age ? 'age 가 설치되어 있지 않음. 저장하면 Homebrew 로 자동 설치' : '');

  // 고른 동기화 방식에 맞는 행만 보이게 하고 창 높이를 다시 맞춘다
  const relayout = () => {
    const m = selectedMethod();
    const visible = rows.filter((r) => r.show(m));
    rows.forEach((r) => {
      const hide = !r.show(m);
      r.labelView.hidden = hide;
      r.control.hidden = hide;
    });
    view.setFrameSize($.NSMakeSize(labelWidth + inputWidth, rowHeight * visible.length));
    visible.forEach((r, i) => {
      const top = rowHeight * (visible.length - 1 - i);
      r.labelView.frame = $.NSMakeRect(0, top + 4, labelWidth - 8, 18);
      r.control.frame = $.NSMakeRect(labelWidth, top, inputWidth, 26);
    });
    alert.informativeText = ageWarning(m);
    alert.accessoryView = view;
    alert.layout;
  };

  ObjC.registerSubclass({
    name: 'KSSetupController',
    methods: {
      'methodChanged:': { types: ['void', ['id']], implementation: () => relayout() },
      // 인증 항목 입력칸에 글자를 넣을 때마다 목록을 걸러 다시 채운다
      'controlTextDidChange:': { types: ['void', ['id']], implementation: () => credential.refilter() },
    },
  });
  const controller = $.KSSetupController.alloc.init;
  method.target = controller;
  method.action = 'methodChanged:';
  auth.target = controller;
  auth.action = 'methodChanged:';
  credential.combo.delegate = controller;

  relayout();
  app.activateIgnoringOtherApps(true);

  // 인증 항목이 목록에 없는 이름이면 알리고 창을 다시 띄운다
  for (;;) {
    if (alert.runModal !== $.NSAlertFirstButtonReturn) {
      $.exit(1);
    }
    const m = selectedMethod();
    const a = selectedAuth();
    const chosenCredential = m === 'git' && a === 'keyring' ? credential.resolve() : (git.credential || '');
    if (chosenCredential === null) {
      alert.informativeText = `git 인증 항목 '${credential.combo.stringValue.js.trim()}' 이(가) 없음. 목록에서 고름`;
      continue;
    }
    if (m === 'git' && a === 'keyring' && !chosenCredential) {
      alert.informativeText = 'git 인증 항목을 고름 (토큰이 든 keyring/ 항목)';
      continue;
    }
    return JSON.stringify({
      version: 1,
      sync: {
        method: m,
        git: {
          url: gitUrl.stringValue.js.trim(),
          branch: gitBranch.stringValue.js.trim() || 'main',
          auth: a,
          credential: chosenCredential,
        },
        folder: folder.stringValue.js.trim() || folderOptions[0] || '',
        autoPush: autoPush.state === $.NSControlStateValueOn,
      },
    });
  }
}

/**
 * 동기화 폴더 처음 값. 저장된 값, 없으면 감지한 구글 드라이브 · iCloud 폴더
 * @param {object} sync 현재 sync 설정
 * @param {object} detected 자동 감지 값
 */
function folderValue(sync, detected) {
  if (sync.folder) {
    return sync.folder;
  }
  if (sync.method === 'icloud') {
    return detected.icloud || '';
  }
  return detected.gdrive || detected.icloud || '';
}

/**
 * 입력하면 목록을 걸러 보여 주는 선택 칸. 대소문자 구분 없이 이름에 입력한 글자가 들어간 항목만 남긴다
 * @param {string[]} names 전체 항목 이름
 * @param {string} value 처음 값
 * @param {string} placeholder 비어 있을 때 보일 안내
 * @return {{combo: object, refilter: Function, resolve: Function}}
 */
function filterCombo(names, value, placeholder) {
  const combo = comboField(names, value, placeholder);
  combo.numberOfVisibleItems = 12;
  const refilter = () => {
    const q = combo.stringValue.js.trim().toLowerCase();
    const hits = q ? names.filter((n) => n.toLowerCase().includes(q)) : names;
    combo.removeAllItems;
    if (hits.length) {
      combo.addItemsWithObjectValues($(hits));
    }
  };
  // 저장할 값. 비었거나 '(인증 없음)' 이면 빈 문자열, 정확히 같은 이름이나 걸러진 항목이 하나뿐이면 그 이름, 아니면 null
  const resolve = () => {
    const v = combo.stringValue.js.trim();
    if (!v || v === NO_CREDENTIAL) {
      return '';
    }
    const exact = names.find((n) => n === v) || names.find((n) => n.toLowerCase() === v.toLowerCase());
    if (exact) {
      return exact;
    }
    const hits = names.filter((n) => n.toLowerCase().includes(v.toLowerCase()));
    return hits.length === 1 ? hits[0] : null;
  };
  return { combo, refilter, resolve };
}

/**
 * 직접 입력도 되는 선택 칸
 * @param {string[]} items 목록 항목
 * @param {string} value 처음 값
 * @param {string} placeholder 비어 있을 때 보일 안내
 */
function comboField(items, value, placeholder) {
  const c = $.NSComboBox.alloc.initWithFrame($.NSMakeRect(0, 0, 10, 10));
  if (items.length) {
    c.addItemsWithObjectValues($(items));
  }
  c.completes = true;
  c.stringValue = value;
  c.placeholderString = placeholder;
  return c;
}

/**
 * 체크박스를 만든다
 * @param {string} title 표시 문구
 * @param {boolean} on 처음 선택 여부
 */
function checkbox(title, on) {
  const b = $.NSButton.checkboxWithTitleTargetAction(title, $(), null);
  b.state = on ? $.NSControlStateValueOn : $.NSControlStateValueOff;
  return b;
}

/**
 * 선택 목록을 만든다
 * @param {string[]} items 항목 문구
 * @param {number} index 처음 선택할 위치
 */
function popup(items, index) {
  const p = $.NSPopUpButton.alloc.initWithFramePullsDown($.NSMakeRect(0, 0, 10, 10), false);
  items.forEach((t) => p.addItemWithTitle(t));
  p.selectItemAtIndex(index);
  return p;
}

/**
 * 입력칸을 만든다
 * @param {string} value 처음 값
 * @param {string} placeholder 비어 있을 때 보일 안내
 */
function textField(value, placeholder) {
  const t = $.NSTextField.alloc.initWithFrame($.NSMakeRect(0, 0, 10, 10));
  t.stringValue = value;
  t.placeholderString = placeholder;
  return t;
}

// ⌘X · ⌘C · ⌘V · ⌘A · ⌘Z 는 메뉴 막대의 편집 메뉴 단축키로 동작한다. osascript 창에는 메뉴 막대가 없어 직접 붙인다
function installEditMenu(app) {
  const mainMenu = $.NSMenu.alloc.init;
  const editItem = $.NSMenuItem.alloc.init;
  const editMenu = $.NSMenu.alloc.initWithTitle('편집');
  [
    ['실행 취소', 'undo:', 'z'],
    ['잘라내기', 'cut:', 'x'],
    ['복사', 'copy:', 'c'],
    ['붙여넣기', 'paste:', 'v'],
    ['모두 선택', 'selectAll:', 'a'],
  ].forEach(([title, action, key]) => {
    editMenu.addItemWithTitleActionKeyEquivalent(title, action, key);
  });
  editItem.submenu = editMenu;
  mainMenu.addItem(editItem);
  app.mainMenu = mainMenu;
}
