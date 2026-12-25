# Core (`@ao/core`)

The rules and the main record shapes of Alexandrine Oxiana, and nothing around them. Core says what a source, a participant or a project looks like, what a project's rules allow, how a file is named and how a citation is written. It is given data and gives back an answer. Opening files, asking the internet and showing screens are the work of the other packages.

## What is in it

`src/index.ts` lists what the other packages get when they import `@ao/core`. The code is in these folders:

- `src/model/`: the shape of the main records: project, source, attached file, annotation, collection, participant, fieldwork session, consent and import. A shape also checks the data it is given. (Some records have their shape in the library engine, for example the review queue, the scheduled checks and the transcripts.)
- `src/governance/`: a project's rules. `schema.ts` reads them, `merge.ts` adds what the compliance profiles in `profiles/` require, and `evaluate` in `engine.ts` says whether an action is allowed.
- `src/verify/`: compares each detail of a source (title, people, date) with the evidence for it, and says how well it is supported.
- `src/citation/`: turns a source into a citation or a bibliography in a chosen style.
- `src/import/`: finds a DOI, an ISBN or an arXiv number in a text, reads details out of a file name, scores how sure they are, and finds duplicates.
- `src/capture/`: recognises YouTube, Instagram and TikTok addresses, and the parts of an address that may hold a password or a key.
- `src/annotations/`: the highlight colours, the reading order of annotations, and how a text is split into words for a search.
- `csl/`: the licences and the notice for the citation styles and for citeproc-js, the program that applies them. The styles themselves are fetched (see below) and are not kept in git.

Single files in `src/`: `naming.ts` (names of folders and files), `participant-names.ts` (finds a participant's name in a text, so that the participant's code can take its place), `dates.ts`, `ids.ts`, `audit.ts` (the chained entries of the audit log, and the check of that chain), `changelog.ts` (what changed between two versions of a record) and `blank.ts` (whether a text that must be filled in is really empty).

The reasons behind it are written down in `docs/adr/`, above all in `0003-file-naming.md`, `0004-ids-and-change-log.md`, `0005-governance-checkpoint.md` and `0012-citations.md`.

## Rules that matter here

- **No files, no network, no screen.** Core runs in the library service and in the interface alike, so its code uses neither Node's own modules nor anything of a web page. What it needs is handed to it: a project's rules as text, the citation styles through a loader (`CslLoader`). Only its tests read files. The type check does not notice when Node's modules are used, so look at the imports of what you add.
- **No other package of this repository.** The library engine, the service, the command-line tool and the interface use core. Core uses none of them.
- **It decides, it does not act.** `evaluate` answers yes, yes with conditions, or no with a reason. The library engine (`packages/library`) asks it, meets the conditions, does the work and writes the audit log.
- **In doubt, the answer is no.** Rules that cannot be read, a request with something missing and an action nobody knows are all refused.
- **Imported citation styles are not run here.** A style that a researcher brings along comes from outside and may never finish or use up the memory. Core refuses to render it (`CustomStyleSandboxError`); the library engine runs it in a process of its own, with limits.
- **One rule, one place.** Some questions must have the same answer everywhere, for example whether an address is a YouTube channel, or where a word begins and ends in a search. Their rule is written once, here, and the library, the service and the interface use it.
- **Each compliance profile is written twice.** Edit the file in `src/governance/profiles/` (`irb.yaml`, `gdpr.yaml`, `hipaa.yaml` or `dmp.yaml`), then put the same text into `yaml-text.ts` beside it, as one JSON string (what `JSON.stringify` makes of the file's text), because core cannot read files in a browser. `src/governance/profiles.test.ts` fails when the two differ.

## Use it from the other packages

There is no build step: the other packages load the TypeScript files as they are. The library engine, the service and the command-line tool may import the whole package:

```ts
import { evaluate, parseGovernance } from "@ao/core";
```

The interface takes only the parts it needs, by the names that stand under `exports` in `package.json`:

```ts
import { classifyUrl } from "@ao/core/capture/platforms";
```

To give the interface one more part, add it to `exports` first. Never import from `@ao/core/src/`. A test of the interface, `packages/ui/src/deepImports.test.ts`, fails on both mistakes, and also when the interface's own code imports the whole package, because the built interface would then carry all of core.

## Run the tests

From the root of the repository:

```sh
pnpm fetch-csl                                          # once, needs the internet: the citation styles
pnpm exec vitest run packages/core                      # all tests of core
pnpm exec vitest run packages/core/src/naming.test.ts   # one file
pnpm --filter @ao/core typecheck
```

`pnpm test` runs these tests together with those of all other packages. This package has no `test` script of its own: `pnpm --filter @ao/core test` runs nothing, says nothing and ends without an error.

## What is special about the tests

- They stand beside the code they test. They need no library folder, no service, no browser, no Python and no internet.
- The tests that write whole citations need the styles from `pnpm fetch-csl`. Without the styles they are skipped. On GitHub (`CI=true`) the run fails instead.
- `src/citation/__snapshots__/` holds the expected citations and bibliographies, one file for each style tested. As long as a file begins with `PENDING HUMAN REVIEW`, no person has checked it against the style guide. After a change you intended, run `pnpm exec vitest run packages/core/src/citation -u` and read the difference before you commit it.
