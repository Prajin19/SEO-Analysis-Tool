import ipaddr from 'ipaddr.js';

/**
 * Decides whether the server may connect to an IP address on behalf of a user (SSRF defence).
 *
 * **Allow-list, not block-list:** an address is public only if ipaddr.js classifies it as
 * ordinary global `unicast`. Every other range is refused, including any range we didn't
 * think of. Examples:
 * - private: 10/8, 172.16/12, 192.168/16
 * - loopback: 127/8, ::1
 * - link-local: 169.254/16 (cloud metadata), fe80::/10
 * - carrier-grade NAT 100.64/10, unspecified 0.0.0.0/8 and ::, broadcast, multicast
 * - reserved and documentation ranges (192.0.0/24, 198.18/15, 240/4, 2001:db8::/32, …)
 * - IPv6 unique-local fc00::/7
 * - IPv6 transition ranges that can embed an IPv4 address (6to4, Teredo, local-use NAT64
 *   64:ff9b:1::/48), because the embedded address could be internal
 *
 * Two IPv6 forms are unwrapped and judged as the IPv4 address inside them:
 * - IPv4-mapped IPv6 (`::ffff:a.b.c.d`). Otherwise `::ffff:127.0.0.1` would slip past as "IPv6".
 * - The well-known NAT64 prefix `64:ff9b::/96` (RFC 6052). On IPv6-only networks with DNS64,
 *   the resolver answers IPv4-only sites with such addresses, and the network's NAT64 gateway
 *   connects to exactly the embedded IPv4 address. Judging that address keeps the same rule
 *   (`64:ff9b::7f00:1` is still 127.0.0.1, refused) without blocking every IPv4-only site on
 *   those networks. See decision 020.
 *
 * Input is a bare IP string, as returned by DNS lookup (no brackets, no port). Anything that
 * isn't a valid IP returns false (fail closed).
 */
export function isPublicAddress(ip: string): boolean {
  return rangeOf(ip) === 'unicast';
}

/** This machine itself (127/8, ::1), and nothing else on its network. */
export function isLoopbackAddress(ip: string): boolean {
  return rangeOf(ip) === 'loopback';
}

/** The kind of address, judging an embedded IPv4 address as itself; null if it isn't a valid IP. */
function rangeOf(ip: string): string | null {
  if (!ipaddr.isValid(ip)) return null;

  let address = ipaddr.parse(ip);
  if (address.kind() === 'ipv6') {
    const v6 = address as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) address = v6.toIPv4Address();
    else if (isWellKnownNat64(v6)) address = embeddedIPv4(v6);
  }
  return address.range();
}

/** True for 64:ff9b::/96 exactly (not the local-use 64:ff9b:1::/48, which stays refused). */
function isWellKnownNat64(v6: ipaddr.IPv6): boolean {
  const p = v6.parts;
  return p[0] === 0x64 && p[1] === 0xff9b && p[2] === 0 && p[3] === 0 && p[4] === 0 && p[5] === 0;
}

/** The IPv4 address in the last 32 bits of an IPv6 address. */
function embeddedIPv4(v6: ipaddr.IPv6): ipaddr.IPv4 {
  const [hi = 0, lo = 0] = v6.parts.slice(6);
  return new ipaddr.IPv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
}
