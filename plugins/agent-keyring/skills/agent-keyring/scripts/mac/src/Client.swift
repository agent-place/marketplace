import Foundation
import CryptoKit

// 클라이언트 명령: open · seal · request · status · lock · quit · unlock · enable.
// 상주 프로그램이 없으면(소켓 없음 · 연결 거부 · 응답 없음) 잠긴 것으로 보고, --no-prompt 가 없으면 암묵 잠금 해제를 한다.
// 잠긴 상주 프로그램(status locked, open · seal 에 locked 응답)이 있으면 --no-prompt 가 없을 때 unlock 요청을 보내
// 상주 프로그램이 직접 Touch ID 로 풀게 한다(최대 75초 기다림). 거부 · 다른 보안 세션 · 응답 없음은 잠김(종료 코드 6).
// 상주 프로그램이 없을 때:
//  1. KS_LOCK 을 읽는다  2. unlock.lock(flock)으로 직렬화한다(다른 클라이언트가 이미 열었으면 창을 띄우지 않음)
//  3. Touch ID 로 마스터 키를 푼다  4. 설정 HMAC 을 확인한다  5. 상주 프로그램을 시작하고 요청을 이어 처리한다
// 잠금 해제에 성공하면 zsh <scripts>/sync.sh --after-unlock 을 분리 실행한다(표준 입출력 /dev/null).

enum ClientError: Error {
    case locked
    case failed(String, Int32)
}

enum Client {
    static let startWait: TimeInterval = 15
    /// 잠긴 상주 프로그램에 보낸 unlock 의 응답 대기(상주 프로그램의 Touch ID 60초 + 여유)
    static let unlockWait = 75

    static var lockedExit: Never { fail(Wrap.lockedMessage, 6) }

    static func finish(_ e: Error) -> Never {
        switch e {
        case ClientError.locked: lockedExit
        case ClientError.failed(let m, let c): fail(m, c)
        default:
            switch Wrap.mapError(e) {
            case .denied: lockedExit
            case .keyLost: fail(Wrap.keyLostMessage, 1)
            case .failed(let m): fail(L("오류: ", "Error: ") + m, 1)
            }
        }
    }

    // MARK: 소켓

    static var tooLargeMessage: String { L("요청이 너무 큽니다 (최대 4MB)", "The request is too large (4 MB at most)") }

    /// 요청 JSON 한 줄을 보내고 응답 한 줄을 받는다. 상주 프로그램이 없거나 응답이 이상하면 nil.
    /// 소켓의 상대가 다른 사용자(uid)의 프로세스면 보내지 않고 종료 코드 1로 끝낸다
    static func roundTrip(_ body: Data, timeout: Int = 10) -> Data? {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        IO.prepare(fd, timeout: timeout)
        guard (IO.withAddr(Agent.sockPath) { connect(fd, $0, $1) } ?? -1) == 0 else { return nil }
        var uid: uid_t = 0, gid: gid_t = 0
        guard getpeereid(fd, &uid, &gid) == 0 else { return nil }
        if uid != getuid() {
            fail(L("다른 사용자의 잠금 소켓이라 쓰지 않습니다: \(Agent.sockPath)",
                   "Refusing a lock socket owned by another user: \(Agent.sockPath)"), 1)
        }
        var d = body; d.append(10)
        guard IO.writeAll(fd, d), let res = IO.readAll(fd, max: 256 * 1024 * 1024), res.last == 10 else { return nil }
        return res.dropLast()
    }

    static func call(_ req: [String: Any], timeout: Int = 10) -> [String: Any]? {
        guard let d = roundTrip(IO.json(req), timeout: timeout),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
        return o
    }

    /// 응답하는 상주 프로그램의 status(ok:true, 잠겨 있어도). 없으면 nil
    static func ping() -> [String: Any]? {
        guard let s = call(["op": "status"]), s["ok"] as? Bool == true else { return nil }
        return s
    }

    /// 잠긴 상주 프로그램의 응답인지(status 의 locked, open · seal 의 locked)
    static func isLocked(_ o: [String: Any]) -> Bool { o["locked"] as? Bool == true }

    // MARK: KS_LOCK

    enum LockRead { case absent, found(LockFile), broken }
    enum LockReadRaw { case absent, found(String, LockFile), broken }

    static func readLock() -> LockRead {
        switch readLockRaw() {
        case .absent: return .absent
        case .found(_, let f): return .found(f)
        case .broken: return .broken
        }
    }

    /// KS_LOCK 원문과 해석한 값. 원문은 폰 경로가 KS_LOCK 을 바꿀 때 예전 값 비교(bw.js lock-phone-save)에 쓴다
    static func readLockRaw() -> LockReadRaw {
        var args = ["find-generic-password", "-s", "keyring/KS_LOCK", "-w"]
        if let kc = ProcessInfo.processInfo.environment["KS_KEYCHAIN"], !kc.isEmpty { args.append(kc) }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/security")
        p.arguments = args
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return .broken }
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        if p.terminationStatus == 44 { return .absent } // errSecItemNotFound
        guard p.terminationStatus == 0,
              let s = String(data: d, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              let f = try? LockFile.decode(Data(s.utf8)) else { return .broken }
        return .found(s, f)
    }

    // MARK: 상주 프로그램 시작

    /// argv 를 새 세션(setsid)으로 분리 실행한다. stdin 에 줄 데이터를 넘기거나 /dev/null, stdout · stderr 는 /dev/null.
    /// 열려 있는 다른 파일 기술자(unlock.lock 등)는 넘기지 않는다
    @discardableResult
    static func spawnDetached(_ argv: [String], stdin input: Data?) -> pid_t? {
        var fds: [Int32] = [-1, -1]
        if input != nil { guard pipe(&fds) == 0 else { return nil } }
        var fa: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&fa)
        defer { posix_spawn_file_actions_destroy(&fa) }
        if input != nil {
            posix_spawn_file_actions_adddup2(&fa, fds[0], 0)
        } else {
            posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0)
        }
        posix_spawn_file_actions_addopen(&fa, 1, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_addopen(&fa, 2, "/dev/null", O_WRONLY, 0)
        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        var none = sigset_t(); sigemptyset(&none)
        var all = sigset_t(); sigfillset(&all)
        posix_spawnattr_setsigmask(&attr, &none)
        posix_spawnattr_setsigdefault(&attr, &all)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF))
        let cargs: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) } + [nil]
        defer { cargs.forEach { free($0) } }
        var pid: pid_t = 0
        let rc = posix_spawn(&pid, argv[0], &fa, &attr, cargs, environ)
        if input != nil { close(fds[0]) }
        guard rc == 0 else { if input != nil { close(fds[1]) }; return nil }
        if let d = input {
            _ = IO.writeAll(fds[1], d)
            close(fds[1])
        }
        return pid
    }

    /// 이미 응답하는 상주 프로그램이 있으면 quit 으로 끝낸 뒤 새로 띄우고, nonce 가 같은 응답을 15초까지 기다린다
    /// exempt: 잠금 제외 항목(HMAC 을 확인한 KS_LOCK 의 값). 상주 프로그램은 이 이름의 봉인 요청에 평문을 그대로 돌려준다
    static func start(mk: SymmetricKey, idleSec: Int, maxSec: Int, exempt: [String]) throws {
        stopRunning()
        Agent.ensureConfDir()
        let nonce = Vault.hex(Data((0..<16).map { _ in UInt8.random(in: 0...255) }))
        let hex = mk.withUnsafeBytes { Vault.hex(Data($0)) }
        let ex = String(data: IO.json(exempt.filter(Vault.exemptNameValid)), encoding: .utf8) ?? "[]"
        let line = Data("{\"mk\":\"\(hex)\",\"idleSec\":\(idleSec),\"maxSec\":\(maxSec),\"nonce\":\"\(nonce)\",\"exempt\":\(ex)}\n".utf8)
        guard let pid = spawnDetached([Proc.selfPath(), "serve"], stdin: line) else {
            throw ClientError.failed(L("잠금 상주 프로그램을 시작하지 못했습니다", "Could not start the lock agent"), 1)
        }
        let until = Date().addingTimeInterval(startWait)
        var exited = false
        while true {
            if let s = ping(), s["nonce"] as? String == nonce { return }
            if exited || Date() >= until { break }
            var st: Int32 = 0
            if waitpid(pid, &st, WNOHANG) == pid { exited = true; continue }
            usleep(50_000)
        }
        throw ClientError.failed(L("잠금 상주 프로그램을 시작하지 못했습니다", "Could not start the lock agent"), 1)
    }

    /// 응답하는 상주 프로그램을 quit 으로 끝내고 프로세스가 사라질 때까지(최대 3초) 기다린다.
    /// quit 을 모르는 3.4.0 상주 프로그램(unknown op)은 lock 으로 끝낸다(3.4.0 의 lock 은 종료)
    static func stopRunning() {
        guard let s = ping() else { return }
        let pid = pid_t((s["pid"] as? Int) ?? 0)
        if call(["op": "quit"])?["error"] as? String == "unknown op" { _ = call(["op": "lock"]) }
        let until = Date().addingTimeInterval(3)
        while Date() < until && (Proc.alive(pid) || ping() != nil) { usleep(20_000) }
    }

    /// scripts/ 폴더(실행 파일 폴더의 윗 단계)
    static func scriptsDir() -> String {
        // 앱 묶음 안(<scripts>/mac/AgentKeyring.app/Contents/MacOS/keyring)이면 묶음의 두 단계 위, 아니면 실행 파일 폴더의 윗 단계
        var dir = (Proc.selfPath() as NSString).deletingLastPathComponent
        let up = { (p: String) in (p as NSString).deletingLastPathComponent }
        if dir.hasSuffix(".app/Contents/MacOS") {
            dir = up(up(up(dir)))
            return up(dir)
        }
        return up(dir)
    }

    /// 잠금 해제 뒤 받기 · 남은 평문 봉인(sync.sh --after-unlock). 결과를 기다리지 않는다
    static func afterUnlock() {
        let sync = scriptsDir() + "/sync.sh"
        guard FileManager.default.fileExists(atPath: sync) else { return }
        spawnDetached(["/bin/zsh", sync, "--after-unlock"], stdin: nil)
    }

    // MARK: 암묵 잠금 해제

    /// 잠긴 상주 프로그램에 unlock 을 보낸다(상주 프로그램이 Touch ID 로 직접 푼다). 풀렸으면 true.
    /// 거부 · 다른 보안 세션 · 응답 없음은 잠김, 변조 · 읽기 실패 · 다른 Mac 설정은 상주 프로그램의 문구로 종료 코드 1
    static func unlockAgent() throws -> Bool {
        guard let r = call(["op": "unlock", "lang": Wrap.korean() ? "ko" : "en"], timeout: unlockWait) else { throw ClientError.locked }
        if r["ok"] as? Bool == true { return true }
        if isLocked(r) { throw ClientError.locked }
        if let m = r["error"] as? String { throw ClientError.failed(m, 1) }
        throw ClientError.locked
    }

    /// 잠긴 상주 프로그램을 끝내고 이 클라이언트로 새로 띄울지. 화면이 있는 세션에서만(SSH 는 어차피 창을 띄울 수 없어 그대로 둔다).
    /// 3.11.0 이전(exe 없음), 실행 파일이 바뀌었거나 사라짐 · 더 새 클라이언트가 요청함(stale), 이 클라이언트보다 낮은 VERSION
    static func outdated(_ s: [String: Any]) -> Bool {
        guard PhoneUnlock.hasGUI() else { return false }
        guard s["exe"] is String else { return true }
        if s["stale"] as? Bool == true { return true }
        guard let theirs = s["version"] as? String, let mine = Agent.version(ofExe: Proc.selfPath()) else { return false }
        return Agent.newer(mine, than: theirs)
    }

    /// 풀린 상주 프로그램이 응답하게 한다. 잠금 해제를 새로 했으면 true.
    /// 잠긴 상주 프로그램이 있으면 prompt 일 때만 그 상주 프로그램에 unlock 을 보내고, 아니면 잠김.
    /// 잠긴 상주 프로그램이 낡았으면(outdated) 끝내고 Touch ID 로 새로 띄운다(창은 한 번)
    @discardableResult
    static func ensureOpen(prompt: Bool) throws -> Bool {
        if let s = ping() {
            if !isLocked(s) { return false }
            guard prompt else { throw ClientError.locked }
            if !outdated(s) { return try unlockAgent() }
        }
        guard prompt else { throw ClientError.locked }
        let lock: LockFile
        switch readLock() {
        case .absent: throw ClientError.failed(L("키링 잠금이 켜져 있지 않습니다", "The keyring lock is not enabled"), 1)
        case .broken: throw ClientError.failed(L("잠금 설정(keyring/KS_LOCK)을 읽지 못했습니다", "Could not read the lock settings (keyring/KS_LOCK)"), 1)
        case .found(let f): lock = f
        }
        Agent.ensureConfDir()
        let lfd = Darwin.open(Wrap.confDir() + "/unlock.lock", O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        guard lfd >= 0 else { throw ClientError.failed(L("unlock.lock 을 열지 못했습니다", "Could not open unlock.lock"), 1) }
        defer { close(lfd) } // 닫으면 flock 도 풀린다
        while flock(lfd, LOCK_EX) != 0 && errno == EINTR {}
        // 기다리는 동안 다른 클라이언트가 열었으면 창을 띄우지 않는다(그사이 잠겼으면 그 상주 프로그램이 푼다)
        if let s = ping() {
            if !isLocked(s) { return false }
            if !outdated(s) { return try unlockAgent() }
            stopRunning()
        }
        let mk = try Wrap.unwrap(lock: lock)
        guard lock.macValid(mk: mk) else {
            throw ClientError.failed(L("잠금 설정이 변조됨", "The lock settings were tampered with"), 1)
        }
        try start(mk: mk, idleSec: lock.settings.idleSec, maxSec: lock.settings.maxSec, exempt: lock.exempt ?? [])
        afterUnlock()
        return true
    }

    /// 요청을 보낸다. 상주 프로그램이 없거나 잠겨 있으면(locked 응답) 잠금 해제 뒤 한 번 더 보낸다
    static func send(_ req: [String: Any], prompt: Bool) throws -> Data {
        let body = IO.json(req)
        // 상주 프로그램은 4MB 를 넘는 요청을 받지 않는다(끊긴 연결을 잠김으로 보지 않게 먼저 거부)
        if body.count >= Agent.maxReq { throw ClientError.failed(tooLargeMessage, 1) }
        if let d = roundTrip(body) {
            // locked 응답은 짧다(값이 든 큰 응답은 해석하지 않는다)
            guard d.count < 256, let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], isLocked(o) else { return d }
        }
        try ensureOpen(prompt: prompt)
        if let d = roundTrip(body) { return d }
        throw ClientError.locked
    }

    static func parse(_ d: Data) throws -> [String: Any] {
        let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        guard let o = o, o["ok"] as? Bool == true else {
            if let o = o, isLocked(o) { throw ClientError.locked }
            if o?["error"] as? String == "too large" { throw ClientError.failed(tooLargeMessage, 1) }
            throw ClientError.failed(L("상주 프로그램이 요청을 거부했습니다", "The lock agent rejected the request"), 1)
        }
        return o
    }

    // MARK: 명령

    /// NAME USER SITE [--no-prompt]
    static func itemArgs(_ a: [String], _ cmd: String) -> (String, String, String, Bool) {
        let prompt = !a.contains("--no-prompt")
        let pos = a.filter { $0 != "--no-prompt" }
        guard pos.count == 3 else { fail(L("사용법: keyring \(cmd) NAME USER SITE [--no-prompt]", "Usage: keyring \(cmd) NAME USER SITE [--no-prompt]"), 2) }
        return (pos[0], pos[1], pos[2], prompt)
    }

    static func refuseTTY() {
        if isatty(STDOUT_FILENO) != 0 {
            fail(L("평문을 터미널에 쓰지 않습니다. 표준 출력을 파이프나 파일로 돌리십시오.",
                   "Refusing to write plaintext to a terminal. Redirect standard output to a pipe or file."), 2)
        }
    }

    static func out(_ s: String) -> Never {
        FileHandle.standardOutput.write(Data(s.utf8))
        exit(0)
    }

    static func cmdOpen(_ a: [String]) -> Never {
        let (name, user, site, prompt) = itemArgs(a, "open")
        refuseTTY()
        guard var v = String(data: readStdin(), encoding: .utf8) else { fail(L("입력이 UTF-8 이 아닙니다", "Input is not UTF-8"), 1) }
        while v.hasSuffix("\n") || v.hasSuffix("\r") { v.removeLast() }
        if !Vault.isSealed(v) { out(v) }
        do {
            let o = try parse(send(["op": "open", "items": [["name": name, "user": user, "site": site, "value": v]]], prompt: prompt))
            if let t = o["tampered"] as? [String], t.contains(name) {
                fail(L("항목이 변조됨: keyring/\(name) (사용자 · 사이트가 바뀜)", "Item tampered: keyring/\(name) (user or site changed)"), 3)
            }
            guard let p = (o["values"] as? [Any])?.first as? String else { throw ClientError.failed("bad response", 1) }
            out(p)
        } catch { finish(error) }
    }

    static func cmdSeal(_ a: [String]) -> Never {
        let (name, user, site, prompt) = itemArgs(a, "seal")
        guard let pw = String(data: readStdin(), encoding: .utf8) else { fail(L("입력이 UTF-8 이 아닙니다", "Input is not UTF-8"), 1) }
        do {
            let o = try parse(send(["op": "seal", "items": [["name": name, "user": user, "site": site, "pw": pw]]], prompt: prompt))
            guard let s = (o["values"] as? [Any])?.first as? String else { throw ClientError.failed("bad response", 1) }
            out(s)
        } catch { finish(error) }
    }

    /// 표준 입력 {op:"open"|"seal", items:[...]} -> 표준 출력 {ok:true, values:[...], tampered?:[...]}
    static func cmdRequest(_ a: [String]) -> Never {
        let prompt = !a.contains("--no-prompt")
        refuseTTY()
        guard let o = try? JSONSerialization.jsonObject(with: readStdin()) as? [String: Any],
              let op = o["op"] as? String, op == "open" || op == "seal",
              let items = o["items"] as? [[String: Any]] else {
            fail(L("요청 형식 오류", "Malformed request"), 1)
        }
        // 봉인된 값이 없는 열기는 상주 프로그램 없이 그대로 돌려준다(평문 · ks1: 섞임)
        if op == "open" && !items.contains(where: { ($0["value"] as? String).map(Vault.isSealed) ?? false }) {
            let values = items.map { $0["value"] ?? NSNull() }
            var d = IO.json(["ok": true, "values": values]); d.append(10)
            FileHandle.standardOutput.write(d)
            exit(0)
        }
        do {
            // KS_BG=1: 잠금 해제 뒤 받기 · 자동 받기 같은 백그라운드 동기화. 상주 프로그램이 마지막 사용 시각을 바꾸지 않는다
            var req: [String: Any] = ["op": op, "items": items]
            if ProcessInfo.processInfo.environment["KS_BG"] == "1" { req["bg"] = true }
            var d = try send(req, prompt: prompt)
            _ = try parse(d)
            d.append(10)
            FileHandle.standardOutput.write(d)
            exit(0)
        } catch { finish(error) }
    }

    /// 창을 띄우지 않는다. 항상 0. 잠긴 상주 프로그램이면 locked 와 그 설정(idleSec · maxSec) · 마지막 잠김 원인
    static func cmdStatus() -> Never {
        var res: [String: Any] = ["state": "off", "unlockedAt": NSNull(), "lastUsed": NSNull(), "idleSec": NSNull(),
                                  "maxSec": NSNull(), "maxAt": NSNull(), "expiresAt": NSNull(), "recent": [Any](), "last": NSNull()]
        let s = ping()
        if let s = s, isLocked(s) {
            res["state"] = "locked"
            res["idleSec"] = s["idleSec"] ?? NSNull()
            res["maxSec"] = s["maxSec"] ?? NSNull()
            if let e = Agent.lastExit() { res["last"] = ["reason": e.reason, "at": e.at] }
        } else if let s = s {
            res["state"] = "open"
            for k in ["unlockedAt", "lastUsed", "idleSec", "maxSec", "maxAt", "expiresAt", "recent"] { res[k] = s[k] ?? NSNull() }
            // 잠금 제외(상주 프로그램이 HMAC 을 확인한 목록). 예전 상주 프로그램이면 없음
            if let e = s["exempt"] as? [String] { res["exempt"] = e }
        } else {
            switch readLock() {
            case .absent: break
            case .found(let f):
                res["state"] = "locked"
                res["idleSec"] = f.settings.idleSec
                res["maxSec"] = min(f.settings.maxSec > 0 ? f.settings.maxSec : Vault.maxSec, Vault.maxSec)
            case .broken:
                res["state"] = "locked"
            }
            if res["state"] as? String == "locked", let e = Agent.lastExit() {
                res["last"] = ["reason": e.reason, "at": e.at]
            }
        }
        var d = IO.json(res); d.append(10)
        FileHandle.standardOutput.write(d)
        exit(0)
    }

    /// 응답하는 상주 프로그램을 잠근다(상주 프로그램은 남음). 없으면 그대로 0
    /// 지금 잠근다. 잠금을 쓰지 않으면(KS_LOCK 없음) 임시 잠금(사용 차단, Hold)을 걸고 한 줄로 알린다
    static func cmdLock() -> Never {
        if ping() != nil { _ = call(["op": "lock"]); exit(0) }
        if case .absent = readLock() {
            do { try Hold.set() } catch { finish(error) }
            print(L("키링을 임시 잠금(사용 차단)했습니다. 값은 암호화하지 않고 키링 명령만 막습니다. 풀려면: lock.sh unlock (Touch ID)",
                    "Put the keyring on hold (temporary lock). Values are not encrypted; only keyring commands are blocked. To release: lock.sh unlock (Touch ID)")
                  + (HoldPhone.load() != nil ? L(" 또는 lock.sh unlock --phone (폰 승인)", " or lock.sh unlock --phone (phone approval)") : ""))
        }
        exit(0)
    }

    /// 응답하는 상주 프로그램을 끝낸다(메뉴 막대 아이콘도 사라짐). 없어도 0
    static func cmdQuit() -> Never {
        stopRunning()
        exit(0)
    }

    static func cmdUnlock() -> Never {
        // 잠금을 쓰지 않으면(상주 프로그램도 없음) 임시 잠금(사용 차단)을 푼다(걸려 있지 않으면 할 일 없음)
        if ping() == nil, case .absent = readLock() {
            if !Hold.active() { exit(0) }
            if Hold.release(prompt: true) != 0 { fail(Hold.heldMessage, 6) }
            print(L("임시 잠금을 풀었습니다", "Released the hold"))
            exit(0)
        }
        do { try ensureOpen(prompt: true); exit(0) } catch { finish(error) }
    }

    /// 입력의 exempt(잠금 제외 이름 배열). 없으면 nil. 배열이 아니거나 규칙(대문자 · 숫자 · _, KS_ 제외)에 맞지 않는 이름이 있으면 종료 코드 1
    static func exemptInput(_ o: [String: Any]) -> [String]? {
        guard let raw = o["exempt"] else { return nil }
        guard let a = raw as? [String], a.count <= 1000, a.allSatisfy(Vault.exemptNameValid) else {
            fail(L("입력 형식 오류: exempt 는 항목 이름 배열(대문자 · 숫자 · _, KS_ 제외)", "Malformed input: exempt must be an array of item names (A-Z, 0-9, _; not KS_)"), 1)
        }
        return a
    }

    /// 표준 입력 {idleSec, maxSec[, kind][, phoneReg][, exempt]} -> 새 KS_LOCK JSON. phoneReg 이면 폰 승인 등록 요청도 시작한다. 키체인에는 쓰지 않는다(bw.js 가 쓴다).
    /// 감싼 뒤 한 번 풀어(Touch ID 창 하나) 같은 마스터 키가 나오는지 확인하고 나서 상주 프로그램을 시작하고 출력한다.
    /// 승인을 받지 못하면 6, 풀린 키가 다르면 1. 어느 쪽이든 아무것도 출력 · 시작하지 않는다(bw.js 는 항목을 봉인하지 않음)
    static func cmdEnable() -> Never {
        guard let o = try? JSONSerialization.jsonObject(with: readStdin()) as? [String: Any],
              let idle = o["idleSec"] as? Int, let maxS = o["maxSec"] as? Int,
              idle >= 0, maxS >= 0, maxS <= Vault.maxSec else {
            fail(L("입력 형식 오류: {idleSec, maxSec}(0 이상, maxSec 는 2592000 이하)",
                   "Malformed input: {idleSec, maxSec} (0 or more, maxSec at most 2592000)"), 1)
        }
        let kind = (o["kind"] as? String) ?? "se"
        let exempt = exemptInput(o)
        do {
            let mk = Vault.newMasterKey()
            var lock: LockFile
            switch kind {
            case "se":
                let (se, pub) = try SEWrap.create()
                lock = LockFile(v: 1, kind: "se", se: se.base64EncodedString(), pub: pub.base64EncodedString(),
                                wrap: try SEWrap.wrap(mk: mk, pub: pub), settings: .init(idleSec: idle, maxSec: maxS), mac: "")
            #if KS_TEST
            case "test":
                lock = LockFile(v: 1, kind: "test", se: nil, pub: nil, wrap: try TestWrap().wrap(mk: mk),
                                settings: .init(idleSec: idle, maxSec: maxS), mac: "")
            #endif
            default:
                fail(L("지원하지 않는 잠금 종류: \(kind)", "Unsupported lock kind: \(kind)"), 1)
            }
            lock.exempt = Vault.normExempt(exempt ?? [])
            lock.mac = lock.computeMac(mk: mk)
            let data = try lock.encode()
            // 잠금 해제가 되는지 먼저 확인한다(되지 않는 잠금으로 항목을 봉인하지 않게)
            let back = try Wrap.unwrap(lock: lock)
            let same = back.withUnsafeBytes { b in mk.withUnsafeBytes { a in Data(a) == Data(b) } }
            guard same, lock.macValid(mk: back) else {
                throw ClientError.failed(L("잠금 키를 확인하지 못했습니다(감싼 키를 풀면 다른 값). 잠금을 켜지 않았습니다",
                                           "Could not verify the lock key (unwrapping gave a different key). The lock was not turned on"), 1)
            }
            try start(mk: mk, idleSec: idle, maxSec: maxS, exempt: lock.exempt ?? [])
            // 잠금 탭 [저장]: 같은 Touch ID 로 폰 승인 등록을 이어서 시작한다(결과 · 링크는 phone.json, 출력은 KS_LOCK 그대로)
            if o["phoneReg"] as? Bool == true, let raw = String(data: data, encoding: .utf8) {
                PhoneUnlock.startRegAfterSave(mk: mk, raw: raw)
            }
            // 잠금을 켜면 임시 잠금(사용 차단)과 임시 잠금용 폰 승인 등록은 필요 없다(같은 Touch ID 로 승인함, 폰 승인은 잠금용으로 다시 등록)
            Hold.clear()
            HoldPhone.remove()
            var d = data; d.append(10)
            FileHandle.standardOutput.write(d)
            exit(0)
        } catch { finish(error) }
    }

    /// 표준 입력 {lock:<KS_LOCK>, idleSec, maxSec[, phoneReg][, exempt]} -> 새 KS_LOCK JSON(같은 감싸기, 새 설정 · 잠금 제외와 HMAC).
    /// Touch ID 로 마스터 키를 풀어 예전 HMAC 을 확인하고, 새 설정으로 상주 프로그램을 다시 시작한 뒤에 출력한다(키체인에는 쓰지 않음).
    /// 받지 못하면 6, 입력 · 설정 변조는 1
    static func cmdSettings() -> Never {
        guard let o = try? JSONSerialization.jsonObject(with: readStdin()) as? [String: Any],
              let lockObj = o["lock"] as? [String: Any],
              let ld = try? JSONSerialization.data(withJSONObject: lockObj),
              let old = try? LockFile.decode(ld),
              let idle = o["idleSec"] as? Int, let maxS = o["maxSec"] as? Int,
              idle >= 0, maxS >= 0, maxS <= Vault.maxSec else {
            fail(L("입력 형식 오류: {lock, idleSec, maxSec}(0 이상, maxSec 는 2592000 이하)",
                   "Malformed input: {lock, idleSec, maxSec} (0 or more, maxSec at most 2592000)"), 1)
        }
        let exempt = exemptInput(o)
        do {
            let mk = try Wrap.unwrap(lock: old)
            guard old.macValid(mk: mk) else {
                throw ClientError.failed(L("잠금 설정이 변조됨", "The lock settings were tampered with"), 1)
            }
            var next = old
            next.settings = .init(idleSec: idle, maxSec: maxS)
            // exempt 를 주지 않으면 지금 목록 그대로
            if let e = exempt { next.exempt = Vault.normExempt(e) }
            next.mac = next.computeMac(mk: mk)
            let data = try next.encode()
            try start(mk: mk, idleSec: idle, maxSec: maxS, exempt: next.exempt ?? [])
            // 폰 승인을 등록하지 않았으면 같은 Touch ID 로 등록을 이어서 시작한다(enable 과 같음)
            if o["phoneReg"] as? Bool == true, next.phone == nil, let raw = String(data: data, encoding: .utf8) {
                PhoneUnlock.startRegAfterSave(mk: mk, raw: raw)
            }
            var d = data; d.append(10)
            FileHandle.standardOutput.write(d)
            exit(0)
        } catch { finish(error) }
    }
}
