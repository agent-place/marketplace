import Foundation
import CryptoKit

// keyring 명령 분기.

func fail(_ msg: String, _ code: Int32) -> Never {
    FileHandle.standardError.write(Data((msg + "\n").utf8))
    exit(code)
}

func readStdin() -> Data { FileHandle.standardInput.readDataToEndOfFile() }

#if KS_TEST
/// 시험 빌드 전용. 표준 입력 JSON:
///  - 배열 [{mk,name,user,site,pw}] -> 봉인한 값의 JSON 배열
///  - {mk,name,user,site,value} -> 평문 출력(변조는 종료 코드 3)
///  - {op:"mac",mk,idleSec,maxSec,kind[,exempt]} -> 설정 HMAC hex
func testVault() -> Never {
    guard let json = try? JSONSerialization.jsonObject(with: readStdin()) else { fail("입력 JSON 오류", 1) }
    func key(_ o: [String: Any]) -> SymmetricKey {
        guard let h = o["mk"] as? String, let d = Vault.fromHex(h), d.count == 32 else { fail("mk 오류", 1) }
        return SymmetricKey(data: d)
    }
    func str(_ o: [String: Any], _ k: String) -> String { (o[k] as? String) ?? "" }
    if let arr = json as? [[String: Any]] {
        var out: [String] = []
        for o in arr {
            guard let s = try? Vault.seal(mk: key(o), name: str(o, "name"), user: str(o, "user"), site: str(o, "site"), pw: str(o, "pw")) else { fail("봉인 오류", 1) }
            out.append(s)
        }
        let d = try! JSONSerialization.data(withJSONObject: out, options: [.withoutEscapingSlashes])
        FileHandle.standardOutput.write(d)
        exit(0)
    }
    guard let o = json as? [String: Any] else { fail("입력 형식 오류", 1) }
    if str(o, "op") == "mac" {
        let m = Vault.settingsMac(mk: key(o), idleSec: (o["idleSec"] as? Int) ?? 0, maxSec: (o["maxSec"] as? Int) ?? 0, kind: str(o, "kind"),
                                exempt: (o["exempt"] as? [String]) ?? [])
        FileHandle.standardOutput.write(Data(m.utf8))
        exit(0)
    }
    do {
        let p = try Vault.open(mk: key(o), name: str(o, "name"), user: str(o, "user"), site: str(o, "site"), value: str(o, "value"))
        FileHandle.standardOutput.write(Data(p.utf8))
        exit(0)
    } catch {
        fail("항목이 변조됨", 3)
    }
}
#endif

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
#if KS_TEST
case "test-vault":
    testVault()
case "test-wrap":
    testWrap(Array(args.dropFirst()))
case "test-settings":
    guard Client.call(["op": "test-settings"]) != nil else { fail("상주 프로그램 없음", 1) }
    exit(0)
case "test-keep":
    guard Client.call(["op": "test-keep"]) != nil else { fail("상주 프로그램 없음", 1) }
    exit(0)
case "test-menu":
    guard let r = Client.call(["op": "test-menu"]), let t = r["titles"] as? [String] else { fail("상주 프로그램 없음", 1) }
    if args.dropFirst().first == "--icon" { print(r["icon"] as? String ?? ""); exit(0) }
    if args.dropFirst().first == "--warn" { print(r["warn"] as? String ?? ""); exit(0) }
    if args.dropFirst().first == "--tip" { print(r["tip"] as? String ?? ""); exit(0) }
    for x in t { print(x) }
    exit(0)
#endif
case "check":
    print(Wrap.check(stdin: readStdin()))
case "open":
    Client.cmdOpen(Array(args.dropFirst()))
case "seal":
    Client.cmdSeal(Array(args.dropFirst()))
case "request":
    Client.cmdRequest(Array(args.dropFirst()))
case "status":
    Client.cmdStatus()
case "lock":
    Client.cmdLock()
case "quit":
    Client.cmdQuit()
case "unlock":
    Client.cmdUnlock()
case "hold-release":
    Hold.cmdRelease(Array(args.dropFirst()))
case "enable":
    Client.cmdEnable()
case "settings":
    Client.cmdSettings()
case "serve":
    AgentServer.serve()
case "phone-add":
    PhoneUnlock.cmdAdd(Array(args.dropFirst()))
case "phone-unlock":
    PhoneUnlock.cmdUnlock()
case "phone-settings":
    PhoneUnlock.cmdSettings(Array(args.dropFirst()))
case "phone-remove":
    PhoneUnlock.cmdRemove()
case "phone-cancel":
    PhoneUnlock.cmdCancel(Array(args.dropFirst()))
case "phone-wait":
    PhoneUnlock.cmdWait(Array(args.dropFirst()))
case "phone-serve":
    PhoneUnlock.serve()
default:
    fail("알 수 없는 명령: \(args.first ?? "")", 2)
}
