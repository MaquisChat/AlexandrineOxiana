# Three helpers under full load, and page text at 8 Mi (R1162)

Measured 24 December 2026 UTC at `af85a1f8` with synthetic pages, then checked by a second helper with its own runs. Where the two differ, the check's corrections stand. The raw logs were in a temporary folder and are not kept. Harness: the four `fr928-three-helper-*.txt` files beside this one.

## The check

### Answer

CONFIRMED_WITH_CORRECTIONS. **8 Mi is not safe, and keeping 3 Mi is right. But the shipped 3 Mi code does not fully hold under full load, and the evidence against 4 Mi is weaker than reported.**

I ran 24 measurements of my own, one at a time, with the real helper processes: 23 loads and one page alone.

**What stands**
- **8 Mi fails.** A two-byte page of 8 Mi, alone, again ran out of the 512 MiB heap on both attempts.
- **The ordinary full load holds at 3 Mi on four cores.** My repeat of `guard` stored 10 of 10 captures, all with the same text as alone. Peak charge was 215.5 MiB and peak summed RSS 2,213 MB.
- **The shared budget is sound.** In all 23 loads the charge returned to 0, no helper was left, and no citation was refused or late.

**Corrections**
1. **Shipped 3 Mi also loses captures to the cleaner's 10 s limit in the worst mix.** I ran that mix six times and lost one capture in each of two runs. The report had three clean runs and one that failed for another reason, and called this only a thin margin.
2. **"4 Mi loses captures that 3 Mi stores" is not shown.** At 4 Mi, 2 of my 6 runs lost captures, the same share as at 3 Mi. Adding the report's comparable runs gives 2 of 9 runs (2 captures) at 3 Mi and 4 of 9 runs (10 captures) at 4 Mi. 4 Mi may be worse, but these numbers do not settle it. The report's 3 Mi comparison run made no page text at all, because every page was over the limit.
3. **Every capture lost that way on four cores was the same extreme page:** 5 Mi of nonbreaking spaces that grows to 30 Mi when stored. The report does not say so. No other kind of page timed out in the cleaner on four cores.
4. **On two cores the shipped 3 Mi code can lose less extreme pages too.** With the whole test held to two cores, 2 of 3 runs lost one capture each, both large two-byte pages. Texts were also lost in all three runs.

**My new load, one large page every 4 s with citations, on four cores:**

| Limit and page size | Stored | Texts | Longest cleaning |
|---|---|---|---|
| 3 Mi | 20 of 20 | 20, all as alone | 4.1 s |
| 4 Mi | 20 of 20 | 20, all as alone | 6.1 s |
| 8 Mi | 16 of 20 (4 over the cleaner's attribute limit) | 14; two pages got none and one got a different text | 7.4 s |

So 4 Mi works when pages arrive at a steady pace. The weak point is the cleaner's 10 s limit when many hard pages arrive at once, and that exists today.

### Table

**How to read it.** `s3` is the shipped 3 Mi code, `g8` has the limit raised to 8 Mi, and `c2e` is the older commit c2e27026. The number after `worst`, `ten` or `stream` is the stored size in Mi; plain `worst` and `guard` are 3 Mi. All projects were plain, not encrypted. "Light" runs sample memory every 250 ms instead of 20 ms and skip the comparison with text alone. "Extreme" is the nonbreaking-space page. Citations leave out reference-file exports, which never use a helper. Every load ended with charge 0 and 0 live helpers.

| Run | Captures stored/refused | Lost to cleaner time-out | Slowest cleaning that finished: extreme / other | Texts: article / whole page / none | Same as alone | Citations answered/refused/late | Longest citation | Peak charge MiB | Peak summed RSS MB |
|---|---|---|---|---|---|---|---|---|---|
| s3-worst-a | 19/1 | 1 (extreme) | 9.99 / 8.1 s | 10/0/6 | 16 of 16 | 453/0/0 | 2.3 s | 310.5 | 2535 |
| s3-worst-b | 20/0 | 0 | 8.8 / 9.0 s | 10/0/6 | 16 of 16 | 475/0/0 | 2.7 s | 311.1 | 2615 |
| s3-worst-light1 | 19/1 | 1 (extreme) | 9.8 / 8.7 s | 10/0/6 | not run | 468/0/0 | 2.8 s | 310.5 | 2658 |
| s3-worst-light2 | 20/0 | 0 | 9.9 / 7.9 s | 10/0/6 | not run | 452/0/0 | 2.8 s | 310 | 2545 |
| s3-worst-light3 | 20/0 | 0 | 8.9 / 7.7 s | 10/0/6 | not run | 474/0/0 | 2.6 s | 310.4 | 2697 |
| s3-worst-light4 | 20/0 | 0 | 9.2 / 6.7 s | 10/0/6 | not run | 453/0/0 | 2.5 s | 312.8 | 2555 |
| g8-worst4-a | 16/4 | 0 | 9.5 / 6.6 s | 10/0/2 | 12 of 12 | 268/0/0 | 2.3 s | 308.8 | 3041 |
| g8-worst4-b | 12/8 | 4 (all extreme) | none finished / 6.9 s | 8/2/2 | 10 of 12 | 315/0/0 | 2.9 s | 318.4 | 2963 |
| g8-worst4-light1 | 16/4 | 0 | 9.5 / 6.8 s | 10/0/2 | not run | 280/0/0 | 3.2 s | 303.5 | 2933 |
| g8-worst4-light2 | 15/5 | 1 (extreme) | 9.3 / 6.5 s | 10/0/2 | not run | 266/0/0 | 2.8 s | 318 | 2907 |
| g8-worst4-light3 | 16/4 | 0 | 9.3 / 6.3 s | 10/0/2 | not run | 260/0/0 | 2.9 s | 310.1 | 2976 |
| g8-worst4-light4 | 16/4 | 0 | 9.5 / 5.7 s | 10/0/2 | not run | 265/0/0 | 2.6 s | 317 | 2982 |
| g8-ten8 | 8/2 | 0 | n/a / 8.0 s | 5/3/0 | 7 of 8 | 260/0/0 | 1.8 s | 248.8 | 2342 |
| s3-guard | 10/0 | 0 | n/a / 5.3 s | 8/2/0 | 10 of 10 | 227/0/0 | 1.6 s | 215.5 | 2213 |
| s3-stream3 (new load) | 20/0 | 0 | n/a / 4.1 s | 16/4/0 | 20 of 20 | 469/0/0 | 1.6 s | 154.9 | 1978 |
| g8-stream4 (new load) | 20/0 | 0 | n/a / 6.1 s | 16/4/0 | 20 of 20 | 535/0/0 | 1.7 s | 190.9 | 2325 |
| g8-stream8 (new load) | 16/4 | 0 | n/a / 7.4 s | 11/3/2 | 13 of 16 | 496/0/0 | 1.5 s | 210.9 | 2444 |
| s3-2core-guard | 9/1 | 1 (two-byte) | n/a / 9.9 s | 5/2/2 | 6 of 9 | 280/0/0 | 4.1 s | 215.4 | 2064 |
| s3-2core-guard-light | 10/0 | 0 | n/a / 9.4 s | 7/2/1 | not run | 281/0/0 | 3.0 s | 215.4 | 2093 |
| s3-2core-stream3 (new load) | 19/1 | 1 (two-byte) | n/a / 9.9 s | 9/4/6 | 11 of 19 | 570/0/0 | 5.3 s | 213.4 | 2275 |
| c2e-worst-light1 | 20/0 | 0 | 9.1 / 7.9 s | 10/0/6 | not run | 468/0/0 | 2.5 s | 307.3 | 2617 |
| c2e-worst-light2 | 20/0 | 0 | 8.8 / 6.4 s | 10/0/6 | not run | 479/0/0 | 2.4 s | 300.9 | 2621 |
| c2e-2core-guard-light | 10/0 | 0 | n/a / 8.8 s | 7/1/2 | not run | 282/0/0 | 2.6 s | 213.7 | 1931 |

**One page alone at 8 Mi, two-byte text:** no text. Both attempts ended by memory, after 4.1 s and 4.2 s, with the helper at 649 and 634 MB.

The 5.3 s citation includes waiting and preparation; it was answered, not timed out. The other refusals in `g8-worst4` (4 per run), `g8-ten8` (2) and `g8-stream8` (4) are the cleaner's own element and attribute limits.

**Numbers in the report I correct**

| Report says | Corrected |
|---|---|
| 60,000-element first attempt took up to 12.6 s (shipped) and 13.6 s (raised) of 15 s | These leave out process start and loading, which the 15 s also covers. With them: 13.2 s and 14.4 s in the same logs, and 14.1 s in my shipped `guard` repeat |
| 4,549 citations and exports answered | 4,327 used the citation helper; 222 were reference-file exports that never touch it |
| Texts written, 10 of 10 in `guard` | 8 articles and 2 whole-page fallbacks. The 60-deep pages miss the first attempt alone too |
| Peak charge for ten 8 Mi pages, plain: 231 MiB | 248.8 MiB in my run, about the report's encrypted figure |
| Worst mix at 8 Mi lost no captures to time-outs | True, but not comparable with 4 and 5 Mi: above 5 Mi the harness swaps the two hardest page types for easier ones |

### Failures

**Shipped 3 Mi, four cores**
- Two captures lost in six worst-mix runs, one each in `s3-worst-a` and `s3-worst-light1`. The first reported `HtmlSnapshotRefusedError: The page's HTML could not be processed in time, so only its screenshot was kept.` The second was a pasted page, which reports the same time-out as `NoPagePartsError`. The cleaner was ended at 10.0 s both times.
- Both were the extreme nonbreaking-space page. Others of that kind finished at up to 9.99 s, so whether one is lost is close to chance.
- The slowest other page took 9.0 s in that mix.

**Shipped 3 Mi, two cores**
- **Two captures lost,** one in `guard` and one in the steady load. Both were large two-byte pages.
- **Texts lost.** Two stored pages in `guard` and six in the steady load got no text. In `guard` both get text alone. In the steady load at least five do; my extract of that log was cut before the sixth. One page there found the ten-job limit full.
- **The light repeat of `guard` lost no capture,** but cleaning reached 9.4 s and one page got no text. The dense sampling (about 0.15 of a core) may have tipped the other runs.

**Older commit c2e27026**
- No capture lost in two worst-mix runs (up to 9.1 s) or one two-core run (8.8 s). With the report's run that is 0 of 3 worst-mix runs, against 2 of 9 on the shipped code. That is too few to call it a regression, but it is worth checking.

**Limit raised to 8 Mi**
- **Worst mix at 4 Mi:** five captures lost in two of six runs (4 and 1), all extreme pages. The other four runs lost none.
- **Ten pages of 8 Mi:** one page got a different text from the one it gets alone, because its first attempt ran out of time.
- **Steady load at 8 Mi:** two 60-deep pages got no text though each gets one alone, and one page got a different text.

**Ways I looked for the harness to mislead**
- **Stand-ins:** none. The wrappers only record, and helpers are recognised by their real command line.
- **Overlap:** real. Cleaner, page-text and citation processes were all alive at the peaks.
- **Memory left out:** none found. The sampler walks all descendants.
- **Refusals swallowed:** none, but a refused capture does not fail the test, so a green result proves nothing by itself.
- **Fallback counted as made:** yes, in the "texts written" column, as corrected in the table notes.
- **Sampler cost:** 0.13 to 0.19 of a core. The light runs still lost captures at 3 and 4 Mi, so it is not the cause on four cores.

### At 8 Mi

**Not safe, confirmed.**

- **Two-byte text at 8 Mi, alone:** no text; both attempts ended by memory (rerun).
- **60-deep pages at 8 Mi:** the report's log shows no text alone. In the loads these pages reach 8 Mi with many nonbreaking spaces and are lighter, so they pass alone. Even so, two got no text in my steady load.
- **Ten pages of 8 Mi, repeated:** 8 stored, all with text, 3 of them by the whole-page fallback and 1 different from alone. Peak charge was 248.8 MiB and summed RSS 2,342 MB.
- **Even at a steady pace** (one page every 4 s), 3 of 16 stored pages got no text or a different one.
- **No citation was refused or late** in my raised runs.

**Is the limit still enforced elsewhere?** The trial changed the three constants that matter for a capture, and texts of 8 Mi pages were really made, so the trial was valid.

The report's list of places misses one. The later "make text" press (`readPage` in `packages/library/src/capture/page-text-backfill.ts`) refuses any stored page above 15 MiB in bytes. By arithmetic, a page of three-byte characters passes that at about 5 Mi units, well below 8 Mi. Few captures could reach it, because pages are limited to 5 Mi units before cleaning. I read this and did not run it.

**The report's 8 Mi worst mix is milder than its 4 and 5 Mi ones,** so "none lost at 8 Mi" says nothing about 8 Mi being gentler.

### Recommendation

**Keep 3,145,728 and do not go to 8,388,608.** I agree with the report on both.

I would change the order of what follows:
1. **Treat the cleaner's 10 s limit as an open problem in the shipped code,** not as a condition for raising the text limit. It loses captures today: rarely on four cores with extreme pages, and with large two-byte pages on two cores. The report's two ideas (start no new page text while pages wait for cleaning, or allow more than 10 s) are reasonable; neither has been tested.
2. **Check whether it got worse since c2e27026.** Several two-core and worst-mix runs on both commits would answer that; I have too few.
3. **Then decide on 4 Mi.** It is not ruled out: ten pages at once passed in the report's runs, and 20 paced pages passed in mine. After the cleaner change, repeat the worst mix at 3 and 4 Mi at least ten times each, on four and two cores.
4. **Above 4 Mi, lengthen the text time-outs too,** as the report says.

If the limit is ever raised, also review the 15 MiB check in the later "make text" press.

### Limits

- **One Linux machine with four cores.** Nothing here speaks for macOS, Windows or the packaged app.
- **The two-core runs are an imitation.** I held the whole test, including the test runner and the sampler, to two of the four cores. A real two-core computer may differ. All checks also run at reduced priority, though nothing else was testing.
- **Few repeats.** Six worst-mix runs per limit cannot fix a rate, and four of each six used lighter sampling. The pooled 2 of 9 and 4 of 9 mix my runs with the report's, whose garbage collection and sampling differed in part.
- **I ran only plain projects.** I did not repeat the encrypted, stop, lock, close, `huge`, `rounds`, pair, 5 Mi or 6 Mi runs, nor the longer time-outs or larger heaps. For those I read the harness and some of the logs. The captures ended by a close took about 9 s in the report's log, as it says.
- **The table of pages alone:** I reran only two-byte text at 8 Mi. I also read the logs for two-byte, nested and news pages, and they match the report.
- **Sampled values are sampled.** RSS was read every 20 ms (250 ms in light runs), with gaps up to 392 ms on two cores. Charge is exact.
- **Text beyond 1,000,000 units is cut** by the product, so "same as alone" cannot see differences after that point.
- **No HTTP layer.** As in the report, captures called the library directly inside the test process.
- **All pages are synthetic and large.** The steady load sent 5 Mi pages, so it is still heavier than ordinary use.

## The measurement

### Answer

**Does the shipped 3 Mi configuration hold under full load of all three helpers? Yes, on this Linux machine.** I ran 12 load runs and 5 stop/lock/close runs on af85a1f8 with the real cleaner, page text and citation processes.
- **Captures:** 206 submitted, 202 stored. The 4 refusals came from the pages themselves, not from load (see failures).
- **Citations and exports:** 4,549 answered, 1 refused, none over the five-second deadline. The longest took 2.8 s.
- **Shared charge:** it peaked at 322.5 of 384 MiB and always returned to 0, with 0 live helpers afterwards. The service never ran out of memory.
- **Page text:** it matched a run of the same page alone in every pair compared but one. That page arrived when ten texts were already in work or waiting, so it got none, as designed (R847).
- **Memory:** summed RSS of parent and helpers peaked at 2.72 GB sampled, against about 2.2 GB for ten near-limit pages. Four rounds back to back showed no creep.

**Thin margins at 3 Mi:**
- The cleaner took up to 9.8 s of its 10 s in the worst mix.
- A 60,000-element page took up to 13.6 s of the 15 s allowed for the first text attempt. That 13.6 s is from the same load with the limit raised to 8 Mi; on the shipped code the most was 12.6 s.

**Is 8 Mi safe? No, and I do not think it is worth it.** With today's limits, 8 Mi units of plain two-byte text run out of the 512 MiB heap on both attempts, and 60-deep nesting runs out of time on both. Raising the limit also gives the machine more page-text work, and in the worst mix that pushed other captures past the cleaner's time limit.

**Largest limit that looks usable: about 4 Mi, but not without a change to the cleaner.** Ten pages of 4 Mi with citations gave 10 of 10 texts identical to alone, plain and encrypted. In the worst mix at 4 Mi, 2 of 3 runs lost captures to cleaner time-outs: 5 captures in all. The same captures were all stored with the limit at 3 Mi (one run).

### Table

**How to read it.** `guard` is load (b), `worst` is (c), `rounds` is (d). `g8-` means the limit was raised to 8 Mi on the disposable copy; `g3-` and names without a prefix are the shipped 3 Mi code; `c2e27026-` and `57743466-` are the older commits. `gc-` means garbage was collected before the load. The number in a name is the stored size in Mi units. Every run ended with charge 0 and 0 live helpers. Citation work covers small citations, 150-source bibliography exports, 5,000-item bibliographies and reference-file exports; the "longest citation" column leaves out the reference-file exports. Charge is exact. Heap, external and RSS are sampled. "Same as alone" counts a page with no text both times as the same.

| Run (log name) | Captures stored/refused | Texts written/none (over limit) | Same as alone | Citation work answered/refused/late | Longest citation | Longest text wait | Peak charge MiB | Parent heap/external MiB, parent RSS MB at peak sum | Peak summed RSS MB | Text processes ended by memory |
|---|---|---|---|---|---|---|---|---|---|---|
| typical-plain | 3/0 | 3/0 (0) | 3 of 3 | 29/0/0 | 1.2 s | 3.1 s | 112.9 | 107/30.3, 224 | 951 | 0 |
| typical-encrypted | 3/0 | 3/0 (0) | 3 of 3 | 31/0/0 | 1.2 s | 3.4 s | 119.8 | 102.6/46.5, 242 | 975 | 0 |
| guard-plain | 10/0 | 10/0 (0) | 10 of 10 | 257/0/0 | 1.9 s | 38.4 s | 215 | 260/101.1, 454 | 2175 | 0 |
| guard-encrypted | 10/0 | 10/0 (0) | 10 of 10 | 215/0/0 | 1.9 s | 34.0 s | 215.1 | 239.1/123.2, 497 | 2047 | 0 |
| worst-plain-widegrow | 16/4 | 9/7 (0) | 15 of 16 | 445/0/0 | 2.0 s | 64.6 s | 310.4 | 325.1/113.4, 455 | 2492 | 3 |
| worst-plain | 20/0 | 10/10 (4) | 16 of 16 | 418/0/0 | 2.3 s | 53.1 s | 322.5 | 319.4/162.9, 458 | 2671 | 3 |
| worst-encrypted | 20/0 | 10/10 (4) | 16 of 16 | 436/0/0 | 2.5 s | 63.6 s | 310.5 | 324.6/200.3, 509 | 2622 | 3 |
| gc-g3-worst-3-plain | 20/0 | 10/10 (4) | 16 of 16 | 482/0/0 | 2.6 s | 66.5 s | 311 | 321.7/157.9, 461 | 2558 | 2 |
| huge-plain | 10/0 | 10/0 (0) | 10 of 10 | 216/1/0 | 2.5 s | 37.2 s | 302.2 | 392.9/99.4, 594 | 2719 | 0 |
| huge-encrypted | 10/0 | 10/0 (0) | 10 of 10 | 212/0/0 | 2.8 s | 35.2 s | 302.2 | 393.9/107.3, 586 | 2686 | 0 |
| rounds-plain | 40/0 | 40/0 (0) | 10 of 10 (round 1 only) | 921/0/0 | 2.0 s | 37.9 s | 215.4 | external 97.6; RSS after each round 555/559/562/562 | 2101/2236/2257/2297 by round | 0 |
| rounds-encrypted | 40/0 | 40/0 (0) | 10 of 10 (round 1 only) | 887/0/0 | 1.6 s | 36.6 s | 215.4 | external 123.4; RSS after each round 592/545/591/579 | 2254/2296/2170/2364 by round | 0 |
| c2e27026-worst-plain | 20/0 | 10/10 (4) | 16 of 16 | 475/0/0 | 2.3 s | 66.9 s | 301.3 | 319.5/192.7, 1239 | 2642 | not visible |
| c2e27026-huge-plain | 10/0 | 10/0 (0) | 10 of 10 | 211/0/0 | 2.7 s | 35.8 s | 300.6 | 392.5/104.8, 1002 | 2340 | not visible |
| 57743466-huge-plain | 10/0 | 10/0 (0) | 10 of 10 | 203/2/0 | 2.3 s | 34.3 s | 100.6 | 427.5/40.2, 1704 | 2388 | not visible |
| gc-g3-worst-4-plain | 16/4 | 0/16 (16) | n/a | 166/0/0 | 1.8 s | none | 252.8 | 324.5/85, 646 | 2021 | 0 |
| gc-g3-worst-5-plain | 16/4 | 0/16 (16) | n/a | 175/0/0 | 1.8 s | none | 253.3 | 324.9/106.9, 726 | 2078 | 0 |
| gc-g3-worst-5-encrypted | 16/4 | 0/16 (16) | n/a | 173/0/0 | 2.0 s | none | 242.8 | 324.9/111.7, 688 | 2200 | 0 |
| gc-g3-worst-8-plain | 16/4 | 0/16 (16) | n/a | 186/0/0 | 1.9 s | none | 252.9 | 327.4/100, 407 | 1927 | 0 |
| g8-ten-3-plain | 10/0 | 10/0 (0) | 10 of 10 | 244/0/0 | 1.7 s | 37.4 s | 215.4 | 280.4/92.8, 544 | 2181 | 0 |
| g8-ten-4-plain | 10/0 | 10/0 (0) | 10 of 10 | 266/0/0 | 1.6 s | 43.7 s | 219 | 271.1/108, 622 | 2275 | 0 |
| gc-g8-ten-4-encrypted | 10/0 | 10/0 (0) | 10 of 10 | 267/0/0 | 2.0 s | 41.5 s | 219 | 244.5/141.1, 611 | 2271 | 0 |
| g8-ten-5-plain | 10/0 | 10/0 (0) | 9 of 10 | 311/0/0 | 1.6 s | 45.7 s | 223.4 | 295.5/142.4, 595 | 2329 | 0 |
| g8-ten-5-encrypted | 10/0 | 9/1 (0) | 9 of 10 | 316/0/0 | 1.8 s | 48.9 s | 223.4 | 383.3/144.5, 697 | 2472 | 0 |
| g8-ten-6-plain | 8/2 | 8/0 (0) | 7 of 8 | 255/0/0 | 2.4 s | 36.9 s | 226.9 | 285.8/127.6, 698 | 2466 | 0 |
| g8-ten-8-plain | 8/2 | 8/0 (0) | 8 of 8 | 277/0/0 | 1.9 s | 40.7 s | 231.4 | 238/160.1, 397 | 2252 | 0 |
| g8-ten-8-encrypted | 8/2 | 8/0 (0) | 7 of 8 | 269/0/0 | 2.3 s | 40.7 s | 249.5 | 294.3/176.9, 425 | 2324 | 0 |
| gc-g8-worst-4-plain | 14/6 | 10/4 (2) | 10 of 12 | 298/0/0 | 2.8 s | 40.8 s | 318.1 | 328.3/134.6, 676 | 3002 | 1 |
| gc-g8-worst-4-plain-again | 13/7 | 10/3 (1) | 11 of 12 | 304/0/0 | 2.9 s | 40.5 s | 311 | 319.4/127.8, 675 | 3071 | 0 |
| gc-g8-worst-4-encrypted | 16/4 | 10/6 (4) | 12 of 12 | 270/0/0 | 2.8 s | 38.8 s | 310.1 | 326.5/205.7, 718 | 3138 | 1 |
| g8-worst-5-plain | 16/4 | 10/6 (4) | 10 of 12 | 341/2/0 | 3.1 s | 46.7 s | 331.1 | 420.8/159.5, 680 | 3002 | 2 |
| gc-g8-worst-5-plain | 16/4 | 10/6 (4) | 10 of 12 | 339/0/0 | 2.7 s | 41.5 s | 332 | 318.9/172.4, 758 | 3093 | 2 |
| gc-g8-worst-5-encrypted | 16/4 | 10/6 (4) | 10 of 12 | 312/0/0 | 2.2 s | 40.4 s | 322.4 | 325.6/198.5, 714 | 3220 | 3 |
| gc-g8-worst-8-plain | 16/4 | 11/5 (4) | 11 of 12 | 388/0/0 | 2.4 s | 50.6 s | 359.8 | 326.1/181.5, 461 | 2855 | 0 |
| g8-huge-5-plain | 10/0 | 10/0 (0) | 9 of 10 | 305/1/0 | 3.4 s | 51.7 s | 310.2 | 419.8/139.6, 718 | 2661 | 0 |
| g8-huge-8-plain | 8/2 | 7/1 (0) | 6 of 8 | 250/0/0 | 3.4 s | 40.5 s | 330.1 | 363.5/163.9, 504 | 2828 | 0 |

**Ended in the middle of full load (shipped 3 Mi).** At that moment two cleaners and two page-text processes were running, two citation helpers were live, six captures were queued, and the charge was about 202 MiB.

| Run | Captures finished settling | Cleaner and text processes gone | Stored / ended | Page texts | After |
|---|---|---|---|---|---|
| end-stop-plain | 1.9 s | 8.0 s | 2 / 8 | both running texts of stored captures completed | charge 0, live 0, audit ok, nothing left in .tmp, new capture works |
| end-stop-encrypted | 2.4 s | 10.1 s | 2 / 8 | both completed | same |
| end-lock (encrypted) | 1.3 s | 1.3 s | 2 / 8 | both ended, none stored | same, after unlocking |
| end-close-plain | 8.9 s | 8.9 s | 2 / 8 | both ended | charge 0, live 0 |
| end-close-encrypted | 9.2 s | 9.2 s | 2 / 8 | both ended | charge 0, live 0 |

The lock and close calls themselves returned in 10 to 11 ms. The slow settling on close is an effect of the harness (see limits).

**Page text alone, limit raised to 8 Mi, 512 MiB heap, 15 s + 10 s.** 1st = article attempt with its time; 2nd = whole-page attempt; then the largest helper RSS in MB.

| Shape | 3 Mi | 4 Mi | 5 Mi | 6 Mi | 7 Mi | 8 Mi |
|---|---|---|---|---|---|---|
| paragraphs | 1st 1.8 s, 223 | 1st 2.3 s, 276 | 1st 2.6 s, 299 | 1st 3.1 s, 326 | 1st 3.7 s, 374 | 1st 4.0 s, 376 |
| elements (60,000) | 1st 6.8 s, 440 | 1st 7.0 s, 493 | 1st 7.5 s, 509 | 1st 8.4 s, 509 | 1st 8.3 s, 501 | 1st 8.1 s, 535 |
| nested (60 deep) | 2nd 3.9 s, 423 | 2nd 5.6 s, 506 | 2nd 6.4 s, 590 | 2nd 7.6 s, 608 | NONE, time, 613 | NONE, time, 638 |
| wide two-byte | 1st 2.6 s, 379 | 1st 3.5 s, 465 | 1st 4.3 s, 541 | 1st 5.3 s, 595 | 1st 6.1 s, 622 | NONE, memory twice, 640 |
| news-like | 1st 4.6 s, 371 | 1st 6.6 s, 392 | 1st 8.8 s, 501 | 1st 12.3 s, 538* | 1st 14.2 s, 588* | 2nd 4.1 s, 605* |
| dense (160,000 elements) | NONE, memory, 614 | NONE, memory, 621 | NONE, memory, 614 | NONE, memory, 620 | NONE, memory, 630 | NONE, memory, 635 |
| deep (500 deep) | NONE, time, 354 | NONE, time, 361* | NONE, time, 358* | NONE, time, 370* | NONE, time, 392* | NONE, time, 406* |

*The cleaner refuses these pages (too many attributes or elements), so such a page is never stored. The text was measured on the uncleaned page.

**Two together** (3, 4, 6 and 8 Mi, all seven shapes, 28 runs): the same outcome as alone in every case. News at 6 Mi took 12.0 and 12.8 s, elements at 8 Mi took 10.2 s, and summed RSS reached 1677 MB.

**8 Mi with other limits, alone unless stated:**

| Limits | Page | Result |
|---|---|---|
| 768 MiB heap, 30 s + 20 s | nested 7 and 8 | 2nd attempt, 9.5 s and 10.2 s; helper 781 and 855 MB |
| 768 MiB heap, 30 s + 20 s | wide 8 | 1st, 6.8 s, 786 MB |
| 768 MiB heap, 30 s + 20 s | news 8 | 1st, 19.3 s, 642 MB |
| 768 MiB heap, 30 s + 20 s | dense 5 | 1st, 22.8 s, 868 MB |
| 768 MiB heap, 15 s + 10 s | two of wide 8 together | 1st, 8.2 s and 7.9 s, 783 MB |
| 1024 MiB heap, 15 s + 10 s | wide 8 | 1st, 7.5 s, 787 MB |
| 1024 MiB heap, 15 s + 10 s | dense 8 | 2nd, 6.8 s, 820 MB |

### Failures

**At the shipped 3 Mi**
- **4 captures refused, in `worst-plain-widegrow` only.** Two gave `HtmlSnapshotRefusedError: The page's HTML could not be processed, so only its screenshot was kept.` The two pasted ones gave `NoPagePartsError`. These were my 5 Mi nonbreaking-space pages with one two-byte character in the title; the cleaner reported `failed` after about 1.6 s. From reading the code, the likely cause is its 48 MiB output limit counted at two bytes a unit. The same pages with a Latin-only title were all stored in the later runs. I did not check these pages alone or on an older commit.
- **1 citation refused, in `huge-plain`.** It was a 5,000-item bibliography with about 50 MiB of input, needing 98 MiB more when the charge was 194 MiB and V8 had 225.5 MiB free. It failed the 128 MiB heap-headroom check, not the 384 MiB allowance. In one run each, 57743466 refused one such citation plus one small one for the same reason, and c2e27026 refused none. So I found nothing that clearly worked before and is refused now, but one run each cannot settle a rate.
- **Pages with no text because of the page itself.** 160,000 elements ends by memory or time, and 500 deep ends by time. They get none alone either, and the same pages got none on c2e27026.
- **1 page with no text because of load** (`worst-plain-widegrow`, page 18): the ten-job limit was full.

**With the limit raised to 8 Mi**
- **Captures lost to cleaner time-outs** (`...could not be processed in time...`): 2 in `gc-g8-worst-4-plain` and 3 in its repeat. The cause is processor contention from the extra page text: cleaning those pages took 6 to 7 s with the limit at 3 Mi and hit 10 s with it raised. None were lost in the encrypted 4 Mi run, or at 5 or 8 Mi, but cleaning took up to 10.0 s there.
- **Text changed or lost only under load.** From 5 Mi up in the ten-page load, and from 4 Mi in the worst mix, some pages missed the 15 s first attempt and got the whole-page text instead of the article. One nested page got no text in each of `g8-ten-5-encrypted`, `g8-huge-8-plain` and `gc-g8-worst-8-plain`, though each gets text alone.
- **3 citations refused for heap headroom:** 2 in `g8-worst-5-plain` (one of them small) and 1 in `g8-huge-5-plain`. The two reruns of `worst` at 5 Mi with garbage collected first refused none, so leftover garbage from building the test pages probably contributed.
- **Other refused captures** (2 per ten pages at 6 and 8 Mi, 4 per worst-mix run) are the cleaner's own element and attribute limits. The same ones are refused with the limit at 3 Mi.

One command failed because of my harness, not the product: the first `g8-worst-8-plain` asked for an input above the browser limit. I corrected it and reran it as `gc-g8-worst-8-plain`.

### At 8 Mi

**8 Mi is not safe with today's limits.**

**Where it stops working (alone, 512 MiB heap, 15 s + 10 s)**
- **Wide two-byte text:** works to 7 Mi, but only just, with the helper at 622 MB. At 8 Mi both attempts end by memory.
- **60-deep nesting:** needs the second attempt at every size, 3 Mi included. It works to 6 Mi; at 7 and 8 Mi both attempts run out of time.
- **News-like pages:** the first attempt takes 12.3 s at 6 Mi and 14.2 s at 7 Mi, and misses 15 s at 8 Mi. The cleaner already refuses my 6 to 8 Mi versions for too many attributes, so they would not be stored.
- **Plain paragraphs and 60,000 elements:** fine at 8 Mi alone (4.0 s and 8.1 s).
- **160,000 elements and 500 deep:** no text at any size, 3 Mi included.

**Ten in full load at 8 Mi:** 8 of 10 stored (the other two are the news pages), all 8 with text plain and encrypted. Three pages in each run needed the second attempt. In the encrypted run one of those differs from its text alone. The two-byte pages passed here because reaching 8 Mi from a 5 Mi input took many nonbreaking spaces, so they held less two-byte text than the page that fails alone.

**Does load (b) now refuse what worked at 3 Mi?** No. Peak charge rose only from 215 to 231 MiB plain (249.5 encrypted), with no citation refused or late. The harm is in the worst mix: charge reaches 359.8 of 384 MiB, summed RSS reaches about 3.2 GB (5 Mi run), and slow-to-clean captures time out.

**Every place that states or depends on the limit (from reading)**
- **Must change:** `PAGE_TEXT_MAX_HTML_CHARS` in capture/page-text.ts, and `STRIP_STRING_LIMIT` and `PAGE_INPUT_UNITS` in helper-frames.mjs. The trial changed only these three.
- **Follow by themselves:** the frame check, the page queue's length check and its charge of two bytes a unit. The cleaner's reservation stays at 50 MiB, because its 48 MiB reply still exceeds the 32 MiB an 8 Mi string needs.
- **Need no change:** the 32 MiB capture request limit.
- **Would need their stated sizes updated:** helper-frames.test.ts, page-text.test.ts, browser-capture-text.test.ts and capture-bounded.test.ts.
- **Do not grow with the limit:** the 15 s and 10 s text time-outs, the cleaner's 10 s and the 512 MiB heaps.

**Little to gain above 5 Mi.** Browser and extension captures are limited to 5 Mi units before cleaning, so a stored page exceeds that only when characters grow in storage, such as a nonbreaking space becoming six.

### Recommendation

**Keep 3,145,728 for now. Do not go to 8,388,608.**

If more pages should get text, aim for about 4 Mi, and no higher than 5 Mi (the browser's own input limit). Fix the contention first:
1. **Protect captures from page text.** For example, start no new page text while a page is being cleaned or waiting to be, or give the cleaner more than 10 s. Neither was tested. Without this, 4 Mi lost captures in 2 of 3 worst-mix runs.
2. **For 5 Mi, also lengthen the 15 s and 10 s text time-outs.** Otherwise text under load differs from the text the same page gets alone.
3. **Then repeat the `worst` and `ten` loads several times,** including on a slower two-core machine and a Mac.

8 Mi would also need roughly a 768 MiB page-text heap and 30 s + 20 s. With those, the nested, two-byte and news shapes gave text alone, but each helper grew to 640 to 870 MB. I did not test those settings in full load.

**Worth knowing even at 3 Mi:** the cleaner's 10 s is nearly used up in the worst mix (9.8 s), so a slower computer may already refuse such captures. That was close before too: c2e27026 reached 8.3 s in the same mix.

### Limits

- **One machine:** Linux, 4 cores, 16 GB. Nothing here speaks for macOS, Windows, a slower computer or the packaged app.
- **Mostly one run per case,** so rare refusals cannot be turned into rates. The cleaner time-outs at 4 Mi appeared in both plain runs and not in the encrypted one.
- **The parent is the test process, not the real service.** It has the same 512 MiB setting, but the test runner's own memory is included. Captures and citations called the library directly from JSON bodies, without HTTP.
- **Sampling:** heap and external every 10 ms while the parent's thread was free; RSS every 20 ms from outside, with gaps up to 223 ms under load. Summed RSS counts shared pages once per process; the proportional (PSS) sum was roughly 200 to 370 MB lower in the full loads. Helper peaks are the kernel's own high-water marks as last read.
- **`rounds` heap:** I printed only the heap after each round (73 to 95 MiB, no trend), not the peak within it. Rounds 2 to 4 all got text, but only round 1 was compared with a run alone.
- **Harness changed between runs:** later runs collect garbage before the load (`gc-`), and the first worst-mix run used a different page title.
- **Page text on the older commits** runs in threads inside the parent, so its attempts and its memory ends are not visible there. I compared only the `worst` (c2e27026) and `huge` (both) loads.
- **Close runs:** pasted captures took about 9 s to settle because my harness does not pass on the service's close signal. From reading, the service ends its pasted captures at a close; I did not run that.
- **`huge` and the two hostile shapes are deliberate extremes.** All pages are synthetic, and every text reached or came near the 1,000,000-unit cap, so differences beyond the cap would not show.
- **Not covered:** social post text, the later "make text" press, screenshots and PDFs in captures, whole-project exports, and page text above 512 MiB heap in full load.
