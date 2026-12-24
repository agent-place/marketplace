import Foundation
import CryptoKit
import LocalAuthentication

/// 응답 언어에 맞는 문구(한국어 원문, 영문)
func L(_ ko: String, _ en: String) -> String { Wrap.korean() ? ko : en }
/// 정해진 언어의 문구(상주 프로그램이 요청한 클라이언트의 언어로 답할 때)
func L(korean k: Bool, _ ko: String, _ en: String) -> String { k ? ko : en }

/// 마스터 키 감싸기. se 는 Secure Enclave(Touch ID), test 는 시험 빌드 전용.
enum UnlockError: Error {
    case denied          // 취소 · 시간 초과 · 화면 없음 -> 종료 코드 6
    case keyLost         // 이 Mac 에서 잠금 키를 쓸 수 없음(다른 Mac 에서 옮겨 온 설정) -> 종료 코드 1, keyLostMessage
    case failed(String)  // 그 밖의 오류 -> 종료 코드 1
}

typealias Wrapped = LockFile.Wrap

protocol KeyWrap {
    func wrap(mk: SymmetricKey) throws -> Wrapped
    func unwrap(_ w: Wrapped, reason: String, timeout: TimeInterval) throws -> SymmetricKey
}

enum Wrap {
    /// 잠금 해제를 받지 못했을 때(종료 코드 6)의 표준 오류 문구. 응답 언어를 따른다. 폰 승인을 등록했으면 폰으로 여는 명령 줄을 더한다(Mac 앞에 없을 때)
    static var lockedMessage: String {
        let m = L("키링이 잠겨 있습니다. Touch ID 로 잠금 해제를 승인한 뒤 다시 시도하십시오.",
                  "The keyring is locked. Approve the unlock with Touch ID, then try again.")
        guard case .found(_, let f) = Client.readLockRaw(), f.phone != nil else { return m }
        return m + "\n" + L("폰 승인으로 열려면: lock.sh unlock --phone", "To unlock with phone approval: lock.sh unlock --phone")
    }
    /// 잠금 키를 쓸 수 없을 때(종료 코드 1)의 표준 오류 문구. 셋업 창 잠금 탭의 안내(lockKeyLost)와 같은 뜻
    static var keyLostMessage: String { keyLostMessage(korean: korean()) }
    static func keyLostMessage(korean k: Bool) -> String {
        L(korean: k, "이 Mac 에서 잠금 키를 쓸 수 없습니다(다른 Mac 에서 옮겨 온 설정). 셋업 창 잠금 탭의 [키링 초기화] 로 다시 설정하십시오.",
          "The lock key cannot be used on this Mac (settings moved from another Mac). Set it up again with [Reset keyring] on the Lock tab of the setup window.")
    }
    static let kekInfo = Data("agent-keyring/lock-kek-se".utf8)

    /// 설정 폴더: KS_CONF_DIR, 없으면 ${XDG_CONFIG_HOME:-$HOME/.config}/agent-keyring
    static func confDir() -> String {
        let env = ProcessInfo.processInfo.environment
        if let d = env["KS_CONF_DIR"], !d.isEmpty { return d }
        if let x = env["XDG_CONFIG_HOME"], !x.isEmpty { return x + "/agent-keyring" }
        return (env["HOME"] ?? NSHomeDirectory()) + "/.config/agent-keyring"
    }

    /// 응답 언어가 한국어인지. AGENT_KEYRING_LANG, 없으면 OS 언어(ko 로 시작하면 한국어, 그 밖은 영문)
    static func korean() -> Bool {
        let env = ProcessInfo.processInfo.environment
        let lang = (env["AGENT_KEYRING_LANG"].flatMap { $0.isEmpty ? nil : $0 }) ?? Locale.preferredLanguages.first ?? "en"
        return lang.lowercased().hasPrefix("ko")
    }

    /// Touch ID 창 사유. 응답 언어를 따른다
    static func defaultReason() -> String { L("에이전트 키링 잠금 해제", "Unlock agent keyring") }

    /// 키체인 KS_LOCK 에서 읽은 LockFile 로 감싼 마스터 키를 푼다(unlock · 암묵 잠금 해제 · enable 의 확인 · settings 가 부른다).
    /// se 는 먼저 창 없이 키를 구성해 보고, 이 Mac 에서 쓸 수 없는 키(다른 Mac 에서 옮겨 온 설정)면 Touch ID 창 없이 keyLost.
    /// 배포 빌드는 kind "test" 를 거부한다.
    static func unwrap(lock: LockFile, reason: String = defaultReason(), timeout: TimeInterval = 60) throws -> SymmetricKey {
        let w: KeyWrap
        switch lock.kind {
        case "se":
            guard let se = lock.se.flatMap({ Data(base64Encoded: $0) }) else { throw UnlockError.failed("se 키 조각 오류") }
            try SEWrap.ensureUsable(se)
            w = SEWrap(se: se)
        #if KS_TEST
        case "test":
            w = TestWrap()
        #endif
        default:
            throw UnlockError.failed("지원하지 않는 잠금 종류: \(lock.kind)")
        }
        return try w.unwrap(lock.wrap, reason: reason, timeout: timeout)
    }

    /// LAError · OSStatus 를 UnlockError 로
    static func mapError(_ e: Error) -> UnlockError {
        if let u = e as? UnlockError { return u }
        let ns = e as NSError
        if ns.domain == LAError.errorDomain {
            switch LAError.Code(rawValue: ns.code) {
            case .userCancel?, .appCancel?, .systemCancel?, .notInteractive?: return .denied
            default: break
            }
        }
        // errSecUserCanceled -128, errSecInteractionNotAllowed -25308
        var status: Int? = ns.domain == NSOSStatusErrorDomain ? ns.code : nil
        if case CryptoKitError.underlyingCoreCryptoError(let code) = e { status = Int(code) }
        if let s = status, s == -128 || s == -25308 { return .denied }
        return .failed("\(e)")
    }

    /// work 를 다른 스레드에서 돌리고 timeout 초가 지나면 onTimeout 뒤 denied
    static func run<T>(timeout: TimeInterval, onTimeout: @escaping () -> Void, _ work: @escaping () throws -> T) throws -> T {
        let sem = DispatchSemaphore(value: 0)
        var result: Result<T, Error>?
        let lock = NSLock()
        let t = Thread {
            let r = Result { try work() }
            lock.lock(); result = r; lock.unlock()
            sem.signal()
        }
        t.start()
        if sem.wait(timeout: .now() + timeout) == .timedOut {
            onTimeout()
            throw UnlockError.denied
        }
        lock.lock(); defer { lock.unlock() }
        switch result! {
        case .success(let v): return v
        case .failure(let e): throw mapError(e)
        }
    }

    // MARK: check (Touch ID 창을 띄우지 않는다)

    static func check(stdin: Data) -> String {
        let avail = SecureEnclave.isAvailable
        var usable = false
        if let lock = try? LockFile.decode(stdin) {
            if lock.kind == "se", let se = lock.se.flatMap({ Data(base64Encoded: $0) }) {
                let ctx = LAContext()
                ctx.interactionNotAllowed = true
                usable = avail && (try? SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: se, authenticationContext: ctx)) != nil
            }
            #if KS_TEST
            if lock.kind == "test" {
                usable = FileManager.default.fileExists(atPath: confDir() + "/test-wrap.key")
            }
            #endif
        }
        return "{\"se\":\(avail),\"keyUsable\":\(usable)}"
    }
}

/// Secure Enclave P-256 키 + ECDH 로 마스터 키를 감싼다.
/// 감싸기는 공개 키만 쓰므로 Touch ID 가 필요 없고, 풀기는 userPresence 로 Touch ID 를 요구한다.
struct SEWrap: KeyWrap {
    let se: Data

    /// 이 Mac 의 Secure Enclave 로 키를 구성할 수 있는지 창 없이 확인한다(check 와 같은 방법). 못 쓰면 keyLost.
    /// 창을 띄울 수 없다는 오류(화면 잠김 등)는 keyLost 가 아니라 denied(종료 코드 6)
    static func ensureUsable(_ se: Data) throws {
        guard SecureEnclave.isAvailable else { throw UnlockError.keyLost }
        let ctx = LAContext()
        ctx.interactionNotAllowed = true
        do {
            _ = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: se, authenticationContext: ctx)
        } catch {
            if case .denied = Wrap.mapError(error) { throw UnlockError.denied }
            throw UnlockError.keyLost
        }
    }

    /// 새 SE 키. 키체인에 저장하지 않고 dataRepresentation 만 돌려준다(창 없음).
    static func create() throws -> (se: Data, pub: Data) {
        guard SecureEnclave.isAvailable else { throw UnlockError.failed("Secure Enclave 없음") }
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                       [.privateKeyUsage, .userPresence], &err) else {
            throw UnlockError.failed("access control: \(err!.takeRetainedValue())")
        }
        let k = try SecureEnclave.P256.KeyAgreement.PrivateKey(compactRepresentable: false, accessControl: ac)
        return (k.dataRepresentation, k.publicKey.rawRepresentation)
    }

    static func wrap(mk: SymmetricKey, pub: Data) throws -> Wrapped {
        let pk = try P256.KeyAgreement.PublicKey(rawRepresentation: pub)
        let eph = P256.KeyAgreement.PrivateKey()
        let kek = try eph.sharedSecretFromKeyAgreement(with: pk)
            .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: Wrap.kekInfo, outputByteCount: 32)
        let plain = mk.withUnsafeBytes { Data($0) }
        guard let box = try AES.GCM.seal(plain, using: kek).combined else { throw UnlockError.failed("감싸기 오류") }
        return Wrapped(epk: eph.publicKey.rawRepresentation.base64EncodedString(), box: box.base64EncodedString())
    }

    /// 인스턴스 감싸기는 se 조각에서 공개 키를 뽑아 쓴다(키 구성은 창을 띄우지 않음)
    func wrap(mk: SymmetricKey) throws -> Wrapped {
        let ctx = LAContext(); ctx.interactionNotAllowed = true
        let k = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: se, authenticationContext: ctx)
        return try SEWrap.wrap(mk: mk, pub: k.publicKey.rawRepresentation)
    }

    func unwrap(_ w: Wrapped, reason: String, timeout: TimeInterval) throws -> SymmetricKey {
        guard let epkB = w.epk.flatMap({ Data(base64Encoded: $0) }), let boxB = Data(base64Encoded: w.box) else {
            throw UnlockError.failed("감싼 값 형식 오류")
        }
        let ctx = LAContext()
        ctx.localizedReason = reason
        let se = self.se
        return try Wrap.run(timeout: timeout, onTimeout: { ctx.invalidate() }) {
            let k = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: se, authenticationContext: ctx)
            let epk = try P256.KeyAgreement.PublicKey(rawRepresentation: epkB)
            let kek = try k.sharedSecretFromKeyAgreement(with: epk)
                .hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: Wrap.kekInfo, outputByteCount: 32)
            let mk = try AES.GCM.open(AES.GCM.SealedBox(combined: boxB), using: kek)
            guard mk.count == 32 else { throw UnlockError.failed("마스터 키 길이 오류") }
            return SymmetricKey(data: mk)
        }
    }
}

#if KS_TEST
/// 시험 빌드 전용. 키 파일 $KS_CONF_DIR/test-wrap.key.
/// 같은 폴더의 test-deny(사용자 취소), test-nogui(창 없음), test-hang(응답 없음), test-slow(창이 1초 떠 있음) 표시 파일을 따르고,
/// 풀기를 시도할 때마다 test-prompts.log 에 한 줄을 덧붙인다.
struct TestWrap: KeyWrap {
    var dir: String { Wrap.confDir() }

    /// 키 파일. create 가 아니면(풀기) 없을 때 만들지 않고 keyLost(SE 키를 다른 Mac 으로 옮긴 경우와 같은 문구)
    func key(create: Bool = true) throws -> SymmetricKey {
        let path = dir + "/test-wrap.key"
        if let d = FileManager.default.contents(atPath: path), d.count == 32 { return SymmetricKey(data: d) }
        guard create else { throw UnlockError.keyLost }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let k = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
        guard FileManager.default.createFile(atPath: path, contents: k, attributes: [.posixPermissions: 0o600]) else {
            throw UnlockError.failed("test-wrap.key 쓰기 오류")
        }
        return SymmetricKey(data: k)
    }

    func wrap(mk: SymmetricKey) throws -> Wrapped {
        let plain = mk.withUnsafeBytes { Data($0) }
        guard let box = try AES.GCM.seal(plain, using: try key()).combined else { throw UnlockError.failed("감싸기 오류") }
        return Wrapped(epk: nil, box: box.base64EncodedString())
    }

    func unwrap(_ w: Wrapped, reason: String, timeout: TimeInterval) throws -> SymmetricKey {
        let fm = FileManager.default
        let d = dir
        // 키를 쓸 수 없으면 창(풀기 기록) 없이 끝낸다(SEWrap.ensureUsable 과 같음)
        guard fm.fileExists(atPath: d + "/test-wrap.key") else { throw UnlockError.keyLost }
        let line = "prompt \(Int(Date().timeIntervalSince1970)) \(reason)\n"
        if let h = FileHandle(forWritingAtPath: d + "/test-prompts.log") ?? {
            fm.createFile(atPath: d + "/test-prompts.log", contents: nil, attributes: [.posixPermissions: 0o600])
            return FileHandle(forWritingAtPath: d + "/test-prompts.log")
        }() {
            h.seekToEndOfFile(); h.write(Data(line.utf8)); h.closeFile()
        }
        if fm.fileExists(atPath: d + "/test-slow") { Thread.sleep(forTimeInterval: 1) }
        if fm.fileExists(atPath: d + "/test-deny") || fm.fileExists(atPath: d + "/test-nogui") { throw UnlockError.denied }
        guard let boxB = Data(base64Encoded: w.box) else { throw UnlockError.failed("감싼 값 형식 오류") }
        let hang = fm.fileExists(atPath: d + "/test-hang")
        let k = try key(create: false)
        return try Wrap.run(timeout: timeout, onTimeout: {}) {
            if hang { Thread.sleep(forTimeInterval: 3600) }
            let mk = try AES.GCM.open(AES.GCM.SealedBox(combined: boxB), using: k)
            guard mk.count == 32 else { throw UnlockError.failed("마스터 키 길이 오류") }
            return SymmetricKey(data: mk)
        }
    }
}

/// 시험 빌드 전용 test-wrap. 표준 입력/출력은 JSON.
///  create-test            -> {"lock":<KS_LOCK>,"mkhash":sha256hex(mk)}
///  create-se              -> 같음(SE 키 생성, 창 없음)
///  unwrap [timeoutSec]    -> 입력 KS_LOCK, 출력 sha256hex(mk). 종료 코드 0 / 6 / 1
func testWrap(_ a: [String]) -> Never {
    func hash(_ k: SymmetricKey) -> String { Vault.hex(Data(SHA256.hash(data: k.withUnsafeBytes { Data($0) }))) }
    func finish(_ e: Error) -> Never {
        switch Wrap.mapError(e) {
        case .denied: fail(Wrap.lockedMessage, 6)
        case .keyLost: fail(Wrap.keyLostMessage, 1)
        case .failed(let m): fail("오류: \(m)", 1)
        }
    }
    do {
        switch a.first {
        case "create-test", "create-se":
            let mk = Vault.newMasterKey()
            var lock: LockFile
            if a.first == "create-se" {
                let (se, pub) = try SEWrap.create()
                lock = LockFile(v: 1, kind: "se", se: se.base64EncodedString(), pub: pub.base64EncodedString(),
                                wrap: try SEWrap.wrap(mk: mk, pub: pub), settings: .init(idleSec: 0, maxSec: Vault.maxSec), mac: "")
            } else {
                lock = LockFile(v: 1, kind: "test", se: nil, pub: nil, wrap: try TestWrap().wrap(mk: mk),
                                settings: .init(idleSec: 0, maxSec: Vault.maxSec), mac: "")
            }
            lock.mac = Vault.settingsMac(mk: mk, idleSec: 0, maxSec: Vault.maxSec, kind: lock.kind)
            let l = try JSONSerialization.jsonObject(with: lock.encode())
            let out = try JSONSerialization.data(withJSONObject: ["lock": l, "mkhash": hash(mk)], options: [.withoutEscapingSlashes])
            FileHandle.standardOutput.write(out)
            exit(0)
        case "unwrap":
            let lock = try LockFile.decode(readStdin())
            let t = a.count > 1 ? TimeInterval(a[1]) ?? 60 : 60
            let mk = try Wrap.unwrap(lock: lock, timeout: t)
            guard lock.macValid(mk: mk) else { fail("설정이 변조됨", 3) }
            FileHandle.standardOutput.write(Data(hash(mk).utf8))
            exit(0)
        default:
            fail("test-wrap create-test|create-se|unwrap", 2)
        }
    } catch { finish(error) }
}
#endif
