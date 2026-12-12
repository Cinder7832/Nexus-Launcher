# Breeze Client

**Breeze Client** is a free Windows game launcher. Browse games, install them with one click, launch from your library, chat with friends, and keep track of your playtime — all in one app.

**Website:** [Breeze Client Website](https://cinder7832.github.io/Breeze-Client-Website/)

---

## Features

### Games

- **Store** — Browse the catalog, search games, and switch between “all games” and curated **collections**
- **Game pages** — Screenshots, trailers, descriptions, version info, and per-game changelogs
- **Install & update** — One-click installs with pause, resume, and cancel; optional auto-update per game
- **Library** — Everything you own in one place; launch, update, or uninstall from there
- **Downloads** — See active and past downloads in one queue
- **External games** — Add games from your PC that aren’t in the store (point at any `.exe`)
- **Desktop shortcuts** — Create Windows shortcuts that still launch through Breeze (playtime counts)
- **Quick launch** — Pin favorite games to the title bar for fast access
- **Analytics** — Total playtime, most-played games, recently played, and install stats
- **Playtime sync** — Time tracked locally; syncs to the cloud when you’re signed in

### Friends & chat (Socials)

- Add friends, send requests, and see who’s online
- **Direct messages** — Real-time chat with typing indicators, replies, edits, and reactions
- **Group chats** — Create groups, invite people, and manage members
- **Rich chat** — GIFs, emoji, link previews, and pinned messages
- **Message inbox** — Unread alerts show up in the notifications bell
- **Profiles** — Avatar, banner, bio, username, favorite games, and liked games
- **Game activity** — Let friends see what you’re playing (or turn it off in settings)

### Community (on game pages)

- Leave **comments** on games
- Submit **feature ideas** and **bug reports** tied to a specific title
- Discuss and reply on community posts from other players

### Account

- Play as a **guest**, or **sign in** with email/password or **Google**
- Your account ties together friends, chat, playtime sync, profiles, and community posts
- Password reset via email if you forget it

### Notifications & news

- **Announcements** — News and updates from the bell icon in the sidebar
- **Inbox** — Friend and chat notifications in the same drawer
- Desktop notifications for launcher updates, game updates, and new releases (all configurable)

### Settings & personalization

- Choose where games are installed
- Start on Windows login, start minimized, or **close to tray** instead of quitting
- Pick your **start page** (Store or Library) and **launch mode** (windowed or maximized)
- Grid layout — 3 to 6 columns in Store and Library
- **Saved artwork** — Cache cover art for offline browsing
- Check for launcher updates and read the **launcher changelog** from Settings
- Send **bug reports** or **feature suggestions** for the launcher from the sidebar

---

## Catalogue files

The launcher reads its Store from these files on `main`:

| File | Contents |
| --- | --- |
| `games-catalogue.json` | `{ "schemaVersion": 1, "games": [ ... ] }`: every game in the Store |
| `software-catalogue.json` | `{ "schemaVersion": 1, "software": [ ... ] }`: apps shown under **All Software** |
| `collections.json` | Curated collections of game ids (games only) |
| `store.json` | **Frozen.** Read only by launchers older than 6.0.0. Do not add new entries here |

Games and software share one entry shape: `id`, `name`, `description`, `version`, `zipUrl`, `categories`, `developers`, `imageUrl`, `heroUrl`, `images`, `videos` and `changelogUrl`. Games also use `engine`, `inputSupport` and `playerModes`.

Optional fields for either kind:

- `launchExe`: the exe to open, relative to the extracted folder (for example `bin/App.exe`). Defaults to `<name>.exe`.
- `sha256`: the SHA-256 of the zip. The launcher refuses an install whose download doesn't match.
- `sizeBytes`: the download size in bytes.
- `license` and `homepageUrl`: shown on software pages.

A changelog file (`changelogs/<id>.json`) is `{ "id": "<id>", "entries": [ { "version", "date", "title", "body": [ ... ] } ] }`. The launcher reads only `entries`; the id field is a label for people (older game changelogs call it `gameId`).

Every download is a `.zip` uploaded to a GitHub Release (`<id>-v<version>`), and `zipUrl` must be `https://`. Ids must be unique across both catalogues.

---

## License

© 2026 Devanand Asai. All rights reserved.
