// azaris-helper: the few macOS calls the screen and Mac-app tools need. One
// command per run: argv[1] is the command, argv[2] its JSON arguments, or "-"
// to read them from stdin (other processes can list a command line); one JSON
// object goes to stdout.
//
// The app spawns it (src/executors/helper.ts), so macOS attributes its
// Accessibility, Calendar, Reminders and Contacts use to Azaris. Fixed
// operations only: no shell, no scripting. The exception is `pty` (pty.swift),
// the owner's own shell for the web Terminal tab, which the app opens only
// while the owner has Terminal on. The app validates every argument and asks
// the owner first; this binary just does what it's told.

import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics
import Foundation

func emit(_ obj: [String: Any]) -> Never {
  var out = obj
  if out["ok"] == nil { out["ok"] = true }
  let data = (try? JSONSerialization.data(withJSONObject: out, options: [])) ?? Data("{\"ok\":false,\"code\":\"internal\",\"message\":\"bad output\"}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  exit(0)
}

func fail(_ code: String, _ message: String) -> Never {
  emit(["ok": false, "code": code, "message": message])
}

let argv = CommandLine.arguments
guard argv.count >= 2 else { fail("invalid", "usage: azaris-helper <command> [json]") }
var args: [String: Any] = [:]
if argv.count >= 3 {
  let raw = argv[2] == "-" ? FileHandle.standardInput.readDataToEndOfFile() : Data(argv[2].utf8)
  guard let o = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else {
    fail("invalid", "arguments must be a JSON object")
  }
  args = o
}

func num(_ k: String) -> Double? { (args[k] as? NSNumber)?.doubleValue }
func str(_ k: String) -> String? { args[k] as? String }
func flag(_ k: String) -> Bool { (args[k] as? Bool) ?? false }

/// Spins the run loop until `done()` or the timeout; NSWorkspace state
/// (frontmost app, launches) only updates while it runs.
func spin(_ seconds: Double, until done: () -> Bool) {
  let end = Date().addingTimeInterval(seconds)
  while !done() && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.03)) }
}

func appJSON(_ a: NSRunningApplication) -> [String: Any] {
  var o: [String: Any] = ["pid": Int(a.processIdentifier), "name": a.localizedName ?? "", "active": a.isActive, "hidden": a.isHidden]
  if let b = a.bundleIdentifier { o["bundle"] = b }
  return o
}

func frontmost() -> [String: Any]? {
  NSWorkspace.shared.frontmostApplication.map(appJSON)
}

/// The app whose element has the keyboard. Spotlight and other panels take it
/// while the app behind stays frontmost.
func focusedApp() -> [String: Any]? {
  guard AXIsProcessTrusted() else { return nil }
  let all = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(all, 0.5)
  var el: CFTypeRef?
  guard AXUIElementCopyAttributeValue(all, kAXFocusedUIElementAttribute as CFString, &el) == .success, let el, CFGetTypeID(el) == AXUIElementGetTypeID() else { return nil }
  return appShowing(el as! AXUIElement).map(appJSON)
}

/// Whose element it is. WebKit runs a page in a process of its own, so there
/// it's the app whose window shows the page; WebKit's process when it can't be told.
func appShowing(_ el: AXUIElement) -> NSRunningApplication? {
  var pid: pid_t = 0
  guard AXUIElementGetPid(el, &pid) == .success else { return nil }
  let owner = NSRunningApplication(processIdentifier: pid)
  guard owner?.bundleIdentifier?.hasPrefix("com.apple.WebKit.") == true else { return owner }
  // A page nobody has asked yet can fail the first time.
  let end = Date().addingTimeInterval(0.8)
  while Date() < end {
    var win: CFTypeRef?
    var host: pid_t = 0
    if AXUIElementCopyAttributeValue(el, kAXWindowAttribute as CFString, &win) == .success, let win, CFGetTypeID(win) == AXUIElementGetTypeID(),
      AXUIElementGetPid(win as! AXUIElement, &host) == .success, let app = NSRunningApplication(processIdentifier: host) {
      return app
    }
    pause(50)
  }
  return owner
}

func windowList() -> [[String: Any]] {
  (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
}

func bounds(_ w: [String: Any]) -> CGRect? {
  guard let b = w[kCGWindowBounds as String] as? NSDictionary else { return nil }
  return CGRect(dictionaryRepresentation: b as CFDictionary)
}

func windowJSON(_ w: [String: Any], _ r: CGRect) -> [String: Any] {
  let pid = (w[kCGWindowOwnerPID as String] as? Int) ?? 0
  var o: [String: Any] = [
    "pid": pid,
    "owner": (w[kCGWindowOwnerName as String] as? String) ?? "",
    "layer": (w[kCGWindowLayer as String] as? Int) ?? 0,
    "x": Int(r.minX), "y": Int(r.minY), "width": Int(r.width), "height": Int(r.height),
  ]
  // Titles need Screen Recording; without it they're simply absent.
  if let t = w[kCGWindowName as String] as? String, !t.isEmpty { o["title"] = t }
  if let a = NSRunningApplication(processIdentifier: pid_t(pid)), let b = a.bundleIdentifier { o["bundle"] = b }
  return o
}

let source = CGEventSource(stateID: .hidSystemState)

func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }
func pause(_ ms: UInt32) { usleep(ms * 1000) }

func point() -> CGPoint {
  guard let x = num("x"), let y = num("y"), x.isFinite, y.isFinite else { fail("invalid", "x and y are required") }
  return CGPoint(x: x, y: y)
}

func moveMouse(_ p: CGPoint) {
  post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
  pause(30)
}

func pressKey(_ code: CGKeyCode, _ flags: CGEventFlags) {
  let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true)
  down?.flags = flags
  post(down)
  pause(15)
  let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
  up?.flags = flags
  post(up)
  pause(15)
}

func typeGrapheme(_ s: String) {
  let units = Array(s.utf16)
  for keyDown in [true, false] {
    let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: keyDown)
    e?.flags = []
    e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
    post(e)
  }
  pause(6)
}

/// An installed app by bundle id, or by name in the usual folders. A path
/// (the app's own resolve result) is taken as is; agents can't send one.
func findApp(_ q: String) -> URL? {
  if q.hasPrefix("/") {
    return q.hasSuffix(".app") && FileManager.default.fileExists(atPath: q) ? URL(fileURLWithPath: q) : nil
  }
  if let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: q) { return u }
  let name = q.lowercased().hasSuffix(".app") ? String(q.dropLast(4)) : q
  let fm = FileManager.default
  let dirs = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities",
              NSHomeDirectory() + "/Applications", "/System/Library/CoreServices"]
  for d in dirs {
    guard let items = try? fm.contentsOfDirectory(atPath: d) else { continue }
    if let hit = items.first(where: { $0.lowercased() == name.lowercased() + ".app" }) { return URL(fileURLWithPath: d).appendingPathComponent(hit) }
  }
  if let running = NSWorkspace.shared.runningApplications.first(where: { $0.activationPolicy == .regular && ($0.localizedName ?? "").lowercased() == name.lowercased() }) {
    return running.bundleURL
  }
  return nil
}

func openApp(_ url: URL) -> NSRunningApplication? {
  let cfg = NSWorkspace.OpenConfiguration()
  cfg.activates = true
  var launched: NSRunningApplication?
  var done = false
  NSWorkspace.shared.openApplication(at: url, configuration: cfg) { app, _ in
    launched = app
    done = true
  }
  spin(10) { done }
  return launched
}

switch argv[1] {
case "info":
  let main = CGMainDisplayID()
  let b = CGDisplayBounds(main)
  var o: [String: Any] = [
    "screen": ["width": Int(b.width), "height": Int(b.height), "pixelWidth": CGDisplayPixelsWide(main), "pixelHeight": CGDisplayPixelsHigh(main)],
    // Checked here, in a fresh process each time: the app's own answers are
    // cached until it relaunches.
    "accessibility": AXIsProcessTrusted(),
    "screenRecording": CGPreflightScreenCaptureAccess(),
    "secureInput": IsSecureEventInputEnabled(),
  ]
  if let f = frontmost() { o["frontmost"] = f }
  if let f = focusedApp() { o["focused"] = f }
  emit(o)

case "apps":
  let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }.map(appJSON)
  let windows = windowList().compactMap { w -> [String: Any]? in
    guard (w[kCGWindowLayer as String] as? Int) == 0, let r = bounds(w), r.width > 1, r.height > 1 else { return nil }
    return windowJSON(w, r)
  }
  var o: [String: Any] = ["apps": apps, "windows": windows]
  if let f = frontmost() { o["frontmost"] = f }
  emit(o)

case "hit":
  // Every on-screen window under the point, front to back.
  let p = point()
  let stack = windowList().compactMap { w -> [String: Any]? in
    guard let r = bounds(w), r.contains(p) else { return nil }
    if let alpha = w[kCGWindowAlpha as String] as? Double, alpha == 0 { return nil }
    return windowJSON(w, r)
  }
  var o: [String: Any] = ["stack": Array(stack.prefix(16))]
  if let f = frontmost() { o["frontmost"] = f }
  emit(o)

case "activate":
  guard let pid = num("pid"), let a = NSRunningApplication(processIdentifier: pid_t(pid)) else { fail("not_found", "That app isn't running any more.") }
  let isFront = { NSWorkspace.shared.frontmostApplication?.processIdentifier == a.processIdentifier }
  if a.isHidden { a.unhide() }
  a.activate(options: [.activateAllWindows])
  spin(0.6, until: isFront)
  // macOS 14+ may ignore activate() from a background process; a relaunch
  // request through Launch Services brings it forward.
  if !isFront(), let url = a.bundleURL { _ = openApp(url) }
  spin(1.5, until: isFront)
  var o: [String: Any] = [:]
  if let f = frontmost() { o["frontmost"] = f }
  emit(o)

case "resolve", "open":
  guard let q = str("app"), !q.isEmpty else { fail("invalid", "app is required") }
  guard let url = findApp(q) else { fail("not_found", "There's no app called “\(q)” on this Mac.") }
  let bundle = Bundle(url: url)
  let name = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
    ?? (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String)
    ?? url.deletingPathExtension().lastPathComponent
  var o: [String: Any] = ["name": name, "path": url.path]
  if let b = bundle?.bundleIdentifier { o["bundle"] = b }
  if argv[1] == "open" {
    guard let launched = openApp(url) else { fail("internal", "macOS couldn't open \(name).") }
    spin(3) { NSWorkspace.shared.frontmostApplication?.processIdentifier == launched.processIdentifier }
    o["app"] = appJSON(launched)
  }
  emit(o)

case "click":
  let p = point()
  let right = str("button") == "right"
  let count = max(1, min(3, Int(num("count") ?? 1)))
  let (downType, upType, button): (CGEventType, CGEventType, CGMouseButton) =
    right ? (.rightMouseDown, .rightMouseUp, .right) : (.leftMouseDown, .leftMouseUp, .left)
  moveMouse(p)
  for i in 1...count {
    for t in [downType, upType] {
      let e = CGEvent(mouseEventSource: source, mouseType: t, mouseCursorPosition: p, mouseButton: button)
      e?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
      post(e)
      pause(25)
    }
  }
  emit([:])

case "scroll":
  let p = point()
  let dx = Int32(num("dx") ?? 0), dy = Int32(num("dy") ?? 0)
  moveMouse(p)
  // A few steps, so apps that ignore one big jump still move.
  let steps: Int32 = 6
  for i in 0..<steps {
    // The last step carries the remainder.
    let y = i == steps - 1 ? dy - (dy / steps) * (steps - 1) : dy / steps
    let x = i == steps - 1 ? dx - (dx / steps) * (steps - 1) : dx / steps
    post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: y, wheel2: x, wheel3: 0))
    pause(12)
  }
  emit([:])

case "type":
  guard let text = str("text") else { fail("invalid", "text is required") }
  for ch in text {
    switch ch {
    case "\n", "\r\n": pressKey(CGKeyCode(kVK_Return), [])
    case "\t": pressKey(CGKeyCode(kVK_Tab), [])
    default: typeGrapheme(String(ch))
    }
  }
  emit([:])

case "key":
  guard let code = num("code"), code >= 0, code < 128 else { fail("invalid", "code is required") }
  var flags: CGEventFlags = []
  if flag("cmd") { flags.insert(.maskCommand) }
  if flag("shift") { flags.insert(.maskShift) }
  if flag("alt") { flags.insert(.maskAlternate) }
  if flag("ctrl") { flags.insert(.maskControl) }
  if flag("fn") { flags.insert(.maskSecondaryFn) }
  pressKey(CGKeyCode(code), flags)
  emit([:])

case "rename-new":
  // A move that never replaces what is already there.
  guard let from = str("from"), let to = str("to"), from.hasPrefix("/"), to.hasPrefix("/") else { fail("invalid", "from and to are required") }
  if renamex_np(from, to, UInt32(RENAME_EXCL)) != 0 { emit(["errno": Int(errno)]) }
  emit([:])

case "perm-status":
  var o = permissionStatus()
  o["fullDiskAccess"] = (messagesStatus()["fullDiskAccess"] as? Bool) == true ? "granted" : "denied"
  emit(o)

case "perm-request", "calendar-list", "calendar-create", "reminders-list", "reminders-create", "contacts-search",
  "messages-chats", "messages-history", "messages-search", "messages-target":
  do {
    switch argv[1] {
    case "perm-request": emit(try requestPermission(str("kind") ?? ""))
    case "calendar-list": emit(try calendarList(args))
    case "calendar-create": emit(try calendarCreate(args))
    case "reminders-list": emit(try remindersList(args))
    case "reminders-create": emit(try remindersCreate(args))
    case "messages-chats": emit(try messagesChats(args))
    case "messages-history": emit(try messagesHistory(args))
    case "messages-search": emit(try messagesSearch(args))
    case "messages-target": emit(try messagesTarget(args))
    default: emit(try contactsSearch(args))
    }
  } catch let e as HelperError {
    fail(e.code, e.message)
  } catch {
    fail("internal", error.localizedDescription)
  }

case "pty":
  runPTY(args)

default:
  fail("invalid", "unknown command \(argv[1])")
}
