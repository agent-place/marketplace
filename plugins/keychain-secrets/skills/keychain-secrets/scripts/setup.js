// keychain-secrets 셋업 창 (macOS). 셸 연동과 동기화 방식을 고른다. 비밀 값은 받지 않는다(토큰은 env/ 항목 이름으로 고름).
// 사용: osascript -l JavaScript setup.js '<현재 설정 JSON>' '<env 항목 이름 탭 구분>' '<자동 감지 JSON>'
//   자동 감지 JSON: {"gdrive": "<구글 드라이브 폴더>", "icloud": "<iCloud Drive 폴더>", "age": true|false}
// 저장을 누르면 새 설정 JSON 을 stdout 에 한 줄로 쓰고 종료 코드 0. 취소하면 출력 없이 종료 코드 1
ObjC.import('Cocoa');
ObjC.import('stdlib');

const METHODS = [
  ['none', '사용 안 함'],
  ['git', '비공개 git 저장소'],
  ['gdrive', '구글 드라이브 폴더'],
  ['icloud', 'iCloud Drive 폴더'],
];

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

  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  installEditMenu(app);

  const alert = $.NSAlert.alloc.init;
  alert.messageText = 'keychain-secrets 셋업';
  alert.informativeText = '비밀 값은 여기서 받지 않는다. git 토큰은 미리 저장한 env/ 항목을 고른다.\n'
    + 'age: ' + (detected.age ? '설치됨' : '미설치 (동기화하려면 brew install age)');
  alert.addButtonWithTitle('저장');
  alert.addButtonWithTitle('취소');
  const icon = $.NSWorkspace.sharedWorkspace.iconForFile('/System/Applications/Passwords.app');
  if (icon) {
    alert.icon = icon;
  }

  const labelWidth = 120;
  const inputWidth = 340;
  const rows = [];
  const shell = checkbox('~/.zshrc 에 환경 변수 로드 줄 추가', config.shell === true);
  rows.push(['셸 연동', shell]);
  const method = popup(METHODS.map((m) => m[1]), Math.max(0, METHODS.findIndex((m) => m[0] === (sync.method || 'none'))));
  rows.push(['동기화 방식', method]);
  const gitUrl = textField(git.url || '', 'https://github.com/<계정>/<저장소>.git');
  rows.push(['git 저장소', gitUrl]);
  const gitBranch = textField(git.branch || 'main', 'main');
  rows.push(['git 브랜치', gitBranch]);
  const credentialNames = ['(인증 없음)'].concat(names);
  const credential = popup(credentialNames, Math.max(0, credentialNames.indexOf(git.credential || '')));
  rows.push(['git 인증 항목', credential]);
  const folder = textField(sync.folder || '', detected.gdrive || detected.icloud || '동기화 폴더 경로');
  rows.push(['동기화 폴더', folder]);
  const autoPush = checkbox('저장 · 이름 변경 · 삭제할 때 자동으로 올림', sync.autoPush !== false);
  rows.push(['자동 동기화', autoPush]);

  const rowHeight = 30;
  const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, labelWidth + inputWidth, rowHeight * rows.length));
  rows.forEach(([label, control], i) => {
    const top = rowHeight * (rows.length - 1 - i);
    const l = $.NSTextField.labelWithString(label);
    l.frame = $.NSMakeRect(0, top + 4, labelWidth - 8, 18);
    control.frame = $.NSMakeRect(labelWidth, top, inputWidth, 26);
    view.addSubview(l);
    view.addSubview(control);
  });
  alert.accessoryView = view;

  app.activateIgnoringOtherApps(true);
  if (alert.runModal !== $.NSAlertFirstButtonReturn) {
    $.exit(1);
  }

  const selected = METHODS[method.indexOfSelectedItem][0];
  let folderPath = folder.stringValue.js.trim();
  if (!folderPath && selected === 'gdrive') {
    folderPath = detected.gdrive || '';
  }
  if (!folderPath && selected === 'icloud') {
    folderPath = detected.icloud || '';
  }
  const credentialIndex = credential.indexOfSelectedItem;
  return JSON.stringify({
    version: 1,
    shell: shell.state === $.NSControlStateValueOn,
    sync: {
      method: selected,
      git: {
        url: gitUrl.stringValue.js.trim(),
        branch: gitBranch.stringValue.js.trim() || 'main',
        credential: credentialIndex > 0 ? credentialNames[credentialIndex] : '',
      },
      folder: folderPath,
      autoPush: autoPush.state === $.NSControlStateValueOn,
    },
  });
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
