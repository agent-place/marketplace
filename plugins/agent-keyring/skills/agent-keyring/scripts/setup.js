// agent-keyring 셋업 창 (macOS). 동기화 방식을 고른다. 받는 비밀 값은 git 동기화 토큰 하나뿐이다(입력칸은 가림).
// 2.2.0 부터 셸 연동(셸 시작 때 환경 변수로 올림) 선택이 없다. 비밀 값은 with-keyring.sh 로 명령 하나에만 넣는다
// git 인증: gh(GitHub 로그인, 브라우저 OAuth) · token(토큰 입력. 아무 git 호스트)
//   gh 를 고르면 GitHub 계정 행(로그인 상태 · 로그인 버튼)이 나온다. 로그인 버튼은 gh-login.sh 를 따로 실행해
//   gh 가 없으면 Homebrew 로 자동 설치하고, 터미널 창에서 gh auth login --web 을 진행한다.
//   이 PC 의 gh 로그인은 쓰지 않는다. 창에서 로그인한 계정의 토큰만 키체인 keyring/KS_GH_TOKEN 에 두고 동기화에 쓴다.
//   로그인돼 있으면 버튼이 '다시 로그인'(계정 바꾸기)이 된다
//   토큰은 settings.sh 가 이 PC 의 키체인 keyring/KS_GIT_TOKEN(내부 항목, 동기화 · 환경 변수 대상 아님)에 저장한다
//   예전 설정의 keyring(사용자가 고른 keyring/ 항목) · system(이 PC 의 git 설정)은 토큰을 새로 넣지 않으면 그대로 둔다
// 사용: osascript -l JavaScript setup.js '<현재 설정 JSON>' '<항목 이름 탭 구분(쓰지 않음)>' '<자동 감지 JSON>' '<scripts 폴더>'
//   자동 감지 JSON: {"gdrive": "<구글 드라이브 폴더>", "icloud": "<iCloud Drive 폴더>", "age": true|false,
//                    "tokenSaved": true|false, "tokenUser": "<저장된 토큰의 사용자 이름>"}
// 저장 · 동기화를 누르면 stdout 첫 줄에 새 설정 JSON, 둘째 줄에 새로 입력한 토큰(없으면 빈 줄)을 쓰고 종료 코드 0.
//   동기화를 눌렀으면 JSON 에 "_action": "sync" 가 들어간다(settings.sh 가 지우고, 저장한 뒤 동기화).
//   로그인 버튼을 눌렀으면 "_ghLogin": true (settings.sh 가 로그인 창을 또 열지 않고 확인만 함). 취소하면 출력 없이 종료 코드 1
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
  ['gh', 'GitHub 로그인 (브라우저에서 승인)'],
  ['token', '토큰 입력 (GitHub · GitLab · 사내 git 등)'],
];
// 토큰을 쓸 때 사용자 이름을 비워 두면 쓰는 값. GitHub · GitLab 은 토큰만 맞으면 됨
const DEFAULT_TOKEN_USER = 'oauth2';

/**
 * 셋업 창을 띄운다
 * @param {string[]} argv 현재 설정 JSON, env 항목 이름(탭 구분), 자동 감지 JSON
 * @return {string} 새 설정 JSON
 */
function run(argv) {
  const config = argv[0] ? JSON.parse(argv[0]) : {};
  const detected = argv[2] ? JSON.parse(argv[2]) : {};
  const scriptDir = argv[3] || '';
  const sync = config.sync || {};
  const git = sync.git || {};
  const currentMethod = ['gdrive', 'icloud'].includes(sync.method) ? 'folder' : (sync.method || 'none');
  // 예전 설정(auth 없음): 인증 항목이 있으면 keyring, 저장소만 있으면 system(이전 동작 유지), 처음이면 gh
  const savedAuth = git.auth || (git.credential ? 'keyring' : (git.url ? 'system' : 'gh'));
  // 예전 방식(keyring · system)은 창에서 '토큰 입력' 으로 보이고, 토큰을 새로 넣지 않으면 그대로 둔다
  const legacyAuth = ['keyring', 'system'].includes(savedAuth) ? savedAuth : '';
  const currentAuth = savedAuth === 'gh' ? 'gh' : 'token';

  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  installEditMenu(app);

  const alert = $.NSAlert.alloc.init;
  alert.messageText = 'agent-keyring 셋업';
  alert.informativeText = '';
  // 버튼은 왼쪽부터 동기화 · 저장 · 취소. NSAlert 는 먼저 넣은 버튼을 오른쪽에 두므로 거꾸로 넣고,
  // Return 은 저장 · Esc 는 취소에 붙인다 (첫 버튼에 저절로 붙는 Return 을 옮김)
  alert.addButtonWithTitle('취소');
  alert.addButtonWithTitle('저장');
  alert.addButtonWithTitle('동기화');
  alert.buttons.objectAtIndex(0).keyEquivalent = '\u001b';
  alert.buttons.objectAtIndex(1).keyEquivalent = '\r';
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
  const tokenUser = textField(detected.tokenUser || '', `호스트 사용자 이름 (비우면 ${DEFAULT_TOKEN_USER}. GitHub · GitLab 은 아무 값)`);
  const token = $.NSSecureTextField.alloc.initWithFrame($.NSMakeRect(0, 0, 10, 10));
  token.placeholderString = detected.tokenSaved
    ? '저장됨 · 바꿀 때만 입력'
    : (legacyAuth === 'keyring' ? `지금은 keyring/${git.credential} 사용 · 바꿀 때만 입력` : '저장소 읽기 · 쓰기 권한의 액세스 토큰');
  const folderOptions = [detected.gdrive, detected.icloud].filter((p) => p);
  const folder = comboField(folderOptions, folderValue(sync, detected), '동기화 폴더 경로 (목록에서 고르거나 직접 입력)');
  const autoPush = checkbox('저장 · 이름 변경 · 삭제할 때 자동으로 올림', sync.autoPush !== false);
  // GitHub 로그인 상태와 로그인 버튼
  const ghStatus = $.NSTextField.labelWithString('');
  const ghLogin = $.NSButton.buttonWithTitleTargetAction('로그인', $(), null);
  ghLogin.bezelStyle = $.NSBezelStyleRounded;
  const extraWidth = 96;

  // show: 그 동기화 방식에서 보일 행인지
  const rows = [
    { label: '동기화 방식', control: method, show: () => true },
    { label: 'git 저장소', control: gitUrl, show: (m) => m === 'git' },
    { label: 'git 브랜치', control: gitBranch, show: (m) => m === 'git' },
    { label: 'git 인증', control: auth, show: (m) => m === 'git' },
    { label: '사용자 이름', control: tokenUser, show: (m) => m === 'git' && selectedAuth() === 'token' },
    { label: '토큰', control: token, show: (m) => m === 'git' && selectedAuth() === 'token' },
    { label: 'GitHub 계정', control: ghStatus, extra: ghLogin, show: (m) => m === 'git' && selectedAuth() === 'gh' },
    { label: '동기화 폴더', control: folder, show: (m) => m === 'folder' },
    { label: '자동 동기화', control: autoPush, show: (m) => m !== 'none' },
  ];
  const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, labelWidth + inputWidth, rowHeight));
  rows.forEach((r) => {
    r.labelView = $.NSTextField.labelWithString(r.label);
    view.addSubview(r.labelView);
    view.addSubview(r.control);
    if (r.extra) {
      view.addSubview(r.extra);
    }
  });

  const selectedMethod = () => METHODS[method.indexOfSelectedItem][0];
  const selectedAuth = () => AUTHS[auth.indexOfSelectedItem][0];

  // 고른 동기화 방식에 맞는 행만 보이게 하고 창 높이를 다시 맞춘다
  const relayout = () => {
    const m = selectedMethod();
    const visible = rows.filter((r) => r.show(m));
    rows.forEach((r) => {
      const hide = !r.show(m);
      r.labelView.hidden = hide;
      r.control.hidden = hide;
      if (r.extra) {
        r.extra.hidden = hide;
      }
    });
    view.setFrameSize($.NSMakeSize(labelWidth + inputWidth, rowHeight * visible.length));
    visible.forEach((r, i) => {
      const top = rowHeight * (visible.length - 1 - i);
      r.labelView.frame = $.NSMakeRect(0, top + 4, labelWidth - 8, 18);
      if (r.extra) {
        r.control.frame = $.NSMakeRect(labelWidth, top + 4, inputWidth - extraWidth - 8, 18);
        r.extra.frame = $.NSMakeRect(labelWidth + inputWidth - extraWidth, top - 2, extraWidth, 30);
      } else {
        r.control.frame = $.NSMakeRect(labelWidth, top, inputWidth, 26);
      }
    });
    alert.informativeText = '';
    alert.accessoryView = view;
    alert.layout;
    // GitHub 계정 행이 보이고 저장소 주소가 바뀌었으면 로그인 상태를 다시 확인
    if (m === 'git' && selectedAuth() === 'gh' && gh.checkedUrl !== gitUrl.stringValue.js.trim()) {
      startGh(true);
    }
  };

  // gh-login.sh 를 따로 실행하고 타이머로 끝났는지 봐서 창이 멈추지 않게 한다
  const gh = { task: null, pipe: null, checkedUrl: null, loginStarted: false, loggedIn: false };
  // 로그인할 호스트. 저장소 주소가 비어 있으면 github.com, https 가 아니면 ''
  const ghHost = () => {
    const u = gitUrl.stringValue.js.trim();
    if (!u) {
      return 'github.com';
    }
    const found = u.match(/^https:\/\/([^/@]+@)?([A-Za-z0-9.-]+(:[0-9]+)?)\//);
    return found ? found[2] : '';
  };
  const ghRunning = () => gh.task !== null && gh.task.running;
  const startGh = (checkOnly) => {
    if (ghRunning()) {
      return;
    }
    gh.checkedUrl = gitUrl.stringValue.js.trim();
    const host = ghHost();
    if (!host) {
      ghStatus.stringValue = 'https 저장소 주소에서만 씀';
      ghLogin.enabled = false;
      return;
    }
    if (!scriptDir) {
      ghStatus.stringValue = '';
      return;
    }
    ghLogin.enabled = false;
    ghStatus.stringValue = checkOnly ? '확인 중...' : '로그인 진행 중 (열린 터미널 창에서 승인)';
    if (!checkOnly) {
      gh.loginStarted = true;
    }
    const task = $.NSTask.alloc.init;
    task.launchPath = '/bin/zsh';
    // 이미 로그인돼 있으면 계정을 바꾸는 새 로그인
    const mode = checkOnly ? ['--check'] : (gh.loggedIn ? ['--relogin'] : []);
    task.arguments = $([`${scriptDir}/gh-login.sh`, ...mode, host]);
    gh.pipe = $.NSPipe.pipe;
    task.standardOutput = gh.pipe;
    task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
    task.launch;
    gh.task = task;
  };
  const ghTick = () => {
    if (gh.task === null || gh.task.running) {
      return;
    }
    const data = gh.pipe.fileHandleForReading.readDataToEndOfFile;
    gh.task = null;
    const out = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js.split('\n').filter((l) => l);
    const last = out.filter((l) => l.startsWith('gh=')).pop() || '';
    ghLogin.enabled = true;
    gh.loggedIn = last.startsWith('gh=ok');
    ghLogin.title = gh.loggedIn ? '다시 로그인' : '로그인';
    if (gh.loggedIn) {
      ghStatus.stringValue = `로그인됨 (${last.replace(/^gh=ok user=/, '')})`;
    } else if (last === 'gh=login-needed') {
      ghStatus.stringValue = '로그인 필요';
    } else if (last === 'gh=missing') {
      ghStatus.stringValue = gh.loginStarted ? 'gh 설치 실패' : '로그인 필요';
    } else if (last === 'gh=timeout') {
      ghStatus.stringValue = '시간 안에 로그인하지 못함';
    } else {
      const msg = out.filter((l) => !l.startsWith('gh=')).pop();
      ghStatus.stringValue = msg ? `실패: ${msg}` : '로그인 실패';
    }
  };

  ObjC.registerSubclass({
    name: 'KSSetupController',
    methods: {
      'methodChanged:': { types: ['void', ['id']], implementation: () => relayout() },
      'ghLogin:': { types: ['void', ['id']], implementation: () => startGh(false) },
      'ghTick:': { types: ['void', ['id']], implementation: () => ghTick() },
    },
  });
  const controller = $.KSSetupController.alloc.init;
  method.target = controller;
  method.action = 'methodChanged:';
  auth.target = controller;
  auth.action = 'methodChanged:';
  // 저장소 주소 입력을 마치면(다른 칸으로 옮기면) 로그인 상태를 다시 확인
  gitUrl.cell.sendsActionOnEndEditing = true;
  gitUrl.target = controller;
  gitUrl.action = 'methodChanged:';
  ghLogin.target = controller;
  ghLogin.action = 'ghLogin:';
  // 창이 떠 있는 동안(모달)에도 돌도록 공통 모드에 붙인다
  const timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.5, controller, 'ghTick:', $(), true);
  $.NSRunLoop.currentRunLoop.addTimerForMode(timer, $('kCFRunLoopCommonModes'));
  // 창을 닫을 때 남은 로그인 확인을 멈춤 (이미 연 터미널 창은 사용자가 마치거나 닫음)
  const stopGh = () => {
    timer.invalidate;
    if (ghRunning()) {
      gh.task.terminate;
    }
  };

  relayout();
  app.activateIgnoringOtherApps(true);

  // 입력이 모자라면 알리고 창을 다시 띄운다
  for (;;) {
    const button = alert.runModal;
    if (button !== $.NSAlertSecondButtonReturn && button !== $.NSAlertThirdButtonReturn) {
      stopGh();
      $.exit(1);
    }
    const runSync = button === $.NSAlertThirdButtonReturn;
    const m = selectedMethod();
    let a = selectedAuth();
    let credentialName = '';
    const newToken = token.stringValue.js;
    const user = tokenUser.stringValue.js.trim() || DEFAULT_TOKEN_USER;
    if (runSync && m === 'none') {
      alert.informativeText = '동기화 방식을 고른 뒤 동기화';
      continue;
    }
    if (m === 'git' && a === 'token') {
      if (/[\r\n]/.test(newToken) || /["\\\r\n]/.test(user)) {
        alert.informativeText = '토큰에는 줄바꿈, 사용자 이름에는 " \\ 줄바꿈을 넣을 수 없음';
        continue;
      }
      if (!newToken && !detected.tokenSaved) {
        if (!legacyAuth) {
          alert.informativeText = '토큰을 입력 (저장소 읽기 · 쓰기 권한의 액세스 토큰)';
          continue;
        }
        // 토큰을 넣지 않았고 예전 방식(keyring · system)이면 그대로 둠
        a = legacyAuth;
        credentialName = git.credential || '';
      }
    }
    const chosen = {
      version: 1,
      sync: {
        method: m,
        git: {
          url: gitUrl.stringValue.js.trim(),
          branch: gitBranch.stringValue.js.trim() || 'main',
          auth: a,
          credential: credentialName,
        },
        folder: folder.stringValue.js.trim() || folderOptions[0] || '',
        autoPush: autoPush.state === $.NSControlStateValueOn,
      },
    };
    if (m === 'git' && a === 'token') {
      chosen._tokenUser = user;
    }
    if (runSync) {
      chosen._action = 'sync';
    }
    if (gh.loginStarted) {
      chosen._ghLogin = true;
    }
    stopGh();
    // 둘째 줄: 새로 입력한 토큰(토큰 입력 방식일 때만). settings.sh 가 키체인에 저장하고 출력하지 않는다
    return JSON.stringify(chosen) + '\n' + (m === 'git' && a === 'token' ? newToken : '');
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
