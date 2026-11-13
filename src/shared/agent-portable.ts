import { z } from 'zod';
import {
  AGENT_LIMITS, DEFAULT_AGENT_POLICY_ID, agentDraftSchema,
  type AgentDraft,
} from './agent-definition.js';
import { failure, type Result } from './result.js';

/**
 * Portable drafts contain configuration text only. Workspace-owned IDs,
 * versions, timestamps, credential references and policy grants are excluded;
 * importing maps the draft onto a model chosen by the user.
 */
export const AGENT_PORTABLE_SCHEMA = 'aether.agent-draft/1';

const portableFields = {
  name: agentDraftSchema.shape.name,
  description: agentDraftSchema.shape.description,
  systemPrompt: agentDraftSchema.shape.systemPrompt,
  toolIds: agentDraftSchema.shape.toolIds,
  executionConfig: agentDraftSchema.shape.executionConfig,
  memoryConfig: agentDraftSchema.shape.memoryConfig,
};

export const portableAgentDraftSchema = z.strictObject({
  schema: z.literal(AGENT_PORTABLE_SCHEMA),
  ...portableFields,
});
export type PortableAgentDraft = z.infer<typeof portableAgentDraftSchema>;

export function toPortableAgentDraft(draft: AgentDraft): PortableAgentDraft {
  return portableAgentDraftSchema.parse({
    schema: AGENT_PORTABLE_SCHEMA,
    name: draft.name,
    description: draft.description,
    systemPrompt: draft.systemPrompt,
    toolIds: draft.toolIds,
    executionConfig: draft.executionConfig,
    memoryConfig: draft.memoryConfig,
  });
}

export function serializeAgentDraft(draft: AgentDraft): string {
  const json = `${JSON.stringify(toPortableAgentDraft(draft), null, 2)}\n`;
  if (new TextEncoder().encode(json).byteLength > AGENT_LIMITS.importBytes)
    throw new Error('AGENT_DRAFT_EXPORT_TOO_LARGE');
  return json;
}

/** Only bounded UTF-8 JSON text is accepted at this boundary, never live objects. */
export function parsePortableAgentDraftJson(input: unknown): Result<PortableAgentDraft> {
  if (typeof input !== 'string' || input.length > AGENT_LIMITS.importBytes)
    return failure('VALIDATION_ERROR');
  try {
    if (new TextEncoder().encode(input).byteLength > AGENT_LIMITS.importBytes)
      return failure('VALIDATION_ERROR');
    const value: unknown = JSON.parse(input);
    const parsed = portableAgentDraftSchema.safeParse(value);
    return parsed.success ? { ok: true, data: parsed.data } : failure('VALIDATION_ERROR');
  } catch {
    return failure('VALIDATION_ERROR');
  }
}

/** The caller must supply a workspace-owned model; the policy reference is fixed. */
export function portableToAgentDraft(portable: PortableAgentDraft, modelConfigId: string,
  policyId: string = DEFAULT_AGENT_POLICY_ID): AgentDraft {
  return {
    name: portable.name,
    description: portable.description,
    systemPrompt: portable.systemPrompt,
    modelConfigId,
    toolIds: [...portable.toolIds],
    policyId,
    executionConfig: { ...portable.executionConfig },
    memoryConfig: { ...portable.memoryConfig },
  };
}

export function agentDraftFileName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 50);
  return `agent-${slug || 'draft'}.json`;
}