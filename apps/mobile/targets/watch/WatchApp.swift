import SwiftUI
import WatchConnectivity
import WidgetKit

// The watch app: today's tasks, each ticked off with a tap, the rest of the list one step away, and a question
// for her, dictated and answered on the wrist. It talks to the owner's server itself. The address and session come
// from the signed-in iPhone app, which hands them over when it opens; the watch keeps them in its own keychain, in
// the group its complications read too, so it works with the phone out of reach as long as the watch can reach
// the server.

final class Store: NSObject, ObservableObject, WCSessionDelegate {
  @Published var session: NefSession?
  @Published var tasks: [NefTask]?
  @Published var problem: String?
  @Published var working = false

  override init() {
    super.init()
    session = NefKeychain.load(group: nefGroup)
    // Before the complications there was no group, and the session sat in the app's own keychain: moved once.
    if session == nil, let old = NefKeychain.load(group: nil) {
      NefKeychain.save(old, group: nefGroup)
      NefKeychain.clear(group: nil)
      session = old
    }
    #if DEBUG
    // For the simulator, where no phone is paired: `simctl launch` can pass a scratch server and session.
    let env = ProcessInfo.processInfo.environment
    if let url = env["NEF_URL"], let token = env["NEF_TOKEN"] {
      session = NefSession(url: url, token: token)
      NefKeychain.save(session!, group: nefGroup)
    }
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
      NefKeychain.save(next, group: nefGroup)
      DispatchQueue.main.async {
        guard self.session != next else { return }
        self.session = next
        self.tasks = nil
        Task { await self.reload() }
      }
    } else if context["signedOut"] != nil {
      NefKeychain.clear(group: nefGroup)
      DispatchQueue.main.async {
        self.session = nil
        self.tasks = nil
        self.show(nil)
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

  /// The complications show the same list: they are handed it and asked to draw again.
  private func show(_ tasks: [NefTask]?) {
    NefCache.write(tasks)
    WidgetCenter.shared.reloadAllTimelines()
  }

  @MainActor func fail(_ error: Error) {
    if case NefError.signedOut = error {
      NefKeychain.clear(group: nefGroup)
      session = nil
      tasks = nil
      show(nil)
    } else {
      problem = "Can’t reach your server"
    }
  }

  @MainActor func reload() async {
    guard let session else { return }
    do {
      tasks = try await NefAPI.openTasks(session)
      problem = nil
      show(tasks)
    } catch { fail(error) }
  }

  @MainActor func finish(_ task: NefTask) async {
    guard let session, !working else { return }
    working = true
    defer { working = false }
    do {
      tasks = try await NefAPI.finish(task.id, session)
      problem = nil
      show(tasks)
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
        Circle().strokeBorder(late ? Color.nefClay : Color.nefMuted, lineWidth: 1.5).frame(width: 18, height: 18).padding(.top, 1)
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

/// One question for her and its answer. A second question carries on the same conversation.
final class Asker: ObservableObject {
  @Published var question: String?
  @Published var answer: String?
  @Published var waiting = false
  @Published var problem: String?
  @Published var busy = false
  private var conversationId: String?

  @MainActor func ask(_ raw: String, _ store: Store) async {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !busy, let session = store.session else { return }
    question = text
    answer = nil
    waiting = false
    problem = nil
    busy = true
    defer { busy = false }
    do {
      let reply = try await NefAPI.ask(text, conversationId: conversationId, session)
      conversationId = reply.conversationId
      answer = reply.text
      waiting = reply.waiting
      // She may have added or finished a task while answering.
      await store.reload()
    } catch NefError.refused(let why) {
      problem = why
    } catch NefError.signedOut {
      store.fail(NefError.signedOut)
    } catch {
      problem = "Can’t reach your server"
    }
  }

  /// A new conversation the next time the screen is opened from the list.
  @MainActor func startOver() {
    guard !busy else { return }
    question = nil
    answer = nil
    waiting = false
    problem = nil
    conversationId = nil
  }
}

/// The dictation button. The system takes the words (voice, scribble or keys) and hands them back.
struct AskButton: View {
  let title: String
  /// Drawn on gold, as the main thing to do on the screen.
  var filled = false
  let send: (String) -> Void
  var body: some View {
    TextFieldLink(prompt: Text("Ask her")) {
      Label(title, systemImage: "mic.fill").frame(maxWidth: .infinity)
    } onSubmit: { text in
      send(text)
    }
    .foregroundStyle(filled ? Color.black : Color.nefGold)
  }
}

struct AskView: View {
  @EnvironmentObject var store: Store
  @ObservedObject var asker: Asker

  /// Her answers carry light formatting (bold, links); the watch shows it where it can and the plain words where not.
  private func formatted(_ text: String) -> AttributedString {
    (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 8) {
        if let question = asker.question {
          Text(question).font(.footnote).foregroundStyle(Color.nefMuted)
        }
        if asker.busy {
          HStack(spacing: 8) {
            ProgressView().frame(width: 20, height: 20)
            Text("Thinking").font(.footnote).foregroundStyle(Color.nefMuted)
          }
        }
        if let answer = asker.answer {
          Text(formatted(answer)).font(.system(.body, design: .serif)).foregroundStyle(Color.nefText)
        }
        if asker.waiting {
          Text("She proposed something. Confirm it on your iPhone.").font(.footnote).foregroundStyle(Color.nefGold)
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.nefGold.opacity(0.15), in: RoundedRectangle(cornerRadius: 10))
        }
        if let problem = asker.problem {
          Text(problem).font(.footnote).foregroundStyle(Color.nefClay)
        }
        if !asker.busy {
          AskButton(title: asker.question == nil ? "Ask" : "Ask again") { text in
            Task { await asker.ask(text, store) }
          }
          .padding(.top, 4)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .navigationTitle("Ask")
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
  @StateObject private var asker = Asker()
  @State private var asking = false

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
            AskButton(title: "Ask her", filled: true) { text in
              asker.startOver()
              asking = true
              Task { await asker.ask(text, store) }
            }
            .listRowBackground(RoundedRectangle(cornerRadius: 12).fill(Color.nefGold))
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
      .navigationDestination(isPresented: $asking) { AskView(asker: asker) }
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
