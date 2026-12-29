// The owner's own Messages for local_messages_*:
// read-only queries on ~/Library/Messages/chat.db, which macOS opens only
// with Full Disk Access (granted to Azaris, which launches this).
// Sending isn't here: the app drives Messages.app with a fixed AppleScript.
//
// The schema knowledge and the attributedBody decoder are ported from
// openclaw/imsg (MIT, Copyright (c) Peter Steinberger), not its binary, which
// also carries a code-injection bridge we don't want next to Full Disk Access.

import Contacts
import Foundation
import SQLite3

private let appleEpoch: Double = 978_307_200
private let maxText = 4000
/// Tapbacks are rows of their own (associated_message_type 2000-2006 / 3000-3006).
private let notReaction = "(m.associated_message_type IS NULL OR NOT (m.associated_message_type BETWEEN 2000 AND 2006 OR m.associated_message_type BETWEEN 3000 AND 3006))"

private let fdaOff = "Full Disk Access is off for Azaris, so it can't read Messages. Ask the owner to turn it on in Azaris: Settings → Your computer → Messages."

// ---------- attributedBody (ported from imsg TypedStreamParser) ----------

/// Newer macOS stores a message's text only in attributedBody, an NSArchiver
/// "typedstream"; the first NSString in it is the body.
func decodeAttributedBody(_ data: Data) -> String {
  guard !data.isEmpty else { return "" }
  let bytes = [UInt8](data)
  if bytes.starts(with: [0xff, 0xfe]) {
    return String(data: data.dropFirst(2), encoding: .utf16LittleEndian) ?? ""
  }
  guard bytes.starts(with: [4, 11]), bytes.count >= 13 else { return "" }
  let signature = bytes[2..<13]
  let littleEndian = signature.elementsEqual("streamtyped".utf8)
  guard littleEndian || signature.elementsEqual("typedstream".utf8) else { return "" }
  var index = 13
  while index + 1 < bytes.count {
    if bytes[index] == 0x01, bytes[index + 1] == 0x2b {
      return decodeTypedString(bytes, from: index + 2, littleEndian: littleEndian) ?? ""
    }
    index += 1
  }
  return ""
}

private func decodeTypedString(_ bytes: [UInt8], from index: Int, littleEndian: Bool) -> String? {
  guard index < bytes.count else { return nil }
  let head = bytes[index]
  var start = index + 1
  var length = 0
  if head == 0x81 || head == 0x82 {
    let width = head == 0x81 ? 2 : 4
    guard width <= bytes.count - start else { return nil }
    for offset in 0..<width {
      let shift = (littleEndian ? offset : width - 1 - offset) * 8
      length |= Int(bytes[start + offset]) << shift
    }
    start += width
  } else {
    guard !(0x80...0x91).contains(head) else { return nil }
    length = Int(head)
  }
  guard length <= bytes.count - start else { return nil }
  return String(bytes: bytes[start..<(start + length)], encoding: .utf8)
}

// ---------- sqlite ----------

private final class ChatDB {
  let db: OpaquePointer

  init() throws {
    let path = NSHomeDirectory() + "/Library/Messages/chat.db"
    var handle: OpaquePointer?
    let uri = URL(fileURLWithPath: path).absoluteString + "?mode=ro"
    let rc = sqlite3_open_v2(uri, &handle, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil)
    guard rc == SQLITE_OK, let h = handle else {
      if let h = handle { sqlite3_close(h) }
      if !FileManager.default.fileExists(atPath: path) && FileManager.default.isReadableFile(atPath: NSHomeDirectory() + "/Library/Messages") {
        throw HelperError(code: "not_found", message: "Messages has no history on this Mac. Is it signed in to iMessage?")
      }
      throw HelperError(code: "denied", message: fdaOff)
    }
    db = h
    sqlite3_busy_timeout(db, 5000)
    // Opening can succeed lazily; the first read is where TCC refuses.
    do { _ = try query("SELECT 1 FROM message LIMIT 1", []) { _ in 0 } } catch {
      sqlite3_close(db)
      throw HelperError(code: "denied", message: fdaOff)
    }
  }

  deinit { sqlite3_close(db) }

  enum Bind {
    case int(Int64)
    case text(String)
  }

  func query<T>(_ sql: String, _ binds: [Bind], _ row: (OpaquePointer) -> T?) throws -> [T] {
    var out: [T] = []
    try each(sql, binds) { s in
      if let v = row(s) { out.append(v) }
      return true
    }
    return out
  }

  /// Steps rows until `row` returns false.
  func each(_ sql: String, _ binds: [Bind], _ row: (OpaquePointer) -> Bool) throws {
    var stmt: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let s = stmt else {
      throw HelperError(code: "internal", message: "Messages query failed: \(String(cString: sqlite3_errmsg(db)))")
    }
    defer { sqlite3_finalize(s) }
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
    for (i, b) in binds.enumerated() {
      switch b {
      case .int(let v): sqlite3_bind_int64(s, Int32(i + 1), v)
      case .text(let v): sqlite3_bind_text(s, Int32(i + 1), v, -1, transient)
      }
    }
    while true {
      let rc = sqlite3_step(s)
      if rc == SQLITE_ROW {
        if !row(s) { return }
      } else if rc == SQLITE_DONE {
        return
      } else {
        throw HelperError(code: "internal", message: "Messages query failed: \(String(cString: sqlite3_errmsg(db)))")
      }
    }
  }
}

private func col(_ s: OpaquePointer, _ i: Int32) -> String {
  guard let c = sqlite3_column_text(s, i) else { return "" }
  return String(cString: c)
}

private func blob(_ s: OpaquePointer, _ i: Int32) -> Data? {
  guard let p = sqlite3_column_blob(s, i) else { return nil }
  return Data(bytes: p, count: Int(sqlite3_column_bytes(s, i)))
}

/// message.date is nanoseconds (seconds on very old macOS) since 2001.
private func epochMs(_ appleDate: Int64) -> Double {
  let secs = appleDate > 1_000_000_000_000 ? Double(appleDate) / 1e9 : Double(appleDate)
  return ((secs + appleEpoch) * 1000).rounded()
}

private func appleNanos(fromMs ms: Double) -> Int64 {
  Int64((ms / 1000 - appleEpoch) * 1e9)
}

private func bodyText(_ s: OpaquePointer, textCol: Int32, bodyCol: Int32) -> String {
  var t = col(s, textCol)
  if t.isEmpty, let b = blob(s, bodyCol) { t = decodeAttributedBody(b) }
  t = t.replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
  return t.count > maxText ? String(t.prefix(maxText)) + "…" : t
}

// ---------- names (only when Contacts is already allowed; never prompts) ----------

private final class Names {
  private var cache: [String: String] = [:]
  private let store: CNContactStore?

  init() {
    let status = CNContactStore.authorizationStatus(for: .contacts).rawValue
    store = status == 3 || status == 4 ? CNContactStore() : nil
  }

  func name(_ handle: String) -> String? {
    guard let store, !handle.isEmpty else { return nil }
    if let n = cache[handle] { return n.isEmpty ? nil : n }
    let pred = handle.contains("@")
      ? CNContact.predicateForContacts(matchingEmailAddress: handle)
      : CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: handle))
    let found = (try? store.unifiedContacts(matching: pred, keysToFetch: contactMatchKeys))?.first
    let n = found.flatMap { CNContactFormatter.string(from: $0, style: .fullName) } ?? ""
    cache[handle] = n
    return n.isEmpty ? nil : n
  }

  func label(_ handle: String) -> [String: Any] {
    var o: [String: Any] = ["handle": handle]
    if let n = name(handle) { o["name"] = n }
    return o
  }
}

// ---------- commands ----------

private func participants(_ db: ChatDB, chat: Int64) throws -> [String] {
  try db.query("SELECT h.id FROM chat_handle_join chj JOIN handle h ON h.ROWID = chj.handle_id WHERE chj.chat_id = ? ORDER BY h.id", [.int(chat)]) { col($0, 0) }
}

private func chatInfo(_ db: ChatDB, _ names: Names, chat: Int64) throws -> [String: Any]? {
  let rows: [[String: Any]] = try db.query(
    "SELECT ROWID, guid, IFNULL(display_name, ''), chat_identifier, IFNULL(service_name, '') FROM chat WHERE ROWID = ?", [.int(chat)]
  ) { s in
    ["id": sqlite3_column_int64(s, 0), "guid": col(s, 1), "displayName": col(s, 2), "identifier": col(s, 3), "service": col(s, 4)]
  }
  guard var o = rows.first else { return nil }
  o["participants"] = try participants(db, chat: chat).map { names.label($0) }
  return o
}

func messagesStatus() -> [String: Any] {
  do {
    _ = try ChatDB()
    return ["fullDiskAccess": true]
  } catch let e as HelperError where e.code == "denied" {
    return ["fullDiskAccess": false]
  } catch {
    return ["fullDiskAccess": true, "note": (error as? HelperError)?.message ?? "\(error)"]
  }
}

func messagesChats(_ a: [String: Any]) throws -> [String: Any] {
  let db = try ChatDB()
  let names = Names()
  let limit = Int64(min(50, max(1, (a["limit"] as? Int) ?? 20)))
  let chats: [(Int64, Int64)] = try db.query(
    """
    SELECT c.ROWID, MAX(m.date) AS last_date
    FROM chat c JOIN chat_message_join cmj ON cmj.chat_id = c.ROWID JOIN message m ON m.ROWID = cmj.message_id
    GROUP BY c.ROWID ORDER BY last_date DESC LIMIT ?
    """, [.int(limit)]
  ) { s in (sqlite3_column_int64(s, 0), sqlite3_column_int64(s, 1)) }
  var out: [[String: Any]] = []
  for (id, last) in chats {
    guard var o = try chatInfo(db, names, chat: id) else { continue }
    o.removeValue(forKey: "guid")
    o["lastDate"] = epochMs(last)
    let preview: [[String: Any]] = try db.query(
      """
      SELECT m.text, m.attributedBody, m.is_from_me, IFNULL(h.id, '') FROM message m
      JOIN chat_message_join cmj ON cmj.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id
      WHERE cmj.chat_id = ? AND \(notReaction) ORDER BY m.date DESC LIMIT 1
      """, [.int(id)]
    ) { s in ["text": String(bodyText(s, textCol: 0, bodyCol: 1).prefix(200)), "fromMe": sqlite3_column_int(s, 2) != 0, "from": col(s, 3)] }
    if let p = preview.first { o["last"] = p }
    let unread: [Int64] = try db.query(
      """
      SELECT COUNT(*) FROM message m JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      WHERE cmj.chat_id = ? AND m.is_from_me = 0 AND m.is_read = 0 AND \(notReaction)
      """, [.int(id)]
    ) { sqlite3_column_int64($0, 0) }
    o["unread"] = unread.first ?? 0
    out.append(o)
  }
  return ["chats": out]
}

func messagesHistory(_ a: [String: Any]) throws -> [String: Any] {
  guard let chat = (a["chat"] as? NSNumber)?.int64Value else { throw HelperError(code: "invalid", message: "chat is required") }
  let db = try ChatDB()
  let names = Names()
  guard let info = try chatInfo(db, names, chat: chat) else { throw HelperError(code: "not_found", message: "There's no conversation with that id. List them with local_messages_list.") }
  let limit = Int64(min(100, max(1, (a["limit"] as? Int) ?? 30)))
  var rows: [[String: Any]] = try db.query(
    """
    SELECT m.date, m.is_from_me, IFNULL(h.id, ''), m.text, m.attributedBody, m.cache_has_attachments FROM message m
    JOIN chat_message_join cmj ON cmj.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id
    WHERE cmj.chat_id = ? AND \(notReaction) ORDER BY m.date DESC LIMIT ?
    """, [.int(chat), .int(limit)]
  ) { s in
    var o: [String: Any] = ["date": epochMs(sqlite3_column_int64(s, 0)), "fromMe": sqlite3_column_int(s, 1) != 0, "text": bodyText(s, textCol: 3, bodyCol: 4)]
    if sqlite3_column_int(s, 1) == 0 { o["from"] = names.label(col(s, 2)) }
    if sqlite3_column_int(s, 5) != 0 { o["attachment"] = true }
    return o
  }
  rows.reverse()
  var o = info
  o.removeValue(forKey: "guid")
  o["messages"] = rows
  return o
}

func messagesSearch(_ a: [String: Any]) throws -> [String: Any] {
  guard let q = a["query"] as? String, !q.isEmpty else { throw HelperError(code: "invalid", message: "query is required") }
  guard let since = (a["since"] as? NSNumber)?.doubleValue else { throw HelperError(code: "invalid", message: "since is required") }
  let limit = min(50, max(1, (a["limit"] as? Int) ?? 20))
  let db = try ChatDB()
  let names = Names()
  let like = "%" + q.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "%", with: "\\%").replacingOccurrences(of: "_", with: "\\_") + "%"
  var hits: [[String: Any]] = []
  var scanned = 0
  // Text-only rows match in SQL; rows whose text lives in attributedBody are
  // decoded here. Bounded by the date window and a scan cap.
  try db.each(
    """
    SELECT m.date, m.is_from_me, IFNULL(h.id, ''), m.text, m.attributedBody, cmj.chat_id FROM message m
    JOIN chat_message_join cmj ON cmj.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id
    WHERE m.date > ? AND \(notReaction)
      AND (m.text LIKE ? ESCAPE '\\' OR (IFNULL(m.text, '') = '' AND m.attributedBody IS NOT NULL))
    ORDER BY m.date DESC LIMIT 50000
    """, [.int(appleNanos(fromMs: since)), .text(like)]
  ) { s in
    scanned += 1
    let t = bodyText(s, textCol: 3, bodyCol: 4)
    guard t.range(of: q, options: [.caseInsensitive, .diacriticInsensitive]) != nil else { return true }
    var o: [String: Any] = ["date": epochMs(sqlite3_column_int64(s, 0)), "fromMe": sqlite3_column_int(s, 1) != 0, "text": t, "chat": sqlite3_column_int64(s, 5)]
    if sqlite3_column_int(s, 1) == 0 { o["from"] = names.label(col(s, 2)) }
    hits.append(o)
    return hits.count < limit
  }
  // Name each conversation once.
  var chatNames: [Int64: String] = [:]
  for i in hits.indices {
    let id = hits[i]["chat"] as! Int64
    if chatNames[id] == nil, let info = try chatInfo(db, names, chat: id) {
      let display = (info["displayName"] as? String) ?? ""
      let people = ((info["participants"] as? [[String: Any]]) ?? []).map { ($0["name"] as? String) ?? ($0["handle"] as? String) ?? "" }
      chatNames[id] = display.isEmpty ? people.joined(separator: ", ") : display
    }
    hits[i]["chatName"] = chatNames[id] ?? ""
  }
  return ["messages": hits, "scanned": scanned]
}

/// What local_messages_send shows the owner and sends to: one conversation's
/// guid and every participant, or a single handle.
func messagesTarget(_ a: [String: Any]) throws -> [String: Any] {
  let names = Names()
  if let chat = (a["chat"] as? NSNumber)?.int64Value {
    let db = try ChatDB()
    guard let info = try chatInfo(db, names, chat: chat) else { throw HelperError(code: "not_found", message: "There's no conversation with that id. List them with local_messages_list.") }
    return info
  }
  guard let to = a["to"] as? String, !to.isEmpty else { throw HelperError(code: "invalid", message: "chat or to is required") }
  return ["participants": [names.label(to)]]
}
