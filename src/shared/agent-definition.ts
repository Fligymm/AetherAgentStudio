import { z } from 'zod';
import { failure, type Result } from './result.js';
import {
  configurationIdSchema as idSchema,
  configurationVersionSchema as versionSchema,
  configurationTimestampSchema as timestampSchema,
} from './configuration-fields.js';

export const AGENT_LIMITS = Object.freeze({
  name: 100, description: 1000, systemPrompt: 16384, tools: 32,
  maxIterations: 100, timeoutMs: 3600000, maxToolCalls: 100,
  version: 2147483647, importBytes: 65536,
});

// Reference only: recognizing this ID and granting any authority stays in Main.
export const DEFAULT_AGENT_POLICY_ID = 'f8c1379a-3b5e-4a64-91bc-6e7215d09a20';

const toolIdSchema = z.string().max(100)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

// References and requested tool IDs are configuration, never authority.
export const agentDraftSchema = z.strictObject({
  name: z.string().trim().min(1).max(AGENT_LIMITS.name),
  description: z.string().max(AGENT_LIMITS.description),
  systemPrompt: z.string().min(1).max(AGENT_LIMITS.systemPrompt)
    .refine((value) => value.trim().length > 0),
  modelConfigId: idSchema,
  toolIds: z.array(toolIdSchema).max(AGENT_LIMITS.tools)
    .refine((items) => new Set(items).size === items.length),
  policyId: idSchema,
  executionConfig: z.strictObject({
    maxIterations: z.number().int().min(1).max(AGENT_LIMITS.maxIterations),
    timeoutMs: z.number().int().min(1).max(AGENT_LIMITS.timeoutMs),
    maxToolCalls: z.number().int().min(0).max(AGENT_LIMITS.maxToolCalls),
  }),
  memoryConfig: z.strictObject({ mode: z.enum(['none', 'session']) }),
});

export const agentDefinitionSchema = agentDraftSchema.extend({
  id: idSchema,
  version: versionSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
}).refine((value) => value.updatedAt >= value.createdAt, {
  message: 'Updated timestamp precedes creation.',
});

export const agentUpdateRequestSchema = z.strictObject({
  id: idSchema,
  expectedVersion: z.number().int().min(1).max(AGENT_LIMITS.version - 1),
  draft: agentDraftSchema,
});
export const agentDeleteRequestSchema = z.strictObject({
  id: idSchema,
  expectedVersion: z.number().int().min(1).max(AGENT_LIMITS.version),
});
export type AgentDeleteRequest = z.infer<typeof agentDeleteRequestSchema>;

export const agentVersionSchema = z.strictObject({
  agentId: idSchema,
  version: versionSchema,
  definition: agentDefinitionSchema,
}).refine((value) => value.agentId === value.definition.id
  && value.version === value.definition.version, {
  message: 'Version snapshot binding mismatch.',
});

export type AgentDraft = z.infer<typeof agentDraftSchema>;
export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;
export type AgentUpdateRequest = z.infer<typeof agentUpdateRequestSchema>;
export type AgentVersion = z.infer<typeof agentVersionSchema>;

export const agentListRequestSchema = z.strictObject({
  limit: z.number().int().min(1).max(20),
  afterId: idSchema.optional(),
  query: z.string().trim().min(1).max(100)
    .refine((value) => ![...value].some((character) => character.charCodeAt(0) < 32
      || character.charCodeAt(0) === 127)).optional(),
});
export const agentCopyRequestSchema = z.strictObject({
  sourceId: idSchema,
  expectedVersion: versionSchema,
  name: agentDraftSchema.shape.name,
});
export type AgentCopyRequest = z.infer<typeof agentCopyRequestSchema>;
export const agentHistoryRequestSchema = z.strictObject({
  agentId: idSchema,
  limit: z.number().int().min(1).max(20),
  afterVersion: versionSchema.optional(),
});
export type AgentListRequest = z.infer<typeof agentListRequestSchema>;
export type AgentHistoryRequest = z.infer<typeof agentHistoryRequestSchema>;
export interface AgentPage {
  items: AgentDefinition[];
  nextAfterId?: string;
}
export interface AgentHistoryPage {
  items: AgentVersion[];
  nextAfterVersion?: number;
}

// Only bounded JSON text is accepted at this import boundary, not live objects.
export function parseAgentDraftJson(input: unknown): Result<AgentDraft> {
  if (typeof input !== 'string' || input.length > AGENT_LIMITS.importBytes)
    return failure('VALIDATION_ERROR');
  try {
    if (new TextEncoder().encode(input).byteLength > AGENT_LIMITS.importBytes)
      return failure('VALIDATION_ERROR');
    const value: unknown = JSON.parse(input);
    const parsed = agentDraftSchema.safeParse(value);
    return parsed.success ? { ok: true, data: parsed.data } : failure('VALIDATION_ERROR');
  } catch {
    return failure('VALIDATION_ERROR');
  }
}
