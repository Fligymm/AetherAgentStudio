import { configurationIdSchema } from '../../../shared/configuration-fields.js';
import { DEFAULT_AGENT_POLICY_ID } from '../../../shared/agent-definition.js';
import { POLICY_VERSION } from './trusted-context.js';

export interface PolicyReference {
  readonly id: string;
  readonly name: string;
  readonly engineVersion: string;
}

// This UUID identifies these semantics, not whichever engine ships in the future.
export const BUILTIN_POLICY_ID = DEFAULT_AGENT_POLICY_ID;
const references: readonly PolicyReference[] = Object.freeze([
  Object.freeze({
    id: BUILTIN_POLICY_ID,
    name: 'Trusted tools v2',
    engineVersion: 'trusted-tools-v2',
  }),
]);

/** Metadata only: a recognized reference cannot issue identities or grant permissions. */
export function resolvePolicyReference(input: unknown): PolicyReference | undefined {
  if (typeof input !== 'string' || input.length !== 36) return undefined;
  const key = configurationIdSchema.safeParse(input);
  if (!key.success) return undefined;
  return references.find((reference) => reference.id === key.data
    && reference.engineVersion === POLICY_VERSION);
}

export function policyReferenceExists(input: unknown): boolean {
  return resolvePolicyReference(input) !== undefined;
}

export function listPolicyReferences(): readonly PolicyReference[] {
  return Object.freeze(references.filter((reference) => reference.engineVersion === POLICY_VERSION));
}
