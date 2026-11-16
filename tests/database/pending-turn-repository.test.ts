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
  PENDING_TURN_LIMITS, PendingTurnError, PendingTurnRepository, pendingTurnSchema,
} from '../../src/electron/main/database/pending-turn-repository';
import type { PendingTurn } from '../../src/electron/main/database/pending-turn-repository';

let directory: string;
let manager: DatabaseManager;
let repository: PendingTurnRepository;
let runId: string;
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
  const agentId = randomUUID();
  manager.getConnection().prepare(`INSERT INTO agent_definitions
    (id, version, model_config_id, definition_json) VALUES (?, 1, ?, '{}')`)
    .run(agentId, modelId);
  runId = new RunRepository(manager).create(agentId).id;
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function turn(overrides: Partial<PendingTurn> = {}): PendingTurn {
  return {
    runId,
    prompt: 'Be concise.\n\nUser: go',
    protocol: '\n\nReply only with JSON: {"type":"final","text":"<answer>"}.',
    toolId: 'echo',
    toolInput: { value: 'x', nested: [1, null, true] },
    turnCount: 1,
    toolCallCount: 0,
    approvalId: randomUUID(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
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

  it('does not store prompt/tool input as plaintext in SQLite', () => {
    const record = turn();
    repository.save(record);
    const row = manager.getConnection().prepare(
      'SELECT prompt, protocol, tool_input_json, payload_ciphertext FROM agent_run_pending_turns')
      .get();
    expect(row?.prompt).toBe('[encrypted]');
    expect(row?.protocol).toBe('');
    expect(row?.tool_input_json).toBe('{}');
    expect(String(row?.payload_ciphertext)).not.toContain('Be concise');
    expect(String(row?.payload_ciphertext)).not.toContain('nested');
  });

  it('prunes pending rows whose Run is no longer awaiting approval', () => {
    repository.save(turn());
    expect(repository.pruneOrphans()).toBe(1);
    expect(repository.get(runId)).toBeUndefined();
  });

  it('overwrites the pending turn for the same Run', () => {
    repository.save(turn());
    const updated = turn({ prompt: 'next prompt', turnCount: 2, toolCallCount: 1,
      toolInput: { value: 'y' }, approvalId: randomUUID() });
    repository.save(updated);
    expect(repository.get(runId)).toEqual(updated);
    expect(manager.getConnection().prepare(
      'SELECT COUNT(*) AS count FROM agent_run_pending_turns').get()).toEqual({ count: 1 });
  });

  it('deletes a pending turn and reports whether a row existed', () => {
    repository.save(turn());
    expect(repository.delete(runId)).toBe(true);
    expect(repository.get(runId)).toBeUndefined();
    expect(repository.delete(runId)).toBe(false);
  });

  it.each([
    ['invalid run id', { runId: 'not-a-uuid' }],
    ['empty prompt', { prompt: '' }],
    ['oversized prompt', { prompt: 'x'.repeat(PENDING_TURN_LIMITS.prompt + 1) }],
    ['oversized protocol', { protocol: 'x'.repeat(PENDING_TURN_LIMITS.protocol + 1) }],
    ['invalid tool id', { toolId: 'Echo!' }],
    ['negative turn count', { turnCount: -1 }],
    ['oversized turn count', { turnCount: PENDING_TURN_LIMITS.count + 1 }],
    ['oversized tool call count', { toolCallCount: PENDING_TURN_LIMITS.count + 1 }],
    ['invalid approval id', { approvalId: 'not-a-uuid' }],
    ['invalid timestamp', { updatedAt: '2026-11-16' }],
    ['non-JSON tool input', { toolInput: 1n }],
    ['undefined tool input', { toolInput: undefined }],
    ['oversized tool input', { toolInput: 'x'.repeat(PENDING_TURN_LIMITS.toolInputJson) }],
  ])('rejects %s without writing', (_label, overrides) => {
    expect(() => repository.save(turn(overrides as Partial<PendingTurn>)))
      .toThrow(new PendingTurnError('VALIDATION_ERROR'));
    expect(manager.getConnection().prepare(
      'SELECT COUNT(*) AS count FROM agent_run_pending_turns').get()).toEqual({ count: 0 });
  });

  it('rejects unknown fields without writing', () => {
    const invalid = { ...turn(), extra: true } as unknown as PendingTurn;
    expect(() => repository.save(invalid)).toThrow(new PendingTurnError('VALIDATION_ERROR'));
    expect(manager.getConnection().prepare(
      'SELECT COUNT(*) AS count FROM agent_run_pending_turns').get()).toEqual({ count: 0 });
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
  });
});