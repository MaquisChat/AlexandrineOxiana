import { describe, expect, it } from "vitest";
import { addressAllowed, PAGE_FETCH_PORTS } from "./address.js";

// Both tables are copied as they stand from the shell's tests (apps/desktop/src-tauri/src/library_window.rs,
// `private_and_loopback_addresses_are_refused_outside_test_mode` and
// `transition_reserved_and_documentation_ranges_are_refused`): the port must answer as `address_allowed` does.

describe("addressAllowed — the shell's tables", () => {
  it("addressAllowed refuses every address of the shell's first table and allows its public ones; loopback only with allowLoopback", () => {
    const refused = [
      "127.0.0.1", "127.9.9.9", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "100.127.255.255", "169.254.169.254", "0.0.0.0", "0.1.2.3",
      "224.0.0.1", "255.255.255.255", "240.0.0.1", "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1",
      "::ffff:169.254.169.254", "::10.0.0.1", "64:ff9b::10.0.0.1", "64:ff9b::7f00:1",
    ];
    for (const a of refused) expect(addressAllowed(a, false), a).toBe(false);
    for (const a of ["93.184.216.34", "100.128.0.1", "172.32.0.1", "2606:4700::1111", "::ffff:93.184.216.34", "64:ff9b::5db8:d822"]) {
      expect(addressAllowed(a, false), a).toBe(true);
    }
    // Test mode allows the loopback address only.
    for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(addressAllowed(a, true), a).toBe(true);
    for (const a of ["10.0.0.1", "192.168.1.1", "fd00::1", "169.254.1.1", "0.0.0.0"]) expect(addressAllowed(a, true), a).toBe(false);
  });

  it("addressAllowed holds the shell's transition, reserved and documentation table, inside and just outside each range", () => {
    // (range, an address inside, an address just outside)
    const table: Array<[string, string, string]> = [
      ["2002::/16 (6to4)", "2002:a00:1::1", "2003::1"],
      ["2002::/16 (6to4 of loopback)", "2002:7f00:1::", "2001:ffff:ffff:ffff::1"],
      ["2001::/32 (Teredo)", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:1::1"],
      ["64:ff9b:1::/48 (local NAT64)", "64:ff9b:1::a00:1", "64:ff9b:2::1"],
      ["64:ff9b:1::/48 (public inside)", "64:ff9b:1:ffff::5db8:d822", "64:ff9b:0:1::5db8:d822"],
      ["::ffff:0:0:0/96 (SIIT)", "::ffff:0:7f00:1", "::ffff:1:7f00:1"],
      ["::ffff:0:0:0/96 (SIIT, public inside)", "::ffff:0:5db8:d822", "::fffe:0:5db8:d822"],
      ["192.0.0.0/24", "192.0.0.9", "192.0.1.1"],
      ["192.0.0.0/24 (low edge)", "192.0.0.0", "191.255.255.255"],
      ["198.18.0.0/15", "198.19.255.255", "198.20.0.1"],
      ["198.18.0.0/15 (low edge)", "198.18.0.1", "198.17.255.255"],
      ["192.0.2.0/24", "192.0.2.1", "192.0.3.1"],
      ["198.51.100.0/24", "198.51.100.7", "198.51.101.1"],
      ["203.0.113.0/24", "203.0.113.9", "203.0.114.1"],
      ["2001:db8::/32", "2001:db8::1", "2001:db9::1"],
      ["2001:db8::/32 (high edge)", "2001:db8:ffff:ffff::1", "2001:db7:ffff::1"],
    ];
    for (const [range, inside, outside] of table) {
      expect(addressAllowed(inside, false), `${range}: ${inside}`).toBe(false);
      expect(addressAllowed(outside, false), `${range}: ${outside}`).toBe(true);
    }
    // The IPv4 ranges hold in their IPv6 forms too.
    for (const a of ["::ffff:192.0.2.1", "::ffff:198.18.0.1", "64:ff9b::c000:201", "::ffff:203.0.113.9"]) expect(addressAllowed(a, false), a).toBe(false);
  });
});

// Not (yet) in the shell's tests: seven special-purpose ranges refused by the port now and by the shell's rule from
// FR-829 on (Ruling R855, point 8). When FR-829 lands, this table is the same as the rows it adds to the Rust.
describe("addressAllowed — the special ranges in the shell's rule from FR-829 on", () => {
  it("refuses 192.88.99.0/24, 100::/64, 100:0:0:1::/64, 2001:2::/48, 2001:10::/28, 3fff::/20 and 5f00::/16, inside and not just outside", () => {
    // (range, addresses inside, addresses just outside)
    const table: Array<[string, string[], string[]]> = [
      ["192.88.99.0/24 (deprecated 6to4 relay anycast)", ["192.88.99.0", "192.88.99.255"], ["192.88.98.255", "192.88.100.0"]],
      [
        "100::/64 (discard-only) and 100:0:0:1::/64 (dummy prefix)",
        ["100::", "100::ffff:ffff:ffff:ffff", "100:0:0:1::", "100:0:0:1:ffff:ffff:ffff:ffff"],
        ["ff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "100:0:0:2::"],
      ],
      ["2001:2::/48 (benchmarking)", ["2001:2::", "2001:2:0:ffff:ffff:ffff:ffff:ffff"], ["2001:1:ffff:ffff:ffff:ffff:ffff:ffff", "2001:2:1::"]],
      ["2001:10::/28 (deprecated ORCHID)", ["2001:10::", "2001:1f:ffff:ffff:ffff:ffff:ffff:ffff"], ["2001:f:ffff:ffff:ffff:ffff:ffff:ffff", "2001:20::"]],
      ["3fff::/20 (documentation)", ["3fff::", "3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff"], ["3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "3fff:1000::"]],
      ["5f00::/16 (segment-routing identifiers)", ["5f00::", "5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff"], ["5eff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "5f01::"]],
    ];
    for (const [range, insides, outsides] of table) {
      for (const a of insides) {
        expect(addressAllowed(a, false), `${range}: ${a}`).toBe(false);
        expect(addressAllowed(a, true), `${range}: ${a} (allowLoopback)`).toBe(false);
      }
      for (const a of outsides) expect(addressAllowed(a, false), `${range}: ${a}`).toBe(true);
    }
    // The IPv4 range in its IPv6 forms.
    for (const a of ["::ffff:192.88.99.1", "64:ff9b::c058:6301"]) expect(addressAllowed(a, false), a).toBe(false);
  });
});

describe("addressAllowed — what is not an address", () => {
  it("refuses text that is not one IP address in its standard form: names, other spellings, zone ids, brackets, ports", () => {
    // Rust's `parse::<IpAddr>()` refuses each of these; the proxy resolves names before it asks, so a
    // refusal here can never let a host through.
    for (const a of [
      "", "localhost", "example.com", "2130706433", "0x7f.1", "0177.0.0.1", "127.1", "01.2.3.4", "93.184.216.34.", " 93.184.216.34", "93.184.216.34:80",
      "[2606:4700::1111]", "2606:4700::1111%eth0", "fe80::1%1", "2606:4700::1111%25en0", "256.1.1.1", "1.2.3", ":::", "2606:4700::1111::1",
    ]) {
      expect(addressAllowed(a, false), JSON.stringify(a)).toBe(false);
      expect(addressAllowed(a, true), JSON.stringify(a)).toBe(false);
    }
  });

  it("reads the hexadecimal groups of IPv6 in either case and in their long form", () => {
    for (const a of ["2606:4700:0:0:0:0:0:1111", "2606:4700::1111", "2606:4700:0000:0000:0000:0000:0000:1111", "2606:4700::ABCD", "::FFFF:93.184.216.34"]) {
      expect(addressAllowed(a, false), a).toBe(true);
    }
    for (const a of ["FC00::1", "FE80:0:0:0:0:0:0:1", "::FFFF:10.0.0.1", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:0000:0000:0000"]) {
      expect(addressAllowed(a, false), a).toBe(false);
    }
  });

  it("the page ports are 80 and 443 and cannot be changed at run time", () => {
    expect([...PAGE_FETCH_PORTS]).toEqual([80, 443]);
    expect(Object.isFrozen(PAGE_FETCH_PORTS)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// A property check against a deliberately plain reimplementation: the ranges as a CIDR list, matched
// on whole numbers, so that a wrong mask in the port is caught.

type Verdict = "refuse" | "loopback" | "low32" | "allow";

const V4_REFUSED: Array<[string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
  ["192.88.99.0", 24], // FR-829
];
// First match wins.
const V6_LIST: Array<[string, number, Verdict]> = [
  ["::ffff:0:0", 96, "low32"], // IPv4-mapped
  ["::1", 128, "loopback"],
  ["::", 128, "refuse"],
  ["fc00::", 7, "refuse"],
  ["fe80::", 10, "refuse"],
  ["fec0::", 10, "refuse"],
  ["ff00::", 8, "refuse"],
  ["2002::", 16, "refuse"],
  ["2001::", 32, "refuse"],
  ["2001:db8::", 32, "refuse"],
  ["64:ff9b:1::", 48, "refuse"],
  ["::ffff:0:0:0", 96, "refuse"], // SIIT
  ["::", 96, "low32"], // IPv4-compatible
  ["64:ff9b::", 96, "low32"], // the well-known NAT64 prefix
  // FR-829
  ["100::", 64, "refuse"],
  ["100:0:0:1::", 64, "refuse"],
  ["2001:2::", 48, "refuse"],
  ["2001:10::", 28, "refuse"],
  ["3fff::", 20, "refuse"],
  ["5f00::", 16, "refuse"],
];

function v4Number(a: string): bigint {
  return a.split(".").reduce((n, p) => (n << 8n) | BigInt(Number(p)), 0n);
}
function v6Number(a: string): bigint {
  const [head, tail] = a.split("::") as [string, string | undefined];
  const h = head === "" ? [] : head.split(":");
  const t = tail === undefined || tail === "" ? [] : tail.split(":");
  const groups = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t];
  return groups.reduce((n, g) => (n << 16n) | BigInt(parseInt(g, 16)), 0n);
}
function inside(n: bigint, base: bigint, prefix: number, bits: number): boolean {
  const shift = BigInt(bits - prefix);
  return n >> shift === base >> shift;
}
function plainV4(n: bigint, loop: boolean): boolean {
  if (inside(n, v4Number("127.0.0.0"), 8, 32)) return loop;
  return !V4_REFUSED.some(([b, p]) => inside(n, v4Number(b), p, 32));
}
function plainV6(n: bigint, loop: boolean): boolean {
  for (const [b, p, verdict] of V6_LIST) {
    if (!inside(n, v6Number(b), p, 128)) continue;
    if (verdict === "refuse") return false;
    if (verdict === "loopback") return loop;
    if (verdict === "low32") return plainV4(n & 0xffffffffn, loop);
    return true;
  }
  return true;
}

function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function v4Text(n: bigint): string {
  return [24n, 16n, 8n, 0n].map((s) => String((n >> s) & 0xffn)).join(".");
}
function v6Long(n: bigint): string {
  return Array.from({ length: 8 }, (_, i) => ((n >> BigInt(112 - 16 * i)) & 0xffffn).toString(16)).join(":");
}
/** A compressed spelling, made by the URL parser (independent of the port's own parser). */
function v6Short(n: bigint): string {
  return new URL(`http://[${v6Long(n)}]/`).hostname.slice(1, -1);
}

describe("addressAllowed — agrees with the plain CIDR list", () => {
  it("for thousands of pseudo-random IPv4 addresses (seeded), near and inside every range and its edges", () => {
    const rnd = generator(20261203);
    const word = (): bigint => BigInt(Math.floor(rnd() * 2 ** 32));
    const bases = [...V4_REFUSED, ["127.0.0.0", 8] as [string, number], ["93.184.216.0", 24] as [string, number]];
    let checked = 0;
    for (let i = 0; i < 6000; i++) {
      let n: bigint;
      const pick = rnd();
      if (pick < 0.3) n = word();
      else {
        const [b, p] = bases[Math.floor(rnd() * bases.length)]!;
        const base = v4Number(b);
        const size = 1n << BigInt(32 - p);
        // Inside the range, or a few addresses either side of one of its edges.
        n = pick < 0.65 ? base + (word() % size) : (rnd() < 0.5 ? base : base + size) + BigInt(Math.floor(rnd() * 5)) - 2n;
        n &= 0xffffffffn;
      }
      for (const loop of [false, true]) {
        expect(addressAllowed(v4Text(n), loop), `${v4Text(n)} loop=${loop}`).toBe(plainV4(n, loop));
        checked++;
      }
    }
    expect(checked).toBe(12000);
  });

  it("for thousands of pseudo-random IPv6 addresses (seeded), in long and short spelling, near and inside every range", () => {
    const rnd = generator(4_0_6);
    const word = (): bigint => BigInt(Math.floor(rnd() * 2 ** 32));
    const any128 = (): bigint => (word() << 96n) | (word() << 64n) | (word() << 32n) | word();
    const v4Bases = [...V4_REFUSED, ["127.0.0.0", 8] as [string, number], ["93.184.216.0", 24] as [string, number]];
    let checked = 0;
    for (let i = 0; i < 6000; i++) {
      let n: bigint;
      const pick = rnd();
      if (pick < 0.2) n = any128();
      else if (pick < 0.75) {
        const [b, p] = V6_LIST[Math.floor(rnd() * V6_LIST.length)]!;
        const base = v6Number(b);
        const size = 1n << BigInt(128 - p);
        if (pick < 0.5) n = base + (any128() % size);
        else n = (rnd() < 0.5 ? base : base + size) + BigInt(Math.floor(rnd() * 5)) - 2n;
      } else {
        // An IPv4 range carried in one of the three IPv6 forms that embed it.
        const [b, p] = v4Bases[Math.floor(rnd() * v4Bases.length)]!;
        const low = (v4Number(b) + (word() % (1n << BigInt(32 - p)))) & 0xffffffffn;
        const prefixes = [v6Number("::ffff:0:0"), v6Number("::"), v6Number("64:ff9b::"), v6Number("::ffff:0:0:0")];
        n = prefixes[Math.floor(rnd() * prefixes.length)]! | low;
      }
      n &= (1n << 128n) - 1n;
      for (const text of [v6Long(n), v6Short(n)]) {
        for (const loop of [false, true]) {
          expect(addressAllowed(text, loop), `${text} loop=${loop}`).toBe(plainV6(n, loop));
          checked++;
        }
      }
    }
    expect(checked).toBe(24000);
  });

  it("the plain list itself answers the shell's own rows (so that it is a fair judge)", () => {
    expect(plainV4(v4Number("100.127.255.255"), false)).toBe(false);
    expect(plainV4(v4Number("100.128.0.1"), false)).toBe(true);
    expect(plainV6(v6Number("64:ff9b:1:ffff::5db8:d822"), false)).toBe(false);
    expect(plainV6(v6Number("64:ff9b::5db8:d822"), false)).toBe(true);
    expect(plainV6(v6Number("::ffff:0:5db8:d822"), false)).toBe(false);
    expect(plainV6(v6Number("::1"), true)).toBe(true);
    expect(plainV6(v6Number("::"), true)).toBe(false);
  });
});
