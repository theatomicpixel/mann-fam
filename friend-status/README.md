# Friend Status

A macOS menu-bar app that shows when friends are at their computer. AIM-style passive presence, four states, no chat.

- **Available** — unlocked and active
- **Away** — idle, locked, or asleep
- **In the zone** — in macOS Focus, or manually toggled
- **Invisible** — you see friends, friends see you as offline

## Stack

- **Mac client:** SwiftUI `MenuBarExtra` (macOS 13+)
- **Backend:** Supabase (Auth + Postgres + Realtime) — no custom server
- **Auth:** Sign in with Apple → Supabase `signInWithIdToken`
- **Dependency:** [`supabase-swift`](https://github.com/supabase/supabase-swift) via SwiftPM

## Layout

```
friend-status/
├── supabase/
│   ├── schema.sql        # tables, RLS, view, invite RPC
│   └── seed.sql          # optional local test data
└── mac/
    ├── SETUP.md          # Xcode project creation walkthrough
    └── Sources/          # Swift sources, drop into the Xcode target
```

## Getting started

1. Create a new Supabase project. In the SQL editor, paste `supabase/schema.sql`.
2. Auth → Providers → enable **Apple**. Copy your Service ID / key following Supabase's guide.
3. Follow `mac/SETUP.md` to create the Xcode project and drop in `Sources/`.
4. Put your Supabase URL + anon key in `mac/Sources/App/AppConfig.swift`.
5. Cmd-R. Sign in. Watch the dot.

## Privacy

Heartbeats carry the four-state enum and a timestamp. No app names, no titles, no location. Invisible mode is enforced server-side via a view so friends cannot distinguish it from offline.
