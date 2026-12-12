import SwiftUI
import WatchConnectivity

// The watch app: today's tasks, each ticked off with a tap, and the rest of the list one step away.
// It talks to the owner's server itself. The address and session come from the signed-in iPhone app, which
// hands them over when it opens; the watch keeps them in its own keychain, so it works with the phone out of reach
// as long as the watch can reach the server.

final class Store: NSObject, ObservableObject, WCSessionDelegate {
  @Published var session: NefSession?
  @Published var tasks: [NefTask]?
  @Published var problem: String?
  @Published var working = false

  override init() {
    super.init()
    session = NefKeychain.load(group: nil)
    #if DEBUG
    // For the simulator, where no phone is paired: `simctl launch` can pass a scratch server and session.
    let env = ProcessInfo.processInfo.environment
    if let url = env["NEF_URL"], let token = env["NEF_TOKEN"] { session = NefSession(url: url, token: token) }
    #endif
    if WCSession.isSupported() {
      WCSession.default.delegate = self
      WCSession.default.activate()
    }
  }

  /// What the phone last said: a session to use, or that the owner signed out there.
  private func take(_ context: [String: Any]) {
    if let url = context["url"] as? String, let token = context["token"] as? String, !url.isEmpty, !token.isEmpty {
      let next = NefSession(url: url, token: token)
      NefKeychain.save(next, group: nil)
      DispatchQueue.main.async {
        guard self.session != next else { return }
        self.session = next
        self.tasks = nil
        Task { await self.reload() }
      }
    } else if context["signedOut"] != nil {
      NefKeychain.clear(group: nil)
      DispatchQueue.main.async {
        self.session = nil
        self.tasks = nil
      }
    }
  }

  func session(_ wc: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    if !wc.receivedApplicationContext.isEmpty { take(wc.receivedApplicationContext) }
  }

  func session(_ wc: WCSession, didReceiveApplicationContext context: [String: Any]) { take(context) }

  /// Looks again at what the phone last said, for when it spoke while the watch app was not running.
  func hear() {
    guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
    let context = WCSession.default.receivedApplicationContext
    if !context.isEmpty { take(context) }
  }

  @MainActor private func fail(_ error: Error) {
    if case NefError.signedOut = error {
      NefKeychain.clear(group: nil)
      session = nil
      tasks = nil
    } else {
      problem = "Can’t reach your server"
    }
  }

  @MainActor func reload() async {
    guard let session else { return }
    do {
      tasks = try await NefAPI.openTasks(session)
      problem = nil
    } catch { fail(error) }
  }

  @MainActor func finish(_ task: NefTask) async {
    guard let session, !working else { return }
    working = true
    defer { working = false }
    do {
      tasks = try await NefAPI.finish(task.id, session)
      problem = nil
    } catch { fail(error) }
  }
}

struct TaskRow: View {
  @EnvironmentObject var store: Store
  let task: NefTask

  var body: some View {
    let late = NefDay.isLate(task)
    Button {
      Task { await store.finish(task) }
    } label: {
      HStack(alignment: .top, spacing: 8) {
        Circle().strokeBorder(late ? Color.nefClay : Color.nefGold, lineWidth: 1.5).frame(width: 18, height: 18).padding(.top, 1)
        VStack(alignment: .leading, spacing: 1) {
          Text(task.text).font(.body).foregroundStyle(Color.nefText).lineLimit(3)
          let due = NefDay.dueText(task)
          if !due.isEmpty {
            Text(late ? "Overdue · \(due)" : due).font(.footnote).foregroundStyle(late ? Color.nefClay : Color.nefMuted)
          }
        }
      }
    }
    .disabled(store.working)
    .accessibilityLabel("Mark done: \(task.text)")
  }
}

struct LaterList: View {
  @EnvironmentObject var store: Store
  var body: some View {
    List {
      ForEach(NefDay(store.tasks ?? []).later) { TaskRow(task: $0) }
    }
    .navigationTitle("Later")
  }
}

struct TodayList: View {
  @EnvironmentObject var store: Store
  @Environment(\.scenePhase) private var phase

  var body: some View {
    NavigationStack {
      Group {
        if store.session == nil {
          ScrollView {
            VStack(spacing: 8) {
              Circle().fill(Color.nefGold).frame(width: 36, height: 36)
              Text("Open Nefertiti on your iPhone and sign in.").font(.footnote).multilineTextAlignment(.center).foregroundStyle(Color.nefText)
            }
            .padding(.top, 12)
          }
        } else if let tasks = store.tasks {
          let day = NefDay(tasks)
          List {
            if let problem = store.problem {
              Text(problem).font(.footnote).foregroundStyle(Color.nefClay)
            }
            if day.today.isEmpty {
              Text(day.open == 0 ? "Nothing on your list" : "Nothing due today").foregroundStyle(Color.nefMuted)
            }
            ForEach(day.today) { TaskRow(task: $0) }
            if !day.later.isEmpty {
              NavigationLink {
                LaterList()
              } label: {
                Text("Later · \(day.later.count)").foregroundStyle(Color.nefMuted)
              }
            }
          }
        } else if let problem = store.problem {
          VStack(spacing: 8) {
            Text(problem).font(.footnote).foregroundStyle(Color.nefClay)
            Button("Try again") { Task { await store.reload() } }
          }
        } else {
          ProgressView()
        }
      }
      .navigationTitle(store.session == nil ? "Nefertiti" : "Today")
    }
    .tint(Color.nefGold)
    .task { await store.reload() }
    .onChange(of: phase) { _, now in
      if now == .active {
        store.hear()
        Task { await store.reload() }
      }
    }
  }
}

@main
struct NefertitiWatchApp: App {
  @StateObject private var store = Store()
  var body: some Scene {
    WindowGroup {
      TodayList().environmentObject(store)
    }
  }
}
