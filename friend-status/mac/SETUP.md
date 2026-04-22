# Mac app setup

The `.xcodeproj` is not in this repo — Xcode-managed entitlements are awkward to hand-author. Create the project on your Mac, then drop `Sources/` in.

## 1. Create the Xcode project

1. Xcode → File → New → Project → macOS → **App**.
2. Product Name: `FriendStatus`. Interface: **SwiftUI**. Language: **Swift**. Storage: None.
3. Save it anywhere — `~/Developer/FriendStatus` is fine. **Do not** nest it inside this repo; we'll symlink or copy `Sources/` in.

## 2. Add capabilities

Select the target → Signing & Capabilities → **+ Capability**:

- **Sign in with Apple**
- **App Sandbox** (should be on by default). Under it, check:
  - Network → **Outgoing Connections (Client)**
  - User Selected File → off (we don't need file picking)
- **Keychain Sharing** — leave default group. The Supabase SDK stores the refresh token there.

## 3. Add the Supabase Swift SDK

File → Add Package Dependencies → paste:

```
https://github.com/supabase/supabase-swift
```

Pick the latest release. Add the `Supabase` product to the `FriendStatus` target.

## 4. Drop in our sources

From this repo, drag `mac/Sources/` into the Xcode project navigator. Choose **"Create folder references"** so it stays in sync with the filesystem. Make sure **"Add to targets: FriendStatus"** is checked.

## 5. Configure Supabase credentials

Open `Sources/App/AppConfig.swift` and fill in:

```swift
static let supabaseURL = URL(string: "https://YOUR-PROJECT.supabase.co")!
static let supabaseAnonKey = "YOUR-ANON-KEY"
```

Both values come from Supabase → Project Settings → API.

> For distribution you'll want to move these out of source control. For v0, leave them here — the anon key is safe to ship when RLS is on (which ours is).

## 6. Configure Sign in with Apple → Supabase

In the Supabase dashboard: Authentication → Providers → **Apple**. Follow [Supabase's "Login with Apple" guide](https://supabase.com/docs/guides/auth/social-login/auth-apple) — you'll need a **Services ID** and a **private key** from your Apple Developer account.

If you don't have an Apple Developer account yet, swap `SignInWithAppleView` for a magic-link flow (`supabase.auth.signInWithOtp`). Everything downstream is unchanged.

## 7. macOS target version

Target → General → **Minimum Deployments: macOS 13.0**. `MenuBarExtra` requires it.

## 8. Focus mode detection (optional now, nice later)

`FocusDetector` reads `~/Library/DoNotDisturb/DB/Assertions.json`. App Sandbox prevents arbitrary filesystem access, so:

- For **personal use**, add a temporary exception entitlement `com.apple.security.temporary-exception.files.home-relative-path.read-only` pointing at `Library/DoNotDisturb/`. Edit the `.entitlements` file in Xcode.
- For **App Store**, drop this and rely on the manual "In the zone" toggle only.

## 9. Build and run

Cmd-R. The menu bar should show a colored dot. Click it to see the friend list (empty until you add someone via invite).

## 10. Troubleshooting

- **Nothing appears in the menu bar** — confirm `MenuBarExtra` is in `body` of `FriendStatusApp`. On macOS 12 or older, `MenuBarExtra` doesn't exist.
- **Sign in with Apple fails with `invalid_client`** — Services ID / private key mismatch on the Supabase Apple provider config.
- **Realtime doesn't update** — make sure `alter publication supabase_realtime add table presence;` actually ran (it's in `schema.sql`).
- **App gets sandboxed out of `~/Library/DoNotDisturb`** — expected; use the manual toggle, or add the exception entitlement.
