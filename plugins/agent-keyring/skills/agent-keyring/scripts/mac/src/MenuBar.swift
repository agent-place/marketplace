import Foundation
import AppKit

// 메뉴 막대 아이콘과 메뉴(serve 프로세스, 메인 스레드).
//  - 첫 줄: 잠금 해제됨 · <남은 시간> 뒤 잠김 (남은 시간 = min(유휴 만료, 최대 만료))
//  - 최근 요청 5개: <이름> · <프로그램> · <HH:mm> (최신 먼저)
//  - 지금 잠그기: 즉시 잠금(lockDown "lock", 상주 프로그램은 남음), 설정…: bw.js setup(잠금 탭)
// 상태는 상주 프로그램의 직렬 큐 q 에서만 읽고 바꾼다. AppKit 작업은 메인 스레드에서 한다.

final class MenuBar: NSObject, NSMenuDelegate {
    static let recentShown = 5
    unowned let server: AgentServer
    let item: NSStatusItem
    let menu = NSMenu()

    init(server: AgentServer) {
        self.server = server
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        super.init()
        if let b = item.button {
            let img = NSImage(systemSymbolName: "lock.open.fill", accessibilityDescription: nil)
            img?.isTemplate = true
            b.image = img
        }
        menu.delegate = self
        menu.autoenablesItems = false
        item.menu = menu
        refresh()
        // 남은 시간은 1분마다 갱신(메뉴를 열 때도 갱신한다)
        let t = Timer(timeInterval: 60, repeats: true) { [weak self] _ in self?.refresh() }
        RunLoop.main.add(t, forMode: .common)
    }

    // MARK: 문구

    /// 남은 시간 표기. 한국어 `N일 N시간` · `N시간 N분` · `N분`, 영문 `Nd Nh` · `Nh Nm` · `Nm`
    static func remaining(_ sec: Int, korean: Bool) -> String {
        let s = max(0, sec)
        let d = s / 86400, h = s % 86400 / 3600
        if d > 0 { return korean ? "\(d)일 \(h)시간" : "\(d)d \(h)h" }
        let m = s % 3600 / 60
        if h > 0 { return korean ? "\(h)시간 \(m)분" : "\(h)h \(m)m" }
        let n = max(1, (s + 59) / 60)
        return korean ? "\(n)분" : "\(n)m"
    }

    static func headline(remaining sec: Int) -> String {
        let r = remaining(sec, korean: Wrap.korean())
        return L("잠금 해제됨 · \(r) 뒤 잠김", "Unlocked · locks in \(r)")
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

    /// 상태 스냅샷(q). 남은 초와 최근 요청(최신 먼저)
    func snapshot() -> (Int, [[String: Any]]) {
        server.q.sync {
            (server.deadline() - Agent.now(), Array(server.recent.suffix(MenuBar.recentShown).reversed()))
        }
    }

    func refresh() {
        let (left, recent) = snapshot()
        menu.removeAllItems()
        let head = NSMenuItem(title: MenuBar.headline(remaining: left), action: nil, keyEquivalent: "")
        head.isEnabled = false
        menu.addItem(head)
        if !recent.isEmpty {
            menu.addItem(.separator())
            for e in recent {
                let m = NSMenuItem(title: MenuBar.recentLine(e), action: nil, keyEquivalent: "")
                m.isEnabled = false
                menu.addItem(m)
            }
        }
        menu.addItem(.separator())
        let lock = NSMenuItem(title: L("지금 잠그기", "Lock Now"), action: #selector(lockNow), keyEquivalent: "")
        lock.target = self
        menu.addItem(lock)
        let set = NSMenuItem(title: L("설정…", "Settings…"), action: #selector(openSettings), keyEquivalent: "")
        set.target = self
        menu.addItem(set)
    }

    /// 메뉴 항목 제목(구분선 제외). 시험용
    func titles() -> [String] { menu.items.filter { !$0.isSeparatorItem }.map { $0.title } }

    func menuNeedsUpdate(_ menu: NSMenu) { refresh() }

    // MARK: 동작

    @objc func lockNow() {
        let s = server
        s.q.async { s.lockDown("lock") }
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
