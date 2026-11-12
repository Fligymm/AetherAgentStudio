import { createHash } from 'node:crypto';
import { boundedJson } from './bounded-json.js';
import { POLICY_VERSION, type TrustedIdentity } from './trusted-context.js';
export { POLICY_VERSION } from './trusted-context.js';

// Only bounded JSON data is bindable. Sorting keys makes equivalent parsed inputs identical.
export function canonicalInput(input: unknown): string {
  return JSON.stringify(boundedJson(input));
}

export function requestHash(toolId: string, input: unknown): string {
  return createHash('sha256').update(canonicalInput({ toolId, input })).digest('hex');
}

export function contextHash(context: TrustedIdentity): string {
  return requestHash(POLICY_VERSION, { id: context.id, subjectId: context.subjectId,
    actor: context.actor, permissions: [...context.permissions].sort(), expiresAt: context.expiresAt });
}
