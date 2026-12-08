# Round 28: what is built next (coordinator's ruling, 8 December 2026)

Source: the read-only workflow `scope-round-28` (run `wf_03626f0d-099`): three readers mapped every listed,
unbuilt entry from FR-816 on (76 points), each checked against the code of build 27 (`r27-join` 4a42077); a
critic refuted six of their findings, named three missed entries (FR-816, FR-839, FR-845: all wait for the
owner) and ordered the 23 points that can be built without an answer from the owner. The whole map is
`scope-round-28.json` beside this paper.

The rule that sorts them (the owner's, Ruling R825): the FULL process for anything that can lose or damage
data, expose a participant or a locked project, or touches encryption, keys, the lock, the audit log or the
policy engine's decisions; the LIGHTER process for the rest. No word a person sees is built before the owner
has read it.

## A. Built in round 28, FULL process (design first; then build, a fresh attack, a fresh fixer, a second look)

| Branch | Items | Why now |
|---|---|---|
| `fr-825-transcript-memory` | FR-825 point 4 | In an ENCRYPTED project the transcript lies as a plain file in the job's work folder for the whole job, at every transcription. The most harm of anything buildable. Does not wait for decision 38 (that is about the input copy). |
| `fr-833-index-log` | FR-833: the index's log is cut short, not overwritten, at a destruction's checkpoint AND at a rebuild pass's final checkpoint; a checkpoint owed while another reader holds the log is retried only at the next destruction, close or open; no guard against a hand-made hard link named like a kept-aside index copy; the index test gaps | The words of a destroyed text can stay in freed blocks of the search index's log (plain projects), at every destruction with derived files. Needs a design: zeroing an open log can damage the index. |
| `fr-837-overwrite-retry` | FR-837 (R892): a working folder's overwrite that fails after a destruction's change is swallowed; with the tests FR-834 S13 and S14 and the three test gaps of FR-832 | A plain working copy of a destroyed file can wait, readable, for the next sweep while the certificate says destroyed. |
| `fr-831-856-bulk` | FR-831, the lock half only (the dry scan's work folder is removed inside the lock and its place held, as FR-825 did for the real run's folder); FR-856 (a merge refused at the recheck ends the group's store) | FR-831: a plain unpacked entry can land after a lock. FR-856 is FULL by the critic's finding: its catch must let a lock, a full disk, a pending recovery, a closing cut and a source folder that does not answer pass through, and it feeds the policy-denial counts. |

Designs: two independent designers and a judge for the first two; one designer and an attacking judge for the
last two (their mends are named by the list entries).

## B. Built in round 28, LIGHTER process (tests first, one review that breaks the mend on purpose)

| Branch | Items | Bound |
|---|---|---|
| `r28-jobs-line` | FR-852 points 2 and 5, FR-847 point 4: the Library screen reads the RUNNING TRANSCRIPTIONS of each project from the service when it opens, after a lock and when its event stream reconnects | Transcriptions only. The labels for text recognition and viewing copies have never been shown and wait for the owner (FR-844 point 2). No new words. |
| `r28-transcript-start` | FR-862: "Re-transcribe" cannot be pressed before the first answer on the installed tools has come or failed; the red line about a model that is not installed goes when the list moves to an installed model | No new words. Ruling R908's start rule stays: "medium" when it is not known which models are installed (the read FAILED). |
| `r28-small-engine` | FR-838 point 1 (a text-recognition or viewing-copy job whose file was destroyed ends quietly at the next start; also a record that names its file only by path) and point 3; FR-836 (lone surrogates in a saved page); FR-832 (a failed text recognition of a file an earlier build destroyed leaves the failures list); FR-835 (a search during the index swap answers as during a rebuild) | Existing words only. |
| `r28-small-screens` | FR-847 point 1 (the Import's refusal says the rules sentence once) and point 3 (the extension's refusal names the service's reason, as its other path already does) | Existing sentences only, each shown once. The next rehearsal re-reads card T1 step 2 and card T5's "known small fault". |

## C. Not in this round, though buildable

- FR-852 point 6 / FR-847 point 7 (the empty band): the cause is not known; it needs a look in the running app
  first. Next rehearsal.
- FR-830 point 1 (a private address behind an IPv6-only network's own prefix): rare on a researcher's Mac; the
  proxy half lies on a held branch. With the address proxy's own stage.
- FR-828 point 4 (each transcription in its own process, so that a lock ends it at once): LARGE. Not started
  without the owner's word.
- FR-828 R866 and R872: harmless leftovers; low value.
- FR-846 (the destroyed file still listed under "Files"): two ways to mend it (leave it out: no words; show it
  as destroyed: a new word). The better one needs the owner. Goes to the owner as a short question.

## D. Waits (33 points): for the owner, a Mac, Windows, or a branch not yet in a build

For the owner's decision or words: FR-816, FR-819, FR-826 and FR-825 point 3 (decision 38), FR-827, FR-828
points 2 and 3, FR-838 point 2, FR-839 (decision 39), FR-840, FR-841, FR-842 (decision 40), FR-844, FR-845
(decision 41), FR-846, FR-847 points 5, 6 and 8, FR-852 points 3 and 4, FR-854, FR-855 (reopens Ruling R896
point 3), FR-859, FR-860. For the owner's hands: FR-861 (card T5 with a real page), FR-857 and FR-822 (a Mac).
For Windows: FR-833's Windows half, FR-825's R919 point. For code not in a build: FR-817, FR-818, FR-820
(the held stage-1 branch), FR-830 points 2 and 3 and its R865 and R872 points (the held proxy branch), FR-834's
link path, FR-850 (no adapter can make such an item). FR-858: Node has no call for it. FR-823: each cause must
be shown first; the investigation can start when the machine is free. FR-828 point 1 and its R882 point need a
ruling of mine on the lock's rule (nothing left in the clear when the lock answers) before a design.

## Order of work and load

Designs (read-only) and the four lighter builds run now, side by side with the publishing of build 27's cards.
At most three agents run tests at once. The workflows stop after the designs and after the reviews: I rule
before any build of a FULL item and before any fix. Build 28 is requested only after the whole verification
has passed on the joined tree with nothing else running, and the hands-on cards are rehearsed on it.
