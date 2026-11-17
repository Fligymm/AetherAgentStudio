import { describe, expect, it } from 'vitest';
import {
  PERMISSION_CATALOG, PermissionCatalogError, assertPermissionId, getPermissionDefinition,
  isUserGrantable, listUserGrantablePermissions, permissionIdSchema,
} from '../src/electron/main/tools/permission-catalog';

function expectCatalogCode(operation: () => unknown, code: string): void {
  try {
    operation();
    throw new Error('expected PermissionCatalogError');
  } catch (error) {
    expect(error).toBeInstanceOf(PermissionCatalogError);
    expect((error as PermissionCatalogError).code).toBe(code);
  }
}

describe('permission catalog', () => {
  it('is code-owned, unique and syntax-valid', () => {
    expect(PERMISSION_CATALOG.map((definition) => definition.id)).toEqual([
      'workspace:read', 'workspace:write', 'net:http', 'c1:effect', 'tool:reconcile',
    ]);
    expect(new Set(PERMISSION_CATALOG.map((definition) => definition.id)).size)
      .toBe(PERMISSION_CATALOG.length);
    for (const definition of PERMISSION_CATALOG) {
      expect(permissionIdSchema.safeParse(definition.id).success, definition.id).toBe(true);
      expect(definition.summary.length).toBeGreaterThan(0);
    }
    expect(Object.isFrozen(PERMISSION_CATALOG)).toBe(true);
  });

  it('separates public grantable permissions from internal-only capabilities', () => {
    expect(getPermissionDefinition('workspace:read')).toMatchObject({
      stage: 1, internalOnly: false, userGrantable: true,
    });
    expect(getPermissionDefinition('workspace:write')).toMatchObject({
      stage: 2, internalOnly: false, userGrantable: true,
    });
    expect(getPermissionDefinition('net:http')).toMatchObject({
      stage: 3, internalOnly: false, userGrantable: true,
    });
    for (const internal of ['c1:effect', 'tool:reconcile']) {
      expect(getPermissionDefinition(internal)).toMatchObject({
        stage: 'internal', internalOnly: true, userGrantable: false,
      });
      expect(isUserGrantable(internal)).toBe(false);
    }
    expect(listUserGrantablePermissions().map((definition) => definition.id))
      .toEqual(['workspace:read', 'workspace:write', 'net:http']);
  });

  it('returns catalogued ids from assertPermissionId', () => {
    for (const definition of PERMISSION_CATALOG) {
      expect(assertPermissionId(definition.id)).toBe(definition.id);
    }
    expect(isUserGrantable('workspace:read')).toBe(true);
    expect(isUserGrantable('c1:effect')).toBe(false);
    expect(isUserGrantable('workspace:delete')).toBe(false);
  });

  it.each([
    'Workspace:read', 'workspace read', 'workspace:', ':read', 'workspace:read/extra',
    'workspace:read ', ' workspace:read', 'workspace:Read', '1workspace:read',
    'a'.repeat(101), '', 'workspace::read',
  ])('rejects malformed permission id %j', (value) => {
    expect(permissionIdSchema.safeParse(value).success, value).toBe(false);
    expect(getPermissionDefinition(value)).toBeUndefined();
    expectCatalogCode(() => assertPermissionId(value), 'INVALID_PERMISSION_ID');
  });

  it('rejects syntactically valid but unknown ids instead of treating them as missing', () => {
    expect(permissionIdSchema.safeParse('workspace:delete').success).toBe(true);
    expect(getPermissionDefinition('workspace:delete')).toBeUndefined();
    expectCatalogCode(() => assertPermissionId('workspace:delete'), 'UNKNOWN_PERMISSION');
  });

  it('rejects non-strings', () => {
    for (const value of [undefined, null, 42, {}, []]) {
      expect(getPermissionDefinition(value)).toBeUndefined();
      expectCatalogCode(() => assertPermissionId(value), 'INVALID_PERMISSION_ID');
    }
  });
});