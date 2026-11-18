import { z } from 'zod';
import { configurationTimestampSchema } from './configuration-fields.js';

export const approvalStatusSchema = z.enum([
  'pending', 'approved', 'denied', 'expired', 'consumed',
]);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export const approvalPublicSchema = z.strictObject({
  id: z.uuid(),
  requestId: z.uuid(),
  toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u).max(100),
  preview: z.record(z.string(), z.union([z.string().max(1024), z.number(), z.boolean()])).optional(),
  status: approvalStatusSchema,
  createdAt: configurationTimestampSchema,
  expiresAt: configurationTimestampSchema,
});
export type ApprovalPublic = z.infer<typeof approvalPublicSchema>;

export const approvalListRequestSchema = z.strictObject({
  limit: z.number().int().min(1).max(50),
  status: approvalStatusSchema.optional(),
});
export type ApprovalListRequest = z.infer<typeof approvalListRequestSchema>;

export const approvalResolveRequestSchema = z.strictObject({
  id: z.uuid(),
  decision: z.enum(['approved', 'denied']),
});
export type ApprovalResolveRequest = z.infer<typeof approvalResolveRequestSchema>;