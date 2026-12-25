# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.2] - 2026-12-25

### Fixed

- Sync resumes soon after the network comes back or the computer wakes up, instead of showing an error for up to 10 minutes, and the account's email address appears after a start without network.

## [0.5.1] - 2026-11-17

### Added

- The `.rpm` is signed, so `rpm -U` installs it without `--nosignature` once the key is imported (see the README).

## [0.5.0] - 2026-11-17

### Changed

- Sync transfers up to 4 files at once, so folders of many small files sync much faster; uploads that would not fit in the remaining storage are not started.

### Fixed

- Signing in to another account without restarting Kation no longer fails with "Item not found", and Folders to Sync no longer keeps showing an error once the folders load.

## [0.4.0] - 2026-11-15

### TL;DR

Kation shows how much of your Proton storage is used and warns you before it is full, and sync recognises renames and moves instead of transferring files again. Upgrading the package now restarts Kation's background service (and, from this version on, the tray app) so the new version runs without logging out.

### Added

- An About tab with the versions of Kation, its background service, the Proton Drive SDK, Qt, KDE Frameworks and the system (and a button that copies them for bug reports), the log file, links and licenses.

- Sync recognises renames and moves, of files and folders, on the computer and on Proton Drive: the item is renamed or moved on the other side instead of being deleted and transferred again, so it keeps its version history and public link. Recent activity lists them.

- Proton Drive storage: the Kation window, the tray menu and tooltip, Dolphin's status bar (online view) and `kationd status` show the space used, with a notification when the storage reaches 90% and when it is full. A full account is reported as such: sync stops uploading (but keeps downloading), Recent Activity shows it once instead of once per file, and uploads resume by themselves when space is freed.

### Changed

- The log keeps Proton SDK details (each API call, block uploads, timings) for `KATION_LOG_LEVEL=DEBUG`, so a large upload no longer pushes days of history out of it; upload tokens are masked.

### Fixed

- Installing or upgrading a package restarts Kation's background service in the sessions where it runs, so the new version takes effect without logging out (and a first install no longer needs `systemctl --user daemon-reload`); removing the package stops the service. From this version on, the tray app also restarts itself after an upgrade: when upgrading from 0.3.0, quit and start it once by hand.
- A folder deleted locally while it is being uploaded is noticed as soon as sync reaches its next item, and moved to the Proton Drive trash as a whole; sync no longer keeps creating its subfolders on Proton or trashes its items one by one.
- Sync does not delete anything from Proton Drive while a folder of the sync folder cannot be read: a file missing elsewhere may have been moved into it.
- A file or folder deleted locally after it was renamed or moved on Proton Drive is no longer moved to the Proton trash: the rename or move wins, and the item comes back at its new place.
- The sync state of the items inside a folder whose name has an emoji is removed with the folder.
- Several folders deleted locally at once are checked in one go instead of once each, and no upload is logged for a file that is already gone.
- The log says that a file "was removed here during sync" when it vanishes locally, instead of a warning that it "changed on Proton".

## [0.3.0] - 2026-11-11

### TL;DR

This release comes out of a thorough security review of the whole of Kation (kationd, the KDE side, packaging and releases), done with Claude Fable 5.2. Nothing serious came out of it: no finding can be used by a stranger over the network, and each needs a specific situation to matter, such as a crafted name from someone you share a folder with, a crafted file in a folder you run `kationd` from, another user on the same computer, or an unusual setup. They are all fixed below, along with some hardening (a sandboxed service, private data files, checksums and provenance for the packages). Updating is recommended.

### Security

- `kationd` no longer runs code or reads settings from the folder it is started in (`bunfig.toml`, `.env`, `node_modules`): a file planted in a synced or downloaded folder could run code when a `kationd` command was run there.
- `protondrive:/` takes a file's type from its name, so a file such as `photo.jpg` no longer opens in the application for whatever type its uploader claimed (a Java archive, for example). A file whose name gives no type keeps its stored type only when that is plain text, Markdown or CSV; other such files show as unknown and open with "Open With".
- Downloads never write through a symbolic or hard link planted at the name of their partial file (`.kation-part`).
- Sync moves items to the trash of another disk only when its `.Trash-<uid>` folder is a private folder of the user's, not a link or a folder others can write to.
- Sync checks the whole path of an item for symbolic links again just before writing it, not only when it starts on its folder, which narrows the time in which a folder swapped for a link is written through.
- A download is resumed only when the file's attributes carry a valid signature, and a resumed download is discarded and downloaded again in full unless both its size and SHA-1 match those attributes.
- kationd's caches, log, sync state and settings are readable by the user only (files `0600` in `0700` folders), and existing ones are tightened at start; the KIO worker no longer creates `~/.cache/kation` readable by others.
- Signing out also empties the log and deletes the rotated ones, partial downloads in the sync folder, the KIO worker's spool files and the deleted rows left in the sync state's database. The files in the sync folder and the settings stay.
- File names are shown as text, never as markup, in the tray's tooltips, the "Create a Public Link?" question and the "link copied" notification: a crafted name could change what they said, including hiding the question's warning.
- The settings and the Dolphin menu open only `https` addresses received from kationd (sign-in, Proton Drive website) and show an error for anything else.
- `kationd ls`, `kationd activity` and the other commands, and the log, print control characters in names and messages as visible escapes (`\x1b`, `\n`): a crafted name could send escape sequences to the terminal or forge log lines.
- A remote item (for example one an editor of a shared folder named) whose name is too long for the local file system (over 255 bytes or characters, or a path too long as a whole) is skipped and reported once in the recent activity, instead of keeping sync in the error state for as long as it exists. Names just under the limit download again: partial downloads of such names use a shorter name.
- `kationd.service` runs with `NoNewPrivileges`, `LockPersonality`, `RestrictRealtime`, `RestrictSUIDSGID`, `SystemCallArchitectures=native` and `RestrictAddressFamilies` (Unix, IPv4, IPv6, netlink); they also apply to `pass` and `gpg` when kationd uses them.
- The autostart entries of kationd (without systemd) and of the tray start the program by its absolute path, not through `PATH`; entries written by older versions are rewritten.
- Releases publish `SHA256SUMS` and a build provenance attestation for each package (`gh attestation verify`).
- `xml2js`, bundled in kationd through dbus-next, is updated to 0.6.2 (prototype pollution advisory GHSA-776f-qx25-q3cc).
- `scripts/disable-gnome-keyring.sh` leaves a PAM file alone when a jump (`[success=N]`) passes over its `pam_gnome_keyring` line, which commenting out would make land one module further, and says how to change it by hand. If you ran the script of 0.2.0, run the new one again: it warns about a line it commented out inside such a jump, and says how to fix it.

### Fixed

- Sync no longer reads or writes through a symbolic link in the sync folder that has the name of an item in Proton Drive (it uploaded the link target's files and downloaded into it), nor trashes the Proton copy of a synced folder replaced by a link; it reports the link instead.

## [0.2.0] - 2026-11-05

### Added

- `scripts/disable-gnome-keyring.sh`: stops GNOME Keyring from taking over the Secret Service from KWallet when a dependency installed it (`--undo` restores it).
- Sync waits for the disk when the sync folder is on a disk that is not mounted, instead of syncing into its empty mount point, and starts once the disk is mounted.

### Changed

- kationd creates the sync folder only on a first sync and never its missing parent folders; a sync folder that disappeared is no longer recreated empty.
- New application icon: a K⁺ on a purple tile. The tray shows a K beside a cloud; the synced folder, `protondrive:/` and the online view show a folder with the same K and cloud, like Breeze's other folders.

### Fixed

- Signed out after a reboot when the keyring was still locked as kationd started: kationd now signs in as soon as the keyring unlocks.

## [0.1.0] - 2026-11-02

Initial release; its scope is in [ROADMAP.md](ROADMAP.md).

### Added

- Browser sign-in from the Kation window; the session is kept in the keyring (Secret Service).
- `protondrive:/` in Dolphin and the Open/Save dialogs: browse, copy, rename, move, create folders, delete to the Proton trash.
- Two-way folder sync with "My files", off until turned on; conflicts keep both versions.
- Safety pauses: missing or replaced sync folder, another account, more than 100 deletions at once.
- Resumable downloads, selective sync, and upload and download speed limits.
- System tray icon with one icon per sync state, notifications, and recent activity.
- Dolphin emblems for each file's sync state, and a context menu to copy a public link or open the website.
- System Settings module (Network → Proton Drive).
- French translation.
- Debian, Fedora and Arch packages: `./build-package.sh` builds one for the distribution it runs on.
- GitHub releases come with packages for Debian 13, Fedora 43 and Arch Linux.

[Unreleased]: https://github.com/hleroy/kation/compare/v0.5.2...HEAD
[0.5.2]: https://github.com/hleroy/kation/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/hleroy/kation/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/hleroy/kation/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/hleroy/kation/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/hleroy/kation/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/hleroy/kation/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/hleroy/kation/releases/tag/v0.1.0
