import { z } from 'zod';
import {
  configurationExpectedVersionSchema, configurationIdSchema, configurationTimestampSchema,
} from './configuration-fields.js';
import {
  credentialRefSchema, modelProviderTypeSchema, publicModelConfigSchema,
} from './model-config.js';
import type { ErrorCode } from './result.js';

export { credentialRefSchema };

/** Renderer may reference an existing model only; it never supplies a URL or secret. */
export const providerConnectionTestRequestSchema = z.strictObject({
  modelConfigId: configurationIdSchema,
});

export type ProviderConnectionTestRequest = z.infer<
  typeof providerConnectionTestRequestSchema
>;

/** Fixed, non-secret projection returned after a future connection test. */
export const providerConnectionTestResultSchema = z.strictObject({
  providerType: modelProviderTypeSchema,
  modelName: z.string().min(1).max(200),
  latencyMs: z.number().int().min(0).max(600000),
  checkedAt: configurationTimestampSchema,
});

export type ProviderConnectionTestResult = z.infer<
  typeof providerConnectionTestResultSchema
>;

/** Main-only failure taxonomy. Raw provider responses, URLs and secrets stay out. */
export const providerFailureCodeSchema = z.enum([
  'ENDPOINT_REJECTED',
  'CREDENTIAL_UNAVAILABLE',
  'AUTH_FAILED',
  'PROVIDER_UNAVAILABLE',
  'TIMEOUT',
  'CANCELLED',
  'RESPONSE_INVALID',
  'TOOL_CHOICE_UNSUPPORTED',
]);

export type ProviderFailureCode = z.infer<typeof providerFailureCodeSchema>;

export const providerFailureToErrorCode: Record<ProviderFailureCode, ErrorCode> = {
  ENDPOINT_REJECTED: 'ENDPOINT_REJECTED',
  CREDENTIAL_UNAVAILABLE: 'CREDENTIAL_UNAVAILABLE',
  AUTH_FAILED: 'PROVIDER_AUTH_FAILED',
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  TIMEOUT: 'PROVIDER_TIMEOUT',
  CANCELLED: 'PROVIDER_CANCELLED',
  RESPONSE_INVALID: 'PROVIDER_RESPONSE_INVALID',
  // The request is well formed but cannot be honored; fail closed as a request
  // validation failure without expanding the public provider error taxonomy.
  TOOL_CHOICE_UNSUPPORTED: 'VALIDATION_ERROR',
};

export const credentialSecretSchema = z.string().min(1).max(8192)
  .refine((value) => value === value.trim(), {
    message: 'Credential must not have surrounding whitespace.',
  })
  .refine((value) => ![...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  }), {
    message: 'Credential must not contain control characters.',
  });

export type CredentialSecret = z.infer<typeof credentialSecretSchema>;

/** Renderer submits a secret only to the trusted Main process; it is never projected back. */
export const modelCredentialSaveRequestSchema = z.strictObject({
  id: configurationIdSchema,
  expectedVersion: configurationExpectedVersionSchema,
  secret: credentialSecretSchema,
});

export type ModelCredentialSaveRequest = z.infer<typeof modelCredentialSaveRequestSchema>;

export const modelCredentialDeleteRequestSchema = z.strictObject({
  id: configurationIdSchema,
  expectedVersion: configurationExpectedVersionSchema,
});

export type ModelCredentialDeleteRequest = z.infer<
  typeof modelCredentialDeleteRequestSchema
>;

/** Public result contains only the detached model and whether a credential is bound. */
export const modelCredentialResultSchema = z.strictObject({
  model: publicModelConfigSchema,
  credentialBound: z.boolean(),
}).refine(
  (value) => value.model.credentialBound === value.credentialBound,
  { message: 'Credential state mismatch.', path: ['credentialBound'] },
);

export type ModelCredentialResult = z.infer<typeof modelCredentialResultSchema>;
