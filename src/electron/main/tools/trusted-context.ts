import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ToolRiskLevel } from './tool-registry.js';

export const POLICY_VERSION = 'trusted-tools-v2';
export const agentSessionSchema = z.strictObject({
  kind: z.literal('agent'),
  agentId: z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/),
  permissions: z.array(z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/)).max(32),
});
export type AgentSession = z.infer<typeof agentSessionSchema>;

const grantSchema = z.strictObject({
  subjectId: z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/),
  permissions: z.array(z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/)).max(32),
  approvalTools: z.array(z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/).max(100)).max(32),
  approvalRisks: z.array(z.enum(['low', 'medium'])).max(2),
});
export type InternalGrant = z.infer<typeof grantSchema>;
export interface TrustedIdentity extends Omit<InternalGrant, 'permissions' | 'approvalTools' | 'approvalRisks'> {
  readonly permissions: readonly string[];
  readonly approvalTools: readonly string[];
  readonly approvalRisks: readonly ('low' | 'medium')[];
  readonly id: string;
  readonly actor: 'internal';
  readonly policyVersion: string;
  readonly expiresAt: number;
}

/**
 * Composition-root capability authority, not an authentication provider.
 * No production issuer is wired until a trusted session/confirmation provider exists.
 * Possession of this instance is privileged; never give it to tools or IPC callers.
 */
export class ContextAuthority {
  readonly #contexts = new WeakMap<object, TrustedIdentity>();
  constructor(
    private readonly authorize: (session: unknown) => InternalGrant | undefined = () => undefined,
    private readonly clock: () => number = Date.now,
  ) {}

  issue(session: unknown, ttlMs = 300000): object {
    if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 3600000) throw new Error('INVALID_CONTEXT');
    const grant = grantSchema.parse(this.authorize(session));
    const token = Object.freeze(Object.create(null) as object);
    this.#contexts.set(token, Object.freeze({
      ...grant, permissions: Object.freeze([...grant.permissions]),
      approvalTools: Object.freeze([...grant.approvalTools]),
      approvalRisks: Object.freeze([...grant.approvalRisks]),
      id: randomUUID(), actor: 'internal', policyVersion: POLICY_VERSION,
      expiresAt: this.clock() + ttlMs,
    }));
    return token;
  }

  verify(token: unknown): TrustedIdentity | undefined {
    if (!token || typeof token !== 'object') return undefined;
    const identity = this.#contexts.get(token);
    return identity && identity.expiresAt > this.clock()
      && identity.policyVersion === POLICY_VERSION ? identity : undefined;
  }

  revoke(token: object): void { this.#contexts.delete(token); }

  canApprove(token: unknown, toolId: string, risk: ToolRiskLevel): TrustedIdentity | undefined {
    if (risk === 'high' || risk === 'critical') return undefined;
    const identity = this.verify(token);
    return identity && identity.approvalTools.includes(toolId)
      && identity.approvalRisks.includes(risk) ? identity : undefined;
  }
}
