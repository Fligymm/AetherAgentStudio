import { describe, expect, it } from 'vitest';
import {
  AGENT_LIMITS, agentDefinitionSchema, agentDraftSchema, agentUpdateRequestSchema,
  agentVersionSchema, parseAgentDraftJson, type AgentDraft,
} from '../src/shared/agent-definition';
import { failure } from '../src/shared/result';

const id = 'a311a656-dca7-4923-ae9e-a3b3850661be';
const modelConfigId = 'b311a656-dca7-4923-ae9e-a3b3850661be';
const policyId = 'c311a656-dca7-4923-ae9e-a3b3850661be';
const createdAt = '2026-11-12T12:00:00.000Z';
const updatedAt = '2026-11-12T12:01:00.000Z';
const draft = (): AgentDraft => ({
  name: 'Assistant', description: '', systemPrompt: 'Answer the user.',
  modelConfigId, policyId, toolIds: [],
  executionConfig: { maxIterations: 10, timeoutMs: 60000, maxToolCalls: 0 },
  memoryConfig: { mode: 'none' },
});
const definition = () => ({ ...draft(), id, version: 1, createdAt, updatedAt });
const invalid = failure('VALIDATION_ERROR');

describe('Agent configuration contracts', () => {
  it('accepts the taskbook fields without adding execution authority', () => {
    const data = agentDefinitionSchema.parse(definition());
    expect(data).toEqual(definition());
    expect(data).not.toHaveProperty('permissions');
    expect(data).not.toHaveProperty('approved');
  });

  it('normalizes names and UUID references while preserving prompt bytes', () => {
    const prompt = '  Answer carefully.\n';
    const result = agentDraftSchema.parse({
      ...draft(), name: ' Assistant ', modelConfigId: modelConfigId.toUpperCase(),
      systemPrompt: prompt,
    });
    expect(result.name).toBe('Assistant');
    expect(result.modelConfigId).toBe(modelConfigId);
    expect(result.systemPrompt).toBe(prompt);
  });

  it.each([
    { name: '' }, { name: '   ' }, { name: 'x'.repeat(101) },
    { description: 'x'.repeat(1001) }, { systemPrompt: '' }, { systemPrompt: ' \n ' },
    { systemPrompt: 'x'.repeat(16385) }, { modelConfigId: 'arbitrary' },
    { policyId: '../policy' }, { toolIds: ['file.read', 'file.read'] },
    { toolIds: ['File.Read'] }, { toolIds: ['../shell'] },
    { toolIds: Array.from({ length: 33 }, (_, i) => `tool-${i}`) },
    { toolIds: ['x'.repeat(101)] }, { toolIds: 'file.read' },
    { memoryConfig: { mode: 'persistent' } },
    { executionConfig: { maxIterations: 0, timeoutMs: 1, maxToolCalls: 0 } },
    { executionConfig: { maxIterations: 1, timeoutMs: 0, maxToolCalls: 0 } },
    { executionConfig: { maxIterations: 1, timeoutMs: 1, maxToolCalls: -1 } },
    { executionConfig: { maxIterations: 1.5, timeoutMs: 1, maxToolCalls: 0 } },
    { executionConfig: { maxIterations: 101, timeoutMs: 1, maxToolCalls: 0 } },
    { executionConfig: { maxIterations: 1, timeoutMs: 3600001, maxToolCalls: 0 } },
    { executionConfig: { maxIterations: 1, timeoutMs: 1, maxToolCalls: 101 } },
    { executionConfig: { maxIterations: '1', timeoutMs: 1, maxToolCalls: 0 } },
  ])('rejects malformed draft fields (%#)', (patch) => {
    expect(agentDraftSchema.safeParse({ ...draft(), ...patch }).success).toBe(false);
  });

  it('accepts maximum bounds and detaches the parsed configuration', () => {
    const input = {
      ...draft(), name: 'x'.repeat(100), description: 'x'.repeat(1000),
      systemPrompt: 'x'.repeat(16384),
      toolIds: Array.from({ length: 32 }, (_, i) => `tool-${i}`),
      executionConfig: { maxIterations: 100, timeoutMs: 3600000, maxToolCalls: 100 },
      memoryConfig: { mode: 'session' },
    };
    const parsed = agentDraftSchema.parse(input);
    input.toolIds.push('tool-32');
    input.executionConfig.maxIterations = 1;
    expect(parsed.toolIds).toHaveLength(32);
    expect(parsed.executionConfig.maxIterations).toBe(100);
    expect(parsed.memoryConfig.mode).toBe('session');
  });

  it.each(Object.keys(draft()))('requires explicit draft field %s', (field) => {
    const input: Record<string, unknown> = { ...draft() };
    delete input[field];
    expect(agentDraftSchema.safeParse(input).success).toBe(false);
  });

  it.each(['permissions', 'approved', 'credentialRef', 'apiKey', 'id', 'version',
    'createdAt', 'updatedAt', '__proto__', 'constructor'])(
    'rejects extra draft field %s', (field) => {
      expect(parseAgentDraftJson(JSON.stringify({ ...draft(), [field]: 'untrusted' })))
        .toEqual(invalid);
    },
  );

  it('rejects nested authorization and arbitrary execution fields', () => {
    for (const patch of [
      { executionConfig: { ...draft().executionConfig, shell: 'command' } },
      { memoryConfig: { mode: 'none', permissions: ['all'] } },
    ]) expect(agentDraftSchema.safeParse({ ...draft(), ...patch }).success).toBe(false);
  });

  it.each([
    { id: 'invalid' }, { version: 0 }, { version: 1.1 },
    { version: AGENT_LIMITS.version + 1 }, { version: Number.NaN },
    { version: Number.POSITIVE_INFINITY },
    { createdAt: '2026-02-30T12:00:00.000Z' },
    { createdAt: '2026-11-12T12:00:00Z' },
    { updatedAt: '2026-11-12T12:01:00.000+00:00' },
    { updatedAt: '2026-11-12T11:59:59.999Z' },
    { approved: true },
  ])('rejects invalid persisted metadata (%#)', (patch) => {
    expect(agentDefinitionSchema.safeParse({ ...definition(), ...patch }).success).toBe(false);
  });

  it('requires an explicit bounded expected version for updates', () => {
    const update = { id, expectedVersion: 1, draft: draft() };
    expect(agentUpdateRequestSchema.parse(update)).toEqual(update);
    for (const version of [undefined, 0, 1.5, AGENT_LIMITS.version]) {
      expect(agentUpdateRequestSchema.safeParse({ ...update, expectedVersion: version }).success)
        .toBe(false);
    }
    expect(agentUpdateRequestSchema.safeParse({ ...update, updatedAt }).success).toBe(false);
  });

  it('binds every version snapshot to the same Agent and version', () => {
    const snapshot = { agentId: id, version: 1, definition: definition() };
    expect(agentVersionSchema.parse(snapshot)).toEqual(snapshot);
    expect(agentVersionSchema.safeParse({ ...snapshot, agentId: modelConfigId }).success).toBe(false);
    expect(agentVersionSchema.safeParse({ ...snapshot, version: 2 }).success).toBe(false);
    expect(agentVersionSchema.safeParse({ ...snapshot, approved: true }).success).toBe(false);
  });
});

describe('bounded Agent draft JSON boundary', () => {
  it('accepts JSON drafts but not persisted identity or version metadata', () => {
    expect(parseAgentDraftJson(JSON.stringify(draft()))).toEqual({ ok: true, data: draft() });
    expect(parseAgentDraftJson(JSON.stringify(definition()))).toEqual(invalid);
  });

  it.each(['', '{', 'null', '[]', '42', '"PRIVATE_PROMPT"', '{"apiKey":"PRIVATE_KEY"}'])(
    'returns only the fixed error for invalid JSON payload (%#)', (input) => {
      expect(parseAgentDraftJson(input)).toEqual(invalid);
      expect(JSON.stringify(parseAgentDraftJson(input))).not.toContain('PRIVATE');
    },
  );

  it('rejects oversized UTF-16 and UTF-8 inputs, including whitespace padding', () => {
    expect(parseAgentDraftJson(' '.repeat(AGENT_LIMITS.importBytes + 1))).toEqual(invalid);
    const unicode = JSON.stringify({ ...draft(), systemPrompt: '\u4e2d'.repeat(16384) });
    const padded = unicode + ' '.repeat(18000);
    expect(padded.length).toBeLessThan(AGENT_LIMITS.importBytes);
    expect(new TextEncoder().encode(padded).length).toBeGreaterThan(AGENT_LIMITS.importBytes);
    expect(parseAgentDraftJson(padded)).toEqual(invalid);
    const ordinary = JSON.stringify(draft());
    expect(parseAgentDraftJson(ordinary.padEnd(AGENT_LIMITS.importBytes, ' ')).ok).toBe(true);
  });

  it('rejects live objects without reading getters or calling serialization hooks', () => {
    let called = false;
    const object = {
      get name() { called = true; throw new Error('PRIVATE'); },
      toJSON() { called = true; throw new Error('PRIVATE'); },
    };
    expect(parseAgentDraftJson(object)).toEqual(invalid);
    expect(parseAgentDraftJson(new String('{}'))).toEqual(invalid);
    const cycle: unknown[] = []; cycle.push(cycle);
    expect(parseAgentDraftJson(cycle)).toEqual(invalid);
    expect(called).toBe(false);
  });

  it('handles deep JSON and large malformed arrays with a fixed error', () => {
    expect(parseAgentDraftJson('['.repeat(2000) + '0' + ']'.repeat(2000))).toEqual(invalid);
    expect(parseAgentDraftJson(JSON.stringify({ ...draft(), toolIds: Array(1000).fill(null) })))
      .toEqual(invalid);
  });
});
