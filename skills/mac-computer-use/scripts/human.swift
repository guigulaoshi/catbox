// 前台像人一样操作鼠标键盘：鼠标走不规则的弯路、先快后慢，先甩到附近再小步修正进按钮（不一下点准），落点在按钮里随机偏一点；按键长短和间隔不一；中文走粘贴（用完还原剪贴板）。
// 坐标都是屏幕逻辑点（和 cliclick 一样）。--dry 只打印计划好的轨迹和时间，不真动。
// 动手前看鼠标是不是还在上一步留下的位置：被人动过就停（退出码 3），免得跟用户抢鼠标；--force 跳过这个检查。
import AppKit
import CoreGraphics
import Foundation

// MARK: - 随机数

var rng = SystemRandomNumberGenerator()
func uniform(_ a: Double, _ b: Double) -> Double { a + Double.random(in: 0...1, using: &rng) * (b - a) }
func gauss(_ mean: Double = 0, _ sd: Double = 1) -> Double {
  let u1 = max(Double.random(in: 0...1, using: &rng), 1e-12), u2 = Double.random(in: 0...1, using: &rng)
  return mean + sd * sqrt(-2 * log(u1)) * cos(2 * .pi * u2)
}
// 对数正态：人的反应时间、按键间隔都是这种右边拖尾的分布
func lognormal(median: Double, sigma: Double) -> Double { median * exp(gauss(0, sigma)) }
func chance(_ p: Double) -> Bool { Double.random(in: 0...1, using: &rng) < p }

// MARK: - 参数

struct Opts {
  var dry = false, force = false, fast = false
  var w: Double = 0, h: Double = 0
  var pos: [String] = []
  var flags: Set<String> = []
}
func parse(_ args: [String]) -> Opts {
  var o = Opts(), i = 0
  while i < args.count {
    let a = args[i]
    if ["--w", "--h", "--box"].contains(a), i + 1 >= args.count { FileHandle.standardError.write("\(a) 后面要跟值\n".data(using: .utf8)!); exit(2) }
    switch a {
    case "--dry": o.dry = true
    case "--force": o.force = true
    case "--fast": o.fast = true
    case "--w": i += 1; o.w = Double(args[i]) ?? 0
    case "--h": i += 1; o.h = Double(args[i]) ?? 0
    case "--box": i += 1; let p = args[i].split(separator: "x").compactMap { Double($0) }; if p.count == 2 { o.w = p[0]; o.h = p[1] }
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
var fast = false
var clock = 0.0   // --dry 时累计的毫秒

func wait(_ ms: Double) {
  if dry { clock += ms; return }
  if ms > 0 { usleep(useconds_t(ms * 1000)) }
}
// 测试时从文件给鼠标位置，不读真鼠标：一行一个「X,Y」，每看一次往下走一行，最后一行一直用
let mouseFile = ProcessInfo.processInfo.environment["CATBOX_HUMAN_MOUSE_FILE"]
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
var cursor = CGPoint.zero
func post(_ e: CGEvent?, _ what: String, _ p: CGPoint? = nil) {
  if dry { var r: [String: Any] = ["t": (clock * 10).rounded() / 10, "e": what]; if let p { r["x"] = (p.x * 10).rounded() / 10; r["y"] = (p.y * 10).rounded() / 10 }; plan.append(r); return }
  e?.post(tap: .cghidEventTap)
}

// 上一步留下的鼠标位置记在这里；隔了不久、鼠标却不在那儿，说明有人在用
let stateFile = (ProcessInfo.processInfo.environment["CATBOX_MAC_AX_CACHE"] ?? (NSHomeDirectory() + "/.cache/catbox-mac-ax")) + "/human-last.json"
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

// MARK: - 鼠标轨迹

func bezier(_ p0: CGPoint, _ p1: CGPoint, _ p2: CGPoint, _ p3: CGPoint, _ t: Double) -> CGPoint {
  let u = 1 - t
  let a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
  return CGPoint(x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y)
}
// 速度先快后慢、不对称：最小加加速度曲线，时间轴再随机扭一下
func ease(_ t: Double, _ skew: Double) -> Double {
  let s = pow(t, skew)
  return s * s * s * (10 - 15 * s + 6 * s * s)
}

// 一段移动：from → to，用 ms 毫秒；drag 时发拖动事件
func segment(from: CGPoint, to: CGPoint, ms: Double, drag: Bool) {
  let dx = to.x - from.x, dy = to.y - from.y, dist = hypot(dx, dy)
  if dist < 1 { return }
  if dry { post(nil, "seg") }
  let ux = dx / dist, uy = dy / dist, nx = -uy, ny = ux
  // 两个控制点各自随机偏向两边，弯度不同：有时是 S 形、有时略弯，不是一条完美弧线
  let bend = min(dist * 0.12, 80.0)
  let a1 = uniform(0.18, 0.42), a2 = uniform(0.55, 0.85)
  let c1 = gauss(0, bend * 0.55), c2 = gauss(0, bend * 0.45)
  let p1 = CGPoint(x: from.x + dx * a1 + nx * c1, y: from.y + dy * a1 + ny * c1)
  let p2 = CGPoint(x: from.x + dx * a2 + nx * c2, y: from.y + dy * a2 + ny * c2)
  let skew = uniform(0.75, 1.05)
  // 手抖：两段低频摆动叠加，跟速度成正比，到终点收住
  let f1 = uniform(1.5, 3.5), f2 = uniform(4, 8), ph1 = uniform(0, 6.28), ph2 = uniform(0, 6.28)
  let amp = min(1.0 + dist / 400, 3.0) * uniform(0.4, 1.0)
  var t = 0.0, last = from
  while t < ms {
    let step = uniform(6, 14)   // 鼠标报点间隔不均匀，大约 70–160 次每秒
    t = min(ms, t + step)
    let k = t / ms, s = ease(k, skew)
    var p = bezier(from, p1, p2, to, s)
    let damp = sin(.pi * k)   // 两头小中间大
    let wob = (sin(f1 * 6.28 * k + ph1) * 0.7 + sin(f2 * 6.28 * k + ph2) * 0.3) * amp * damp
    p.x += nx * wob + gauss(0, 0.25) * damp
    p.y += ny * wob + gauss(0, 0.25) * damp
    if k >= 1 { p = to }
    if hypot(p.x - last.x, p.y - last.y) < 0.3 && k < 1 { wait(step); continue }
    wait(step)
    let type: CGEventType = drag ? .leftMouseDragged : .mouseMoved
    let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: .left)
    post(e, drag ? "drag" : "move", p)
    last = p
  }
  cursor = to
}

// 走到目标：人不是一笔到位，而是先一大步甩到附近（多半差一点、有时冲过头，偏差跟距离成正比），
// 再看着光标小步修正一两三下，越修越近，进了按钮才停；落点在框里按正态随机偏，不总在正中
func travel(to target: CGPoint, w: Double, h: Double, drag: Bool = false) -> CGPoint {
  if fast {
    let type: CGEventType = drag ? .leftMouseDragged : .mouseMoved
    post(CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: target, mouseButton: .left), drag ? "drag" : "move", target)
    cursor = target
    return target
  }
  var end = target
  if w > 0 && h > 0 {
    end.x += max(-w * 0.35, min(w * 0.35, gauss(0, w / 7)))
    end.y += max(-h * 0.3, min(h * 0.3, gauss(0, h / 7)))
  } else {
    end.x += gauss(0, 1); end.y += gauss(0, 1)
  }
  let from = cursor, dist = hypot(end.x - from.x, end.y - from.y)
  if dist < 2 { return from }
  let ux = (end.x - from.x) / dist, uy = (end.y - from.y) / dist, nx = -uy, ny = ux
  // 费茨定律：越远、目标越小越慢；再乘一个随机系数
  let size = max(min(w > 0 ? w : 24, h > 0 ? h : 24), 8)
  var ms = (90 + 115 * log2(dist / size + 1)) * lognormal(median: 1, sigma: 0.18)
  ms = max(150, min(1400, ms))
  // 能算“到了”的范围：按钮里离边留一点；没给按钮就是 3 点以内
  let inside = { (p: CGPoint) -> Bool in
    if w > 0 && h > 0 { return abs(p.x - target.x) <= w / 2 - min(3, w * 0.12) && abs(p.y - target.y) <= h / 2 - min(3, h * 0.12) }
    return hypot(p.x - end.x, p.y - end.y) <= 3
  }
  // 第一大步：沿方向的误差多是差一点（均值 -4%），约两成冲过头；侧向偏 2–3%
  var along = gauss(-0.04, 0.055) * dist
  if chance(0.2) { along = abs(along) + dist * uniform(0.01, 0.05) }
  let side = gauss(0, 0.028) * dist
  var here = CGPoint(x: end.x + ux * along + nx * side, y: end.y + uy * along + ny * side)
  if dist < 30 { here = CGPoint(x: end.x + gauss(0, 2), y: end.y + gauss(0, 2)) }
  segment(from: from, to: here, ms: ms, drag: drag)
  // 修正：每下把剩下的差距修掉大部分（不是全部），停一下看清再修；最多四下，最后一下一定落进去
  var n = 0
  while !inside(here) || (n == 0 && dist > 120 && chance(0.35)) {
    n += 1
    wait(lognormal(median: 55, sigma: 0.5))
    let gx = end.x - here.x, gy = end.y - here.y, gap = hypot(gx, gy)
    var next: CGPoint
    if n >= 4 || gap < 6 {
      next = CGPoint(x: end.x + gauss(0, 0.6), y: end.y + gauss(0, 0.6))
    } else {
      let k = uniform(0.7, 1.05)   // 修多少：多半修不满，偶尔又过一点
      next = CGPoint(x: here.x + gx * k + gauss(0, gap * 0.12), y: here.y + gy * k + gauss(0, gap * 0.12))
    }
    let g = hypot(next.x - here.x, next.y - here.y)
    segment(from: here, to: next, ms: 70 + 45 * log2(g + 1) * uniform(0.8, 1.3), drag: drag)
    here = next
    if n >= 5 { break }
  }
  // 到了也不是纹丝不动：偶尔再挪一两个点
  if chance(0.35) {
    wait(lognormal(median: 60, sigma: 0.5))
    let nudge = CGPoint(x: here.x + gauss(0, 1.2), y: here.y + gauss(0, 1.2))
    if inside(nudge) { segment(from: here, to: nudge, ms: uniform(40, 90), drag: drag); here = nudge }
  }
  cursor = here
  return here
}

func click(at p: CGPoint, right: Bool, double: Bool) {
  let down: CGEventType = right ? .rightMouseDown : .leftMouseDown, up: CGEventType = right ? .rightMouseUp : .leftMouseUp
  let button: CGMouseButton = right ? .right : .left
  if !fast { wait(lognormal(median: 140, sigma: 0.45)) }   // 移到了，看一眼再按
  for n in 1...(double ? 2 : 1) {
    let d = CGEvent(mouseEventSource: src, mouseType: down, mouseCursorPosition: p, mouseButton: button)
    d?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
    post(d, right ? "rdown" : "down", p)
    wait(fast ? 15 : lognormal(median: 85, sigma: 0.3))
    let u = CGEvent(mouseEventSource: src, mouseType: up, mouseCursorPosition: p, mouseButton: button)
    u?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
    post(u, right ? "rup" : "up", p)
    if double && n == 1 { wait(fast ? 30 : uniform(90, 170)) }
  }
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
    post(e, "\(name)↓"); wait(fast ? 10 : lognormal(median: 55, sigma: 0.35))
  }
  let d = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true); d?.flags = flags
  post(d, "key↓\(code)")
  wait(fast ? 12 : lognormal(median: 75, sigma: 0.3))
  let u = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false); u?.flags = flags
  post(u, "key↑\(code)")
  for (name, k, f) in modKeys.reversed() where mods.contains(name) {
    wait(fast ? 10 : lognormal(median: 45, sigma: 0.35))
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
  var prev: Character = " "
  for c in text {
    let (k, shift) = keyCodes[c]!
    if fast {
      wait(12)
    } else {
      // 按键间隔：多数一百多毫秒，偶尔停一下想想；空格、标点后面稍慢
      var gap = lognormal(median: 125, sigma: 0.38)
      if prev == " " || ",.;:!?".contains(prev) { gap += uniform(20, 160) }
      if chance(0.04) { gap += uniform(300, 900) }
      wait(gap)
    }
    press(k, mods: shift ? ["shift"] : [])
    prev = c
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
  wait(fast ? 20 : lognormal(median: 180, sigma: 0.4))
  press(9, mods: ["cmd"])
  wait(fast ? 120 : 450)
  if !dry {
    pb.clearContents()
    let items = saved.map { d -> NSPasteboardItem in let it = NSPasteboardItem(); for (t, v) in d { it.setData(v, forType: t) }; return it }
    if !items.isEmpty { pb.writeObjects(items) }
  }
}

// MARK: - 滚动

// 滚轮：一下一下滚，每下长短不一，中间偶尔停一停
func scroll(_ total: Double) {
  var left = abs(total)
  let sign: Double = total < 0 ? -1 : 1
  while left > 0.5 {
    var burst = min(left, uniform(180, 420))
    left -= burst
    while burst > 0.5 {
      let d = min(burst, uniform(18, 55))
      burst -= d
      // 屏幕坐标向下为正；滚轮“往下看”是负的增量
      let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: Int32(-sign * d), wheel2: 0, wheel3: 0)
      post(e, "wheel\(Int(-sign * d))")
      wait(uniform(10, 28))
    }
    if left > 0.5 { wait(lognormal(median: 260, sigma: 0.5)) }
  }
}

// MARK: - 主程序

let usage = """
用法（坐标是屏幕逻辑点）：
  human where                              当前鼠标位置
  human move X Y [--box WxH]               像人一样移过去（落点在框里随机偏）
  human click X Y [--box WxH] [--double] [--right]
  human drag X1 Y1 X2 Y2                   按住拖过去
  human type 'english 123'                 逐字敲英文、数字、标点
  human paste '中文或任意文字'             经剪贴板粘贴，贴完还原剪贴板
  human key enter|tab|esc|backspace|up|…|a [--cmd] [--shift] [--alt] [--ctrl]
  human scroll DY [--at X Y]               往下滚 DY 点（负数往上）
  human pause LO HI                        随机停 LO–HI 毫秒
通用：--fast 快速直达（普通桌面/非风控界面用，跳过拟人轨迹与慢停顿）；--dry 只打印计划的轨迹和时间不真动；--force 不检查鼠标是否被人动过
"""

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else { print(usage); exit(0) }
let o = parse(Array(args.dropFirst()))
dry = o.dry
fast = o.fast
cursor = dry ? (o.pos.count >= 2 && cmd == "drag" ? CGPoint(x: Double(o.pos[0]) ?? 0, y: Double(o.pos[1]) ?? 0) : CGPoint(x: 100, y: 100)) : mouseNow()
func num(_ i: Int) -> Double { guard i < o.pos.count, let v = Double(o.pos[i]) else { print(usage); exit(2) }; return v }

switch cmd {
case "where":
  let p = mouseNow(); print("\(Int(p.x.rounded())),\(Int(p.y.rounded()))"); exit(0)
case "move":
  guardUser(o.force)
  _ = travel(to: CGPoint(x: num(0), y: num(1)), w: o.w, h: o.h)
case "click":
  guardUser(o.force)
  let p = travel(to: CGPoint(x: num(0), y: num(1)), w: o.w, h: o.h)
  click(at: p, right: o.flags.contains("right"), double: o.flags.contains("double"))
case "drag":
  guardUser(o.force)
  let a = travel(to: CGPoint(x: num(0), y: num(1)), w: o.w, h: o.h)
  wait(lognormal(median: 120, sigma: 0.4))
  post(CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: a, mouseButton: .left), "down", a)
  wait(lognormal(median: 140, sigma: 0.3))
  let b = travel(to: CGPoint(x: num(2), y: num(3)), w: 0, h: 0, drag: true)
  wait(lognormal(median: 110, sigma: 0.3))
  post(CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: b, mouseButton: .left), "up", b)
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
  guardUser(o.force)
  // --at X Y：先把鼠标移到要滚的那一块上
  if let i = o.pos.firstIndex(of: "--at"), i + 2 < o.pos.count, let x = Double(o.pos[i + 1]), let y = Double(o.pos[i + 2]) { _ = travel(to: CGPoint(x: x, y: y), w: 0, h: 0); wait(lognormal(median: 150, sigma: 0.4)) }
  scroll(num(0))
case "pause":
  // 停之前、停完各看一次鼠标有没有被人动过；自己没动鼠标，不改记下的位置
  let ms = uniform(num(0), num(1))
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
