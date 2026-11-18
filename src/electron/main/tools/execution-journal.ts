import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseManager } from '../database/database-manager.js';
import { DatabaseRepository } from '../database/repository.js';
import type { TrustedIdentity } from './trusted-context.js';
import type { AuditEvent, AuditSink } from './audit.js';
import { boundedJson } from './bounded-json.js';

export type ExecutionJournalState = 'intent' | 'committed' | 'failed';
export type ReconciliationOutcome = 'effect_present' | 'effect_absent';
export const RECONCILED_EFFECT_PRESENT = 'RECONCILED_EFFECT_PRESENT';
export const RECONCILED_EFFECT_ABSENT = 'RECONCILED_EFFECT_ABSENT';

export function reconciliationReason(outcome: ReconciliationOutcome): string {
  return outcome === 'effect_present' ? RECONCILED_EFFECT_PRESENT : RECONCILED_EFFECT_ABSENT;
}

export function isReconciliationReason(reason: string | undefined): boolean {
  return reason === RECONCILED_EFFECT_PRESENT || reason === RECONCILED_EFFECT_ABSENT;
}
export interface ExecutionJournalEntry {
  readonly requestId: string;
  readonly toolId: string;
  readonly requestHash: string;
  readonly state: ExecutionJournalState;
  readonly result?: unknown;
  readonly reason?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ExecutionJournalBegin =
  | { status: 'started' }
  | { status: 'replayed'; result: unknown }
  | { status: 'unknown'; reason: string }
  | { status: 'failed'; reason: string }
  | { status: 'conflict' };

export type ExecutionJournalPreview = Exclude<ExecutionJournalBegin, { status: 'started' }>
  | { status: 'not_found' };

const requestIdSchema = z.uuid();
const hashSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const toolIdSchema = z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u).max(100);
const reasonSchema = z.string().regex(/^[A-Z0-9_]{1,100}$/u);
const MAX_RESULT_BYTES = 16_384;
const fail = (code: string): never => { throw new Error(code); };

interface Row {
  readonly requestId: string;
  readonly toolId: string;
  readonly requestHash: string;
  readonly state: ExecutionJournalState;
  readonly resultJson: string | null;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Durable intent/commit journal for ToolExecutor effects.
 *
 * A row is inserted before the tool runs and committed only after the effect
 * returns. An `intent` row after a crash is reported as unknown and is never
 * retried automatically. This is not an atomic commit with an external effect
 * or a substitute for independent OS reconciliation.
 */
export class ExecutionJournalRepository extends DatabaseRepository {
  constructor(manager: DatabaseManager) { super(manager); }

  begin(requestId: string, toolId: string, requestHash: string): ExecutionJournalBegin {
    requestIdSchema.parse(requestId);
    toolIdSchema.parse(toolId);
    hashSchema.parse(requestHash);
    const existing = this.find(requestId);
    if (existing) return this.classify(existing, toolId, requestHash);
    const now = new Date().toISOString();
    this.execute(`INSERT INTO tool_execution_journal
      (request_id, tool_id, request_hash, state, result_json, reason, created_at, updated_at)
      VALUES (?, ?, ?, 'intent', NULL, NULL, ?, ?)`, [requestId, toolId, requestHash, now, now]);
    return { status: 'started' };
  }

  /**
   * Atomically create the effect intent and its pre-effect audit row. If the
   * audit insert fails, the intent is rolled back and no effect may start.
   */
  beginWithAudit(requestId: string, toolId: string, requestHash: string,
    event: AuditEvent, audit: AuditSink): ExecutionJournalBegin {
    return this.transaction(() => {
      const began = this.begin(requestId, toolId, requestHash);
      if (began.status === 'started') audit.record(event);
      return began;
    });
  }

  /**
   * Caller must already own a transaction (used with approval consumption).
   * The journal intent and pre-effect audit then commit with the approval.
   */
  beginWithAuditInTransaction(requestId: string, toolId: string, requestHash: string,
    event: AuditEvent, audit: AuditSink): ExecutionJournalBegin {
    const began = this.begin(requestId, toolId, requestHash);
    if (began.status === 'started') audit.record(event);
    return began;
  }

  /** Read-only check for a durable result before approval consumption or a new intent. */
  preview(requestId: string, toolId: string, requestHash: string): ExecutionJournalPreview {
    requestIdSchema.parse(requestId);
    toolIdSchema.parse(toolId);
    hashSchema.parse(requestHash);
    const existing = this.find(requestId);
    return existing ? this.classify(existing, toolId, requestHash) : { status: 'not_found' };
  }

  private classify(existing: ExecutionJournalEntry, toolId: string,
    requestHash: string): Exclude<ExecutionJournalBegin, { status: 'started' }> {
    if (existing.requestHash !== requestHash || existing.toolId !== toolId) return { status: 'conflict' };
    if (existing.state === 'committed') return { status: 'replayed', result: existing.result };
    if (existing.state === 'failed') return { status: 'failed', reason: existing.reason ?? 'EXECUTION_FAILED' };
    return { status: 'unknown', reason: 'EXECUTION_OUTCOME_UNKNOWN' };
  }

  commit(requestId: string, result: unknown): boolean {
    requestIdSchema.parse(requestId);
    const text = result === undefined ? null : this.resultText(result);
    const changed = this.execute(`UPDATE tool_execution_journal
      SET state = 'committed', result_json = ?, reason = NULL, updated_at = ?
      WHERE request_id = ? AND state = 'intent'`, [text, new Date().toISOString(), requestId]);
    return changed.changes === 1;
  }

  /**
   * Commit the journal row and the completion audit row in one SQLite transaction.
   * If the audit insert fails, the journal remains an open intent and the effect
   * must be reconciled from independent evidence; it is never reported as a success.
   */
  commitWithAudit(requestId: string, result: unknown, event: AuditEvent, audit: AuditSink): boolean {
    return this.transaction(() => {
      const changed = this.commit(requestId, result);
      if (!changed) throw new Error('JOURNAL_COMMIT_CONFLICT');
      audit.record(event);
      return true;
    });
  }

  fail(requestId: string, reason: string): boolean {
    requestIdSchema.parse(requestId);
    reasonSchema.parse(reason);
    const changed = this.execute(`UPDATE tool_execution_journal
      SET state = 'failed', result_json = NULL, reason = ?, updated_at = ?
      WHERE request_id = ? AND state = 'intent'`, [reason, new Date().toISOString(), requestId]);
    return changed.changes === 1;
  }

  /** Atomic counterpart of fail() for a final audit row. */
  failWithAudit(requestId: string, reason: string, event: AuditEvent, audit: AuditSink): boolean {
    return this.transaction(() => {
      const changed = this.fail(requestId, reason);
      if (!changed) throw new Error('JOURNAL_FAIL_CONFLICT');
      audit.record(event);
      return true;
    });
  }

  find(requestId: string): ExecutionJournalEntry | undefined {
    requestIdSchema.parse(requestId);
    const row = this.queryOne<Row>(`SELECT request_id AS requestId, tool_id AS toolId,
      request_hash AS requestHash, state, result_json AS resultJson, reason,
      created_at AS createdAt, updated_at AS updatedAt
      FROM tool_execution_journal WHERE request_id = ?`, [requestId]);
    return row ? this.decode(row) : undefined;
  }

  openIntents(): ExecutionJournalEntry[] {
    const rows = this.query<Row>(`SELECT request_id AS requestId, tool_id AS toolId,
      request_hash AS requestHash, state, result_json AS resultJson, reason,
      created_at AS createdAt, updated_at AS updatedAt
      FROM tool_execution_journal WHERE state = 'intent' ORDER BY created_at, rowid LIMIT 1001`);
    if (rows.length > 1000) fail('JOURNAL_RECOVERY_TRUNCATED');
    return rows.map((row) => this.decode(row));
  }

  /**
   * Startup inspection only. Open intents are never replayed automatically
   * because the external effect may already have happened.
   */
  recover(): { status: 'NO_OPEN_INTENTS' } | {
    status: 'RECONCILE_REQUIRED'; intents: readonly ExecutionJournalEntry[];
  } {
    const intents = this.openIntents();
    return intents.length === 0 ? { status: 'NO_OPEN_INTENTS' }
      : { status: 'RECONCILE_REQUIRED', intents: Object.freeze(intents) };
  }

  /**
   * Close an open intent using independent operator evidence.
   *
   * Both outcomes close as `failed` with a fixed reconciliation reason. This is
   * deliberate: `committed` is replayable as a success, and reconciliation has no
   * trustworthy result JSON. A confirmed present effect must therefore never be
   * converted into a silent success. `unknown` is not accepted here; it must stay
   * open for further human investigation.
   */
  reconcileOpenIntent(requestId: string, outcome: ReconciliationOutcome): boolean {
    requestIdSchema.parse(requestId);
    if (outcome !== 'effect_present' && outcome !== 'effect_absent') {
      throw new Error('RECONCILE_OUTCOME_INVALID');
    }
    const changed = this.execute(`UPDATE tool_execution_journal
      SET state = 'failed', result_json = NULL, reason = ?, updated_at = ?
      WHERE request_id = ? AND state = 'intent'`,
    [reconciliationReason(outcome), new Date().toISOString(), requestId]);
    return changed.changes === 1;
  }

  private resultText(result: unknown): string {
    let text: string;
    try { text = JSON.stringify(boundedJson(result)); } catch { return fail('JOURNAL_RESULT_INVALID'); }
    if (Buffer.byteLength(text, 'utf8') > MAX_RESULT_BYTES) fail('JOURNAL_RESULT_TOO_LARGE');
    return text;
  }

  private decode(row: Row): ExecutionJournalEntry {
    if (!['intent', 'committed', 'failed'].includes(row.state)) fail('JOURNAL_STATE_INVALID');
    let result: unknown;
    if (row.resultJson !== null) {
      try { result = JSON.parse(row.resultJson); } catch { fail('JOURNAL_RESULT_CORRUPT'); }
    }
    return Object.freeze({
      requestId: requestIdSchema.parse(row.requestId),
      toolId: toolIdSchema.parse(row.toolId),
      requestHash: hashSchema.parse(row.requestHash),
      state: row.state,
      ...(row.resultJson === null ? {} : { result }),
      ...(row.reason === null ? {} : { reason: reasonSchema.parse(row.reason) }),
      createdAt: z.iso.datetime().parse(row.createdAt),
      updatedAt: z.iso.datetime().parse(row.updatedAt),
    });
  }
}

export function executionRequestHash(toolId: string, input: unknown, identity: TrustedIdentity): string {
  return createHash('sha256').update(JSON.stringify({ toolId, input: boundedJson(input),
    context: { subjectId: identity.subjectId, actor: identity.actor,
      policyVersion: identity.policyVersion, permissions: [...identity.permissions].sort() },
  })).digest('hex');
}