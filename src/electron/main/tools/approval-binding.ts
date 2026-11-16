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

/**
 * Approval context binding.
 *
 * The binding deliberately covers the stable actor identity only: subject,
 * actor kind, permission set and policy version. It excludes the ephemeral
 * capability token id and expiry, so an equivalent capability issued by a new
 * Main process (or by a restarted renderer) can still consume an already
 * approved request. This does not weaken tool/input binding: the approval also
 * compares request id, tool id, normalized input hash and status, so a
 * different actor or permission set is rejected.
 */
export function contextHash(context: TrustedIdentity): string {
  return requestHash(POLICY_VERSION, {
    subjectId: context.subjectId,
    actor: context.actor,
    permissions: [...context.permissions].sort(),
    policyVersion: context.policyVersion,
  });
}
