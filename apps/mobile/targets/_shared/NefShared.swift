import Foundation
import Security
import SwiftUI

// Shared by the widget and the watch app: where the server is, who is asking, the task list, and its wording.
// The wording follows the phone's task screen (src/tasks.tsx), so the three say the same thing about a task.

/// The App Group the phone app and its widget share. Also the keychain group the session is kept in.
let nefGroup = "group.dev.aiassist.nefertiti"
/// Opens the phone app on the task list. The scheme is the app's own.
let nefTasksURL = URL(string: "dev.aiassist.nefertiti://tasks")!

struct NefSession: Equatable {
  let url: String
  let token: String
}

/// The server address and session, kept in the keychain. On the phone they sit in the shared group, where the
/// app puts them and the widget reads them. The watch has its own keychain, filled from the phone, in the same
/// group there, so the watch app and its complications read one session.
enum NefKeychain {
  private static let service = "dev.aiassist.nefertiti.session"

  private static func query(_ key: String, group: String?) -> [String: Any] {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key]
    if let group { q[kSecAttrAccessGroup as String] = group }
    return q
  }

  private static func get(_ key: String, group: String?) -> String? {
    var q = query(key, group: group)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: AnyObject?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  private static func set(_ key: String, _ value: String, group: String?) {
    SecItemDelete(query(key, group: group) as CFDictionary)
    var q = query(key, group: group)
    q[kSecValueData as String] = Data(value.utf8)
    // Readable while locked (a widget refreshes then), and never copied to another device or a backup.
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(q as CFDictionary, nil)
  }

  static func load(group: String?) -> NefSession? {
    guard let url = get("url", group: group), let token = get("token", group: group), !url.isEmpty, !token.isEmpty else { return nil }
    return NefSession(url: url, token: token)
  }

  static func save(_ session: NefSession, group: String?) {
    set("url", session.url, group: group)
    set("token", session.token, group: group)
  }

  static func clear(group: String?) {
    SecItemDelete(query("url", group: group) as CFDictionary)
    SecItemDelete(query("token", group: group) as CFDictionary)
  }
}

struct NefTask: Codable, Identifiable, Equatable {
  let id: String
  let text: String
  let sensitivity: String
  let dueAt: String?
  let allDay: Bool
  let remindAt: String?

  var isPrivate: Bool { sensitivity == "private" }
  var due: Date? { dueAt.flatMap(NefDates.parse) }
  /// What a home screen may show: a private task is named only inside the app.
  var publicText: String { isPrivate ? "A private task" : text }
}

private struct NefTasksPage: Codable {
  let tasks: [NefTask]
}

enum NefDates {
  private static let withFraction: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
  }()
  private static let plain = ISO8601DateFormatter()

  static func parse(_ s: String) -> Date? { withFraction.date(from: s) ?? plain.date(from: s) }
}

enum NefError: Error {
  /// The server no longer accepts the session: signed out on the phone, or it ran out.
  case signedOut
  case unreachable
  /// The server answered, with a reason it could not do it.
  case refused(String)
}

/// Her answer to a question asked from the watch.
struct NefAnswer {
  let text: String
  let conversationId: String?
  /// She proposed something that waits for a yes, which the watch cannot give.
  let waiting: Bool
}

enum NefAPI {
  private static func request(_ method: String, _ path: String, body: [String: Any]? = nil, timeout: TimeInterval = 15, _ session: NefSession) async throws -> (Data, Int) {
    guard let url = URL(string: session.url + path) else { throw NefError.unreachable }
    var req = URLRequest(url: url, timeoutInterval: timeout)
    req.httpMethod = method
    req.setValue("Bearer \(session.token)", forHTTPHeaderField: "authorization")
    if let body {
      req.setValue("application/json", forHTTPHeaderField: "content-type")
      req.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await URLSession.shared.data(for: req)
    } catch {
      throw NefError.unreachable
    }
    guard let http = response as? HTTPURLResponse else { throw NefError.unreachable }
    if http.statusCode == 401 { throw NefError.signedOut }
    return (data, http.statusCode)
  }

  private static func send(_ method: String, _ path: String, body: [String: Any]? = nil, _ session: NefSession) async throws -> [NefTask] {
    let (data, status) = try await request(method, path, body: body, session)
    guard (200..<300).contains(status), let page = try? JSONDecoder().decode(NefTasksPage.self, from: data) else { throw NefError.unreachable }
    return page.tasks
  }

  static func openTasks(_ session: NefSession) async throws -> [NefTask] {
    try await send("GET", "/tasks?state=open", session)
  }

  /// Marks one done and answers with the open list as it now stands.
  static func finish(_ id: String, _ session: NefSession) async throws -> [NefTask] {
    let safe = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
    return try await send("PATCH", "/tasks/\(safe)", body: ["state": "done"], session)
  }

  /// Asks her a question and waits for the whole answer. The reply is written out as it is made; the watch
  /// reads it once it is finished. `conversationId` keeps a second question in the same conversation.
  static func ask(_ text: String, conversationId: String?, _ session: NefSession) async throws -> NefAnswer {
    // "direct": answered now, never offered as work for the background, which the watch has no card for.
    var body: [String: Any] = ["text": text, "direct": true, "timezone": TimeZone.current.identifier]
    if let conversationId { body["conversationId"] = conversationId }
    let (data, status) = try await request("POST", "/chat", body: body, timeout: 120, session)
    let raw = String(data: data, encoding: .utf8) ?? ""
    guard status == 200 else {
      let said = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["error"] as? [String: Any]
      throw NefError.refused(said?["message"] as? String ?? "That did not go through.")
    }
    return try NefAPI.readAnswer(raw, conversationId: conversationId)
  }

  /// Reads the finished reply out of the stream the server writes: one JSON event to a `data:` line.
  static func readAnswer(_ raw: String, conversationId: String?) throws -> NefAnswer {
    var conversation = conversationId
    var answer: String?
    var waiting = false
    var problem: String?
    for line in raw.split(separator: "\n") where line.hasPrefix("data: ") {
      guard let event = (try? JSONSerialization.jsonObject(with: Data(line.dropFirst(6).utf8))) as? [String: Any], let type = event["type"] as? String else { continue }
      if type == "meta", let id = event["conversationId"] as? String { conversation = id }
      if type == "error", let message = event["message"] as? String { problem = message }
      if type == "done", let message = event["message"] as? [String: Any] {
        answer = message["content"] as? String
        waiting = ((message["actions"] as? [[String: Any]]) ?? []).contains { ($0["status"] as? String) == "proposed" }
      }
    }
    guard let answer, !answer.isEmpty else { throw NefError.refused(problem ?? "She did not answer. Try again.") }
    return NefAnswer(text: answer, conversationId: conversation, waiting: waiting)
  }
}

/// The list split the way every surface shows it: what is overdue or due today, in order, and the rest.
struct NefDay {
  let today: [NefTask]
  let later: [NefTask]
  var open: Int { today.count + later.count }

  init(_ tasks: [NefTask], now: Date = Date()) {
    let dated = tasks.filter { $0.due != nil }.sorted { $0.due! < $1.due! }
    let due = dated.filter { NefDay.isLate($0, now) || Calendar.current.isDate($0.due!, inSameDayAs: now) }
    let ids = Set(due.map(\.id))
    today = due
    later = dated.filter { !ids.contains($0.id) } + tasks.filter { $0.due == nil }
  }

  /// Past its time: a timed task once the time has gone, a day once the day is over.
  static func isLate(_ t: NefTask, _ now: Date = Date()) -> Bool {
    guard let due = t.due else { return false }
    return t.allDay ? Calendar.current.startOfDay(for: due) < Calendar.current.startOfDay(for: now) : due < now
  }

  /// When a task is due, in a few words: "Today 2:30 PM", "Tomorrow", "Fri 9:00 AM", "Dec 4".
  static func dueText(_ t: NefTask, _ now: Date = Date()) -> String {
    guard let due = t.due else { return "" }
    let cal = Calendar.current
    let days = cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: due)).day ?? 0
    let day: String
    switch days {
    case 0: day = "Today"
    case 1: day = "Tomorrow"
    case 2..<7: day = due.formatted(.dateTime.weekday(.abbreviated))
    default: day = due.formatted(.dateTime.month(.abbreviated).day())
    }
    return t.allDay ? day : "\(day) \(due.formatted(date: .omitted, time: .shortened))"
  }

  /// The next moment the wording changes by itself: the next timed task becoming overdue, or midnight.
  func nextChange(after now: Date = Date()) -> Date {
    let midnight = Calendar.current.startOfDay(for: now).addingTimeInterval(86_400)
    let next = (today + later).compactMap { t -> Date? in
      guard let due = t.due, !t.allDay, due > now else { return nil }
      return due.addingTimeInterval(1)
    }.min()
    return min(next ?? midnight, midnight)
  }
}

extension Color {
  static let nefBg = Color(red: 0.055, green: 0.043, blue: 0.078)
  static let nefGold = Color(red: 0.859, green: 0.663, blue: 0.290)
  static let nefClay = Color(red: 0.878, green: 0.478, blue: 0.373)
  static let nefMuted = Color(red: 0.655, green: 0.608, blue: 0.702)
  static let nefText = Color(red: 0.945, green: 0.914, blue: 0.867)
}
