import Foundation
import CryptoKit
import LocalAuthentication
import CoreImage
import ImageIO

// 폰 지문 잠금 해제. 마스터 키를 Secure Enclave 의 Mac 키 조각과 폰 패스키 PRF 값을 함께 써서 한 번 더 감싼다(KS_LOCK phone 항목).
//   KEK = HKDF-SHA256(ikm = ECDH(Mac 키 조각, 감싸기 일회용 공개 키) || PRF(패스키, salt), info "agent-keyring/lock-kek-phone")
// Mac 키 조각은 사용자 확인 조건이 없고 접근성이 AfterFirstUnlockThisDeviceOnly 라 화면이 잠겨 있어도 쓸 수 있다. 폰 PRF 값 없이는 열 수 없다.
// 요청은 승인 페이지 링크의 # 뒤(서버로 가지 않음)에 담고, 폰 응답은 중계(ppng.io)를 거쳐 요청마다 만든 일회용 키로 암호화해 받는다.
// 요청 명령(phone-add · phone-unlock)은 링크를 출력하고 바로 끝난다. 응답은 분리 실행한 대기 프로세스(phone-serve)가 받고
// 결과를 설정 폴더 phone.json 에 쓴다. phone-wait 가 그 결과를 기다린다.
// Swift 는 키체인에 쓰지 않는다. 바뀐 KS_LOCK 은 bw.js lock-phone-save 가 sync.lock 안에서 예전 값과 같을 때만 쓴다.
// 잠금을 쓰지 않으면(KS_LOCK 없음) 같은 명령이 임시 잠금용으로 동작한다: 등록은 설정 폴더 phone-hold.json(HoldPhone, Hold.swift),
// phone-unlock 은 임시 잠금(hold.json)을 푸는 링크. 마스터 키 대신 무작위 값을 감싸 두고 폰 PRF 로 열리는지로 승인을 확인한다.

enum PhoneUnlock {
    static let defaultPage = "https://agent-place.github.io/marketplace/keyring/"
    /// 중계 목록. 요청에는 번호(1바이트)만 담는다. 승인 페이지(docs/keyring/crypto.js RELAYS)와 같은 순서
    static let relays = ["https://ppng.io/"]
    static let s2Info = Data("agent-keyring/phone-s2".utf8)
    /// 요청의 기기 표시 최대 길이(UTF-8 바이트). QR 이 80칸 터미널에 들어가는 범위
    static let maxName = 96
    static let kekInfo = Data("agent-keyring/lock-kek-phone".utf8)
    static let respInfo = Data("agent-keyring/phone-resp/v1".utf8)

    /// 폰 응답을 기다리는 시간(초)
    static var waitSec: Int {
        #if KS_TEST
        if let s = ProcessInfo.processInfo.environment["KS_PHONE_WAIT"], let n = Int(s), n > 0 { return n }
        #endif
        return 300
    }

    static var statePath: String { Wrap.confDir() + "/phone.json" }
    static var qrPath: String { Wrap.confDir() + "/phone-qr.png" }

    // MARK: 바이트

    static func b64u(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func fromB64u(_ s: String) -> Data? {
        guard s.range(of: "^[A-Za-z0-9_-]*$", options: .regularExpression) != nil else { return nil }
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.count % 4 != 0 { t += "=" }
        return Data(base64Encoded: t)
    }

    static func rnd(_ n: Int) -> Data {
        var d = Data(count: n)
        let rc = d.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, n, $0.baseAddress!) }
        precondition(rc == errSecSuccess)
        return d
    }

    /// 승인 페이지에 보일 기기 표시: <컴퓨터 이름> · macOS <버전> · <Mac 키 조각 공개 키 지문 앞 6자>.
    /// 링크의 # 뒤(서버로 가지 않음)에만 담긴다. 최대 maxName 바이트(넘으면 컴퓨터 이름을 줄임)
    static func deviceName(_ pub: P256.KeyAgreement.PublicKey) -> String {
        let fp = SHA256.hash(data: pub.x963Representation).prefix(3).map { String(format: "%02x", $0) }.joined()
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let os = "macOS \(v.majorVersion).\(v.minorVersion)" + (v.patchVersion > 0 ? ".\(v.patchVersion)" : "")
        var host = (Host.current().localizedName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if host.isEmpty { host = "Mac" }
        let tail = " · \(os) · \(fp)"
        while host.utf8.count + tail.utf8.count > maxName, !host.isEmpty { host.removeLast() }
        return host + tail
    }

    /// 다음 salt(s2). 요청 ID 로 정해지므로 링크에 담지 않는다(승인 페이지도 같은 값을 계산)
    static func s2(_ rid: Data) -> Data { Data(SHA256.hash(data: s2Info + rid)) }

    // MARK: Mac 키 조각

    /// 사용자 확인 조건이 없는 Secure Enclave 키. 키체인에 저장하지 않고 dataRepresentation 만 KS_LOCK 에 둔다
    static func newMacKey() throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
        guard SecureEnclave.isAvailable else { throw UnlockError.failed(L("Secure Enclave 없음", "No Secure Enclave")) }
        var err: Unmanaged<CFError>?
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, [.privateKeyUsage], &err) else {
            throw UnlockError.failed("access control: \(err!.takeRetainedValue())")
        }
        return try SecureEnclave.P256.KeyAgreement.PrivateKey(compactRepresentable: false, accessControl: ac)
    }

    /// 창을 띄우지 않는다. 이 Mac 에서 쓸 수 없는 키(다른 Mac 에서 옮겨 온 설정)면 keyLost
    static func loadMacKey(_ blobB64: String) throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
        guard SecureEnclave.isAvailable, let blob = Data(base64Encoded: blobB64) else { throw UnlockError.keyLost }
        let ctx = LAContext()
        ctx.interactionNotAllowed = true
        do {
            return try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: blob, authenticationContext: ctx)
        } catch {
            throw UnlockError.keyLost
        }
    }

    // MARK: 감싸기

    static func kek(_ shared: SharedSecret, _ prf: Data) -> SymmetricKey {
        var ikm = shared.withUnsafeBytes { Data($0) }
        ikm.append(prf)
        defer { ikm.resetBytes(in: 0..<ikm.count) }
        return HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: Data(), info: kekInfo, outputByteCount: 32)
    }

    static func wrap(mk: SymmetricKey, macPub: P256.KeyAgreement.PublicKey, prf: Data) throws -> (wepk: String, box: String) {
        let e = P256.KeyAgreement.PrivateKey()
        let k = kek(try e.sharedSecretFromKeyAgreement(with: macPub), prf)
        let plain = mk.withUnsafeBytes { Data($0) }
        guard let box = try AES.GCM.seal(plain, using: k).combined else { throw UnlockError.failed("감싸기 오류") }
        return (e.publicKey.x963Representation.base64EncodedString(), box.base64EncodedString())
    }

    /// PRF 값이 틀리면 nil(AES-GCM 인증 실패)
    static func unwrap(_ p: LockFile.Phone, macKey: SecureEnclave.P256.KeyAgreement.PrivateKey, prf: Data) -> SymmetricKey? {
        guard let wepkB = Data(base64Encoded: p.wepk), let boxB = Data(base64Encoded: p.box),
              let wepk = try? P256.KeyAgreement.PublicKey(x963Representation: wepkB),
              let shared = try? macKey.sharedSecretFromKeyAgreement(with: wepk),
              let sealed = try? AES.GCM.SealedBox(combined: boxB),
              let mk = try? AES.GCM.open(sealed, using: kek(shared, prf)), mk.count == 32 else { return nil }
        return SymmetricKey(data: mk)
    }

    // MARK: 요청 · 응답

    struct Request {
        let eph: P256.KeyAgreement.PrivateKey
        let rid: Data
        let op: String
        let relay: String
        let exp: Int
        let url: String
    }

    /// 승인 페이지 주소 확인: https 이고 # · ? 가 없어야 한다
    static func validPage(_ s: String) -> Bool {
        guard s.hasPrefix("https://"), !s.contains("#"), !s.contains("?"), s.count <= 200,
              let u = URL(string: s), u.host != nil else { return false }
        return true
    }

    /// 요청(v2): 링크 # 뒤에 바이트를 이어 붙여 base64url 로 담는다(QR 을 작게).
    /// [0]=2 [1]=op(1 reg · 2 unlock · 3 cfg) [2]=중계 번호 [3..18]=rid(중계 경로 = b64u(rid)) [19..22]=exp(u32 BE) [23..87]=epk(65) [88..119]=s1 [120]=n [121..]=기기 표시(UTF-8, n 바이트)
    /// cfg 는 기기 표시 뒤에 바뀌는 설정 16바이트(지금 idleSec · maxSec, 새 idleSec · maxSec, 각 u32 BE)를 붙인다. 승인 페이지가 이 값을 보인다
    static func makeRequest(page: String, op: String, s1: Data, name: String, cfg: Data? = nil) throws -> Request {
        let eph = P256.KeyAgreement.PrivateKey()
        let rid = rnd(16)
        let relay = relays[0] + b64u(rid)
        let exp = Agent.now() + waitSec
        var shown = name
        while shown.utf8.count > maxName { shown.removeLast() }
        let nm = Data(shown.utf8)
        var b = Data([2, op == "reg" ? 1 : op == "cfg" ? 3 : 2, 0])
        b.append(rid)
        let e = UInt32(truncatingIfNeeded: exp)
        b.append(contentsOf: [UInt8(e >> 24), UInt8((e >> 16) & 0xff), UInt8((e >> 8) & 0xff), UInt8(e & 0xff)])
        b.append(eph.publicKey.x963Representation)
        b.append(s1)
        b.append(UInt8(nm.count))
        b.append(nm)
        if let cfg = cfg { b.append(cfg) }
        return Request(eph: eph, rid: rid, op: op, relay: relay, exp: exp, url: page + "#" + b64u(b))
    }

    /// 응답 봉투 {v, rid, epk, iv, ct}. 이 요청의 것이 아니거나 풀리지 않으면 nil(가짜 응답이면 계속 기다린다)
    static func openResponse(_ data: Data, eph: P256.KeyAgreement.PrivateKey, rid: Data, op: String) -> [String: String]? {
        let ridS = b64u(rid)
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], o["v"] as? Int == 1,
              o["rid"] as? String == ridS,
              let epkB = (o["epk"] as? String).flatMap(fromB64u), let iv = (o["iv"] as? String).flatMap(fromB64u),
              let ct = (o["ct"] as? String).flatMap(fromB64u), ct.count > 16,
              let epk = try? P256.KeyAgreement.PublicKey(x963Representation: epkB),
              let ss = try? eph.sharedSecretFromKeyAgreement(with: epk),
              let nonce = try? AES.GCM.Nonce(data: iv),
              let box = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: ct.dropLast(16), tag: ct.suffix(16)) else { return nil }
        let key = ss.hkdfDerivedSymmetricKey(using: SHA256.self, salt: rid, sharedInfo: respInfo, outputByteCount: 32)
        guard let plain = try? AES.GCM.open(box, using: key, authenticating: Data((op + "\u{0}" + ridS).utf8)),
              let body = try? JSONSerialization.jsonObject(with: plain) as? [String: String],
              body["rid"] == ridS, body["op"] == op else { return nil }
        return body
    }

    // MARK: 중계

    /// 중계에서 한 번 받는다. 받는 쪽 연결은 중계가 약 16초 뒤 끊으므로 부르는 쪽이 다시 건다
    static func relayFetch(_ relay: String, timeout: TimeInterval) -> Data? {
        #if KS_TEST
        // 시험 빌드: KS_TEST_RELAY_DIR 이 있으면 그 폴더의 <경로 이름> 파일을 중계로 쓴다(네트워크 없음)
        if let dir = ProcessInfo.processInfo.environment["KS_TEST_RELAY_DIR"], !dir.isEmpty {
            let f = dir + "/" + (relay as NSString).lastPathComponent
            let end = Date().addingTimeInterval(min(timeout, 2))
            while Date() < end {
                if let d = FileManager.default.contents(atPath: f), !d.isEmpty {
                    try? FileManager.default.removeItem(atPath: f)
                    return d
                }
                usleep(100_000)
            }
            return nil
        }
        #endif
        guard let url = URL(string: relay) else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = max(1, timeout)
        let sem = DispatchSemaphore(value: 0)
        var out: Data?
        let task = URLSession.shared.dataTask(with: req) { d, r, _ in
            if let d = d, (r as? HTTPURLResponse)?.statusCode == 200, !d.isEmpty, d.count <= 64 * 1024 { out = d }
            sem.signal()
        }
        task.resume()
        if sem.wait(timeout: .now() + timeout + 1) == .timedOut { task.cancel(); return nil }
        return out
    }

    // MARK: 결과 파일 (phone.json: {id, op, state, exp, at, msg})

    static func writeState(_ o: [String: Any]) {
        Agent.ensureConfDir()
        var d = IO.json(o); d.append(10)
        let tmp = statePath + ".tmp"
        guard FileManager.default.createFile(atPath: tmp, contents: d, attributes: [.posixPermissions: 0o600]) else { return }
        _ = rename(tmp, statePath)
    }

    static func readState() -> [String: Any]? {
        guard let d = FileManager.default.contents(atPath: statePath) else { return nil }
        return try? JSONSerialization.jsonObject(with: d) as? [String: Any]
    }

    /// 이 대기 프로세스의 요청이 아직 기다리는 마지막 요청인지. 새 요청이 오거나 [나중에](phone-cancel)로 취소되면 대기 프로세스는 조용히 끝난다
    static func current(_ id: String) -> Bool {
        guard let s = readState() else { return false }
        return s["id"] as? String == id && s["state"] as? String == "waiting"
    }

    static func finishState(_ id: String, _ op: String, ok: Bool, _ msg: String) {
        guard current(id) else { return }
        writeState(["id": id, "op": op, "state": ok ? "ok" : "fail", "exp": readState()?["exp"] ?? 0, "at": Agent.now(), "msg": msg])
    }

    // MARK: KS_LOCK 저장 (bw.js lock-phone-save)

    /// expect(지금 키체인에 있다고 본 KS_LOCK 원문)와 같을 때만 next 로 바꾼다. 실패하면 이유 문구
    static func saveLock(expect: String, next: LockFile) -> String? {
        guard let nd = try? next.encode(), let ns = String(data: nd, encoding: .utf8) else { return "encode" }
        let bw = Client.scriptsDir() + "/bw.js"
        let input = IO.json(["expect": expect, "next": ns])
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        p.arguments = ["-l", "JavaScript", bw, "lock-phone-save"]
        let inp = Pipe(), err = Pipe()
        p.standardInput = inp
        p.standardOutput = FileHandle.nullDevice
        p.standardError = err
        do { try p.run() } catch { return "\(error)" }
        inp.fileHandleForWriting.write(input)
        inp.fileHandleForWriting.closeFile()
        let e = err.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        if p.terminationStatus == 0 { return nil }
        let why = String(data: e, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return why.isEmpty ? "bw.js lock-phone-save \(p.terminationStatus)" : why
    }

    // MARK: QR

    /// 링크를 QR PNG 로 쓴다(등록 때 Mac 화면에서 폰으로 찍기). 실패하면 false
    static func writeQR(_ text: String, to path: String) -> Bool {
        guard let f = CIFilter(name: "CIQRCodeGenerator") else { return false }
        f.setValue(Data(text.utf8), forKey: "inputMessage")
        f.setValue("M", forKey: "inputCorrectionLevel")
        guard let img = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { return false }
        let ctx = CIContext()
        guard let cg = ctx.createCGImage(img, from: img.extent) else { return false }
        let url = URL(fileURLWithPath: path) as CFURL
        guard let dest = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil) else { return false }
        CGImageDestinationAddImage(dest, cg, nil)
        return CGImageDestinationFinalize(dest)
    }

    // MARK: 명령

    static func lockRaw() -> (String, LockFile) {
        switch Client.readLockRaw() {
        case .absent: fail(L("키링 잠금이 켜져 있지 않습니다", "The keyring lock is not enabled"), 1)
        case .broken: fail(L("잠금 설정(keyring/KS_LOCK)을 읽지 못했습니다", "Could not read the lock settings (keyring/KS_LOCK)"), 1)
        case .found(let raw, let f): return (raw, f)
        }
    }

    /// 대기 프로세스를 띄우고 결과 파일을 waiting 으로 쓴다
    static func spawnServe(_ r: Request, extra: [String: Any]) throws {
        let id = b64u(r.rid)
        // url: 셋업 창 등록 창이 보일 링크(비밀 값 없음)
        writeState(["id": id, "op": r.op, "state": "waiting", "exp": r.exp, "at": Agent.now(), "url": r.url])
        var o = extra
        o["op"] = r.op; o["rid"] = id; o["relay"] = r.relay; o["exp"] = r.exp
        o["eph"] = Vault.hex(r.eph.rawRepresentation)
        var line = IO.json(o); line.append(10)
        defer { line.resetBytes(in: 0..<line.count) }
        guard Client.spawnDetached([Proc.selfPath(), "phone-serve"], stdin: line) != nil else {
            finishState(id, r.op, ok: false, L("대기 프로세스를 시작하지 못했습니다", "Could not start the waiting process"))
            throw ClientError.failed(L("폰 응답 대기 프로세스를 시작하지 못했습니다", "Could not start the phone response waiter"), 1)
        }
    }

    static func minutes(_ sec: Int) -> String { "\(max(1, (sec + 59) / 60))" }

    /// 등록 요청을 시작한다(마스터 키는 이미 연 것). 새 Mac 키 조각 · salt 를 만들고 대기 프로세스를 띄우며 QR PNG 를 쓴다.
    /// raw: 등록이 끝날 때 키체인에 있어야 할 KS_LOCK 원문(그 사이 바뀌면 저장하지 않음)
    @discardableResult
    static func startReg(mk: SymmetricKey, raw: String, page: String) throws -> Request {
        let macKey = try newMacKey()
        let s1 = rnd(32)
        let r = try makeRequest(page: page, op: "reg", s1: s1, name: deviceName(macKey.publicKey))
        var hex = mk.withUnsafeBytes { Vault.hex(Data($0)) }
        defer { hex = String(repeating: "0", count: hex.count) }
        try spawnServe(r, extra: ["lock": raw, "mk": hex, "s1": b64u(s1), "se": macKey.dataRepresentation.base64EncodedString(), "page": page])
        _ = writeQR(r.url, to: qrPath)
        return r
    }

    /// 잠금 탭 [저장](enable · settings 의 phoneReg)에서 이어서 등록을 시작한다. 실패해도 저장은 그대로이고 이유를 phone.json 에 남긴다
    static func startRegAfterSave(mk: SymmetricKey, raw: String) {
        do {
            try startReg(mk: mk, raw: raw, page: defaultPage)
        } catch {
            let m: String
            if case ClientError.failed(let t, _) = error { m = t } else { m = "\(error)" }
            writeState(["id": "fail-" + b64u(rnd(6)), "op": "reg", "state": "fail", "exp": 0, "at": Agent.now(),
                        "msg": L("폰 승인 등록을 시작하지 못했습니다: ", "Could not start phone approval registration: ") + m])
        }
    }

    /// 화면(GUI)에 접근할 수 있는 보안 세션인지. SSH 처럼 화면 없는 세션이면 Touch ID 창 · 등록 창을 띄울 수 없다
    static func hasGUI() -> Bool {
        #if KS_TEST
        // 시험 빌드 전용: 화면 없는 세션(SSH 등)을 흉내 낸다
        if FileManager.default.fileExists(atPath: Wrap.confDir() + "/test-no-gui") { return false }
        #endif
        var sid = SecuritySessionId()
        var attrs = SessionAttributeBits()
        guard SessionGetInfo(callerSecuritySession, &sid, &attrs) == errSessionSuccess else { return false }
        return attrs.contains(.sessionHasGraphicAccess)
    }

    /// phone-add [--replace] [--page URL]: Touch ID 로 마스터 키를 열고 등록 요청을 시작한다. 링크 · QR 경로를 출력하고 바로 끝난다(결과는 phone-wait).
    /// lock.sh phone add 는 bw.js 가 이 명령 뒤에 등록 창을 띄운다. 이미 등록돼 있으면 --replace 없이는 아무것도 하지 않는다(종료 코드 3).
    /// --replace 면 새 등록이 끝날 때 예전 등록을 바꾼다(끝나기 전에 취소하면 예전 등록 그대로)
    static func cmdAdd(_ a0: [String]) -> Never {
        var a = a0
        let replace = a.first == "--replace"
        if replace { a.removeFirst() }
        var page = defaultPage
        if a.count == 2, a[0] == "--page" { page = a[1] } else if !a.isEmpty {
            fail(L("사용법: keyring phone-add [--replace] [--page URL]", "Usage: keyring phone-add [--replace] [--page URL]"), 2)
        }
        guard validPage(page) else { fail(L("승인 페이지 주소는 https:// 로 시작하고 # · ? 가 없어야 합니다", "The approval page URL must start with https:// and contain no # or ?"), 2) }
        // 잠금을 쓰지 않으면 임시 잠금용으로 등록한다(HoldPhone)
        if case .absent = Client.readLockRaw() { addHold(replace: replace, page: page) }
        let (raw, lock) = lockRaw()
        guard hasGUI() else {
            fail(L("화면이 없는 세션(SSH 등)에서는 등록할 수 없습니다. Mac 앞에서 실행하십시오.",
                   "Cannot register from a session without a screen (SSH and so on). Run it at the Mac."), 1)
        }
        if let ph = lock.phone, !replace {
            fail(L("폰 승인이 이미 등록돼 있습니다 (패스키 \(ph.cred.prefix(8))). 다시 등록하면 예전 등록은 지워집니다.",
                   "Phone approval is already registered (passkey \(ph.cred.prefix(8))). Registering again removes the old registration."), 3)
        }
        do {
            let mk = try Wrap.unwrap(lock: lock, reason: L("에이전트 키링 폰 승인 등록", "Register phone approval for agent keyring"))
            guard lock.macValid(mk: mk) else { throw ClientError.failed(L("잠금 설정이 변조됨", "The lock settings were tampered with"), 1) }
            let r = try startReg(mk: mk, raw: raw, page: page)
            printRegLink(r)
        } catch { Client.finish(error) }
    }

    static func printRegLink(_ r: Request) -> Never {
        print(L("폰 등록 링크(\(minutes(waitSec))분 안에 폰에서 열고 패스키를 고르거나 만든 뒤 지문으로 승인):",
                "Phone registration link (open it on the phone within \(minutes(waitSec)) min, pick or create the passkey, then approve with the fingerprint):"))
        print(r.url)
        if FileManager.default.fileExists(atPath: qrPath) { print("QR: \(qrPath)") }
        print(L("링크를 사용자에게 먼저 전달하십시오. 결과 확인: lock.sh phone wait (백그라운드로 실행)", "Pass the link to the user first. Check the result: lock.sh phone wait (run in the background)"))
        exit(0)
    }

    static func printUnlockLink(_ r: Request) -> Never {
        print(L("폰 승인 링크(\(minutes(waitSec))분 안에 폰에서 열고 지문으로 승인):",
                "Phone approval link (open it on the phone within \(minutes(waitSec)) min and approve with the fingerprint):"))
        print(r.url)
        print(L("링크를 사용자에게 먼저 전달하십시오. 결과 확인: lock.sh phone wait (백그라운드로 실행)", "Pass the link to the user first. Check the result: lock.sh phone wait (run in the background)"))
        exit(0)
    }

    // MARK: 임시 잠금용 (HoldPhone)

    /// 잠금을 쓰지 않을 때의 phone-add: Mac 앞에서 Touch ID 로 승인받은 뒤 등록 요청을 시작한다(임시 잠금을 푸는 수단을 늘리므로 사람 확인을 먼저).
    /// 걸려 있는 임시 잠금은 그대로 둔다(등록만 함). 결과는 phone-wait, 저장은 대기 프로세스가 phone-hold.json 에 한다
    static func addHold(replace: Bool, page: String) -> Never {
        guard hasGUI() else {
            fail(L("화면이 없는 세션(SSH 등)에서는 등록할 수 없습니다. Mac 앞에서 실행하십시오.",
                   "Cannot register from a session without a screen (SSH and so on). Run it at the Mac."), 1)
        }
        if let ph = HoldPhone.load(), !replace {
            fail(L("폰 승인이 이미 등록돼 있습니다 (패스키 \(ph.cred.prefix(8))). 다시 등록하면 예전 등록은 지워집니다.",
                   "Phone approval is already registered (passkey \(ph.cred.prefix(8))). Registering again removes the old registration."), 3)
        }
        guard Hold.approve(reason: L("에이전트 키링 폰 승인 등록(임시 잠금용)", "Register phone approval for the agent keyring hold")) else {
            fail(L("승인을 받지 못해 등록하지 않았습니다", "Not approved; nothing was registered"), 6)
        }
        do {
            let macKey = try newMacKey()
            let s1 = rnd(32)
            let r = try makeRequest(page: page, op: "reg", s1: s1, name: deviceName(macKey.publicKey))
            try spawnServe(r, extra: ["hold": true, "s1": b64u(s1), "se": macKey.dataRepresentation.base64EncodedString(), "page": page])
            _ = writeQR(r.url, to: qrPath)
            printRegLink(r)
        } catch { Client.finish(error) }
    }

    /// 잠금을 쓰지 않을 때의 phone-unlock: 임시 잠금을 푸는 승인 링크를 출력한다. 걸려 있지 않으면 아무것도 하지 않는다
    static func unlockHold() -> Never {
        guard Hold.active() else { print(L("키링이 임시 잠금 상태가 아닙니다", "The keyring is not on hold")); exit(0) }
        guard let ph = HoldPhone.load() else {
            fail(L("폰 승인이 등록돼 있지 않습니다. Mac 앞에서 lock.sh phone add 로 등록하십시오.",
                   "Phone approval is not registered. Register it at the Mac with lock.sh phone add."), 1)
        }
        do {
            let macKey = try loadMacKey(ph.se)
            guard let s1 = fromB64u(ph.s1), s1.count == 32, validPage(ph.page) else {
                throw ClientError.failed(L("폰 승인 설정 형식 오류", "Malformed phone approval settings"), 1)
            }
            let r = try makeRequest(page: ph.page, op: "unlock", s1: s1, name: deviceName(macKey.publicKey))
            try spawnServe(r, extra: ["hold": true, "cred": ph.cred, "s1": ph.s1, "s2": b64u(s2(r.rid))])
            printUnlockLink(r)
        } catch { Client.finish(error) }
    }

    /// 임시 잠금용 등록 응답 처리. 기다리는 사이 잠금을 켰으면(KS_LOCK) 저장하지 않는다
    static func finishHoldReg(_ o: [String: Any], body b: [String: String]) -> (Bool, String) {
        guard let cred = b["cred"], fromB64u(cred) != nil, cred.count <= 1400,
              let p1 = b["p1"].flatMap(fromB64u), p1.count == 32,
              let s1 = o["s1"] as? String, let se = o["se"] as? String, let page = o["page"] as? String else {
            return (false, L("폰 등록 응답 형식 오류", "Malformed phone registration response"))
        }
        guard case .absent = Client.readLockRaw() else {
            return (false, L("요청 뒤 키링 잠금이 켜져 임시 잠금용 등록은 저장하지 않았습니다. 잠금용으로 다시 등록하십시오 (lock.sh phone add)",
                             "The keyring lock was turned on after the request, so the hold registration was not saved. Register again for the lock (lock.sh phone add)"))
        }
        do {
            let macKey = try loadMacKey(se)
            // 감싸는 값은 무작위(비밀 값 아님). 풀 때 이 값이 열리는지로 등록한 패스키의 승인인지 확인한다
            let w = try wrap(mk: SymmetricKey(data: rnd(32)), macPub: macKey.publicKey, prf: p1)
            guard current(o["rid"] as? String ?? "") else { return (false, L("폰 승인을 등록하지 않았습니다", "Phone approval was not registered")) }
            try HoldPhone.save(LockFile.Phone(cred: cred, s1: s1, se: se, wepk: w.wepk, box: w.box, page: page))
            return (true, L("폰 승인을 등록했습니다 (패스키 \(cred.prefix(8)), 임시 잠금용)", "Registered phone approval (passkey \(cred.prefix(8)), for the hold)"))
        } catch ClientError.failed(let m, _) {
            return (false, m)
        } catch {
            return (false, L("폰 승인을 등록하지 못했습니다: ", "Could not register phone approval: ") + "\(error)")
        }
    }

    /// 임시 잠금 풀기 응답 처리. 요청한 때의 등록(cred · s1)과 지금 등록이 같고, 폰 PRF 값으로 등록의 감싼 값이 열려야 푼다.
    /// 풀기 전에 다음 salt(p2)로 새 무작위 값을 감싸 저장한다(저장하지 못하면 풀지 않음, 지난 PRF 값은 이후 쓸 수 없다)
    static func finishHoldUnlock(_ o: [String: Any], body b: [String: String]) -> (Bool, String) {
        guard let ph = HoldPhone.load(), o["cred"] as? String == ph.cred, o["s1"] as? String == ph.s1 else {
            return (false, L("요청 뒤 폰 승인 등록이 바뀌어 이 승인은 쓸 수 없습니다", "The phone approval registration changed after the request; this approval cannot be used"))
        }
        guard b["cred"] == ph.cred,
              let p1 = b["p1"].flatMap(fromB64u), let p2 = b["p2"].flatMap(fromB64u), p1.count == 32, p2.count == 32,
              let s2 = o["s2"] as? String else {
            return (false, L("폰 승인 응답 형식 오류", "Malformed phone approval response"))
        }
        guard let macKey = try? loadMacKey(ph.se), unwrap(ph, macKey: macKey, prf: p1) != nil else {
            return (false, L("폰 승인 값으로 등록을 확인하지 못했습니다", "Could not verify the registration with the phone approval"))
        }
        guard case .absent = Client.readLockRaw() else {
            return (false, L("요청 뒤 키링 잠금이 켜져 이 승인은 쓸 수 없습니다", "The keyring lock was turned on after the request; this approval cannot be used"))
        }
        do {
            let w = try wrap(mk: SymmetricKey(data: rnd(32)), macPub: macKey.publicKey, prf: p2)
            var next = ph
            next.s1 = s2; next.wepk = w.wepk; next.box = w.box
            try HoldPhone.save(next)
        } catch {
            return (false, L("폰 승인 등록을 갱신하지 못해 임시 잠금을 풀지 않았습니다", "Could not update the phone approval registration, so the hold was not released"))
        }
        Hold.clear()
        return (true, L("폰 승인으로 임시 잠금을 풀었습니다", "Released the hold with phone approval"))
    }

    /// phone-cancel [id]: 기다리는 폰 요청을 취소한다(셋업 창 등록 창의 [나중에]). 대기 프로세스는 응답을 받아도 적용하지 않는다.
    /// id 를 주면 그 요청일 때만 취소한다(그 사이 시작한 새 요청은 건드리지 않음)
    static func cmdCancel(_ a: [String]) -> Never {
        cancelPending(only: a.first)
        exit(0)
    }

    static func cancelPending(only want: String? = nil) {
        guard let s = readState(), s["state"] as? String == "waiting", let id = s["id"] as? String else { return }
        if let want = want, want != id { return }
        let op = s["op"] as? String ?? ""
        writeState(["id": id, "op": op, "state": "fail", "exp": s["exp"] ?? 0, "at": Agent.now(),
                    "msg": op == "reg" ? L("폰 승인을 등록하지 않았습니다", "Phone approval was not registered")
                                       : L("폰 승인 요청을 취소했습니다", "Cancelled the phone approval request")])
    }

    /// phone-unlock: 승인 링크를 출력한다. 이미 열려 있으면 아무것도 하지 않는다. 결과는 phone-wait
    static func cmdUnlock() -> Never {
        // 잠금을 쓰지 않으면 임시 잠금(사용 차단)을 푸는 링크
        if case .absent = Client.readLockRaw() { unlockHold() }
        if let s = Client.ping(), !Client.isLocked(s) { print(L("키링이 이미 열려 있습니다", "The keyring is already unlocked")); exit(0) }
        let (raw, lock) = lockRaw()
        guard let ph = lock.phone else {
            fail(L("폰 승인이 등록돼 있지 않습니다. Mac 앞에서 lock.sh phone add 로 등록하십시오.",
                   "Phone approval is not registered. Register it at the Mac with lock.sh phone add."), 1)
        }
        do {
            let macKey = try loadMacKey(ph.se)
            guard let s1 = fromB64u(ph.s1), s1.count == 32, validPage(ph.page) else {
                throw ClientError.failed(L("폰 승인 설정 형식 오류", "Malformed phone approval settings"), 1)
            }
            let r = try makeRequest(page: ph.page, op: "unlock", s1: s1, name: deviceName(macKey.publicKey))
            let s2 = Self.s2(r.rid)
            try spawnServe(r, extra: ["lock": raw, "s2": b64u(s2)])
            printUnlockLink(r)
        } catch { Client.finish(error) }
    }

    /// phone-remove: KS_LOCK 에서 phone 항목(폰 승인 등록)을 뺀다(보안을 낮추지 않으므로 Touch ID 없음).
    /// 잠금을 쓰지 않으면 임시 잠금용 등록(phone-hold.json)을 지운다
    static func cmdRemove() -> Never {
        if case .absent = Client.readLockRaw() {
            cancelPending()
            print(HoldPhone.remove() ? L("폰 승인 등록을 지웠습니다", "Removed the phone approval registration")
                                     : L("폰 승인이 등록돼 있지 않습니다", "Phone approval is not registered"))
            exit(0)
        }
        let (raw, lock) = lockRaw()
        // 기다리는 요청(등록 · 잠금 해제)도 취소한다. 늦게 온 응답이 등록을 되살리거나 키링을 열지 않게
        cancelPending()
        guard lock.phone != nil else { print(L("폰 승인이 등록돼 있지 않습니다", "Phone approval is not registered")); exit(0) }
        var next = lock
        next.phone = nil
        if let why = saveLock(expect: raw, next: next) { fail(L("폰 승인 등록을 지우지 못했습니다: ", "Could not remove the phone approval registration: ") + why, 1) }
        print(L("폰 승인 등록을 지웠습니다", "Removed the phone approval registration"))
        exit(0)
    }

    /// phone-wait [초]: 마지막 요청의 결과를 기다린다. 0 성공, 6 거부 · 시간 초과, 1 그 밖의 실패
    static func cmdWait(_ a: [String]) -> Never {
        let limit = a.first.flatMap { Int($0) } ?? (waitSec + 10)
        let end = Date().addingTimeInterval(TimeInterval(max(0, limit)))
        while true {
            guard let s = readState() else { fail(L("기다리는 폰 요청이 없습니다", "No phone request is pending"), 1) }
            let state = s["state"] as? String ?? ""
            let msg = s["msg"] as? String ?? ""
            if state == "ok" { print(msg); exit(0) }
            if state == "fail" { fail(msg, 6) }
            let exp = (s["exp"] as? Int) ?? 0
            if Agent.now() > exp + 15 {
                fail(L("폰 응답을 시간 안에 받지 못했습니다", "No phone response arrived in time"), 6)
            }
            if Date() >= end { fail(L("아직 폰 응답을 기다리는 중입니다", "Still waiting for the phone response"), 6) }
            usleep(300_000)
        }
    }

    /// phone-serve(분리 실행): 표준 입력 JSON 을 받아 폰 응답을 기다리고 처리한다
    static func serve() -> Never {
        guard let o = try? JSONSerialization.jsonObject(with: readStdin()) as? [String: Any],
              let op = o["op"] as? String, let id = o["rid"] as? String, let rid = fromB64u(id),
              let relay = o["relay"] as? String, let exp = o["exp"] as? Int,
              let ephHex = o["eph"] as? String, let ephB = Vault.fromHex(ephHex),
              let eph = try? P256.KeyAgreement.PrivateKey(rawRepresentation: ephB) else { exit(1) }
        // hold: 임시 잠금용(HoldPhone, KS_LOCK 없음). 아니면 요청 때의 KS_LOCK 원문이 있어야 한다
        let hold = o["hold"] as? Bool == true
        let raw = o["lock"] as? String ?? ""
        let lock: LockFile? = hold ? nil : (try? LockFile.decode(Data(raw.utf8)))
        guard hold || lock != nil, !(hold && op == "cfg") else { exit(1) }
        signal(SIGPIPE, SIG_IGN)
        var body: [String: String]?
        while body == nil && Agent.now() < exp {
            guard current(id) else { exit(0) }
            let left = TimeInterval(exp - Agent.now())
            if let d = relayFetch(relay, timeout: min(30, max(1, left))) {
                body = openResponse(d, eph: eph, rid: rid, op: op)
            } else {
                usleep(200_000)
            }
        }
        guard let b = body else {
            finishState(id, op, ok: false, L("폰 응답을 시간 안에 받지 못했습니다", "No phone response arrived in time"))
            exit(0)
        }
        // 기다리는 사이 [나중에]로 취소했거나 새 요청이 왔으면 응답을 적용하지 않는다
        guard current(id) else { exit(0) }
        let (ok, msg): (Bool, String)
        if let lock = lock {
            switch op {
            case "reg": (ok, msg) = finishReg(o, lock: lock, raw: raw, body: b)
            case "cfg": (ok, msg) = finishSettings(o, lock: lock, raw: raw, body: b)
            default: (ok, msg) = finishUnlock(o, lock: lock, raw: raw, body: b)
            }
        } else {
            (ok, msg) = op == "reg" ? finishHoldReg(o, body: b) : finishHoldUnlock(o, body: b)
        }
        finishState(id, op, ok: ok, msg)
        exit(0)
    }

    static func finishReg(_ o: [String: Any], lock: LockFile, raw: String, body b: [String: String]) -> (Bool, String) {
        guard let cred = b["cred"], fromB64u(cred) != nil, cred.count <= 1400,
              let p1 = b["p1"].flatMap(fromB64u), p1.count == 32,
              let mkHex = o["mk"] as? String, let mkB = Vault.fromHex(mkHex), mkB.count == 32,
              let s1 = o["s1"] as? String, let se = o["se"] as? String, let page = o["page"] as? String else {
            return (false, L("폰 등록 응답 형식 오류", "Malformed phone registration response"))
        }
        let mk = SymmetricKey(data: mkB)
        guard lock.macValid(mk: mk) else { return (false, L("잠금 설정이 변조됨", "The lock settings were tampered with")) }
        do {
            let macKey = try loadMacKey(se)
            let w = try wrap(mk: mk, macPub: macKey.publicKey, prf: p1)
            var next = lock
            next.phone = LockFile.Phone(cred: cred, s1: s1, se: se, wepk: w.wepk, box: w.box, page: page)
            if let why = saveLock(expect: raw, next: next) {
                return (false, L("폰 승인 등록을 저장하지 못했습니다: ", "Could not save the phone approval registration: ") + why)
            }
            // 저장하는 사이(sync.lock 대기 포함) [나중에]로 취소됐으면 등록을 되돌린다
            if !current(o["rid"] as? String ?? ""), let nd = try? next.encode(), let ns = String(data: nd, encoding: .utf8) {
                _ = saveLock(expect: ns, next: lock)
                return (false, L("폰 승인을 등록하지 않았습니다", "Phone approval was not registered"))
            }
            return (true, L("폰 승인을 등록했습니다 (패스키 \(cred.prefix(8)))", "Registered phone approval (passkey \(cred.prefix(8)))"))
        } catch {
            return (false, L("폰 승인을 등록하지 못했습니다: ", "Could not register phone approval: ") + "\(error)")
        }
    }

    static func finishUnlock(_ o: [String: Any], lock: LockFile, raw: String, body b: [String: String]) -> (Bool, String) {
        guard let ph = lock.phone, b["cred"] == ph.cred,
              let p1 = b["p1"].flatMap(fromB64u), let p2 = b["p2"].flatMap(fromB64u), p1.count == 32, p2.count == 32,
              let s2 = o["s2"] as? String else {
            return (false, L("폰 승인 응답 형식 오류", "Malformed phone approval response"))
        }
        guard let macKey = try? loadMacKey(ph.se), let mk = unwrap(ph, macKey: macKey, prf: p1) else {
            return (false, L("폰 승인 값으로 마스터 키를 열지 못했습니다", "Could not open the master key with the phone approval"))
        }
        // 폰 경로로 연 키가 실제 마스터 키인지 설정 HMAC 으로 확인한다(phone 항목을 바꿔 끼운 경우 여기서 멈춤)
        guard lock.macValid(mk: mk) else { return (false, L("잠금 설정이 변조됨", "The lock settings were tampered with")) }
        // 요청 뒤 등록을 지웠거나 다시 등록했으면(잠금 끄기 · 초기화 포함) 예전 등록의 승인은 쓰지 않는다
        guard case .found(_, let use) = Client.readLockRaw(), let cp = use.phone, cp.cred == ph.cred, cp.s1 == ph.s1,
              use.macValid(mk: mk) else {
            return (false, L("요청 뒤 폰 승인 등록이 바뀌어 이 승인은 쓸 수 없습니다", "The phone approval registration changed after the request; this approval cannot be used"))
        }
        do {
            try startLocked(mk: mk, lock: use)
        } catch ClientError.failed(let m, _) {
            return (false, m)
        } catch {
            return (false, "\(error)")
        }
        // salt 교체: 다음 salt(p2)로 다시 감싼다. 지난 PRF 값은 이후 쓸 수 없다
        var note = ""
        if let w = try? wrap(mk: mk, macPub: macKey.publicKey, prf: p2) {
            var next = lock
            next.phone?.s1 = s2; next.phone?.wepk = w.wepk; next.phone?.box = w.box
            if saveLock(expect: raw, next: next) != nil {
                note = L(" (salt 교체를 저장하지 못함, 다음에 다시 교체)", " (could not save the salt rotation; it rotates next time)")
            }
        }
        return (true, L("폰 승인으로 키링 잠금을 해제했습니다", "Unlocked the keyring with phone approval") + note)
    }

    // MARK: 잠금 설정 변경

    /// 시간 표기: 1d2h30m · 6h · 45m · 0 · off(0 은 사용 안 함). 30일 이하. 형식이 틀리면 nil
    static func parseDuration(_ s: String) -> Int? {
        if s == "0" || s == "off" { return 0 }
        guard let re = try? NSRegularExpression(pattern: "^(?:(\\d{1,3})d)?(?:(\\d{1,4})h)?(?:(\\d{1,6})m)?$"),
              let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)), !s.isEmpty else { return nil }
        var total = 0
        for (i, unit) in [86_400, 3_600, 60].enumerated() {
            if let r = Range(m.range(at: i + 1), in: s), let n = Int(s[r]) { total += n * unit }
        }
        return total > 0 && total <= Vault.maxSec ? total : nil
    }

    /// 사람이 읽는 시간. 0 은 사용 안 함
    static func durationText(_ sec: Int) -> String {
        if sec <= 0 { return L("사용 안 함", "off") }
        let d = sec / 86_400, h = sec % 86_400 / 3_600, m = sec % 3_600 / 60
        var parts: [String] = []
        if d > 0 { parts.append(L("\(d)일", "\(d)d")) }
        if h > 0 { parts.append(L("\(h)시간", "\(h)h")) }
        if m > 0 || parts.isEmpty { parts.append(L("\(max(1, m))분", "\(max(1, m))m")) }
        return parts.joined(separator: " ")
    }

    static func settingsText(idle: Int, max: Int) -> String {
        L("마지막 사용 후 \(durationText(idle)), 최대 유지 \(durationText(max))",
          "after last use \(durationText(idle)), max hold \(durationText(max))")
    }

    static func u32(_ v: Int) -> Data {
        let e = UInt32(truncatingIfNeeded: v)
        return Data([UInt8(e >> 24), UInt8((e >> 16) & 0xff), UInt8((e >> 8) & 0xff), UInt8(e & 0xff)])
    }

    /// phone-settings [--idle DUR] [--max DUR]: 잠금 시간 설정을 바꾸는 폰 승인 링크를 출력한다. 승인 페이지에 바뀌는 값이 보이고,
    /// 지문으로 승인하면 대기 프로세스가 새 설정을 저장한다(Touch ID 로 저장하는 잠금 탭과 같은 수준의 사람 확인). 결과는 phone-wait.
    /// 값은 사용자가 정한 것만 넣는다. 주지 않은 칸은 지금 값을 유지한다
    static func cmdSettings(_ a: [String]) -> Never {
        let usage = L("사용법: keyring phone-settings [--idle 시간] [--max 시간] (시간: 1d2h30m · 6h · 45m · 0(사용 안 함))",
                      "Usage: keyring phone-settings [--idle DUR] [--max DUR] (DUR: 1d2h30m · 6h · 45m · 0 (off))")
        var idleArg: Int?, maxArg: Int?
        var i = 0
        while i < a.count {
            guard i + 1 < a.count, let v = parseDuration(a[i + 1]) else { fail(usage, 2) }
            switch a[i] {
            case "--idle" where idleArg == nil: idleArg = v
            case "--max" where maxArg == nil: maxArg = v
            default: fail(usage, 2)
            }
            i += 2
        }
        guard idleArg != nil || maxArg != nil else { fail(usage, 2) }
        let (raw, lock) = lockRaw()
        guard let ph = lock.phone else {
            fail(L("폰 승인이 등록돼 있지 않습니다. Mac 앞에서 셋업 창의 잠금 탭으로 바꾸십시오.",
                   "Phone approval is not registered. Change the settings at the Mac in the setup window's Lock tab."), 1)
        }
        let cur = lock.settings
        let idle = idleArg ?? cur.idleSec, maxS = maxArg ?? cur.maxSec
        guard idle > 0 || maxS > 0 else {
            fail(L("마지막 사용 후와 최대 유지를 모두 끌 수는 없습니다", "After last use and max hold cannot both be off"), 2)
        }
        if idle == cur.idleSec && maxS == cur.maxSec {
            print(L("이미 같은 설정입니다: ", "Already set: ") + settingsText(idle: idle, max: maxS))
            exit(0)
        }
        do {
            let macKey = try loadMacKey(ph.se)
            guard let s1 = fromB64u(ph.s1), s1.count == 32, validPage(ph.page) else {
                throw ClientError.failed(L("폰 승인 설정 형식 오류", "Malformed phone approval settings"), 1)
            }
            let cfg = u32(cur.idleSec) + u32(cur.maxSec) + u32(idle) + u32(maxS)
            let r = try makeRequest(page: ph.page, op: "cfg", s1: s1, name: deviceName(macKey.publicKey), cfg: cfg)
            try spawnServe(r, extra: ["lock": raw, "s2": b64u(s2(r.rid)), "idle": idle, "max": maxS])
            print(L("잠금 설정 변경: ", "Lock settings change: ") + settingsText(idle: cur.idleSec, max: cur.maxSec) + " -> " + settingsText(idle: idle, max: maxS))
            print(L("폰 승인 링크(\(minutes(waitSec))분 안에 폰에서 열고 바뀌는 설정을 확인한 뒤 지문으로 승인):",
                    "Phone approval link (open it on the phone within \(minutes(waitSec)) min, check the new settings, then approve with the fingerprint):"))
            print(r.url)
            print(L("링크를 사용자에게 먼저 전달하십시오. 결과 확인: lock.sh phone wait (백그라운드로 실행)", "Pass the link to the user first. Check the result: lock.sh phone wait (run in the background)"))
            exit(0)
        } catch { Client.finish(error) }
    }

    /// 설정 변경 승인 처리. 폰 응답에는 승인한 값(idle · max)이 함께 와야 하고 요청 값과 같아야 한다.
    /// 요청 뒤 KS_LOCK 이 바뀌었으면(다른 설정 변경 · 등록 변경 · salt 교체) 저장하지 않는다
    static func finishSettings(_ o: [String: Any], lock: LockFile, raw: String, body b: [String: String]) -> (Bool, String) {
        guard let ph = lock.phone, b["cred"] == ph.cred,
              let p1 = b["p1"].flatMap(fromB64u), let p2 = b["p2"].flatMap(fromB64u), p1.count == 32, p2.count == 32,
              let s2 = o["s2"] as? String, let idle = o["idle"] as? Int, let maxS = o["max"] as? Int,
              idle >= 0, maxS >= 0, idle <= Vault.maxSec, maxS <= Vault.maxSec else {
            return (false, L("폰 승인 응답 형식 오류", "Malformed phone approval response"))
        }
        guard b["idle"] == String(idle), b["max"] == String(maxS) else {
            return (false, L("폰에서 승인한 값이 요청과 달라 저장하지 않았습니다", "The values approved on the phone differ from the request; nothing was saved"))
        }
        guard let macKey = try? loadMacKey(ph.se), let mk = unwrap(ph, macKey: macKey, prf: p1) else {
            return (false, L("폰 승인 값으로 마스터 키를 열지 못했습니다", "Could not open the master key with the phone approval"))
        }
        guard lock.macValid(mk: mk) else { return (false, L("잠금 설정이 변조됨", "The lock settings were tampered with")) }
        guard case .found(let curRaw, _) = Client.readLockRaw(), curRaw == raw else {
            return (false, L("요청 뒤 잠금 설정이 바뀌어 이 승인은 쓸 수 없습니다", "The lock settings changed after the request; this approval cannot be used"))
        }
        var next = lock
        next.settings = .init(idleSec: idle, maxSec: maxS)
        next.mac = next.computeMac(mk: mk)
        // salt 교체: 다음 salt(p2)로 다시 감싼다(잠금 해제와 같음)
        guard let w = try? wrap(mk: mk, macPub: macKey.publicKey, prf: p2) else {
            return (false, L("폰 승인 사본을 다시 감싸지 못했습니다", "Could not rewrap the phone approval copy"))
        }
        next.phone?.s1 = s2; next.phone?.wepk = w.wepk; next.phone?.box = w.box
        if let why = saveLock(expect: raw, next: next) {
            return (false, L("잠금 설정을 저장하지 못했습니다: ", "Could not save the lock settings: ") + why)
        }
        // 열려 있는 상주 프로그램은 새 설정으로 다시 시작한다(잠금 탭 [저장]과 같음). 잠겨 있거나 없으면 다음 잠금 해제부터 적용한다
        var applied = L(" (다음 잠금 해제부터 적용)", " (applies from the next unlock)")
        if let st = Client.ping(), !Client.isLocked(st) {
            do {
                try Client.start(mk: mk, idleSec: idle, maxSec: maxS, exempt: next.exempt ?? [])
                applied = L(" (열려 있는 키링에 적용)", " (applied to the unlocked keyring)")
            } catch {
                applied = L(" (저장했으나 열려 있는 키링에 적용하지 못함, 다음 잠금 해제부터 적용)", " (saved, but not applied to the unlocked keyring; applies from the next unlock)")
            }
        }
        return (true, L("잠금 설정을 바꿨습니다: ", "Changed the lock settings: ") + settingsText(idle: idle, max: maxS) + applied)
    }

    /// unlock.lock 안에서, 풀린 상주 프로그램이 없으면 상주 프로그램을 시작한다(Touch ID 로 먼저 열렸으면 그대로, 잠긴 상주 프로그램은 바꿈)
    static func startLocked(mk: SymmetricKey, lock: LockFile) throws {
        Agent.ensureConfDir()
        let lfd = Darwin.open(Wrap.confDir() + "/unlock.lock", O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        guard lfd >= 0 else { throw ClientError.failed(L("unlock.lock 을 열지 못했습니다", "Could not open unlock.lock"), 1) }
        defer { close(lfd) }
        while flock(lfd, LOCK_EX) != 0 && errno == EINTR {}
        if let s = Client.ping(), !Client.isLocked(s) { return } // 잠긴 상주 프로그램은 start 가 quit 으로 끝내고 새로 띄운다
        try Client.start(mk: mk, idleSec: lock.settings.idleSec, maxSec: lock.settings.maxSec, exempt: lock.exempt ?? [])
        Client.afterUnlock()
    }
}
