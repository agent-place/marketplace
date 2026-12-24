import Foundation
import AppKit

// 메뉴 막대 아이콘과 메뉴(serve 프로세스, 메인 스레드).
//  - 아이콘: 풀림 key.2.on.ring.fill, 잠김 key.2.on.ring(기호가 없으면 key.fill · key)
//  - 풀림 첫 줄: 잠금 해제됨 · <남은 시간> 뒤 잠김 (남은 시간 = min(유휴 만료, 최대 만료). 1분 미만은 초)
//  - 아이콘에 마우스를 올리면 도움말 풍선에 남은 시간을 초 단위까지 보인다(올려 둔 동안 1초마다 갱신)
//  - 잠금 경고: 다음 잠금까지 60초 이하면 아이콘이 0.5초 간격으로 깜빡인다(동작 줄이기면 주황 아이콘 고정).
//    곧 올 잠금이 유휴 잠금이면 계속 쓰기(유휴 시간을 다시 셈)를 보인다. 최대 시간은 미루지 않는다
//  - 잠김: 잠김 · <원인> <HH:mm>, 잠금 해제…(Touch ID), 최근 요청(지우지 않음), 설정…
//  - 모든 상태: 키링 끝내기(상주 프로그램 종료)
//  - 최근 요청 5개: <이름> · <프로그램> · <HH:mm> (최신 먼저)
//  - 지금 잠그기: 즉시 잠금(lockDown "lock", 상주 프로그램은 남음), 설정…: bw.js setup(잠금 탭)
// 상태는 상주 프로그램의 직렬 큐 q 에서만 읽고 바꾼다. AppKit 작업은 메인 스레드에서 한다.

final class MenuBar: NSObject, NSMenuDelegate {
    static let recentShown = 5
    unowned let server: AgentServer
    let item: NSStatusItem
    let menu = NSMenu()
    static let iconOpen = "key.2.on.ring.fill"
    static let iconLocked = "key.2.on.ring"
    /// 지금 쓰는 기호 이름(시험용 확인)
    var iconName = ""
    /// 잠금 경고 시작(다음 잠금까지 남은 초)
    static let warnSec = 60
    /// 잠금 경고 표시: ""(없음) · "blink"(깜빡임) · "steady"(동작 줄이기, 주황 아이콘). 시험용 확인
    var warnMode = ""
    /// 경고 전에는 경고 시작 시각에 한 번, 경고 중에는 0.5초마다
    var warnTimer: Timer?
    var dim = false
    /// 마우스를 올려 둔 동안 1초마다 도움말 풍선을 갱신한다
    var hoverTimer: Timer?

    init(server: AgentServer) {
        self.server = server
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        super.init()
        menu.delegate = self
        menu.autoenablesItems = false
        item.menu = menu
        update()
        // 마우스 올림 · 내림을 받는다(도움말 풍선의 초 단위 남은 시간)
        if let b = item.button {
            b.addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil))
        }
        // 남은 시간은 1분마다 갱신(메뉴를 열 때도 갱신한다)
        let t = Timer(timeInterval: 60, repeats: true) { [weak self] _ in self?.update() }
        RunLoop.main.add(t, forMode: .common)
    }

    // MARK: 문구

    /// 남은 시간 표기. 한국어 `N일 N시간` · `N시간 N분` · `N분`, 영문 `Nd Nh` · `Nh Nm` · `Nm`
    static func remaining(_ sec: Int, korean: Bool) -> String {
        let s = max(0, sec)
        if s < 60 { return korean ? "\(s)초" : "\(s)s" }
        let d = s / 86400, h = s % 86400 / 3600
        if d > 0 { return korean ? "\(d)일 \(h)시간" : "\(d)d \(h)h" }
        let m = s % 3600 / 60
        if h > 0 { return korean ? "\(h)시간 \(m)분" : "\(h)h \(m)m" }
        let n = max(1, (s + 59) / 60)
        return korean ? "\(n)분" : "\(n)m"
    }

    /// 초 단위까지의 남은 시간. 한국어 `N일 N시간 N분 N초`, 영문 `Nd Nh Nm Ns`(앞의 0 단위는 뺀다)
    static func remainingExact(_ sec: Int, korean: Bool) -> String {
        let s = max(0, sec)
        let d = s / 86400, h = s % 86400 / 3600, m = s % 3600 / 60, x = s % 60
        var p: [String] = []
        if d > 0 { p.append(korean ? "\(d)일" : "\(d)d") }
        if d > 0 || h > 0 { p.append(korean ? "\(h)시간" : "\(h)h") }
        if d > 0 || h > 0 || m > 0 { p.append(korean ? "\(m)분" : "\(m)m") }
        p.append(korean ? "\(x)초" : "\(x)s")
        return p.joined(separator: " ")
    }

    /// 도움말 풍선 문구: 풀림이면 초 단위 남은 시간, 잠김이면 메뉴 첫 줄과 같다
    func tipText() -> String {
        let (locked, left): (Bool, Int) = server.q.sync { (server.locked, server.deadline() - Agent.now()) }
        if locked { return MenuBar.lockedHeadline(Agent.lastExit()) }
        let r = MenuBar.remainingExact(left, korean: Wrap.korean())
        return L("잠금 해제됨 · \(r) 뒤 잠김", "Unlocked · locks in \(r)")
    }

    func refreshTip() { item.button?.toolTip = tipText() }

    @objc func mouseEntered(_ event: NSEvent) {
        refreshTip()
        hoverTimer?.invalidate()
        let t = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.refreshTip() }
        RunLoop.main.add(t, forMode: .common)
        hoverTimer = t
    }

    @objc func mouseExited(_ event: NSEvent) {
        hoverTimer?.invalidate()
        hoverTimer = nil
    }

    static func headline(remaining sec: Int) -> String {
        let r = remaining(sec, korean: Wrap.korean())
        return L("잠금 해제됨 · \(r) 뒤 잠김", "Unlocked · locks in \(r)")
    }

    /// 잠김 원인 문구(lock.sh status 와 같은 낱말)
    static func reasonText(_ r: String) -> String {
        switch r {
        case "idle": return L("미사용 시간 초과", "idle time exceeded")
        case "max": return L("최대 시간 도달", "maximum time reached")
        case "lock": return L("지금 잠그기", "Lock Now")
        case "sleep": return L("잠자기", "sleep")
        case "screen": return L("화면 잠금", "screen lock")
        case "switch": return L("사용자 전환", "user switch")
        case "signal": return L("종료 신호", "termination signal")
        case "quit": return L("키링 끝내기", "Quit Keyring")
        default: return L("강제 종료됨", "killed")
        }
    }

    static func lockedHeadline(_ e: (reason: String, at: Int)?) -> String {
        guard let e = e else { return L("잠김", "Locked") }
        return L("잠김 · \(reasonText(e.reason)) \(hhmm(e.at))", "Locked · \(reasonText(e.reason)) \(hhmm(e.at))")
    }

    static func hhmm(_ at: Int) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        return f.string(from: Date(timeIntervalSince1970: TimeInterval(at)))
    }

    static func recentLine(_ e: [String: Any]) -> String {
        "\(e["name"] as? String ?? "") · \(e["proc"] as? String ?? "") · \(hhmm(e["at"] as? Int ?? 0))"
    }

    // MARK: 메뉴

    /// 상태 스냅샷(q). 잠김 여부, 남은 초, 다음 잠금이 유휴 잠금인지, 최근 요청(최신 먼저)
    func snapshot() -> (Bool, Int, Bool, [[String: Any]]) {
        server.q.sync {
            (server.locked, server.deadline() - Agent.now(), server.nextLock()?.idle ?? false,
             Array(server.recent.suffix(MenuBar.recentShown).reversed()))
        }
    }

    /// 시스템 설정 손쉬운 사용의 동작 줄이기
    static func reduceMotion() -> Bool {
        #if KS_TEST
        // 시험 빌드 전용: 동작 줄이기를 흉내 낸다
        if FileManager.default.fileExists(atPath: Wrap.confDir() + "/test-reduce-motion") { return true }
        #endif
        return NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    /// 잠금 경고를 켜거나 끈다. 경고 전이면 경고 시작 시각에 다시 갱신하도록 맞춘다
    func applyWarn(locked: Bool, left: Int) {
        warnTimer?.invalidate()
        warnTimer = nil
        dim = false
        item.button?.alphaValue = 1
        guard !locked, left <= MenuBar.warnSec else {
            warnMode = ""
            item.button?.contentTintColor = nil
            if !locked {
                let t = Timer(timeInterval: TimeInterval(left - MenuBar.warnSec), repeats: false) { [weak self] _ in self?.update() }
                RunLoop.main.add(t, forMode: .common)
                warnTimer = t
            }
            return
        }
        if MenuBar.reduceMotion() {
            warnMode = "steady"
            item.button?.contentTintColor = .systemOrange
        } else {
            warnMode = "blink"
            item.button?.contentTintColor = nil
        }
        let t = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.warnTick() }
        RunLoop.main.add(t, forMode: .common)
        warnTimer = t
    }

    /// 경고 중 0.5초마다: 경고가 끝났으면(잠김 · 사용으로 밀림) 전체 갱신, 아니면 깜빡이고 열린 메뉴의 첫 줄(남은 초)을 바꾼다
    func warnTick() {
        let (locked, left): (Bool, Int) = server.q.sync { (server.locked, server.deadline() - Agent.now()) }
        if locked || left > MenuBar.warnSec { update(); return }
        if warnMode == "blink" {
            dim.toggle()
            item.button?.alphaValue = dim ? 0.25 : 1
        }
        menu.items.first?.title = MenuBar.headline(remaining: left)
    }

    func setIcon(locked: Bool) {
        let want = locked ? MenuBar.iconLocked : MenuBar.iconOpen
        var name = want
        var img = NSImage(systemSymbolName: want, accessibilityDescription: nil)
        if img == nil {
            name = locked ? "key" : "key.fill"
            img = NSImage(systemSymbolName: name, accessibilityDescription: nil)
        }
        img?.isTemplate = true
        iconName = name
        item.button?.image = img
    }

    private func add(_ title: String, _ action: Selector?) {
        let m = NSMenuItem(title: title, action: action, keyEquivalent: "")
        if action == nil { m.isEnabled = false } else { m.target = self }
        menu.addItem(m)
    }

    /// 아이콘과 메뉴 갱신(메인 스레드)
    func update() {
        let (locked, left, idleNext, recent) = snapshot()
        setIcon(locked: locked)
        refreshTip()
        applyWarn(locked: locked, left: left)
        menu.removeAllItems()
        add(locked ? MenuBar.lockedHeadline(Agent.lastExit()) : MenuBar.headline(remaining: left), nil)
        if locked { add(L("잠금 해제…", "Unlock…"), #selector(unlockNow)) }
        if warnMode != "" && idleNext { add(L("계속 쓰기", "Keep Using"), #selector(keepUsing)) }
        if !recent.isEmpty {
            menu.addItem(.separator())
            for e in recent { add(MenuBar.recentLine(e), nil) }
        }
        menu.addItem(.separator())
        if !locked { add(L("지금 잠그기", "Lock Now"), #selector(lockNow)) }
        add(L("설정…", "Settings…"), #selector(openSettings))
        add(L("키링 끝내기", "Quit Keyring"), #selector(quitKeyring))
    }

    /// 메뉴 항목 제목(구분선 제외). 시험용
    func titles() -> [String] { menu.items.filter { !$0.isSeparatorItem }.map { $0.title } }

    func menuNeedsUpdate(_ menu: NSMenu) { update() }

    // MARK: 동작

    /// 계속 쓰기: 유휴 시간을 다시 센다. 경고가 풀리면 아이콘 · 메뉴를 다시 그린다
    @objc func keepUsing() {
        let s = server
        s.q.sync { s.keepAlive() }
        update()
    }

    @objc func lockNow() {
        let s = server
        s.q.async { s.lockDown("lock") }
    }

    /// 잠금 해제(Touch ID). 메뉴는 이 Mac 의 화면 조작이므로 같은 세션이다. 기다리는 동안 메인 스레드와 q 를 잡지 않는다
    @objc func unlockNow() {
        let s = server
        DispatchQueue.global().async {
            // 취소 · 거부(.locked)는 알리지 않는다. 실패만 알림 창으로 보인다
            if case .failed(let m) = s.unlock(fromSameSession: true) {
                DispatchQueue.main.async {
                    let a = NSAlert()
                    a.messageText = L("잠금 해제 실패", "Unlock failed")
                    a.informativeText = m
                    a.alertStyle = .warning
                    a.runModal()
                }
            }
        }
    }

    @objc func quitKeyring() {
        let s = server
        s.q.async { s.finish("quit") }
    }

    /// osascript -l JavaScript <scripts>/bw.js setup (KS_SETUP_TAB=lock), 기다리지 않음
    @objc func openSettings() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        p.arguments = ["-l", "JavaScript", Client.scriptsDir() + "/bw.js", "setup"]
        var env = ProcessInfo.processInfo.environment
        env["KS_SETUP_TAB"] = "lock"
        p.environment = env
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try? p.run()
    }
}
