import Foundation
import LocalAuthentication

// 임시 잠금(사용 차단). 잠금(keyring/KS_LOCK)을 쓰지 않을 때 lock.sh lock("키링 잠가줘")으로 건다.
// 값은 암호화하지 않고(키체인 평문 그대로) 키링 명령(pw.zsh · bw.js)이 값을 꺼내지 않게만 막는다. security 로 키체인을 직접 읽는 것은 막지 못한다.
// 표시 파일: <설정 폴더>/hold.json {"at": 건 시각(초)}. 다시 시작해도 남는다.
// 풀기: Touch ID(또는 Apple Watch · 로그인 암호) 승인(lock.sh unlock, 값이 필요한 명령은 hold-release 로 자동 요청).
// 폰 승인을 등록해 두면(임시 잠금용, HoldPhone) 폰 승인으로도 푼다(lock.sh unlock --phone). 화면이 없는 세션(SSH)에서는 폰 승인으로만 풀 수 있다.
// 잠금을 켜면(enable) 표시와 임시 잠금용 폰 승인 등록을 지운다(잠금이 대신함).
// 시험 빌드(KS_TEST)는 창 대신 test-prompts.log 에 한 줄을 쓰고 test-deny · test-nogui 표시 파일을 따른다(TestWrap 과 같음)
enum Hold {
    static var path: String { Wrap.confDir() + "/hold.json" }

    static func active() -> Bool { FileManager.default.fileExists(atPath: path) }

    /// 건 시각(초). 없거나 읽지 못하면 nil
    static func at() -> Int? {
        guard let d = FileManager.default.contents(atPath: path),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
        return (o["at"] as? NSNumber)?.intValue
    }

    /// 표시 파일을 쓴다(이미 있으면 시각을 바꾸지 않음)
    static func set() throws {
        if active() { return }
        Agent.ensureConfDir()
        let d = Data("{\"at\":\(Int(Date().timeIntervalSince1970))}\n".utf8)
        guard FileManager.default.createFile(atPath: path, contents: d, attributes: [.posixPermissions: 0o600]) else {
            throw ClientError.failed(L("임시 잠금 표시 파일을 쓰지 못했습니다", "Could not write the hold file"), 1)
        }
    }

    static func clear() { try? FileManager.default.removeItem(atPath: path) }

    static var heldMessage: String {
        let m = L("키링이 임시 잠금(사용 차단) 상태입니다. Touch ID 로 승인한 뒤 다시 시도하십시오.",
                  "The keyring is on hold (temporary lock). Approve with Touch ID, then try again.")
        guard HoldPhone.load() != nil else { return m }
        return m + "\n" + L("폰 승인으로 풀려면: lock.sh unlock --phone", "To release with phone approval: lock.sh unlock --phone")
    }

    /// 걸려 있으면 승인을 받아 푼다. 0 풀림(또는 걸려 있지 않음), 6 받지 못함(prompt 없음 · 창 없음 · 취소 · 60초 무응답).
    /// 여러 명령이 동시에 부르면 unlock.lock 으로 줄을 세워 창은 하나만 뜨고, 기다린 명령은 다시 확인해 그대로 지나간다
    static func release(prompt: Bool) -> Int32 {
        guard active() else { return 0 }
        guard prompt else { return 6 }
        Agent.ensureConfDir()
        let lfd = Darwin.open(Wrap.confDir() + "/unlock.lock", O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        if lfd >= 0 { flock(lfd, LOCK_EX) }
        defer { if lfd >= 0 { close(lfd) } }
        guard active() else { return 0 }
        guard PhoneUnlock.hasGUI() else { return 6 }
        guard approve() else { return 6 }
        clear()
        return 0
    }

    /// Touch ID(또는 Apple Watch · 로그인 암호) 승인. 60초 안에 받지 못하면 false. 임시 잠금용 폰 승인 등록(phone-add)도 이 승인을 먼저 받는다
    static func approve(reason: String = L("에이전트 키링 임시 잠금 풀기", "Release the agent keyring hold")) -> Bool {
        #if KS_TEST
        let fm = FileManager.default
        let d = Wrap.confDir()
        let line = "prompt \(Int(Date().timeIntervalSince1970)) \(reason)\n"
        if let h = FileHandle(forWritingAtPath: d + "/test-prompts.log") ?? {
            fm.createFile(atPath: d + "/test-prompts.log", contents: nil, attributes: [.posixPermissions: 0o600])
            return FileHandle(forWritingAtPath: d + "/test-prompts.log")
        }() {
            h.seekToEndOfFile(); h.write(Data(line.utf8)); h.closeFile()
        }
        return !(fm.fileExists(atPath: d + "/test-deny") || fm.fileExists(atPath: d + "/test-nogui"))
        #else
        let ctx = LAContext()
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { r, _ in ok = r; sem.signal() }
        if sem.wait(timeout: .now() + 60) == .timedOut { ctx.invalidate(); return false }
        return ok
        #endif
    }

    /// hold-release [--no-prompt]: 값이 필요한 명령(pw.zsh · bw.js)이 부른다. 받지 못하면 heldMessage 와 종료 코드 6
    static func cmdRelease(_ a: [String]) -> Never {
        let rc = release(prompt: !a.contains("--no-prompt"))
        if rc != 0 { fail(heldMessage, rc) }
        exit(0)
    }
}

// 임시 잠금용 폰 승인 등록: <설정 폴더>/phone-hold.json(0600, LockFile.Phone 과 같은 칸 {cred, s1, se, wepk, box, page}).
// 임시 잠금에는 마스터 키가 없다. 등록 때 무작위 32바이트를 Mac 키 조각(Secure Enclave, 사용자 확인 없음) + 폰 패스키 PRF 로 감싸 두고
// (PhoneUnlock.wrap 과 같은 방식), 풀 때 폰 응답의 PRF 값으로 이 값이 열리는지로 "등록한 패스키가 이 Mac 이 만든 이번 요청을 승인했다"를 확인한다.
// 요청마다 새 rid · 일회용 키 · 만료가 있고(응답은 그 키로 암호화, rid · op 를 AAD 로 묶음), 풀 때마다 salt(s1)를 바꿔 새 무작위 값으로 다시 감싸므로
// 지난 응답을 다시 보내거나 다른 요청의 응답을 가져와도 풀리지 않는다.
// 키체인 대신 설정 폴더에 두는 이유: 이 파일을 바꿀 수 있는 사람은 hold.json 도 지울 수 있다(임시 잠금과 같은 보호 수준, 값은 원래 평문).
// 잠금을 쓰면(KS_LOCK) 이 파일은 쓰지 않는다(폰 승인 등록은 KS_LOCK phone 항목). 잠금을 켜면 지운다.
enum HoldPhone {
    static var path: String { Wrap.confDir() + "/phone-hold.json" }

    static func load() -> LockFile.Phone? {
        guard let d = FileManager.default.contents(atPath: path),
              let p = try? JSONDecoder().decode(LockFile.Phone.self, from: d), !p.cred.isEmpty else { return nil }
        return p
    }

    /// 임시 파일에 쓴 뒤 이름을 바꾼다(반쯤 쓴 파일이 남지 않게)
    static func save(_ p: LockFile.Phone) throws {
        Agent.ensureConfDir()
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var d = try e.encode(p); d.append(10)
        let tmp = path + ".tmp"
        guard FileManager.default.createFile(atPath: tmp, contents: d, attributes: [.posixPermissions: 0o600]), rename(tmp, path) == 0 else {
            try? FileManager.default.removeItem(atPath: tmp)
            throw ClientError.failed(L("폰 승인 등록 파일을 쓰지 못했습니다", "Could not write the phone approval registration file"), 1)
        }
    }

    /// 지웠으면 true(없었으면 false)
    @discardableResult
    static func remove() -> Bool {
        guard FileManager.default.fileExists(atPath: path) else { return false }
        try? FileManager.default.removeItem(atPath: path)
        return true
    }
}
