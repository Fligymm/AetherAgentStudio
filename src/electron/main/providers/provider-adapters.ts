import { z } from 'zod';
import {
  HttpTransportError, type HttpTransport, type HttpResponse,
} from './http-transport.js';
import {
  MAX_PROVIDER_RESPONSE_BYTES, ProviderFailure,
  type ModelProvider, type ProviderMap, type ProviderTestRequest,
} from './provider.js';

const openAiModelsSchema = z.object({ data: z.array(z.unknown()) });
const ollamaTagsSchema = z.object({ models: z.array(z.unknown()) });

function endpointUrl(baseUrl: URL, relativePath: string): URL {
  const value = baseUrl.href;
  return new URL(relativePath, value.endsWith('/') ? value : `${value}/`);
}

function mapTransportFailure(error: unknown): never {
  if (error instanceof HttpTransportError) {
    switch (error.code) {
      case 'TIMEOUT': throw new ProviderFailure('TIMEOUT');
      case 'CANCELLED': throw new ProviderFailure('CANCELLED');
      case 'RESPONSE_TOO_LARGE': throw new ProviderFailure('RESPONSE_INVALID');
      case 'NETWORK': throw new ProviderFailure('PROVIDER_UNAVAILABLE');
    }
  }
  throw new ProviderFailure('PROVIDER_UNAVAILABLE');
}

async function get(
  transport: HttpTransport,
  request: ProviderTestRequest,
  url: URL,
  headers: Readonly<Record<string, string>>,
): Promise<HttpResponse> {
  try {
    return await transport.request({
      url,
      method: 'GET',
      headers,
      addresses: request.endpoint.addresses,
      timeoutMs: request.timeoutMs,
      maxResponseBytes: MAX_PROVIDER_RESPONSE_BYTES,
      ...(request.signal ? { signal: request.signal } : {}),
    });
  } catch (error) {
    if (error instanceof ProviderFailure) throw error;
    return mapTransportFailure(error);
  }
}

function requireSuccess(response: HttpResponse): void {
  if (response.status === 401 || response.status === 403) {
    throw new ProviderFailure('AUTH_FAILED');
  }
  if (response.status >= 300 && response.status < 400) {
    throw new ProviderFailure('ENDPOINT_REJECTED');
  }
  if (response.status === 429 || response.status >= 500) {
    throw new ProviderFailure('PROVIDER_UNAVAILABLE');
  }
  if (response.status < 200 || response.status >= 300) {
    throw new ProviderFailure('PROVIDER_UNAVAILABLE');
  }
}

function parseJson(response: HttpResponse): unknown {
  try {
    return JSON.parse(response.body.toString('utf8')) as unknown;
  } catch {
    throw new ProviderFailure('RESPONSE_INVALID');
  }
}

/** OpenAI-compatible `/models` probe. No chat/completions request is sent. */
export class OpenAiCompatibleProvider implements ModelProvider {
  readonly providerType = 'openai-compatible' as const;

  constructor(private readonly transport: HttpTransport) {}

  async testConnection(request: ProviderTestRequest): Promise<void> {
    const url = endpointUrl(request.endpoint.url, 'models');
    const response = await get(this.transport, request, url, {
      Accept: 'application/json',
      'User-Agent': 'AetherAgentStudio/0.1',
      ...(request.credential ? { Authorization: `Bearer ${request.credential}` } : {}),
    });
    requireSuccess(response);
    const parsed = openAiModelsSchema.safeParse(parseJson(response));
    if (!parsed.success) throw new ProviderFailure('RESPONSE_INVALID');
  }
}

/** Ollama `/api/tags` probe. No generation request is sent. */
export class OllamaProvider implements ModelProvider {
  readonly providerType = 'ollama' as const;

  constructor(private readonly transport: HttpTransport) {}

  async testConnection(request: ProviderTestRequest): Promise<void> {
    const url = endpointUrl(request.endpoint.url, 'api/tags');
    const response = await get(this.transport, request, url, {
      Accept: 'application/json',
      'User-Agent': 'AetherAgentStudio/0.1',
    });
    requireSuccess(response);
    const parsed = ollamaTagsSchema.safeParse(parseJson(response));
    if (!parsed.success) throw new ProviderFailure('RESPONSE_INVALID');
  }
}

export function createProviderMap(transport: HttpTransport): ProviderMap {
  return {
    'openai-compatible': new OpenAiCompatibleProvider(transport),
    ollama: new OllamaProvider(transport),
  };
}