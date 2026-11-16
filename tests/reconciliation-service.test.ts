import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { AuditError, AuditRepository } from '../src/electron/main/tools/audit-repository';
import { ExecutionJournalRepository } from '../src/electron/main/tools/execution-journal';
import {
  ReconciliationService, RECONCILE_PERMISSION,
} from '../src/electron/main/tools/reconciliation-service';
import { ContextAuthority } from '../src/electron/main/tools/trusted-context';

const hash = 'a'.repeat(64);
let directory: string;
let manager: DatabaseManager;
let journal: ExecutionJournalRepository;
let audit: AuditRepository;
let service: ReconciliationService;
let authority: ContextAuthority;
let context: object;
let rendererContext: object;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-reconcile-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  journal = new ExecutionJournalRepository(manager);
  audit = new AuditRepository(manager);
  authority = new ContextAuthority((session) => {
    if (session === 'reconciliation') {
      return { subjectId: 'main-reconciliation', permissions: [RECONCILE_PERMISSION],
        approvalTools: [], approvalRisks: [] };
    }
    if (session === 'renderer') {
      return { subjectId: 'renderer', permissions: [], approvalTools: [], approvalRisks: [] };
    }
    return undefined;
  });
  service = new ReconciliationService(manager, authority, journal, audit);
  context = authority.issue('reconciliation');
  rendererContext = authority.issue('renderer');
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function intent(): string {
  const requestId = randomUUID();
  journal.begin(requestId, 'echo', hash);
  return requestId;
}

function evidence(requestId: string,
  outcome: 'effect_present' | 'effect_absent' | 'unknown' = 'effect_absent') {
  return {
    requestId, outcome, source: 'manual_os' as const, reference: 'TICKET-42',
    observedAt: new Date().toISOString(), operator: 'operator-1',
  };
}

function reasons(requestId: string): string[] {
  return audit.findByRequestId(requestId).map((event) => event.reason);
}

describe('Main-only reconciliation service', () => {
  it('closes a confirmed-absent intent as failed and audits the evidence outcome', () => {
    const requestId = intent();
    expect(service.reconcileOpenIntent(evidence(requestId), context)).toEqual({
      status: 'reconciled', requestId, outcome: 'effect_absent', journalState: 'failed',
      reason: 'RECONCILED_EFFECT_ABSENT',
    });
    expect(journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'RECONCILED_EFFECT_ABSENT',
    });
    expect(audit.findByRequestId(requestId)).toMatchObject([{
      decision: 'allow', reason: 'RECONCILED_EFFECT_ABSENT', executionStatus: 'failed',
      subjectId: 'main-reconciliation', agentId: 'operator-1',
    }]);
  });

  it('closes a confirmed-present intent as failed, never as replayable success', () => {
    const requestId = intent();
    expect(service.reconcileOpenIntent(evidence(requestId, 'effect_present'), context))
      .toMatchObject({ status: 'reconciled', outcome: 'effect_present',
        journalState: 'failed', reason: 'RECONCILED_EFFECT_PRESENT' });
    expect(journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'RECONCILED_EFFECT_PRESENT',
    });
    expect(journal.find(requestId)).not.toHaveProperty('result');
    expect(journal.begin(requestId, 'echo', hash)).toEqual({
      status: 'failed', reason: 'RECONCILED_EFFECT_PRESENT',
    });
    expect(reasons(requestId)).toEqual(['RECONCILED_EFFECT_PRESENT']);
  });

  it('keeps an inconclusive intent open and records no outcome', () => {
    const requestId = intent();
    expect(service.reconcileOpenIntent(evidence(requestId, 'unknown'), context)).toEqual({
      status: 'inconclusive', requestId, journalState: 'intent',
      reason: 'RECONCILIATION_INCONCLUSIVE',
    });
    expect(journal.find(requestId)?.state).toBe('intent');
    expect(reasons(requestId)).toEqual(['RECONCILIATION_INCONCLUSIVE']);
  });

  it('is idempotent for the same outcome and leaves the terminal reason unchanged', () => {
    const requestId = intent();
    expect(service.reconcileOpenIntent(evidence(requestId, 'effect_absent'), context).status)
      .toBe('reconciled');
    expect(service.reconcileOpenIntent(evidence(requestId, 'effect_absent'), context)).toEqual({
      status: 'already_reconciled', requestId, outcome: 'effect_absent',
      journalState: 'failed', reason: 'RECONCILED_EFFECT_ABSENT',
    });
    expect(journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'RECONCILED_EFFECT_ABSENT',
    });
    expect(reasons(requestId)).toEqual([
      'RECONCILED_EFFECT_ABSENT', 'RECONCILIATION_UNCHANGED',
    ]);
  });

  it('rejects the opposite outcome as a conflict without changing the journal', () => {
    const requestId = intent();
    service.reconcileOpenIntent(evidence(requestId, 'effect_absent'), context);
    expect(service.reconcileOpenIntent(evidence(requestId, 'effect_present'), context)).toEqual({
      status: 'conflict', requestId, journalState: 'failed',
      reason: 'RECONCILIATION_CONFLICT',
    });
    expect(journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'RECONCILED_EFFECT_ABSENT',
    });
    expect(reasons(requestId)).toEqual([
      'RECONCILED_EFFECT_ABSENT', 'RECONCILIATION_CONFLICT',
    ]);
  });

  it('does not reconcile a committed result or an ordinary execution failure', () => {
    const committed = intent();
    expect(journal.commit(committed, { echoed: 'ok' })).toBe(true);
    expect(service.reconcileOpenIntent(evidence(committed, 'effect_present'), context))
      .toEqual({ status: 'not_open', requestId: committed, journalState: 'committed',
        reason: 'RECONCILIATION_NOT_OPEN' });
    expect(journal.find(committed)).toMatchObject({
      state: 'committed', result: { echoed: 'ok' },
    });

    const failed = intent();
    expect(journal.fail(failed, 'EXECUTION_FAILED')).toBe(true);
    expect(service.reconcileOpenIntent(evidence(failed, 'effect_absent'), context))
      .toEqual({ status: 'not_open', requestId: failed, journalState: 'failed',
        reason: 'RECONCILIATION_NOT_OPEN' });
    expect(journal.find(failed)).toMatchObject({
      state: 'failed', reason: 'EXECUTION_FAILED',
    });
  });

  it('reports a missing journal row without creating one', () => {
    const requestId = randomUUID();
    expect(service.reconcileOpenIntent(evidence(requestId), context)).toEqual({
      status: 'not_found', requestId, reason: 'RECONCILIATION_NOT_FOUND',
    });
    expect(journal.find(requestId)).toBeUndefined();
    expect(reasons(requestId)).toEqual(['RECONCILIATION_NOT_FOUND']);
  });

  it('rejects a renderer context and does not touch the intent', () => {
    const requestId = intent();
    expect(service.reconcileOpenIntent(evidence(requestId), rendererContext)).toMatchObject({
      status: 'unauthorized', reason: 'RECONCILIATION_UNAUTHORIZED', requestId,
    });
    expect(journal.find(requestId)?.state).toBe('intent');
    expect(reasons(requestId)).toEqual(['RECONCILIATION_UNAUTHORIZED']);
  });

  it('rejects malformed evidence before any journal transition', () => {
    const requestId = intent();
    expect(service.reconcileOpenIntent({
      requestId, outcome: 'effect_absent', source: 'manual_os', reference: 'TICKET-42',
      observedAt: new Date().toISOString(), operator: 'operator-1', extra: true,
    }, context)).toMatchObject({ status: 'invalid', reason: 'INVALID_REQUEST' });
    expect(journal.find(requestId)?.state).toBe('intent');
    expect(reasons(requestId)).toEqual(['INVALID_REQUEST']);
  });

  it('reports a corrupt journal row without changing or replaying it', () => {
    const requestId = intent();
    expect(journal.commit(requestId, { echoed: 'ok' })).toBe(true);
    manager.getConnection().prepare(
      'UPDATE tool_execution_journal SET result_json = ? WHERE request_id = ?',
    ).run('{', requestId);
    expect(service.reconcileOpenIntent(evidence(requestId), context)).toEqual({
      status: 'corrupt', requestId, reason: 'RECONCILIATION_CORRUPT',
    });
    expect(manager.getConnection().prepare(
      'SELECT state, result_json FROM tool_execution_journal WHERE request_id = ?',
    ).get(requestId)).toEqual({ state: 'committed', result_json: '{' });
    expect(reasons(requestId)).toEqual(['RECONCILIATION_CORRUPT']);
  });

  it('rolls back the journal transition when the audit insert is unavailable', () => {
    const requestId = intent();
    const unavailable = new ReconciliationService(manager, authority, journal, {
      record: () => { throw new AuditError(); },
    });
    expect(unavailable.reconcileOpenIntent(evidence(requestId), context)).toEqual({
      status: 'audit_unavailable', requestId, reason: 'AUDIT_UNAVAILABLE',
    });
    expect(journal.find(requestId)?.state).toBe('intent');
  });
});