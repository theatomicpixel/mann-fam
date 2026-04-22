import Foundation
import Supabase

enum SB {
    static let client = SupabaseClient(
        supabaseURL: AppConfig.supabaseURL,
        supabaseKey: AppConfig.supabaseAnonKey
    )
}

@MainActor
final class SessionStore: ObservableObject {
    @Published private(set) var userId: UUID?
    @Published private(set) var isSignedIn: Bool = false

    private var authTask: Task<Void, Never>?

    init() {
        authTask = Task { [weak self] in
            for await change in SB.client.auth.authStateChanges {
                guard let self else { return }
                self.userId = change.session?.user.id
                self.isSignedIn = change.session != nil
            }
        }
    }

    deinit { authTask?.cancel() }

    func signInWithApple(idToken: String, nonce: String) async throws {
        try await SB.client.auth.signInWithIdToken(
            credentials: .init(provider: .apple, idToken: idToken, nonce: nonce)
        )
    }

    func signOut() async {
        try? await SB.client.auth.signOut()
    }
}
