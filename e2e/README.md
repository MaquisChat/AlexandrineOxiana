# The app, end to end (`@ao/e2e`)

These tests use Alexandrine Oxiana as a person does. A real browser shows the built interface, the interface talks to the real library service, the service runs the real media worker, and the library is a folder on the disk. A scenario presses, types and reads the screen, and checks what the app has stored. Small rules are tested beside their code, in the other packages. The tests here show that the parts work together.

## What is in it

- `*.spec.ts`: the scenarios, one file for each subject. Start with `smoke.spec.ts`, which creates a library and a project.
- `fixtures.ts`: what every scenario starts from. It gives each test a temporary folder, a service with its worker (`app`) and a page that shows the app (`page`), and clears them away afterwards. The comment at its top explains it in full. The helpers that several scenarios share are here too.
- `harness.spec.ts`: tests of `fixtures.ts` itself.
- `global-setup.ts`: runs once, before the first test. It builds the interface when there is no build or the build is older than its sources, and sets up the Python environment of the worker when there is none.
- `playwright.config.ts`: the two browsers, `chromium` and `webkit`, and the time limits.
- `zotero-standin.ts` and `pasted-site.ts`: stand-ins on this computer for Zotero's servers and for a website whose address is pasted into the app. The `pasted-bridge` files let the app fetch from that website, and from no other.
- `paths.ts`, `press.ts`, `quiet.ts`, `silent-wav.ts` and `plant-older-saved-page.mjs`: small helpers.

The browser extension and the desktop app have suites of their own, in `apps/browser-extension/e2e/` and `apps/desktop/e2e/`.

## Rules that matter here

- **Nothing reaches the internet.** The page can reach the app and its service. Every other request is refused and fails the test. The service itself is not fenced in: it stays offline because the download tools are stand-ins and the answers of the online services are recorded (both are in `packages/library/tests/fixtures/`). A scenario that needs one more service needs a stand-in for it.
- **Nothing is left behind.** At the end of a test the service has to stop cleanly, together with every program it started. If it does not, the test fails. The temporary folder is deleted.
- **Only invented research.** The projects, interviews and participants in the tests are made up. Never use material from a real project.
- **A switch made for tests works only in tests.** The service heeds `AO_LOOKUP_FIXTURES` and the others like it only when `NODE_ENV` is `test`. A new switch must do the same.
- **Look for things as a person does:** by their role and their name (`getByRole`), wherever they have one.
- **Wait for what a person would see, not for a number of seconds.** There is no second try: a test that fails once has failed.

## Before the first run

From the root of the repository, once:

```sh
pnpm install
pnpm setup:py                                            # the Python environment of the media worker
pnpm fetch-csl                                           # the citation styles; library.spec.ts copies a citation
pnpm --filter @ao/e2e exec playwright install chromium   # the browser
```

`import.spec.ts` also needs `ffmpeg`, to make a video as a phone would. On Linux the browser may need more system packages: `pnpm --filter @ao/e2e exec playwright install-deps chromium` installs them. These steps use the internet. The tests do not.

## Run the tests

From the root of the repository:

```sh
pnpm e2e -- --app-only --project chromium                  # all scenarios
pnpm e2e -- --app-only smoke.spec.ts --project chromium    # one file
pnpm --filter @ao/e2e typecheck
```

`pnpm e2e` with nothing after it runs two suites: first the browser extension's, then this one in both browsers. Whatever you add goes to Playwright, for example `--headed` to watch the browser. It needs `--app-only`, `--extension-only` or `--desktop-only` with it, so that it reaches one suite only.

The results are in `reports/playwright-app.json`. `pnpm report` turns them into a summary in plain words, `reports/test-report.md`.

No other package uses this folder. After a change to a screen, to the service or to the worker, run the scenarios that use what you changed.

## Write a new scenario

Put it in the file of its subject, or in a new `*.spec.ts` file in this folder.

```ts
import { expect, libraryWithProject, test } from "./fixtures.js";

test("a new project is listed, and its rules are stored", async ({ app, page }) => {
  const { projectId } = await libraryWithProject(app, page, { library: "River archive", project: "First interviews" });

  // What a person sees.
  const projects = page.getByRole("navigation", { name: "Projects" });
  await expect(projects.getByRole("button", { name: "First interviews" })).toBeVisible();

  // What the service has stored.
  const rules = await app.api<{ yaml: string }>("GET", `/projects/${projectId}/governance`);
  expect(rules.body.yaml).toContain("containsIdentifiable: false");
});
```

- `libraryWithProject` makes a library and a project through the service, and opens the project on the page.
- `app.api` asks the service directly. Use it to prepare things and to check what was stored. Do on the page what the scenario is about.
- `gotoWhenQuiet(page, address)` opens another address of the app once the page before has finished reading. WebKit can fail when a page is left earlier.
- `app.restart()` stops the service and starts it again with the same settings, as when a person quits the app and opens it again.
- `test.use({ fakeControl: true })` lets the test decide what the download tools bring (`app.fakes`), and replaces speech recognition by a stand-in.
- `test.use({ shellStub: true })` makes the page believe that it runs in the desktop app. The test then answers the folder chooser (`app.chooser`).

## What is special about the tests

- **They are slow and run one after the other.** Each test starts its own service, so that no test depends on another. Some scenarios have a time limit of several minutes.
- **WebKit is left to GitHub.** The web view of the Mac app is WebKit, so GitHub runs the scenarios in both browsers (`.github/workflows/ci.yml`). On your own computer Chromium is enough. Without `--project` both browsers run, and WebKit has to be installed first (`pnpm --filter @ao/e2e exec playwright install webkit`).
- **Some scenarios run in Chromium only.** Look for `test.skip` in the file. A short note beside it says so, and some notes also say why.
- **After a failure**, look for `service-log` in the result of the test. It holds what the service wrote. The terminal shows only its beginning; the whole text is in `reports/playwright-app.json`, encoded as base64.
- **Some pictures are for a person to look at.** `maintenance.spec.ts` puts them in `reports/screens/`.
- **`pnpm test` does not run them.** Two small tests of helpers, `pasted-site.test.ts` and `pasted-bridge.test.mjs`, belong to `pnpm test:scripts`.
- **They are made for Linux and macOS**, because they use the program `ps` to find what a service left running. The administrator (root) can run them too.
