import { describe, expect, it } from 'vitest';
import { isLoopbackAddress, isPublicAddress } from '../../src/net/ipPolicy.js';

describe('isLoopbackAddress', () => {
  it.each(['127.0.0.1', '127.8.8.8', '::1', '::ffff:127.0.0.1'])('accepts %s', (ip) => {
    expect(isLoopbackAddress(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '10.0.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::', 'localhost'])(
    'refuses %s',
    (ip) => {
      expect(isLoopbackAddress(ip)).toBe(false);
    },
  );
});

describe('isPublicAddress', () => {
  it.each([
    ['8.8.8.8', 'public IPv4 (Google DNS)'],
    ['1.1.1.1', 'public IPv4 (Cloudflare DNS)'],
    ['93.184.215.14', 'public IPv4'],
    ['2001:4860:4860::8888', 'public IPv6 (Google DNS)'],
    ['2606:4700:4700::1111', 'public IPv6 (Cloudflare DNS)'],
    ['::ffff:8.8.8.8', 'IPv4-mapped IPv6 wrapping a public IPv4'],
    ['64:ff9b::d818:3910', 'NAT64 (DNS64) wrapping public 216.24.57.16'],
    ['64:ff9b::808:808', 'NAT64 wrapping public 8.8.8.8'],
  ])('allows %s (%s)', (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });

  it.each([
    // IPv4
    ['0.0.0.0', 'unspecified'],
    ['0.1.2.3', '"this network" 0.0.0.0/8'],
    ['10.0.0.1', 'private 10/8'],
    ['172.16.0.1', 'private 172.16/12 (start)'],
    ['172.31.255.255', 'private 172.16/12 (end)'],
    ['192.168.1.1', 'private 192.168/16'],
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback (whole 127/8)'],
    ['169.254.169.254', 'link-local / cloud metadata endpoint'],
    ['100.64.0.1', 'carrier-grade NAT 100.64/10'],
    ['192.0.0.1', 'IETF protocol assignments 192.0.0/24'],
    ['192.0.2.1', 'documentation TEST-NET-1'],
    ['198.18.0.1', 'benchmarking 198.18/15'],
    ['224.0.0.1', 'multicast'],
    ['240.0.0.1', 'reserved 240/4'],
    ['255.255.255.255', 'broadcast'],
    // IPv6
    ['::', 'unspecified'],
    ['::1', 'loopback'],
    ['fc00::1', 'unique-local fc00::/7'],
    ['fd12:3456::1', 'unique-local fd00::/8'],
    ['fe80::1', 'link-local'],
    ['ff02::1', 'multicast'],
    ['2001:db8::1', 'documentation'],
    ['::ffff:127.0.0.1', 'IPv4-mapped loopback'],
    ['::ffff:169.254.169.254', 'IPv4-mapped metadata endpoint'],
    ['::ffff:10.0.0.1', 'IPv4-mapped private'],
    ['2002:7f00:1::', '6to4 embedding 127.0.0.1'],
    ['64:ff9b::a00:1', 'NAT64 embedding 10.0.0.1'],
    ['64:ff9b::7f00:1', 'NAT64 embedding 127.0.0.1'],
    ['64:ff9b::a9fe:a9fe', 'NAT64 embedding the 169.254.169.254 metadata endpoint'],
    ['64:ff9b::c0a8:101', 'NAT64 embedding 192.168.1.1'],
    ['64:ff9b:1::808:808', 'local-use NAT64 64:ff9b:1::/48 (not unwrapped)'],
    ['2001::1', 'Teredo'],
  ])('blocks %s (%s)', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    ['localhost', 'hostname, not an IP'],
    ['example.com', 'hostname, not an IP'],
    ['', 'empty string'],
    ['[::1]', 'bracketed IPv6 as written in URLs'],
    ['999.1.1.1', 'invalid IPv4'],
    ['8.8.8.8:80', 'address with port'],
  ])('fails closed for non-IP input %j (%s)', (input) => {
    expect(isPublicAddress(input)).toBe(false);
  });

  it.each([
    ['127.1', 'shortened loopback'],
    ['0x7f.0.0.1', 'hex loopback'],
    ['0177.0.0.1', 'octal loopback'],
    ['2130706433', 'decimal loopback'],
  ])('classifies unusual IPv4 spellings by the address they mean: %s (%s)', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});
