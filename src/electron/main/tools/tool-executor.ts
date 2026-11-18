import { z } from 'zod';
import { newRequestId, type AuditEvent, type AuditSink } from './audit.js';
import type { ApprovalService } from './approval-service.js';
import { requestHash } from './approval-binding.js';
import { boundedJson } from './bounded-json.js';
import { executionRequestHash, type ExecutionJournalRepository } from './execution-journal.js';
import { PolicyEngine } from './policy-engine.js';
import type { ToolRegistry } from './tool-registry.js';
import { ToolLifecycle } from './tool-lifecycle.js';

export interface ToolExecutionOptions {
  readonly signal?: AbortSignal;
  /** Cooperative deadline; synchronous tools cannot be preempted. */
  readonly timeoutMs?: number;
}

export type ToolExecutionResult = (
  | { status: 'succeeded'; requestId: string; data: unknown; replayed?: true }
  | { status: 'awaiting_approval'; requestId: string; reason: string; approvalId: string }
  | { status: 'denied' | 'invalid' | 'failed'; requestId: string; reason: string }
) & {
  /** Invocation has not begun, or external effects lack independent confirmation. Never a retry grant. */
  externalOutcome: 'not_started' | 'unknown';
  /** Absence means no observed audit write failure, not crash-atomic completeness. */
  auditStatus?: 'unavailable';
  executionCompleted?: boolean;
  journalStatus?: 'not_configured' | 'committed' | 'failed' | 'unknown';
};

const requestSchema = z.strictObject({
  toolId: z.unknown(), input: z.unknown(), context: z.unknown(),
  requestId: z.uuid().optional(), approvalId: z.uuid().optional(),
  agentId: z.uuid().optional(), runId: z.uuid().optional(),
});

type DeadlineOutcome = 'timed-out' | 'cancelled';
interface ExecutionDeadline {
  readonly signal: AbortSignal;
  readonly expired: Promise<DeadlineOutcome>;
  readonly outcome: DeadlineOutcome | undefined;
  dispose(): void;
}

function normalizeOptions(value: unknown): { ok: true; signal?: AbortSignal; timeoutMs?: number }
  | { ok: false } {
  if (value === undefined) return { ok: true };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false };
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== 'string' || !['signal', 'timeoutMs'].includes(key))) {
    return { ok: false };
  }
  const signal = (value as { signal?: unknown }).signal;
  const timeoutMs = (value as { timeoutMs?: unknown }).timeoutMs;
  if (signal !== undefined && (!signal || typeof signal !== 'object'
    || typeof (signal as AbortSignal).aborted !== 'boolean'
    || typeof (signal as AbortSignal).addEventListener !== 'function'
    || typeof (signal as AbortSignal).removeEventListener !== 'function')) return { ok: false };
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || (timeoutMs as number) < 1
    || (timeoutMs as number) > 300_000)) return { ok: false };
  return { ok: true, ...(signal === undefined ? {} : { signal: signal as AbortSignal }),
    ...(timeoutMs === undefined ? {} : { timeoutMs: timeoutMs as number }) };
}

function createDeadline(signal?: AbortSignal, timeoutMs?: number): ExecutionDeadline {
  const controller = new AbortController();
  let outcome: DeadlineOutcome | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let resolveExpired!: (value: DeadlineOutcome) => void;
  const expired = new Promise<DeadlineOutcome>((resolve) => { resolveExpired = resolve; });
  const expire = (value: DeadlineOutcome) => {
    if (outcome) return;
    outcome = value;
    controller.abort();
    resolveExpired(value);
  };
  if (signal?.aborted) expire('cancelled');
  else if (signal) {
    onAbort = () => expire('cancelled');
    signal.addEventListener('abort', onAbort, { once: true });
  }
  if (timeoutMs !== undefined && !outcome) {
    timer = setTimeout(() => expire('timed-out'), timeoutMs);
  }
  return {
    signal: controller.signal,
    expired,
    get outcome() { return outcome; },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    },
  };
}

function snapshotRequest(value: unknown) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error('INVALID_REQUEST');
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > 7) throw new Error('INVALID_REQUEST');
  const snapshot = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    if (typeof key !== 'string'
      || !['toolId', 'input', 'context', 'requestId', 'approvalId', 'agentId', 'runId'].includes(key)) {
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
    private readonly journal?: ExecutionJournalRepository,
    private readonly atomicAudit = false,
  ) {}

  async execute(untrustedRequest: unknown, options?: ToolExecutionOptions): Promise<ToolExecutionResult> {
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
    const normalizedOptions = normalizeOptions(options);
    if (!normalizedOptions.ok) {
      const recorded = this.record({
        requestId, createdAt: new Date().toISOString(), toolId: 'invalid-request',
        decision: 'invalid', reason: 'INVALID_OPTIONS', executionStatus: 'not_started',
      });
      return {
        status: 'invalid', requestId, reason: 'INVALID_OPTIONS', externalOutcome: 'not_started',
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
    // With a durable journal, the pre-effect audit is written in the same
    // transaction as the intent (beginWithAudit), not as a detached write.
    if (!(this.atomicAudit && this.journal)) {
      if (!this.record(event)) return this.auditFailure(requestId, false);
    }
    const recheckedIdentity = this.policy.identity(request.context);
    if (!recheckedIdentity) {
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
    const approvalStatus = tool.requiresApproval ? 'consumed' as const : 'not_required' as const;
    const executionHash = executionRequestHash(tool.id, decision.input, recheckedIdentity);
    // A durable result must be visible before an approval is consumed; otherwise a
    // legitimate retry can never replay an already completed approved effect.
    if (this.journal) {
      let preview: ReturnType<ExecutionJournalRepository['preview']>;
      try { preview = this.journal.preview(requestId, tool.id, executionHash); } catch {
        const recorded = this.record({ ...event, decision: 'allow', reason: 'JOURNAL_UNAVAILABLE',
          approvalStatus, executionStatus: 'failed' });
        return { status: 'failed', requestId, reason: 'JOURNAL_UNAVAILABLE',
          externalOutcome: 'not_started', executionCompleted: false, journalStatus: 'unknown',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
      }
      if (preview.status === 'replayed') {
        const recorded = this.record({ ...event, decision: 'allow', reason: 'EXECUTED',
          approvalStatus, executionStatus: 'succeeded' });
        if (!recorded) return this.auditFailure(requestId, true, 'committed');
        return { status: 'succeeded', requestId, data: preview.result, replayed: true,
          externalOutcome: 'unknown', executionCompleted: true, journalStatus: 'committed' };
      }
      if (preview.status === 'conflict') {
        const recorded = this.record({ ...event, decision: 'invalid', reason: 'REQUEST_CONFLICT',
          executionStatus: 'not_started' });
        return { status: 'invalid', requestId, reason: 'REQUEST_CONFLICT',
          externalOutcome: 'not_started',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
      }
      if (preview.status === 'unknown' || preview.status === 'failed') {
        const recorded = this.record({ ...event, decision: 'allow',
          reason: preview.status === 'failed' ? 'EXECUTION_FAILED' : 'EXECUTION_OUTCOME_UNKNOWN',
          approvalStatus, executionStatus: 'failed' });
        return { status: 'failed', requestId, reason: preview.reason,
          externalOutcome: 'unknown', executionCompleted: false,
          journalStatus: preview.status === 'failed' ? 'failed' : 'unknown',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
      }
    }
    let approvalJournalStarted = false;
    if (decision.decision === 'require_approval') {
      try {
        if (!this.approvals) throw new Error('APPROVAL_UNAVAILABLE');
        const binding = {
          requestId, toolId: tool.id, input: request.input, context: request.context,
          expectedInputHash: requestHash(tool.id, decision.input),
          ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
          ...(request.runId === undefined ? {} : { runId: request.runId }),
          ...(tool.approvalPreview === undefined ? {} : { preview: tool.approvalPreview(decision.input) }),
        };
        if (!request.approvalId) {
          const approval = this.approvals.create(binding);
          if (!this.record({ ...event, approvalStatus: 'pending', executionStatus: 'awaiting_approval' })) {
            return this.auditFailure(requestId, false);
          }
          return { status: 'awaiting_approval', requestId, approvalId: approval.id,
            reason: 'APPROVAL_REQUIRED', externalOutcome: 'not_started' };
        }
        if (!request.requestId) throw new Error('APPROVAL_NOT_VALID');
        const consumed = this.approvals.consumeWith(request.approvalId, binding, () => {
          const finalIdentity = this.policy.identity(request.context);
          if (!finalIdentity || this.registry.get(tool.id) !== tool) {
            throw new Error('TOOL_CHANGED');
          }
          if (this.atomicAudit && this.journal) {
            const began = this.journal.beginWithAuditInTransaction(
              requestId, tool.id, executionHash, event, this.audit);
            if (began.status !== 'started') throw new Error('JOURNAL_CONFLICT');
            approvalJournalStarted = true;
          }
        });
        if (!consumed.consumed) {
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
    // Recheck after approval consumption: audit callbacks or a concurrent registry
    // change must not let an already consumed grant invoke a different registration.
    const finalIdentity = this.policy.identity(request.context);
    try {
      if (!finalIdentity || this.registry.get(tool.id) !== tool) throw new Error('TOOL_CHANGED');
    } catch {
      const recorded = this.record({ ...event, decision: 'invalid', reason: 'INVALID_REQUEST',
        executionStatus: 'not_started' });
      return { status: 'invalid', requestId, reason: 'INVALID_REQUEST', externalOutcome: 'not_started',
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
    }
    const deadline = createDeadline(normalizedOptions.signal, normalizedOptions.timeoutMs);
    let journalStarted = approvalJournalStarted;
    if (this.journal && !approvalJournalStarted) {
      let began: ReturnType<ExecutionJournalRepository['begin']>;
      try {
        began = this.atomicAudit
          ? this.journal.beginWithAudit(requestId, tool.id, executionHash, event, this.audit)
          : this.journal.begin(requestId, tool.id, executionHash);
      } catch {
        deadline.dispose();
        const recorded = this.record({ ...event, decision: 'allow', reason: 'JOURNAL_UNAVAILABLE',
          approvalStatus, executionStatus: 'failed' });
        return { status: 'failed', requestId, reason: 'JOURNAL_UNAVAILABLE',
          externalOutcome: 'not_started', executionCompleted: false, journalStatus: 'unknown',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
      }
      if (began.status === 'conflict') {
        deadline.dispose();
        const recorded = this.record({ ...event, decision: 'invalid', reason: 'REQUEST_CONFLICT',
          executionStatus: 'not_started' });
        return { status: 'invalid', requestId, reason: 'REQUEST_CONFLICT', externalOutcome: 'not_started',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
      }
      if (began.status === 'unknown') {
        deadline.dispose();
        const recorded = this.record({ ...event, decision: 'allow', reason: 'EXECUTION_OUTCOME_UNKNOWN',
          approvalStatus, executionStatus: 'failed' });
        return { status: 'failed', requestId, reason: 'EXECUTION_OUTCOME_UNKNOWN',
          externalOutcome: 'unknown', executionCompleted: false, journalStatus: 'unknown',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
      }
      if (began.status === 'failed') {
        deadline.dispose();
        const recorded = this.record({ ...event, decision: 'allow', reason: 'EXECUTION_FAILED',
          approvalStatus, executionStatus: 'failed' });
        return { status: 'failed', requestId, reason: began.reason, externalOutcome: 'unknown',
          executionCompleted: false, journalStatus: 'failed',
          ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
      }
      if (began.status === 'replayed') {
        deadline.dispose();
        const recorded = this.record({ ...event, decision: 'allow', reason: 'EXECUTED',
          approvalStatus, executionStatus: 'succeeded' });
        if (!recorded) return this.auditFailure(requestId, true, 'committed');
        return { status: 'succeeded', requestId, data: began.result, replayed: true,
          externalOutcome: 'unknown', executionCompleted: true, journalStatus: 'committed' };
      }
      journalStarted = true;
    }
    if (deadline.outcome) {
      deadline.dispose();
      const journalStatus = journalStarted
        ? this.markJournalFailure(requestId, 'EXECUTION_CANCELLED') : 'not_configured';
      const recorded = this.record({ ...event, decision: 'allow', reason: 'EXECUTION_CANCELLED',
        approvalStatus, executionStatus: 'failed' });
      return { status: 'failed', requestId, reason: 'EXECUTION_CANCELLED',
        externalOutcome: 'not_started', executionCompleted: false, journalStatus,
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
    }

    const lifecycle = new ToolLifecycle();
    if (tool.kind === 'sync') lifecycle.startSync((tasks) => tool.run(decision.input, tasks));
    else lifecycle.startAsync((port, signal, tasks) =>
      tool.start(decision.input, port, signal, tasks), deadline.signal);
    const quiescence = await Promise.race([
      lifecycle.waitForQuiescence().then(() => 'done' as const),
      deadline.expired,
    ]);
    // A timer can win the race after a successful lifecycle has reached QUIESCENT.
    // A cooperative failure on abort still belongs to the caller-cancelled path.
    const settled = quiescence === 'done'
      || (lifecycle.snapshot().state === 'QUIESCENT' && lifecycle.succeeded);
    if (!settled) {
      deadline.dispose();
      lifecycle.cancelByCaller();
      const journalStatus = journalStarted
        ? this.markJournalFailure(requestId,
          deadline.outcome === 'timed-out' ? 'EXECUTION_TIMED_OUT' : 'EXECUTION_CANCELLED')
        : 'not_configured';
      const reason = deadline.outcome === 'timed-out' ? 'EXECUTION_TIMED_OUT' : 'EXECUTION_CANCELLED';
      const recorded = this.record({ ...event, decision: 'allow', reason, approvalStatus,
        executionStatus: 'failed' });
      return { status: 'failed', requestId, reason,
        externalOutcome: 'unknown', executionCompleted: false, journalStatus,
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
    }
    deadline.dispose();
    if (lifecycle.quarantined) {
      const journalStatus = journalStarted
        ? this.markJournalFailure(requestId, 'LIFECYCLE_INVALIDATED') : undefined;
      return this.invalidated(requestId, event, true, journalStatus);
    }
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
    if (!lifecycle.beginAudit()) {
      const journalStatus = journalStarted
        ? this.markJournalFailure(requestId, 'LIFECYCLE_INVALIDATED') : undefined;
      return this.invalidated(requestId, event, true, journalStatus);
    }
    const completionReason = outputInvalid ? 'OUTPUT_INVALID'
      : succeeded ? 'EXECUTED' : 'EXECUTION_FAILED';
    const completionEvent: AuditEvent = {
      ...event, decision: 'allow', reason: completionReason,
      approvalStatus, executionStatus: succeeded ? 'succeeded' : 'failed',
    };
    const journalStatus = journalStarted
      ? this.commitJournal(requestId, succeeded, outputInvalid, data, completionEvent) : 'not_configured';
    if (journalStatus === 'unknown') {
      const recorded = this.record({ ...event, decision: 'allow', reason: 'JOURNAL_UNAVAILABLE',
        approvalStatus, executionStatus: 'failed' });
      lifecycle.finishAudit(recorded);
      return { status: 'failed', requestId, reason: 'JOURNAL_FAILED_AFTER_EXECUTION',
        externalOutcome: 'unknown', executionCompleted: true, journalStatus: 'unknown',
        ...(!recorded ? { auditStatus: 'unavailable' as const } : {}) };
    }
    const recorded = this.atomicAudit && journalStarted
      ? true : this.record(completionEvent);
    lifecycle.finishAudit(recorded);
    await lifecycle.auditCheckpoint();
    if (!lifecycle.commitReturn(recorded)) {
      const journalStatus = journalStarted
        ? this.markJournalFailure(requestId, 'LIFECYCLE_INVALIDATED') : undefined;
      return this.invalidated(requestId, event, recorded, journalStatus);
    }
    if (!recorded) return this.auditFailure(requestId, true, journalStatus);
    if (outputInvalid) return { status: 'failed', requestId, reason: 'OUTPUT_INVALID',
      executionCompleted: true, externalOutcome: 'unknown', journalStatus };
    return succeeded ? { status: 'succeeded', requestId, data, externalOutcome: 'unknown',
      executionCompleted: true, journalStatus }
      : { status: 'failed', requestId, reason: 'EXECUTION_FAILED', externalOutcome: 'unknown',
        executionCompleted: true, journalStatus };
  }

  private markJournalFailure(requestId: string, reason: string):
    'failed' | 'unknown' | 'not_configured' {
    if (!this.journal) return 'not_configured';
    try { return this.journal.fail(requestId, reason) ? 'failed' : 'unknown'; } catch {
      return 'unknown';
    }
  }

  private commitJournal(requestId: string, succeeded: boolean, outputInvalid: boolean,
    data: unknown, completionEvent: AuditEvent): 'committed' | 'failed' | 'unknown' | 'not_configured' {
    if (!this.journal) return 'not_configured';
    try {
      if (this.atomicAudit) {
        const changed = succeeded && !outputInvalid
          ? this.journal.commitWithAudit(requestId, data, completionEvent, this.audit)
          : this.journal.failWithAudit(requestId,
            outputInvalid ? 'OUTPUT_INVALID' : 'EXECUTION_FAILED', completionEvent, this.audit);
        if (!changed) return 'unknown';
        return succeeded && !outputInvalid ? 'committed' : 'failed';
      }
      const changed = succeeded && !outputInvalid
        ? this.journal.commit(requestId, data)
        : this.journal.fail(requestId, outputInvalid ? 'OUTPUT_INVALID' : 'EXECUTION_FAILED');
      if (!changed) return 'unknown';
      return succeeded && !outputInvalid ? 'committed' : 'failed';
    } catch { return 'unknown'; }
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

  private invalidated(requestId: string, event: AuditEvent, auditAvailable: boolean,
    journalStatus?: 'failed' | 'unknown' | 'not_configured'): ToolExecutionResult {
    // An execution report is not a terminal commit; preserve it and append the invalidation.
    const corrected = this.record({
      ...event, decision: 'allow', reason: 'LIFECYCLE_INVALIDATED', executionStatus: 'failed',
      approvalStatus: event.approvalStatus === 'pending' ? 'consumed' : 'not_required',
    });
    return { status: 'failed', requestId, reason: 'LIFECYCLE_INVALIDATED', executionCompleted: false,
      externalOutcome: 'unknown',
      ...(journalStatus === undefined ? {} : { journalStatus }),
      ...(!auditAvailable || !corrected ? { auditStatus: 'unavailable' as const } : {}) };
  }

  private auditFailure(requestId: string, executionCompleted: boolean,
    journalStatus?: 'committed' | 'failed' | 'unknown' | 'not_configured'): ToolExecutionResult {
    return {
      status: 'failed', requestId, reason: executionCompleted ? 'AUDIT_FAILED_AFTER_EXECUTION' : 'AUDIT_UNAVAILABLE',
      auditStatus: 'unavailable', executionCompleted,
      externalOutcome: executionCompleted ? 'unknown' : 'not_started',
      ...(journalStatus === undefined ? {} : { journalStatus }),
    };
  }
}
