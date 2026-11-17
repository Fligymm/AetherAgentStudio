import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelInvocationService } from '../src/electron/main/services/model-invocation-service';
import { createProviderMap } from '../src/electron/main/providers/provider-adapters';
import { NodeHttpTransport } from '../src/electron/main/providers/http-transport';
import { EndpointPolicyError, resolveEndpoint } from '../src/electron/main/providers/endpoint-policy';
import type { CredentialStore } from '../src/electron/main/providers/credential-store';
import type {
  ProviderInvocationRequest, ProviderInvocationResult, ProviderMap,
} from '../src/electron/main/providers/provider';
import type { ModelConfig } from '../src/shared/model-config';
import { failure, type ErrorCode } from '../src/shared/result';
import {
  MODEL_INVOCATION_LIMITS, type ModelToolDefinition,
} from '../src/shared/model-invocation';

const id = '00000000-0000-4000-8000-000000000001';
const credentialRef = 'credential:00000000-0000-4000-8000-000000000002';

const normalizeTool: ModelToolDefinition = {
  name: 'text.normalize',
  description: 'Normalize a bounded text value.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
};

function model(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    id,
    version: 1,
    name: 'Local candidate',
    providerType: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'qwen2.5:3b',
    capabilities: { streaming: false, toolCalling: false },
    createdAt: '2026-11-13T01:00:00.000Z',
    updatedAt: '2026-11-13T01:00:00.000Z',
    ...overrides,
  };
}

function credentials(secret: string | undefined = undefined): Pick<CredentialStore, 'get'> {
  return {
    get: vi.fn(async () => secret),
  };
}

const loopbackAddress = { address: '127.0.0.1', family: 4 as const };
const publicAddress = { address: '203.0.113.10', family: 4 as const };

function resolved(baseUrl: string, addresses = [loopbackAddress]) {
  const url = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  return { url, hostname: url.hostname, addresses };
}

function providers(
  invoke: (request: ProviderInvocationRequest) => Promise<ProviderInvocationResult>
    = async () => ({ text: 'unused', truncated: false }),
): ProviderMap {
  return {
    'openai-compatible': {
      providerType: 'openai-compatible', testConnection: vi.fn(), invoke,
    },
    ollama: { providerType: 'ollama', testConnection: vi.fn(), invoke },
  };
}

function serviceFor(saved: ModelConfig, store = credentials()) {
  return new ModelInvocationService(
    { findModel: (modelId) => modelId === saved.id ? saved : undefined },
    store,
    createProviderMap(new NodeHttpTransport()),
    {
      now: () => '2026-11-13T03:04:05.000Z',
      resolveEndpoint: async ({ baseUrl }) => resolved(baseUrl),
    },
  );
}

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  while (servers.length > 0) servers.pop()?.close();
});

async function loopbackServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port.');
  return address.port;
}

describe('model invocation service', () => {
  it('invokes a saved Ollama model and returns only the bounded projection', async () => {
    const saved = model();
    const calls: unknown[] = [];
    const service = new ModelInvocationService(
      { findModel: () => saved },
      credentials(),
      createProviderMap({
        async request(input) {
          calls.push(input);
          return {
            status: 200,
            headers: {},
            body: Buffer.from(JSON.stringify({ message: { content: 'AETHER_OK' } })),
          };
        },
      }),
      {
        now: () => '2026-11-13T03:04:05.000Z',
        resolveEndpoint: async ({ baseUrl }) => resolved(baseUrl),
      },
    );
    const result = await service.invoke({ modelConfigId: id, prompt: 'Reply AETHER_OK.' });
    expect(result).toEqual({ ok: true, data: {
      providerType: 'ollama', modelName: 'qwen2.5:3b', text: 'AETHER_OK',
      truncated: false, latencyMs: expect.any(Number),
      completedAt: '2026-11-13T03:04:05.000Z',
    } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(JSON.parse((calls[0] as { body: Buffer }).body.toString('utf8')))
      .toMatchObject({ model: 'qwen2.5:3b', stream: false,
        messages: [{ role: 'user', content: 'Reply AETHER_OK.' }] });
  });

  it('passes tools to the provider and projects bounded tool calls', async () => {
    const saved = model();
    const invoke = vi.fn(async () => ({
      text: '',
      truncated: false,
      toolCalls: [{
        id: 'call_1', name: 'text.normalize', arguments: '{"text":"Hello"}',
      }],
    }));
    const service = new ModelInvocationService(
      { findModel: () => saved },
      credentials(),
      providers(invoke),
      {
        now: () => '2026-11-13T03:04:05.000Z',
        resolveEndpoint: async ({ baseUrl }) => resolved(baseUrl),
      },
    );
    expect(await service.invoke({
      modelConfigId: id, prompt: 'Use a tool if needed.', tools: [normalizeTool],
    })).toEqual({ ok: true, data: {
      providerType: 'ollama', modelName: 'qwen2.5:3b', text: '',
      truncated: false, latencyMs: expect.any(Number),
      completedAt: '2026-11-13T03:04:05.000Z',
      toolCalls: [{
        id: 'call_1', name: 'text.normalize', arguments: '{"text":"Hello"}',
      }],
    } });
    expect(invoke).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tools: [normalizeTool],
    }));
  });

  it('forwards a validated toolChoice and rejects required without tools', async () => {
    const saved = model();
    const invoke = vi.fn<
      (request: ProviderInvocationRequest) => Promise<ProviderInvocationResult>
    >(async () => ({
      text: 'AETHER_OK',
      truncated: false,
    }));
    const service = new ModelInvocationService(
      { findModel: () => saved },
      credentials(),
      providers(invoke),
      {
        now: () => '2026-11-13T03:04:05.000Z',
        resolveEndpoint: async ({ baseUrl }) => resolved(baseUrl),
      },
    );
    expect(await service.invoke({
      modelConfigId: id, prompt: 'Use a tool.', tools: [normalizeTool],
    })).toMatchObject({ ok: true });
    const withoutChoice = invoke.mock.calls.at(-1)?.[0];
    expect(withoutChoice).toMatchObject({ tools: [normalizeTool] });
    expect(withoutChoice).not.toHaveProperty('toolChoice');

    expect(await service.invoke({
      modelConfigId: id,
      prompt: 'Use a tool.',
      tools: [normalizeTool],
      toolChoice: 'required',
    })).toMatchObject({ ok: true });
    expect(invoke).toHaveBeenLastCalledWith(expect.objectContaining({
      tools: [normalizeTool],
      toolChoice: 'required',
    }));

    expect(await service.invoke({
      modelConfigId: id, prompt: 'hello', toolChoice: 'none',
    })).toMatchObject({ ok: true });
    const withoutTools = invoke.mock.calls.at(-1)?.[0];
    expect(withoutTools).toMatchObject({ toolChoice: 'none' });
    expect(withoutTools).not.toHaveProperty('tools');

    const invalidInvoke = vi.fn<
      (request: ProviderInvocationRequest) => Promise<ProviderInvocationResult>
    >(async () => ({
      text: 'unused',
      truncated: false,
    }));
    const invalidService = new ModelInvocationService(
      { findModel: () => saved },
      credentials(),
      providers(invalidInvoke),
      { resolveEndpoint: async ({ baseUrl }) => resolved(baseUrl) },
    );
    expect(await invalidService.invoke({
      modelConfigId: id, prompt: 'hello', toolChoice: 'required',
    })).toEqual(failure('VALIDATION_ERROR'));
    expect(invalidInvoke).not.toHaveBeenCalled();
  });

  it('maps unsupported Ollama tool_choice to a fixed failure without a request', async () => {
    const calls: unknown[] = [];
    const service = new ModelInvocationService(
      { findModel: () => model() },
      credentials(),
      createProviderMap({
        async request(input) {
          calls.push(input);
          return {
            status: 200,
            headers: {},
            body: Buffer.from(JSON.stringify({ message: { content: 'AETHER_OK' } })),
          };
        },
      }),
      { resolveEndpoint: async () => resolved('http://127.0.0.1:11434/') },
    );
    expect(await service.invoke({
      modelConfigId: id, prompt: 'hello', toolChoice: 'auto',
    })).toEqual(failure('VALIDATION_ERROR'));
    expect(calls).toHaveLength(0);
  });

  it('sends tools through the OpenAI-compatible adapter without raw provider data', async () => {
    const saved = model({
      providerType: 'openai-compatible',
      baseUrl: 'https://api.example.test/v1',
      modelName: 'test-model',
      credentialRef,
    });
    const store = credentials('sk-test-secret');
    const calls: unknown[] = [];
    const service = new ModelInvocationService(
      { findModel: () => saved },
      store,
      createProviderMap({
        async request(input) {
          calls.push(input);
          return {
            status: 200,
            headers: {},
            body: Buffer.from(JSON.stringify({ choices: [{ message: {
              content: null,
              tool_calls: [{
                id: 'call_1',
                type: 'function',
                function: { name: 'text.normalize', arguments: '{"text":"Hi"}' },
                provider_secret: 'raw-provider-detail',
              }],
            } }] })),
          };
        },
      }),
      { resolveEndpoint: async () => resolved('https://api.example.test/v1/', [publicAddress]) },
    );
    const result = await service.invoke({
      modelConfigId: id, prompt: 'Use a tool.', tools: [normalizeTool],
    });
    expect(result).toMatchObject({ ok: true, data: {
      providerType: 'openai-compatible', modelName: 'test-model', text: '',
      toolCalls: [{
        id: 'call_1', name: 'text.normalize', arguments: '{"text":"Hi"}',
      }],
    } });
    const body = JSON.parse((calls[0] as { body: Buffer }).body.toString('utf8'));
    expect(body.tools).toEqual([{
      type: 'function',
      function: {
        name: 'text.normalize',
        description: 'Normalize a bounded text value.',
        parameters: normalizeTool.inputSchema,
      },
    }]);
    expect(JSON.stringify(result)).not.toContain('raw-provider-detail');
    expect(JSON.stringify(result)).not.toContain('sk-test-secret');
  });

  it('rejects malformed provider tool calls without leaking raw data', async () => {
    const saved = model();
    for (const toolCalls of [
      [{ id: 'call_1', name: 'text.normalize', arguments: 'not-json' }],
      [{ id: 'call_1', name: 'text.normalize', arguments: '[]' }],
      [{ id: 'call_1', name: 'text.normalize',
        arguments: 'x'.repeat(MODEL_INVOCATION_LIMITS.toolArgumentsChars + 1) }],
      [{ id: 'bad id', name: 'text.normalize', arguments: '{"text":"Hi"}' }],
      Array.from({ length: MODEL_INVOCATION_LIMITS.toolCalls + 1 }, (_, index) => ({
        id: `call_${index}`, name: 'text.normalize', arguments: '{"text":"Hi"}',
      })),
    ]) {
      const service = new ModelInvocationService(
        { findModel: () => saved },
        credentials(),
        providers(async () => ({ text: '', truncated: false, toolCalls })),
        { resolveEndpoint: async ({ baseUrl }) => resolved(baseUrl) },
      );
      const result = await service.invoke({ modelConfigId: id, prompt: 'Use a tool.' });
      expect(result).toEqual(failure('PROVIDER_RESPONSE_INVALID'));
      expect(JSON.stringify(result)).not.toContain('not-json');
    }
  });

  it('uses a saved credential for an OpenAI-compatible invocation without returning it', async () => {
    const saved = model({
      providerType: 'openai-compatible',
      baseUrl: 'https://api.example.test/v1',
      modelName: 'test-model',
      credentialRef,
    });
    const store = credentials('sk-test-secret');
    const calls: unknown[] = [];
    const service = new ModelInvocationService(
      { findModel: () => saved },
      store,
      createProviderMap({
        async request(input) {
          calls.push(input);
          return {
            status: 200,
            headers: {},
            body: Buffer.from(JSON.stringify({ choices: [{ message: { content: 'Hello' } }] })),
          };
        },
      }),
      { resolveEndpoint: async () => resolved('https://api.example.test/v1/', [publicAddress]) },
    );
    const result = await service.invoke({ modelConfigId: id, prompt: 'Say hello.' });
    expect(result).toMatchObject({ ok: true, data: {
      providerType: 'openai-compatible', modelName: 'test-model', text: 'Hello',
      truncated: false,
    } });
    expect(store.get).toHaveBeenCalledExactlyOnceWith(credentialRef);
    expect(calls[0]).toMatchObject({
      headers: { Authorization: 'Bearer sk-test-secret' },
    });
    expect(JSON.stringify(result)).not.toContain('sk-test-secret');
    expect(JSON.stringify(result)).not.toContain('api.example.test');
  });

  it('maps invalid requests, missing models and unavailable credentials to fixed errors', async () => {
    const saved = model({ credentialRef });
    const service = serviceFor(saved, credentials(undefined));
    expect(await service.invoke({ modelConfigId: id, prompt: '' }))
      .toEqual(failure('VALIDATION_ERROR'));
    expect(await service.invoke({ modelConfigId: '00000000-0000-4000-8000-000000000099',
      prompt: 'hello' })).toEqual(failure('NOT_FOUND'));
    expect(await service.invoke({ modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('CREDENTIAL_UNAVAILABLE'));
  });

  it('rejects a blank provider projection and an oversized provider result', async () => {
    const blank = new ModelInvocationService(
      { findModel: () => model() },
      credentials(),
      createProviderMap({
        async request() {
          return {
            status: 200,
            headers: {},
            body: Buffer.from(JSON.stringify({ message: { content: '   ' } })),
          };
        },
      }),
      { resolveEndpoint: async () => resolved('http://127.0.0.1:11434/') },
    );
    expect(await blank.invoke({ modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('PROVIDER_RESPONSE_INVALID'));

    const oversized = new ModelInvocationService(
      { findModel: () => model() },
      credentials(),
      providers(async () => ({
        text: 'x'.repeat(MODEL_INVOCATION_LIMITS.responseChars + 1), truncated: false,
      })),
      { resolveEndpoint: async () => resolved('http://127.0.0.1:11434/') },
    );
    expect(await oversized.invoke({ modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('PROVIDER_RESPONSE_INVALID'));
  });

  it('maps provider auth, malformed response and transport failures without raw detail', async () => {
    const cases: Array<[number, string, string]> = [
      [401, '{}', 'PROVIDER_AUTH_FAILED'],
      [403, '{}', 'PROVIDER_AUTH_FAILED'],
      [200, '{"message":"not-json-shape"}', 'PROVIDER_RESPONSE_INVALID'],
      [200, 'private provider body', 'PROVIDER_RESPONSE_INVALID'],
    ];
    for (const [status, body, code] of cases) {
      const service = new ModelInvocationService(
        { findModel: () => model() },
        credentials(),
        createProviderMap({
          async request() {
            return { status, headers: {}, body: Buffer.from(body) };
          },
        }),
        { resolveEndpoint: async () => resolved('http://127.0.0.1:11434/') },
      );
      const result = await service.invoke({ modelConfigId: id, prompt: 'hello' });
      expect(result).toEqual(failure(code as ErrorCode));
      expect(JSON.stringify(result)).not.toContain('private provider body');
    }
  });

  it('returns PROVIDER_TIMEOUT when the local server does not answer', async () => {
    const port = await loopbackServer(() => {
      // Intentionally never respond.
    });
    const saved = model({ baseUrl: `http://127.0.0.1:${port}` });
    const service = new ModelInvocationService(
      { findModel: () => saved },
      credentials(),
      createProviderMap(new NodeHttpTransport()),
      { resolveEndpoint, timeoutMs: 50 },
    );
    expect(await service.invoke({ modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('PROVIDER_TIMEOUT'));
  });

  it('returns PROVIDER_CANCELLED and aborts an in-flight local request', async () => {
    let observedAbort = false;
    const port = await loopbackServer((request) => {
      request.on('close', () => { observedAbort = true; });
      // Intentionally never respond.
    });
    const saved = model({ baseUrl: `http://127.0.0.1:${port}` });
    const service = new ModelInvocationService(
      { findModel: () => saved },
      credentials(),
      createProviderMap(new NodeHttpTransport()),
      { resolveEndpoint, timeoutMs: 5000 },
    );
    const controller = new AbortController();
    const pending = service.invoke({ modelConfigId: id, prompt: 'hello' }, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    expect(await pending).toEqual(failure('PROVIDER_CANCELLED'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(observedAbort).toBe(true);
  });

  it('does not call a provider when already aborted', async () => {
    const invoke = vi.fn();
    const service = new ModelInvocationService(
      { findModel: () => model() },
      credentials(),
      providers(invoke),
      { resolveEndpoint: async () => resolved('http://127.0.0.1:11434/') },
    );
    const controller = new AbortController();
    controller.abort();
    expect(await service.invoke({ modelConfigId: id, prompt: 'hello' }, controller.signal))
      .toEqual(failure('PROVIDER_CANCELLED'));
    expect(invoke).not.toHaveBeenCalled();
  });

  it('maps an endpoint policy rejection before any network call', async () => {
    const invoke = vi.fn();
    const service = new ModelInvocationService(
      { findModel: () => model() },
      credentials(),
      providers(invoke),
      { resolveEndpoint: async () => { throw new EndpointPolicyError('ENDPOINT_REJECTED'); } },
    );
    expect(await service.invoke({ modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('ENDPOINT_REJECTED'));
    expect(invoke).not.toHaveBeenCalled();
  });
});