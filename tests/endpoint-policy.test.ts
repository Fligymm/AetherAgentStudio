import { describe, expect, it, vi } from 'vitest';
import {
  EndpointPolicyError, isLoopbackAddress, isPublicAddress, resolveEndpoint,
  type HostAddress,
} from '../src/electron/main/providers/endpoint-policy';

function records(addresses: readonly string[]): HostAddress[] {
  return addresses.map((address) => ({
    address,
    family: address.includes(':') ? 6 : 4,
  }));
}

function fixedResolver(addresses: readonly string[]) {
  return async (): Promise<readonly HostAddress[]> => records(addresses);
}

async function expectPolicyFailure(
  operation: Promise<unknown>,
  code: 'ENDPOINT_REJECTED' | 'PROVIDER_UNAVAILABLE',
): Promise<EndpointPolicyError> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(EndpointPolicyError);
    const failure = error as EndpointPolicyError;
    expect(failure.name).toBe('EndpointPolicyError');
    expect(failure.code).toBe(code);
    return failure;
  }
  throw new Error('Expected endpoint policy to reject the input.');
}

describe('provider endpoint admission', () => {
  it('resolves a public cloud hostname and preserves its path', async () => {
    const result = await resolveEndpoint({
      baseUrl: 'https://api.example.com/v1',
      providerType: 'openai-compatible',
      resolver: fixedResolver(['93.184.216.34']),
    });
    expect(result.hostname).toBe('api.example.com');
    expect(result.url.pathname).toBe('/v1');
    expect(result.addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('accepts loopback-only Ollama endpoints, including localhost and IPv6', async () => {
    const localhost = await resolveEndpoint({
      baseUrl: 'http://localhost:11434',
      providerType: 'ollama',
      resolver: fixedResolver(['127.0.0.1', '::1']),
    });
    expect(localhost.hostname).toBe('localhost');
    expect(localhost.addresses).toEqual([
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);

    const ipv6 = await resolveEndpoint({
      baseUrl: 'http://[::1]:11434',
      providerType: 'ollama',
      resolver: fixedResolver(['::1']),
    });
    expect(ipv6.hostname).toBe('::1');
    expect(ipv6.addresses).toEqual([{ address: '::1', family: 6 }]);
  });

  it.each([
    ['http://api.example.com', 'openai-compatible'],
    ['https://user:pass@api.example.com', 'openai-compatible'],
    ['https://api.example.com/v1?query=1', 'openai-compatible'],
    ['https://127.0.0.1/v1', 'openai-compatible'],
    ['https://localhost/v1', 'openai-compatible'],
    ['https://api.example.com/%2e%2e', 'openai-compatible'],
    ['https://api.example.com:0', 'openai-compatible'],
    ['https://api.example.com\\@evil.test', 'openai-compatible'],
    ['http://localhost:11434/api', 'ollama'],
    ['https://10.0.0.1', 'ollama'],
  ] as const)('rejects lexically invalid endpoint %s', async (baseUrl, providerType) => {
    const resolver = vi.fn(async () => records(['1.1.1.1']));
    await expectPolicyFailure(resolveEndpoint({ baseUrl, providerType, resolver }), 'ENDPOINT_REJECTED');
    expect(resolver).not.toHaveBeenCalled();
  });

  it('fails closed when DNS resolution fails or returns nothing', async () => {
    await expectPolicyFailure(resolveEndpoint({
      baseUrl: 'https://api.example.com',
      providerType: 'openai-compatible',
      resolver: async () => { throw new Error('DNS failure with private detail'); },
    }), 'PROVIDER_UNAVAILABLE');
    await expectPolicyFailure(resolveEndpoint({
      baseUrl: 'https://api.example.com',
      providerType: 'openai-compatible',
      resolver: async () => [],
    }), 'PROVIDER_UNAVAILABLE');
  });

  it('rejects malformed resolver records without using them', async () => {
    for (const invalid of [
      [{ address: 'not-an-ip', family: 4 }],
      [{ address: '1.1.1.1', family: 6 }],
      [{ address: '1.1.1.1', family: 0 }],
      [null],
    ] as unknown as readonly HostAddress[][]) {
      await expectPolicyFailure(resolveEndpoint({
        baseUrl: 'https://api.example.com',
        providerType: 'openai-compatible',
        resolver: async () => invalid,
      }), 'PROVIDER_UNAVAILABLE');
    }
  });

  it.each([
    ['10.0.0.1'],
    ['172.16.0.1'],
    ['192.168.1.1'],
    ['127.0.0.1'],
    ['169.254.169.254'],
    ['0.0.0.0'],
    ['100.64.0.1'],
    ['192.0.0.9'],
    ['192.0.2.1'],
    ['192.88.99.1'],
    ['198.18.0.1'],
    ['198.51.100.1'],
    ['203.0.113.1'],
    ['224.0.0.1'],
    ['255.255.255.255'],
  ])('rejects non-public IPv4 %s for a cloud endpoint', async (address) => {
    await expectPolicyFailure(resolveEndpoint({
      baseUrl: 'https://api.example.com',
      providerType: 'openai-compatible',
      resolver: fixedResolver([address]),
    }), 'ENDPOINT_REJECTED');
  });

  it.each(['1.1.1.1', '93.184.216.34', '8.8.8.8'])(
    'accepts public IPv4 %s for a cloud endpoint',
    async (address) => {
      const result = await resolveEndpoint({
        baseUrl: 'https://api.example.com',
        providerType: 'openai-compatible',
        resolver: fixedResolver([address]),
      });
      expect(result.addresses[0]?.address).toBe(address);
    },
  );

  it.each([
    ['::'],
    ['::1'],
    ['fc00::1'],
    ['fd00::1'],
    ['fe80::1'],
    ['fec0::1'],
    ['ff02::1'],
    ['2001:db8::1'],
    ['2001:2::1'],
    ['2001:10::1'],
    ['64:ff9b::1'],
    ['100::1'],
    ['2002::1'],
    ['::ffff:10.0.0.1'],
    ['::ffff:127.0.0.1'],
    ['::192.0.2.1'],
  ])('rejects non-public IPv6 %s for a cloud endpoint', async (address) => {
    await expectPolicyFailure(resolveEndpoint({
      baseUrl: 'https://api.example.com',
      providerType: 'openai-compatible',
      resolver: fixedResolver([address]),
    }), 'ENDPOINT_REJECTED');
  });

  it('accepts a public IPv6 address and a public IPv4-mapped address', async () => {
    for (const address of ['2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      const result = await resolveEndpoint({
        baseUrl: 'https://api.example.com',
        providerType: 'openai-compatible',
        resolver: fixedResolver([address]),
      });
      expect(result.addresses[0]?.address).toBe(address);
    }
  });

  it('rejects a mixed public/private DNS answer for a cloud endpoint', async () => {
    await expectPolicyFailure(resolveEndpoint({
      baseUrl: 'https://api.example.com',
      providerType: 'openai-compatible',
      resolver: fixedResolver(['93.184.216.34', '10.0.0.1']),
    }), 'ENDPOINT_REJECTED');
  });

  it('allows only loopback answers for Ollama', async () => {
    for (const address of ['10.0.0.1', '::ffff:8.8.8.8', '93.184.216.34']) {
      await expectPolicyFailure(resolveEndpoint({
        baseUrl: 'http://localhost:11434',
        providerType: 'ollama',
        resolver: fixedResolver([address]),
      }), 'ENDPOINT_REJECTED');
    }
  });

  it('classifies addresses directly with the same fail-closed rules', () => {
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true);
    expect(isPublicAddress('10.0.0.1')).toBe(false);
    expect(isPublicAddress('::ffff:10.0.0.1')).toBe(false);
    expect(isPublicAddress('2001:db8::1')).toBe(false);
    expect(isPublicAddress('not-an-ip')).toBe(false);

    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('127.255.255.254')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('10.0.0.1')).toBe(false);
    expect(isLoopbackAddress('::ffff:10.0.0.1')).toBe(false);
    expect(isLoopbackAddress('not-an-ip')).toBe(false);
  });

  it('does not expose the URL, DNS result or raw error in failures', async () => {
    const failure = await expectPolicyFailure(resolveEndpoint({
      baseUrl: 'https://private.example.com/v1',
      providerType: 'openai-compatible',
      resolver: fixedResolver(['10.0.0.1']),
    }), 'ENDPOINT_REJECTED');
    expect(failure.message).toBe('The model endpoint is not allowed.');
    for (const value of ['private.example.com', '10.0.0.1', 'https://']) {
      expect(failure.message).not.toContain(value);
      expect(failure.stack ?? '').not.toContain(value);
    }
  });
});