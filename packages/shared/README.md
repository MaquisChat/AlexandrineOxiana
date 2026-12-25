# Shared (`@ao/shared`)

What the library service and the interface of Alexandrine Oxiana must agree on, written once. The two are separate programs that talk to each other over HTTP. This package holds the form of their requests and answers, the short lists that both use, and the sentences that both show. When a form changes here, the type check finds the places that have to follow.

## What is in it

The code is in `src/`. `src/index.ts` lists what the other packages get.

- `src/api/`: one file for each subject, for example `capture.ts`, `documents.ts`, `transcripts.ts`, `review.ts` and `zotero-sync.ts`. A file holds the requests and answers of its routes, the limits, and the sentences that belong to them. Most files name their routes in a comment.
- `src/api/errors.ts`: the one form of every error answer, and the list of error codes.
- `src/api/index.ts`: the list of these files. A new file has to be added there.
- `src/credentials.ts`: the names of address parameters that carry a password or a key. The service refuses a request that has one, and the interface refuses to build such an address.
- `src/fonts.ts`: which font names may be put into a style, and which fonts come with the app.

## Rules that matter here

- **No Node and no browser.** The service runs in Node and the interface runs in a web view, and both load this package. Its code uses nothing that exists in only one of them. `tsconfig.json` leaves out the types of both, as a reminder.
- **It depends on nothing.** `package.json` names no other package. Only the tests import something from outside, the test runner.
- **Forms, lists and words only.** The functions here are small: they put a sentence together, count, or check a value. What a project's rules allow is decided in `packages/core`. The library engine and the service do the work.
- **A sentence is written once.** When the service and a screen say the same thing, the sentence stands here and both use it. Do not write it a second time.
- **A saved key never comes back.** The interface can store and remove the key of an online service and ask whether there is one, but no answer holds the key itself (`src/api/import-setup.ts` and `src/api/search-settings.ts`).

## Use it from the other packages

There is no build step. The service, the library engine, the command-line tool and the interface import from the name of the package:

```ts
import { FOLDER_NOT_ANSWERING_TEXT, type TranscriptListResponse } from "@ao/shared";
```

To change a request or an answer:

1. Change it in its file in `src/api/`.
2. Run `pnpm -r typecheck`. It names the places in the service and in the interface that no longer fit.
3. Change both sides together, each with its tests.

The browser extension does not load this package. Where it needs the same sentence or number it has a copy of its own, and its tests compare the copy with the one here.

## Run the tests

From the root of the repository:

```sh
pnpm exec vitest run packages/shared                      # all tests of this package
pnpm exec vitest run packages/shared/src/shared.test.ts   # one file
pnpm --filter @ao/shared typecheck
pnpm -r typecheck                                         # all packages: needed after a change here
```

`pnpm test` runs these tests together with those of all other packages. This package has no `test` script of its own: `pnpm --filter @ao/shared test` runs nothing, says nothing and ends without an error.

## What is special about the tests

- There is nothing to fetch first. The tests use no file, no server, no browser and no internet. They stand beside the code they test.
- Much of this package is types, and no test can run a type. The type check of all packages is the test for them.
- Several tests compare a sentence word for word, because the exact words matter. When a sentence is changed on purpose, change the test with it.
- A few lists and limits also exist in `packages/core` or `packages/library`, for example the names of the highlight colours. `packages/library/src/repo/annotations-shared.test.ts` fails when the two differ.
