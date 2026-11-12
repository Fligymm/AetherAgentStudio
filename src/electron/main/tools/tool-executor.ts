import { z } from 'zod';
import { newRequestId, type AuditEvent, type AuditSink } from './audit.js';
import type { ApprovalService } from './approval-service.js';
import { requestHash } from './approval-binding.js';
import { boundedJson } from './bounded-json.js';
import { PolicyEngine } from './policy-engine.js';
import type { ToolRegistry } from './tool-registry.js';
import { ToolLifecycle } from './tool-lifecycle.js';

export type ToolExecutionResult = (
  | { status: 'succeeded'; requestId: string; data: unknown }
  | { status: 'awaiting_approval'; requestId: string; reason: string; approvalId: string }
  | { status: 'denied' | 'invalid' | 'failed'; requestId: string; reason: string }
) & {
  /** Invocation has not begun, or external effects lack independent confirmation. Never a retry grant. */
  externalOutcome: 'not_started' | 'unknown';
  /** Absence means no observed audit write failure, not crash-atomic completeness. */
  auditStatus?: 'unavailable';
  executionCompleted?: boolean;
};

const requestSchema = z.strictObject({
  toolId: z.unknown(), input: z.unknown(), context: z.unknown(),
  requestId: z.uuid().optional(), approvalId: z.uuid().optional(),
});

function snapshotRequest(value: unknown) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error('INVALID_REQUEST');
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > 5) throw new Error('INVALID_REQUEST');
  const snapshot = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    if (typeof key !== 'string'
      || !['toolId', 'input', 'context', 'requestId', 'approvalId'].includes(key)) {
      throw new Error('INVALID_REQUEST');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error('INVALID_REQUEST');
    }
    snapshot[key] = descriptor.value;
  }
  return requestSchema.safeParse(snapshot);
}

/** Main-only entry point: context is supplied by a trusted caller, never copied from IPC. */
export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly policy: PolicyEngine,
    private readonly audit: AuditSink,
    private readonly approvals?: ApprovalService,
  ) {}

  async execute(untrustedRequest: unknown): Promise<ToolExecutionResult> {
    let parsed: ReturnType<typeof snapshotRequest> | undefined;
    // Reflection and Schema parsing share one boundary; never inspect a thrown value.
    try { parsed = snapshotRequest(untrustedRequest); } catch { /* Invalid envelope. */ }
    const requestId = parsed?.success ? parsed.data.requestId ?? newRequestId() : newRequestId();
    if (!parsed?.success) {
      const recorded = this.record({
        requestId, createdAt: new Date().toISOString(), toolId: 'invalid-request',
        decision: 'invalid', reason: 'INVALID_REQUEST', executionStatus: 'not_started',
      });
      return {
        status: 'invalid', requestId, reason: 'INVALID_REQUEST', externalOutcome: 'not_started',
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}),
      };
    }
    const request = parsed.data;
    const decision = this.policy.evaluate(request.toolId, request.input, request.context);
    const tool = decision.tool;
    const identity = this.policy.identity(request.context);
    const event: AuditEvent = {
      requestId, createdAt: new Date().toISOString(),
      toolId: tool?.id ?? 'invalid-request', riskLevel: tool?.riskLevel,
      decision: decision.decision, reason: decision.reason,
      approvalStatus: decision.approvalStatus, executionStatus: 'not_started',
      subjectId: identity?.subjectId,
    };
    if (decision.decision === 'deny' || decision.decision === 'invalid' || !tool) {
      const recorded = this.record(event);
      return {
        status: decision.decision === 'invalid' ? 'invalid' : 'denied', requestId, reason: decision.reason,
        externalOutcome: 'not_started',
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}),
      };
    }
    // Every risk level is fail-closed before execution; no in-memory fallback.
    if (!this.record(event)) return this.auditFailure(requestId, false);
    if (decision.decision === 'require_approval') {
      try {
        if (!this.approvals) throw new Error('APPROVAL_UNAVAILABLE');
        const binding = {
          requestId, toolId: tool.id, input: request.input, context: request.context,
          expectedInputHash: requestHash(tool.id, decision.input),
        };
        if (!request.approvalId) {
          const approval = this.approvals.create(binding);
          if (!this.record({ ...event, approvalStatus: 'pending', executionStatus: 'awaiting_approval' })) {
            return this.auditFailure(requestId, false);
          }
          return { status: 'awaiting_approval', requestId, approvalId: approval.id,
            reason: 'APPROVAL_REQUIRED', externalOutcome: 'not_started' };
        }
        if (!request.requestId || !this.approvals.consume(request.approvalId, binding)) {
          const recorded = this.record({
            ...event, decision: 'deny', reason: 'APPROVAL_NOT_VALID', approvalStatus: 'invalid',
          });
          return {
            status: 'denied', requestId, reason: 'APPROVAL_NOT_VALID', externalOutcome: 'not_started',
            ...(!recorded ? { auditStatus: 'unavailable' as const } : {}),
          };
        }
        // Consumption is durable before execution. Any subsequent failure burns the grant.
        if (!this.record({
          ...event, decision: 'allow', reason: 'APPROVAL_CONSUMED', approvalStatus: 'consumed',
        })) return this.auditFailure(requestId, false);
      } catch {
        const recorded = this.record({ ...event, decision: 'deny', reason: 'APPROVAL_UNAVAILABLE' });
        return {
          status: 'denied', requestId, reason: 'APPROVAL_UNAVAILABLE', externalOutcome: 'not_started',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}),
        };
      }
    } else if (request.approvalId) {
      const recorded = this.record({ ...event, decision: 'deny', reason: 'APPROVAL_NOT_APPLICABLE' });
      return {
        status: 'denied', requestId, reason: 'APPROVAL_NOT_APPLICABLE', externalOutcome: 'not_started',
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}),
      };
    }
    if (!this.policy.identity(request.context)) {
      const recorded = this.record({ ...event, decision: 'invalid', reason: 'INVALID_REQUEST',
        executionStatus: 'not_started' });
      return { status: 'invalid', requestId, reason: 'INVALID_REQUEST', externalOutcome: 'not_started',
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
    }
    // A changed/missing registration is a final-check failure, not an invocation.
    try {
      if (this.registry.get(tool.id) !== tool) throw new Error('TOOL_CHANGED');
    } catch {
      const recorded = this.record({ ...event, decision: 'invalid', reason: 'INVALID_REQUEST',
        executionStatus: 'not_started' });
      return { status: 'invalid', requestId, reason: 'INVALID_REQUEST', externalOutcome: 'not_started',
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
    }
    const lifecycle = new ToolLifecycle();
    if (tool.kind === 'sync') lifecycle.startSync((tasks) => tool.run(decision.input, tasks));
    else lifecycle.startAsync((port, signal, tasks) => tool.start(decision.input, port, signal, tasks));
    await lifecycle.waitForQuiescence();
    if (lifecycle.quarantined) return this.invalidated(requestId, event, true);
    let data: unknown;
    const succeeded = lifecycle.succeeded;
    let outputInvalid = false;
    if (succeeded) {
      try {
        const validated = tool.outputSchema.parse(boundedJson(lifecycle.takeValue()));
        data = boundedJson(tool.projectOutput(boundedJson(validated)));
      } catch { outputInvalid = true; }
      lifecycle.outputChecked();
    }
    await lifecycle.waitForQuiescence();
    if (!lifecycle.beginAudit()) return this.invalidated(requestId, event, true);
    const recorded = this.record({
      ...event, decision: 'allow', reason: outputInvalid ? 'OUTPUT_INVALID' : succeeded ? 'EXECUTED' : 'EXECUTION_FAILED',
      approvalStatus: tool.requiresApproval ? 'consumed' : 'not_required',
      executionStatus: succeeded ? 'succeeded' : 'failed',
    });
    lifecycle.finishAudit(recorded);
    await lifecycle.auditCheckpoint();
    if (!lifecycle.commitReturn(recorded)) {
      return this.invalidated(requestId, event, recorded);
    }
    if (!recorded) return this.auditFailure(requestId, true);
    if (outputInvalid) return { status: 'failed', requestId, reason: 'OUTPUT_INVALID',
      executionCompleted: true, externalOutcome: 'unknown' };
    return succeeded ? { status: 'succeeded', requestId, data, externalOutcome: 'unknown' }
      : { status: 'failed', requestId, reason: 'EXECUTION_FAILED', externalOutcome: 'unknown' };
  }

  private record(event: AuditEvent): boolean {
    try {
      const returned: unknown = this.audit.record({ ...event, createdAt: new Date().toISOString() });
      if (returned === undefined) return true;
      // Reject now, never await an adapter's invalid acknowledgement. A fresh
      // observer also handles promise-like returns and their delayed rejections.
      void new Promise<unknown>((resolve) => resolve(returned)).then(
        () => undefined, () => undefined,
      );
      return false;
    } catch { return false; }
  }

  private invalidated(requestId: string, event: AuditEvent, auditAvailable: boolean): ToolExecutionResult {
    // An execution report is not a terminal commit; preserve it and append the invalidation.
    const corrected = this.record({
      ...event, decision: 'allow', reason: 'LIFECYCLE_INVALIDATED', executionStatus: 'failed',
      approvalStatus: event.approvalStatus === 'pending' ? 'consumed' : 'not_required',
    });
    return { status: 'failed', requestId, reason: 'LIFECYCLE_INVALIDATED', executionCompleted: false,
      externalOutcome: 'unknown',
      ...(!auditAvailable || !corrected ? { auditStatus: 'unavailable' as const } : {}) };
  }

  private auditFailure(requestId: string, executionCompleted: boolean): ToolExecutionResult {
    return {
      status: 'failed', requestId, reason: executionCompleted ? 'AUDIT_FAILED_AFTER_EXECUTION' : 'AUDIT_UNAVAILABLE',
      auditStatus: 'unavailable', executionCompleted,
      externalOutcome: executionCompleted ? 'unknown' : 'not_started',
    };
  }
}
