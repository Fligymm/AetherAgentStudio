import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isPermittedModelEndpoint } from '../../../shared/model-config.js';
import { failure } from '../../../shared/result.js';

export type HostAddress = { address: string; family: 4 | 6 };
export type HostResolver = (hostname: string) => Promise<readonly HostAddress[]>;

/** Fixed, non-secret failure detail. Resolved URLs and addresses never enter messages. */
export class EndpointPolicyError extends Error {
  constructor(readonly code: 'ENDPOINT_REJECTED' | 'PROVIDER_UNAVAILABLE') {
    super(failure(code).error.message);
    this.name = 'EndpointPolicyError';
  }
}

export interface ResolvedEndpoint {
  url: URL;
  hostname: string;
  addresses: readonly HostAddress[];
}

const defaultResolver: HostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map(({ address, family }) => ({
    address,
    family: family === 6 ? 6 : 4,
  }));
};

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

function normalizeAddresses(records: readonly HostAddress[]): readonly HostAddress[] {
  if (!Array.isArray(records) || records.length === 0) {
    throw new EndpointPolicyError('PROVIDER_UNAVAILABLE');
  }
  return records.map((record) => {
    const family = typeof record?.address === 'string' ? isIP(record.address) : 0;
    if ((family !== 4 && family !== 6) || record.family !== family) {
      throw new EndpointPolicyError('PROVIDER_UNAVAILABLE');
    }
    return { address: record.address, family };
  });
}

interface Ipv4Range { readonly base: number; readonly prefix: number }

// Reserved, private, loopback, link-local, multicast and documentation ranges.
const NON_PUBLIC_IPV4: readonly Ipv4Range[] = [
  { base: 0x00000000, prefix: 8 }, // 0.0.0.0/8
  { base: 0x0a000000, prefix: 8 }, // 10.0.0.0/8
  { base: 0x64400000, prefix: 10 }, // 100.64.0.0/10
  { base: 0x7f000000, prefix: 8 }, // 127.0.0.0/8
  { base: 0xa9fe0000, prefix: 16 }, // 169.254.0.0/16
  { base: 0xac100000, prefix: 12 }, // 172.16.0.0/12
  { base: 0xc0000000, prefix: 24 }, // 192.0.0.0/24
  { base: 0xc0000200, prefix: 24 }, // 192.0.2.0/24
  { base: 0xc0586300, prefix: 24 }, // 192.88.99.0/24 6to4 relay
  { base: 0xc0a80000, prefix: 16 }, // 192.168.0.0/16
  { base: 0xc6120000, prefix: 15 }, // 198.18.0.0/15
  { base: 0xc6336400, prefix: 24 }, // 198.51.100.0/24
  { base: 0xcb007100, prefix: 24 }, // 203.0.113.0/24
  { base: 0xe0000000, prefix: 4 }, // 224.0.0.0/4 multicast
  { base: 0xf0000000, prefix: 4 }, // 240.0.0.0/4 reserved
];

interface Ipv6Range { readonly base: bigint; readonly prefix: number }

function ipv6Range(groups: readonly number[], prefix: number): Ipv6Range {
  return {
    base: groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n),
    prefix,
  };
}

// Unspecified/loopback/IPv4-compatible, translation, discard, protocol assignment,
// documentation, 6to4, unique-local, link-local, site-local and multicast prefixes.
const NON_PUBLIC_IPV6: readonly Ipv6Range[] = [
  ipv6Range([0, 0, 0, 0, 0, 0, 0, 0], 96), // ::/96
  ipv6Range([0x64, 0xff9b, 0, 0, 0, 0, 0, 0], 96), // 64:ff9b::/96
  ipv6Range([0x64, 0xff9b, 1, 0, 0, 0, 0, 0], 48), // 64:ff9b:1::/48
  ipv6Range([0x100, 0, 0, 0, 0, 0, 0, 0], 64), // 100::/64
  ipv6Range([0x3fff, 0, 0, 0, 0, 0, 0, 0], 20), // 3fff::/20 documentation
  ipv6Range([0x2001, 0, 0, 0, 0, 0, 0, 0], 23), // 2001::/23 protocol assignments
  ipv6Range([0x2001, 0xdb8, 0, 0, 0, 0, 0, 0], 32), // 2001:db8::/32 documentation
  ipv6Range([0x2002, 0, 0, 0, 0, 0, 0, 0], 16), // 2002::/16 6to4
  ipv6Range([0xfc00, 0, 0, 0, 0, 0, 0, 0], 7), // fc00::/7 unique-local
  ipv6Range([0xfe80, 0, 0, 0, 0, 0, 0, 0], 10), // fe80::/10 link-local
  ipv6Range([0xfec0, 0, 0, 0, 0, 0, 0, 0], 10), // fec0::/10 site-local
  ipv6Range([0xff00, 0, 0, 0, 0, 0, 0, 0], 8), // ff00::/8 multicast
];

function parseIpv4(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function parseIpv6(address: string): bigint | null {
  if (address.includes('%')) return null;
  let value = address;

  const lastColon = value.lastIndexOf(':');
  if (lastColon === -1) return null;
  const tail = value.slice(lastColon + 1);
  if (tail.includes('.')) {
    const ipv4 = parseIpv4(tail);
    if (ipv4 === null) return null;
    value = `${value.slice(0, lastColon + 1)}${(ipv4 >>> 16).toString(16)}:${(ipv4 & 0xffff).toString(16)}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] === '' ? [] : halves[0].split(':');
  const tailParts = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : [];
  if ([...head, ...tailParts].some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) {
    return null;
  }

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tailParts.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill('0'), ...tailParts];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  return groups.reduce(
    (result, group) => (result << 16n) | BigInt(parseInt(group, 16)), 0n,
  );
}

function inIpv4Range(value: number, { base, prefix }: Ipv4Range): boolean {
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return ((value & mask) >>> 0) === ((base & mask) >>> 0);
}

function isNonPublicIpv4(value: number): boolean {
  return NON_PUBLIC_IPV4.some((range) => inIpv4Range(value, range));
}

function isNonPublicIpv6(value: bigint): boolean {
  return NON_PUBLIC_IPV6.some(({ base, prefix }) => {
    const shift = BigInt(128 - prefix);
    return value >> shift === base >> shift;
  });
}

/** Returns the embedded IPv4 value for ::ffff:0:0/96, otherwise null. */
function mappedIpv4(value: bigint): number | null {
  if (value >> 32n !== 0xffffn) return null;
  return Number(value & 0xffffffffn);
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = parseIpv4(address);
    return value !== null && !isNonPublicIpv4(value);
  }
  if (family === 6) {
    const value = parseIpv6(address);
    if (value === null) return false;
    const mapped = mappedIpv4(value);
    return mapped === null ? !isNonPublicIpv6(value) : !isNonPublicIpv4(mapped);
  }
  return false;
}

export function isLoopbackAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = parseIpv4(address);
    return value !== null && value >>> 24 === 127;
  }
  if (family === 6) {
    const value = parseIpv6(address);
    if (value === null) return false;
    if (value === 1n) return true; // ::1
    const mapped = mappedIpv4(value);
    // ::ffff:127.0.0.0/8 routes to IPv4 loopback, so it remains loopback-only.
    return mapped !== null && mapped >>> 24 === 127;
  }
  return false;
}

/**
 * Resolves and classifies a configured model endpoint. This is admission for the
 * connection target only: DNS rebinding, redirects and the actual socket pinning
 * belong to the transport layer.
 */
export async function resolveEndpoint(input: {
  baseUrl: string;
  providerType: 'openai-compatible' | 'ollama';
  resolver?: HostResolver;
}): Promise<ResolvedEndpoint> {
  const { baseUrl, providerType } = input;
  if (!isPermittedModelEndpoint(baseUrl, providerType)) {
    throw new EndpointPolicyError('ENDPOINT_REJECTED');
  }

  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new EndpointPolicyError('ENDPOINT_REJECTED');
  }
  // Port 0 is syntactically parseable but not a usable provider destination.
  if (url.port === '0') throw new EndpointPolicyError('ENDPOINT_REJECTED');
  const hostname = stripBrackets(url.hostname);

  let records: readonly HostAddress[];
  try {
    records = await (input.resolver ?? defaultResolver)(hostname);
  } catch {
    throw new EndpointPolicyError('PROVIDER_UNAVAILABLE');
  }
  const addresses = normalizeAddresses(records);

  const permitted = providerType === 'ollama'
    ? addresses.every(({ address }) => isLoopbackAddress(address))
    : addresses.every(({ address }) => isPublicAddress(address));
  if (!permitted) throw new EndpointPolicyError('ENDPOINT_REJECTED');

  return { url, hostname, addresses };
}