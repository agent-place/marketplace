import Foundation
import LocalAuthentication

// 임시 잠금(사용 차단). 잠금(keyring/KS_LOCK)을 쓰지 않을 때 lock.sh lock("키링 잠가줘")으로 건다.
// 값은 암호화하지 않고(키체인 평문 그대로) 키링 명령(pw.zsh · bw.js)이 값을 꺼내지 않게만 막는다. security 로 키체인을 직접 읽는 것은 막지 못한다.
// 표시 파일: <설정 폴더>/hold.json {"at": 건 시각(초)}. 다시 시작해도 남는다.
// 풀기: Touch ID(또는 Apple Watch · 로그인 암호) 승인(lock.sh unlock, 값이 필요한 명령은 hold-release 로 자동 요청). 화면이 없는 세션(SSH)에서는 풀 수 없다.
// 잠금을 켜면(enable) 표시를 지운다(잠금이 대신함).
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
        L("키링이 임시 잠금(사용 차단) 상태입니다. Touch ID 로 승인한 뒤 다시 시도하십시오.",
          "The keyring is on hold (temporary lock). Approve with Touch ID, then try again.")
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

    private static func approve() -> Bool {
        let reason = L("에이전트 키링 임시 잠금 풀기", "Release the agent keyring hold")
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
