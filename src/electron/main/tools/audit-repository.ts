import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseManager } from '../database/database-manager.js';
import { DatabaseRepository } from '../database/repository.js';
import { approvalAuditSchema, safeAuditEvent, type ApprovalAuditEvent, type AuditEvent, type AuditSink } from './audit.js';

export interface StoredAuditEvent extends AuditEvent { readonly id: string }

export class AuditError extends Error {
  constructor() { super('AUDIT_UNAVAILABLE'); }
}

export class AuditRepository extends DatabaseRepository implements AuditSink {
  constructor(manager: DatabaseManager) { super(manager); }

  findApprovalEvents(requestId: string): { events: ApprovalAuditEvent[]; hasMore: boolean } {
    try {
      z.uuid().parse(requestId);
      const rows = this.query(`SELECT id, approval_id AS approvalId, request_id AS requestId,
        tool_id AS toolId, subject_id AS subjectId, from_status AS fromStatus,
        to_status AS toStatus, reason, created_at AS createdAt FROM approval_audit_events
        WHERE request_id = ? ORDER BY created_at, rowid LIMIT 1001`, [requestId]);
      return { events: rows.slice(0, 1000).map((row) => approvalAuditSchema.parse(row)), hasMore: rows.length > 1000 };
    } catch { throw new AuditError(); }
  }

  record(event: AuditEvent): undefined {
    try {
      const safe = safeAuditEvent(event);
      this.execute(`INSERT INTO tool_audit_events
        (id, request_id, tool_id, risk_level, agent_id, decision, reason, approval_status,
         execution_status, created_at, input_summary, output_summary, subject_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), safe.requestId, safe.toolId, safe.riskLevel ?? null, safe.agentId ?? null,
        safe.decision, safe.reason, safe.approvalStatus ?? null, safe.executionStatus, safe.createdAt,
        safe.inputSummary ?? null, safe.outputSummary ?? null, safe.subjectId ?? null]);
    } catch { throw new AuditError(); }
  }

  findByRequestId(requestId: string): StoredAuditEvent[] {
    const page = this.findPageByRequestId(requestId);
    if (page.hasMore) throw new AuditError();
    return page.events;
  }

  findPageByRequestId(requestId: string): { events: StoredAuditEvent[]; hasMore: boolean } {
    try {
      z.uuid().parse(requestId);
      const rows = this.query<StoredAuditEvent>(`SELECT
        id, request_id AS requestId, tool_id AS toolId, risk_level AS riskLevel, agent_id AS agentId,
        subject_id AS subjectId, decision, reason, approval_status AS approvalStatus, execution_status AS executionStatus,
        created_at AS createdAt, input_summary AS inputSummary, output_summary AS outputSummary
        FROM tool_audit_events WHERE request_id = ? ORDER BY created_at, rowid LIMIT 1001`, [requestId]);
      return { hasMore: rows.length > 1000, events: rows.slice(0, 1000).map((row) => ({
        id: z.uuid().parse(row.id),
        ...safeAuditEvent(Object.fromEntries(Object.entries(row)
          .filter(([key, value]) => key !== 'id' && value !== null)) as unknown as AuditEvent),
      })) };
    } catch { throw new AuditError(); }
  }
}
