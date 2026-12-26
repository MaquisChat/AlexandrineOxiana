/**
 * The date limits and the maximum for lists without exact dates (FR-1006): `span` and `limitEntries` alone, with the clock given.
 * How the runs use them: fr1006-dates.test.ts; the real tool: real-downloader.test.ts.
 */
import { describe, expect, it } from "vitest";
import { limitEntries, span, type ListedEntry, type PostDates } from "./profile-capture.js";

const DAY = 86_400;
const at = (s: string) => Date.parse(s) / 1000;
const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

type Unit = "day" | "week" | "month" | "year";
/** YouTube's words for an age in days: months of 30 days and years of 365, or their mean lengths. */
function words(age: number, mean: boolean): [number, Unit] {
  const [month, year] = mean ? [30.44, 365.25] : [30, 365];
  if (age < 7) return [Math.floor(age), "day"];
  if (age < month) return [Math.floor(age / 7), "week"];
  if (age < year) return [Math.min(11, Math.floor(age / month)), "month"];
  return [Math.floor(age / year), "year"];
}
/** The tool's reading of them (yt-dlp 2026.11.23, utils/_utils.py, datetime_from_str): now minus that, rounded to the nearest midnight UTC. */
function toolDate(now: number, n: number, unit: Unit): number {
  const d = new Date(now * 1000);
  if (unit === "day" || unit === "week") d.setUTCDate(d.getUTCDate() - n * (unit === "week" ? 7 : 1));
  else {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - n * (unit === "year" ? 12 : 1));
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  }
  return Math.floor(d.getTime() / 1000 / DAY + 0.5) * DAY;
}

const DAYS = ["2026-12-25", "2026-03-01", "2026-03-20", "2026-03-31", "2028-02-29"];
const TIMES = ["00:01", "11:59", "12:01", "23:59"];
const CLOCKS = DAYS.flatMap((d) => TIMES.map((t) => at(`${d}T${t}:00Z`)));

type Post = ListedEntry & { ts: number };
const post = (id: number, ts: number, more: Partial<ListedEntry> = {}): Post => ({ id: `p${id}`, url: "", raw: {}, listing: "shorts", ts, ...more });
interface Own { at: number; from: number; to: number }
const moment = (e: Post): Own => ({ at: e.ts, from: e.ts, to: e.ts });
/** As a page without a time gives it: a day of room on both sides. */
const dayOnly = (e: Post): Own => {
  const day = Math.floor(e.ts / DAY) * DAY;
  return { at: day + DAY / 2, from: day - DAY, to: day + 2 * DAY };
};
/** Questions about posts; `silent` ones give no date, and after `most` questions none is asked. */
function ask(silent: number[] = [], own: (e: Post) => Own = moment, most = Infinity) {
  const asked: string[] = [];
  const answers = new Map<string, Own>();
  const refused = new Set<string>();
  const dates: PostDates = {
    stored: async () => undefined,
    asked: async (e) => {
      if (answers.has(e.id) || refused.has(e.id) || asked.length >= most) return answers.get(e.id);
      asked.push(e.id);
      if (silent.includes(Number(e.id.slice(1)))) refused.add(e.id);
      else answers.set(e.id, own(e as Post));
      return answers.get(e.id);
    },
    why: (e) => (refused.has(e.id) ? "NOT_FOUND_OR_REMOVED" : undefined),
    answers: () => answers.size,
    spent: () => asked.length >= most,
  };
  return { asked, dates };
}

const NOW = at("2026-12-25T17:00:00Z");
/** Short k is k and a quarter days old: the newest first, without a date, as YouTube lists them. */
const shorts = (n: number, now = NOW) => Array.from({ length: n }, (_, k) => post(k, now - (k + 0.25) * DAY));
const taken = (r: { entries: ListedEntry[] }) => r.entries.filter((e) => !e.unread).map((e) => Number(e.id.slice(1)));
const unread = (r: { entries: ListedEntry[] }) => r.entries.filter((e) => e.unread).map((e) => Number(e.id.slice(1)));
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
const ago = (n: number, now = NOW) => dayOf(now - n * DAY);

describe("what a rough date can mean", () => {
  it("every age holds its true date", () => {
    const outside: string[] = [];
    let ages = 0;
    for (const now of CLOCKS) {
      for (const mean of [false, true]) {
        for (let i = 6; i < 9000; i += i < 2400 ? 1 : 7) {
          const age = i / 6;
          const [n, unit] = words(age, mean);
          const s = span({ timestamp: toolDate(now, n, unit), roughDate: true }, now)!;
          ages++;
          if (now - age * DAY < s.from || now - age * DAY > s.to) outside.push(`${new Date(now * 1000).toISOString()} ${n} ${unit}: ${age.toFixed(1)} days`);
        }
      }
    }
    expect(outside).toEqual([]);
    expect(ages).toBeGreaterThan(100_000);
  });

  it("a video of 13 days is kept until 12 days ago and left out from 11 days ago, at each of these times", async () => {
    for (const now of CLOCKS) {
      const v = post(1, now - 13 * DAY, { listing: "videos", timestamp: toolDate(now, ...words(13, false)), roughDate: true });
      const until = await limitEntries([v], { transcribe: false, until: ago(12, now) }, ask().dates, true, true, now);
      const since = await limitEntries([v], { transcribe: false, since: ago(11, now) }, ask().dates, true, true, now);
      expect([new Date(now * 1000).toISOString(), taken(until), taken(since)]).toEqual([new Date(now * 1000).toISOString(), [1], []]);
    }
  });
});

describe("the place of a limit in a list without dates", () => {
  // From 20 days ago (at midnight): Shorts 0 to 20 are inside, 21 is the first one outside.
  const since = { transcribe: false, since: ago(20) };

  it.each([
    ["none", [], []],
    ["at a step of the search", [30], []],
    ["at the place itself, the last one inside", [20], [20]],
    ["at the place itself, the first one outside", [21], [21]],
    ["beside it", [19], [19]],
    ["eight in a row", range(18, 26), range(18, 26)],
    ["a few at the start and one far away", [0, 1, 3, 200], [0, 1, 3]],
  ])("a silent post, %s: few questions, and only those between the last post inside and the first one outside are told", async (_name, silent, told) => {
    const estimate = ask(silent);
    const count = await limitEntries(shorts(300), since, estimate.dates, true, false, NOW);
    expect(estimate.asked.length).toBeLessThanOrEqual(20);
    expect(count.entries.length).toBe(21 + told.filter((k) => k > 20).length);
    const run = ask(silent);
    const r = await limitEntries(shorts(300), since, run.dates, true, true, NOW);
    expect([taken(r), unread(r)]).toEqual([range(0, 21).filter((k) => !silent.includes(k)), told]);
    expect(run.asked.length).toBeLessThanOrEqual(40); // each post it takes, and the search
  });

  it("both limits in a long list: the posts between them, and no question about each of the others", async () => {
    const q = ask();
    const r = await limitEntries(shorts(5000), { transcribe: false, since: ago(200), until: ago(190) }, q.dates, true, true, NOW);
    expect(taken(r)).toEqual(range(190, 201));
    expect(q.asked.length).toBeLessThanOrEqual(60);
  });

  it("two read dates out of order: each post by itself; a silent one proves nothing", async () => {
    const mixed = [post(99, NOW - 400 * DAY), ...shorts(30)]; // an old one stands first
    const all = ask();
    const r = await limitEntries(mixed, { transcribe: false, since: ago(10) }, all.dates, true, true, NOW);
    expect(taken(r)).toEqual(range(0, 11));
    expect(all.asked.length).toBe(31);
    const quiet = ask([0]);
    const s = await limitEntries(shorts(300), { transcribe: false, since: ago(10) }, quiet.dates, true, true, NOW);
    expect([taken(s), unread(s)]).toEqual([range(1, 11), [0]]);
    expect(quiet.asked.length).toBeLessThan(30);
  });

  it("in a list without an order a silent post is told, whatever stands beside it", async () => {
    const old = (id: number, age: number) => post(id, NOW - age * DAY, { timestamp: NOW - age * DAY, roughDate: true });
    for (const list of [[old(1, 400), post(2, NOW - 3 * DAY), old(3, 500)], [post(2, NOW - 3 * DAY), old(1, 400), old(3, 500)], [old(1, 400), old(3, 500), post(2, NOW - 3 * DAY)]]) {
      const r = await limitEntries(list, since, ask([2]).dates, false, true, NOW);
      expect([taken(r), unread(r)]).toEqual([[], [2]]);
    }
  });

  it("a day without a time: judged by its day, at the limit too", async () => {
    for (const opts of [{ since: ago(20) }, { until: ago(280) }, { since: ago(25), until: ago(20) }, { since: ago(20), until: ago(20) }]) {
      const list = shorts(300);
      const inside = list.filter((e) => (!opts.since || dayOf(e.ts) >= opts.since) && (!opts.until || dayOf(e.ts) <= opts.until)).map((e) => Number(e.id.slice(1)));
      const r = await limitEntries(list, { transcribe: false, ...opts }, ask([], dayOnly).dates, true, true, NOW);
      expect([opts, taken(r), unread(r)]).toEqual([opts, inside, []]);
    }
  });

  it("the maximum counts the posts taken; silent ones stand beside it, at most 20", async () => {
    const q = ask([0, 1, 2]);
    const r = await limitEntries(shorts(300), { ...since, maxItems: 5 }, q.dates, true, true, NOW);
    expect([taken(r), unread(r)]).toEqual([range(3, 8), [0, 1, 2]]);
    expect(q.asked.filter((id) => ["p10", "p11", "p12"].includes(id))).toEqual([]); // beyond the maximum only the search asks
    const none = ask(range(0, 300));
    const s = await limitEntries(shorts(300), { ...since, maxItems: 5 }, none.dates, false, true, NOW);
    expect([taken(s), unread(s), none.asked.length]).toEqual([[], range(0, 20), 20]);
    const more = await limitEntries(shorts(300), { ...since, maxItems: 30 }, ask(range(0, 300)).dates, false, true, NOW);
    expect(unread(more)).toEqual(range(0, 30)); // or as many as the maximum, if that is more
  });

  it("an estimate stops at 60 questions and counts the rest", async () => {
    const q = ask([], moment, 60);
    const r = await limitEntries(shorts(300), since, q.dates, false, false, NOW); // a playlist: each post by itself
    expect(q.asked.length).toBe(60);
    expect(taken(r)).toEqual([...range(0, 21), ...range(60, 300)]);
  });

  it("where nothing can be asked, a post without a date counts as inside, as before", async () => {
    const { asked: _asked, ...dates } = ask().dates;
    const list = [post(0, 0, { timestamp: NOW }), post(1, 0), post(2, 0, { timestamp: NOW - 40 * DAY })];
    expect(taken(await limitEntries(list, since, dates, false, true, NOW))).toEqual([0, 1]);
  });
});
