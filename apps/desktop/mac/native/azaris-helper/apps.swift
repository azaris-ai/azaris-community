// Calendar, Reminders and Contacts for local_calendar_*, local_reminders_*
// and local_contacts_search, plus the privacy
// permission checks for those and for Mail/Notes automation. Dates cross the
// boundary as epoch milliseconds; the app parses and formats them.

import AppKit
import Contacts
import EventKit
import Foundation

struct HelperError: Error {
  let code: String
  let message: String
}

private func ms(_ d: Date) -> Double { (d.timeIntervalSince1970 * 1000).rounded() }
private func date(_ v: Any?) -> Date? {
  guard let n = v as? NSNumber else { return nil }
  return Date(timeIntervalSince1970: n.doubleValue / 1000)
}

/// Waits for a completion handler that runs on another queue.
private func wait(_ seconds: Double, _ start: (@escaping () -> Void) -> Void) -> Bool {
  let sem = DispatchSemaphore(value: 0)
  start { sem.signal() }
  return sem.wait(timeout: .now() + seconds) == .success
}

// ---------- permissions ----------

private func ekStatus(_ type: EKEntityType) -> String {
  switch EKEventStore.authorizationStatus(for: type).rawValue {
  case 0: return "not_determined"
  case 1, 2: return "denied"
  case 3: return "granted"  // .authorized / .fullAccess
  case 4: return "write_only"
  default: return "unknown"
  }
}

private func contactsStatus() -> String {
  switch CNContactStore.authorizationStatus(for: .contacts).rawValue {
  case 0: return "not_determined"
  case 1, 2: return "denied"
  case 3: return "granted"
  case 4: return "granted"  // .limited (macOS 15+ iOS-style), still readable
  default: return "unknown"
  }
}

/// Automation (Apple Events) permission for another app, without launching it.
private func automationStatus(_ bundle: String, ask: Bool) -> String {
  var addr = AEAddressDesc()
  let id = Array(bundle.utf8)
  let made = id.withUnsafeBytes { AECreateDesc(typeApplicationBundleID, $0.baseAddress, $0.count, &addr) }
  guard made == noErr else { return "unknown" }
  defer { AEDisposeDesc(&addr) }
  switch AEDeterminePermissionToAutomateTarget(&addr, typeWildCard, typeWildCard, ask) {
  case noErr: return "granted"
  case OSStatus(errAEEventNotPermitted): return "denied"
  case OSStatus(errAEEventWouldRequireUserConsent): return "not_determined"
  case OSStatus(procNotFound): return "not_running"
  default: return "unknown"
  }
}

let automationBundles = ["mail": "com.apple.mail", "notes": "com.apple.Notes", "messages": "com.apple.MobileSMS"]

func permissionStatus() -> [String: Any] {
  var o: [String: Any] = ["calendar": ekStatus(.event), "reminders": ekStatus(.reminder), "contacts": contactsStatus()]
  for (k, b) in automationBundles { o[k] = automationStatus(b, ask: false) }
  return o
}

private func requestEK(_ type: EKEntityType) {
  let store = EKEventStore()
  _ = wait(120) { done in
    if #available(macOS 14.0, *) {
      if type == .event { store.requestFullAccessToEvents { _, _ in done() } } else { store.requestFullAccessToReminders { _, _ in done() } }
    } else {
      store.requestAccess(to: type) { _, _ in done() }
    }
  }
}

/// Shows macOS's own prompt for `kind` (once; after a "Don't Allow" macOS
/// stays quiet and the app opens System Settings instead).
func requestPermission(_ kind: String) throws -> [String: Any] {
  switch kind {
  case "calendar": requestEK(.event)
  case "reminders": requestEK(.reminder)
  case "contacts": _ = wait(120) { done in CNContactStore().requestAccess(for: .contacts) { _, _ in done() } }
  case "mail", "notes", "messages":
    let bundle = automationBundles[kind]!
    // The app must be running to be asked about; start it in the background.
    if NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty,
       let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) {
      let cfg = NSWorkspace.OpenConfiguration()
      cfg.activates = false
      cfg.hides = true
      _ = wait(15) { done in NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in done() } }
      Thread.sleep(forTimeInterval: 1)
    }
    _ = automationStatus(bundle, ask: true)
  default: throw HelperError(code: "invalid", message: "unknown permission \(kind)")
  }
  return permissionStatus()
}

// ---------- calendar ----------

private func needEK(_ type: EKEntityType, _ what: String) throws -> EKEventStore {
  if ekStatus(type) == "not_determined" { requestEK(type) }
  let s = ekStatus(type)
  if s == "granted" { return EKEventStore() }
  let pane = type == .event ? "Calendars" : "Reminders"
  throw HelperError(code: "denied", message: "Azaris isn't allowed to read \(what). Ask the owner to allow it in Azaris: Settings → Your computer → Mac apps (or System Settings → Privacy & Security → \(pane)).")
}

private func pickCalendar(_ store: EKEventStore, _ type: EKEntityType, _ name: String?, forWriting: Bool) throws -> [EKCalendar]? {
  guard let name = name, !name.isEmpty else { return nil }
  let all = store.calendars(for: type)
  let hits = all.filter { $0.title.caseInsensitiveCompare(name) == .orderedSame && (!forWriting || $0.allowsContentModifications) }
  if hits.isEmpty {
    let names = all.filter { !forWriting || $0.allowsContentModifications }.map { $0.title }.sorted().joined(separator: ", ")
    let kind = type == .event ? "calendar" : "list"
    throw HelperError(code: "not_found", message: "There's no \(kind) called “\(name)”. Available: \(names).")
  }
  return hits
}

func calendarList(_ a: [String: Any]) throws -> [String: Any] {
  let store = try needEK(.event, "the calendar")
  guard let from = date(a["from"]), let to = date(a["to"]) else { throw HelperError(code: "invalid", message: "from and to are required") }
  let cals = try pickCalendar(store, .event, a["calendar"] as? String, forWriting: false)
  let q = ((a["query"] as? String) ?? "").lowercased()
  let limit = (a["limit"] as? Int) ?? 100
  let events = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: cals))
    .filter { e in
      q.isEmpty || [e.title, e.location, e.notes].contains { ($0 ?? "").lowercased().contains(q) }
    }
    .sorted { $0.startDate < $1.startDate }
  let out: [[String: Any]] = events.prefix(limit).map { e in
    var o: [String: Any] = ["title": e.title ?? "", "start": ms(e.startDate), "end": ms(e.endDate), "allDay": e.isAllDay, "calendar": e.calendar.title]
    if let l = e.location, !l.isEmpty { o["location"] = l }
    if let n = e.notes, !n.isEmpty { o["notes"] = String(n.prefix(500)) }
    if let u = e.url { o["url"] = u.absoluteString }
    if let people = e.attendees, !people.isEmpty {
      o["attendees"] = people.prefix(20).map { p -> String in
        let addr = p.url.absoluteString.replacingOccurrences(of: "mailto:", with: "")
        if let n = p.name, !n.isEmpty, n != addr { return "\(n) <\(addr)>" }
        return addr
      }
    }
    return o
  }
  return ["events": out, "total": events.count, "calendars": store.calendars(for: .event).map { $0.title }.sorted()]
}

func calendarCreate(_ a: [String: Any]) throws -> [String: Any] {
  let store = try needEK(.event, "the calendar")
  guard let title = a["title"] as? String, let start = date(a["start"]), let end = date(a["end"]) else {
    throw HelperError(code: "invalid", message: "title, start and end are required")
  }
  let e = EKEvent(eventStore: store)
  e.title = title
  e.startDate = start
  e.endDate = end
  e.isAllDay = (a["allDay"] as? Bool) ?? false
  if let l = a["location"] as? String, !l.isEmpty { e.location = l }
  if let n = a["notes"] as? String, !n.isEmpty { e.notes = n }
  guard let cal = try pickCalendar(store, .event, a["calendar"] as? String, forWriting: true)?.first ?? store.defaultCalendarForNewEvents else {
    throw HelperError(code: "not_found", message: "This Mac has no calendar to add events to.")
  }
  e.calendar = cal
  do { try store.save(e, span: .thisEvent, commit: true) } catch { throw HelperError(code: "internal", message: "Calendar couldn't save the event: \(error.localizedDescription)") }
  return ["calendar": cal.title, "id": e.eventIdentifier ?? ""]
}

// ---------- reminders ----------

func remindersList(_ a: [String: Any]) throws -> [String: Any] {
  let store = try needEK(.reminder, "reminders")
  let cals = try pickCalendar(store, .reminder, a["list"] as? String, forWriting: false)
  let done = (a["includeCompleted"] as? Bool) ?? false
  let limit = (a["limit"] as? Int) ?? 100
  let pred = done ? store.predicateForReminders(in: cals) : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: cals)
  var found: [EKReminder] = []
  let ok = wait(30) { finish in
    store.fetchReminders(matching: pred) { r in
      found = r ?? []
      finish()
    }
  }
  if !ok { throw HelperError(code: "timeout", message: "Reminders didn't answer in time.") }
  let cal = Calendar.current
  let sorted = found.sorted { a, b in
    let da = a.dueDateComponents.flatMap { cal.date(from: $0) } ?? .distantFuture
    let db = b.dueDateComponents.flatMap { cal.date(from: $0) } ?? .distantFuture
    return da < db
  }
  let out: [[String: Any]] = sorted.prefix(limit).map { r in
    var o: [String: Any] = ["title": r.title ?? "", "list": r.calendar.title, "completed": r.isCompleted]
    if let c = r.dueDateComponents, let d = cal.date(from: c) {
      o["due"] = ms(d)
      o["dueHasTime"] = c.hour != nil
    }
    if let n = r.notes, !n.isEmpty { o["notes"] = String(n.prefix(300)) }
    if r.priority > 0 { o["priority"] = r.priority }
    return o
  }
  return ["reminders": out, "total": found.count, "lists": store.calendars(for: .reminder).map { $0.title }.sorted()]
}

func remindersCreate(_ a: [String: Any]) throws -> [String: Any] {
  let store = try needEK(.reminder, "reminders")
  guard let title = a["title"] as? String else { throw HelperError(code: "invalid", message: "title is required") }
  let r = EKReminder(eventStore: store)
  r.title = title
  if let n = a["notes"] as? String, !n.isEmpty { r.notes = n }
  if let due = date(a["due"]) {
    let withTime = (a["dueHasTime"] as? Bool) ?? true
    let parts: Set<Calendar.Component> = withTime ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day]
    r.dueDateComponents = Calendar.current.dateComponents(parts, from: due)
    if withTime { r.addAlarm(EKAlarm(absoluteDate: due)) }
  }
  guard let list = try pickCalendar(store, .reminder, a["list"] as? String, forWriting: true)?.first ?? store.defaultCalendarForNewReminders() else {
    throw HelperError(code: "not_found", message: "This Mac has no Reminders list to add to.")
  }
  r.calendar = list
  do { try store.save(r, commit: true) } catch { throw HelperError(code: "internal", message: "Reminders couldn't save it: \(error.localizedDescription)") }
  return ["list": list.title]
}

// ---------- contacts ----------

/// Keys every phone/email-predicate fetch must include. On some macOS versions (seen on 13.7) Contacts
/// filters a `predicateForContacts(matching: CNPhoneNumber)` / `matchingEmailAddress:` result by reading
/// `phoneNumbers` / `emailAddresses` on each candidate; when those keys weren't fetched it raises
/// CNPropertyNotFetchedException — an NSException that `try?` can't catch, so the helper aborts.
let contactMatchKeys: [CNKeyDescriptor] = [
  CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
  CNContactPhoneNumbersKey as CNKeyDescriptor, CNContactEmailAddressesKey as CNKeyDescriptor,
]

func contactsSearch(_ a: [String: Any]) throws -> [String: Any] {
  if contactsStatus() == "not_determined" { _ = wait(120) { done in CNContactStore().requestAccess(for: .contacts) { _, _ in done() } } }
  guard contactsStatus() == "granted" else {
    throw HelperError(code: "denied", message: "Azaris isn't allowed to read Contacts. Ask the owner to allow it in Azaris: Settings → Your computer → Mac apps (or System Settings → Privacy & Security → Contacts).")
  }
  guard let q = a["query"] as? String, !q.isEmpty else { throw HelperError(code: "invalid", message: "query is required") }
  let limit = (a["limit"] as? Int) ?? 20
  let store = CNContactStore()
  let keys: [CNKeyDescriptor] = contactMatchKeys + [
    CNContactOrganizationNameKey as CNKeyDescriptor, CNContactJobTitleKey as CNKeyDescriptor,
    CNContactPostalAddressesKey as CNKeyDescriptor, CNContactBirthdayKey as CNKeyDescriptor,
  ]
  var preds = [CNContact.predicateForContacts(matchingName: q)]
  if q.contains("@") { preds.append(CNContact.predicateForContacts(matchingEmailAddress: q)) }
  let digits = q.filter { $0.isNumber }
  if digits.count >= 4 { preds.append(CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: q))) }
  var seen = Set<String>()
  var out: [[String: Any]] = []
  for p in preds {
    let found = (try? store.unifiedContacts(matching: p, keysToFetch: keys)) ?? []
    for c in found where !seen.contains(c.identifier) && out.count < limit {
      seen.insert(c.identifier)
      let label = { (l: String?) in l.map { CNLabeledValue<NSString>.localizedString(forLabel: $0) } ?? "" }
      var o: [String: Any] = ["name": CNContactFormatter.string(from: c, style: .fullName) ?? ""]
      if !c.organizationName.isEmpty { o["organization"] = c.organizationName }
      if !c.jobTitle.isEmpty { o["jobTitle"] = c.jobTitle }
      o["emails"] = c.emailAddresses.map { ["label": label($0.label), "value": $0.value as String] }
      o["phones"] = c.phoneNumbers.map { ["label": label($0.label), "value": $0.value.stringValue] }
      o["addresses"] = c.postalAddresses.map { ["label": label($0.label), "value": CNPostalAddressFormatter.string(from: $0.value, style: .mailingAddress).replacingOccurrences(of: "\n", with: ", ")] }
      if let b = c.birthday, let m = b.month, let d = b.day { o["birthday"] = b.year.map { String(format: "%04d-%02d-%02d", $0, m, d) } ?? String(format: "--%02d-%02d", m, d) }
      out.append(o)
    }
  }
  return ["contacts": out]
}
