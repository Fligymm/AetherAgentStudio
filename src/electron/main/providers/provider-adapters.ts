import { Buffer } from 'node:buffer';
import { z } from 'zod';
import {
  MODEL_INVOCATION_LIMITS, modelToolCallArgumentsSchema, modelToolCallIdSchema,
  modelToolNameSchema, type ModelToolCall, type ModelToolDefinition,
} from '../../../shared/model-invocation.js';
import {
  HttpTransportError, type HttpTransport, type HttpResponse,
} from './http-transport.js';
import {
  MAX_PROVIDER_RESPONSE_BYTES, ProviderFailure,
  type ModelProvider, type ProviderInvocationRequest, type ProviderInvocationResult,
  type ProviderMap, type ProviderTestRequest,
} from './provider.js';

const openAiModelsSchema = z.object({ data: z.array(z.unknown()) });
const ollamaTagsSchema = z.object({ models: z.array(z.unknown()) });

/**
 * Only the bounded text and tool-call projection is parsed. Extra provider
 * fields are stripped and never leave the adapter.
 */
const openAiToolCallSchema = z.object({
  id: modelToolCallIdSchema.optional(),
  function: z.object({
    name: modelToolNameSchema,
    arguments: modelToolCallArgumentsSchema,
  }),
});
const openAiChatSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string().nullable().optional(),
      tool_calls: z.array(openAiToolCallSchema)
        .max(MODEL_INVOCATION_LIMITS.toolCalls)
        .nullable()
        .optional(),
    }),
  })).min(1),
});
const ollamaToolCallSchema = z.object({
  id: modelToolCallIdSchema.optional(),
  function: z.object({
    name: modelToolNameSchema,
    arguments: z.unknown(),
  }),
});
const ollamaChatSchema = z.object({
  message: z.object({
    content: z.string().nullable().optional(),
    tool_calls: z.array(ollamaToolCallSchema)
      .max(MODEL_INVOCATION_LIMITS.toolCalls)
      .nullable()
      .optional(),
  }),
});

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

async function postJson(
  transport: HttpTransport,
  request: ProviderInvocationRequest,
  url: URL,
  headers: Readonly<Record<string, string>>,
  body: unknown,
): Promise<HttpResponse> {
  const serialized = Buffer.from(JSON.stringify(body), 'utf8');
  try {
    return await transport.request({
      url,
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: serialized,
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

function providerTools(
  tools: readonly ModelToolDefinition[] | undefined,
): readonly unknown[] | undefined {
  if (tools === undefined || tools.length === 0) return undefined;
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

/**
 * Empty text is allowed only when at least one bounded tool call is present.
 * Text keeps the existing truncation behavior; malformed tool calls fail closed.
 */
function projectResult(
  text: string | null | undefined,
  toolCalls: readonly ModelToolCall[],
): ProviderInvocationResult {
  const value = text ?? '';
  if (value.trim().length === 0 && toolCalls.length === 0) {
    throw new ProviderFailure('RESPONSE_INVALID');
  }
  const truncated = value.length > MODEL_INVOCATION_LIMITS.responseChars;
  return {
    text: truncated ? value.slice(0, MODEL_INVOCATION_LIMITS.responseChars) : value,
    truncated,
    ...(toolCalls.length === 0
      ? {}
      : { toolCalls: toolCalls.map((call) => ({
        id: call.id,
        name: call.name,
        arguments: call.arguments,
      })) }),
  };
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

/** Ollama may return an object or a JSON string for function.arguments. */
function normalizeOllamaArguments(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return modelToolCallArgumentsSchema.safeParse(value).success ? value : undefined;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string'
      && modelToolCallArgumentsSchema.safeParse(serialized).success
      ? serialized
      : undefined;
  } catch {
    return undefined;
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

  async invoke(request: ProviderInvocationRequest): Promise<ProviderInvocationResult> {
    const url = endpointUrl(request.endpoint.url, 'chat/completions');
    const tools = providerTools(request.tools);
    const toolChoice = request.toolChoice;
    // Defense in depth: the shared schema already rejects this combination for
    // trusted Main callers, and the adapter must not send an unsatisfiable body.
    if (toolChoice === 'required' && tools === undefined) {
      throw new ProviderFailure('TOOL_CHOICE_UNSUPPORTED');
    }
    const response = await postJson(this.transport, request, url, {
      Accept: 'application/json',
      'User-Agent': 'AetherAgentStudio/0.1',
      ...(request.credential ? { Authorization: `Bearer ${request.credential}` } : {}),
    }, {
      model: request.modelName,
      messages: [{ role: 'user', content: request.prompt }],
      max_tokens: MODEL_INVOCATION_LIMITS.maxOutputTokens,
      stream: false,
      ...(tools === undefined ? {} : { tools }),
      ...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
    });
    requireSuccess(response);
    const parsed = openAiChatSchema.safeParse(parseJson(response));
    if (!parsed.success) throw new ProviderFailure('RESPONSE_INVALID');
    const message = parsed.data.choices[0]?.message;
    if (message === undefined) throw new ProviderFailure('RESPONSE_INVALID');
    const toolCalls: ModelToolCall[] = (message.tool_calls ?? []).map((call, index) => ({
      id: call.id ?? `call-${index + 1}`,
      name: call.function.name,
      arguments: call.function.arguments,
    }));
    return projectResult(message.content, toolCalls);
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

  async invoke(request: ProviderInvocationRequest): Promise<ProviderInvocationResult> {
    // Ollama's native /api/chat request schema exposes no `tool_choice` field
    // (verified against docs.ollama.com on 2026-11-17: it documents model,
    // messages, tools, format, options, think, stream and keep_alive only).
    // Silently dropping a caller-supplied choice would change its intent, so
    // every provided value fails closed instead.
    if (request.toolChoice !== undefined) {
      throw new ProviderFailure('TOOL_CHOICE_UNSUPPORTED');
    }
    const url = endpointUrl(request.endpoint.url, 'api/chat');
    const tools = providerTools(request.tools);
    const response = await postJson(this.transport, request, url, {
      Accept: 'application/json',
      'User-Agent': 'AetherAgentStudio/0.1',
    }, {
      model: request.modelName,
      messages: [{ role: 'user', content: request.prompt }],
      stream: false,
      options: { num_predict: MODEL_INVOCATION_LIMITS.maxOutputTokens },
      ...(tools === undefined ? {} : { tools }),
    });
    requireSuccess(response);
    const parsed = ollamaChatSchema.safeParse(parseJson(response));
    if (!parsed.success) throw new ProviderFailure('RESPONSE_INVALID');
    const toolCalls: ModelToolCall[] = (parsed.data.message.tool_calls ?? [])
      .map((call, index) => {
        const args = normalizeOllamaArguments(call.function.arguments);
        if (args === undefined) throw new ProviderFailure('RESPONSE_INVALID');
        return {
          id: call.id ?? `ollama-call-${index + 1}`,
          name: call.function.name,
          arguments: args,
        };
      });
    return projectResult(parsed.data.message.content, toolCalls);
  }
}

export function createProviderMap(transport: HttpTransport): ProviderMap {
  return {
    'openai-compatible': new OpenAiCompatibleProvider(transport),
    ollama: new OllamaProvider(transport),
  };
}
