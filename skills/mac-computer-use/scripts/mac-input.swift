// 前台直接操作鼠标键盘：移到、点、拖、打字、按键、滚动都一步到位；中文走粘贴（用完还原剪贴板）。
// 坐标都是屏幕逻辑点（和 cliclick 一样）。--dry 只打印计划好的事件和时间，不真动。
// 动手前看鼠标是不是还在上一步留下的位置：被人动过就停（退出码 3），免得跟用户抢鼠标；--force 跳过这个检查。
import AppKit
import CoreGraphics
import Foundation

// MARK: - 参数

struct Opts {
  var dry = false, force = false
  var at: CGPoint? = nil
  var pos: [String] = []
  var flags: Set<String> = []
}
func parse(_ args: [String]) -> Opts {
  var o = Opts(), i = 0
  while i < args.count {
    let a = args[i]
    switch a {
    case "--dry": o.dry = true
    case "--force": o.force = true
    case "--at":
      guard i + 2 < args.count, let x = Double(args[i + 1]), let y = Double(args[i + 2]) else { FileHandle.standardError.write("--at 后面要跟 X Y\n".data(using: .utf8)!); exit(2) }
      o.at = CGPoint(x: x, y: y); i += 2
    case "--cmd", "--shift", "--alt", "--ctrl", "--double", "--right": o.flags.insert(String(a.dropFirst(2)))
    default: o.pos.append(a)
    }
    i += 1
  }
  return o
}

// MARK: - 事件与记录

let src = CGEventSource(stateID: .hidSystemState)
var plan: [[String: Any]] = []
var dry = false
var clock = 0.0   // --dry 时累计的毫秒

func wait(_ ms: Double) {
  if dry { clock += ms; return }
  if ms > 0 { usleep(useconds_t(ms * 1000)) }
}
// 测试时从文件给鼠标位置，不读真鼠标：一行一个「X,Y」，每看一次往下走一行，最后一行一直用
let mouseFile = ProcessInfo.processInfo.environment["CATBOX_INPUT_MOUSE_FILE"]
var mouseLooks = 0
func mouseNow() -> CGPoint {
  if let mouseFile {
    let lines = ((try? String(contentsOfFile: mouseFile, encoding: .utf8)) ?? "").split(separator: "\n")
    if lines.isEmpty { return .zero }
    let p = lines[min(mouseLooks, lines.count - 1)].split(separator: ",").compactMap { Double($0) }
    mouseLooks += 1
    return p.count == 2 ? CGPoint(x: p[0], y: p[1]) : .zero
  }
  return CGEvent(source: nil)?.location ?? .zero
}
func post(_ e: CGEvent?, _ what: String, _ p: CGPoint? = nil) {
  if dry { var r: [String: Any] = ["t": (clock * 10).rounded() / 10, "e": what]; if let p { r["x"] = (p.x * 10).rounded() / 10; r["y"] = (p.y * 10).rounded() / 10 }; plan.append(r); return }
  e?.post(tap: .cghidEventTap)
}

// 上一步留下的鼠标位置记在这里；隔了不久、鼠标却不在那儿，说明有人在用
let stateFile = (ProcessInfo.processInfo.environment["CATBOX_MAC_AX_CACHE"] ?? (NSHomeDirectory() + "/.cache/catbox-mac-ax")) + "/input-last.json"
func guardUser(_ force: Bool) {
  if dry || force { return }
  guard let d = try? Data(contentsOf: URL(fileURLWithPath: stateFile)),
        let j = try? JSONSerialization.jsonObject(with: d) as? [String: Double],
        let x = j["x"], let y = j["y"], let at = j["at"] else { return }
  if Date().timeIntervalSince1970 - at > 600 { return }
  let now = mouseNow()
  if hypot(now.x - x, now.y - y) > 4 {
    FileHandle.standardError.write("鼠标被动过（上一步停在 \(Int(x)),\(Int(y))，现在在 \(Int(now.x)),\(Int(now.y))），可能有人在用电脑，先停下。确认没人用再加 --force。\n".data(using: .utf8)!)
    exit(3)
  }
}
func remember() {
  if dry { return }
  let p = mouseNow()
  try? FileManager.default.createDirectory(atPath: (stateFile as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
  try? JSONSerialization.data(withJSONObject: ["x": p.x, "y": p.y, "at": Date().timeIntervalSince1970]).write(to: URL(fileURLWithPath: stateFile))
}

// MARK: - 鼠标

func move(to p: CGPoint, drag: Bool = false) {
  post(CGEvent(mouseEventSource: src, mouseType: drag ? .leftMouseDragged : .mouseMoved, mouseCursorPosition: p, mouseButton: .left), drag ? "drag" : "move", p)
  wait(15)
}

func click(at p: CGPoint, right: Bool, double: Bool) {
  let down: CGEventType = right ? .rightMouseDown : .leftMouseDown, up: CGEventType = right ? .rightMouseUp : .leftMouseUp
  let button: CGMouseButton = right ? .right : .left
  for n in 1...(double ? 2 : 1) {
    for (type, what) in [(down, right ? "rdown" : "down"), (up, right ? "rup" : "up")] {
      let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: button)
      e?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
      post(e, what, p)
      wait(15)
    }
  }
}

// 拖：按下、分几步移过去（一步到头有的程序不认成拖动）、松开
func drag(from a: CGPoint, to b: CGPoint) {
  move(to: a)
  post(CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: a, mouseButton: .left), "down", a)
  wait(50)
  for k in 1...10 { let t = Double(k) / 10; move(to: CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t), drag: true) }
  wait(50)
  post(CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: b, mouseButton: .left), "up", b)
}

// MARK: - 键盘

// 美式键盘的虚拟键码
let keyCodes: [Character: (CGKeyCode, Bool)] = {
  var m: [Character: (CGKeyCode, Bool)] = [:]
  let letters: [(Character, CGKeyCode)] = [("a",0),("s",1),("d",2),("f",3),("h",4),("g",5),("z",6),("x",7),("c",8),("v",9),("b",11),("q",12),("w",13),("e",14),("r",15),("y",16),("t",17),("o",31),("u",32),("i",34),("p",35),("l",37),("j",38),("k",40),("n",45),("m",46)]
  for (c, k) in letters { m[c] = (k, false); m[Character(c.uppercased())] = (k, true) }
  let digits: [(Character, Character, CGKeyCode)] = [("1","!",18),("2","@",19),("3","#",20),("4","$",21),("5","%",23),("6","^",22),("7","&",26),("8","*",28),("9","(",25),("0",")",29)]
  for (d, s, k) in digits { m[d] = (k, false); m[s] = (k, true) }
  let punct: [(Character, Character, CGKeyCode)] = [("-","_",27),("=","+",24),("[","{",33),("]","}",30),("\\","|",42),(";",":",41),("'","\"",39),(",","<",43),(".",">",47),("/","?",44),("`","~",50)]
  for (a, b, k) in punct { m[a] = (k, false); m[b] = (k, true) }
  m[" "] = (49, false); m["\n"] = (36, false); m["\t"] = (48, false)
  return m
}()
let named: [String: CGKeyCode] = ["enter": 36, "return": 36, "tab": 48, "space": 49, "backspace": 51, "delete": 117, "esc": 53, "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121]
let modKeys: [(String, CGKeyCode, CGEventFlags)] = [("cmd", 55, .maskCommand), ("shift", 56, .maskShift), ("alt", 58, .maskAlternate), ("ctrl", 59, .maskControl)]

func press(_ code: CGKeyCode, mods: [String]) {
  var flags: CGEventFlags = []
  for (name, k, f) in modKeys where mods.contains(name) {
    flags.insert(f)
    let e = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: true); e?.flags = flags
    post(e, "\(name)↓"); wait(10)
  }
  let d = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true); d?.flags = flags
  post(d, "key↓\(code)")
  wait(12)
  let u = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false); u?.flags = flags
  post(u, "key↑\(code)")
  for (name, k, f) in modKeys.reversed() where mods.contains(name) {
    wait(10)
    flags.remove(f)
    let e = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: false); e?.flags = flags
    post(e, "\(name)↑")
  }
}

func typeText(_ text: String) {
  for c in text where keyCodes[c] == nil {
    FileHandle.standardError.write("「\(c)」不能直接敲（只认美式键盘上的英文、数字和标点），中文用 paste。\n".data(using: .utf8)!)
    exit(2)
  }
  for c in text {
    let (k, shift) = keyCodes[c]!
    press(k, mods: shift ? ["shift"] : [])
    wait(12)
  }
}

// 粘贴：先把剪贴板原样存下（各种类型都存），放进要贴的字，⌘V，过一会儿还原
func paste(_ text: String) {
  let pb = NSPasteboard.general
  var saved: [[NSPasteboard.PasteboardType: Data]] = []
  if !dry {
    for item in pb.pasteboardItems ?? [] {
      var d: [NSPasteboard.PasteboardType: Data] = [:]
      for t in item.types { if let v = item.data(forType: t) { d[t] = v } }
      saved.append(d)
    }
    pb.clearContents(); pb.setString(text, forType: .string)
  }
  wait(20)
  press(9, mods: ["cmd"])
  wait(120)
  if !dry {
    pb.clearContents()
    let items = saved.map { d -> NSPasteboardItem in let it = NSPasteboardItem(); for (t, v) in d { it.setData(v, forType: t) }; return it }
    if !items.isEmpty { pb.writeObjects(items) }
  }
}

// MARK: - 滚动

// 屏幕坐标向下为正；滚轮“往下看”是负的增量。一次给太多有的程序会丢，分开给
func scroll(_ total: Double) {
  var left = total
  while abs(left) >= 1 {
    let d = max(-200, min(200, left))
    left -= d
    post(CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: Int32(-d), wheel2: 0, wheel3: 0), "wheel\(Int(-d))")
    wait(15)
  }
}

// MARK: - 主程序

let usage = """
用法（坐标是屏幕逻辑点）：
  mac-input where                          当前鼠标位置
  mac-input move X Y                       移过去（悬停）
  mac-input click X Y [--double] [--right]
  mac-input drag X1 Y1 X2 Y2               按住拖过去
  mac-input type 'english 123'             敲英文、数字、标点
  mac-input paste '中文或任意文字'         经剪贴板粘贴，贴完还原剪贴板
  mac-input key enter|tab|esc|backspace|up|…|a [--cmd] [--shift] [--alt] [--ctrl]
  mac-input scroll DY [--at X Y]           往下滚 DY 点（负数往上）
  mac-input wait MS                        等界面反应 MS 毫秒
通用：--dry 只打印计划的事件和时间不真动；--force 不检查鼠标是否被人动过
"""

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else { print(usage); exit(0) }
let o = parse(Array(args.dropFirst()))
dry = o.dry
func num(_ i: Int) -> Double { guard i < o.pos.count, let v = Double(o.pos[i]) else { print(usage); exit(2) }; return v }

switch cmd {
case "where":
  let p = mouseNow(); print("\(Int(p.x.rounded())),\(Int(p.y.rounded()))"); exit(0)
case "move":
  let p = CGPoint(x: num(0), y: num(1))
  guardUser(o.force)
  move(to: p)
case "click":
  let p = CGPoint(x: num(0), y: num(1))
  guardUser(o.force)
  move(to: p)
  click(at: p, right: o.flags.contains("right"), double: o.flags.contains("double"))
case "drag":
  let a = CGPoint(x: num(0), y: num(1)), b = CGPoint(x: num(2), y: num(3))
  guardUser(o.force)
  drag(from: a, to: b)
case "type":
  guardUser(o.force)
  typeText(o.pos.joined(separator: " "))
case "paste":
  guardUser(o.force)
  paste(o.pos.joined(separator: " "))
case "key":
  guardUser(o.force)
  guard let name = o.pos.first?.lowercased() else { print(usage); exit(2) }
  let code = named[name] ?? (name.count == 1 ? keyCodes[Character(name)]?.0 : nil)
  guard let code else { FileHandle.standardError.write("不认得的键：\(name)\n".data(using: .utf8)!); exit(2) }
  // ? ! 这类要按住 shift 才打得出
  let shifted = named[name] == nil && name.count == 1 && keyCodes[Character(name)]?.1 == true
  press(code, mods: modKeys.map { $0.0 }.filter { o.flags.contains($0) || (shifted && $0 == "shift") })
case "scroll":
  let dy = num(0)
  guardUser(o.force)
  if let at = o.at { move(to: at) }   // 先把鼠标移到要滚的那一块上
  scroll(dy)
case "wait":
  // 等之前、等完各看一次鼠标有没有被人动过；自己没动鼠标，不改记下的位置
  let ms = num(0)
  guardUser(o.force)
  wait(ms)
  guardUser(o.force)
  if !dry { exit(0) }
default:
  print(usage); exit(2)
}
remember()
if dry {
  let d = try! JSONSerialization.data(withJSONObject: ["ms": (clock * 10).rounded() / 10, "events": plan])
  print(String(data: d, encoding: .utf8)!)
}
