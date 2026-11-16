import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseManager } from '../database/database-manager.js';
import { DatabaseRepository } from '../database/repository.js';
import { AuditError } from './audit-repository.js';
import type { AuditDecision, AuditExecutionStatus, AuditSink } from './audit.js';
import {
  isReconciliationReason, reconciliationReason,
  type ExecutionJournalEntry, type ExecutionJournalRepository, type ReconciliationOutcome,
} from './execution-journal.js';
import type { ContextAuthority, TrustedIdentity } from './trusted-context.js';

export const RECONCILE_PERMISSION = 'tool:reconcile';

const evidenceSchema = z.strictObject({
  requestId: z.uuid(),
  outcome: z.enum(['effect_present', 'effect_absent', 'unknown']),
  source: z.enum(['manual_os', 'provider_api', 'filesystem_manifest']),
  reference: z.string().regex(/^[A-Za-z0-9._:/-]{1,200}$/u),
  observedAt: z.iso.datetime(),
  operator: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/u),
});
type Evidence = z.infer<typeof evidenceSchema>;

export type ReconciliationResult =
  | {
    readonly status: 'reconciled'; readonly requestId: string;
    readonly outcome: ReconciliationOutcome; readonly journalState: 'failed';
    readonly reason: string; readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'already_reconciled'; readonly requestId: string;
    readonly outcome: ReconciliationOutcome; readonly journalState: 'failed';
    readonly reason: string; readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'conflict'; readonly requestId: string;
    readonly journalState: 'failed'; readonly reason: 'RECONCILIATION_CONFLICT';
    readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'not_open'; readonly requestId: string;
    readonly journalState: 'intent' | 'committed' | 'failed';
    readonly reason: 'RECONCILIATION_NOT_OPEN'; readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'inconclusive'; readonly requestId: string;
    readonly journalState: 'intent'; readonly reason: 'RECONCILIATION_INCONCLUSIVE';
    readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'not_found'; readonly requestId: string;
    readonly reason: 'RECONCILIATION_NOT_FOUND'; readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'corrupt'; readonly requestId: string;
    readonly reason: 'RECONCILIATION_CORRUPT'; readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'unauthorized'; readonly reason: 'RECONCILIATION_UNAUTHORIZED';
    readonly requestId?: string; readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'invalid'; readonly reason: 'INVALID_REQUEST';
    readonly requestId?: string; readonly auditStatus?: 'unavailable';
  }
  | {
    readonly status: 'audit_unavailable'; readonly reason: 'AUDIT_UNAVAILABLE';
    readonly requestId?: string;
  };

/**
 * Main-only reconciliation boundary.
 *
 * The service never executes a tool. It closes an open intent using independent
 * operator evidence, writes one audit row, and keeps the journal immutable after
 * closure. It is deliberately not exposed through IPC or preload.
 */
export class ReconciliationService extends DatabaseRepository {
  constructor(
    manager: DatabaseManager,
    private readonly authority: ContextAuthority,
    private readonly journal: ExecutionJournalRepository,
    private readonly audit: AuditSink,
  ) {
    super(manager);
  }

  reconcileOpenIntent(input: unknown, context: unknown): ReconciliationResult {
    const identity = this.authority.verify(context);
    const requestedId = this.requestIdOf(input);
    if (!identity || !identity.permissions.includes(RECONCILE_PERMISSION)) {
      const recorded = this.record(requestedId ?? this.fallbackRequestId(), 'invalid-request',
        'deny', 'RECONCILIATION_UNAUTHORIZED', 'not_started', undefined);
      return recorded
        ? { status: 'unauthorized', reason: 'RECONCILIATION_UNAUTHORIZED',
          ...(requestedId ? { requestId: requestedId } : {}) }
        : { status: 'audit_unavailable', reason: 'AUDIT_UNAVAILABLE',
          ...(requestedId ? { requestId: requestedId } : {}) };
    }

    let evidence: Evidence;
    try { evidence = evidenceSchema.parse(input); } catch {
      const recorded = this.record(requestedId ?? this.fallbackRequestId(), 'invalid-request',
        'invalid', 'INVALID_REQUEST', 'not_started', identity);
      return recorded
        ? { status: 'invalid', reason: 'INVALID_REQUEST',
          ...(requestedId ? { requestId: requestedId } : {}) }
        : { status: 'audit_unavailable', reason: 'AUDIT_UNAVAILABLE',
          ...(requestedId ? { requestId: requestedId } : {}) };
    }

    let entry: ExecutionJournalEntry | undefined;
    try { entry = this.journal.find(evidence.requestId); } catch {
      const recorded = this.record(evidence.requestId, 'invalid-request',
        'invalid', 'RECONCILIATION_CORRUPT', 'not_started', identity, evidence.operator);
      return recorded
        ? { status: 'corrupt', requestId: evidence.requestId, reason: 'RECONCILIATION_CORRUPT' }
        : { status: 'audit_unavailable', requestId: evidence.requestId, reason: 'AUDIT_UNAVAILABLE' };
    }
    if (!entry) {
      const recorded = this.record(evidence.requestId, 'invalid-request',
        'invalid', 'RECONCILIATION_NOT_FOUND', 'not_started', identity, evidence.operator);
      return recorded
        ? { status: 'not_found', requestId: evidence.requestId, reason: 'RECONCILIATION_NOT_FOUND' }
        : { status: 'audit_unavailable', requestId: evidence.requestId, reason: 'AUDIT_UNAVAILABLE' };
    }

    if (entry.state !== 'intent') {
      return this.classifyClosed(entry, evidence, identity);
    }

    if (evidence.outcome === 'unknown') {
      const recorded = this.record(entry.requestId, entry.toolId, 'allow',
        'RECONCILIATION_INCONCLUSIVE', 'failed', identity, evidence.operator);
      return recorded
        ? { status: 'inconclusive', requestId: entry.requestId, journalState: 'intent',
          reason: 'RECONCILIATION_INCONCLUSIVE' }
        : { status: 'audit_unavailable', requestId: entry.requestId, reason: 'AUDIT_UNAVAILABLE' };
    }

    const outcome: ReconciliationOutcome = evidence.outcome;
    const reason = reconciliationReason(outcome);
    let changed: boolean;
    try {
      changed = this.transaction(() => {
        const updated = this.journal.reconcileOpenIntent(entry.requestId, outcome);
        if (updated) {
          // The audit insert and journal update share one SQLite transaction;
          // an audit failure throws and rolls the journal change back.
          this.audit.record({
            requestId: entry.requestId, createdAt: new Date().toISOString(), toolId: entry.toolId,
            decision: 'allow', reason, executionStatus: 'failed',
            subjectId: identity.subjectId, agentId: evidence.operator,
          });
        }
        return updated;
      });
    } catch (error) {
      if (error instanceof AuditError) {
        return { status: 'audit_unavailable', requestId: entry.requestId, reason: 'AUDIT_UNAVAILABLE' };
      }
      const recorded = this.record(entry.requestId, entry.toolId, 'invalid',
        'RECONCILIATION_CORRUPT', 'not_started', identity, evidence.operator);
      return recorded
        ? { status: 'corrupt', requestId: entry.requestId, reason: 'RECONCILIATION_CORRUPT' }
        : { status: 'audit_unavailable', requestId: entry.requestId, reason: 'AUDIT_UNAVAILABLE' };
    }
    if (changed) {
      return { status: 'reconciled', requestId: entry.requestId, outcome,
        journalState: 'failed', reason };
    }

    // A concurrent writer changed the state between find and update. Re-read and
    // classify without ever starting another transition.
    let latest: ExecutionJournalEntry | undefined;
    try { latest = this.journal.find(entry.requestId); } catch {
      return { status: 'corrupt', requestId: entry.requestId, reason: 'RECONCILIATION_CORRUPT' };
    }
    return latest ? this.classifyClosed(latest, evidence, identity)
      : { status: 'conflict', requestId: entry.requestId, journalState: 'failed',
        reason: 'RECONCILIATION_CONFLICT' };
  }

  private classifyClosed(
    entry: ExecutionJournalEntry, evidence: Evidence, identity: TrustedIdentity,
  ): ReconciliationResult {
    if (evidence.outcome !== 'unknown') {
      const expected = reconciliationReason(evidence.outcome);
      if (entry.state === 'failed' && entry.reason === expected) {
        const recorded = this.record(entry.requestId, entry.toolId, 'allow',
          'RECONCILIATION_UNCHANGED', 'failed', identity, evidence.operator);
        return recorded
          ? { status: 'already_reconciled', requestId: entry.requestId,
            outcome: evidence.outcome, journalState: 'failed', reason: expected }
          : { status: 'audit_unavailable', requestId: entry.requestId, reason: 'AUDIT_UNAVAILABLE' };
      }
      if (entry.state === 'failed' && isReconciliationReason(entry.reason)) {
        const recorded = this.record(entry.requestId, entry.toolId, 'invalid',
          'RECONCILIATION_CONFLICT', 'failed', identity, evidence.operator);
        return recorded
          ? { status: 'conflict', requestId: entry.requestId, journalState: 'failed',
            reason: 'RECONCILIATION_CONFLICT' }
          : { status: 'audit_unavailable', requestId: entry.requestId, reason: 'AUDIT_UNAVAILABLE' };
      }
    }
    const recorded = this.record(entry.requestId, entry.toolId, 'invalid',
      'RECONCILIATION_NOT_OPEN', 'not_started', identity, evidence.operator);
    return recorded
      ? { status: 'not_open', requestId: entry.requestId, journalState: entry.state,
        reason: 'RECONCILIATION_NOT_OPEN' }
      : { status: 'audit_unavailable', requestId: entry.requestId, reason: 'AUDIT_UNAVAILABLE' };
  }

  private record(
    requestId: string, toolId: string, decision: AuditDecision, reason: string,
    executionStatus: AuditExecutionStatus, identity?: TrustedIdentity, operator?: string,
  ): boolean {
    try {
      this.audit.record({
        requestId, createdAt: new Date().toISOString(), toolId, decision, reason, executionStatus,
        ...(identity ? { subjectId: identity.subjectId } : {}),
        ...(operator ? { agentId: operator } : {}),
      });
      return true;
    } catch {
      return false;
    }
  }

  private requestIdOf(input: unknown): string | undefined {
    if (input === null || typeof input !== 'object') return undefined;
    const value = (input as { requestId?: unknown }).requestId;
    return typeof value === 'string' && z.uuid().safeParse(value).success ? value : undefined;
  }

  private fallbackRequestId(): string {
    return randomUUID();
  }
}