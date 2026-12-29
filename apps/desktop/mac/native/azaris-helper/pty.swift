// `azaris-helper pty {"shell":…,"cwd":…,"rows":…,"cols":…}`: the web
// Terminal tab's shell on this Mac (src/hosting/macShell.ts), the one
// command here that isn't a fixed operation. The app starts it only while
// the owner has Terminal on, for a session our servers opened for the
// owner's own account. It runs the owner's login shell on a new terminal
// and relays: stdin to the terminal, the terminal to stdout, and
// "rows cols" lines on fd 3 to the window size. It ends when the shell
// exits, or when stdin closes (the tab went away), which hangs it up.

import Darwin
import Foundation

private func writeAll(_ fd: Int32, _ buf: UnsafeRawPointer, _ count: Int) -> Bool {
  var off = 0
  while off < count {
    let w = write(fd, buf + off, count - off)
    if w <= 0 { return false }
    off += w
  }
  return true
}

func runPTY(_ args: [String: Any]) -> Never {
  let shell = (args["shell"] as? String).flatMap { $0.hasPrefix("/") ? $0 : nil } ?? "/bin/zsh"
  let cwd = (args["cwd"] as? String) ?? NSHomeDirectory()
  let rows = UInt16(clamping: (args["rows"] as? NSNumber)?.intValue ?? 24)
  let cols = UInt16(clamping: (args["cols"] as? NSNumber)?.intValue ?? 80)
  // Everything the child needs is made before the fork: after it the child
  // may only make plain system calls (Foundation there crashes it).
  // argv[0] "-zsh": a login shell, so the owner's profile sets PATH.
  let login = strdup("-" + (shell.split(separator: "/").last.map(String.init) ?? "zsh"))
  let path = strdup(shell)
  let dir = strdup(cwd)
  var argv: [UnsafeMutablePointer<CChar>?] = [login, nil]
  var master: Int32 = 0
  var size = winsize(ws_row: max(rows, 1), ws_col: max(cols, 1), ws_xpixel: 0, ws_ypixel: 0)
  let pid = forkpty(&master, nil, nil, &size)
  if pid < 0 { fail("internal", "couldn't open a terminal") }
  if pid == 0 {
    _ = chdir(dir)
    setenv("TERM", "xterm-256color", 1)
    setenv("COLORTERM", "truecolor", 1)
    execv(path, &argv)
    _exit(127)
  }
  signal(SIGPIPE, SIG_IGN)

  // stdin → the terminal; stdin closing hangs the shell up.
  Thread.detachNewThread {
    var buf = [UInt8](repeating: 0, count: 65536)
    while true {
      let n = read(0, &buf, buf.count)
      if n <= 0 { break }
      if !buf.withUnsafeBytes({ writeAll(master, $0.baseAddress!, n) }) { break }
    }
    kill(pid, SIGHUP)
  }

  // fd 3: "rows cols" lines → the window size (the kernel tells the shell).
  Thread.detachNewThread {
    var line = [UInt8]()
    var b: UInt8 = 0
    while read(3, &b, 1) == 1 {
      if b != 10 {
        if line.count < 32 { line.append(b) }
        continue
      }
      let parts = String(decoding: line, as: UTF8.self).split(separator: " ")
      line.removeAll()
      guard parts.count == 2, let r = UInt16(parts[0]), let c = UInt16(parts[1]), r > 0, c > 0 else { continue }
      var w = winsize(ws_row: r, ws_col: c, ws_xpixel: 0, ws_ypixel: 0)
      _ = ioctl(master, TIOCSWINSZ, &w)
    }
  }

  // The terminal → stdout, until the shell exits (read fails with EIO).
  var buf = [UInt8](repeating: 0, count: 65536)
  while true {
    let n = read(master, &buf, buf.count)
    if n <= 0 { break }
    if !buf.withUnsafeBytes({ writeAll(1, $0.baseAddress!, n) }) { break }
  }
  kill(pid, SIGHUP)
  var status: Int32 = 0
  waitpid(pid, &status, 0)
  exit(0)
}
