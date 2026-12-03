# Collate the Mac checks into a multiple-choice run-through (for the owner's weekend, build 23)

You are collating, not inventing. You change NO product file and run no test. You write exactly one new file (named below). Do not use git to change anything.

## The situation
The owner of this project is a researcher, not a programmer. They will sit at their Mac (Apple Silicon) this weekend with "build 23" of the desktop app and go through checks that nobody else can do, because no agent can run a Mac. They asked for the checks as a multiple-choice run-through. Many checks have piled up: each part of the owner's page ends with a list "Things only you can check".

## Where the checks are
`/home/user/AlexandrineOxiana/docs/review/final-review-for-the-owner.md` — parts 15 to 22 (search for the headings `## 15.` … `## 22.` and, inside each, "Things only you can check" and "Nobody could test"). Part 23 is not in that file yet: its draft is `/tmp/claude-0/-home-user-AlexandrineOxiana/ac3b5cb4-f467-5f83-9948-4e7d2e34f036/scratchpad/part23.md`; from it take the four checks under "Things only you can check", but note that the dates will NOT be in the owner's local day: by the owner's decision they stay in UTC and now end with the word "UTC" (for example a file added at 8:15 pm US Central on 3 December is labelled "pdf added 2026-12-04 0215 UTC", and a consent withdrawn that evening reads "Withdrawn on 2026-12-04 UTC"). Write those checks accordingly.
Also read `/home/user/AlexandrineOxiana/docs/superpowers/specs/2026-11-25-phase-2-capture-and-media-scope.md` line 15 (the caution: no real capture, transcription or extension capture is on record as done on the Mac).
Where a check names a button or a screen, confirm the exact name in the UI code under `/home/user/AlexandrineOxiana/.claude/worktrees/kg-join/packages/ui/src` (grep the quoted text). If you cannot find a name, keep the owner's page's wording and add `"unconfirmed": true` to that check.

## What to write
One file: `/home/user/AlexandrineOxiana/docs/review/mac-checks-build-23.json`, valid JSON, of this shape:

```json
{
  "build": 23,
  "sections": [
    { "id": "start", "title": "…", "intro": "one or two plain sentences",
      "checks": [
        { "id": "start-1",
          "title": "short, what is being checked",
          "why": "one sentence: why it matters, in plain words",
          "steps": ["do this", "then this"],
          "expect": "what you should see if all is well",
          "options": ["It worked as described", "It worked, but something looked wrong", "It did not work", "I could not try this"],
          "from": "part 22",
          "minutes": 3
        }
      ]
    }
  ]
}
```

Rules:
- **A core run of at most 24 checks, about 60 to 75 minutes in total**, in this order of sections: (1) getting and starting build 23 (the Actions page `https://github.com/MaquisChat/AlexandrineOxiana/actions?query=branch%3Aclaude%2Fpdf-reader-highlights`: are the two runs named "Build request 23: …" green; download; first start); (2) the basics Phase 2 stands on: one real YouTube video captured and transcribed, one whole small channel with "Resume downloads", one page saved with the browser extension, one profile captured again; (3) reading and finding: the PDF reader and highlights, Find and acquire; (4) what the latest builds changed: the library's folder gone and back (an external disk unplugged), dates ending in "UTC", backups; (5) quitting and starting again.
- Then **one section "If you have more time"** with at most 16 further checks from the same parts (the less important ones, and those needing two Macs or a network share).
- Leave out a check when a later part says it was superseded or the thing was changed again; when two parts ask the same, keep the newer wording.
- Every step is something a non-programmer can do: name the screen and the button in quotes exactly as the app shows them. No jargon, no file paths except where the owner must look at a file name in the Finder.
- `options`: the four standard answers above, EXCEPT where a more telling choice exists (for example for the Actions page: "Both green", "One or both red", "Still running", "I cannot find them"; for a date label: "It ends with UTC", "It shows a date without UTC", "No label appeared"). At most five options, each under eight words.
- `expect` says exactly what a right result looks like, including the exact sentence where the owner's page gives one.
- No model name anywhere.

## Final message
At most 120 words: the path, how many core and extra checks, how many are marked unconfirmed, and any check you left out on purpose with the reason.
