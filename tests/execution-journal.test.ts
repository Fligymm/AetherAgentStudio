import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ExecutionJournalRepository, executionRequestHash } from '../src/electron/main/tools/execution-journal';
import type { TrustedIdentity } from '../src/electron/main/tools/trusted-context';

let directory: string;
let manager: DatabaseManager;
let journal: ExecutionJournalRepository;
const hash = executionRequestHash('echo', { value: 'ok' }, {
  subjectId: 'test-internal', actor: 'internal', policyVersion: 'trusted-tools-v2',
  permissions: ['read'], approvalTools: [], approvalRisks: [], id: 'test-context',
  expiresAt: Date.now() + 60_000,
} as TrustedIdentity);

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-journal-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  journal = new ExecutionJournalRepository(manager);
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

describe('execution journal repository', () => {
  it('records an intent, commits one result, and replays it', () => {
    const requestId = randomUUID();
    expect(journal.begin(requestId, 'echo', hash)).toEqual({ status: 'started' });
    expect(journal.openIntents()).toEqual([{ requestId, toolId: 'echo', requestHash: hash,
      state: 'intent', createdAt: expect.any(String), updatedAt: expect.any(String) }]);
    expect(journal.commit(requestId, { echoed: 'ok' })).toBe(true);
    expect(journal.find(requestId)).toMatchObject({ state: 'committed', result: { echoed: 'ok' } });
    expect(journal.begin(requestId, 'echo', hash)).toEqual({ status: 'replayed', result: { echoed: 'ok' } });
    expect(journal.openIntents()).toEqual([]);
  });

  it('refuses a reused id with a different tool, hash or committed input', () => {
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    expect(journal.begin(requestId, 'other', hash)).toEqual({ status: 'conflict' });
    expect(journal.begin(requestId, 'echo', 'b'.repeat(64))).toEqual({ status: 'conflict' });
  });

  it('reports a failed intent without retrying it', () => {
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    expect(journal.fail(requestId, 'EXECUTION_FAILED')).toBe(true);
    expect(journal.begin(requestId, 'echo', hash)).toEqual({ status: 'failed', reason: 'EXECUTION_FAILED' });
    expect(journal.reconcileOpenIntent(requestId, 'effect_present')).toBe(false);
  });

  it('closes an open intent as a fixed failure instead of a replayable success', () => {
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    expect(journal.reconcileOpenIntent(requestId, 'effect_present')).toBe(true);
    const entry = journal.find(requestId);
    expect(entry).toMatchObject({ state: 'failed', reason: 'RECONCILED_EFFECT_PRESENT' });
    expect(entry).not.toHaveProperty('result');
    expect(journal.begin(requestId, 'echo', hash))
      .toEqual({ status: 'failed', reason: 'RECONCILED_EFFECT_PRESENT' });
    expect(journal.reconcileOpenIntent(requestId, 'effect_present')).toBe(false);
    expect(journal.reconcileOpenIntent(requestId, 'effect_absent')).toBe(false);
  });

  it('records an absent effect separately without creating a result', () => {
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    expect(journal.reconcileOpenIntent(requestId, 'effect_absent')).toBe(true);
    expect(journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'RECONCILED_EFFECT_ABSENT',
    });
    expect(journal.openIntents()).toEqual([]);
  });

  it('bounds result storage and leaves the intent open on refusal', () => {
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    expect(() => journal.commit(requestId, { text: 'x'.repeat(20_000) }))
      .toThrow(/JOURNAL_RESULT_(INVALID|TOO_LARGE)/u);
    expect(journal.find(requestId)?.state).toBe('intent');
  });

  it('exposes open intents for manual recovery without replaying them', () => {
    expect(journal.recover()).toEqual({ status: 'NO_OPEN_INTENTS' });
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    const recovery = journal.recover();
    expect(recovery).toMatchObject({ status: 'RECONCILE_REQUIRED',
      intents: [{ requestId, state: 'intent' }] });
    if (recovery.status !== 'RECONCILE_REQUIRED') throw new Error('expected open intents');
    expect(Object.isFrozen(recovery.intents)).toBe(true);
  });

  it('rejects malformed persisted results instead of replaying corruption', () => {
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    expect(journal.commit(requestId, { echoed: 'ok' })).toBe(true);
    manager.getConnection().prepare('UPDATE tool_execution_journal SET result_json = ? WHERE request_id = ?')
      .run('{', requestId);
    expect(() => journal.find(requestId)).toThrow('JOURNAL_RESULT_CORRUPT');
    expect(() => journal.begin(requestId, 'echo', hash)).toThrow('JOURNAL_RESULT_CORRUPT');
  });

  it('rejects malformed identifiers and reasons before writing', () => {
    expect(() => journal.begin('not-a-uuid', 'echo', hash)).toThrow();
    expect(() => journal.begin(randomUUID(), 'Echo', hash)).toThrow();
    expect(() => journal.begin(randomUUID(), 'echo', 'short')).toThrow();
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', hash);
    expect(() => journal.fail(requestId, 'not a fixed code')).toThrow();
    expect(() => journal.reconcileOpenIntent(requestId, 'unknown' as never))
      .toThrow('RECONCILE_OUTCOME_INVALID');
    expect(journal.find(requestId)?.state).toBe('intent');
  });
});