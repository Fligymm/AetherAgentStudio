import { z } from 'zod';
import {
  configurationIdSchema, configurationVersionSchema,
  configurationExpectedVersionSchema, configurationTimestampSchema,
} from './configuration-fields.js';

export const MODEL_CONFIG_LIMITS = Object.freeze({ name: 100, modelName: 200, baseUrl: 2048 });

// This is configuration admission, not DNS/SSRF protection or connection approval.
export function isPermittedModelEndpoint(
  value: string, provider: 'openai-compatible' | 'ollama',
): boolean {
  if (/[^\x21-\x7e]|[\\%?#]/.test(value) || !/^https?:\/\//.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    const address = value.slice(value.indexOf('://') + 3);
    const authority = address.split('/')[0];
    const rawPath = address.slice(authority.length) || '/';
    if (authority.includes('@')) return false;
    if (provider === 'ollama') {
      // Reject alternative IPv4 encodings even if URL normalizes them to loopback.
      return /^(localhost|127\.0\.0\.1|\[::1\])(?::[1-9][0-9]{0,4})?$/.test(authority)
        && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        && rawPath === '/';
    }
    if (url.protocol !== 'https:') return false;
    const hostname = url.hostname;
    const labels = hostname.split('.');
    if (labels.length < 2 || hostname.length > 253
      || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      || !/^[a-z]{2,63}$/.test(labels.at(-1) ?? '')
      || /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid)$/.test(hostname))
      return false;
    return /^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/.test(rawPath);
  } catch { return false; }
}

export const modelProviderTypeSchema = z.enum(['openai-compatible', 'ollama']);
export type ModelProviderType = z.infer<typeof modelProviderTypeSchema>;
export const modelCapabilitiesSchema = z.strictObject({
  streaming: z.boolean(),
  toolCalling: z.boolean(),
});

const modelFields = {
  name: z.string().trim().min(1).max(MODEL_CONFIG_LIMITS.name),
  providerType: modelProviderTypeSchema,
  baseUrl: z.string().min(1).max(MODEL_CONFIG_LIMITS.baseUrl),
  modelName: z.string().min(1).max(MODEL_CONFIG_LIMITS.modelName)
    .refine((value) => value === value.trim()
      && ![...value].some((character) => character.charCodeAt(0) < 32
        || character.charCodeAt(0) === 127)),
  capabilities: modelCapabilitiesSchema,
};
const validEndpoint = (value: { baseUrl: string; providerType: 'openai-compatible' | 'ollama' }) =>
  isPermittedModelEndpoint(value.baseUrl, value.providerType);
const endpointIssue = { message: 'Invalid provider endpoint.', path: ['baseUrl'] };

export const modelConfigDraftSchema = z.strictObject(modelFields)
  .refine(validEndpoint, endpointIssue);

const storedFields = {
  ...modelFields,
  id: configurationIdSchema,
  version: configurationVersionSchema,
  createdAt: configurationTimestampSchema,
  updatedAt: configurationTimestampSchema,
};
const orderedTime = (value: { createdAt: string; updatedAt: string }) =>
  value.updatedAt >= value.createdAt;

// Internal storage contract only. A syntactically valid reference proves no ownership.
export const credentialRefSchema = z.string().regex(
  /^credential:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
).refine((value) => configurationIdSchema.safeParse(value.slice(11)).success);

export const modelConfigSchema = z.strictObject({
  ...storedFields,
  credentialRef: credentialRefSchema.optional(),
}).refine(validEndpoint, endpointIssue).refine(orderedTime);

export const publicModelConfigSchema = z.strictObject({
  ...storedFields,
  // Visibility only; the reference and secret never leave Main.
  credentialBound: z.boolean(),
}).refine(validEndpoint, endpointIssue).refine(orderedTime);

export const modelConfigUpdateRequestSchema = z.strictObject({
  id: configurationIdSchema,
  expectedVersion: configurationExpectedVersionSchema,
  draft: modelConfigDraftSchema,
});

export type ModelConfigDraft = z.infer<typeof modelConfigDraftSchema>;
export type ModelConfig = z.infer<typeof modelConfigSchema>;
export type PublicModelConfig = z.infer<typeof publicModelConfigSchema>;
export type ModelConfigUpdateRequest = z.infer<typeof modelConfigUpdateRequestSchema>;

export const modelConfigDeleteRequestSchema = z.strictObject({
  id: configurationIdSchema,
  expectedVersion: configurationVersionSchema,
});
export type ModelConfigDeleteRequest = z.infer<typeof modelConfigDeleteRequestSchema>;

export const modelConfigListRequestSchema = z.strictObject({
  limit: z.number().int().min(1).max(100),
  afterId: configurationIdSchema.optional(),
});
export type ModelConfigListRequest = z.infer<typeof modelConfigListRequestSchema>;
export interface PublicModelConfigPage {
  items: PublicModelConfig[];
  nextAfterId?: string;
}

export function projectModelConfig(value: ModelConfig): PublicModelConfig {
  const parsed = modelConfigSchema.parse(value);
  return publicModelConfigSchema.parse({
    id: parsed.id, version: parsed.version, name: parsed.name,
    providerType: parsed.providerType, baseUrl: parsed.baseUrl, modelName: parsed.modelName,
    capabilities: parsed.capabilities, createdAt: parsed.createdAt, updatedAt: parsed.updatedAt,
    credentialBound: parsed.credentialRef !== undefined,
  });
}
