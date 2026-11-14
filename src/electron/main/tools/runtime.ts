import type { DatabaseManager } from '../database/database-manager.js';
import { ApprovalService } from './approval-service.js';
import { AuditRepository } from './audit-repository.js';
import { ExecutionJournalRepository, type ExecutionJournalEntry } from './execution-journal.js';
import { PolicyEngine } from './policy-engine.js';
import { ToolExecutor, type ToolExecutionOptions, type ToolExecutionResult } from './tool-executor.js';
import { ToolRegistry } from './tool-registry.js';
import { ContextAuthority, type InternalGrant } from './trusted-context.js';
import type { ToolCatalogEntry } from '../../../shared/ipc.js';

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
}

export interface ToolInvocation {
  readonly toolId: string;
  readonly input: unknown;
  readonly requestId?: string;
  readonly approvalId?: string;
}

const RENDERER_GRANT: InternalGrant = Object.freeze({
  subjectId: 'renderer',
  permissions: Object.freeze([]) as unknown as string[],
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

  constructor(manager: DatabaseManager, options: ToolRuntimeOptions = {}) {
    this.authority = options.authority ?? new ContextAuthority(
      (session) => session === 'renderer' ? RENDERER_GRANT : undefined,
    );
    this.policy = new PolicyEngine(this.registry, this.authority);
    this.audit = new AuditRepository(manager);
    this.journal = new ExecutionJournalRepository(manager);
    this.approvals = new ApprovalService(manager, this.policy);
    this.executor = new ToolExecutor(this.registry, this.policy, this.audit,
      this.approvals, this.journal);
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

  issueRendererContext(): object {
    return this.authority.issue('renderer', 60_000);
  }

  execute(invocation: ToolInvocation, options?: ToolExecutionOptions): Promise<ToolExecutionResult> {
    return this.executor.execute({ ...invocation, context: this.issueRendererContext() }, options);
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