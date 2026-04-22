import Foundation

enum AppConfig {
    static let supabaseURL = URL(string: "https://YOUR-PROJECT.supabase.co")!
    static let supabaseAnonKey = "YOUR-ANON-KEY"

    static let idleThreshold: TimeInterval = 5 * 60
    static let activeHeartbeat: TimeInterval = 30
    static let idleHeartbeat: TimeInterval = 5 * 60
    static let offlineAfter: TimeInterval = 90
    static let monitorTick: TimeInterval = 15
}
