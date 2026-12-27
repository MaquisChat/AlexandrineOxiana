# 0008. Moving a library: governed copy → verify → switch

- **Status:** Accepted
- **Date:** 2026-11-10

## Context

Spec 4.5 lets a researcher move the whole library to another disk, a removable or network drive, or a cloud-synced folder from inside the app. The library holds IRB/GDPR/HIPAA data, so a move must never lose data, and each project's residency rules (`governance.yaml`, `residency.allowed` / `approvedCloudFolders`) decide where it may go. Moves can be large and are interrupted (laptop sleeps, drive unplugged), and the destination may be a sync client that rewrites files.

## Decision

- **Where is the destination?** `classifyLocation(path, env)` maps a path to `{ kind, cloudFolderId?, certain }` from the path alone. The environment (home folder, platform, mounts, whether the mount probe worked, and the `OneDrive*` variables) is injected, so the rules are pure and testable for any OS (`path.win32` / `path.posix` by `env.platform`, case-insensitive on macOS and Windows).
  - Cloud-synced folders win over the disk they sit on:
    - iCloud Drive → `icloud`
    - `~/Library/CloudStorage/OneDrive-<x>` and Windows `%USERPROFILE%\OneDrive[ - <x>]` or the folders named by `%OneDrive%`, `%OneDriveCommercial%`, `%OneDriveConsumer%` → `onedrive:<x>` (a plain `OneDrive` is `onedrive:Personal`)
    - Dropbox → `dropbox`
    - `GoogleDrive-<account>` → `googledrive:<account>`; Windows `X:\My Drive` → `googledrive` (the account is not in that path)
    - any other `~/Library/CloudStorage/<X>` → `<x>` lowercased
  - Windows UNC paths are `network`.
  - Otherwise the longest mount containing the path decides `network` / `removable`. On Linux, `/media`, `/run/media` and `/mnt/*` are `removable`.
  - What remains is `device`, which is `certain` only when the mount list is known and covers the path.
  - `defaultLocationEnv()` probes the machine best effort (`/proc/mounts` + `/sys/block/*/removable`, macOS `mount`, Windows `wmic`/PowerShell). A failure gives `mountsKnown: false`.
- **Plan.** `planMove` classifies both the typed destination and its real path (symbolic links in existing ancestors resolved), and evaluates `move` for every project against each classification. An uncertain classification is evaluated as device, removable and network as well. Any deny denies the project ("Destination type could not be determined …" when the deny came from a guess).
  - It refuses (`MoveNotAllowedError`) in these cases:
    - a read-only library
    - any `.tmp/txn-*.json` marker, or a `recoveryPending` project in the passed `sourceRepo` ("finish or resolve pending writes first")
    - a destination that is the library, inside it, or contains it (real paths)
    - a non-empty destination, unless it holds this library's `.move-journal.json` from the copy phase (a resume)
    - a `Projects/<n>` folder that looks like a project (governance.yaml, Sources or project.json) but has no readable project.json, since its governance cannot be checked
    - paths that collide under case folding or NFC normalization, whatever the platform, since the destination file system may fold them
  - Symbolic links or special files inside the library abort with `MoveVerificationError` naming them.
- **What is copied.** Everything except `.lock`, `.tmp/`, `library.sqlite-wal/-shm/-journal`, move markers, and project folders already marked MOVED.json.
  - A passed `IndexHandle` is checkpointed first. Otherwise `library.sqlite` is copied as is, since it is rebuildable.
  - Permission bits are preserved.
  - When projects are excluded, their folders are not copied, and neither is library-level derived data that may hold their content: `library.sqlite`, `Exports/` and `.cache/` stay with them. Of `Backups/`, the backups of the moved projects go along, with what the folder's list and state file hold of them (FR-682). So do the records of their backups and removals of backups that are not settled yet, and a finished backup that is not listed yet, or one of which it cannot be told whether it was finished (FR-1142): the new place's first ordinary opening settles them. Every other file in `Backups/` stays.
- **Copy, resumably.** The move holds the source lock throughout and copies with `copyFileAtomic`.
  - `<dest>/.move-journal.json` is rewritten atomically every 50 files or 5 s, and whenever the copy stops with an error. A throwing progress callback counts as an interruption.
  - A rerun skips a journaled file only if its destination copy's SHA-256 and mode still match the source.
- **Verify, independently.** After copying, both sides are re-read and hashed. Missing, different or mode-changed files, files that appeared in the source, and unexpected destination files fail with `MoveVerificationError` (up to 20 paths). The registry and source are untouched, and the destination and journal are kept for inspection.
  - Limit: right after the copy, the destination is usually re-read from the OS page cache, not from the medium. This catches copy and logic errors and later tampering, but not every write error a device would only show on a cold read. A full cold check belongs to the reconnect integrity check (spec 4.5).
- **Switch, crash-safe.** Before the first registry write, the journal is rewritten with `phase: "switching"` and the full step plan. The plan holds no absolute paths: the old root and the verified hashes live in the pending old-copy record in the app config folder. The steps are recorded as done one by one, and each is idempotent:
  0. **before any step, in the app config folder (never in a library):** the pending old-copy record (`complete: false`, with `newRoot` and `moveId`) is written durably, and the destination is added to the registry entry's known paths after the current first path. After a crash at any point, `listUnfinishedMoves(deps)`, the registry entry, or the `movedTo` of the read-only `moved` old copy gives the destination path for `completeMove`.
  1. **mark-old:** this comes first, so the old copy can never be opened read-write once the switch has begun. Without exclusions, write `<old>/MOVED.json` `{ libraryId, movedAt, toHint }`. With exclusions, write `Projects/<moved>/MOVED.json` first (the same fields, with `moveId` and, since FR-1138, `projectId`: the id of the project it was written for, which that folder's own project.json holds too), then give the old `library.json` a new id (planned in advance), the name `<name> (remaining projects)`, `splitFrom: <original id>` and `movedAway`, and register it. `movedAway` lists the projects that this split and every earlier one took away, as digests of the library id the project's MOVED.json names together with its folder's name, and together with its project id (no name in clear; the new place gets a copy of the file). It is made new at each split from the plan and the marks, which are read and never rewritten; left out are a project worked in again since its mark was written, and a folder whose mark names another project than the one in it (a copied mark; a mark by an older version names none and counts). It is part of the same single write as the new id (FR-1138). When the old place already has the id of a later split, `library.json` and the registry are left alone. Only these paths may be written in the old folder (allow-list, `assertContained`).
  2. **register:** the registry gets the new path first. This step is always redone on completion: it is an idempotent upsert, so the destination ends up first whatever happened in between.
  3. **close-source:** release the source lock.
  4. **audit-split:** with exclusions only, append `library.split` to the excluded projects through the remaining library.
  5. **audit-move:** open the destination, which records its location hint, or use `destRepo`. Append `library.move` to every moved project. Audit events carry a `moveId`, so a step that is rerun never records an event twice.
  6. **finalize:** mark the pending record complete and remove the journal.

  `completeMove(dest, deps, env)` runs the steps not yet done after a crash, and so does rerunning `executeMove`. While the journal exists the destination opens read-only (`move-incomplete`). The old copy opens read-only (`moved`) and is not recorded as the library's location. The repo, the index and the move skip a project folder only when its MOVED.json is valid: it parses, its libraryId is this library's id or `splitFrom` (or `movedAway` lists that libraryId with this folder or with the project in it: an earlier split, FR-1138), and the folder's project.json is not newer than the later of `movedAt` and the marker's own modification time. Anything else is an ordinary project folder, governed and moved. A project-level MOVED.json is never copied. Folders skipped this way are reported as `projectsMovedAway` in the plan and the result. (The modification time is used together with `movedAt` because the app clock and the file-system clock can differ.)
- **Close after switch, a deviation from the controller ruling.** The ruling asked to close the source before the switch. We release the source lock after the first two switch steps instead: registering the destination and marking or splitting the old folder happen while the move still holds the old folder's lock, so no other device can open it read-write in between. The source repo is never written to after that.
- **Delete the old copy only on confirmation.** `deleteOldCopy(oldRoot, token | { confirm: true }, { deps, destRepo })` accepts the in-memory single-use token from the move, or, after a restart, `{ confirm: true }` for a record listed by `listPendingOldCopies(deps)`. Either way it must be within 24 h of the move; otherwise it refuses with a clear message and the old copy stays read-only.
  - It holds the old folder's lock while deleting, and refuses if another device holds it.
  - It deletes only files that were verified and still hash the same, never through a symbolic link or outside `oldRoot`.
  - Content that was not part of the verified move is never deleted. It is returned as `leftovers` (up to 50 paths) with a warning, and while any remains, `library.json` and MOVED.json stay, so the old copy keeps opening read-only. MOVED.json is likewise kept when changed files were kept. Then empty folders are pruned.
  - The leftover scan fails closed: a folder that cannot be read counts as a leftover (`<folder>/`), with a warning. `library.json` is deleted last, and only when nothing was kept and nothing is left over, so a partly deleted old copy still opens, read-only. Folders that an earlier move had already moved away (`projectsMovedAway`) are not part of this move: they are left untouched and reported as `movedAwayKept`.
  - `{ confirm: true }` uses the most recent non-expired record for that folder. The verified-hash files are 0600, in a 0700 folder.
  - In a split library only `Projects/<moved>/` is touched.
  - It is recorded as `library.old-copy-deleted` at the destination.
- `library.move` records `destinationCertain`. FUSE file systems not known to be local (e.g. `fuse.rclone`, macFUSE) make the mount uncertain.
- **Audit failures after the switch** are returned as `warnings` and do not undo it: the data is already verified at the destination.

## Consequences

- A move never deletes or changes source data before verification. A failed copy leaves at worst a destination folder with a journal (opens read-only). A crash during the switch is finished by `completeMove`.
- The old copy is read-only until deleted, so two writable libraries with the same id never exist.
- The remaining library gets a new id. Before anything is switched, this computer's audit anchors of the excluded projects and of the library's own log are carried over, unchanged, to that id (FR-1111), so an opening there compares the logs as before; the approval of Instagram picture comments, kept in the same record, goes with them. Damaged anchors are not carried over (the next opening records `audit.anchor-missing`); anchors that cannot be read stop the split before the copy, and anchors that cannot be written stop it before the switch. The excluded projects' `library.split` event records the split.
- This computer's settings kept by the library's id follow the projects that stayed (FR-1134): the folders approved for imports are copied to the new id before anything is switched (both halves keep them; nothing approved later crosses over), and, once the old place is marked, the watched folders and their choices of the projects that stayed are moved to the id their library has now, the choices first, so that no id ever holds a folder without its pause. Both are conveniences: a settings file that cannot be read or written never stops a split, and the folder is then chosen again. The Zotero sync of the projects that stayed is moved in the same place and on the same terms: first their runs, then their links whole (the pause, the unfinished batch), and a run whose back-off has not run out is kept under both ids, so that neither half asks Zotero too early. Such a run is never the one cut when the history there is full, and the notices that exist for settings of a newer version or with damaged content can now come at a split, when it is the first to read the file.
- The old copies made before a split stay on this computer's list under the library's earlier id. A destruction under the retention rule therefore finds an old copy by the project as well as by the library's id (FR-1132): a move and a split keep a project's id.
- `findLibrary` / "search for library" (Task 14) must flag folders with MOVED.json or an unfinished move journal instead of offering them as the library.
- The pending old-copy record is per device: a move interrupted during the switch can only be finished on the device that started it.
- Moving to the sync server or S3 (Phase 5) will need a different copy back end but the same plan, verify and switch rules.
