import { describe, expect, it, vi } from 'vitest';
import {
  createModelInvocationCancelHandler, createModelInvokeHandler,
  ModelInvocationCoordinator, type ModelInvocationCoordinatorLike,
} from '../src/electron/main/ipc/model-invocation-ipc';
import type { IpcSource } from '../src/electron/main/ipc/trusted-source';
import {
  MODEL_INVOCATION_LIMITS,
  modelInvocationRequestSchema, modelInvocationResultSchema,
} from '../src/shared/model-invocation';
import {
  modelInvocationCancelIpcRequestSchema, modelInvokeIpcRequestSchema,
  modelInvokeIpcResultSchema,
} from '../src/shared/ipc';
import { failure, type Result } from '../src/shared/result';

const id = '00000000-0000-4000-8000-000000000001';
const result = {
  providerType: 'ollama' as const,
  modelName: 'qwen2.5:3b',
  text: 'AETHER_OK',
  truncated: false,
  latencyMs: 42,
  completedAt: '2026-11-13T01:00:00.000Z',
};
const success: Result<typeof result> = { ok: true, data: result };
const event = {} as IpcSource;

const tool = {
  name: 'text.normalize',
  description: 'Normalize a bounded text value.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
  },
};
const toolCall = {
  id: 'call_1',
  name: 'text.normalize',
  arguments: '{"text":"Hello"}',
};

describe('model invocation contracts', () => {
  it('accepts a bounded prompt for a saved model', () => {
    expect(modelInvocationRequestSchema.parse({
      modelConfigId: id, prompt: 'Reply with AETHER_OK.\nDo not use tools.',
    })).toEqual({
      modelConfigId: id, prompt: 'Reply with AETHER_OK.\nDo not use tools.',
    });
    expect(modelInvocationRequestSchema.safeParse({
      modelConfigId: id, prompt: 'x'.repeat(MODEL_INVOCATION_LIMITS.promptChars),
    }).success).toBe(true);
  });

  it('accepts bounded declarative tools and rejects over-limit definitions', () => {
    expect(modelInvocationRequestSchema.parse({
      modelConfigId: id, prompt: 'Use a tool if needed.', tools: [tool],
    })).toEqual({
      modelConfigId: id, prompt: 'Use a tool if needed.', tools: [tool],
    });
    expect(modelInvocationRequestSchema.safeParse({
      modelConfigId: id,
      prompt: 'Use a tool if needed.',
      tools: Array.from({ length: MODEL_INVOCATION_LIMITS.tools }, () => tool),
    }).success).toBe(true);
    for (const tools of [
      Array.from({ length: MODEL_INVOCATION_LIMITS.tools + 1 }, () => tool),
      [{ ...tool, name: 'Text Normalize' }],
      [{ ...tool, name: 'tool name' }],
      [{ ...tool, description: '' }],
      [{ ...tool, description: '   ' }],
      [{ ...tool, description: 'x'.repeat(MODEL_INVOCATION_LIMITS.toolDescriptionChars + 1) }],
      [{ ...tool, description: 'hello\u0000' }],
      [{ ...tool, inputSchema: [] }],
      [{ ...tool, inputSchema: 'not-an-object' }],
      [{ ...tool, inputSchema: { data: 'x'.repeat(MODEL_INVOCATION_LIMITS.toolInputSchemaChars) } }],
      [{ ...tool, raw: 'provider-data' }],
    ]) {
      expect(modelInvocationRequestSchema.safeParse({
        modelConfigId: id, prompt: 'Use a tool if needed.', tools,
      }).success).toBe(false);
    }
  });

  it('allows empty text only when bounded tool calls are projected', () => {
    const withToolCall = { ...result, text: '', toolCalls: [toolCall] };
    expect(modelInvocationResultSchema.parse(withToolCall)).toEqual(withToolCall);
    expect(modelInvocationResultSchema.parse({ ...result, toolCalls: [toolCall] }))
      .toEqual({ ...result, toolCalls: [toolCall] });
    for (const toolCalls of [
      Array.from({ length: MODEL_INVOCATION_LIMITS.toolCalls + 1 },
        (_, index) => ({ ...toolCall, id: `call_${index}` })),
      [{ ...toolCall, id: 'bad id' }],
      [{ ...toolCall, id: 'x'.repeat(MODEL_INVOCATION_LIMITS.toolCallIdChars + 1) }],
      [{ ...toolCall, name: 'Text Normalize' }],
      [{ ...toolCall, arguments: '[]' }],
      [{ ...toolCall, arguments: 'not-json' }],
      [{ ...toolCall, arguments: 'x'.repeat(MODEL_INVOCATION_LIMITS.toolArgumentsChars + 1) }],
      [{ ...toolCall, raw: 'provider-data' }],
      [],
    ]) {
      expect(modelInvocationResultSchema.safeParse({
        ...result, text: '', toolCalls,
      }).success).toBe(false);
    }
    expect(modelInvocationResultSchema.safeParse({
      ...result, text: '', toolCalls: undefined,
    }).success).toBe(false);
  });

  it('accepts a bounded tool choice only when satisfiable', () => {
    expect(modelInvocationRequestSchema.parse({
      modelConfigId: id, prompt: 'Use a tool.', tools: [tool], toolChoice: 'required',
    })).toEqual({
      modelConfigId: id, prompt: 'Use a tool.', tools: [tool], toolChoice: 'required',
    });
    for (const toolChoice of ['auto', 'none'] as const) {
      expect(modelInvocationRequestSchema.safeParse({
        modelConfigId: id, prompt: 'hello', toolChoice,
      }).success).toBe(true);
    }
    expect(modelInvocationRequestSchema.safeParse({
      modelConfigId: id, prompt: 'hello', tools: [tool], toolChoice: 'none',
    }).success).toBe(true);
    for (const invalid of [
      { modelConfigId: id, prompt: 'hello', toolChoice: 'required' },
      { modelConfigId: id, prompt: 'hello', toolChoice: 'required', tools: [] },
      { modelConfigId: id, prompt: 'hello', toolChoice: 'function' },
      { modelConfigId: id, prompt: 'hello', toolChoice: 'always' },
      { modelConfigId: id, prompt: 'hello', toolChoice: 'required', tools: undefined },
    ]) {
      expect(modelInvocationRequestSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('keeps the public model:invoke IPC contract tool-free', () => {
    for (const request of [
      { modelConfigId: id, prompt: 'hello', tools: [tool] },
      { modelConfigId: id, prompt: 'hello', toolChoice: 'none' },
      { modelConfigId: id, prompt: 'hello', tools: [tool], toolChoice: 'required' },
    ]) {
      expect(modelInvokeIpcRequestSchema.safeParse([request]).success).toBe(false);
    }
  });

  it('rejects blank, control-heavy, oversized and untrusted requests', () => {
    for (const invalid of [
      {}, { modelConfigId: id }, { modelConfigId: 'bad', prompt: 'hello' },
      { modelConfigId: id, prompt: '' }, { modelConfigId: id, prompt: '   ' },
      { modelConfigId: id, prompt: 'hello\u0000' },
      { modelConfigId: id, prompt: 'hello\u007f' },
      { modelConfigId: id, prompt: 'x'.repeat(MODEL_INVOCATION_LIMITS.promptChars + 1) },
      { modelConfigId: id, prompt: 'hello', systemPrompt: 'not-allowed' },
      { modelConfigId: id, prompt: 'hello', baseUrl: 'https://api.example.com' },
    ]) {
      expect(modelInvocationRequestSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('projects only bounded response text and fixed metadata', () => {
    expect(modelInvocationResultSchema.parse(result)).toEqual(result);
    expect(modelInvocationResultSchema.safeParse({
      ...result, text: 'x'.repeat(MODEL_INVOCATION_LIMITS.responseChars),
    }).success).toBe(true);
    for (const invalid of [
      { ...result, text: '' },
      { ...result, text: '   ' },
      { ...result, text: 'x'.repeat(MODEL_INVOCATION_LIMITS.responseChars + 1) },
      { ...result, latencyMs: -1 }, { ...result, latencyMs: 600001 },
      { ...result, truncated: 'false' },
      { ...result, completedAt: '2026-11-13T01:00:00Z' },
      { ...result, raw: 'provider body' },
    ]) {
      expect(modelInvocationResultSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('requires exactly one request argument and preserves the public result envelope', () => {
    expect(modelInvokeIpcRequestSchema.parse([{ modelConfigId: id, prompt: 'hello' }]))
      .toEqual([{ modelConfigId: id, prompt: 'hello' }]);
    for (const args of [[], [undefined], [{ modelConfigId: id, prompt: 'hello' }, {}]]) {
      expect(modelInvokeIpcRequestSchema.safeParse(args).success).toBe(false);
    }
    expect(modelInvokeIpcResultSchema.parse(success)).toEqual(success);
    expect(modelInvocationCancelIpcRequestSchema.parse([{ modelConfigId: id }]))
      .toEqual([{ modelConfigId: id }]);
  });
});

describe('model invocation coordinator', () => {
  it('runs one prompt with a Main-owned abort signal and releases it', async () => {
    const invoke = vi.fn(async () => success);
    const coordinator = new ModelInvocationCoordinator({ invoke });
    const request = { modelConfigId: id, prompt: 'hello' };
    expect(await coordinator.invoke(request)).toEqual(success);
    expect(invoke).toHaveBeenCalledWith(request, expect.any(AbortSignal));
    expect(await coordinator.invoke(request)).toEqual(success);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('rejects a duplicate in-flight prompt for the same model', async () => {
    let release: ((value: Result<typeof result>) => void) | undefined;
    const invoke = vi.fn(() => new Promise<Result<typeof result>>((resolve) => {
      release = resolve;
    }));
    const coordinator = new ModelInvocationCoordinator({ invoke });
    const request = { modelConfigId: id, prompt: 'hello' };
    const first = coordinator.invoke(request);
    expect(await coordinator.invoke(request)).toEqual(failure('CONFLICT'));
    release?.(success);
    expect(await first).toEqual(success);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('aborts the active signal and does not report success after cancellation', async () => {
    let signal: AbortSignal | undefined;
    const invoke = vi.fn((_request: unknown, activeSignal?: AbortSignal) => {
      signal = activeSignal;
      return new Promise<Result<typeof result>>((resolve) => {
        activeSignal?.addEventListener('abort', () => resolve(success), { once: true });
      });
    });
    const coordinator = new ModelInvocationCoordinator({ invoke });
    const pending = coordinator.invoke({ modelConfigId: id, prompt: 'hello' });
    coordinator.cancel(id);
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual(failure('PROVIDER_CANCELLED'));
  });

  it('maps an aborted invoker failure to cancellation rather than the invoker code', async () => {
    const invoke = vi.fn((_request: unknown, activeSignal?: AbortSignal) => {
      return new Promise<Result<typeof result>>((resolve) => {
        activeSignal?.addEventListener('abort', () => resolve(failure('INTERNAL_ERROR')),
          { once: true });
      });
    });
    const coordinator = new ModelInvocationCoordinator({ invoke });
    const pending = coordinator.invoke({ modelConfigId: id, prompt: 'hello' });
    coordinator.cancel(id);
    expect(await pending).toEqual(failure('PROVIDER_CANCELLED'));
  });

  it('returns the fixed invoker failure without exposing details', async () => {
    const invoke = vi.fn(async () => failure('PROVIDER_TIMEOUT'));
    const coordinator = new ModelInvocationCoordinator({ invoke });
    expect(await coordinator.invoke({ modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('PROVIDER_TIMEOUT'));
  });
});

function coordinatorFixture(value: Result<typeof result> = success) {
  const invoke = vi.fn(async () => value);
  const coordinator = new ModelInvocationCoordinator({ invoke });
  return { coordinator, invoke };
}

function handlerFixture(coordinator: ModelInvocationCoordinatorLike | undefined,
  allowed = true) {
  const diagnose = vi.fn();
  return {
    diagnose,
    invoke: createModelInvokeHandler({
      isAllowed: () => allowed, coordinator: () => coordinator, diagnose,
    }),
  };
}

describe('model invocation IPC handlers', () => {
  it('returns only the public result after validating the request', async () => {
    const fixture = coordinatorFixture();
    const handler = handlerFixture(fixture.coordinator);
    const request = { modelConfigId: id, prompt: 'hello' };
    expect(await handler.invoke(event, request)).toEqual(success);
    expect(fixture.invoke).toHaveBeenCalledWith(request, expect.any(AbortSignal));
    for (const args of [[], [{ modelConfigId: 'bad', prompt: 'hello' }],
      [{ modelConfigId: id, prompt: 'hello', secret: 'x' }]]) {
      expect(await Reflect.apply(handler.invoke, undefined, [event, ...args]))
        .toEqual(failure('VALIDATION_ERROR'));
    }
    expect(fixture.invoke).toHaveBeenCalledTimes(1);
  });

  it('maps provider failures to fixed IPC errors and checks the source', async () => {
    for (const code of ['PROVIDER_TIMEOUT', 'PROVIDER_CANCELLED',
      'PROVIDER_RESPONSE_INVALID', 'CREDENTIAL_UNAVAILABLE'] as const) {
      const handler = handlerFixture(coordinatorFixture(failure(code)).coordinator);
      expect(await handler.invoke(event, { modelConfigId: id, prompt: 'hello' }))
        .toEqual(failure(code));
    }
    const denied = handlerFixture(coordinatorFixture().coordinator, false);
    expect(await denied.invoke(event, { modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('FORBIDDEN'));
    expect(denied.diagnose).toHaveBeenCalledWith({
      requestId: expect.any(String), code: 'FORBIDDEN', stage: 'source',
    });
  });

  it('returns a fixed local error when the coordinator is unavailable', async () => {
    const handler = handlerFixture(undefined);
    expect(await handler.invoke(event, { modelConfigId: id, prompt: 'hello' }))
      .toEqual(failure('DATABASE_ERROR'));
  });

  it('cancels through the same model id and returns only null', async () => {
    const coordinator: ModelInvocationCoordinatorLike = {
      invoke: vi.fn(), cancel: vi.fn(),
    };
    const diagnose = vi.fn();
    const invoke = createModelInvocationCancelHandler({
      isAllowed: () => true, coordinator: () => coordinator, diagnose,
    });
    expect(await invoke(event, { modelConfigId: id })).toEqual({ ok: true, data: null });
    expect(coordinator.cancel).toHaveBeenCalledExactlyOnceWith(id);
    for (const args of [[], [{ modelConfigId: 'bad' }], [{ modelConfigId: id, prompt: 'x' }]]) {
      expect(await Reflect.apply(invoke, undefined, [event, ...args]))
        .toEqual(failure('VALIDATION_ERROR'));
    }
    expect(coordinator.cancel).toHaveBeenCalledTimes(1);
  });
});