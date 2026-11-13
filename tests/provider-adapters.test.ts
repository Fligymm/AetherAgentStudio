import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import type { ResolvedEndpoint } from '../src/electron/main/providers/endpoint-policy';
import {
  HttpTransportError, type HttpRequest, type HttpResponse, type HttpTransport,
} from '../src/electron/main/providers/http-transport';
import {
  OllamaProvider, OpenAiCompatibleProvider,
} from '../src/electron/main/providers/provider-adapters';
import {
  ProviderFailure, type ProviderInvocationRequest, type ProviderTestRequest,
} from '../src/electron/main/providers/provider';
import { MODEL_INVOCATION_LIMITS } from '../src/shared/model-invocation';

const secret = 'sk-test-provider-secret';

function endpoint(url: string): ResolvedEndpoint {
  return {
    url: new URL(url),
    hostname: new URL(url).hostname,
    addresses: [{ address: '93.184.216.34', family: 4 }],
  };
}

function providerRequest(overrides: Partial<ProviderTestRequest> = {}): ProviderTestRequest {
  return {
    providerType: 'openai-compatible',
    modelName: 'gpt-test',
    endpoint: endpoint('https://api.example.com/v1'),
    timeoutMs: 1000,
    ...overrides,
  };
}

function invocationRequest(
  overrides: Partial<ProviderInvocationRequest> = {},
): ProviderInvocationRequest {
  return {
    ...providerRequest(),
    prompt: 'Reply with AETHER_OK.',
    ...overrides,
  };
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

function json(status: number, value: unknown): HttpResponse {
  return { status, body: Buffer.from(JSON.stringify(value), 'utf8') };
}

async function expectProviderFailure(
  operation: Promise<unknown>, code: string,
): Promise<void> {
  try {
    await operation;
    throw new Error('Expected provider failure.');
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderFailure);
    expect((error as ProviderFailure).code).toBe(code);
  }
}

describe('OpenAI-compatible provider', () => {
  it('probes /models with a bearer credential and validates the list shape', async () => {
    const { calls, transport } = fakeTransport(() => json(200, { data: [{ id: 'gpt-test' }] }));
    await new OpenAiCompatibleProvider(transport).testConnection(providerRequest({
      credential: secret,
    }));
    expect(calls).toHaveLength(1);
    expect(calls[0].url.toString()).toBe('https://api.example.com/v1/models');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${secret}`);
    expect(calls[0].headers.Host).toBeUndefined();
    expect(calls[0].addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
    expect(calls[0].maxResponseBytes).toBe(256 * 1024);
  });

  it('omits authorization when no credential is configured', async () => {
    const { calls, transport } = fakeTransport(() => json(200, { data: [] }));
    await new OpenAiCompatibleProvider(transport).testConnection(providerRequest());
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it.each([
    [401, 'AUTH_FAILED'],
    [403, 'AUTH_FAILED'],
    [302, 'ENDPOINT_REJECTED'],
    [400, 'PROVIDER_UNAVAILABLE'],
    [404, 'PROVIDER_UNAVAILABLE'],
    [429, 'PROVIDER_UNAVAILABLE'],
    [500, 'PROVIDER_UNAVAILABLE'],
  ])('maps HTTP %s to %s', async (status, code) => {
    const { transport } = fakeTransport(() => json(status, {}));
    await expectProviderFailure(
      new OpenAiCompatibleProvider(transport).testConnection(providerRequest()),
      code,
    );
  });

  it('posts a bounded one-shot chat request with the saved model and credential', async () => {
    const { calls, transport } = fakeTransport(() => json(200, {
      choices: [{ message: { content: 'AETHER_OK' } }],
    }));
    const result = await new OpenAiCompatibleProvider(transport).invoke(
      invocationRequest({ credential: secret }),
    );
    expect(result).toEqual({ text: 'AETHER_OK', truncated: false });
    expect(calls[0].url.toString()).toBe('https://api.example.com/v1/chat/completions');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${secret}`);
    expect(calls[0].headers['Content-Type']).toBe('application/json');
    expect(calls[0].headers['Content-Length']).toBeUndefined();
    const body = JSON.parse(calls[0].body?.toString('utf8') ?? '{}');
    expect(body).toEqual({
      model: 'gpt-test',
      messages: [{ role: 'user', content: 'Reply with AETHER_OK.' }],
      max_tokens: MODEL_INVOCATION_LIMITS.maxOutputTokens,
      stream: false,
    });
  });

  it('rejects malformed or blank chat responses and fails closed on auth errors', async () => {
    for (const body of [
      {}, { choices: [] }, { choices: [{ message: { content: '' } }] },
      { choices: [{ message: { content: '   ' } }] },
      { choices: [{ message: { content: 42 } }] },
    ]) {
      const { transport } = fakeTransport(() => json(200, body));
      await expectProviderFailure(
        new OpenAiCompatibleProvider(transport).invoke(invocationRequest()),
        'RESPONSE_INVALID',
      );
    }
    const { transport } = fakeTransport(() => json(401, { error: 'raw provider detail' }));
    await expectProviderFailure(
      new OpenAiCompatibleProvider(transport).invoke(invocationRequest()),
      'AUTH_FAILED',
    );
  });

  it('truncates an oversized valid chat response to the public limit', async () => {
    const content = 'x'.repeat(MODEL_INVOCATION_LIMITS.responseChars + 10);
    const { transport } = fakeTransport(() => json(200, {
      choices: [{ message: { content } }],
    }));
    const result = await new OpenAiCompatibleProvider(transport).invoke(invocationRequest());
    expect(result).toEqual({
      text: content.slice(0, MODEL_INVOCATION_LIMITS.responseChars), truncated: true,
    });
  });

  it('rejects invalid JSON and invalid list payloads', async () => {
    const invalidJson = fakeTransport(() => ({
      status: 200, body: Buffer.from('{not-json', 'utf8'),
    }));
    await expectProviderFailure(
      new OpenAiCompatibleProvider(invalidJson.transport).testConnection(providerRequest()),
      'RESPONSE_INVALID',
    );
    for (const body of [{}, { data: 'not-an-array' }, null, []]) {
      const { transport } = fakeTransport(() => json(200, body));
      await expectProviderFailure(
        new OpenAiCompatibleProvider(transport).testConnection(providerRequest()),
        'RESPONSE_INVALID',
      );
    }
  });

  it.each([
    ['TIMEOUT', 'TIMEOUT'],
    ['CANCELLED', 'CANCELLED'],
    ['NETWORK', 'PROVIDER_UNAVAILABLE'],
    ['RESPONSE_TOO_LARGE', 'RESPONSE_INVALID'],
  ] as const)('maps transport %s to %s', async (transportCode, providerCode) => {
    const { transport } = fakeTransport(() => {
      throw new HttpTransportError(transportCode);
    });
    await expectProviderFailure(
      new OpenAiCompatibleProvider(transport).testConnection(providerRequest()),
      providerCode,
    );
  });
});

describe('Ollama provider', () => {
  const ollamaEndpoint = endpoint('http://localhost:11434');
  const ollamaRequest = (overrides: Partial<ProviderTestRequest> = {}) => providerRequest({
    providerType: 'ollama',
    modelName: 'llama-test',
    endpoint: ollamaEndpoint,
    ...overrides,
  });

  it('probes /api/tags and never sends a credential to Ollama', async () => {
    const { calls, transport } = fakeTransport(() => json(200, { models: [{ name: 'llama-test' }] }));
    await new OllamaProvider(transport).testConnection(ollamaRequest({ credential: secret }));
    expect(calls[0].url.toString()).toBe('http://localhost:11434/api/tags');
    expect(calls[0].headers.Authorization).toBeUndefined();
  });

  it('posts a bounded Ollama chat request and never sends a credential', async () => {
    const { calls, transport } = fakeTransport(() => json(200, {
      message: { content: 'AETHER_OK' }, done: true,
    }));
    const request = invocationRequest({ ...ollamaRequest(), credential: secret });
    const result = await new OllamaProvider(transport).invoke(request);
    expect(result).toEqual({ text: 'AETHER_OK', truncated: false });
    expect(calls[0].url.toString()).toBe('http://localhost:11434/api/chat');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(JSON.parse(calls[0].body?.toString('utf8') ?? '{}')).toEqual({
      model: 'llama-test',
      messages: [{ role: 'user', content: 'Reply with AETHER_OK.' }],
      stream: false,
      options: { num_predict: MODEL_INVOCATION_LIMITS.maxOutputTokens },
    });
  });

  it('rejects malformed Ollama chat responses and non-success statuses', async () => {
    for (const body of [{}, { message: {} }, { message: { content: '' } },
      { message: { content: null } }]) {
      const { transport } = fakeTransport(() => json(200, body));
      await expectProviderFailure(
        new OllamaProvider(transport).invoke(
          invocationRequest({ ...ollamaRequest() }),
        ),
        'RESPONSE_INVALID',
      );
    }
    const { transport } = fakeTransport(() => json(500, { error: 'private detail' }));
    await expectProviderFailure(
      new OllamaProvider(transport).invoke(invocationRequest({ ...ollamaRequest() })),
      'PROVIDER_UNAVAILABLE',
    );
  });

  it('rejects invalid tags payloads and non-success statuses', async () => {
    for (const body of [{}, { models: 'not-an-array' }, null]) {
      const { transport } = fakeTransport(() => json(200, body));
      await expectProviderFailure(
        new OllamaProvider(transport).testConnection(ollamaRequest()),
        'RESPONSE_INVALID',
      );
    }
    for (const [status, code] of [
      [401, 'AUTH_FAILED'], [302, 'ENDPOINT_REJECTED'], [500, 'PROVIDER_UNAVAILABLE'],
    ] as const) {
      const { transport } = fakeTransport(() => json(status, {}));
      await expectProviderFailure(
        new OllamaProvider(transport).testConnection(ollamaRequest()), code,
      );
    }
  });
});