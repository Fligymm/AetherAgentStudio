import { Buffer } from 'node:buffer';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  modelConfigSchema, type ModelConfig,
} from '../src/shared/model-config';
import type { ModelConfigLookup } from '../src/electron/main/services/provider-connection-service';
import { ProviderConnectionService } from '../src/electron/main/services/provider-connection-service';
import {
  MemoryCredentialStore, type CredentialStore,
} from '../src/electron/main/providers/credential-store';
import {
  resolveEndpoint as realResolveEndpoint,
  type ResolvedEndpoint,
} from '../src/electron/main/providers/endpoint-policy';
import {
  HttpTransportError, NodeHttpTransport,
  type HttpRequest, type HttpResponse, type HttpTransport,
} from '../src/electron/main/providers/http-transport';
import { createProviderMap } from '../src/electron/main/providers/provider-adapters';
import { ProviderFailure } from '../src/electron/main/providers/provider';

const modelId = '11111111-1111-4111-8111-111111111111';
const credentialId = '22222222-2222-4222-8222-222222222222';
const credentialRef = `credential:${credentialId}`;
const secret = 'sk-test-connection-secret';
const now = '2026-11-12T13:00:00.000Z';

const cloudEndpoint: ResolvedEndpoint = {
  url: new URL('https://api.example.com/v1'),
  hostname: 'api.example.com',
  addresses: [{ address: '93.184.216.34', family: 4 }],
};

function model(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return modelConfigSchema.parse({
    id: modelId,
    version: 1,
    name: 'Test model',
    providerType: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    modelName: 'gpt-test',
    capabilities: { streaming: true, toolCalling: false },
    credentialRef,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

function lookup(value?: ModelConfig): ModelConfigLookup {
  return { findModel: (id) => (id === value?.id ? value : undefined) };
}

function response(status: number, value: unknown): HttpResponse {
  return { status, body: Buffer.from(JSON.stringify(value), 'utf8') };
}

function fakeTransport(
  handler: (input: HttpRequest) => HttpResponse | Promise<HttpResponse>,
): { calls: HttpRequest[]; transport: HttpTransport } {
  const calls: HttpRequest[] = [];
  return {
    calls,
    transport: {
      async request(input) {
        calls.push(input);
        return handler(input);
      },
    },
  };
}

function service(
  value: ModelConfig | undefined,
  transport: HttpTransport,
  store: Pick<CredentialStore, 'get'>,
  resolver: (hostname: string) => Promise<readonly { address: string; family: 4 | 6 }[]>,
): ProviderConnectionService {
  return new ProviderConnectionService(
    lookup(value),
    store,
    createProviderMap(transport),
    {
      now: () => now,
      timeoutMs: 500,
      resolveEndpoint: (input) => realResolveEndpoint({ ...input, resolver }),
    },
  );
}

async function expectCode(
  result: Awaited<ReturnType<ProviderConnectionService['testConnection']>>,
  code: string,
): Promise<void> {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
}

describe('ProviderConnectionService', () => {
  it('loads config, resolves the endpoint, injects the credential and returns a public result', async () => {
    const store = new MemoryCredentialStore();
    await store.put(credentialRef, secret);
    const { calls, transport } = fakeTransport(() => response(200, { data: [{ id: 'gpt-test' }] }));
    const result = await service(model(), transport, store,
      async () => [{ address: '93.184.216.34', family: 4 }])
      .testConnection({ modelConfigId: modelId });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toMatchObject({
        providerType: 'openai-compatible', modelName: 'gpt-test', checkedAt: now,
      });
      expect(result.data.latencyMs).toBeGreaterThanOrEqual(0);
      expect(JSON.stringify(result.data)).not.toContain(secret);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].url.toString()).toBe('https://api.example.com/v1/models');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${secret}`);
    expect(calls[0].addresses).toEqual(cloudEndpoint.addresses);
  });

  it('returns fixed validation and not-found failures before any request', async () => {
    const store = new MemoryCredentialStore();
    const { calls, transport } = fakeTransport(() => response(200, { data: [] }));
    const instance = service(model(), transport, store,
      async () => [{ address: '93.184.216.34', family: 4 }]);
    await expectCode(await instance.testConnection({}), 'VALIDATION_ERROR');
    await expectCode(await instance.testConnection({ modelConfigId: 'not-a-uuid' }), 'VALIDATION_ERROR');
    await expectCode(await instance.testConnection({
      modelConfigId: '33333333-3333-4333-8333-333333333333',
    }), 'NOT_FOUND');
    expect(calls).toHaveLength(0);
  });

  it('fails closed when a referenced credential is missing', async () => {
    const store = new MemoryCredentialStore();
    const { calls, transport } = fakeTransport(() => response(200, { data: [] }));
    const result = await service(model(), transport, store,
      async () => [{ address: '93.184.216.34', family: 4 }])
      .testConnection({ modelConfigId: modelId });
    await expectCode(result, 'CREDENTIAL_UNAVAILABLE');
    expect(calls).toHaveLength(0);
  });

  it('fails closed when the protected store returns a malformed secret', async () => {
    const { calls, transport } = fakeTransport(() => response(200, { data: [] }));
    const result = await service(model(), transport, {
      get: async () => 'bad\nvalue',
    }, async () => [{ address: '93.184.216.34', family: 4 }])
      .testConnection({ modelConfigId: modelId });
    await expectCode(result, 'CREDENTIAL_UNAVAILABLE');
    expect(calls).toHaveLength(0);
  });

  it('does not send authorization when no credential reference is configured', async () => {
    const store = new MemoryCredentialStore();
    const { calls, transport } = fakeTransport(() => response(200, { data: [] }));
    const result = await service(model({ credentialRef: undefined }), transport, store,
      async () => [{ address: '93.184.216.34', family: 4 }])
      .testConnection({ modelConfigId: modelId });
    expect(result.ok).toBe(true);
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it('rejects a private DNS answer before credential or provider work', async () => {
    const store = new MemoryCredentialStore();
    await store.put(credentialRef, secret);
    const { calls, transport } = fakeTransport(() => response(200, { data: [] }));
    const result = await service(model(), transport, store,
      async () => [{ address: '10.0.0.1', family: 4 }])
      .testConnection({ modelConfigId: modelId });
    await expectCode(result, 'ENDPOINT_REJECTED');
    expect(calls).toHaveLength(0);
  });

  it.each([
    [401, 'PROVIDER_AUTH_FAILED'],
    [500, 'PROVIDER_UNAVAILABLE'],
    [302, 'ENDPOINT_REJECTED'],
  ])('maps provider HTTP %s to %s', async (status, code) => {
    const store = new MemoryCredentialStore();
    await store.put(credentialRef, secret);
    const { transport } = fakeTransport(() => response(status, {}));
    await expectCode(await service(model(), transport, store,
      async () => [{ address: '93.184.216.34', family: 4 }])
      .testConnection({ modelConfigId: modelId }), code);
  });

  it('maps transport and provider failures to fixed public codes', async () => {
    const store = new MemoryCredentialStore();
    await store.put(credentialRef, secret);
    for (const [failure, code] of [
      [new HttpTransportError('TIMEOUT'), 'PROVIDER_TIMEOUT'],
      [new HttpTransportError('CANCELLED'), 'PROVIDER_CANCELLED'],
      [new HttpTransportError('NETWORK'), 'PROVIDER_UNAVAILABLE'],
      [new ProviderFailure('RESPONSE_INVALID'), 'PROVIDER_RESPONSE_INVALID'],
    ] as const) {
      const { transport } = fakeTransport(() => { throw failure; });
      await expectCode(await service(model(), transport, store,
        async () => [{ address: '93.184.216.34', family: 4 }])
        .testConnection({ modelConfigId: modelId }), code);
    }
  });

  it('does not call the provider when the caller is already cancelled', async () => {
    const store = new MemoryCredentialStore();
    await store.put(credentialRef, secret);
    const { calls, transport } = fakeTransport(() => response(200, { data: [] }));
    const controller = new AbortController();
    controller.abort();
    const result = await service(model(), transport, store,
      async () => [{ address: '93.184.216.34', family: 4 }])
      .testConnection({ modelConfigId: modelId }, controller.signal);
    await expectCode(result, 'PROVIDER_CANCELLED');
    expect(calls).toHaveLength(0);
  });

  it('does not leak the credential in any failure result', async () => {
    const store = new MemoryCredentialStore();
    await store.put(credentialRef, secret);
    const { transport } = fakeTransport(() => {
      throw new Error(`raw failure with ${secret}`);
    });
    const result = await service(model(), transport, store,
      async () => [{ address: '93.184.216.34', family: 4 }])
      .testConnection({ modelConfigId: modelId });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(secret);
    if (!result.ok) expect(result.error.message).not.toContain(secret);
  });
});

describe('ProviderConnectionService with a local Ollama endpoint', () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
      server.close(() => resolve());
    })));
  });

  async function start(handler: RequestListener): Promise<number> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    return (server.address() as AddressInfo).port;
  }

  function ollamaService(port: number, timeoutMs = 1000): ProviderConnectionService {
    const ollama = model({
      providerType: 'ollama',
      baseUrl: `http://localhost:${port}`,
      modelName: 'llama-test',
      credentialRef: undefined,
    });
    return new ProviderConnectionService(
      lookup(ollama),
      new MemoryCredentialStore(),
      createProviderMap(new NodeHttpTransport()),
      {
        now: () => now,
        timeoutMs,
        resolveEndpoint: (input) => realResolveEndpoint({
          ...input, resolver: async () => [{ address: '127.0.0.1', family: 4 }],
        }),
      },
    );
  }

  it('performs a real pinned loopback request through the adapter and transport', async () => {
    let requests = 0;
    const port = await start((incoming, outgoing) => {
      requests += 1;
      expect(incoming.url).toBe('/api/tags');
      outgoing.writeHead(200, { 'Content-Type': 'application/json' });
      outgoing.end(JSON.stringify({ models: [] }));
    });
    const result = await ollamaService(port).testConnection({ modelConfigId: modelId });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data).toMatchObject({
      providerType: 'ollama', modelName: 'llama-test', checkedAt: now,
    });
    expect(requests).toBe(1);
  });

  it('times out a real stalled loopback request', async () => {
    const port = await start(() => {
      // Intentionally never respond.
    });
    const result = await ollamaService(port, 30).testConnection({ modelConfigId: modelId });
    await expectCode(result, 'PROVIDER_TIMEOUT');
  });

  it('cancels a real in-flight loopback request', async () => {
    const port = await start(() => {
      // Intentionally never respond.
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const result = await ollamaService(port).testConnection(
      { modelConfigId: modelId }, controller.signal,
    );
    await expectCode(result, 'PROVIDER_CANCELLED');
  });
});