import ExpoModulesCore
import Security
import WatchConnectivity
import WidgetKit

// The phone app's side of the widget and the watch app. When the owner signs in (and each time the app opens
// signed in) the server address and session are put where the widget can read them, the shared keychain group,
// and sent to the paired watch. On sign-out both are told. The keychain layout matches targets/_shared/NefShared.swift.

private let group = "group.dev.aiassist.nefertiti"
private let service = "dev.aiassist.nefertiti.session"

private func item(_ key: String) -> [String: Any] {
  [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key, kSecAttrAccessGroup as String: group]
}

private func keep(_ key: String, _ value: String?) {
  SecItemDelete(item(key) as CFDictionary)
  guard let value else { return }
  var q = item(key)
  q[kSecValueData as String] = Data(value.utf8)
  q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
  SecItemAdd(q as CFDictionary, nil)
}

/// Talks to the paired watch. The watch reads the latest thing said, whenever it next runs.
private final class Watch: NSObject, WCSessionDelegate {
  static let shared = Watch()
  private var waiting: [String: Any]?

  func start() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  func tell(_ context: [String: Any]) {
    guard WCSession.isSupported() else { return }
    guard WCSession.default.activationState == .activated else {
      waiting = context
      return
    }
    try? WCSession.default.updateApplicationContext(context)
  }

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    if state == .activated, let context = waiting {
      waiting = nil
      try? session.updateApplicationContext(context)
    }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {}
  func sessionDidDeactivate(_ session: WCSession) { session.activate() }
}

public class NefBridgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NefBridge")

    OnCreate {
      Watch.shared.start()
    }

    Function("setSession") { (url: String, token: String) in
      keep("url", url)
      keep("token", token)
      Watch.shared.tell(["url": url, "token": token])
      WidgetCenter.shared.reloadAllTimelines()
    }

    Function("clearSession") {
      keep("url", nil)
      keep("token", nil)
      // The time makes each sign-out a new thing to say; the same words twice are not sent again.
      Watch.shared.tell(["signedOut": Date().timeIntervalSince1970])
      WidgetCenter.shared.reloadAllTimelines()
    }

    Function("reloadWidgets") {
      WidgetCenter.shared.reloadAllTimelines()
    }
  }
}
