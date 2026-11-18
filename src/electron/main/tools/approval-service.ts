import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseManager } from '../database/database-manager.js';
import { DatabaseRepository } from '../database/repository.js';
import { contextHash, POLICY_VERSION, requestHash } from './approval-binding.js';
import { approvalBindingV2ForIdentity } from './approval-binding-v2.js';
import type { PolicyEngine } from './policy-engine.js';
import { approvalAuditSchema, type ApprovalAuditEvent } from './audit.js';
import { approvalListRequestSchema, type ApprovalListRequest } from '../../../shared/approval.js';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'consumed';
export interface ApprovalRecord {
  id: string;
  requestId: string;
  toolId: string;
  requestHash: string;
  contextHash: string;
  policyVersion: string;
  bindingVersion: 1 | 2;
  previewJson: string | null;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  consumedAt: string | null;
}
export interface ApprovalRequest {
  requestId: string;
  toolId: string;
  input: unknown;
  context: unknown;
  expectedInputHash?: string;
  agentId?: string;
  runId?: string;
  preview?: unknown;
}
const idSchema = z.uuid();
const selection = `id, request_id AS requestId, tool_id AS toolId,
  request_hash AS requestHash, context_hash AS contextHash, policy_version AS policyVersion,
  binding_version AS bindingVersion, preview_json AS previewJson,
  status, created_at AS createdAt, expires_at AS expiresAt,
  resolved_at AS resolvedAt, consumed_at AS consumedAt`;

export class ApprovalError extends Error {
  constructor() { super('APPROVAL_UNAVAILABLE'); }
}

/** Trusted Main-only authority. Never expose this object or its transitions through generic IPC. */
export class ApprovalService extends DatabaseRepository {
  constructor(
    manager: DatabaseManager,
    private readonly policy: PolicyEngine,
    private readonly clock: () => number = Date.now,
  ) { super(manager); }

  create(request: ApprovalRequest, ttlMs = 300000): ApprovalRecord {
    try {
      idSchema.parse(request.requestId);
      if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 3600000) throw new ApprovalError();
      const result = this.policy.evaluate(request.toolId, request.input, request.context);
      if (result.decision !== 'require_approval') throw new ApprovalError();
      const now = this.clock();
      const hash = requestHash(request.toolId, result.input);
      if (request.expectedInputHash !== undefined && request.expectedInputHash !== hash) throw new ApprovalError();
      const identity = this.policy.identity(request.context)!;
      const previewJson = request.preview === undefined ? null : JSON.stringify(request.preview);
      if (previewJson !== null && previewJson.length > 4096) throw new Error();
      const bindingVersion: 1 | 2 = request.agentId !== undefined && request.runId !== undefined ? 2 : 1;
      const binding = bindingVersion === 2
        ? approvalBindingV2ForIdentity(identity, { agentId: request.agentId!, runId: request.runId!,
          toolId: request.toolId, inputDigest: hash, scope: 'call' })
        : contextHash(identity);
      const record: ApprovalRecord = {
        id: randomUUID(), requestId: request.requestId, toolId: request.toolId,
        requestHash: hash, contextHash: binding,
        policyVersion: POLICY_VERSION, bindingVersion, previewJson, status: 'pending',
        createdAt: new Date(now).toISOString(), expiresAt: new Date(now + ttlMs).toISOString(),
        resolvedAt: null, consumedAt: null,
      };
      this.transaction(() => {
        this.execute(`INSERT INTO tool_approvals
        (id, request_id, tool_id, request_hash, context_hash, policy_version, binding_version,
         preview_json, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.requestId, record.toolId, record.requestHash, record.contextHash,
          record.policyVersion, record.bindingVersion, record.previewJson,
          record.status, record.createdAt, record.expiresAt]);
        this.lifecycle(record, null, 'pending', 'APPROVAL_CREATED', this.policy.identity(request.context)?.subjectId);
      });
      return record;
    } catch { throw new ApprovalError(); }
  }

  list(input: ApprovalListRequest): ApprovalRecord[] {
    const parsed = approvalListRequestSchema.safeParse(input);
    if (!parsed.success) throw new ApprovalError();
    try {
      const rows = parsed.data.status === undefined
        ? this.query<ApprovalRecord>(`SELECT ${selection} FROM tool_approvals
          ORDER BY created_at DESC, id DESC LIMIT ?`, [parsed.data.limit])
        : this.query<ApprovalRecord>(`SELECT ${selection} FROM tool_approvals
          WHERE status = ? AND (status != 'pending' OR expires_at > ?)
          ORDER BY created_at DESC, id DESC LIMIT ?`,
          [parsed.data.status, new Date().toISOString(), parsed.data.limit]);
      return rows;
    } catch { throw new ApprovalError(); }
  }

  get(id: string): ApprovalRecord | undefined {
    try {
      idSchema.parse(id);
      this.expire(id);
      return this.queryOne<ApprovalRecord>(`SELECT ${selection} FROM tool_approvals WHERE id = ?`, [id]);
    } catch { throw new ApprovalError(); }
  }

  resolve(id: string, status: 'approved' | 'denied', approver?: unknown): boolean {
    try {
      idSchema.parse(id);
      if (status !== 'approved' && status !== 'denied') throw new ApprovalError();
      this.expire(id);
      return this.transaction(() => {
        const record = this.queryOne<ApprovalRecord>(`SELECT ${selection} FROM tool_approvals WHERE id = ?`, [id]);
        if (!record) return false;
        const identity = this.policy.approver(approver, record.toolId);
        if (!identity) {
          this.lifecycle(record, record.status, record.status, 'APPROVAL_PERMISSION_DENIED',
            this.policy.identity(approver)?.subjectId);
          return false;
        }
        const now = new Date(this.clock()).toISOString();
        const changed = this.execute(`UPDATE tool_approvals SET status = ?, resolved_at = ?
        WHERE id = ? AND status = 'pending' AND expires_at > ? AND policy_version = ?
        AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        [status, now, id, now, POLICY_VERSION]).changes === 1;
        this.lifecycle(record, record.status, changed ? status : record.status,
          changed ? (status === 'approved' ? 'APPROVAL_APPROVED' : 'APPROVAL_DENIED') : 'APPROVAL_STATE_DENIED',
          identity.subjectId);
        return changed;
      });
    } catch { throw new ApprovalError(); }
  }

  consume(id: string, request: ApprovalRequest): boolean {
    return this.consumeWith(id, request, () => undefined).consumed;
  }

  /**
   * Consume the approval and write the journal intent in the same transaction.
   * If the callback throws, approval consumption and the intent roll back.
   */
  consumeWith<T>(id: string, request: ApprovalRequest,
    effect: () => T): { consumed: boolean; value?: T } {
    try {
      idSchema.parse(id);
      idSchema.parse(request.requestId);
      this.expire(id);
      return this.transaction(() => {
        const record = this.queryOne<ApprovalRecord>(
          `SELECT ${selection} FROM tool_approvals WHERE id = ?`, [id]);
        if (!record) return { consumed: false };
        const reject = () => {
          this.lifecycle(record, record.status, record.status, 'APPROVAL_BINDING_DENIED',
            this.policy.identity(request.context)?.subjectId);
          return { consumed: false };
        };
        const result = this.policy.evaluate(request.toolId, request.input, request.context);
        if (result.decision !== 'require_approval') return reject();
        const hash = requestHash(request.toolId, result.input);
        if (request.expectedInputHash !== undefined && request.expectedInputHash !== hash) {
          return reject();
        }
        const identity = this.policy.identity(request.context)!;
        let binding: string;
        if (record.bindingVersion === 2) {
          if (request.agentId === undefined || request.runId === undefined) return reject();
          binding = approvalBindingV2ForIdentity(identity, { agentId: request.agentId,
            runId: request.runId, toolId: request.toolId, inputDigest: hash, scope: 'call' });
        } else {
          binding = contextHash(identity);
        }
        const now = new Date(this.clock()).toISOString();
        const changed = this.execute(`UPDATE tool_approvals SET status = 'consumed', consumed_at = ?
          WHERE id = ? AND request_id = ? AND tool_id = ? AND request_hash = ?
          AND context_hash = ? AND policy_version = ? AND binding_version = ?
          AND status = 'approved' AND expires_at > ?
          AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        [now, id, request.requestId, request.toolId, hash, binding, POLICY_VERSION,
          record.bindingVersion, now]).changes === 1;
        if (!changed) return reject();
        this.lifecycle(record, record.status, 'consumed', 'APPROVAL_CONSUMED',
          this.policy.identity(request.context)?.subjectId);
        return { consumed: true, value: effect() };
      });
    } catch { throw new ApprovalError(); }
  }

  private expire(id: string): void {
    this.transaction(() => {
      const record = this.queryOne<ApprovalRecord>(`SELECT ${selection} FROM tool_approvals WHERE id = ?`, [id]);
      const now = new Date(this.clock()).toISOString();
      const changed = this.execute(`UPDATE tool_approvals SET status = 'expired', resolved_at = COALESCE(resolved_at, ?)
        WHERE id = ? AND status IN ('pending', 'approved') AND
        (expires_at <= ? OR expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [now, id, now]);
      if (changed.changes === 1 && record) this.lifecycle(record, record.status, 'expired', 'APPROVAL_EXPIRED');
    });
  }

  private lifecycle(record: ApprovalRecord, from: ApprovalStatus | null, to: ApprovalStatus,
    reason: ApprovalAuditEvent['reason'], subjectId?: string): void {
    const event = approvalAuditSchema.parse({
      id: randomUUID(), approvalId: record.id, requestId: record.requestId, toolId: record.toolId,
      subjectId: subjectId ?? null, fromStatus: from, toStatus: to, reason,
      createdAt: new Date(this.clock()).toISOString(),
    });
    this.execute(`INSERT INTO approval_audit_events
      (id, approval_id, request_id, tool_id, subject_id, from_status, to_status, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [event.id, event.approvalId, event.requestId, event.toolId, event.subjectId,
      event.fromStatus, event.toStatus, event.reason, event.createdAt]);
  }
}
