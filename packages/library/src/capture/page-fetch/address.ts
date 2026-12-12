/**
 * Where the page browser may connect: the desktop shell's rule `address_allowed` / `v4_allowed`
 * (apps/desktop/src-tauri/src/library_window.rs), ported line by line, with the exact meaning of Rust's
 * `Ipv4Addr::is_private` (10/8, 172.16/12, 192.168/16), `is_link_local` (169.254/16), `is_unspecified`
 * (0.0.0.0), `is_multicast` (224/4), `is_broadcast` (255.255.255.255), `is_loopback` (127/8), and of
 * `Ipv6Addr::to_ipv4_mapped` (::ffff:0:0/96 only), `is_loopback` (::1), `is_unspecified` (::) and
 * `is_multicast` (ff00::/8). Seven special-purpose ranges are refused here ahead of the shell, which gets them
 * in FR-829 (Ruling R855): 192.88.99.0/24, 100::/64, 100:0:0:1::/64, 2001:2::/48, 2001:10::/28, 3fff::/20, 5f00::/16.
 *
 * The argument is ONE address in its standard text form (what a resolver answers). Anything else — a
 * name, another spelling of an IPv4 address (decimal, octal, hexadecimal, short), an IPv6 address with
 * a zone id, brackets or a port — is refused, as Rust's `parse::<IpAddr>()` refuses it: the proxy
 * resolves a name first and asks about each address it got.
 */
import { isIPv4, isIPv6 } from "node:net";

/** The only ports the page browser may connect to. */
export const PAGE_FETCH_PORTS: readonly number[] = Object.freeze([80, 443]);

/** The four octets of a dotted-decimal IPv4 address (Node's `isIPv4` refuses leading zeros, as Rust does). */
function v4Octets(ip: string): number[] | undefined {
  if (!isIPv4(ip)) return undefined;
  return ip.split(".").map(Number);
}

/** The eight 16-bit groups of an IPv6 address; undefined for anything else, a zone id included. */
function v6Segments(ip: string): number[] | undefined {
  if (ip.includes("%") || !isIPv6(ip)) return undefined;
  let text = ip.toLowerCase();
  const tail: number[] = [];
  const lastColon = text.lastIndexOf(":");
  const last = text.slice(lastColon + 1);
  if (last.includes(".")) {
    const o = v4Octets(last);
    if (o === undefined) return undefined;
    tail.push((o[0]! << 8) | o[1]!, (o[2]! << 8) | o[3]!);
    // Keep the colon when it is half of a "::" (as in "::1.2.3.4").
    text = text.slice(0, text.endsWith(`::${last}`) ? lastColon + 1 : lastColon);
  }
  const want = 8 - tail.length;
  const halves = text.split("::");
  const groups = (part: string): number[] => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  let segments: number[];
  if (halves.length === 1) segments = groups(halves[0]!);
  else {
    const head = groups(halves[0]!);
    const rest = groups(halves[1]!);
    segments = [...head, ...Array<number>(want - head.length - rest.length).fill(0), ...rest];
  }
  segments.push(...tail);
  return segments.length === 8 && segments.every((s) => Number.isInteger(s) && s >= 0 && s <= 0xffff) ? segments : undefined;
}

function v4Allowed(o: readonly number[], allowLoopback: boolean): boolean {
  const [a, b, c, d] = o as [number, number, number, number];
  // is_loopback: 127.0.0.0/8
  if (a === 127) return allowLoopback;
  const isPrivate = a === 10 || (a === 172 && (b & 0xf0) === 16) || (a === 192 && b === 168);
  const isLinkLocal = a === 169 && b === 254;
  const isUnspecified = a === 0 && b === 0 && c === 0 && d === 0;
  const isMulticast = (a & 0xf0) === 224;
  const isBroadcast = a === 255 && b === 255 && c === 255 && d === 255;
  return !(
    isPrivate ||
    isLinkLocal ||
    isUnspecified ||
    isMulticast ||
    isBroadcast ||
    a === 0 ||
    (a === 100 && (b & 0xc0) === 64) ||
    a >= 240 ||
    // IETF protocol assignments (192.0.0.0/24), benchmarking (198.18.0.0/15) and the three
    // documentation ranges (R331 b).
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b & 0xfe) === 18) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    // The deprecated 6to4 relay anycast (192.88.99.0/24); in the shell's rule from FR-829 on (R855).
    (a === 192 && b === 88 && c === 99)
  );
}

/**
 * Whether the page browser may connect to `ip`: the shell's `address_allowed`, exactly. Never a loopback
 * address (unless `allowLoopback`), private, carrier-grade NAT, link-local, unspecified, multicast,
 * broadcast, reserved, benchmarking, IETF-assigned, documentation or 6to4-relay IPv4 address; never a unique-local,
 * link-local, site-local, unspecified, multicast, documentation, discard-only, dummy, benchmarking, ORCHID or
 * segment-routing IPv6 address, nor 6to4, Teredo, the local NAT64 prefix or SIIT; an IPv6 address that carries an IPv4 one (mapped, compatible, the well-known NAT64
 * prefix) by the IPv4 rule.
 */
export function addressAllowed(ip: string, allowLoopback: boolean): boolean {
  const v4 = v4Octets(ip);
  if (v4 !== undefined) return v4Allowed(v4, allowLoopback);
  const s = v6Segments(ip);
  if (s === undefined) return false;
  const embedded = (): number[] => [s[6]! >> 8, s[6]! & 0xff, s[7]! >> 8, s[7]! & 0xff];
  const zeros = (from: number, to: number): boolean => s.slice(from, to).every((g) => g === 0);
  // to_ipv4_mapped: ::ffff:a.b.c.d
  if (zeros(0, 5) && s[5] === 0xffff) return v4Allowed(embedded(), allowLoopback);
  // is_loopback: ::1
  if (zeros(0, 7) && s[7] === 1) return allowLoopback;
  const isUnspecified = zeros(0, 8);
  const isMulticast = (s[0]! & 0xff00) === 0xff00;
  if (isUnspecified || isMulticast || (s[0]! & 0xfe00) === 0xfc00 || (s[0]! & 0xffc0) === 0xfe80 || (s[0]! & 0xffc0) === 0xfec0) return false;
  const transition =
    s[0] === 0x2002 ||
    (s[0] === 0x2001 && (s[1] === 0 || s[1] === 0x0db8)) ||
    (s[0] === 0x64 && s[1] === 0xff9b && s[2] === 1) ||
    (zeros(0, 4) && s[4] === 0xffff && s[5] === 0);
  if (transition) return false;
  // Special-purpose ranges in the shell's rule from FR-829 on (R855).
  const special =
    // 100::/64 (discard-only) and 100:0:0:1::/64 (dummy prefix)
    (s[0] === 0x100 && s[1] === 0 && s[2] === 0 && (s[3] === 0 || s[3] === 1)) ||
    // 2001:2::/48 (benchmarking)
    (s[0] === 0x2001 && s[1] === 2 && s[2] === 0) ||
    // 2001:10::/28 (deprecated ORCHID)
    (s[0] === 0x2001 && (s[1]! & 0xfff0) === 0x10) ||
    // 3fff::/20 (documentation)
    (s[0] === 0x3fff && (s[1]! & 0xf000) === 0) ||
    // 5f00::/16 (segment-routing identifiers)
    s[0] === 0x5f00;
  if (special) return false;
  if (zeros(0, 6) || (s[0] === 0x64 && s[1] === 0xff9b && zeros(2, 6))) return v4Allowed(embedded(), allowLoopback);
  return true;
}
