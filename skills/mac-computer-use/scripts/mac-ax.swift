import AppKit
import ApplicationServices
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import Vision

// MARK: - Models

struct RectBox: Codable {
    let x: Int
    let y: Int
    let w: Int
    let h: Int

    var short: String { "\(x),\(y) \(w)x\(h)" }
    var center: (Int, Int) { (x + w / 2, y + h / 2) }
}

struct NodeInfo: Codable {
    let uid: String
    let role: String
    let subrole: String
    let label: String
    let value: String
    let identifier: String
    let enabled: Bool
    let focused: Bool
    let frame: RectBox
    let actions: [String]
    let path: [Int]

    var shortRole: String {
        role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
    }

    var signatureKey: String {
        "\(shortRole)|\(label)|\(identifier)|\(frame.x / 8),\(frame.y / 8)"
    }

    var compactBody: String {
        var parts = [shortRole]
        if !label.isEmpty {
            parts.append("\"\(escapeInline(label))\"")
        }
        if !value.isEmpty && value != label {
            parts.append("val=\"\(escapeInline(value))\"")
        }
        if !identifier.isEmpty && label.isEmpty {
            parts.append("id=\(escapeInline(identifier))")
        }
        if !enabled {
            parts.append("[disabled]")
        }
        if focused {
            parts.append("[focused]")
        }
        return parts.joined(separator: " ")
    }

    var compactLine: String {
        "\(uid) \(compactBody) [\(frame.short)]"
    }
}

struct OCRItem: Codable {
    let uid: String
    let text: String
    let confidence: Double
    let frame: RectBox

    var compactLine: String {
        "\(uid) \"\(escapeInline(text))\" [\(frame.short)]"
    }
}

struct RefCache: Codable {
    let pid: Int32
    let appName: String
    let windowIndex: Int
    let windowTitle: String
    let updatedAt: Double
    let nodes: [NodeInfo]
    let ocr: [OCRItem]?
}

struct BatchStep: Codable {
    let op: String
    let target: String?
    let value: String?
    let path: String?
    let ms: Int?
    let find: String?
    let all: Bool?
}

// MARK: - Utilities

func escapeInline(_ s: String, maxLen: Int = 120) -> String {
    let cleaned = s
        .replacingOccurrences(of: "\r\n", with: " ")
        .replacingOccurrences(of: "\n", with: " ")
        .replacingOccurrences(of: "\r", with: " ")
        .replacingOccurrences(of: "\t", with: " ")
        .replacingOccurrences(of: "\"", with: "\\\"")
        .trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.count <= maxLen { return cleaned }
    return String(cleaned.prefix(maxLen)) + "..."
}

func stderrPrint(_ msg: String) {
    FileHandle.standardError.write(Data((msg + "\n").utf8))
}

func cacheDir() -> URL {
    let base = ProcessInfo.processInfo.environment["CATBOX_MAC_AX_CACHE"]
        .map { URL(fileURLWithPath: $0, isDirectory: true) }
        ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".cache/catbox-mac-ax", isDirectory: true)
    try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    return base
}

func refCacheURL(pid: Int32) -> URL {
    cacheDir().appendingPathComponent("refs-\(pid).json")
}

func loadRefCache(pid: Int32) -> RefCache? {
    let url = refCacheURL(pid: pid)
    guard let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(RefCache.self, from: data)
}

func saveRefCache(_ cache: RefCache) {
    let url = refCacheURL(pid: cache.pid)
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(cache) {
        try? data.write(to: url, options: .atomic)
    }
}

func parentPid(of pid: pid_t) -> pid_t? {
    var info = proc_bsdinfo()
    let size = MemoryLayout<proc_bsdinfo>.stride
    let ret = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(size))
    guard ret == Int32(size) else { return nil }
    let ppid = pid_t(info.pbi_ppid)
    return ppid > 0 && ppid != pid ? ppid : nil
}

func processPath(of pid: pid_t) -> String? {
    var buf = [CChar](repeating: 0, count: 4096)
    let len = proc_pidpath(pid, &buf, UInt32(buf.count))
    guard len > 0 else { return nil }
    return String(cString: buf)
}

struct HostAppInfo {
    let display: String
    let name: String
    let bundlePath: String?
    let bundleId: String?
    let source: String
}

func responsiblePid(of pid: pid_t) -> pid_t? {
    typealias RespFn = @convention(c) (pid_t) -> pid_t
    // RTLD_DEFAULT is (void *)-2 on Darwin
    guard let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else {
        return nil
    }
    let fn = unsafeBitCast(sym, to: RespFn.self)
    let r = fn(pid)
    return r > 0 ? r : nil
}

func hostInfo(from app: NSRunningApplication, source: String) -> HostAppInfo {
    let name = app.localizedName ?? app.bundleURL?.deletingPathExtension().lastPathComponent ?? "pid \(app.processIdentifier)"
    let bundlePath = app.bundleURL?.path
    let bid = app.bundleIdentifier
    let display: String
    if let bp = bundlePath, !bp.isEmpty {
        display = "\(name) (\(bp))"
    } else if let bid = bid, !bid.isEmpty {
        display = "\(name) (\(bid))"
    } else {
        display = name
    }
    return HostAppInfo(display: display, name: name, bundlePath: bundlePath, bundleId: bid, source: source)
}

func hostInfo(fromBundleURL url: URL, bundleId: String?, source: String) -> HostAppInfo {
    let name = Bundle(url: url)?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
        ?? Bundle(url: url)?.object(forInfoDictionaryKey: "CFBundleName") as? String
        ?? url.deletingPathExtension().lastPathComponent
    return HostAppInfo(
        display: "\(name) (\(url.path))",
        name: name,
        bundlePath: url.path,
        bundleId: bundleId ?? Bundle(url: url)?.bundleIdentifier,
        source: source
    )
}

func findResponsibleHostApp() -> HostAppInfo? {
    let selfPid = getpid()

    // 1. Ask macOS kernel TCC responsibility chain (accurate even across detached ppid=1 daemons)
    var respFallbackPid: pid_t? = nil
    if let rpid = responsiblePid(of: selfPid), rpid != selfPid {
        respFallbackPid = rpid
        if let app = NSRunningApplication(processIdentifier: rpid),
           app.bundleURL != nil || app.activationPolicy == .regular {
            return hostInfo(from: app, source: "responsible")
        }
    }

    // 2. Walk parent process chain for a regular GUI app
    var cur = selfPid
    var seen = Set<pid_t>()
    var hostMatch: HostAppInfo? = nil
    var topPid: pid_t = cur
    while cur > 1 && !seen.contains(cur) {
        seen.insert(cur)
        topPid = cur
        if let app = NSRunningApplication(processIdentifier: cur),
           app.activationPolicy == .regular {
            hostMatch = hostInfo(from: app, source: "ancestor")
        }
        guard let next = parentPid(of: cur) else { break }
        cur = next
    }
    if let app = hostMatch { return app }

    // 3. Inherited macOS __CFBundleIdentifier (preserved even when intermediate server detached to ppid=1)
    let env = ProcessInfo.processInfo.environment
    if let bid = env["__CFBundleIdentifier"]?.trimmingCharacters(in: .whitespacesAndNewlines), !bid.isEmpty {
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: bid).first {
            return hostInfo(from: running, source: "env")
        }
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bid) {
            return hostInfo(fromBundleURL: url, bundleId: bid, source: "env")
        }
    }

    // 4. CatBox workbench fallback when spawned from detached chat-server without __CFBundleIdentifier
    if env["CATBOX_EDIT_ID"] != nil || env["CATBOX_AGENT"] != nil || env["CATBOX_HOME"] != nil {
        let catboxBid = "local.catbox.workbench"
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: catboxBid).first {
            return hostInfo(from: running, source: "catbox")
        }
        let homeApps = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/CatBox.app")
        let sysApps = URL(fileURLWithPath: "/Applications/CatBox.app")
        for cand in [homeApps, sysApps] where FileManager.default.fileExists(atPath: cand.path) {
            return hostInfo(fromBundleURL: cand, bundleId: catboxBid, source: "catbox")
        }
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: catboxBid) {
            return hostInfo(fromBundleURL: url, bundleId: catboxBid, source: "catbox")
        }
    }

    // 5. Fallback to executable path of responsible or top ancestor process
    let fallbackPid = respFallbackPid ?? topPid
    if let path = processPath(of: fallbackPid) {
        let name = URL(fileURLWithPath: path).lastPathComponent
        return HostAppInfo(display: "\(path) (pid=\(fallbackPid))", name: name, bundlePath: nil, bundleId: nil, source: "process")
    }
    return nil
}

// MARK: - Accessibility Helpers

func axCopyAttr(_ el: AXUIElement, _ attr: String) -> CFTypeRef? {
    var val: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &val)
    guard err == .success else { return nil }
    return val
}

func axString(_ el: AXUIElement, _ attr: String) -> String {
    guard let raw = axCopyAttr(el, attr) else { return "" }
    if let s = raw as? String { return s }
    if let n = raw as? NSNumber {
        if CFGetTypeID(raw) == CFBooleanGetTypeID() {
            return n.boolValue ? "true" : "false"
        }
        return n.stringValue
    }
    return ""
}

func axBool(_ el: AXUIElement, _ attr: String, defaultValue: Bool = false) -> Bool {
    guard let raw = axCopyAttr(el, attr) else { return defaultValue }
    if let b = raw as? Bool { return b }
    if let n = raw as? NSNumber { return n.boolValue }
    return defaultValue
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    guard let raw = axCopyAttr(el, kAXChildrenAttribute) else { return [] }
    return raw as? [AXUIElement] ?? []
}

func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success,
          let list = names as? [String] else {
        return []
    }
    return list
}

func axFrame(_ el: AXUIElement) -> RectBox {
    var pt = CGPoint.zero
    var sz = CGSize.zero
    if let posRaw = axCopyAttr(el, kAXPositionAttribute),
       CFGetTypeID(posRaw) == AXValueGetTypeID() {
        let axVal = posRaw as! AXValue
        AXValueGetValue(axVal, .cgPoint, &pt)
    }
    if let sizeRaw = axCopyAttr(el, kAXSizeAttribute),
       CFGetTypeID(sizeRaw) == AXValueGetTypeID() {
        let axVal = sizeRaw as! AXValue
        AXValueGetValue(axVal, .cgSize, &sz)
    }
    return RectBox(
        x: Int(pt.x.rounded()),
        y: Int(pt.y.rounded()),
        w: max(0, Int(sz.width.rounded())),
        h: max(0, Int(sz.height.rounded()))
    )
}

func wakeLazyAX(_ appEl: AXUIElement) {
    // Enable accessibility tree for Electron / Chromium / WebView apps without stealing focus
    _ = AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    _ = AXUIElementSetAttributeValue(appEl, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
}

func findApp(_ query: String) -> NSRunningApplication? {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    if let pid = Int32(trimmed) {
        return NSRunningApplication(processIdentifier: pid)
    }
    let lower = trimmed.lowercased()
    let all = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
    let regular = all.filter { $0.activationPolicy == .regular }
    let pools = [regular, all]

    func candidates(for app: NSRunningApplication) -> [String] {
        var out: [String] = []
        if let name = app.localizedName { out.append(name.lowercased()) }
        if let bid = app.bundleIdentifier { out.append(bid.lowercased()) }
        if let exe = app.executableURL?.lastPathComponent { out.append(exe.lowercased()) }
        if let bundle = app.bundleURL?.deletingPathExtension().lastPathComponent { out.append(bundle.lowercased()) }
        return out
    }

    for pool in pools {
        if let exact = pool.first(where: { candidates(for: $0).contains(lower) }) {
            return exact
        }
        if let prefix = pool.first(where: { candidates(for: $0).contains(where: { $0.hasPrefix(lower) }) }) {
            return prefix
        }
        if let sub = pool.first(where: { candidates(for: $0).contains(where: { $0.contains(lower) }) }) {
            return sub
        }
    }
    return nil
}

struct ResolvedWindow {
    let index: Int
    let element: AXUIElement
    let title: String
    let frame: RectBox
    let isMain: Bool
    let minimized: Bool
}

func listAppWindows(_ appEl: AXUIElement) -> [ResolvedWindow] {
    var rawWins = (axCopyAttr(appEl, kAXWindowsAttribute) as? [AXUIElement]) ?? []
    if rawWins.isEmpty {
        if let main = axCopyAttr(appEl, kAXMainWindowAttribute), CFGetTypeID(main) == AXUIElementGetTypeID() {
            rawWins.append(main as! AXUIElement)
        } else if let focused = axCopyAttr(appEl, kAXFocusedWindowAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() {
            rawWins.append(focused as! AXUIElement)
        }
    }
    return rawWins.enumerated().map { idx, win in
        ResolvedWindow(
            index: idx,
            element: win,
            title: axString(win, kAXTitleAttribute),
            frame: axFrame(win),
            isMain: axBool(win, kAXMainAttribute),
            minimized: axBool(win, kAXMinimizedAttribute)
        )
    }
}

func resolveWindow(_ appEl: AXUIElement, selector: String?) -> ResolvedWindow? {
    let wins = listAppWindows(appEl)
    guard !wins.isEmpty else { return nil }
    if let sel = selector?.trimmingCharacters(in: .whitespacesAndNewlines), !sel.isEmpty {
        let idxStr = sel.hasPrefix("#") ? String(sel.dropFirst()) : sel
        if let idx = Int(idxStr), idx >= 0 && idx < wins.count {
            return wins[idx]
        }
        let lower = sel.lowercased()
        if let exact = wins.first(where: { $0.title.lowercased() == lower }) {
            return exact
        }
        if let sub = wins.first(where: { $0.title.lowercased().contains(lower) }) {
            return sub
        }
        return nil
    }
    if let main = wins.first(where: { $0.isMain && !$0.minimized && $0.frame.w > 0 && $0.frame.h > 0 }) {
        return main
    }
    if let visible = wins.first(where: { !$0.minimized && $0.frame.w > 0 && $0.frame.h > 0 }) {
        return visible
    }
    return wins.first
}

let interactiveRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton",
    "AXComboBox", "AXTextField", "AXTextArea", "AXSecureTextField", "AXSearchField",
    "AXSlider", "AXIncrementor", "AXSwitch", "AXTab", "AXTabGroup", "AXLink",
    "AXMenuItem", "AXDisclosureTriangle", "AXSegmentedControl", "AXColorWell",
    "AXDateField", "AXRow", "AXCell", "AXOutlineRow", "AXMenuBarItem"
]

let contentRoles: Set<String> = [
    "AXStaticText", "AXHeading", "AXImage", "AXSheet", "AXDialog"
]

func extractLabel(_ el: AXUIElement) -> String {
    for attr in [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, "AXPlaceholderValue"] {
        let s = axString(el, attr).trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty { return s }
    }
    return ""
}

func extractValue(_ el: AXUIElement, role: String, subrole: String, truncate: Bool = true) -> String {
    if role == "AXSecureTextField" || subrole == "AXSecureTextField" {
        let raw = axString(el, kAXValueAttribute)
        return raw.isEmpty ? "" : "***"
    }
    let v = axString(el, kAXValueAttribute).trimmingCharacters(in: .whitespacesAndNewlines)
    if truncate && v.count > 200 {
        return String(v.prefix(200)) + "..."
    }
    return v
}

let defaultMaxDepth = 24

func collectTree(
    root: AXUIElement,
    includeAll: Bool,
    maxDepth: Int,
    maxNodes: Int,
    filterText: String?
) -> [NodeInfo] {
    var nodes: [NodeInfo] = []
    var visitedCount = 0
    let maxVisit = max(maxNodes * 20, 4000)
    let filterLower = filterText?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

    func walk(_ el: AXUIElement, depth: Int, path: [Int]) {
        if nodes.count >= maxNodes || visitedCount >= maxVisit || depth > maxDepth {
            return
        }
        visitedCount += 1

        let role = axString(el, kAXRoleAttribute)
        let subrole = axString(el, kAXSubroleAttribute)
        let label = extractLabel(el)
        let value = extractValue(el, role: role, subrole: subrole)
        let identifier = axString(el, kAXIdentifierAttribute).trimmingCharacters(in: .whitespacesAndNewlines)
        let enabled = axBool(el, kAXEnabledAttribute, defaultValue: true)
        let focused = axBool(el, kAXFocusedAttribute, defaultValue: false)
        let frame = axFrame(el)
        let actions = axActions(el)

        let isInteractive = interactiveRoles.contains(role) ||
            actions.contains(kAXPressAction) ||
            actions.contains(kAXConfirmAction)
        let isContent = contentRoles.contains(role) && (!label.isEmpty || !value.isEmpty)
        let hasMeaning = isInteractive || isContent || (includeAll && (!label.isEmpty || !value.isEmpty || !identifier.isEmpty))

        if depth > 0 && hasMeaning {
            let matchesFilter: Bool
            if let f = filterLower, !f.isEmpty {
                let hay = "\(role) \(subrole) \(label) \(value) \(identifier)".lowercased()
                matchesFilter = hay.contains(f)
            } else {
                matchesFilter = true
            }
            if matchesFilter {
                let uid = "@a\(nodes.count + 1)"
                nodes.append(NodeInfo(
                    uid: uid,
                    role: role.isEmpty ? "AXUnknown" : role,
                    subrole: subrole,
                    label: label,
                    value: value,
                    identifier: identifier,
                    enabled: enabled,
                    focused: focused,
                    frame: frame,
                    actions: actions,
                    path: path
                ))
            }
        }

        if depth < maxDepth && nodes.count < maxNodes && visitedCount < maxVisit {
            let kids = axChildren(el)
            for (idx, child) in kids.enumerated() {
                if nodes.count >= maxNodes || visitedCount >= maxVisit { break }
                walk(child, depth: depth + 1, path: path + [idx])
            }
        }
    }

    walk(root, depth: 0, path: [])
    return nodes
}

func elementAtPath(root: AXUIElement, path: [Int]) -> AXUIElement? {
    var cur = root
    for idx in path {
        let kids = axChildren(cur)
        guard idx >= 0 && idx < kids.count else { return nil }
        cur = kids[idx]
    }
    return cur
}

func resolveElement(
    root: AXUIElement,
    pid: Int32,
    target: String
) -> (element: AXUIElement, info: NodeInfo)? {
    let trimmed = target.trimmingCharacters(in: .whitespacesAndNewlines)

    // 1. Direct @aN lookup from ref cache
    if trimmed.hasPrefix("@a") {
        if let cache = loadRefCache(pid: pid),
           let cached = cache.nodes.first(where: { $0.uid == trimmed }) {
            if let el = elementAtPath(root: root, path: cached.path) {
                let actualRole = axString(el, kAXRoleAttribute)
                let actualLabel = extractLabel(el)
                if actualRole == cached.role && (cached.label.isEmpty || actualLabel == cached.label) {
                    return (el, cached)
                }
            }
            let fresh = collectTree(root: root, includeAll: true, maxDepth: defaultMaxDepth, maxNodes: 500, filterText: nil)
            // 名字和编号都空的认不出是哪一个，不随手拿第一个同类的
            if !(cached.label.isEmpty && cached.identifier.isEmpty), let matched = fresh.first(where: {
                $0.role == cached.role && $0.label == cached.label && $0.identifier == cached.identifier
            }), let el = elementAtPath(root: root, path: matched.path) {
                return (el, matched)
            }
        }
        return nil
    }

    // 2. Optional Role:"Label" syntax
    var wantedRole: String? = nil
    var wantedText = trimmed
    if let colonIdx = trimmed.firstIndex(of: ":") {
        let left = String(trimmed[..<colonIdx]).trimmingCharacters(in: .whitespaces)
        let right = String(trimmed[trimmed.index(after: colonIdx)...]).trimmingCharacters(in: .whitespaces)
        if !left.isEmpty && !right.isEmpty && left.allSatisfy({ $0.isLetter }) {
            wantedRole = left.hasPrefix("AX") ? left.lowercased() : ("ax" + left.lowercased())
            wantedText = right.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        }
    }

    let nodes = collectTree(root: root, includeAll: true, maxDepth: defaultMaxDepth, maxNodes: 500, filterText: nil)
    let lower = wantedText.lowercased()

    func roleOK(_ n: NodeInfo) -> Bool {
        guard let wr = wantedRole else { return true }
        return n.role.lowercased() == wr || n.shortRole.lowercased() == wr.dropFirst(2)
    }

    let exactMatch = nodes.first(where: { n in
        roleOK(n) && interactiveRoles.contains(n.role) && (
            n.label.lowercased() == lower || n.identifier.lowercased() == lower || n.value.lowercased() == lower
        )
    }) ?? nodes.first(where: { n in
        roleOK(n) && (
            n.label.lowercased() == lower || n.identifier.lowercased() == lower || n.value.lowercased() == lower
        )
    }) ?? nodes.first(where: { n in
        roleOK(n) && interactiveRoles.contains(n.role) && (
            n.label.lowercased().contains(lower) || n.identifier.lowercased().contains(lower) || n.value.lowercased().contains(lower)
        )
    }) ?? nodes.first(where: { n in
        roleOK(n) && (
            n.label.lowercased().contains(lower) || n.identifier.lowercased().contains(lower) || n.value.lowercased().contains(lower)
        )
    })

    guard let hit = exactMatch, let el = elementAtPath(root: root, path: hit.path) else {
        return nil
    }
    return (el, hit)
}

func computeDiff(oldNodes: [NodeInfo], newNodes: [NodeInfo]) -> [String] {
    var oldByKey: [String: NodeInfo] = [:]
    var oldOrder: [String] = []
    for n in oldNodes {
        if oldByKey[n.signatureKey] == nil {
            oldByKey[n.signatureKey] = n
            oldOrder.append(n.signatureKey)
        }
    }
    var newByKey: [String: NodeInfo] = [:]
    var lines: [String] = []

    for n in newNodes {
        newByKey[n.signatureKey] = n
        if let prev = oldByKey[n.signatureKey] {
            if prev.compactBody != n.compactBody {
                lines.append("~ \(n.compactLine)  (was: \(prev.compactBody))")
            }
        } else {
            lines.append("+ \(n.compactLine)")
        }
    }
    for key in oldOrder where newByKey[key] == nil {
        if let prev = oldByKey[key] {
            lines.append("- \(prev.compactBody) [\(prev.frame.short)]")
        }
    }
    return lines
}

// MARK: - Background Actions

func performClick(element: AXUIElement, info: NodeInfo) -> (ok: Bool, detail: String) {
    if !axBool(element, kAXEnabledAttribute, defaultValue: true) {
        return (false, "element \(info.uid) (\(info.compactBody)) is disabled (if this is NSOpenPanel Open button, macOS TCC blocks synthetic AX clicks; use Shift+Cmd+G fallback)")
    }
    let preferredActions = [kAXPressAction, kAXConfirmAction, kAXPickAction, kAXShowMenuAction, "AXOpen"]

    var candidate: AXUIElement? = element
    for hop in 0...3 {
        guard let el = candidate else { break }
        let avail = axActions(el)
        for act in preferredActions where avail.contains(act) {
            let err = AXUIElementPerformAction(el, act as CFString)
            if err == .success {
                let hopNote = hop == 0 ? "" : " (via parent+\(hop))"
                return (true, "clicked \(info.uid) \(info.compactBody) via \(act)\(hopNote)")
            }
        }
        if hop == 0 {
            if AXUIElementPerformAction(el, kAXPressAction as CFString) == .success {
                return (true, "clicked \(info.uid) \(info.compactBody) via AXPress")
            }
        }
        if let parentRaw = axCopyAttr(el, kAXParentAttribute), CFGetTypeID(parentRaw) == AXUIElementGetTypeID() {
            candidate = (parentRaw as! AXUIElement)
        } else {
            break
        }
    }
    let (cx, cy) = info.frame.center
    return (false, "element \(info.uid) (\(info.compactBody)) did not accept background AX click (actions: \(info.actions.joined(separator: ", ")); fallback center: \(cx),\(cy))")
}

func performSet(element: AXUIElement, info: NodeInfo, value: String) -> (ok: Bool, detail: String) {
    if !axBool(element, kAXEnabledAttribute, defaultValue: true) {
        return (false, "element \(info.uid) (\(info.compactBody)) is disabled")
    }
    let isSecure = info.role == "AXSecureTextField" || info.subrole == "AXSecureTextField"

    let err1 = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, value as CFTypeRef)
    if err1 == .success {
        let readBack = axString(element, kAXValueAttribute)
        if isSecure || readBack == value {
            return (true, "set \(info.uid) \(info.shortRole) \"\(escapeInline(info.label))\" via AXValue (verified, clipboard untouched)")
        }
    }

    let current = axString(element, kAXValueAttribute)
    var range = CFRange(location: 0, length: current.utf16.count)
    if let axRange = AXValueCreate(.cfRange, &range) {
        _ = AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, axRange)
    }
    let err2 = AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, value as CFTypeRef)
    if err2 == .success {
        let readBack = axString(element, kAXValueAttribute)
        if isSecure || readBack == value {
            return (true, "set \(info.uid) \(info.shortRole) \"\(escapeInline(info.label))\" via AXSelectedText (verified, clipboard untouched)")
        }
    }

    let readBack = isSecure ? "***" : escapeInline(axString(element, kAXValueAttribute), maxLen: 60)
    return (false, "element \(info.uid) (\(info.compactBody)) ignored background AX set (read-back=\"\(readBack)\"); web contenteditable or custom canvas fields require browser DOM or foreground fallback")
}

func performMenu(appEl: AXUIElement, menuPath: String?, listOnly: Bool) -> (ok: Bool, detail: String) {
    guard let barRaw = axCopyAttr(appEl, kAXMenuBarAttribute),
          CFGetTypeID(barRaw) == AXUIElementGetTypeID() else {
        return (false, "app has no accessible menu bar")
    }
    var container = barRaw as! AXUIElement
    let rawPath = (menuPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

    if rawPath.isEmpty {
        let names = axChildren(container)
            .map { axString($0, kAXTitleAttribute) }
            .filter { !$0.isEmpty }
        return (true, "menus: " + names.joined(separator: " | "))
    }

    let normalized = rawPath
        .replacingOccurrences(of: "→", with: ">")
        .replacingOccurrences(of: "/", with: ">")
    let segments = normalized
        .split(separator: ">")
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
    var matchedTrail: [String] = []

    for (idx, seg) in segments.enumerated() {
        let lower = seg.lowercased()
        let items = axChildren(container)
        let found = items.first(where: { axString($0, kAXTitleAttribute).lowercased() == lower })
            ?? items.first(where: { axString($0, kAXTitleAttribute).lowercased().contains(lower) })
        guard let item = found else {
            let names = items.map { axString($0, kAXTitleAttribute) }.filter { !$0.isEmpty }.prefix(15)
            return (false, "menu item \"\(seg)\" not found at level \(idx + 1); available: \(names.joined(separator: ", "))")
        }
        matchedTrail.append(axString(item, kAXTitleAttribute))

        if idx == segments.count - 1 {
            if listOnly {
                let subChildren = axChildren(item)
                let subMenu = subChildren.first(where: { axString($0, kAXRoleAttribute) == "AXMenu" }) ?? subChildren.first
                guard let menu = subMenu else {
                    return (true, "\(matchedTrail.joined(separator: " > ")): (leaf item, no submenu)")
                }
                let lines = axChildren(menu).compactMap { child -> String? in
                    let t = axString(child, kAXTitleAttribute)
                    if t.isEmpty { return nil }
                    let dis = axBool(child, kAXEnabledAttribute, defaultValue: true) ? "" : " [disabled]"
                    return "  - \(t)\(dis)"
                }
                return (true, "\(matchedTrail.joined(separator: " > ")):\n" + lines.joined(separator: "\n"))
            }
            if !axBool(item, kAXEnabledAttribute, defaultValue: true) {
                return (false, "menu item \"\(matchedTrail.joined(separator: " > "))\" is disabled")
            }
            let err = AXUIElementPerformAction(item, kAXPressAction as CFString)
            if err == .success {
                return (true, "triggered menu: \(matchedTrail.joined(separator: " > "))")
            }
            return (false, "failed to press menu item \"\(matchedTrail.joined(separator: " > "))\" (AXError \(err.rawValue))")
        }

        let subChildren = axChildren(item)
        if let menu = subChildren.first(where: { axString($0, kAXRoleAttribute) == "AXMenu" }) ?? subChildren.first {
            container = menu
        } else {
            return (false, "menu item \"\(matchedTrail.last ?? seg)\" has no submenu")
        }
    }
    return (false, "menu path traversal ended unexpectedly")
}

// MARK: - Background Window Capture & Vision OCR

// macOS 15+ 命令行进程调用 ScreenCaptureKit 前须在主线程初始化 CoreGraphics/WindowServer 连接，
// 否则触发 CGS_REQUIRE_INIT 断言崩溃（SIGABRT / exit 134）。.prohibited 策略不进程序坞、不抢前台焦点。
@MainActor
func ensureCGSInit() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    _ = CGMainDisplayID()
}

func captureAppWindowImage(pid: Int32, preferredTitle: String?, preferredFrame: RectBox?) async throws -> (CGImage, CGRect) {
    await ensureCGSInit()
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    let allAppWins = content.windows.filter { win in
        guard let owner = win.owningApplication, owner.processID == pid else { return false }
        return win.frame.width >= 20 && win.frame.height >= 20
    }
    // 优先只看正常应用窗口层（windowLayer == 0），避免选到状态栏/托盘/隐藏辅助窗导致 captureImage 失败
    let normalWins = allAppWins.filter { $0.windowLayer == 0 }
    let appWins = normalWins.isEmpty ? allAppWins : normalWins
    guard !appWins.isEmpty else {
        throw NSError(domain: "mac-ax", code: 2, userInfo: [NSLocalizedDescriptionKey: "no capturable window found for pid \(pid) (check Screen Recording permission)"])
    }

    var chosen: SCWindow? = nil
    if let title = preferredTitle, !title.isEmpty {
        chosen = appWins.first(where: { ($0.title ?? "") == title })
            ?? appWins.first(where: { ($0.title ?? "").localizedCaseInsensitiveContains(title) })
    }
    if chosen == nil, let pf = preferredFrame, pf.w > 0 && pf.h > 0 {
        chosen = appWins.min(by: { a, b in
            let da = abs(Int(a.frame.origin.x) - pf.x) + abs(Int(a.frame.origin.y) - pf.y) + abs(Int(a.frame.width) - pf.w) + abs(Int(a.frame.height) - pf.h)
            let db = abs(Int(b.frame.origin.x) - pf.x) + abs(Int(b.frame.origin.y) - pf.y) + abs(Int(b.frame.width) - pf.w) + abs(Int(b.frame.height) - pf.h)
            return da < db
        })
    }
    let scWin = chosen ?? appWins.first(where: { $0.isOnScreen }) ?? appWins[0]

    let filter = SCContentFilter(desktopIndependentWindow: scWin)
    let scale = CGFloat(max(1.0, filter.pointPixelScale))
    let cfg = SCStreamConfiguration()
    cfg.width = max(1, Int((scWin.frame.width * scale).rounded()))
    cfg.height = max(1, Int((scWin.frame.height * scale).rounded()))
    cfg.showsCursor = false
    cfg.capturesAudio = false

    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
    return (image, scWin.frame)
}

func loadCGImage(fromPath path: String) throws -> CGImage {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        throw NSError(domain: "mac-ax", code: 5, userInfo: [NSLocalizedDescriptionKey: "cannot read image at \(path)"])
    }
    return img
}

func runVisionOCR(image: CGImage, coordinateSpace: CGRect, languages: [String]) throws -> [OCRItem] {
    var items: [OCRItem] = []
    var ocrError: Error? = nil

    let request = VNRecognizeTextRequest { req, err in
        if let err = err {
            ocrError = err
            return
        }
        guard let obs = req.results as? [VNRecognizedTextObservation] else { return }
        for ob in obs {
            guard let top = ob.topCandidates(1).first else { continue }
            let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            let bb = ob.boundingBox
            let x = coordinateSpace.origin.x + bb.origin.x * coordinateSpace.width
            let y = coordinateSpace.origin.y + (1.0 - bb.origin.y - bb.height) * coordinateSpace.height
            let w = bb.width * coordinateSpace.width
            let h = bb.height * coordinateSpace.height
            items.append(OCRItem(
                uid: "",
                text: text,
                confidence: Double(top.confidence),
                frame: RectBox(
                    x: Int(x.rounded()),
                    y: Int(y.rounded()),
                    w: max(1, Int(w.rounded())),
                    h: max(1, Int(h.rounded()))
                )
            ))
        }
    }
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    if !languages.isEmpty {
        request.recognitionLanguages = languages
    }

    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    try handler.perform([request])
    if let err = ocrError { throw err }

    // 先按上下排，高度差 10 以内的算一行，行内按左右排（直接带容差比较不成序）
    items.sort { $0.frame.y < $1.frame.y }
    var start = 0
    while start < items.count {
        var next = start + 1
        while next < items.count && items[next].frame.y - items[start].frame.y <= 10 { next += 1 }
        items[start..<next].sort { $0.frame.x < $1.frame.x }
        start = next
    }
    return items.enumerated().map { idx, it in
        OCRItem(uid: "@o\(idx + 1)", text: it.text, confidence: it.confidence, frame: it.frame)
    }
}

@discardableResult
func saveCGImage(_ image: CGImage, toPath: String, maxDim: Int?) throws -> (Int, Int) {
    var outImg = image
    if let limit = maxDim, limit > 0 {
        let maxSide = max(image.width, image.height)
        if maxSide > limit {
            let ratio = Double(limit) / Double(maxSide)
            let nw = max(1, Int((Double(image.width) * ratio).rounded()))
            let nh = max(1, Int((Double(image.height) * ratio).rounded()))
            if let cs = image.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB),
               let ctx = CGContext(
                   data: nil,
                   width: nw,
                   height: nh,
                   bitsPerComponent: 8,
                   bytesPerRow: 0,
                   space: cs,
                   bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
               ) {
                ctx.interpolationQuality = .high
                ctx.draw(image, in: CGRect(x: 0, y: 0, width: nw, height: nh))
                if let scaled = ctx.makeImage() {
                    outImg = scaled
                }
            }
        }
    }
    let url = URL(fileURLWithPath: toPath)
    let uti = toPath.lowercased().hasSuffix(".jpg") || toPath.lowercased().hasSuffix(".jpeg")
        ? UTType.jpeg.identifier as CFString
        : UTType.png.identifier as CFString
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, uti, 1, nil) else {
        throw NSError(domain: "mac-ax", code: 3, userInfo: [NSLocalizedDescriptionKey: "cannot create image file at \(toPath)"])
    }
    CGImageDestinationAddImage(dest, outImg, nil)
    if !CGImageDestinationFinalize(dest) {
        throw NSError(domain: "mac-ax", code: 4, userInfo: [NSLocalizedDescriptionKey: "failed to write image to \(toPath)"])
    }
    return (outImg.width, outImg.height)
}

// MARK: - CLI Argument Parser

struct ParsedArgs {
    let positionals: [String]
    let flags: Set<String>
    let options: [String: String]
}

func parseArgs(_ raw: [String], valueOptions: Set<String>) -> ParsedArgs {
    var pos: [String] = []
    var flags: Set<String> = []
    var opts: [String: String] = [:]
    var i = 0
    while i < raw.count {
        let arg = raw[i]
        if arg == "--" { pos.append(contentsOf: raw[(i + 1)...]); break }   // 后面的原样当内容（以 -- 开头的文字）
        if arg.hasPrefix("--") {
            if let eq = arg.firstIndex(of: "=") {
                let k = String(arg[..<eq])
                let v = String(arg[arg.index(after: eq)...])
                opts[k] = v
            } else if valueOptions.contains(arg), i + 1 < raw.count {
                opts[arg] = raw[i + 1]
                i += 1
            } else {
                flags.insert(arg)
            }
        } else {
            pos.append(arg)
        }
        i += 1
    }
    return ParsedArgs(positionals: pos, flags: flags, options: opts)
}

func printUsage() {
    print("""
    mac-ax — 轻量后台 macOS 操控工具（AX 树 + 后台写值 + ScreenCaptureKit + Vision OCR）
    不抢焦点、不动鼠标、不碰剪贴板，用完即退无常驻进程。

    用法:
      mac-ax doctor [--prompt] [--only accessibility|screen] [--no-open]
                                                        检查辅助功能与录屏权限；加 --prompt 自动登记宿主 App 并打开系统设置
      mac-ax apps                                       列出运行中的桌面应用与 PID
      mac-ax windows <app>                              列出应用的窗口与位置
      mac-ax tree <app> [--window W] [--all] [--depth N] [--limit N] [--find S] [--diff] [--json]
                                                        读取窗口控件树（生成 @a1..@aN，--diff 只输出增量变化）
      mac-ax get <app> <@aN|标签> [--window W]          读取控件完整文本（不截断，密码框仍脱敏）
      mac-ax click <app> <@aN|标签|Role:标签> [--window W]
                                                        后台点击控件（不移动鼠标、不切前台）
      mac-ax set <app> <@aN|标签> <文本> [--window W]   后台写值并回读校验（不碰剪贴板）
      mac-ax menu <app> [菜单路径] [--list]             列出或后台触发应用菜单项（如 "文件 > 新建"）
      mac-ax ocr <app> [--window W] [--lang zh-Hans,en-US] [--save PATH] [--json]
                                                        后台截该窗口并跑本地 Vision OCR（输出 @oN 与逻辑坐标）
      mac-ax ocr-file <图片路径> [--lang zh-Hans,en-US] [--json]
                                                        对任意本地图片跑 Vision OCR（像素坐标，不消耗视觉 Token）
      mac-ax shot <app> <out.png> [--window W] [--max-dim 1600]
                                                        后台截取单个应用窗口（不切前台）
      mac-ax batch <app> [--window W] [--steps JSON]    单次批量执行多步（JSON 数组，支持从 stdin 读入）
    """)
}

// MARK: - Main Entry

@main
struct MacAXCLI {
    static func main() async {
        let argv = Array(CommandLine.arguments.dropFirst())
        guard let cmd = argv.first else {
            printUsage()
            exit(0)
        }
        let rest = Array(argv.dropFirst())
        let valueOpts: Set<String> = ["--window", "--depth", "--limit", "--find", "--lang", "--save", "--max-dim", "--steps", "--only"]
        let parsed = parseArgs(rest, valueOptions: valueOpts)

        switch cmd {
        case "-h", "--help", "help":
            printUsage()
            exit(0)

        case "doctor":
            let prompt = parsed.flags.contains("--prompt")
            let noOpen = parsed.flags.contains("--no-open")
            let onlyRaw = (parsed.options["--only"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let wantAX: Bool
            let wantScreen: Bool
            switch onlyRaw {
            case "":
                wantAX = true
                wantScreen = true
            case "ax", "accessibility":
                wantAX = true
                wantScreen = false
            case "screen", "screen_recording", "screencapture":
                wantAX = false
                wantScreen = true
            default:
                stderrPrint("error: invalid --only '\(onlyRaw)' (expected accessibility or screen)")
                exit(2)
            }

            let axSettingsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            let screenSettingsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"

            var axOK = AXIsProcessTrusted()
            var screenOK = CGPreflightScreenCaptureAccess()
            var requested: [String] = []
            var openedURL: String? = nil

            if prompt {
                if wantAX && !axOK {
                    let key = "AXTrustedCheckOptionPrompt" as CFString
                    let opts = [key: kCFBooleanTrue!] as CFDictionary
                    axOK = AXIsProcessTrustedWithOptions(opts)
                    requested.append("accessibility")
                }
                if wantScreen && !screenOK {
                    _ = CGRequestScreenCaptureAccess()
                    screenOK = CGPreflightScreenCaptureAccess()
                    requested.append("screen_recording")
                }
                if !noOpen {
                    if wantAX && !axOK {
                        if let u = URL(string: axSettingsURL), NSWorkspace.shared.open(u) {
                            openedURL = axSettingsURL
                        }
                    } else if wantScreen && !screenOK {
                        if let u = URL(string: screenSettingsURL), NSWorkspace.shared.open(u) {
                            openedURL = screenSettingsURL
                        }
                    }
                }
            }

            let host = findResponsibleHostApp()
            let hostLabel = host?.name ?? "宿主应用"

            print("accessibility: \(axOK ? "ok" : "missing")")
            print("screen_recording: \(screenOK ? "ok" : "missing")")
            if let h = host {
                print("host_app: \(h.display)")
            }
            print("cache_dir: \(cacheDir().path)")
            if !requested.isEmpty {
                print("requested: \(requested.joined(separator: ", "))")
            }
            if let opened = openedURL {
                print("opened: \(opened)")
            }

            if prompt {
                if wantAX && !axOK {
                    print("hint: 已自动将「\(hostLabel)」登记进系统设置列表，请在「系统设置 › 隐私与安全性 › 辅助功能」里拨开开关（无需手动点 + 找应用）")
                }
                if wantScreen && !screenOK {
                    if wantAX && !axOK {
                        print("hint: 「录屏与系统录音」也已同步登记，拨完辅助功能后可在同一级「录屏与系统录音」里顺手打开「\(hostLabel)」（或运行 `mac-ax doctor --prompt --only screen` 直达）")
                    } else {
                        print("hint: 已自动将「\(hostLabel)」登记进系统设置列表，请直接在打开的「录屏与系统录音」里拨开开关（无需手动点 + 找应用）")
                    }
                }
            } else {
                if wantAX && !axOK {
                    print("hint: 缺少辅助功能权限；先运行 `mac-ax doctor --prompt` 自动把「\(hostLabel)」登记进系统设置并打开页面，再直接拨开开关")
                }
                if wantScreen && !screenOK {
                    print("hint: 做 ocr / shot 需录屏权限；运行 `mac-ax doctor --prompt --only screen` 自动登记「\(hostLabel)」并打开「录屏与系统录音」")
                }
            }
            let ok = onlyRaw == "screen" || onlyRaw == "screen_recording" || onlyRaw == "screencapture" ? screenOK : axOK
            exit(ok ? 0 : 1)

        case "apps":
            let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
            let apps = NSWorkspace.shared.runningApplications
                .filter { $0.activationPolicy == .regular && !$0.isTerminated }
                .sorted { ($0.localizedName ?? "") < ($1.localizedName ?? "") }
            for app in apps {
                let mark = app.processIdentifier == frontPid ? " [front]" : ""
                let bid = app.bundleIdentifier ?? "-"
                print("\(app.processIdentifier)\t\(app.localizedName ?? "-")\t(\(bid))\(mark)")
            }
            exit(0)

        case "windows":
            guard let appQuery = parsed.positionals.first else {
                stderrPrint("error: missing <app>")
                exit(2)
            }
            guard AXIsProcessTrusted() else {
                stderrPrint("error: Accessibility permission missing (run `mac-ax doctor` for details)")
                exit(1)
            }
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            let appEl = AXUIElementCreateApplication(app.processIdentifier)
            wakeLazyAX(appEl)
            let wins = listAppWindows(appEl)
            print("# App: \(app.localizedName ?? appQuery) (pid=\(app.processIdentifier)) · \(wins.count) windows")
            for w in wins {
                var tags: [String] = []
                if w.isMain { tags.append("main") }
                if w.minimized { tags.append("minimized") }
                let tagStr = tags.isEmpty ? "" : " [\(tags.joined(separator: ","))]"
                print("#\(w.index) \"\(escapeInline(w.title))\" [\(w.frame.short)]\(tagStr)")
            }
            exit(0)

        case "tree", "snapshot":
            guard let appQuery = parsed.positionals.first else {
                stderrPrint("error: missing <app>")
                exit(2)
            }
            guard AXIsProcessTrusted() else {
                stderrPrint("error: Accessibility permission missing (run `mac-ax doctor` for details)")
                exit(1)
            }
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            let appEl = AXUIElementCreateApplication(app.processIdentifier)
            wakeLazyAX(appEl)
            guard let win = resolveWindow(appEl, selector: parsed.options["--window"]) else {
                stderrPrint("error: no matching window for \(app.localizedName ?? appQuery)")
                exit(1)
            }
            let includeAll = parsed.flags.contains("--all")
            let maxDepth = Int(parsed.options["--depth"] ?? "") ?? defaultMaxDepth
            let maxNodes = Int(parsed.options["--limit"] ?? "") ?? 250
            let filterText = parsed.options["--find"]
            let asJSON = parsed.flags.contains("--json")
            let asDiff = parsed.flags.contains("--diff")

            let prevCache = loadRefCache(pid: app.processIdentifier)
            let nodes = collectTree(
                root: win.element,
                includeAll: includeAll,
                maxDepth: maxDepth,
                maxNodes: maxNodes,
                filterText: filterText
            )
            saveRefCache(RefCache(
                pid: app.processIdentifier,
                appName: app.localizedName ?? appQuery,
                windowIndex: win.index,
                windowTitle: win.title,
                updatedAt: Date().timeIntervalSince1970,
                nodes: nodes,
                ocr: prevCache?.ocr
            ))

            if asJSON {
                let enc = JSONEncoder()
                enc.outputFormatting = [.prettyPrinted]
                if let data = try? enc.encode(nodes), let s = String(data: data, encoding: .utf8) {
                    print(s)
                }
                exit(0)
            }

            if asDiff, let prev = prevCache, prev.windowIndex == win.index {
                let diffLines = computeDiff(oldNodes: prev.nodes, newNodes: nodes)
                if diffLines.isEmpty {
                    print("unchanged")
                } else {
                    print("# Diff: \(app.localizedName ?? appQuery) · Window #\(win.index) \"\(escapeInline(win.title))\"")
                    for line in diffLines { print(line) }
                }
                exit(0)
            }

            print("# App: \(app.localizedName ?? appQuery) (pid=\(app.processIdentifier)) · Window #\(win.index) \"\(escapeInline(win.title))\" [\(win.frame.short)] · \(nodes.count) nodes")
            for n in nodes {
                print(n.compactLine)
            }
            exit(0)

        case "get":
            guard parsed.positionals.count >= 2 else {
                stderrPrint("error: usage: mac-ax get <app> <target> [--window W]")
                exit(2)
            }
            guard AXIsProcessTrusted() else {
                stderrPrint("error: Accessibility permission missing")
                exit(1)
            }
            let appQuery = parsed.positionals[0]
            let target = parsed.positionals[1]
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            let appEl = AXUIElementCreateApplication(app.processIdentifier)
            wakeLazyAX(appEl)
            guard let win = resolveWindow(appEl, selector: parsed.options["--window"]) else {
                stderrPrint("error: no matching window for \(app.localizedName ?? appQuery)")
                exit(1)
            }
            guard let resolved = resolveElement(root: win.element, pid: app.processIdentifier, target: target) else {
                stderrPrint("error: target not found: \(target)")
                exit(1)
            }
            let role = axString(resolved.element, kAXRoleAttribute)
            let subrole = axString(resolved.element, kAXSubroleAttribute)
            let fullVal = extractValue(resolved.element, role: role, subrole: subrole, truncate: false)
            if !fullVal.isEmpty {
                print(fullVal)
            } else {
                print(extractLabel(resolved.element))
            }
            exit(0)

        case "click":
            guard parsed.positionals.count >= 2 else {
                stderrPrint("error: usage: mac-ax click <app> <target> [--window W]")
                exit(2)
            }
            guard AXIsProcessTrusted() else {
                stderrPrint("error: Accessibility permission missing")
                exit(1)
            }
            let appQuery = parsed.positionals[0]
            let target = parsed.positionals[1]
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            let appEl = AXUIElementCreateApplication(app.processIdentifier)
            wakeLazyAX(appEl)
            guard let win = resolveWindow(appEl, selector: parsed.options["--window"]) else {
                stderrPrint("error: no matching window for \(app.localizedName ?? appQuery)")
                exit(1)
            }
            guard let resolved = resolveElement(root: win.element, pid: app.processIdentifier, target: target) else {
                stderrPrint("error: target not found: \(target)")
                exit(1)
            }
            let res = performClick(element: resolved.element, info: resolved.info)
            if res.ok {
                print("ok: \(res.detail)")
                exit(0)
            } else {
                stderrPrint("error: \(res.detail)")
                exit(1)
            }

        case "set":
            guard parsed.positionals.count >= 3 else {
                stderrPrint("error: usage: mac-ax set <app> <target> <value> [--window W]")
                exit(2)
            }
            guard AXIsProcessTrusted() else {
                stderrPrint("error: Accessibility permission missing")
                exit(1)
            }
            let appQuery = parsed.positionals[0]
            let target = parsed.positionals[1]
            let value = parsed.positionals[2]
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            let appEl = AXUIElementCreateApplication(app.processIdentifier)
            wakeLazyAX(appEl)
            guard let win = resolveWindow(appEl, selector: parsed.options["--window"]) else {
                stderrPrint("error: no matching window for \(app.localizedName ?? appQuery)")
                exit(1)
            }
            guard let resolved = resolveElement(root: win.element, pid: app.processIdentifier, target: target) else {
                stderrPrint("error: target not found: \(target)")
                exit(1)
            }
            let res = performSet(element: resolved.element, info: resolved.info, value: value)
            if res.ok {
                print("ok: \(res.detail)")
                exit(0)
            } else {
                stderrPrint("error: \(res.detail)")
                exit(1)
            }

        case "menu":
            guard parsed.positionals.count >= 1 else {
                stderrPrint("error: usage: mac-ax menu <app> [\"File > New\"] [--list]")
                exit(2)
            }
            guard AXIsProcessTrusted() else {
                stderrPrint("error: Accessibility permission missing")
                exit(1)
            }
            let appQuery = parsed.positionals[0]
            let menuPath = parsed.positionals.count >= 2 ? parsed.positionals[1] : nil
            let listOnly = parsed.flags.contains("--list") || menuPath == nil
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            let appEl = AXUIElementCreateApplication(app.processIdentifier)
            wakeLazyAX(appEl)
            let res = performMenu(appEl: appEl, menuPath: menuPath, listOnly: listOnly)
            if res.ok {
                print(listOnly ? res.detail : "ok: \(res.detail)")
                exit(0)
            } else {
                stderrPrint("error: \(res.detail)")
                exit(1)
            }

        case "ocr":
            guard let appQuery = parsed.positionals.first else {
                stderrPrint("error: usage: mac-ax ocr <app> [--window W] [--lang zh-Hans,en-US] [--save PATH] [--json]")
                exit(2)
            }
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            var prefTitle: String? = parsed.options["--window"]
            var prefFrame: RectBox? = nil
            if AXIsProcessTrusted() {
                let appEl = AXUIElementCreateApplication(app.processIdentifier)
                wakeLazyAX(appEl)
                if let win = resolveWindow(appEl, selector: parsed.options["--window"]) {
                    prefTitle = win.title
                    prefFrame = win.frame
                }
            }
            let langs = (parsed.options["--lang"] ?? "zh-Hans,en-US")
                .split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            do {
                let (img, frame) = try await captureAppWindowImage(pid: app.processIdentifier, preferredTitle: prefTitle, preferredFrame: prefFrame)
                if let savePath = parsed.options["--save"] {
                    let maxDim = Int(parsed.options["--max-dim"] ?? "")
                    try saveCGImage(img, toPath: savePath, maxDim: maxDim)
                }
                let ocrItems = try runVisionOCR(image: img, coordinateSpace: frame, languages: langs)
                if let prev = loadRefCache(pid: app.processIdentifier) {
                    saveRefCache(RefCache(
                        pid: prev.pid,
                        appName: prev.appName,
                        windowIndex: prev.windowIndex,
                        windowTitle: prev.windowTitle,
                        updatedAt: Date().timeIntervalSince1970,
                        nodes: prev.nodes,
                        ocr: ocrItems
                    ))
                } else {
                    // 没跑过快照也记下这批，按 @oN 操作时读得到（窗口记 -1：不拿它做差异）
                    saveRefCache(RefCache(pid: app.processIdentifier, appName: app.localizedName ?? "", windowIndex: -1, windowTitle: prefTitle ?? "", updatedAt: Date().timeIntervalSince1970, nodes: [], ocr: ocrItems))
                }
                if parsed.flags.contains("--json") {
                    let enc = JSONEncoder()
                    enc.outputFormatting = [.prettyPrinted]
                    if let data = try? enc.encode(ocrItems), let s = String(data: data, encoding: .utf8) {
                        print(s)
                    }
                } else {
                    let fbox = RectBox(x: Int(frame.origin.x), y: Int(frame.origin.y), w: Int(frame.width), h: Int(frame.height))
                    print("# OCR: \(app.localizedName ?? appQuery) (pid=\(app.processIdentifier)) [\(fbox.short)] · \(ocrItems.count) items")
                    for it in ocrItems {
                        print(it.compactLine)
                    }
                }
                exit(0)
            } catch {
                stderrPrint("error: \(error.localizedDescription)")
                exit(1)
            }

        case "ocr-file":
            guard let imgPath = parsed.positionals.first else {
                stderrPrint("error: usage: mac-ax ocr-file <image_path> [--lang zh-Hans,en-US] [--json]")
                exit(2)
            }
            let langs = (parsed.options["--lang"] ?? "zh-Hans,en-US")
                .split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            do {
                let img = try loadCGImage(fromPath: imgPath)
                let space = CGRect(x: 0, y: 0, width: img.width, height: img.height)
                let ocrItems = try runVisionOCR(image: img, coordinateSpace: space, languages: langs)
                if parsed.flags.contains("--json") {
                    let enc = JSONEncoder()
                    enc.outputFormatting = [.prettyPrinted]
                    if let data = try? enc.encode(ocrItems), let s = String(data: data, encoding: .utf8) {
                        print(s)
                    }
                } else {
                    print("# OCR-File: \(imgPath) (\(img.width)x\(img.height) px) · \(ocrItems.count) items")
                    for it in ocrItems {
                        print(it.compactLine)
                    }
                }
                exit(0)
            } catch {
                stderrPrint("error: \(error.localizedDescription)")
                exit(1)
            }

        case "shot":
            guard parsed.positionals.count >= 2 else {
                stderrPrint("error: usage: mac-ax shot <app> <out.png> [--window W] [--max-dim 1600]")
                exit(2)
            }
            let appQuery = parsed.positionals[0]
            let outPath = parsed.positionals[1]
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            var prefTitle: String? = parsed.options["--window"]
            var prefFrame: RectBox? = nil
            if AXIsProcessTrusted() {
                let appEl = AXUIElementCreateApplication(app.processIdentifier)
                wakeLazyAX(appEl)
                if let win = resolveWindow(appEl, selector: parsed.options["--window"]) {
                    prefTitle = win.title
                    prefFrame = win.frame
                }
            }
            let maxDim = Int(parsed.options["--max-dim"] ?? "")
            do {
                let (img, frame) = try await captureAppWindowImage(pid: app.processIdentifier, preferredTitle: prefTitle, preferredFrame: prefFrame)
                let size = try saveCGImage(img, toPath: outPath, maxDim: maxDim)
                let fbox = RectBox(x: Int(frame.origin.x), y: Int(frame.origin.y), w: Int(frame.width), h: Int(frame.height))
                print("ok: saved \(outPath) (\(size.0)x\(size.1) px, window [\(fbox.short)])")
                exit(0)
            } catch {
                stderrPrint("error: \(error.localizedDescription)")
                exit(1)
            }

        case "batch":
            guard let appQuery = parsed.positionals.first else {
                stderrPrint("error: usage: mac-ax batch <app> [--window W] [--steps JSON]")
                exit(2)
            }
            guard AXIsProcessTrusted() else {
                stderrPrint("error: Accessibility permission missing")
                exit(1)
            }
            guard let app = findApp(appQuery) else {
                stderrPrint("error: running app not found: \(appQuery)")
                exit(1)
            }
            let rawJSON: Data
            if let s = parsed.options["--steps"] {
                rawJSON = Data(s.utf8)
            } else {
                rawJSON = FileHandle.standardInput.readDataToEndOfFile()
            }
            guard let steps = try? JSONDecoder().decode([BatchStep].self, from: rawJSON) else {
                stderrPrint("error: invalid JSON steps array (expected [{\"op\":\"click\",\"target\":\"...\"}, ...])")
                exit(2)
            }
            let appEl = AXUIElementCreateApplication(app.processIdentifier)
            wakeLazyAX(appEl)
            guard let win = resolveWindow(appEl, selector: parsed.options["--window"]) else {
                stderrPrint("error: no matching window for \(app.localizedName ?? appQuery)")
                exit(1)
            }

            var lastNodes = loadRefCache(pid: app.processIdentifier).flatMap { $0.windowIndex == win.index ? $0.nodes : nil } ?? []
            for (idx, step) in steps.enumerated() {
                let op = step.op.lowercased()
                switch op {
                case "click":
                    guard let t = step.target else {
                        stderrPrint("step \(idx + 1) error: click requires target")
                        exit(1)
                    }
                    guard let resolved = resolveElement(root: win.element, pid: app.processIdentifier, target: t) else {
                        stderrPrint("step \(idx + 1) error: target not found: \(t)")
                        exit(1)
                    }
                    let res = performClick(element: resolved.element, info: resolved.info)
                    if !res.ok {
                        stderrPrint("step \(idx + 1) error: \(res.detail)")
                        exit(1)
                    }
                    print("[\(idx + 1)] \(res.detail)")

                case "set":
                    guard let t = step.target, let v = step.value else {
                        stderrPrint("step \(idx + 1) error: set requires target and value")
                        exit(1)
                    }
                    guard let resolved = resolveElement(root: win.element, pid: app.processIdentifier, target: t) else {
                        stderrPrint("step \(idx + 1) error: target not found: \(t)")
                        exit(1)
                    }
                    let res = performSet(element: resolved.element, info: resolved.info, value: v)
                    if !res.ok {
                        stderrPrint("step \(idx + 1) error: \(res.detail)")
                        exit(1)
                    }
                    print("[\(idx + 1)] \(res.detail)")

                case "menu":
                    guard let p = step.path ?? step.target else {
                        stderrPrint("step \(idx + 1) error: menu requires path")
                        exit(1)
                    }
                    let res = performMenu(appEl: appEl, menuPath: p, listOnly: false)
                    if !res.ok {
                        stderrPrint("step \(idx + 1) error: \(res.detail)")
                        exit(1)
                    }
                    print("[\(idx + 1)] \(res.detail)")

                case "sleep", "wait":
                    let ms = max(0, min(step.ms ?? 150, 10000))
                    try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000)
                    print("[\(idx + 1)] slept \(ms)ms")

                case "tree", "snapshot":
                    let nodes = collectTree(
                        root: win.element,
                        includeAll: step.all ?? false,
                        maxDepth: defaultMaxDepth,
                        maxNodes: 250,
                        filterText: step.find
                    )
                    lastNodes = nodes
                    saveRefCache(RefCache(
                        pid: app.processIdentifier,
                        appName: app.localizedName ?? appQuery,
                        windowIndex: win.index,
                        windowTitle: win.title,
                        updatedAt: Date().timeIntervalSince1970,
                        nodes: nodes,
                        ocr: nil
                    ))
                    print("[\(idx + 1)] snapshot \(nodes.count) nodes")
                    for n in nodes { print(n.compactLine) }

                case "diff":
                    let nodes = collectTree(
                        root: win.element,
                        includeAll: step.all ?? false,
                        maxDepth: defaultMaxDepth,
                        maxNodes: 250,
                        filterText: step.find
                    )
                    let diffLines = computeDiff(oldNodes: lastNodes, newNodes: nodes)
                    lastNodes = nodes
                    saveRefCache(RefCache(
                        pid: app.processIdentifier,
                        appName: app.localizedName ?? appQuery,
                        windowIndex: win.index,
                        windowTitle: win.title,
                        updatedAt: Date().timeIntervalSince1970,
                        nodes: nodes,
                        ocr: nil
                    ))
                    if diffLines.isEmpty {
                        print("[\(idx + 1)] diff: unchanged")
                    } else {
                        print("[\(idx + 1)] diff:")
                        for line in diffLines { print(line) }
                    }

                default:
                    stderrPrint("step \(idx + 1) error: unknown op '\(step.op)'")
                    exit(2)
                }
            }
            exit(0)

        default:
            stderrPrint("error: unknown command '\(cmd)' (run `mac-ax --help`)")
            exit(2)
        }
    }
}
