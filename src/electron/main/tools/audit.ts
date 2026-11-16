import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { toolRiskLevelSchema } from './tool-registry.js';
import type { ToolRiskLevel } from './tool-registry.js';

export type AuditDecision = 'allow' | 'deny' | 'require_approval' | 'invalid';
/** Invocation reports, not proof of terminal commit or confirmed external side effects. */
export type AuditExecutionStatus = 'not_started' | 'awaiting_approval' | 'succeeded' | 'failed';

export interface AuditEvent {
  readonly requestId: string;
  readonly createdAt: string;
  readonly toolId: string;
  readonly riskLevel?: ToolRiskLevel;
  readonly agentId?: string;
  readonly subjectId?: string;
  readonly decision: AuditDecision;
  readonly reason: string;
  readonly approvalStatus?: 'not_required' | 'pending' | 'approved' | 'denied' | 'invalid' | 'expired' | 'consumed';
  readonly executionStatus: AuditExecutionStatus;
  readonly inputSummary?: string;
  readonly outputSummary?: string;
}

export interface AuditSink {
  /** Trusted synchronous adapter: finish the write before returning undefined, or throw.
   * Memory sinks acknowledge memory only; this is not a crash-atomic durability proof.
   * Never detach work or return a Promise/thenable as a write acknowledgement.
   */
  record(event: AuditEvent): undefined;
}

const approvalState = z.enum(['pending', 'approved', 'denied', 'expired', 'consumed']);
export const approvalAuditSchema = z.strictObject({
  id: z.uuid(), approvalId: z.uuid(), requestId: z.uuid(),
  toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/).max(100),
  subjectId: z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/).nullable(),
  fromStatus: approvalState.nullable(), toStatus: approvalState,
  reason: z.enum(['APPROVAL_CREATED', 'APPROVAL_APPROVED', 'APPROVAL_DENIED',
    'APPROVAL_CONSUMED', 'APPROVAL_EXPIRED', 'APPROVAL_PERMISSION_DENIED',
    'APPROVAL_STATE_DENIED', 'APPROVAL_BINDING_DENIED']),
  createdAt: z.iso.datetime(),
});
export type ApprovalAuditEvent = z.infer<typeof approvalAuditSchema>;

export const auditEventSchema = z.strictObject({
  requestId: z.uuid(),
  createdAt: z.iso.datetime(),
  toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/).max(100),
  riskLevel: toolRiskLevelSchema.optional(),
  agentId: z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/).optional(),
  subjectId: z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/).optional(),
  decision: z.enum(['allow', 'deny', 'require_approval', 'invalid']),
  reason: z.enum([
    'INVALID_REQUEST', 'INVALID_PARAMETERS', 'TOOL_DISABLED', 'MISSING_PERMISSION',
    'HIGH_RISK_DENIED', 'APPROVAL_REQUIRED', 'ALLOWED', 'POLICY_ERROR',
    'APPROVAL_UNAVAILABLE', 'APPROVAL_NOT_VALID', 'APPROVAL_CONSUMED',
    'APPROVAL_NOT_APPLICABLE', 'EXECUTED', 'EXECUTION_FAILED', 'OUTPUT_INVALID', 'LIFECYCLE_INVALIDATED',
    'INVALID_OPTIONS', 'REQUEST_CONFLICT', 'JOURNAL_UNAVAILABLE', 'EXECUTION_OUTCOME_UNKNOWN',
    'EXECUTION_CANCELLED', 'EXECUTION_TIMED_OUT',
    'RECONCILED_EFFECT_PRESENT', 'RECONCILED_EFFECT_ABSENT',
    'RECONCILIATION_UNCHANGED', 'RECONCILIATION_CONFLICT', 'RECONCILIATION_NOT_OPEN',
    'RECONCILIATION_NOT_FOUND', 'RECONCILIATION_INCONCLUSIVE', 'RECONCILIATION_CORRUPT',
    'RECONCILIATION_UNAUTHORIZED',
  ]),
  approvalStatus: z.enum(['not_required', 'pending', 'approved', 'denied', 'invalid', 'expired', 'consumed']).optional(),
  executionStatus: z.enum(['not_started', 'awaiting_approval', 'succeeded', 'failed']),
  inputSummary: z.string().max(240).optional(),
  outputSummary: z.string().max(240).optional(),
});

export function safeAuditEvent(event: AuditEvent): AuditEvent {
  const parsed = auditEventSchema.parse(event);
  // No free-form parameter/output text is retained, including nested secrets or file contents.
  return {
    ...parsed,
    inputSummary: parsed.inputSummary === undefined ? undefined : '[content omitted]',
    outputSummary: parsed.outputSummary === undefined ? undefined : '[content omitted]',
  };
}

export class MemoryAuditSink implements AuditSink {
  private readonly events: AuditEvent[] = [];

  record(event: AuditEvent): undefined {
    this.events.push(safeAuditEvent(event));
  }

  list(): readonly AuditEvent[] {
    return this.events.map((event) => ({ ...event }));
  }
}

export function newRequestId(): string {
  return randomUUID();
}
