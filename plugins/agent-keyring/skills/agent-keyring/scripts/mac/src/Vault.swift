import Foundation
import CryptoKit

/// 값 봉인 · 열기 · 설정 HMAC · KS_LOCK JSON.
/// 리눅스 linux/lib/vault.js 와 바이트 단위로 같은 형식이다.
enum VaultError: Error {
    case tampered
}

enum Vault {
    static let seal_prefix = "ks1:"
    static let maxSec = 2_592_000 // 30일
    static let aadHead = "agent-keyring/ks1"

    static func isSealed(_ s: String) -> Bool { s.hasPrefix(seal_prefix) }

    /// AAD = agent-keyring/ks1 \0 이름 \0 사용자 \0 사이트
    static func aad(_ name: String, _ user: String, _ site: String) -> Data {
        Data("\(aadHead)\u{0}\(name)\u{0}\(user)\u{0}\(site)".utf8)
    }

    static func newMasterKey() -> SymmetricKey { SymmetricKey(size: .bits256) }

    /// ks1: + base64(nonce 12 | 암호문 | 태그 16)
    static func seal(mk: SymmetricKey, name: String, user: String, site: String, pw: String) throws -> String {
        let box = try AES.GCM.seal(Data(pw.utf8), using: mk, nonce: AES.GCM.Nonce(), authenticating: aad(name, user, site))
        guard let combined = box.combined else { throw VaultError.tampered }
        return seal_prefix + combined.base64EncodedString()
    }

    /// 키 · 이름 · 사용자 · 사이트 중 하나라도 다르거나 값이 바뀌면 VaultError.tampered
    static func open(mk: SymmetricKey, name: String, user: String, site: String, value: String) throws -> String {
        guard isSealed(value),
              let raw = Data(base64Encoded: String(value.dropFirst(seal_prefix.count))),
              raw.count >= 28,
              let box = try? AES.GCM.SealedBox(combined: raw),
              let plain = try? AES.GCM.open(box, using: mk, authenticating: aad(name, user, site)),
              let s = String(data: plain, encoding: .utf8)
        else { throw VaultError.tampered }
        return s
    }

    /// 설정 변조 방지 값. HMAC-SHA256(mk, {"idleSec":N,"maxSec":M,"kind":"<kind>"}) 의 hex.
    /// 잠금 제외 항목이 있으면 {"idleSec":N,"maxSec":M,"kind":"<kind>","exempt":["A","B"]}(이름순). 없으면 예전 형식 그대로(예전 HMAC 유지)
    static func settingsMac(mk: SymmetricKey, idleSec: Int, maxSec: Int, kind: String, exempt: [String] = []) -> String {
        var canon = "{\"idleSec\":\(idleSec),\"maxSec\":\(maxSec),\"kind\":\(jsonString(kind))"
        if !exempt.isEmpty { canon += ",\"exempt\":[" + exempt.map(jsonString).joined(separator: ",") + "]" }
        canon += "}"
        let mac = HMAC<SHA256>.authenticationCode(for: Data(canon.utf8), using: mk)
        return mac.map { String(format: "%02x", $0) }.joined()
    }

    private static func jsonString(_ s: String) -> String {
        guard let d = try? JSONSerialization.data(withJSONObject: [s], options: []),
              let t = String(data: d, encoding: .utf8) else { return "\"\"" }
        return String(t.dropFirst().dropLast())
    }

    /// 잠금 제외 이름 규칙(일반 항목 이름, KS_ 내부 항목 제외)
    static func exemptNameValid(_ n: String) -> Bool {
        !n.isEmpty && n.count <= 200 && !n.hasPrefix("KS_") && n.unicodeScalars.allSatisfy { ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "_" }
    }

    /// 잠금 제외 목록 정규화: 중복 제거 · 이름순. 비면 nil(KS_LOCK JSON 에 넣지 않음)
    static func normExempt(_ names: [String]) -> [String]? {
        let u = Array(Set(names)).sorted()
        return u.isEmpty ? nil : u
    }

    static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

    static func fromHex(_ s: String) -> Data? {
        guard s.count % 2 == 0 else { return nil }
        var out = Data(); var i = s.startIndex
        while i < s.endIndex {
            let j = s.index(i, offsetBy: 2)
            guard let b = UInt8(s[i..<j], radix: 16) else { return nil }
            out.append(b); i = j
        }
        return out
    }
}

/// 키체인 KS_LOCK 의 평문 JSON.
/// kind "se": se · pub · wrap{epk, box}. kind "test"(시험 빌드 전용): wrap.box 만 쓴다.
/// phone(선택): 폰 지문 잠금 해제로 감싼 두 번째 사본(Phone.swift). 없으면 JSON 에 넣지 않는다(예전 형식 그대로).
/// phone 은 설정 HMAC 에 넣지 않는다. 바꿔 끼운 phone 항목으로 연 키는 HMAC 확인(macValid)에서 걸린다
struct LockFile: Codable, Equatable {
    struct Wrap: Codable, Equatable {
        var epk: String?
        var box: String
    }
    struct Settings: Codable, Equatable {
        var idleSec: Int
        var maxSec: Int
    }
    /// cred · s1 은 base64url(WebAuthn), se · wepk · box 는 base64. page 는 등록한 승인 페이지(패스키의 RP 가 이 주소의 도메인)
    struct Phone: Codable, Equatable {
        var cred: String
        var s1: String
        var se: String
        var wepk: String
        var box: String
        var page: String
    }
    var v: Int
    var kind: String
    var se: String?
    var pub: String?
    var wrap: Wrap
    var settings: Settings
    var mac: String
    var phone: Phone? = nil
    /// 잠금 제외 항목 이름(이름순, 비면 넣지 않음). 설정 HMAC 에 들어간다. 이 기기에만 있고 동기화하지 않는다
    var exempt: [String]? = nil

    static func decode(_ data: Data) throws -> LockFile {
        let f = try JSONDecoder().decode(LockFile.self, from: data)
        guard f.v == 1, f.kind == "se" || f.kind == "test" else { throw VaultError.tampered }
        return f
    }

    func encode() throws -> Data {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try e.encode(self)
    }

    /// 지금 settings · exempt 의 HMAC
    func computeMac(mk: SymmetricKey) -> String {
        Vault.settingsMac(mk: mk, idleSec: settings.idleSec, maxSec: settings.maxSec, kind: kind, exempt: exempt ?? [])
    }

    /// settings · exempt 가 mac 과 맞는지
    func macValid(mk: SymmetricKey) -> Bool {
        computeMac(mk: mk) == mac
    }
}
