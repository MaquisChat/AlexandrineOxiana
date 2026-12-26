# Alexandrine Oxiana

A local-first research workbench for social scientists: capture, transcription, translation, coding, citation, and verifiable data governance. The library is a portable folder of human-readable files.

**New here?** Read `docs/handoff/HANDOFF.md`, then `docs/PLAN.md` (the working plan and each task's status).

Design: `docs/superpowers/specs/2026-11-09-research-workbench-design.md`. Decisions: `docs/adr/`.

## For researchers: trying the Mac app

Alexandrine Oxiana is a desktop app that keeps your sources, notes and the rules that govern them (ethics, data protection) in an ordinary folder on your own computer. A pre-release Mac build, for Apple Silicon Macs only (macOS 15 or later), is made by the **Desktop (macOS)** workflow on GitHub: open the repository's **Actions** tab, then **Desktop (macOS)**, then the newest run with a green tick, and download `alexandrine-oxiana-macos-apple-silicon` from **Artifacts**. The build is not signed with an Apple developer certificate, so macOS asks you to allow it once.

- Installing and opening it: `docs/first-run.md`.
- Testing it by hand: `docs/owner-checklist.md`.

## For developers: what you can use today

The command-line tool: run `pnpm ao --help` (see `apps/cli/README.md`). The desktop app is built by `apps/desktop` (see its `README.md`). The interface (`packages/ui`) and the service (`apps/library-service`) each have a short README of their own.

## Layout

- `packages/core`, `packages/library`, `packages/shared`, `packages/ui` - shared TypeScript packages (domain model, library engine, small shared rules, user interface)
- `apps/library-service`, `apps/cli`, `apps/browser-extension` - local service, command-line tool and browser extension
- `services/media-worker` - Python media worker (transcription, downloads, proxies, OCR)
- `apps/desktop` - the desktop app (a Tauri shell around the interface, the service and the media worker)
- `scripts/` - test report and helpers

## Requirements

Node.js 22.19.0 or later, pnpm 10 (pnpm 9 or later works), Python 3.12+.

## Commands

| Command | What it does |
|---|---|
| `pnpm install` | Install dependencies |
| `pnpm setup:py` | Set up the Python environment for the media worker |
| `pnpm fetch-fixtures` | Download the test files (a short speech recording, DNG and CR3 sample photos, and the real video downloader for the offline tests) |
| `pnpm fetch-csl` | Build the citation style bundle (`packages/core/csl/`: pinned CSL styles and locales, CC BY-SA 3.0; not committed, needed by the citation tests and the app) |
| `pnpm -r typecheck` | Type-check every package |
| `pnpm test` | Run the TypeScript unit tests (writes `reports/vitest.json`) |
| `pnpm test:scripts` | Test the project's own scripts (the report, the end-to-end runner's arguments, the builds, the licences and more) |
| `pnpm test:scale` | Run the tests with very many items on their own: a bulk import, a watched folder and a first Zotero sync (slow: several minutes) |
| `pnpm test:py` | Run the media worker's Python tests |
| `pnpm e2e` | Run the end-to-end tests: the browser extension's suite and the app's (`e2e/`). The desktop app's suite runs only when asked, and needs the built app first (see `apps/desktop/README.md`): `pnpm e2e -- --desktop-only` |
| `pnpm ao` | Run the command-line tool, for example `pnpm ao --help` |
| `pnpm --filter @ao/ui run build` | Build the user interface |
| `pnpm --filter @ao/ui run lint:css` and `lint:colours` | Check the interface's styles and colours follow the theme rules |
| `pnpm report` | Write a plain-language summary to `reports/test-report.md` |

When you add a test file, add a line for it to the table at the top of `scripts/test-report.mjs` so the report uses a friendly area name.

## Licence

Alexandrine Oxiana
Copyright (C) 2026 the Alexandrine Oxiana authors

This program is free software, under the GNU Affero General Public License, version 3 or (at your option) any later version, as published by the Free Software Foundation: you can redistribute it and modify it under the terms of that licence.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.

The full text of the GNU Affero General Public License, version 3, is in the file `LICENSE`. The licences of the software and fonts the app is built with are listed in its About screen.
