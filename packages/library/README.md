# Library engine (`@ao/library`)

The part of Alexandrine Oxiana that works on a library: an ordinary folder on a person's disk, with projects, sources and their files in it. It creates and opens libraries, brings files and web pages in, encrypts projects, searches, exports, makes backups and moves a library to another place. It also destroys raw data, once a person has confirmed it.

It needs Node.js and works on files. The library service (`apps/library-service`) and the command-line tool (`apps/cli`) are built on it. The interface never loads it; the interface asks the service.

## What is in it

The code is in `src/`:

- `repo/`: projects and their records, and the one way to change them (`mutate.ts`).
- `index/`: the lists and the search, kept in one database file, `library.sqlite`.
- `crypto/`: the encryption of a project's files, and its keys.
- `fs/`: the safe ways to write, copy, lock and overwrite a file.
- `capture/`: saving links, profiles, web pages and what the browser extension sends. `page-fetch/` opens a pasted address in a browser without a window.
- `import/`: bringing in single files, many at once (`bulk/`), watched folders, what other programs hold (Zotero, Calibre, and BibTeX and RIS files) and pictures from phones and cameras. Also the copies made for viewing, and the text recognition of scanned PDFs.
- `extract/`: reads the title, the people, the date and the text out of PDF, Word, e-book and web files, and the details of pictures, sound and video.
- `lookup/`: asks Crossref, OpenAlex, Open Library and the Library of Congress for the details of a source.
- `find/`: finds a work from a line that somebody typed, and a free copy of it.
- `citation/`: the citation styles that researchers import.
- `export/`: backups, bibliographies, whole projects, and files for reference managers.
- `lists/`: the downloads of whole channels, and the recordings that wait to be transcribed.

Single files in `src/` do the rest, for example `library.ts` (create, open and close), `lock.ts` (only one program at a time may change a library), `move.ts`, `reconnect.ts` (a library that was moved outside the app, and missing files), `retention.ts` (destroying raw data), `secrets.ts` (the keys of online services) and `worker-client.ts` (the media worker).

`native/launch-job.c` is a small program that starts other programs for the engine, such as a transcription. `pnpm install` builds it on Linux and macOS, and needs the C compiler `/usr/bin/cc` for that.

The reasons behind the main decisions are in `docs/adr/`, above all in `0004-ids-and-change-log.md`, `0006-encryption.md`, `0007-index.md`, `0008-library-move.md` and `0010-reconnect-and-placeholders.md`.

## Rules that matter here

- **One way to change a project.** A project's records are changed through `runMutation` in `src/repo/mutate.ts`. It asks the project's rules first. A refusal is written in the audit log, and nothing else is written. Do not write into a project's folder in any other way. (A few things are written apart. A new or restored project is made in a hidden folder and then put in its place as a whole. The app's own notes, such as the journal of background jobs in `src/job-journal.ts`, are kept beside the records.)
- **A change counts once its audit entry is on the disk.** Before each step the engine notes in `.tmp/txn-<id>.json`, inside the library, what it is about to do. If the program stops in the middle, the next opening finishes the change or undoes it (`src/repo/txn.ts`). If it can do neither, the project takes no changes until that is settled.
- **The files are the record, the index is not.** `library.sqlite` can be deleted and built again from the files. The titles and texts of an encrypted project's sources never go into it; while the project is unlocked they are indexed in memory only.
- **A library opened read-only is left alone.** Nothing is written to its folder, not even a lock or an index.
- **A person's own files stay as they are.** An import copies them or links to them. It never changes, moves or deletes them.
- **Keys stay in the computer's own password store.** The keys of online services are never written to the library, to a settings file or to a log. Without a password store nothing is saved (`src/secrets.ts`).
- **What comes from outside is not trusted.** Nothing inside a document is run or fetched while the document is read. Imported citation styles and saved web pages are worked on in processes of their own, with limits.
- **Online services only where the rules allow them.** A service is asked for a source's details only when the project's rules allow that service.

## Use it from the other packages

Import from `@ao/library` only; `src/index.ts` lists what it gives out. The code of the other packages must not reach into its `src/`. Their tests may, for what is not given out, above all the stand-ins named below (see `apps/library-service/src/test-setup.ts`). The build of the service also takes a few files from there (`apps/library-service/scripts/build.mjs`).

Open a library, then its projects:

```ts
import { IndexHandle, KeyRing, appConfigDir, createIndexSink, deviceDeps, openLibrary, openRepo } from "@ao/library";

const lib = await openLibrary(folder, deviceDeps(appConfigDir())); // createLibrary makes a new one
const ring = new KeyRing(); // the keys of unlocked projects, in memory only
const index = lib.mode === "read-write" ? new IndexHandle(lib.root) : undefined;
const repo = await openRepo(lib, ring, {
  actor: "name for the audit log",
  ...(index ? { index: createIndexSink(index, { root: lib.root, keyRing: ring }) } : {}),
});

console.log(repo.listProjects().map((p) => p.name)); // repo.createSource, repo.updateSource … change it

await lib.close({ beforeRelease: () => index?.close() });
ring.clear();
```

`apps/cli/src/session.ts` is the complete example: it also handles what can go wrong. Always close a library, also after an error: while it is open, other programs can only read it.

`appConfigDir()` gives the settings folder that the command-line tool uses too, and a library that you open is noted there. To try things out without touching that folder, set `AO_CONFIG_DIR` to an empty folder first.

## Run the tests

From the root of the repository:

```sh
pnpm --filter @ao/library test                                  # all but the large ones
pnpm --filter @ao/library exec vitest run src/library.test.ts   # one file
pnpm --filter @ao/library typecheck
pnpm test:nonroot                                               # the ones that need an ordinary user
pnpm test:scale                                                 # the large ones, alone
```

Some tests need things that are fetched or built once, with the internet. Without them these tests are skipped:

```sh
pnpm setup:py         # the Python environment of the media worker
pnpm fetch-csl        # the citation styles
pnpm fetch-fixtures   # sample files; the tests here use the raw pictures (DNG and CR3)
```

The tests of phone and camera imports also need `ffmpeg`. On GitHub (`CI=true`) missing citation styles, or a missing worker or `ffmpeg` for those imports, are errors.

## What is special about the tests

- **They are offline.** `tests/net-guard.ts` refuses every request to another computer that is made with `fetch` or `undici`, and fails the test that made it. A test that looks something up uses recorded answers (`tests/fixtures/lookup/`), an answer of its own, or a project whose rules allow no lookups. The guard does not see connections that are opened in another way (with `node:https` or `node:net`, as in `src/capture/page-fetch/`), and it does not cover the programs that a test starts. The large tests run without it and keep the network out themselves. The tests of the service, the command-line tool and the browser extension use the same guard.
- **They work in temporary folders** and use stand-ins for the outside world: `tests/fixtures/fake-tools/` for the download tools, `tests/fixtures/fake-speech/` for speech recognition, `tests/zotero/` for Zotero, `src/worker-testing.ts` for the media worker and `src/secrets-testing.ts` for the password store. The tests of the service, the command-line tool and the media worker use some of them too, and so do the end-to-end tests. After a change to one, run those tests as well.
- **Some stop a change in the middle on purpose** (`src/repo/testing.ts`) to show that the next opening puts it right.
- **A few need an ordinary user.** They take away the right to read a file, and the administrator (root) can read it all the same, so they are skipped for root. `pnpm test:nonroot` finds the files that hold such tests, here and in the service, and runs them as an ordinary user, also when root starts it.
- **The large ones** (`*.scale.test.ts`) check time and memory. Run them on a computer that is doing nothing else.
- **A few are off unless asked for.** The tests in `src/capture/page-fetch/` that need a real browser run only when `AO_PAGE_BROWSER_BIN` names one, and some of them only with `AO_TEST_PAGE_LOOPBACK=1` as well. On Linux the browser does not start for the administrator (root), nor where it cannot make its sandbox: set `AO_TEST_PAGE_NO_SANDBOX=1` there. `src/capture/live.smoke.test.ts` is the one test that goes online, and only with `AO_LIVE_CAPTURE=1` and an address in `AO_LIVE_URL`.
- **Some run only on Linux or macOS**, because they are about processes, links or file rights.
- **Fixtures for the whole repository** are in `tests/fixtures/` at the root. `ATTRIBUTION.md` there names the source and the licence of every file that is not our own.
