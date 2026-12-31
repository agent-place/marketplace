import Foundation
import AppKit
import CryptoKit

// 잠금 상주 프로그램(keyring serve). 마스터 키(mk)를 메모리에만 두고 유닉스 소켓으로 값 열기 · 봉인을 처리한다.
// 리눅스 linux/lib/agent.js 와 같은 규칙을 따른다.
//  - 프로토콜: 연결마다 JSON 요청 한 줄 -> JSON 응답 한 줄. 바이트를 모아 한 번에 해석한다(다바이트 문자 보존).
//  - 시작 구간(소켓 확인 -> 지움 -> listen)은 agent.lock 폴더로 직렬화한다(10초 지나면 오래된 잠금으로 보고 가져옴).
//  - 소켓은 umask 0177 로 만든 뒤 chmod 0600. 내가 만든 소켓 파일(inode)만 지운다.
//  - 상태는 풀림(mk 보유)과 잠김(mk 를 0 으로 덮음) 두 가지다. 잠겨도 프로세스 · 소켓 · 메뉴 막대 아이콘은 남고, open · seal 은 locked 로 답한다.
//  - 화면 없는 세션(SSH 등)에서 시작한 상주 프로그램은 잠그는 대신 종료한다(exitOnLock). 잠긴 채 남으면 Touch ID 창을 띄울 수 없어
//    Mac 앞의 요청까지 창 없이 locked 가 되기 때문이다. 종료 원인은 잠금 원인과 같게 남긴다.
//  - 잠금: lock 요청 · 메뉴 지금 잠그기 · 잠자기 · 사용자 전환 · 화면 잠금, 유휴 만료, 최대 시간 만료(마지막 잠금 해제 + maxSec, 없으면 30일).
//    잠긴 뒤에는 시간 규칙을 보지 않고 남는다(메뉴 막대 아이콘 유지). 리눅스 상주 프로그램과 다른 점이다(메뉴 막대 없음).
//  - 종료: 신호, quit 요청(메뉴 키링 끝내기 · 잠금 끄기 · 설정 저장의 재시작), 낡은 상주 프로그램의 잠금(아래).
//  - 낡은 상주 프로그램(stale): 실행 파일이 바뀌었거나 사라짐(수동 설치 교체 · 캐시 삭제), 또는 더 새 버전(VERSION)의 다른 설치 경로
//    클라이언트가 요청함. 잠그는 대신 종료해 다음 요청이 새 버전으로 시작하게 한다. 잠긴 낡은 상주 프로그램은 클라이언트가 끝내고 새로 띄운다.
//  - 시간 규칙은 요청 직전과 최대 1분 간격으로 검사한다.
//  - 잠금 해제(unlock 요청 · 메뉴): KS_LOCK 을 다시 읽어 Touch ID 로 푼다(설정도 새로 읽음). Touch ID 를 기다리는 동안 q 를 잡지 않고,
//    동시에 들어온 해제는 진행 중인 해제 하나의 결과를 받는다. 요청자의 보안 세션(asid)이 다르면(SSH 등) 창 없이 locked.
//  - 마지막 잠김 · 종료 원인은 agent-exit.json({reason, at}, 0600)에 남긴다. running 은 실행 중(상주 프로그램이 없는데 이 값이면 강제 종료).

enum Agent {
    static let recentMax = 20
    static let maxReq = 4 * 1024 * 1024
    static let lockStaleSec = 10
    static let lockWaitSec: TimeInterval = 5
    static let exitReasons: Set<String> = ["running", "idle", "max", "lock", "signal", "sleep", "switch", "screen", "quit"]

    static var sockPath: String { Wrap.confDir() + "/agent.sock" }
    static var exitFile: String { Wrap.confDir() + "/agent-exit.json" }
    static var startLock: String { Wrap.confDir() + "/agent.lock" }

    static func now() -> Int { Int(Date().timeIntervalSince1970) }

    static let appSuffix = "/scripts/mac/AgentKeyring.app/Contents/MacOS/keyring"

    /// 실행 파일(<스킬>/scripts/mac/AgentKeyring.app/Contents/MacOS/keyring)이 속한 스킬의 VERSION. 앱 묶음 밖이거나 읽지 못하면 nil
    static func version(ofExe p: String) -> String? {
        guard p.hasSuffix(appSuffix),
              let d = FileManager.default.contents(atPath: String(p.dropLast(appSuffix.count)) + "/VERSION"),
              let v = String(data: d, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty else { return nil }
        return v
    }

    /// 점으로 나눈 숫자 버전 비교(3.10.0 > 3.9.1). a 가 b 보다 새로우면 true
    static func newer(_ a: String, than b: String) -> Bool {
        let x = a.split(separator: ".").map { Int($0) ?? 0 }, y = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(x.count, y.count) {
            let l = i < x.count ? x[i] : 0, r = i < y.count ? y[i] : 0
            if l != r { return l > r }
        }
        return false
    }

    /// 파일의 inode. 없으면 0
    static func inode(_ p: String) -> ino_t {
        var st = stat()
        return stat(p, &st) == 0 ? st.st_ino : 0
    }

    static func ensureConfDir() {
        try? FileManager.default.createDirectory(atPath: Wrap.confDir(), withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
    }

    /// 마지막 종료 원인. 없거나 읽을 수 없으면 nil
    static func lastExit() -> (reason: String, at: Int)? {
        guard let d = FileManager.default.contents(atPath: exitFile),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              let r = o["reason"] as? String, exitReasons.contains(r),
              let at = o["at"] as? Int else { return nil }
        return (r, at)
    }

    /// 종료 원인 기록(임시 파일에 0600 으로 쓴 뒤 이름 바꾸기). 정보 제공용이라 실패는 무시한다
    static func writeExit(_ reason: String) {
        let tmp = exitFile + ".tmp"
        let body = Data("{\"reason\":\"\(reason)\",\"at\":\(now())}".utf8)
        unlink(tmp)
        let fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return }
        let ok = IO.writeAll(fd, body)
        close(fd)
        if ok { rename(tmp, exitFile) } else { unlink(tmp) }
    }
}

/// 소켓 · 파일 기술자 입출력
enum IO {
    /// path 의 sockaddr_un 으로 body 를 부른다. 경로가 sun_path(104바이트)보다 길면 nil
    static func withAddr<T>(_ path: String, _ body: (UnsafePointer<sockaddr>, socklen_t) -> T) -> T? {
        var a = sockaddr_un()
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: a.sun_path) else { return nil }
        a.sun_family = sa_family_t(AF_UNIX)
        a.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &a.sun_path) { $0.copyBytes(from: bytes) }
        return withUnsafePointer(to: &a) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
    }

    static func writeAll(_ fd: Int32, _ d: Data) -> Bool {
        if d.isEmpty { return true }
        return d.withUnsafeBytes { raw -> Bool in
            var off = 0
            while off < raw.count {
                let n = write(fd, raw.baseAddress! + off, raw.count - off)
                if n < 0 { if errno == EINTR { continue }; return false }
                off += n
            }
            return true
        }
    }

    /// 송수신 제한 시간과 SIGPIPE 막기
    static func prepare(_ fd: Int32, timeout: Int) {
        var tv = timeval(tv_sec: timeout, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
    }

    /// 줄바꿈까지 바이트를 모은다(줄바꿈 제외). max 초과 · 끊김 · 시간 초과면 nil(max 초과면 tooLarge = true)
    static func readLine(_ fd: Int32, max: Int, tooLarge: inout Bool) -> Data? {
        var buf = Data()
        var chunk = [UInt8](repeating: 0, count: 65536)
        while true {
            let n = read(fd, &chunk, chunk.count)
            if n < 0 { if errno == EINTR { continue }; return nil }
            if n == 0 { return nil }
            let start = buf.count
            buf.append(chunk, count: n)
            if let i = buf[start...].firstIndex(of: 10) {
                if i - buf.startIndex > max { tooLarge = true; return nil }
                return buf.prefix(upTo: i)
            }
            if buf.count > max { tooLarge = true; return nil }
        }
    }

    /// 끝(EOF)까지 읽는다. 오류 · 시간 초과면 nil
    static func readAll(_ fd: Int32, max: Int) -> Data? {
        var buf = Data()
        var chunk = [UInt8](repeating: 0, count: 65536)
        while true {
            let n = read(fd, &chunk, chunk.count)
            if n < 0 { if errno == EINTR { continue }; return nil }
            if n == 0 { return buf }
            buf.append(chunk, count: n)
            if buf.count > max { return nil }
        }
    }

    static func json(_ o: Any) -> Data {
        (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{}".utf8)
    }
}

/// 프로세스 정보(LOCAL_PEERPID · proc_pidpath)
enum Proc {
    static func path(_ pid: pid_t) -> String? {
        var buf = [CChar](repeating: 0, count: 4096)
        guard proc_pidpath(pid, &buf, UInt32(buf.count)) > 0 else { return nil }
        return String(cString: buf)
    }

    static func bsdInfo(_ pid: pid_t) -> proc_bsdinfo? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
        return info
    }

    /// 살아 있는 프로세스인지(좀비는 끝난 것으로 본다)
    static func alive(_ pid: pid_t) -> Bool {
        guard pid > 0, let i = bsdInfo(pid) else { return false }
        return i.pbi_status != UInt32(SZOMB)
    }

    /// 소켓 상대의 감사 토큰(LOCAL_PEERTOKEN)에서 보안 세션 번호(asid, val.6). 읽지 못하면 nil
    static func peerASID(_ fd: Int32) -> UInt32? {
        var tok = audit_token_t()
        var len = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &tok, &len) == 0,
              len == socklen_t(MemoryLayout<audit_token_t>.size) else { return nil }
        return tok.val.6
    }

    /// 이 프로세스의 보안 세션 번호(task_info TASK_AUDIT_TOKEN 의 val.6). 읽지 못하면 nil
    static func selfASID() -> UInt32? {
        var tok = audit_token_t()
        var count = mach_msg_type_number_t(MemoryLayout<audit_token_t>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &tok) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_AUDIT_TOKEN), $0, &count)
            }
        }
        guard kr == KERN_SUCCESS else { return nil }
        return tok.val.6
    }

    /// 소켓 상대가 이 프로세스와 같은 보안 세션인지. 어느 한쪽이라도 읽지 못하면 다른 세션으로 본다
    static func sameSession(_ fd: Int32) -> Bool {
        #if KS_TEST
        // 시험 빌드 전용: 다른 세션(SSH 등)의 요청을 흉내 낸다
        if FileManager.default.fileExists(atPath: Wrap.confDir() + "/test-other-session") { return false }
        #endif
        guard let p = peerASID(fd), let s = selfASID() else { return false }
        return p == s
    }

    static func peerPid(_ fd: Int32) -> pid_t? {
        var pid: pid_t = 0
        var len = socklen_t(MemoryLayout<pid_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &len) == 0, pid > 0 else { return nil }
        return pid
    }

    /// 요청한 프로세스의 실행 파일 이름. 이 keyring 클라이언트 자신이면 그 부모(pw.zsh 의 zsh, bw.js 의 osascript 등)
    static func peerName(_ fd: Int32, selfPath: String) -> String {
        guard let pid = peerPid(fd), var p = path(pid) else { return "" }
        if p == selfPath, let pp = bsdInfo(pid)?.pbi_ppid, pp > 1, let q = path(pid_t(pp)) { p = q }
        return (p as NSString).lastPathComponent
    }

    /// 이 실행 파일의 실제 경로(심볼릭 링크를 푼 경로). 환경 변수로 바꾸지 않는다
    static func selfPath() -> String {
        var size: UInt32 = 0
        _NSGetExecutablePath(nil, &size)
        var buf = [CChar](repeating: 0, count: Int(size) + 1)
        guard _NSGetExecutablePath(&buf, &size) == 0 else { return CommandLine.arguments[0] }
        var real = [CChar](repeating: 0, count: Int(PATH_MAX))
        guard realpath(buf, &real) != nil else { return String(cString: buf) }
        return String(cString: real)
    }
}

final class AgentServer: NSObject {
    enum UnlockResult { case ok, locked, failed(String) }

    /// 진행 중인 잠금 해제 하나. 기다리는 호출은 group 이 끝나면 result 를 읽는다
    final class UnlockAttempt {
        let group = DispatchGroup()
        var result: UnlockResult = .locked
    }

    let q = DispatchQueue(label: "keyring.state")
    let mk: UnsafeMutableRawBufferPointer
    /// 잠금 해제 때 KS_LOCK 에서 다시 읽는다. q 에서 읽고 바꾼다
    var idleSec: Int
    var maxSec: Int
    /// 잠금 제외 항목(HMAC 을 확인한 KS_LOCK 의 목록). 이 이름의 봉인 요청에는 평문을 그대로 돌려준다. 잠금 해제 때 다시 읽는다(q)
    var exempt: Set<String>
    let nonce: String
    let selfPath = Proc.selfPath()
    let sock = Agent.sockPath
    var unlockedAt = Agent.now()
    var lastUsed = Agent.now()
    /// 잠김(mk 를 0 으로 덮음). q 에서 읽고 바꾼다
    var locked = false
    /// 진행 중인 잠금 해제(q). 잠금이 일어날 때마다 lockSeq 가 늘고, 해제 도중 늘었으면 그 해제는 버린다
    var unlocking: UnlockAttempt?
    var lockSeq = 0
    var recent: [[String: Any]] = []
    var owned: ino_t = 0
    var holdLock = false
    var closing = false
    var listenFd: Int32 = -1
    var timer: DispatchSourceTimer?
    var sources: [DispatchSourceSignal] = []
    var observers: [NSObjectProtocol] = []
    var menuBar: MenuBar?
    /// 화면 없는 세션(SSH 등)에서 시작했으면 잠그는 대신 종료한다. 시작할 때 한 번 정한다
    let exitOnLock = !PhoneUnlock.hasGUI()
    /// 시작할 때의 VERSION 과 실행 파일 inode(낡음 판정)
    let version: String?
    let exeIno: ino_t
    /// 더 새 버전의 클라이언트가 요청함(q). 다음 잠금 때 잠그는 대신 종료한다
    var retire = false

    init(mk bytes: [UInt8], idleSec: Int, maxSec: Int, exempt: [String], nonce: String) {
        mk = UnsafeMutableRawBufferPointer.allocate(byteCount: 32, alignment: 16)
        mlock(mk.baseAddress!, 32)
        mk.copyBytes(from: bytes)
        self.idleSec = idleSec > 0 ? idleSec : 0
        self.maxSec = maxSec > 0 ? maxSec : 0
        self.exempt = Set(exempt.filter(Vault.exemptNameValid))
        self.nonce = nonce
        let me = Proc.selfPath()
        version = Agent.version(ofExe: me)
        exeIno = Agent.inode(me)
    }

    // MARK: 시간 규칙

    /// 마지막 잠금 해제부터 최대 시간 잠금까지의 시간. 최대 시간이 없으면(0) 30일
    func limit() -> Int { min(maxSec > 0 ? maxSec : Vault.maxSec, Vault.maxSec) }

    /// 낡은 상주 프로그램인지(위 머리 설명). q 에서 부른다
    func stale() -> Bool { retire || Agent.inode(selfPath) != exeIno }

    /// 다음 만료 시각. 잠겨 있으면 최대 시간만 본다
    func deadline() -> Int {
        var d = unlockedAt + limit()
        if !locked && idleSec > 0 { d = min(d, lastUsed + idleSec) }
        return d
    }

    /// 다음 잠금까지 남은 초와, 그 잠금이 유휴 잠금인지(최대 시간보다 먼저 오는지). 잠겨 있으면 nil. q 에서 부른다
    func nextLock() -> (left: Int, idle: Bool)? {
        if locked { return nil }
        let maxAt = unlockedAt + limit()
        let idleAt = idleSec > 0 ? lastUsed + idleSec : Int.max
        return (min(maxAt, idleAt) - Agent.now(), idleAt < maxAt)
    }

    /// 메뉴 [계속 쓰기]: 마지막 사용 시각을 지금으로 바꿔 유휴 시간을 다시 센다(최대 시간은 그대로). q 에서 부른다
    func keepAlive() {
        if locked || closing { return }
        lastUsed = Agent.now()
        schedule()
    }

    /// 풀려 있을 때 만료됐으면 원인과 종료 여부(max 가 먼저), 아니면 nil. 잠겨 있으면 nil(잠긴 채 남는다).
    /// 만료는 잠금이다. 화면 없는 세션에서 시작했거나(exitOnLock) 낡은 상주 프로그램이면 종료다
    func expiry() -> (reason: String, exit: Bool)? {
        if locked { return nil }
        let now = Agent.now()
        let exit = exitOnLock || stale()
        if now - unlockedAt > limit() { return ("max", exit) }
        if idleSec > 0 && now - lastUsed > idleSec { return ("idle", exit) }
        return nil
    }

    /// 만료 시각에 맞춰 깨어난다(최대 60초 간격). 잠겨 있으면 타이머를 멈춘다. q 에서 부른다
    func schedule() {
        timer?.cancel()
        timer = nil
        if locked { return }
        let wait = max(0, min(60, deadline() - Agent.now() + 1))
        let t = DispatchSource.makeTimerSource(queue: q)
        t.schedule(deadline: .now() + .seconds(wait), leeway: .milliseconds(200))
        t.setEventHandler { [unowned self] in
            if let e = self.expiry() {
                if e.exit { self.finish(e.reason) } else { self.lockDown(e.reason) }
            } else {
                self.schedule()
            }
        }
        t.resume()
        timer = t
    }

    // MARK: 잠금

    /// mk 를 0 으로 덮고 잠김으로 바꾼다. 프로세스 · 소켓은 남는다. 이미 잠겨 있으면 원인을 덮지 않는다. q 에서 부른다.
    /// exitOnLock 이거나 낡은 상주 프로그램이면 잠그는 대신 그 원인으로 종료한다
    func lockDown(_ reason: String) {
        if closing { return }
        if exitOnLock || stale() { finish(reason) }
        lockSeq += 1
        if !locked {
            memset_s(mk.baseAddress!, 32, 0, 32)
            locked = true
            Agent.writeExit(reason)
            DispatchQueue.main.async { [weak self] in self?.menuBar?.update() }
        }
        schedule()
    }

    // MARK: 잠금 해제

    /// 잠긴 상주 프로그램을 Touch ID 로 푼다. q 밖에서 부른다(Touch ID 를 기다리는 동안 q 를 잡지 않음).
    /// 이미 풀려 있으면 ok(세션과 무관). 잠겨 있고 같은 보안 세션이 아니면 창 없이 locked. 진행 중인 해제가 있으면 새 창 없이 그 결과를 받는다.
    /// korean: 실패 문구의 언어(요청한 클라이언트의 언어). nil 이면 상주 프로그램의 언어. 함께 기다린 호출은 처음 호출의 문구를 받는다
    func unlock(fromSameSession: Bool, korean: Bool? = nil) -> UnlockResult {
        enum Step { case done(UnlockResult), wait(UnlockAttempt), run(UnlockAttempt, Int) }
        let step: Step = q.sync {
            if closing { return .done(.locked) }
            if !locked { return .done(.ok) }
            if !fromSameSession { return .done(.locked) }
            if let a = unlocking { return .wait(a) }
            let a = UnlockAttempt()
            a.group.enter()
            unlocking = a
            return .run(a, lockSeq)
        }
        switch step {
        case .done(let r):
            return r
        case .wait(let a):
            a.group.wait()
            return a.result
        case .run(let a, let seq):
            let r = attemptUnlock(seq: seq, korean: korean ?? Wrap.korean())
            q.sync {
                a.result = r
                unlocking = nil
            }
            a.group.leave()
            if case .ok = r { Client.afterUnlock() }
            return r
        }
    }

    /// KS_LOCK 읽기 -> Touch ID -> 설정 HMAC 확인 -> q 안에서 마스터 키 · 설정 교체.
    /// 문구는 클라이언트(ensureOpen · finish)와 같다. 해제 도중 잠금이 일어났으면(lockSeq) 버리고 locked
    func attemptUnlock(seq: Int, korean k: Bool) -> UnlockResult {
        let lock: LockFile
        switch Client.readLock() {
        case .absent: return .failed(L(korean: k, "키링 잠금이 켜져 있지 않습니다", "The keyring lock is not enabled"))
        case .broken: return .failed(L(korean: k, "잠금 설정(keyring/KS_LOCK)을 읽지 못했습니다", "Could not read the lock settings (keyring/KS_LOCK)"))
        case .found(let f): lock = f
        }
        let key: SymmetricKey
        do {
            key = try Wrap.unwrap(lock: lock)
        } catch {
            switch Wrap.mapError(error) {
            case .denied: return .locked
            case .keyLost: return .failed(Wrap.keyLostMessage(korean: k))
            case .failed(let m): return .failed(L(korean: k, "오류: ", "Error: ") + m)
            }
        }
        guard lock.macValid(mk: key) else { return .failed(L(korean: k, "잠금 설정이 변조됨", "The lock settings were tampered with")) }
        return q.sync {
            if closing || lockSeq != seq { return .locked }
            key.withUnsafeBytes { mk.copyMemory(from: $0) }
            idleSec = max(0, lock.settings.idleSec)
            maxSec = max(0, lock.settings.maxSec)
            exempt = Set((lock.exempt ?? []).filter(Vault.exemptNameValid))
            let now = Agent.now()
            unlockedAt = now
            lastUsed = now
            locked = false
            Agent.writeExit("running")
            schedule()
            DispatchQueue.main.async { [weak self] in self?.menuBar?.update() }
            return .ok
        }
    }

    // MARK: 종료

    /// mk 를 0 으로 덮고, 종료 원인을 남기고, 내가 만든 소켓 파일만 지운다. q 에서 부른다
    func shutdown(_ reason: String?) {
        if closing { return }
        closing = true
        memset_s(mk.baseAddress!, 32, 0, 32)
        if owned != 0 {
            if let r = reason { Agent.writeExit(r) }
            var st = stat()
            if lstat(sock, &st) == 0 && st.st_ino == owned { unlink(sock) }
        }
        if holdLock { rmdir(Agent.startLock); holdLock = false }
        if listenFd >= 0 { close(listenFd); listenFd = -1 }
    }

    /// q 에서 부른다
    func finish(_ reason: String?, code: Int32 = 0) -> Never {
        shutdown(reason)
        exit(code)
    }

    // MARK: 요청 처리 (q 에서)

    func status() -> [String: Any] {
        ["ok": true, "locked": locked, "unlockedAt": unlockedAt, "lastUsed": lastUsed, "idleSec": idleSec, "maxSec": limit(),
         "maxAt": unlockedAt + limit(), "expiresAt": deadline(), "nonce": nonce, "pid": Int(getpid()), "recent": recent,
         "exempt": exempt.sorted(), "exe": selfPath, "version": version ?? NSNull(), "stale": stale()]
    }

    /// 다른 설치 경로의 keyring 클라이언트가 더 새 버전이면 retire 를 켠다(다음 잠금 때 종료). q 밖에서 부른다
    func checkPeer(_ fd: Int32) {
        guard let pid = Proc.peerPid(fd), let p = Proc.path(pid), p != selfPath, p.hasSuffix(Agent.appSuffix),
              let mine = version, let theirs = Agent.version(ofExe: p), Agent.newer(theirs, than: mine) else { return }
        q.async { self.retire = true }
    }

    /// 사용 기록. touch 가 false 면(백그라운드 동기화의 bg 요청) 기록만 남기고 마지막 사용 시각은 그대로 둔다(유휴 잠금을 미루지 않음)
    func note(_ op: String, _ names: [String], proc: String, touch: Bool = true) {
        let at = Agent.now()
        if touch { lastUsed = at }
        for n in names {
            recent.append(["op": op, "name": n, "proc": proc, "at": at])
            if recent.count > Agent.recentMax { recent.removeFirst() }
        }
        schedule()
    }

    /// 응답과 종료 여부
    func handle(_ req: Any?, proc: String) -> ([String: Any], Bool) {
        let bad: [String: Any] = ["ok": false, "error": "bad request"]
        guard let r = req as? [String: Any], let op = r["op"] as? String else { return (bad, false) }
        switch op {
        case "status":
            return (status(), false)
        case "lock":
            // exitOnLock · 낡은 상주 프로그램이면 응답을 쓰기 전에 mk 를 지우고 소켓을 치운 뒤, 응답 뒤 바로 끝낸다
            if exitOnLock || stale() { shutdown("lock"); return (["ok": true], true) }
            lockDown("lock")
            return (["ok": true], false)
        case "quit":
            // 응답을 쓰기 전에 mk 를 지우고 소켓을 치운다(응답 뒤 바로 끝낸다)
            shutdown("quit")
            return (["ok": true], true)
        case "open", "seal":
            if locked { return (["ok": false, "locked": true], false) }
            guard let items = r["items"] as? [Any] else { return (bad, false) }
            let key = SymmetricKey(data: UnsafeRawBufferPointer(mk))
            var values: [Any] = []
            var tampered: [String] = []
            var names: [String] = []
            for x in items {
                guard let it = x as? [String: Any], let name = it["name"] as? String else { return (bad, false) }
                let user = (it["user"] as? String) ?? ""
                let site = (it["site"] as? String) ?? ""
                names.append(name)
                if op == "seal" {
                    guard let pw = it["pw"] as? String else { return (bad, false) }
                    // 잠금 제외 항목은 봉인하지 않고 평문 그대로 돌려준다(ks1: 로 시작하는 평문은 봉인 값과 구분할 수 없어 봉인)
                    if exempt.contains(name) && !Vault.isSealed(pw) { values.append(pw); continue }
                    guard let v = try? Vault.seal(mk: key, name: name, user: user, site: site, pw: pw) else { return (bad, false) }
                    values.append(v)
                } else {
                    guard let v = it["value"] as? String else { return (bad, false) }
                    if !Vault.isSealed(v) { values.append(v); continue }
                    if let p = try? Vault.open(mk: key, name: name, user: user, site: site, value: v) {
                        values.append(p)
                    } else {
                        values.append(NSNull())
                        tampered.append(name)
                    }
                }
            }
            note(op, names, proc: proc, touch: r["bg"] as? Bool != true)
            var res: [String: Any] = ["ok": true, "values": values]
            if !tampered.isEmpty { res["tampered"] = tampered }
            return (res, false)
        default:
            return (["ok": false, "error": "unknown op"], false)
        }
    }

    /// 연결 하나: 요청 한 줄 -> 응답 한 줄
    func onConn(_ fd: Int32) {
        IO.prepare(fd, timeout: 10)
        var tooLarge = false
        guard let line = IO.readLine(fd, max: Agent.maxReq, tooLarge: &tooLarge) else {
            // 너무 큰 요청은 끊지 않고 거부를 답한다(클라이언트가 잠김으로 보지 않게)
            if tooLarge { _ = IO.writeAll(fd, Data("{\"error\":\"too large\",\"ok\":false}\n".utf8)) }
            close(fd)
            return
        }
        let proc = Proc.peerName(fd, selfPath: selfPath)
        checkPeer(fd)
        let req = try? JSONSerialization.jsonObject(with: line)
        #if KS_TEST
        // 시험 빌드 전용: 메뉴 항목 제목. q 를 잡지 않고 메인 스레드에서 읽는다
        if let r = req as? [String: Any], r["op"] as? String == "test-settings" {
            DispatchQueue.main.sync { self.menuBar?.openSettings() }
            _ = IO.writeAll(fd, Data("{\"ok\":true}\n".utf8))
            close(fd)
            return
        }
        // 시험 빌드 전용: 메뉴 [계속 쓰기] 누르기
        if let r = req as? [String: Any], r["op"] as? String == "test-keep" {
            DispatchQueue.main.sync { self.menuBar?.keepUsing() }
            _ = IO.writeAll(fd, Data("{\"ok\":true}\n".utf8))
            close(fd)
            return
        }
        if let r = req as? [String: Any], r["op"] as? String == "test-menu" {
            let titles: [String] = DispatchQueue.main.sync { self.menuBar?.update(); return self.menuBar?.titles() ?? [] }
            let icon: String = DispatchQueue.main.sync { self.menuBar?.iconName ?? "" }
            let warn: String = DispatchQueue.main.sync { self.menuBar?.warnMode ?? "" }
            let tip: String = DispatchQueue.main.sync { self.menuBar?.item.button?.toolTip ?? "" }
            var d = IO.json(["ok": true, "titles": titles, "icon": icon, "warn": warn, "tip": tip]); d.append(10)
            _ = IO.writeAll(fd, d)
            close(fd)
            return
        }
        #endif
        // 잠금 해제는 Touch ID 를 기다리므로 q 밖에서 처리한다(응답은 최대 60초 뒤. 그동안 다른 요청은 계속 답함).
        // 선택 필드 lang(ko · en): 실패 문구를 요청한 클라이언트의 언어로 쓴다
        if let r = req as? [String: Any], r["op"] as? String == "unlock" {
            let gone: Bool? = q.sync {
                if closing { return nil }
                if let e = expiry() {
                    if e.exit { shutdown(e.reason); return true }
                    lockDown(e.reason)
                }
                return false
            }
            guard gone == false else { close(fd); if gone == true { exit(0) }; return }
            let res: [String: Any]
            let korean = (r["lang"] as? String).map { $0 == "ko" }
            switch unlock(fromSameSession: Proc.sameSession(fd), korean: korean) {
            case .ok: res = ["ok": true]
            case .locked: res = ["ok": false, "locked": true]
            case .failed(let m): res = ["ok": false, "error": m]
            }
            var d = IO.json(res); d.append(10)
            _ = IO.writeAll(fd, d)
            close(fd)
            return
        }
        // 만료로 끝나야 하면 답하지 않고 정리한다(클라이언트는 연결 끊김으로 잠김 판정).
        // 만료로 잠가야 하면 잠근 뒤 요청을 잠긴 상태로 처리한다
        let out: (Data, Bool)? = q.sync {
            if closing { return nil }
            if let e = expiry() {
                if e.exit { shutdown(e.reason); return (Data(), true) }
                lockDown(e.reason)
            }
            let (res, quit) = handle(req, proc: proc)
            var d = IO.json(res); d.append(10)
            return (d, quit)
        }
        guard let (data, quit) = out else { close(fd); return }
        if !data.isEmpty { _ = IO.writeAll(fd, data) }
        close(fd)
        if quit { exit(0) }
    }

    // MARK: 시작

    /// 시작 구간 잠금(agent.lock 폴더). 오래된 잠금은 가져온다
    func takeLock() -> Bool {
        let until = Date().addingTimeInterval(Agent.lockWaitSec)
        while true {
            if mkdir(Agent.startLock, 0o700) == 0 { holdLock = true; return true }
            if errno != EEXIST { return false }
            var st = stat()
            if stat(Agent.startLock, &st) == 0 && Agent.now() - Int(st.st_mtimespec.tv_sec) > Agent.lockStaleSec {
                rmdir(Agent.startLock)
                continue
            }
            if Date() > until { return false }
            usleep(20_000)
        }
    }

    /// 소켓 파일이 이미 있으면 응답 여부를 본다. 응답하면 다른 상주 프로그램이 있으므로 false, 죽은 파일이면 지운다
    func claimSocket() -> Bool {
        var st = stat()
        guard lstat(sock, &st) == 0 else { return true }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        let rc = IO.withAddr(sock) { Darwin.connect(fd, $0, $1) } ?? -1
        if rc == 0 { return false }
        unlink(sock)
        return true
    }

    func listenSocket() -> Bool {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        let old = umask(0o177)
        let rc = IO.withAddr(sock) { Darwin.bind(fd, $0, $1) } ?? -1
        umask(old)
        guard rc == 0 else { close(fd); return false }
        chmod(sock, 0o600)
        var st = stat()
        guard lstat(sock, &st) == 0 else { close(fd); return false }
        owned = st.st_ino
        guard Darwin.listen(fd, 64) == 0 else { close(fd); return false }
        listenFd = fd
        return true
    }

    func acceptLoop() {
        let lfd = listenFd
        while true {
            let c = Darwin.accept(lfd, nil, nil)
            if c < 0 {
                if errno == EINTR || errno == ECONNABORTED { continue }
                return
            }
            _ = fcntl(c, F_SETFD, FD_CLOEXEC)
            DispatchQueue.global().async { self.onConn(c) }
        }
    }

    @objc func screenLocked(_ n: Notification) { q.async { self.lockDown("screen") } }

    func watchEvents() {
        let ws = NSWorkspace.shared.notificationCenter
        // 잠자기는 알림 처리기가 돌아오기 전에 mk 를 지우도록 q.sync
        observers.append(ws.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: nil) { [unowned self] _ in
            self.q.sync { self.lockDown("sleep") }
        })
        observers.append(ws.addObserver(forName: NSWorkspace.sessionDidResignActiveNotification, object: nil, queue: nil) { [unowned self] _ in
            self.q.async { self.lockDown("switch") }
        })
        // AppKit 앱은 비활성일 때 분산 알림을 미루므로 즉시 받도록 등록한다
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(screenLocked(_:)),
                                                            name: NSNotification.Name("com.apple.screenIsLocked"),
                                                            object: nil, suspensionBehavior: .deliverImmediately)
        for sig in [SIGTERM, SIGHUP, SIGINT] {
            signal(sig, SIG_IGN)
            let s = DispatchSource.makeSignalSource(signal: sig, queue: q)
            s.setEventHandler { [unowned self] in self.finish("signal") }
            s.resume()
            sources.append(s)
        }
    }

    /// 시작 구간을 거쳐 소켓을 열고 AppKit 실행 루프에 들어간다(돌아오지 않음)
    func run() -> Never {
        Agent.ensureConfDir()
        guard takeLock() else { exit(1) }
        // 소유 전 실패는 원인을 남기지 않는다(다른 상주 프로그램의 기록을 덮지 않게)
        guard claimSocket(), listenSocket() else { shutdown(nil); exit(1) }
        Agent.writeExit("running")
        rmdir(Agent.startLock)
        holdLock = false
        watchEvents()
        q.sync { schedule() }
        let t = Thread { self.acceptLoop() }
        t.start()
        // 메뉴 막대 아이콘 풍선을 0.1초 만에 띄운다(macOS 기본은 약 1초). 이 앱에만 적용, 사용자가 defaults 로 정한 값이 있으면 그 값을 따른다.
        UserDefaults.standard.register(defaults: ["NSInitialToolTipDelay": 100])
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        menuBar = MenuBar(server: self)
        app.run()
        exit(0)
    }

    /// serve: 표준 입력 {mk:hex, idleSec, maxSec, nonce[, exempt]}
    static func serve() -> Never {
        var lim = rlimit(rlim_cur: 0, rlim_max: 0)
        setrlimit(RLIMIT_CORE, &lim)
        signal(SIGPIPE, SIG_IGN)
        chdir("/")
        var input = readStdin()
        let line = input.split(separator: 10, maxSplits: 1, omittingEmptySubsequences: false).first ?? Data()
        guard let o = try? JSONSerialization.jsonObject(with: Data(line)) as? [String: Any],
              let h = o["mk"] as? String, h.count == 64,
              h.allSatisfy({ "0123456789abcdef".contains($0) }),
              let mk = Vault.fromHex(h), mk.count == 32 else { exit(2) }
        let idle = (o["idleSec"] as? Int) ?? 0
        let maxS = (o["maxSec"] as? Int) ?? 0
        let nonce = (o["nonce"] as? String) ?? ""
        let ex = (o["exempt"] as? [String]) ?? []
        var bytes = [UInt8](mk)
        let s = AgentServer(mk: bytes, idleSec: idle, maxSec: maxS, exempt: ex, nonce: nonce)
        for i in bytes.indices { bytes[i] = 0 }
        input.resetBytes(in: 0..<input.count)
        s.run()
    }
}
