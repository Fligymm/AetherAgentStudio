import { ContextAuthority } from '../../src/electron/main/tools/trusted-context';

// Test-only authorization source. Production has no session/confirmation provider.
const session = Object.freeze({});
const confirmation = Object.freeze({});
export const authority = new ContextAuthority((candidate) => candidate === session ? {
  subjectId: 'test-internal', permissions: ['read'],
  approvalTools: [], approvalRisks: [],
} : candidate === confirmation ? {
  subjectId: 'test-approver', permissions: [],
  approvalTools: ['echo', 'other'], approvalRisks: ['low', 'medium'],
} : undefined);
export const context = authority.issue(session);
export const approver = authority.issue(confirmation);
