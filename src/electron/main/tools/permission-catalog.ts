import { z } from 'zod';

/**
 * Code-owned permission catalog. Permission ids are capability classes, not
 * resource expressions: a grant never carries a path, host or argument. Adding
 * a permission is a source-code change that must be reviewed with the tool that
 * declares it.
 *
 * This module is Main-only and must never be imported by the renderer: it is
 * storage/authorization metadata, not an IPC contract.
 */
export const permissionIdSchema = z.string()
  .max(100)
  .regex(/^[a-z][a-z0-9]*:[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/u);

export type PermissionStage = 1 | 2 | 3 | 'internal';

const definitions = [
  {
    id: 'workspace:read',
    stage: 1,
    internalOnly: false,
    userGrantable: true,
    summary: 'Read bounded metadata under the fixed agent workspace root.',
  },
  {
    id: 'workspace:write',
    stage: 2,
    internalOnly: false,
    userGrantable: true,
    summary: 'Create files or directories under the fixed agent workspace root.',
  },
  {
    id: 'net:http',
    stage: 3,
    internalOnly: false,
    userGrantable: true,
    summary: 'Issue an allowlisted HTTPS GET request.',
  },
  {
    id: 'c1:effect',
    stage: 'internal',
    internalOnly: true,
    userGrantable: false,
    summary: 'Main-internal C1 effect journal write.',
  },
  {
    id: 'tool:reconcile',
    stage: 'internal',
    internalOnly: true,
    userGrantable: false,
    summary: 'Main-internal manual reconciliation of an open execution intent.',
  },
] as const;

export type PermissionId = (typeof definitions)[number]['id'];
export type UserGrantablePermissionId =
  Extract<(typeof definitions)[number], { readonly userGrantable: true }>['id'];

export interface PermissionDefinition {
  readonly id: PermissionId;
  readonly stage: PermissionStage;
  readonly internalOnly: boolean;
  readonly userGrantable: boolean;
  readonly summary: string;
}

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = Object.freeze(
  definitions.map((definition) => Object.freeze({ ...definition })),
);

export type PermissionCatalogErrorCode = 'INVALID_PERMISSION_ID' | 'UNKNOWN_PERMISSION';

export class PermissionCatalogError extends Error {
  constructor(readonly code: PermissionCatalogErrorCode) {
    super(code);
    this.name = 'PermissionCatalogError';
  }
}

/**
 * Resolve a syntactically valid, catalogued permission id. Unknown ids are
 * rejected instead of being treated as "always missing" so that a typo cannot
 * silently create a permanently unusable grant.
 */
export function getPermissionDefinition(input: unknown): PermissionDefinition | undefined {
  if (typeof input !== 'string' || !permissionIdSchema.safeParse(input).success) return undefined;
  return PERMISSION_CATALOG.find((definition) => definition.id === input);
}

export function assertPermissionId(input: unknown): PermissionId {
  if (typeof input !== 'string' || !permissionIdSchema.safeParse(input).success) {
    throw new PermissionCatalogError('INVALID_PERMISSION_ID');
  }
  const definition = PERMISSION_CATALOG.find((candidate) => candidate.id === input);
  if (!definition) throw new PermissionCatalogError('UNKNOWN_PERMISSION');
  return definition.id;
}

export function isUserGrantable(input: unknown): input is UserGrantablePermissionId {
  return getPermissionDefinition(input)?.userGrantable === true;
}

/** User-facing grant choices; internal-only permissions are never listed. */
export function listUserGrantablePermissions(): readonly PermissionDefinition[] {
  return Object.freeze(PERMISSION_CATALOG.filter((definition) => definition.userGrantable));
}