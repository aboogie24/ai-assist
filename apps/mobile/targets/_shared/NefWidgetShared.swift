import SwiftUI
import WidgetKit

// What every widget over the task list shares: the home screen widgets, the lock screen ones, and the watch's
// complications. Each asks the owner's server itself with the session in the shared keychain group, and keeps the
// last answer, so it still shows the list when the server cannot be reached (away from home, say).

struct TasksEntry: TimelineEntry {
  enum State { case ready, signedOut, unreachable }
  let date: Date
  let state: State
  let tasks: [NefTask]
  var day: NefDay { NefDay(tasks, now: date) }
}

/// The last list read, kept in the App Group so every widget of the device sees the same one.
enum NefCache {
  private static let key = "nef_widget_tasks"
  private static var store: UserDefaults? { UserDefaults(suiteName: nefGroup) }
  static func read() -> [NefTask]? {
    guard let data = store?.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode([NefTask].self, from: data)
  }
  static func write(_ tasks: [NefTask]?) {
    guard let tasks, let data = try? JSONEncoder().encode(tasks) else {
      store?.removeObject(forKey: key)
      return
    }
    store?.set(data, forKey: key)
  }
}

func nefCurrentEntry() async -> TasksEntry {
  guard let session = NefKeychain.load(group: nefGroup) else {
    NefCache.write(nil)
    return TasksEntry(date: Date(), state: .signedOut, tasks: [])
  }
  do {
    let tasks = try await NefAPI.openTasks(session)
    NefCache.write(tasks)
    return TasksEntry(date: Date(), state: .ready, tasks: tasks)
  } catch NefError.signedOut {
    NefCache.write(nil)
    return TasksEntry(date: Date(), state: .signedOut, tasks: [])
  } catch {
    if let kept = NefCache.read() { return TasksEntry(date: Date(), state: .ready, tasks: kept) }
    return TasksEntry(date: Date(), state: .unreachable, tasks: [])
  }
}

struct TasksProvider: TimelineProvider {
  private static let sample = [
    NefTask(id: "1", text: "Call the dentist", sensitivity: "normal", dueAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600)), allDay: false, remindAt: nil),
    NefTask(id: "2", text: "Water the ferns", sensitivity: "normal", dueAt: ISO8601DateFormatter().string(from: Date()), allDay: true, remindAt: nil),
  ]

  func placeholder(in context: Context) -> TasksEntry { TasksEntry(date: Date(), state: .ready, tasks: Self.sample) }

  func getSnapshot(in context: Context, completion: @escaping (TasksEntry) -> Void) {
    if context.isPreview { return completion(placeholder(in: context)) }
    Task { completion(await nefCurrentEntry()) }
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<TasksEntry>) -> Void) {
    Task {
      let entry = await nefCurrentEntry()
      // Asked again in half an hour, or sooner when a task's time passes and the wording has to change.
      let again = min(entry.date.addingTimeInterval(30 * 60), entry.day.nextChange(after: entry.date))
      completion(Timeline(entries: [entry], policy: .after(again)))
    }
  }
}

/// The few words the small shapes have room for.
struct NefGlance {
  let entry: TasksEntry
  var day: NefDay { entry.day }
  var ready: Bool { entry.state == .ready }
  var count: Int { day.today.count }
  var late: Int { day.today.filter { NefDay.isLate($0, entry.date) }.count }
  var next: NefTask? { day.today.first }
  /// The time of the next task that has one and has not passed.
  var nextTime: String? {
    day.today.first { !$0.allDay && !NefDay.isLate($0, entry.date) }?.due?.formatted(date: .omitted, time: .shortened)
  }
  /// "2:00 PM · 2 more", "Overdue · 2 more", "Today".
  var nextLine: String {
    guard let next else { return "" }
    let when = NefDay.isLate(next, entry.date) ? "Overdue" : (next.allDay ? "Today" : next.due!.formatted(date: .omitted, time: .shortened))
    return count > 1 ? "\(when) · \(count - 1) more" : when
  }
  /// One line: "3 today · next 2:00 PM", "3 today · 1 overdue", "Nothing due today".
  var line: String {
    if !ready { return entry.state == .signedOut ? "Sign in to Nefertiti" : "Can’t reach your server" }
    if count == 0 { return day.open == 0 ? "Nothing on your list" : "Nothing due today" }
    if late > 0 { return "\(count) today · \(late) overdue" }
    if let nextTime { return "\(count) today · next \(nextTime)" }
    return "\(count) due today"
  }
  var notice: String {
    #if os(watchOS)
    return entry.state == .signedOut ? "Sign in on your iPhone" : "Can’t reach your server"
    #else
    return entry.state == .signedOut ? "Open Nefertiti and sign in" : "Can’t reach your server"
    #endif
  }
}

/// The lock screen widgets on the phone and the complications on the watch face: one view, drawn for the shape
/// it is given. They sit where anyone can see them, so a private task is not named, as on the home screen.
struct AccessoryTasksView: View {
  @Environment(\.widgetFamily) private var family
  let entry: TasksEntry

  var body: some View {
    let glance = NefGlance(entry: entry)
    switch family {
    case .accessoryInline:
      Label(glance.line, systemImage: "checklist")
    case .accessoryRectangular:
      VStack(alignment: .leading, spacing: 1) {
        if !glance.ready {
          Text("Nefertiti").font(.headline).widgetAccentable()
          Text(glance.notice).font(.caption)
        } else if let next = glance.next {
          Text(next.publicText).font(.headline).lineLimit(2).widgetAccentable()
          Text(glance.nextLine).font(.caption).lineLimit(1)
        } else {
          Text(glance.day.open == 0 ? "Nothing on your list" : "Nothing due today").font(.headline).widgetAccentable()
          if glance.day.open > 0 { Text("\(glance.day.open) open").font(.caption) }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    #if os(watchOS)
    case .accessoryCorner:
      Text(glance.ready ? "\(glance.count)" : "–")
        .font(.system(size: 26, weight: .semibold, design: .rounded))
        .widgetAccentable()
        .widgetLabel(glance.ready ? (glance.count == 0 ? "Nothing due" : glance.nextLine) : glance.notice)
    #endif
    default:
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: -1) {
          Text(glance.ready ? "\(glance.count)" : "–").font(.system(size: 22, weight: .semibold, design: .rounded)).widgetAccentable()
          Text("today").font(.system(size: 10))
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(glance.line)
    }
  }
}
