import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import type { PendingTurnCipher } from '../../src/electron/main/database/electron-pending-turn-cipher';
import { ConfigurationRepository } from '../../src/electron/main/database/configuration-repository';
import { RunRepository } from '../../src/electron/main/database/run-repository';
import {
  PENDING_TURN_LIMITS, PendingTurnError, PendingTurnRepository, pendingCallSchema,
  pendingTurnSchema,
} from '../../src/electron/main/database/pending-turn-repository';
import type {
  PendingCall, PendingTurn, PendingTurnInput, PendingTurnLegacy,
} from '../../src/electron/main/database/pending-turn-repository';

let directory: string;
let manager: DatabaseManager;
let repository: PendingTurnRepository;
let runId: string;
let agentId: string;
const cipher: PendingTurnCipher = {
  version: 'test-v1',
  encrypt: (value) => Buffer.from(`test:${value}`, 'utf8').toString('base64'),
  decrypt: (value) => Buffer.from(value, 'base64').toString('utf8').replace(/^test:/u, ''),
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-pending-turn-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  repository = new PendingTurnRepository(manager, cipher);
  const now = new Date().toISOString();
  const modelId = randomUUID();
  new ConfigurationRepository(manager).createModel({
    id: modelId, version: 1, name: 'Model', providerType: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1', modelName: 'model',
    capabilities: { streaming: false, toolCalling: false },
    createdAt: now, updatedAt: now,
  });
  agentId = randomUUID();
  manager.getConnection().prepare(`INSERT INTO agent_definitions
    (id, version, model_config_id, definition_json) VALUES (?, 1, ?, '{}')`)
    .run(agentId, modelId);
  runId = new RunRepository(manager).create(agentId).id;
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function call(overrides: Partial<PendingCall> = {}): PendingCall {
  return {
    requestId: randomUUID(),
    toolId: 'echo',
    toolInput: { value: 'x', nested: [1, null, true] },
    approvalId: randomUUID(),
    ...overrides,
  };
}

function turn(overrides: Partial<PendingTurn> = {}): PendingTurn {
  return {
    runId,
    prompt: 'Be concise.\n\nUser: go',
    protocol: '\n\nReply only with JSON: {"type":"final","text":"<answer>"}.',
    calls: [call()],
    turnCount: 1,
    toolCallCount: 0,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function legacyTurn(overrides: Partial<PendingTurnLegacy> = {}): PendingTurnLegacy {
  return {
    runId,
    prompt: 'Be concise.\n\nUser: go',
    protocol: '\n\nReply only with JSON: {"type":"final","text":"<answer>"}.',
    toolId: 'echo',
    toolInput: { value: 'x' },
    turnCount: 1,
    toolCallCount: 0,
    approvalId: randomUUID(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function pendingCount(): number {
  return (manager.getConnection().prepare(
    'SELECT COUNT(*) AS count FROM agent_run_pending_turns').get() as { count: number }).count;
}

describe('PendingTurnRepository', () => {
  it('applies cipher migration v10 with a STRICT bounded table', () => {
    expect(manager.getConnection().prepare('PRAGMA user_version').get()).toEqual({ user_version: 10 });
    const columns = manager.getConnection().prepare('PRAGMA table_info(agent_run_pending_turns)')
      .all().map((row) => row.name);
    expect(columns).toEqual(['run_id', 'prompt', 'protocol', 'tool_id', 'tool_input_json',
      'turn_count', 'tool_call_count', 'approval_id', 'updated_at',
      'payload_ciphertext', 'cipher_version']);
  });

  it('saves and loads one pending turn per Run', () => {
    const record = turn();
    repository.save(record);
    expect(repository.get(runId)).toEqual(record);
    expect(repository.save(record)).toBeUndefined();
    expect(repository.get(randomUUID())).toBeUndefined();
  });

  it('persists an ordered queue with nullable approvals and bounded results', () => {
    const firstApproval = randomUUID();
    const secondApproval = randomUUID();
    const queue = [
      call({ toolId: 'gated', approvalId: firstApproval }),
      call({ toolId: 'echo', approvalId: null }),
      call({ toolId: 'gated.two', approvalId: secondApproval, result: '{"done":true}' }),
    ];
    const record = turn({ calls: queue });
    repository.save(record);
    expect(repository.get(runId)).toEqual(record);
    const row = manager.getConnection().prepare(`SELECT tool_id, approval_id
      FROM agent_run_pending_turns WHERE run_id = ?`).get(runId) as {
      tool_id: string; approval_id: string;
    };
    expect(row.tool_id).toBe('gated');
    expect(row.approval_id).toBe(firstApproval);
  });

  it('does not store the prompt, protocol or tool input as plaintext', () => {
    const record = turn();
    repository.save(record);
    const row = manager.getConnection().prepare(
      'SELECT prompt, protocol, tool_input_json, payload_ciphertext FROM agent_run_pending_turns')
      .get() as { prompt: string; protocol: string; tool_input_json: string;
        payload_ciphertext: string };
    expect(row.prompt).toBe('[encrypted]');
    expect(row.protocol).toBe('');
    expect(row.tool_input_json).toBe('{}');
    expect(row.payload_ciphertext).not.toContain('Be concise');
    expect(row.payload_ciphertext).not.toContain('nested');
  });

  it('accepts the legacy single-call input shape and normalizes it into a one-call queue', () => {
    const legacy = legacyTurn();
    repository.save(legacy);
    expect(repository.get(runId)).toEqual({
      runId: legacy.runId,
      prompt: legacy.prompt,
      protocol: legacy.protocol,
      calls: [{
        requestId: legacy.runId,
        toolId: legacy.toolId,
        toolInput: legacy.toolInput,
        approvalId: legacy.approvalId,
      }],
      turnCount: legacy.turnCount,
      toolCallCount: legacy.toolCallCount,
      updatedAt: legacy.updatedAt,
    });
  });

  it('decodes a legacy encrypted single-call payload into the ordered queue', () => {
    const approvalId = randomUUID();
    const updatedAt = new Date().toISOString();
    const payload = cipher.encrypt(JSON.stringify({
      prompt: 'Be concise.\n\nUser: go',
      protocol: '',
      toolId: 'echo',
      toolInput: { value: 'x' },
      turnCount: 1,
      toolCallCount: 0,
    }));
    manager.getConnection().prepare(`INSERT INTO agent_run_pending_turns
      (run_id, prompt, protocol, tool_id, tool_input_json, turn_count, tool_call_count,
       approval_id, updated_at, payload_ciphertext, cipher_version)
      VALUES (?, '[encrypted]', '', 'echo', '{}', 1, 0, ?, ?, ?, ?)`)
      .run(runId, approvalId, updatedAt, payload, cipher.version);
    expect(repository.get(runId)).toEqual({
      runId,
      prompt: 'Be concise.\n\nUser: go',
      protocol: '',
      calls: [{
        requestId: runId, toolId: 'echo', toolInput: { value: 'x' }, approvalId,
      }],
      turnCount: 1,
      toolCallCount: 0,
      updatedAt,
    });
  });

  it('re-encrypts a v9 plaintext row on first read', () => {
    const legacy = legacyTurn();
    manager.getConnection().prepare(`INSERT INTO agent_run_pending_turns
      (run_id, prompt, protocol, tool_id, tool_input_json, turn_count, tool_call_count,
       approval_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(legacy.runId, legacy.prompt, legacy.protocol, legacy.toolId,
        JSON.stringify(legacy.toolInput), legacy.turnCount, legacy.toolCallCount,
        legacy.approvalId, legacy.updatedAt);
    expect(repository.get(runId)).toEqual({
      runId: legacy.runId,
      prompt: legacy.prompt,
      protocol: legacy.protocol,
      calls: [{
        requestId: legacy.runId,
        toolId: legacy.toolId,
        toolInput: legacy.toolInput,
        approvalId: legacy.approvalId,
      }],
      turnCount: legacy.turnCount,
      toolCallCount: legacy.toolCallCount,
      updatedAt: legacy.updatedAt,
    });
    const row = manager.getConnection().prepare(`SELECT prompt, tool_input_json,
      payload_ciphertext FROM agent_run_pending_turns WHERE run_id = ?`).get(runId) as {
      prompt: string; tool_input_json: string; payload_ciphertext: string | null;
    };
    expect(row.prompt).toBe('[encrypted]');
    expect(row.tool_input_json).toBe('{}');
    expect(row.payload_ciphertext).not.toBeNull();
    expect(row.payload_ciphertext).not.toContain('Be concise');
  });

  it('re-encrypts a legacy row discovered through list', () => {
    const legacy = legacyTurn();
    manager.getConnection().prepare(`INSERT INTO agent_run_pending_turns
      (run_id, prompt, protocol, tool_id, tool_input_json, turn_count, tool_call_count,
       approval_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(legacy.runId, legacy.prompt, legacy.protocol, legacy.toolId,
        JSON.stringify(legacy.toolInput), legacy.turnCount, legacy.toolCallCount,
        legacy.approvalId, legacy.updatedAt);
    expect(repository.list(10).map((record) => record.calls[0]?.toolId)).toEqual(['echo']);
    const row = manager.getConnection().prepare(`SELECT prompt, tool_input_json,
      payload_ciphertext FROM agent_run_pending_turns WHERE run_id = ?`).get(runId) as {
      prompt: string; tool_input_json: string; payload_ciphertext: string | null;
    };
    expect(row.prompt).toBe('[encrypted]');
    expect(row.tool_input_json).toBe('{}');
    expect(row.payload_ciphertext).not.toBeNull();
  });

  it('prunes pending rows whose Run is no longer awaiting approval', () => {
    repository.save(turn());
    expect(repository.pruneOrphans()).toBe(1);
    expect(repository.get(runId)).toBeUndefined();
  });

  it('overwrites the pending turn for the same Run', () => {
    repository.save(turn());
    const updated = turn({ prompt: 'next prompt', turnCount: 2, toolCallCount: 1,
      calls: [call({ toolInput: { value: 'y' }, approvalId: null,
        result: '{"echoed":"y"}' })], updatedAt: new Date().toISOString() });
    repository.save(updated);
    expect(repository.get(runId)).toEqual(updated);
    expect(pendingCount()).toBe(1);
  });

  it('lists bounded pending queues for approval linkage discovery', () => {
    const secondRun = new RunRepository(manager).create(agentId).id;
    const first = turn();
    const second = turn({ runId: secondRun });
    repository.save(first);
    repository.save(second);
    const listed = repository.list(10);
    expect(listed.map((record) => record.runId).sort()).toEqual([runId, secondRun].sort());
    expect(() => repository.list(0)).toThrow(new PendingTurnError('VALIDATION_ERROR'));
  });

  it('deletes a pending turn and reports whether a row existed', () => {
    repository.save(turn());
    expect(repository.delete(runId)).toBe(true);
    expect(repository.get(runId)).toBeUndefined();
    expect(repository.delete(runId)).toBe(false);
  });

  const invalidCases: [string, (base: PendingTurn) => unknown][] = [
    ['invalid run id', (base) => ({ ...base, runId: 'not-a-uuid' })],
    ['empty prompt', (base) => ({ ...base, prompt: '' })],
    ['oversized prompt', (base) => ({ ...base, prompt: 'x'.repeat(PENDING_TURN_LIMITS.prompt + 1) })],
    ['oversized protocol', (base) => ({ ...base, protocol: 'x'.repeat(PENDING_TURN_LIMITS.protocol + 1) })],
    ['empty queue', (base) => ({ ...base, calls: [] })],
    ['oversized queue', (base) => ({
      ...base,
      calls: Array.from({ length: PENDING_TURN_LIMITS.calls + 1 }, () => call()),
    })],
    ['invalid tool id', (base) => ({ ...base, calls: [call({ toolId: 'Echo!' })] })],
    ['negative turn count', (base) => ({ ...base, turnCount: -1 })],
    ['oversized turn count', (base) => ({ ...base, turnCount: PENDING_TURN_LIMITS.count + 1 })],
    ['oversized tool call count', (base) => ({ ...base, toolCallCount: PENDING_TURN_LIMITS.count + 1 })],
    ['invalid approval id', (base) => ({ ...base, calls: [call({ approvalId: 'not-a-uuid' })] })],
    ['invalid request id', (base) => ({ ...base, calls: [call({ requestId: 'not-a-uuid' })] })],
    ['invalid timestamp', (base) => ({ ...base, updatedAt: '2026-11-16' })],
    ['non-JSON tool input', (base) => ({ ...base, calls: [call({ toolInput: 1n })] })],
    ['undefined tool input', (base) => ({ ...base, calls: [call({ toolInput: undefined })] })],
    ['oversized tool input', (base) => ({
      ...base, calls: [call({ toolInput: 'x'.repeat(PENDING_TURN_LIMITS.toolInputJson) })],
    })],
    ['oversized result', (base) => ({
      ...base, calls: [call({ result: 'x'.repeat(PENDING_TURN_LIMITS.resultJson + 1) })],
    })],
  ];
  it.each(invalidCases)('rejects %s without writing', (_label, build) => {
    expect(() => repository.save(build(turn()) as PendingTurnInput))
      .toThrow(new PendingTurnError('VALIDATION_ERROR'));
    expect(pendingCount()).toBe(0);
  });

  it('leaves the previous encrypted queue intact when an update is rejected', () => {
    const original = turn();
    repository.save(original);
    expect(() => repository.save(turn({
      calls: [call({ result: 'x'.repeat(PENDING_TURN_LIMITS.resultJson + 1) })],
    }))).toThrow(new PendingTurnError('VALIDATION_ERROR'));
    expect(repository.get(runId)).toEqual(original);
  });

  it('rejects an encrypted payload above the ciphertext bound', () => {
    const calls = Array.from({ length: PENDING_TURN_LIMITS.calls }, () =>
      call({ toolInput: 'x'.repeat(16_000) }));
    expect(() => repository.save(turn({ calls })))
      .toThrow(new PendingTurnError('VALIDATION_ERROR'));
    expect(pendingCount()).toBe(0);
  });

  it('rejects unknown fields without writing', () => {
    const invalid = { ...turn(), extra: true } as unknown as PendingTurn;
    expect(() => repository.save(invalid)).toThrow(new PendingTurnError('VALIDATION_ERROR'));
    expect(pendingCount()).toBe(0);
  });

  it('rejects malformed lookup ids', () => {
    expect(() => repository.get('not-a-uuid')).toThrow(new PendingTurnError('VALIDATION_ERROR'));
    expect(() => repository.delete('not-a-uuid')).toThrow(new PendingTurnError('VALIDATION_ERROR'));
  });

  it('fails closed on a corrupt stored payload instead of reporting no pending turn', () => {
    repository.save(turn());
    manager.getConnection().prepare(
      `UPDATE agent_run_pending_turns SET payload_ciphertext = 'not-base64'
       WHERE run_id = ?`).run(runId);
    expect(() => repository.get(runId)).toThrow(new PendingTurnError('DATABASE_ERROR'));
  });

  it('fails closed when the plaintext index no longer matches the ciphertext', () => {
    repository.save(turn());
    manager.getConnection().prepare(
      `UPDATE agent_run_pending_turns SET tool_id = 'other' WHERE run_id = ?`).run(runId);
    expect(() => repository.get(runId)).toThrow(new PendingTurnError('DATABASE_ERROR'));

    repository.save(turn());
    manager.getConnection().prepare(
      `UPDATE agent_run_pending_turns SET approval_id = ? WHERE run_id = ?`)
      .run(randomUUID(), runId);
    expect(() => repository.get(runId)).toThrow(new PendingTurnError('DATABASE_ERROR'));
  });

  it('relies on the database checks as a second line of defence', () => {
    expect(() => manager.getConnection().prepare(`INSERT INTO agent_run_pending_turns
      (run_id, prompt, protocol, tool_id, tool_input_json, turn_count, tool_call_count,
       approval_id, updated_at) VALUES (?, ?, '', 'echo', '{}', 0, 0, ?, ?)`)
      .run(runId, 'x'.repeat(PENDING_TURN_LIMITS.prompt + 1), randomUUID(), new Date().toISOString()))
      .toThrow();
    expect(() => manager.getConnection().prepare(`INSERT INTO agent_run_pending_turns
      (run_id, prompt, protocol, tool_id, tool_input_json, turn_count, tool_call_count,
       approval_id, updated_at) VALUES (?, 'p', '', 'echo', '{}', 101, 0, ?, ?)`)
      .run(runId, randomUUID(), new Date().toISOString()))
      .toThrow();
  });

  it('rejects a pending turn for a Run that does not exist', () => {
    expect(() => repository.save(turn({ runId: randomUUID() })))
      .toThrow(new PendingTurnError('DATABASE_ERROR'));
  });

  it('validates the strict record contract', () => {
    expect(pendingTurnSchema.safeParse(turn()).success).toBe(true);
    expect(pendingTurnSchema.safeParse({ ...turn(), extra: 1 }).success).toBe(false);
    expect(pendingCallSchema.safeParse(call({ approvalId: null })).success).toBe(true);
    expect(pendingCallSchema.safeParse({ ...call(), extra: 1 }).success).toBe(false);
  });
});
