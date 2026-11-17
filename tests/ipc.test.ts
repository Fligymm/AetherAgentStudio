import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  appInfoRequestSchema, appInfoResultSchema, appInfoSchema,
  agentDeleteIpcRequestSchema, agentDeleteResultSchema,
  modelCreateIpcRequestSchema, modelUpdateIpcRequestSchema, modelDeleteIpcRequestSchema,
  modelWriteResultSchema, modelDeleteResultSchema,
  credentialSaveIpcRequestSchema, credentialDeleteIpcRequestSchema, credentialResultSchema,
  providerConnectionCancelIpcRequestSchema, providerConnectionCancelIpcResultSchema,
  providerConnectionTestIpcRequestSchema, providerConnectionTestIpcResultSchema,
  toolExecuteIpcRequestSchema, toolCancelIpcRequestSchema, toolCancelIpcResultSchema,
  approvalRunIpcRequestSchema, approvalRunIpcResultSchema,
  type AppInfo,
} from '../src/shared/ipc';
import { errorCodeSchema, failure, type Result } from '../src/shared/result';

describe('app info contract', () => {
  it('accepts a bounded app info payload', () => {
    expect(appInfoSchema.parse({ name: 'Aether Agent Studio', version: '0.1.0' })).toEqual({ name: 'Aether Agent Studio', version: '0.1.0' });
  });

  it('rejects malformed payloads', () => {
    expect(() => appInfoSchema.parse({ name: '', version: 1 })).toThrow();
  });

  it.each([
    {},
    { name: 'Aether' },
    { name: 'Aether', version: 1 },
    { name: '', version: '0.1.0' },
    { name: 'x'.repeat(101), version: '0.1.0' },
    { name: 'Aether', version: 'x'.repeat(31) },
    { name: 'Aether', version: '0.1.0', secret: 'not-allowed' },
  ])('rejects invalid or unrecognized app info fields: %j', (input) => {
    expect(appInfoSchema.safeParse(input).success).toBe(false);
  });

  it('requires exactly zero request arguments', () => {
    expect(appInfoRequestSchema.parse([])).toEqual([]);
    for (const args of [[undefined], [null], [{}], ['arbitrary-channel'], [{ sql: 'SELECT 1' }]]) {
      expect(appInfoRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('uses ok to discriminate success and failure at compile time', () => {
    const result: Result<AppInfo> = appInfoResultSchema.parse({
      ok: true, data: { name: 'Aether', version: '0.1.0' },
    });
    if (result.ok) expectTypeOf(result.data).toEqualTypeOf<AppInfo>();
    else expectTypeOf(result.error.code).toEqualTypeOf<ReturnType<typeof failure>['error']['code']>();
  });

  it.each(errorCodeSchema.options)('accepts the fixed public message for %s', (code) => {
    expect(appInfoResultSchema.parse(failure(code))).toEqual(failure(code));
  });

  it.each([
    { name: 'Aether', version: '0.1.0' },
    { ok: 'true', data: { name: 'Aether', version: '0.1.0' } },
    { ok: true },
    { ok: false, error: { code: 'UNKNOWN', message: 'unknown' } },
    { ok: false, error: { code: 'INTERNAL_ERROR', message: 'C:\\private\\secret-key' } },
    { ...failure('FORBIDDEN'), data: null },
    { ok: false, error: { ...failure('FORBIDDEN').error, stack: 'private-stack' } },
  ])('rejects invalid result envelopes and untrusted error details: %j', (input) => {
    expect(appInfoResultSchema.safeParse(input).success).toBe(false);
  });
});

describe('agent delete IPC contract', () => {
  const id = '00000000-0000-4000-8000-000000000001';

  it('accepts exactly one bounded delete request', () => {
    expect(agentDeleteIpcRequestSchema.parse([{ id, expectedVersion: 1 }]))
      .toEqual([{ id, expectedVersion: 1 }]);
    for (const args of [
      [], [{ id, expectedVersion: 1 }, { id, expectedVersion: 1 }], [undefined],
      [{ id: 'bad', expectedVersion: 1 }], [{ id, expectedVersion: 0 }],
      [{ id, expectedVersion: 1.5 }], [{ id, expectedVersion: 2147483648 }],
      [{ id, expectedVersion: 1, force: true }], [{ id, expectedVersion: 1, secret: 'x' }],
    ]) {
      expect(agentDeleteIpcRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('accepts only a null success payload or a fixed failure', () => {
    expect(agentDeleteResultSchema.parse({ ok: true, data: null })).toEqual({ ok: true, data: null });
    expect(agentDeleteResultSchema.safeParse({ ok: true, data: {} }).success).toBe(false);
    expect(agentDeleteResultSchema.safeParse({ ok: true, data: id }).success).toBe(false);
    expect(agentDeleteResultSchema.safeParse({ ok: true, data: null, extra: true }).success).toBe(false);
    for (const code of errorCodeSchema.options)
      expect(agentDeleteResultSchema.parse(failure(code))).toEqual(failure(code));
    expect(agentDeleteResultSchema.safeParse({
      ok: false, error: { code: 'INTERNAL_ERROR', message: 'C:\\private\\secret-key' },
    }).success).toBe(false);
  });
});

describe('model write IPC contract', () => {
  const id = '00000000-0000-4000-8000-000000000020';
  const draft = {
    name: 'Cloud candidate', providerType: 'openai-compatible' as const,
    baseUrl: 'https://api.example.com/v1', modelName: 'test-model',
    capabilities: { streaming: true, toolCalling: false },
  };
  const model = {
    ...draft, id, version: 1,
    createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T01:00:00.000Z',
    credentialBound: false,
  };

  it('accepts exactly one strict model draft for creation', () => {
    expect(modelCreateIpcRequestSchema.parse([draft])).toEqual([draft]);
    for (const args of [
      [], [draft, draft], [undefined], [{}],
      [{ ...draft, credentialRef: `credential:${id}` }],
      [{ ...draft, apiKey: 'secret' }],
      [{ ...draft, capabilities: { streaming: true } }],
      [{ ...draft, baseUrl: 'https://api.example.test/v1' }],
    ]) {
      expect(modelCreateIpcRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('accepts exactly one versioned update request', () => {
    const request = { id, expectedVersion: 1, draft: { ...draft, name: 'Updated' } };
    expect(modelUpdateIpcRequestSchema.parse([request])).toEqual([request]);
    for (const args of [
      [], [request, request], [undefined], [{}],
      [{ id: 'bad', expectedVersion: 1, draft }],
      [{ id, expectedVersion: 0, draft }],
      [{ id, expectedVersion: 1, draft, force: true }],
      [{ id, expectedVersion: 1, draft: { ...draft, credentialRef: `credential:${id}` } }],
    ]) {
      expect(modelUpdateIpcRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('accepts only a public model projection or fixed failure', () => {
    expect(modelWriteResultSchema.parse({ ok: true, data: model })).toEqual({ ok: true, data: model });
    for (const invalid of [
      { ok: true, data: { ...model, credentialRef: `credential:${id}` } },
      { ok: true, data: { ...model, apiKey: 'secret' } },
      { ok: false, error: { code: 'INTERNAL_ERROR', message: 'raw provider body' } },
      { ok: true },
    ]) {
      expect(modelWriteResultSchema.safeParse(invalid).success).toBe(false);
    }
    for (const code of errorCodeSchema.options)
      expect(modelWriteResultSchema.parse(failure(code))).toEqual(failure(code));
  });

  it('accepts a versioned model deletion and only exposes its id', () => {
    expect(modelDeleteIpcRequestSchema.parse([{ id, expectedVersion: 1 }]))
      .toEqual([{ id, expectedVersion: 1 }]);
    for (const args of [
      [], [{ id, expectedVersion: 1 }, { id, expectedVersion: 1 }],
      [{ id: 'bad', expectedVersion: 1 }], [{ id, expectedVersion: 0 }],
      [{ id, expectedVersion: 1, force: true }],
    ]) {
      expect(modelDeleteIpcRequestSchema.safeParse(args).success).toBe(false);
    }
    expect(modelDeleteResultSchema.parse({ ok: true, data: { id } })).toEqual({ ok: true, data: { id } });
    for (const invalid of [{ ok: true, data: null }, { ok: true, data: {} },
      { ok: true, data: { id, extra: true } }, { ok: true, data: model }]) {
      expect(modelDeleteResultSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe('credential IPC contract', () => {
  const id = '00000000-0000-4000-8000-000000000020';
  const model = {
    id, version: 2, name: 'Cloud candidate', providerType: 'openai-compatible' as const,
    baseUrl: 'https://api.example.com/v1', modelName: 'test-model',
    capabilities: { streaming: true, toolCalling: false },
    createdAt: '2026-11-12T01:00:00.000Z', updatedAt: '2026-11-12T02:00:00.000Z',
    credentialBound: true,
  };
  const request = { id, expectedVersion: 1, secret: 'sk-test-credential-value' };

  it('accepts exactly one strict credential save request', () => {
    expect(credentialSaveIpcRequestSchema.parse([request])).toEqual([request]);
    for (const args of [
      [], [request, request], [undefined], [{}],
      [{ id, expectedVersion: 1 }],
      [{ ...request, secret: '' }],
      [{ ...request, secret: ' value ' }],
      [{ ...request, secret: 'line\nbreak' }],
      [{ ...request, secret: 'x'.repeat(8193) }],
      [{ ...request, credentialRef: `credential:${id}` }],
      [{ ...request, apiKey: 'extra' }],
    ]) {
      expect(credentialSaveIpcRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('accepts exactly one strict versioned credential deletion', () => {
    expect(credentialDeleteIpcRequestSchema.parse([{ id, expectedVersion: 1 }]))
      .toEqual([{ id, expectedVersion: 1 }]);
    for (const args of [
      [], [{ id, expectedVersion: 1 }, { id, expectedVersion: 1 }],
      [{ id: 'bad', expectedVersion: 1 }], [{ id, expectedVersion: 0 }],
      [{ id, expectedVersion: 1, force: true }],
      [{ id, expectedVersion: 1, secret: 'not-allowed' }],
    ]) {
      expect(credentialDeleteIpcRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('returns only the public model and bound state, never the secret or reference', () => {
    const payload = { ok: true, data: { model, credentialBound: true } };
    expect(credentialResultSchema.parse(payload)).toEqual(payload);
    for (const invalid of [
      { ok: true, data: { model, credentialBound: true, secret: request.secret } },
      { ok: true, data: { model: { ...model, credentialRef: `credential:${id}` }, credentialBound: true } },
      { ok: true, data: { model, credentialBound: true }, secret: request.secret },
      { ok: true, data: { model, credentialBound: 'true' } },
      { ok: true, data: { model, credentialBound: false } },
    ]) {
      expect(credentialResultSchema.safeParse(invalid).success).toBe(false);
    }
    for (const code of errorCodeSchema.options)
      expect(credentialResultSchema.parse(failure(code))).toEqual(failure(code));
  });
});

describe('provider connection IPC contract', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const result = {
    providerType: 'openai-compatible', modelName: 'test-model', latencyMs: 12,
    checkedAt: '2026-11-12T01:00:00.000Z',
  };

  it('accepts only a persisted model id for test and cancel', () => {
    expect(providerConnectionTestIpcRequestSchema.parse([{ modelConfigId: id }]))
      .toEqual([{ modelConfigId: id }]);
    expect(providerConnectionCancelIpcRequestSchema.parse([{ modelConfigId: id }]))
      .toEqual([{ modelConfigId: id }]);
    for (const args of [
      [], [undefined], [null], [{}], [{ modelConfigId: 'bad' }],
      [{ modelConfigId: id, baseUrl: 'https://api.example.test/v1' }],
      [{ modelConfigId: id, credential: 'secret' }],
      [{ modelConfigId: id }, { modelConfigId: id }],
    ]) {
      expect(providerConnectionTestIpcRequestSchema.safeParse(args).success).toBe(false);
      expect(providerConnectionCancelIpcRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('accepts only the fixed public result shape', () => {
    expect(providerConnectionTestIpcResultSchema.parse({ ok: true, data: result }))
      .toEqual({ ok: true, data: result });
    for (const invalid of [
      { ok: true, data: { ...result, baseUrl: 'https://api.example.test/v1' } },
      { ok: true, data: { ...result, apiKey: 'secret' } },
      { ok: true, data: { ...result, latencyMs: '12' } },
      { ok: true, data: { ...result, checkedAt: 'not-a-date' } },
      { ok: false, error: { code: 'INTERNAL_ERROR', message: 'raw provider body' } },
    ]) {
      expect(providerConnectionTestIpcResultSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('accepts fixed provider failures and a null cancel result', () => {
    for (const code of errorCodeSchema.options)
      expect(providerConnectionTestIpcResultSchema.parse(failure(code))).toEqual(failure(code));
    expect(providerConnectionCancelIpcResultSchema.parse({ ok: true, data: null }))
      .toEqual({ ok: true, data: null });
    expect(providerConnectionCancelIpcResultSchema.safeParse({ ok: true, data: {} }).success)
      .toBe(false);
  });
});

describe('tool execute and cancel contract', () => {
  const requestId = '00000000-0000-4000-8000-000000000010';

  it('bounds timeoutMs and rejects renderer-supplied context or approval fields', () => {
    expect(toolExecuteIpcRequestSchema.parse([
      { toolId: 'echo', input: { value: 'ok' }, requestId, timeoutMs: 300_000 },
    ])).toEqual([{ toolId: 'echo', input: { value: 'ok' }, requestId, timeoutMs: 300_000 }]);
    for (const timeoutMs of [0, -1, 1.5, 300_001, '10', null]) {
      expect(toolExecuteIpcRequestSchema.safeParse([
        { toolId: 'echo', input: {}, timeoutMs },
      ]).success).toBe(false);
    }
    for (const request of [
      { toolId: 'echo', input: {}, context: {} },
      { toolId: 'echo', input: {}, approvalId: requestId },
      { toolId: 'echo', input: {}, signal: {} },
      { toolId: 'Echo', input: {} },
    ]) {
      expect(toolExecuteIpcRequestSchema.safeParse([request]).success).toBe(false);
    }
  });

  it('accepts only a requestId for cancellation', () => {
    expect(toolCancelIpcRequestSchema.parse([{ requestId }])).toEqual([{ requestId }]);
    for (const args of [
      [{}],
      [{ requestId: 'bad' }],
      [{ requestId, toolId: 'echo' }],
      [{ requestId, context: {} }],
    ]) {
      expect(toolCancelIpcRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('accepts only the fixed cancel statuses', () => {
    for (const status of ['cancelled', 'already_cancelled', 'not_found']) {
      expect(toolCancelIpcResultSchema.parse({ ok: true, data: { status } }))
        .toEqual({ ok: true, data: { status } });
    }
    for (const invalid of [
      { ok: true, data: { status: 'ok' } },
      { ok: true, data: { status: 'cancelled', toolId: 'echo' } },
      { ok: false, error: { code: 'INTERNAL_ERROR', message: 'raw detail' } },
    ]) {
      expect(toolCancelIpcResultSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe('approval to Run linkage contract', () => {
  const approvalId = '00000000-0000-4000-8000-000000000041';
  const runId = '00000000-0000-4000-8000-000000000042';
  const requestId = '00000000-0000-4000-8000-000000000043';

  it('accepts only one approval id and returns input-free references', () => {
    expect(approvalRunIpcRequestSchema.parse([{ approvalId }])).toEqual([{ approvalId }]);
    for (const args of [
      [], [{ approvalId }, { approvalId }], [{ approvalId: 'bad' }],
      [{ approvalId, runId }], [{ approvalId, toolInput: {} }],
    ]) {
      expect(approvalRunIpcRequestSchema.safeParse(args).success).toBe(false);
    }
    const payload = { ok: true, data: { runId, approvals: [
      { approvalId, requestId, toolId: 'gated.one', completed: false },
    ] } };
    expect(approvalRunIpcResultSchema.parse(payload)).toEqual(payload);
    for (const invalid of [
      { ok: true, data: { runId, approvals: [{ approvalId, requestId,
        toolId: 'gated.one', completed: false, toolInput: { secret: true } }] } },
      { ok: true, data: { runId } },
      { ok: true, data: { runId: 'bad', approvals: [] } },
    ]) {
      expect(approvalRunIpcResultSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
