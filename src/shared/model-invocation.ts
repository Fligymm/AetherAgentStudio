import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from './configuration-fields.js';
import { modelProviderTypeSchema } from './model-config.js';

export const MODEL_INVOCATION_LIMITS = Object.freeze({
  promptChars: 4096,
  responseChars: 16384,
  maxOutputTokens: 512,
});

function isSafePromptCharacter(character: string): boolean {
  const code = character.charCodeAt(0);
  return character === '\n' || character === '\t'
    || (code >= 0x20 && code !== 0x7f);
}

/** Renderer may select a saved model and send a bounded, non-persisted prompt. */
export const modelInvocationRequestSchema = z.strictObject({
  modelConfigId: configurationIdSchema,
  prompt: z.string()
    .min(1)
    .max(MODEL_INVOCATION_LIMITS.promptChars)
    .refine((value) => value.trim().length > 0, {
      message: 'Prompt must not be blank.',
    })
    .refine((value) => [...value].every(isSafePromptCharacter), {
      message: 'Prompt must not contain control characters.',
    }),
});

export type ModelInvocationRequest = z.infer<typeof modelInvocationRequestSchema>;

export const modelInvocationCancelRequestSchema = z.strictObject({
  modelConfigId: configurationIdSchema,
});

export type ModelInvocationCancelRequest = z.infer<
  typeof modelInvocationCancelRequestSchema
>;

/** Fixed public projection; raw provider JSON, prompts and errors stay in Main. */
export const modelInvocationResultSchema = z.strictObject({
  providerType: modelProviderTypeSchema,
  modelName: z.string().min(1).max(200),
  text: z.string()
    .min(1)
    .max(MODEL_INVOCATION_LIMITS.responseChars)
    .refine((value) => value.trim().length > 0, {
      message: 'Model response must not be blank.',
    }),
  truncated: z.boolean(),
  latencyMs: z.number().int().min(0).max(600000),
  completedAt: configurationTimestampSchema,
});

export type ModelInvocationResult = z.infer<typeof modelInvocationResultSchema>;