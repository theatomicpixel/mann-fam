import SwiftUI

@main
struct FriendStatusApp: App {
    @StateObject private var session = SessionStore()
    @StateObject private var monitor = PresenceMonitor()
    @StateObject private var friends = FriendStore()
    @StateObject private var sync: PresenceSync

    init() {
        let session = SessionStore()
        let monitor = PresenceMonitor()
        let friends = FriendStore()
        _session = StateObject(wrappedValue: session)
        _monitor = StateObject(wrappedValue: monitor)
        _friends = StateObject(wrappedValue: friends)
        _sync = StateObject(wrappedValue: PresenceSync(session: session, monitor: monitor, friends: friends))
    }

    var body: some Scene {
        MenuBarExtra {
            if session.isSignedIn {
                FriendListView()
                    .environmentObject(session)
                    .environmentObject(monitor)
                    .environmentObject(friends)
                    .environmentObject(sync)
            } else {
                SignInWithAppleView()
                    .environmentObject(session)
                    .padding(16)
                    .frame(width: 260)
            }
        } label: {
            MenuBarLabel(state: monitor.publishedState, visibility: monitor.visibility)
        }
        .menuBarExtraStyle(.window)
    }
}
