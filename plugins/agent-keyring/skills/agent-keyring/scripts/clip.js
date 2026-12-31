// macOS 클립보드 도우미(copy.sh 가 부름). 값은 표준 입력으로만 받고 출력하지 않는다
// 사용: osascript -l JavaScript clip.js set           표준 입력 전부를 클립보드에 넣고 changeCount 를 출력
//       osascript -l JavaScript clip.js clear COUNT   클립보드의 changeCount 가 COUNT 그대로일 때만(그 뒤 다른 것을 복사하지 않았으면) 비운다.
//                                                     비웠으면 cleared, 그대로 두었으면 kept 를 출력
// 넣을 때 이 Mac 에만 두고(NSPasteboardContentsCurrentHostOnly, 유니버설 클립보드로 다른 기기에 넘기지 않음),
// org.nspasteboard.ConcealedType 표시를 붙여 클립보드 기록 앱이 저장하지 않게 한다(이 표시를 따르는 앱만)
// 시험용 환경 변수 KS_TEST_PASTEBOARD: 시스템 클립보드 대신 쓸 이름 있는 pasteboard
ObjC.import('AppKit');

function board() {
  const name = $.NSProcessInfo.processInfo.environment.objectForKey('KS_TEST_PASTEBOARD');
  return name.isNil() ? $.NSPasteboard.generalPasteboard : $.NSPasteboard.pasteboardWithName(name);
}

function run(argv) {
  const pb = board();
  if (argv[0] === 'set') {
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    const text = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
    if (text.isNil()) {
      throw new Error('값을 UTF-8 글자로 읽지 못함');
    }
    // 1 = NSPasteboardContentsCurrentHostOnly. 기존 내용을 지우고 새 내용을 받을 준비
    pb.prepareForNewContentsWithOptions(1);
    if (!pb.setStringForType(text, $.NSPasteboardTypeString)) {
      throw new Error('클립보드에 넣지 못함');
    }
    pb.setStringForType($(''), $('org.nspasteboard.ConcealedType'));
    return String(pb.changeCount);
  }
  if (argv[0] === 'clear' && /^\d+$/.test(argv[1] || '')) {
    if (String(pb.changeCount) !== argv[1]) {
      return 'kept';
    }
    pb.clearContents;
    return 'cleared';
  }
  throw new Error('사용: clip.js set | clear COUNT');
}
