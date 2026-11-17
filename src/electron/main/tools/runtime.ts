import type { DatabaseManager } from '../database/database-manager.js';
import { newRequestId } from './audit.js';
import { ApprovalService } from './approval-service.js';
import { AuditRepository } from './audit-repository.js';
import { registerBuiltinTools } from './builtin/text-normalize.js';
import { c1EffectDirectory, observeC1FileEffect, registerC1FileEffectTool } from './builtin/c1-file-effect.js';
import { ExecutionJournalRepository, type ExecutionJournalEntry } from './execution-journal.js';
import { PolicyEngine } from './policy-engine.js';
import { ReconciliationService, RECONCILE_PERMISSION, type ReconciliationResult } from './reconciliation-service.js';
import { ToolExecutor, type ToolExecutionResult } from './tool-executor.js';
import { ToolInvocationRegistry, type ToolCancelStatus } from './tool-invocations.js';
import { ToolRegistry } from './tool-registry.js';
import { ContextAuthority, agentSessionSchema, type InternalGrant } from './trusted-context.js';
import type { ToolCatalogEntry } from '../../../shared/ipc.js';
import { approvalPublicSchema, type ApprovalListRequest, type ApprovalPublic } from '../../../shared/approval.js';

/**
 * Main-only composition root for tool execution.
 *
 * Production starts with an empty registry: no tool is reachable until it is
 * registered here. The renderer identity intentionally has no permissions, so
 * every future tool must declare the permission it requires. The executor still
 * fails closed for unknown tools, missing permissions, high risk and audit
 * failures. No renderer-supplied identity/context is accepted.
 */
export interface ToolRuntimeOptions {
  readonly authority?: ContextAuthority;
  /** Production registers the reviewed built-in set; tests remain empty by default. */
  readonly builtins?: boolean;
  /** Main/test-only C1 effect sandbox; never supplied by renderer or IPC. */
  readonly c1EffectDirectory?: string;
}

export interface ToolInvocation {
  readonly toolId: string;
  readonly input: unknown;
  readonly requestId?: string;
  readonly approvalId?: string;
  /** Cooperative deadline; synchronous tools cannot be preempted. */
  readonly timeoutMs?: number;
}

const RENDERER_GRANT: InternalGrant = Object.freeze({
  subjectId: 'renderer',
  permissions: Object.freeze([]) as unknown as string[],
  approvalTools: Object.freeze([]) as unknown as string[],
  approvalRisks: Object.freeze([]) as unknown as ('low' | 'medium')[],
});

const RECONCILIATION_GRANT: InternalGrant = Object.freeze({
  subjectId: 'main-reconciliation',
  permissions: Object.freeze([RECONCILE_PERMISSION]) as unknown as string[],
  approvalTools: Object.freeze([]) as unknown as string[],
  approvalRisks: Object.freeze([]) as unknown as ('low' | 'medium')[],
});

type ApprovalSession = { readonly kind: 'approval'; readonly toolId: string; readonly risk: 'low' | 'medium' };
function isAgentSession(value: unknown): value is { kind: 'agent'; agentId: string; permissions: string[] } {
  return agentSessionSchema.safeParse(value).success;
}

function isApprovalSession(value: unknown): value is ApprovalSession {
  return Boolean(value && typeof value === 'object'
    && (value as ApprovalSession).kind === 'approval'
    && typeof (value as ApprovalSession).toolId === 'string'
    && ((value as ApprovalSession).risk === 'low' || (value as ApprovalSession).risk === 'medium'));
}

const AGENT_RUNTIME_GRANT: InternalGrant = Object.freeze({
  subjectId: 'main-agent-runtime',
  permissions: Object.freeze([]) as unknown as string[],
  approvalTools: Object.freeze([]) as unknown as string[],
  approvalRisks: Object.freeze([]) as unknown as ('low' | 'medium')[],
});

const C1_EFFECT_GRANT: InternalGrant = Object.freeze({
  subjectId: 'main-c1-effect',
  permissions: Object.freeze(['c1:effect']) as unknown as string[],
  approvalTools: Object.freeze([]) as unknown as string[],
  approvalRisks: Object.freeze([]) as unknown as ('low' | 'medium')[],
});

export class ToolRuntime {
  readonly registry = new ToolRegistry();
  readonly authority: ContextAuthority;
  readonly policy: PolicyEngine;
  readonly audit: AuditRepository;
  readonly journal: ExecutionJournalRepository;
  readonly approvals: ApprovalService;
  readonly executor: ToolExecutor;
  readonly invocations = new ToolInvocationRegistry();
  readonly reconciliation: ReconciliationService;
  readonly c1EffectDirectory?: string;
  readonly #ownerContexts = new WeakMap<object, object>();

  constructor(manager: DatabaseManager, options: ToolRuntimeOptions = {}) {
    this.authority = options.authority ?? new ContextAuthority(
      (session) => session === 'renderer' ? RENDERER_GRANT
        : session === 'reconciliation' ? RECONCILIATION_GRANT
          : session === 'c1-effect' ? C1_EFFECT_GRANT
            : session === 'agent-runtime' ? AGENT_RUNTIME_GRANT
            : isAgentSession(session) ? {
              subjectId: `agent:${session.agentId}`,
              permissions: session.permissions,
              approvalTools: [], approvalRisks: [],
            }
            : isApprovalSession(session) ? {
              subjectId: 'main-approval',
              permissions: [], approvalTools: [session.toolId], approvalRisks: [session.risk],
            } : undefined,
    );
    this.policy = new PolicyEngine(this.registry, this.authority);
    if (options.builtins === true) {
      registerBuiltinTools(this.registry);
      const c1Directory = options.c1EffectDirectory
        ?? (process.env.AAS_C1_EFFECT_TOOL === '1'
          ? c1EffectDirectory(manager.userDataRoot) : undefined);
      if (c1Directory) registerC1FileEffectTool(this.registry, c1Directory);
    this.c1EffectDirectory = c1Directory;
    }
    this.audit = new AuditRepository(manager);
    this.journal = new ExecutionJournalRepository(manager);
    this.approvals = new ApprovalService(manager, this.policy);
    this.executor = new ToolExecutor(this.registry, this.policy, this.audit,
      this.approvals, this.journal, true);
    this.reconciliation = new ReconciliationService(manager, this.authority,
      this.journal, this.audit);
  }

  catalog(): ToolCatalogEntry[] {
    return this.registry.list().map((tool) => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      riskLevel: tool.riskLevel,
      requiredPermissions: [...tool.requiredPermissions],
      requiresApproval: tool.requiresApproval,
      enabled: tool.enabled,
    }));
  }

  issueRendererContext(ttlMs = 600_000): object {
    return this.authority.issue('renderer', ttlMs);
  }

  private rendererContext(owner?: object): object {
    if (!owner) return this.issueRendererContext();
    let context = this.#ownerContexts.get(owner);
    if (!context) {
      context = this.issueRendererContext();
      this.#ownerContexts.set(owner, context);
    }
    return context;
  }

  /** Main-only capability; never exposed through preload or IPC. */
  issueReconciliationContext(ttlMs = 60_000): object {
    return this.authority.issue('reconciliation', ttlMs);
  }

  /** Main-only approval capability for one low/medium tool; never renderer-supplied. */
  issueApprovalContext(toolId: string, risk: 'low' | 'medium'): object {
    return this.authority.issue({ kind: 'approval', toolId, risk }, 60_000);
  }

  listApprovals(request: ApprovalListRequest): ApprovalPublic[] {
    return this.approvals.list(request).map((record) => approvalPublicSchema.parse({
      id: record.id, requestId: record.requestId, toolId: record.toolId,
      status: record.status, createdAt: record.createdAt, expiresAt: record.expiresAt,
    }));
  }

  /** Main-only approval decision; the renderer supplies only id + approved/denied. */
  resolveApproval(id: string, decision: 'approved' | 'denied'): ApprovalPublic | undefined {
    const record = this.approvals.get(id);
    if (!record) return undefined;
    const tool = this.registry.get(record.toolId);
    if (tool.riskLevel !== 'low' && tool.riskLevel !== 'medium') return undefined;
    const context = this.issueApprovalContext(record.toolId, tool.riskLevel);
    if (!this.approvals.resolve(id, decision, context)) return undefined;
    const updated = this.approvals.get(id);
    return updated ? approvalPublicSchema.parse({
      id: updated.id, requestId: updated.requestId, toolId: updated.toolId,
      status: updated.status, createdAt: updated.createdAt, expiresAt: updated.expiresAt,
    }) : undefined;
  }

  /** Main-only zero-permission context for a minimal Agent runtime tool call. */
  issueAgentRuntimeContext(ttlMs = 600_000): object {
    return this.authority.issue('agent-runtime', ttlMs);
  }

  /** Main-only grant-aware context; permissions are looked up by Main per call. */
  issueAgentContext(agentId: string, permissions: readonly string[], ttlMs = 120_000): object {
    return this.authority.issue({ kind: 'agent', agentId, permissions: [...permissions] }, ttlMs);
  }

  /** Main-only tool execution for the minimal runtime; no renderer context is accepted. */
  async executeAgent(invocation: ToolInvocation, owner?: object,
    grant?: { agentId: string; permissions: readonly string[] }): Promise<ToolExecutionResult> {
    const context = grant
      ? this.issueAgentContext(grant.agentId, grant.permissions)
      : this.issueAgentRuntimeContext();
    return this.executeWithContext(invocation, context, owner);
  }

  /** Main-only C1 effect capability; never exposed through preload or IPC. */
  issueC1Context(ttlMs = 60_000): object {
    return this.authority.issue('c1-effect', ttlMs);
  }

  /** Main-only manual reconciliation; never executes a tool or replays an intent. */
  reconcileOpenIntent(input: unknown, context: object): ReconciliationResult {
    return this.reconciliation.reconcileOpenIntent(input, context);
  }

  async execute(invocation: ToolInvocation, owner?: object): Promise<ToolExecutionResult> {
    return this.executeWithContext(invocation, this.rendererContext(owner), owner);
  }

  /** Main-only C1 effect execution; never called by IPC/preload. */
  async executeC1(invocation: ToolInvocation, owner?: object): Promise<ToolExecutionResult> {
    const requestId = invocation.requestId ?? newRequestId();
    const input = invocation.toolId === 'c1.effect'
      && invocation.input !== null && typeof invocation.input === 'object'
      && !Array.isArray(invocation.input)
      ? { ...(invocation.input as Record<string, unknown>), effectId: requestId }
      : invocation.input;
    return this.executeWithContext({ ...invocation, requestId, input },
      this.issueC1Context(), owner);
  }

  /**
   * Main-only reconciliation for open C1 effects. It never replays an effect:
   * it observes the fixed filesystem location and closes the intent as present
   * or absent. Unknown/corrupt observations remain open.
   */
  async recoverC1Effects(): Promise<
    | { status: 'NO_OPEN_INTENTS' }
    | { status: 'RECONCILE_REQUIRED'; intents: readonly ExecutionJournalEntry[] }
    | { status: 'C1_RECOVERED'; results: readonly ReconciliationResult[] }
  > {
    const recovery = this.journal.recover();
    if (recovery.status !== 'RECONCILE_REQUIRED' || this.c1EffectDirectory === undefined) {
      return recovery;
    }
    const results: ReconciliationResult[] = [];
    for (const entry of recovery.intents) {
      if (entry.toolId !== 'c1.effect') continue;
      const observed = await observeC1FileEffect(this.c1EffectDirectory, entry.requestId);
      if (observed === 'invalid') {
        results.push({ status: 'inconclusive', requestId: entry.requestId,
          journalState: 'intent', reason: 'RECONCILIATION_INCONCLUSIVE' });
        continue;
      }
      results.push(this.reconciliation.reconcileOpenIntent({
        requestId: entry.requestId,
        outcome: observed === 'present' ? 'effect_present' : 'effect_absent',
        source: 'filesystem_manifest',
        reference: entry.requestId,
        observedAt: new Date().toISOString(),
        operator: 'main_c1_recovery',
      }, this.issueReconciliationContext()));
    }
    return { status: 'C1_RECOVERED', results };
  }

  private async executeWithContext(invocation: ToolInvocation, context: object,
    owner?: object): Promise<ToolExecutionResult> {
    const requestId = invocation.requestId ?? newRequestId();
    const handle = this.invocations.begin(requestId, owner);
    if (!handle) {
      // The same requestId is already active. Reject before a second effect can start;
      // this is a Main-side conflict, not a replay of the first invocation.
      try {
        this.audit.record({
          requestId, createdAt: new Date().toISOString(), toolId: invocation.toolId,
          decision: 'invalid', reason: 'REQUEST_CONFLICT', executionStatus: 'not_started',
        });
      } catch { /* Audit unavailability cannot turn a duplicate into success. */ }
      return { status: 'invalid', requestId, reason: 'REQUEST_CONFLICT',
        externalOutcome: 'not_started' };
    }
    try {
      const { timeoutMs, ...request } = invocation;
      return await this.executor.execute(
        { ...request, requestId, context },
        {
          signal: handle.signal,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        },
      );
    } finally {
      handle.finish();
    }
  }

  /** Cooperative cancellation by Main-side requestId and owning renderer. */
  cancel(requestId: string, owner?: object): ToolCancelStatus {
    return this.invocations.cancel(requestId, owner);
  }

  cancelOwner(owner: object): void {
    this.invocations.cancelOwner(owner);
  }

  cancelAll(): void {
    this.invocations.cancelAll();
  }

  /** Startup inspection only; open intents are never replayed automatically. */
  recover(): { status: 'NO_OPEN_INTENTS' } | {
    status: 'RECONCILE_REQUIRED'; intents: readonly ExecutionJournalEntry[];
  } {
    return this.journal.recover();
  }
}

export function createToolRuntime(manager: DatabaseManager, options?: ToolRuntimeOptions): ToolRuntime {
  return new ToolRuntime(manager, options);
}