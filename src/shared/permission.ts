import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from './configuration-fields.js';

export const permissionIdSchema = z.string()
  .max(100)
  .regex(/^[a-z][a-z0-9]*:[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/u);

export const permissionGrantSchema = z.strictObject({
  permission: permissionIdSchema,
  grantedAt: configurationTimestampSchema,
  revokedAt: configurationTimestampSchema.nullable(),
  grantVersion: z.number().int().min(1).max(2_147_483_647),
});
export type PermissionGrant = z.infer<typeof permissionGrantSchema>;

export const permissionGrantEventSchema = z.strictObject({
  id: configurationIdSchema,
  agentId: configurationIdSchema,
  permission: permissionIdSchema,
  action: z.enum(['granted', 'revoked', 'regranted']),
  actor: z.literal('user'),
  createdAt: configurationTimestampSchema,
});
export type PermissionGrantEvent = z.infer<typeof permissionGrantEventSchema>;

export const permissionGrantViewSchema = z.strictObject({
  agentId: configurationIdSchema,
  grantVersion: z.number().int().min(0).max(2_147_483_647),
  grants: z.array(permissionGrantSchema).max(32),
  effectivePermissions: z.array(permissionIdSchema).max(32),
  stage: z.number().int().min(0).max(3),
});
export type PermissionGrantView = z.infer<typeof permissionGrantViewSchema>;

export const permissionListRequestSchema = z.strictObject({
  agentId: configurationIdSchema,
});
export type PermissionListRequest = z.infer<typeof permissionListRequestSchema>;

export const permissionSetRequestSchema = z.strictObject({
  agentId: configurationIdSchema,
  permission: permissionIdSchema,
  granted: z.boolean(),
  expectedGrantVersion: z.number().int().min(0).max(2_147_483_647),
});
export type PermissionSetRequest = z.infer<typeof permissionSetRequestSchema>;

export const permissionEventsRequestSchema = z.strictObject({
  agentId: configurationIdSchema,
  limit: z.number().int().min(1).max(50).optional(),
});
export type PermissionEventsRequest = z.infer<typeof permissionEventsRequestSchema>;

export const toolStageViewSchema = z.strictObject({
  stage: z.number().int().min(0).max(3),
});
export type ToolStageView = z.infer<typeof toolStageViewSchema>;

export const toolStageSetRequestSchema = z.strictObject({
  stage: z.number().int().min(0).max(2),
});
export type ToolStageSetRequest = z.infer<typeof toolStageSetRequestSchema>;