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
 * - IPv6 transition ranges that can embed an IPv4 address (6to4, Teredo, NAT64), because the
 *   embedded address could be internal
 *
 * IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is unwrapped and judged as the IPv4 address inside.
 * Otherwise `::ffff:127.0.0.1` would slip past as "IPv6".
 *
 * Input is a bare IP string, as returned by DNS lookup (no brackets, no port). Anything that
 * isn't a valid IP returns false (fail closed).
 */
export function isPublicAddress(ip: string): boolean {
  if (!ipaddr.isValid(ip)) return false;

  let address = ipaddr.parse(ip);
  if (address.kind() === 'ipv6') {
    const v6 = address as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) address = v6.toIPv4Address();
  }
  return address.range() === 'unicast';
}
