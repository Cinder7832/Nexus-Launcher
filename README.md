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
| `apps-catalogue.json` | `{ "schemaVersion": 1, "apps": [ ... ] }`: every app in the Store, shown under **All Apps** |
| `collections.json` | Curated collections of game ids (games only) |
| `store.json` | **Frozen.** Read only by launchers older than 6.0.0. Do not add new entries here |

Games and apps share one entry shape: `id`, `name`, `description`, `version`, `zipUrl`, `categories`, `developers`, `imageUrl`, `heroUrl`, `images`, `videos` and `changelogUrl`. Games also use `engine`, `inputSupport` and `playerModes`.

Write each entry's fields in this order, in the same groups store pages use (Steam, IGDB, schema.org `VideoGame`, winget), skipping any the entry doesn't have. The launcher doesn't care about order; it keeps entries easy to read and compare:

| Group | Fields |
| --- | --- |
| Identity | `id`, `name`, `description` |
| Made by | `developers`, then `engine` (games) or `license`, `homepageUrl` (apps) |
| Genre and play | `categories`, `playerModes`, `inputSupport` |
| Age rating | `ageRating`, `contentDescriptors` |
| Media | `imageUrl`, `heroUrl`, `images`, `videos` |
| Release | `version`, `changelogUrl` |
| Download | `zipUrl`, `sha256`, `sizeBytes`, `launchExe`, `exeSha256` |

Use two-space indentation with each list item on its own line, as `JSON.stringify(data, null, 2)` writes it.

Optional fields for either kind:

- `launchExe`: the exe to open, relative to the extracted folder (for example `bin/App.exe`). Defaults to `<name>.exe`. Breeze also uses it to find installs made before it started marking install folders.
- `exeSha256`: the SHA-256 of that exe as it is in the zip. Breeze uses it to find the exe again after a player renames it or its folder.
- `sha256`: the SHA-256 of the zip. The launcher refuses an install whose download doesn't match.
- `sizeBytes`: the download size in bytes.
- `license` and `homepageUrl`: shown on app pages.
- `ageRating`: the minimum age, one of `3`, `7`, `12`, `16` or `18` (the common PEGI/IARC age bands). Breeze shows it as a "12+" badge in the Store card tooltip and on Details; an entry without one shows "Not rated". These are Breeze's own ratings, so don't use official PEGI or ESRB logos for them.
- `contentDescriptors`: what earned the rating, shown under it on Details. Any of `violence`, `bad-language`, `fear`, `sex`, `drugs`, `gambling`, `discrimination` and `in-game-purchases`; other values are ignored.

Older launchers ignore fields they don't know, so these can be added at any time.

### Filling the metadata

`scripts/fill-catalogue-metadata.js` downloads every zip and fills `sha256`, `sizeBytes`, `launchExe` and `exeSha256` for you. It needs only Node (18 or later), with no `npm install`:

```powershell
node scripts/fill-catalogue-metadata.js --dry-run              # show what would change, write nothing
node scripts/fill-catalogue-metadata.js                        # update both catalogue files
node scripts/fill-catalogue-metadata.js --only seal-break      # one entry (repeat --only for more)
```

Run it after uploading a new zip or changing a `zipUrl`, then review `git diff` before committing. It:

- keeps the files' formatting and field order, adds new fields right after `zipUrl`, and never removes a field;
- sets `launchExe` only when the zip has exactly one exe at its top level (ignoring helpers such as `UnityCrashHandler64.exe`). When there are several it lists them as a warning instead of guessing: set `launchExe` by hand and run it again to fill `exeSha256`;
- keeps an existing `launchExe` and warns if that exe isn't in the zip;
- warns when `version` doesn't match the `<id>-v<version>` release tag in `zipUrl`, and when a zip isn't on a GitHub Release (no tag to check).

A changelog file (`changelogs/<id>.json`) is `{ "id": "<id>", "entries": [ { "version", "date", "title", "body": [ ... ] } ] }`. The launcher reads only `entries`; the id field is a label for people.

Every download is a `.zip` uploaded to a GitHub Release (`<id>-v<version>`), and `zipUrl` must be `https://`. Ids must be unique across both catalogues.

---

## License

© 2026 Devanand Asai. All rights reserved.
