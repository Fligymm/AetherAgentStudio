import { createHash } from 'node:crypto';
import { z } from 'zod';
import { POLICY_VERSION, type TrustedIdentity } from './trusted-context.js';

export const APPROVAL_BINDING_VERSION = 'approval-binding-v2';

export const approvalScopeSchema = z.enum(['call', 'run']);
export type ApprovalScope = z.infer<typeof approvalScopeSchema>;

export const approvalBindingV2InputSchema = z.strictObject({
  identity: z.strictObject({
    subjectId: z.string().min(1).max(100),
    actor: z.string().min(1).max(100),
    permissions: z.array(z.string().max(100)).max(32),
    policyVersion: z.string().min(1).max(100),
  }),
  agentId: z.uuid(),
  runId: z.uuid(),
  toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u).max(100),
  inputDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  scope: approvalScopeSchema,
  maxCalls: z.number().int().min(1).max(100).optional(),
});
export type ApprovalBindingV2Input = z.infer<typeof approvalBindingV2InputSchema>;

/**
 * Stage 2 scaffolding. Not consumed by the current approval service yet; wiring
 * requires a tool_approvals.binding_version migration and expiration of v1 rows.
 * The digest deliberately excludes ephemeral capability token id/expiry.
 */
export function approvalBindingV2Digest(input: ApprovalBindingV2Input): string {
  const parsed = approvalBindingV2InputSchema.parse(input);
  const canonical = JSON.stringify({
    version: APPROVAL_BINDING_VERSION,
    policyVersion: parsed.identity.policyVersion,
    subjectId: parsed.identity.subjectId,
    actor: parsed.identity.actor,
    permissions: [...parsed.identity.permissions].sort(),
    agentId: parsed.agentId,
    runId: parsed.runId,
    toolId: parsed.toolId,
    inputDigest: parsed.inputDigest,
    scope: parsed.scope,
    ...(parsed.maxCalls === undefined ? {} : { maxCalls: parsed.maxCalls }),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function approvalBindingV2ForIdentity(identity: TrustedIdentity, input: {
  agentId: string; runId: string; toolId: string; inputDigest: string;
  scope: ApprovalScope; maxCalls?: number;
}): string {
  return approvalBindingV2Digest({
    identity: {
      subjectId: identity.subjectId,
      actor: identity.actor,
      permissions: [...identity.permissions],
      policyVersion: POLICY_VERSION,
    },
    ...input,
  });
}