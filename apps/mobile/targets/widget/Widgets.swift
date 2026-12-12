import AppIntents
import SwiftUI
import WidgetKit

// Two home screen widgets over her task list: the next thing due (small) and today's list (medium).
// The widget asks the owner's server itself, with the session the phone app leaves in the shared keychain,
// and keeps the last answer so it still shows the list when the server cannot be reached (away from home, say).

private let cacheKey = "nef_widget_tasks"

struct TasksEntry: TimelineEntry {
  enum State { case ready, signedOut, unreachable }
  let date: Date
  let state: State
  let tasks: [NefTask]
  var day: NefDay { NefDay(tasks, now: date) }
}

private enum Cache {
  static var store: UserDefaults? { UserDefaults(suiteName: nefGroup) }
  static func read() -> [NefTask]? {
    guard let data = store?.data(forKey: cacheKey) else { return nil }
    return try? JSONDecoder().decode([NefTask].self, from: data)
  }
  static func write(_ tasks: [NefTask]?) {
    guard let tasks, let data = try? JSONEncoder().encode(tasks) else {
      store?.removeObject(forKey: cacheKey)
      return
    }
    store?.set(data, forKey: cacheKey)
  }
}

private func currentEntry() async -> TasksEntry {
  guard let session = NefKeychain.load(group: nefGroup) else {
    Cache.write(nil)
    return TasksEntry(date: Date(), state: .signedOut, tasks: [])
  }
  do {
    let tasks = try await NefAPI.openTasks(session)
    Cache.write(tasks)
    return TasksEntry(date: Date(), state: .ready, tasks: tasks)
  } catch NefError.signedOut {
    Cache.write(nil)
    return TasksEntry(date: Date(), state: .signedOut, tasks: [])
  } catch {
    if let kept = Cache.read() { return TasksEntry(date: Date(), state: .ready, tasks: kept) }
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
    Task { completion(await currentEntry()) }
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<TasksEntry>) -> Void) {
    Task {
      let entry = await currentEntry()
      // Asked again in half an hour, or sooner when a task's time passes and the wording has to change.
      let again = min(entry.date.addingTimeInterval(30 * 60), entry.day.nextChange(after: entry.date))
      completion(Timeline(entries: [entry], policy: .after(again)))
    }
  }
}

/// Ticks a task off from the widget, without opening the app.
struct FinishTaskIntent: AppIntent {
  static var title: LocalizedStringResource = "Mark a task done"
  static var isDiscoverable: Bool = false

  @Parameter(title: "Task") var id: String

  init() {}
  init(id: String) { self.id = id }

  func perform() async throws -> some IntentResult {
    if let session = NefKeychain.load(group: nefGroup), let tasks = try? await NefAPI.finish(id, session) {
      Cache.write(tasks)
    }
    // The system redraws the widget that was tapped; the other one shows the same list, so it is asked to as well.
    WidgetCenter.shared.reloadAllTimelines()
    return .result()
  }
}

private struct Notice: View {
  let entry: TasksEntry
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Nefertiti").font(.caption2).foregroundStyle(Color.nefGold)
      Text(entry.state == .signedOut ? "Open Nefertiti and sign in" : "Can’t reach your server")
        .font(.footnote).foregroundStyle(Color.nefText)
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct NextTaskView: View {
  let entry: TasksEntry
  var body: some View {
    if entry.state != .ready {
      Notice(entry: entry)
    } else {
      let day = entry.day
      VStack(alignment: .leading, spacing: 3) {
        Text("Next").font(.caption2).foregroundStyle(Color.nefGold)
        if let next = day.today.first {
          let late = NefDay.isLate(next, entry.date)
          Text(next.publicText).font(.headline).foregroundStyle(Color.nefText).lineLimit(3).minimumScaleFactor(0.85)
          Text(late ? "Overdue · \(NefDay.dueText(next, entry.date))" : NefDay.dueText(next, entry.date))
            .font(.caption).foregroundStyle(late ? Color.nefClay : Color.nefMuted).lineLimit(1).minimumScaleFactor(0.8)
          Spacer(minLength: 0)
          if day.today.count > 1 {
            Text("\(day.today.count - 1) more today").font(.caption).foregroundStyle(Color.nefMuted)
          }
        } else {
          Text(day.open == 0 ? "Nothing on your list" : "Nothing due today").font(.headline).foregroundStyle(Color.nefText)
          if day.open > 0 { Text("\(day.open) open").font(.caption).foregroundStyle(Color.nefMuted) }
          Spacer(minLength: 0)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

struct TodayView: View {
  let entry: TasksEntry
  var body: some View {
    if entry.state != .ready {
      Notice(entry: entry)
    } else {
      let day = entry.day
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Text("Today").font(.caption2).foregroundStyle(Color.nefGold)
          Spacer()
          Text("\(day.open) open").font(.caption2).foregroundStyle(Color.nefMuted)
        }
        if day.today.isEmpty {
          Text(day.open == 0 ? "Nothing on your list" : "Nothing due today").font(.subheadline).foregroundStyle(Color.nefText)
        }
        ForEach(day.today.prefix(3)) { task in
          let late = NefDay.isLate(task, entry.date)
          HStack(spacing: 8) {
            Button(intent: FinishTaskIntent(id: task.id)) {
              Circle().strokeBorder(late ? Color.nefClay : Color.nefGold, lineWidth: 1.5).frame(width: 18, height: 18)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Mark done: \(task.publicText)")
            Text(task.publicText).font(.subheadline).foregroundStyle(Color.nefText).lineLimit(1)
            Spacer(minLength: 4)
            Text(late ? "overdue" : (task.allDay ? "" : task.due!.formatted(date: .omitted, time: .shortened)))
              .font(.caption).foregroundStyle(late ? Color.nefClay : Color.nefMuted).lineLimit(1)
          }
        }
        Spacer(minLength: 0)
        if day.today.count > 3 {
          Text("\(day.today.count - 3) more today").font(.caption2).foregroundStyle(Color.nefMuted)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

struct NextTaskWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "NefNextTask", provider: TasksProvider()) { entry in
      NextTaskView(entry: entry).containerBackground(Color.nefBg, for: .widget)
    }
    .configurationDisplayName("Next task")
    .description("The next thing due on your list.")
    .supportedFamilies([.systemSmall])
  }
}

struct TodayWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "NefToday", provider: TasksProvider()) { entry in
      TodayView(entry: entry).containerBackground(Color.nefBg, for: .widget)
    }
    .configurationDisplayName("Today")
    .description("What is due today. Tap a circle to tick it off.")
    .supportedFamilies([.systemMedium])
  }
}

@main
struct NefertitiWidgets: WidgetBundle {
  var body: some Widget {
    NextTaskWidget()
    TodayWidget()
  }
}
