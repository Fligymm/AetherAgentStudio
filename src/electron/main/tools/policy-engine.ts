import { boundedJson } from './bounded-json.js';
import { ContextAuthority } from './trusted-context.js';
import { ToolRegistry, type RegisteredTool } from './tool-registry.js';
export { requestHash } from './approval-binding.js';

export type PolicyDecision = 'allow' | 'deny' | 'require_approval' | 'invalid';
export interface PolicyResult {
  readonly decision: PolicyDecision;
  readonly reason: string;
  readonly approvalStatus: 'not_required' | 'pending' | 'approved' | 'denied' | 'invalid';
  readonly tool?: RegisteredTool;
  readonly input?: unknown;
}

export class PolicyEngine {
  constructor(private readonly registry: ToolRegistry, private readonly authority = new ContextAuthority()) {}

  identity(context: unknown) { return this.authority.verify(context); }
  approver(context: unknown, toolId: string) {
    return this.authority.canApprove(context, toolId, this.registry.get(toolId).riskLevel);
  }

  evaluate(
    toolId: unknown,
    input: unknown,
    context: unknown,
  ): PolicyResult {
    try {
      const identity = this.identity(context);
      if (typeof toolId !== 'string' || !identity) {
        return invalid('INVALID_REQUEST');
      }
      const tool = this.registry.get(toolId);
      const parsed = tool.inputSchema.safeParse(boundedJson(input, true));
      if (!parsed.success) return invalid('INVALID_PARAMETERS', tool);
      if (!tool.enabled) return deny('TOOL_DISABLED', tool);
      if (!tool.requiredPermissions.every((permission) => identity.permissions.includes(permission))) {
        return deny('MISSING_PERMISSION', tool, parsed.data);
      }
      if (tool.riskLevel === 'critical' || tool.riskLevel === 'high') {
        return deny('HIGH_RISK_DENIED', tool, parsed.data);
      }
      if (!tool.requiresApproval) {
        return allow(tool, boundedJson(parsed.data, true));
      }
      return requireApproval(tool, boundedJson(parsed.data, true));
    } catch {
      return invalid('POLICY_ERROR');
    }
  }
}

function allow(tool: RegisteredTool, input: unknown): PolicyResult {
  return { decision: 'allow', reason: 'ALLOWED', approvalStatus: 'not_required', tool, input };
}

function requireApproval(tool: RegisteredTool, input: unknown): PolicyResult {
  return { decision: 'require_approval', reason: 'APPROVAL_REQUIRED', approvalStatus: 'pending', tool, input };
}

function deny(reason: string, tool: RegisteredTool, input?: unknown): PolicyResult {
  return { decision: 'deny', reason, approvalStatus: 'not_required', tool, input };
}

function invalid(reason: string, tool?: RegisteredTool): PolicyResult {
  return { decision: 'invalid', reason, approvalStatus: 'invalid', tool };
}
