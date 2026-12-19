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
| `versions/<id>.json` | Every installable build of one game or app, newest first. Only for entries with more than one build (see [Versions](#versions)) |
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
| Release | `version`, `changelogUrl`, `versionsUrl` |
| Download | `zipUrl`, `sha256`, `sizeBytes`, `launchExe`, `exeSha256` |

Use two-space indentation with each list item on its own line, as `JSON.stringify(data, null, 2)` writes it.

Optional fields for either kind:

- `launchExe`: the exe to open, relative to the extracted folder (for example `bin/App.exe`). Defaults to `<name>.exe`. Breeze also uses it to find installs made before it started marking install folders.
- `exeSha256`: the SHA-256 of that exe as it is in the zip. Breeze uses it to find the exe again after a player renames it or its folder.
- `sha256`: the SHA-256 of the zip. The launcher refuses an install whose download doesn't match.
- `sizeBytes`: the download size in bytes.
- `versionsUrl`: the entry's `versions/<id>.json`, as a `raw.githubusercontent.com` URL. Only entries with older builds have one, and the scripts add it for you.
- `license` and `homepageUrl`: shown on app pages.
- `ageRating`: the minimum age, one of `3`, `7`, `12`, `16` or `18` (the common PEGI/IARC age bands). Breeze shows it as a "12+" badge in the Store card tooltip and on Details; an entry without one shows "Not rated". These are Breeze's own ratings, so don't use official PEGI or ESRB logos for them.
- `contentDescriptors`: what earned the rating, shown under it on Details. Any of `violence`, `bad-language`, `fear`, `sex`, `drugs`, `gambling`, `discrimination` and `in-game-purchases`; other values are ignored.

Older launchers ignore fields they don't know, so these can be added at any time.

### Versions

The top-level `version`, `zipUrl`, `sha256`, `sizeBytes`, `launchExe` and `exeSha256` of an entry always describe its **latest** build. An entry with older builds also has a versions file, which lists every build players can install:

```json
{
  "schema": 1,
  "id": "cubo",
  "versions": [
    {
      "version": "0.4.0",
      "date": "2026-05-28",
      "zipUrl": "https://github.com/Cinder7832/Nexus-Launcher/releases/download/cubo-v0.4.0/Cubo.zip",
      "sha256": "...",
      "sizeBytes": 50881258,
      "launchExe": "Cubo.exe",
      "exeSha256": "...",
      "status": "active",
      "statusReason": ""
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `schema` | Always `1` |
| `id` | The catalogue entry's `id`; the file is `versions/<id>.json` |
| `versions` | One object per build, **newest first**. The launcher shows them in this order and never sorts by version number. The first one must be the catalogue entry's `version` |
| `version` | The version string, exactly as the catalogue and changelog write it |
| `date` | Release date, `YYYY-MM-DD`, taken from the changelog entry |
| `zipUrl`, `sha256`, `sizeBytes` | That build's zip (`https://`), its SHA-256 and its size. All three are required |
| `launchExe`, `exeSha256` | The exe to open in that build and its SHA-256. An older build can have a different exe name from the latest |
| `status` | `active`, or `withdrawn` for a build nobody should install any more |
| `statusReason` | Shown to players when `status` is `withdrawn` (for example `Corrupts saves made in 0.3.0`); otherwise `""` |

Rules:

- **Never replace a published zip; bump the version.** A new build gets a new `version` and its own `<id>-v<version>` release. Launchers check every download against its `sha256`, and installed copies are identified by version, so a zip swapped under an existing version breaks installs and can't be told apart from the old one.
- **Never delete a version to pull it.** Set `"status": "withdrawn"` and a `statusReason` by hand. It can no longer be installed, and copies already installed keep working and show the reason. Don't delete its release either.
- An entry with a single build has no versions file and no `versionsUrl`.
- `store.json` and launchers older than the versions feature ignore all of this: they read only the entry's top-level fields.

### Releasing a new version

1. Upload the zip to a **new** GitHub Release tagged `<id>-v<version>` (for example `cubo-v0.5.0`).
2. Add the version at the top of `changelogs/<id>.json`, with its date. The versions file takes its date from here.
3. In the catalogue entry, set `version` and `zipUrl` to the new build. Don't commit yet: the script compares against the last commit to notice a second release.
4. Run the script for that entry, then the check:

   ```powershell
   node scripts/fill-catalogue-metadata.js --only <id>
   node scripts/fill-catalogue-metadata.js --check
   ```

   The first fills `sha256`, `sizeBytes`, `launchExe` and `exeSha256`, and puts the new build first in `versions/<id>.json`. When this is the entry's second release it creates that file (with the previous build from the last commit) and adds `versionsUrl`. The second downloads nothing and fails when a versions file is invalid or doesn't start with the catalogue's version. If you did commit first, both print a warning naming the earlier build they found in git history and the `backfill-version-index.js --only <id>` command that indexes it.
5. Review `git diff`, then commit the catalogue, the changelog and `versions/` together and push. A push to `main` is live for every launcher at once.

A brand-new game or app is the same without a versions file: steps 1 to 5, and nothing is written to `versions/`.

### Filling the metadata

`scripts/fill-catalogue-metadata.js` downloads every zip and fills `sha256`, `sizeBytes`, `launchExe` and `exeSha256` for you. It needs only Node (18 or later), with no `npm install`:

```powershell
node scripts/fill-catalogue-metadata.js --dry-run              # show what would change, write nothing
node scripts/fill-catalogue-metadata.js                        # update both catalogue files
node scripts/fill-catalogue-metadata.js --only seal-break      # one entry (repeat --only for more)
node scripts/fill-catalogue-metadata.js --check                # no downloads: verify versions/ against the catalogue
```

Run it after uploading a new zip or changing a `zipUrl`, then review `git diff` before committing. It:

- keeps the files' formatting and field order, adds new fields right after `zipUrl` (`versionsUrl` after `changelogUrl`), and never removes a field;
- sets `launchExe` only when the zip has exactly one exe at its top level (ignoring helpers such as `UnityCrashHandler64.exe`). When there are several it lists them as a warning instead of guessing: set `launchExe` by hand and run it again to fill `exeSha256`;
- keeps an existing `launchExe` and warns if that exe isn't in the zip;
- warns when `version` doesn't match the `<id>-v<version>` release tag in `zipUrl`, and when a zip isn't on a GitHub Release (no tag to check);
- updates `versions/<id>.json` for every entry it processes (see [Releasing a new version](#releasing-a-new-version)), keeping the other versions, their order and any `status` you set, and warns when the zip of an already published version has changed.

### Rebuilding the versions index

`scripts/backfill-version-index.js` builds the versions files from the GitHub Releases that already exist. It was run once for the builds published before the index existed; run it again only to repair an entry, for example one whose catalogue change was committed before the fill script ran:

```powershell
node scripts/backfill-version-index.js --dry-run            # list what would be downloaded, write nothing
node scripts/backfill-version-index.js --only cubo          # one entry (repeat --only for more)
node scripts/backfill-version-index.js                      # every entry with older builds
```

It lists every release, takes each entry's latest build from its `zipUrl` (not from the tag), downloads only the older zips that aren't in the file yet (one at a time, to a temporary folder), and checks each against the hash and size GitHub reports. Versions are dated from the changelog (falling back to the release date) and ordered as the changelog orders them. It prints every release it skipped and why, every release without a changelog entry and every changelog entry without a release.

- Tags that aren't `<id>-v<version>` are read from `scripts/version-tag-map.json` (`"<tag>": { "id", "version" }`). Launcher releases (`v*`) and releases without exactly one `.zip` are skipped.
- It stops with an error when two versions of an entry share a zip, and when the zip of a version already in the file has changed. If a zip really was re-uploaded on purpose, pass `--accept-reupload <id>@<version>` to index it again.
- Running it a second time changes nothing.

A changelog file (`changelogs/<id>.json`) is `{ "id": "<id>", "entries": [ { "version", "date", "title", "body": [ ... ] } ] }`. The launcher reads only `entries`; the id field is a label for people.

Every download is a `.zip` uploaded to a GitHub Release (`<id>-v<version>`), and `zipUrl` must be `https://`. Ids must be unique across both catalogues, and lowercase letters, digits and hyphens only.

---

## License

© 2026 Devanand Asai. All rights reserved.
