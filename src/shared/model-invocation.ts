import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from './configuration-fields.js';
import { modelProviderTypeSchema } from './model-config.js';

export const MODEL_INVOCATION_LIMITS = Object.freeze({
  promptChars: 4096,
  responseChars: 16384,
  maxOutputTokens: 512,
  tools: 32,
  toolDescriptionChars: 1024,
  toolInputSchemaChars: 8192,
  toolCalls: 8,
  toolArgumentsChars: 16384,
  toolCallIdChars: 100,
  toolNameChars: 100,
});

function isSafeTextCharacter(character: string): boolean {
  const code = character.charCodeAt(0);
  return character === '\n' || character === '\t'
    || (code >= 0x20 && code !== 0x7f);
}

const modelInvocationPromptSchema = z.string()
  .min(1)
  .max(MODEL_INVOCATION_LIMITS.promptChars)
  .refine((value) => value.trim().length > 0, {
    message: 'Prompt must not be blank.',
  })
  .refine((value) => [...value].every(isSafeTextCharacter), {
    message: 'Prompt must not contain control characters.',
  });

/** Tool names reuse the existing lower-case tool id grammar. */
export const modelToolNameSchema = z.string()
  .max(MODEL_INVOCATION_LIMITS.toolNameChars)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u);

/**
 * Provider call ids are untrusted labels, not authority. They are bounded to an
 * identifier-safe alphabet so they cannot carry control characters or markup.
 */
export const modelToolCallIdSchema = z.string()
  .min(1)
  .max(MODEL_INVOCATION_LIMITS.toolCallIdChars)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);

const MAX_JSON_DEPTH = 32;

function isJsonValue(value: unknown, depth: number): boolean {
  if (depth > MAX_JSON_DEPTH) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    return Object.values(value as Record<string, unknown>)
      .every((item) => isJsonValue(item, depth + 1));
  }
  return false;
}

function isBoundedJsonObject(value: unknown, maxChars: number): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!isJsonValue(value, 0)) return false;
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string' && serialized.length <= maxChars;
  } catch {
    return false;
  }
}

/** Raw provider tool arguments must be a bounded JSON object encoded as text. */
export const modelToolCallArgumentsSchema = z.string()
  .max(MODEL_INVOCATION_LIMITS.toolArgumentsChars)
  .refine((value) => {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
    } catch {
      return false;
    }
  }, { message: 'Tool arguments must be a JSON object.' });

/**
 * Provider tool-choice policy. Main-only: the public `model:invoke` IPC stays
 * tool-free. `required` is only meaningful with at least one declared tool and
 * is rejected without tools; `none` is valid without tools.
 */
export const modelToolChoiceSchema = z.enum(['auto', 'none', 'required']);
export type ModelToolChoice = z.infer<typeof modelToolChoiceSchema>;

/** Renderer-independent declarative tool description; definitions are inert. */
export const modelToolDefinitionSchema = z.strictObject({
  name: modelToolNameSchema,
  description: z.string()
    .min(1)
    .max(MODEL_INVOCATION_LIMITS.toolDescriptionChars)
    .refine((value) => value.trim().length > 0, {
      message: 'Tool description must not be blank.',
    })
    .refine((value) => [...value].every(isSafeTextCharacter), {
      message: 'Tool description must not contain control characters.',
    }),
  inputSchema: z.record(z.string(), z.unknown()).refine((value) =>
    isBoundedJsonObject(value, MODEL_INVOCATION_LIMITS.toolInputSchemaChars), {
    message: 'Tool input schema must be a bounded JSON object.',
  }),
});
export type ModelToolDefinition = z.infer<typeof modelToolDefinitionSchema>;

export const modelToolCallSchema = z.strictObject({
  id: modelToolCallIdSchema,
  name: modelToolNameSchema,
  arguments: modelToolCallArgumentsSchema,
});
export type ModelToolCall = z.infer<typeof modelToolCallSchema>;

/** Renderer may select a saved model and send a bounded, non-persisted prompt. */
export const modelInvocationRequestSchema = z.strictObject({
  modelConfigId: configurationIdSchema,
  prompt: modelInvocationPromptSchema,
  tools: z.array(modelToolDefinitionSchema)
    .max(MODEL_INVOCATION_LIMITS.tools)
    .optional(),
  toolChoice: modelToolChoiceSchema.optional(),
}).superRefine((value, context) => {
  if (value.toolChoice === 'required'
    && (value.tools === undefined || value.tools.length === 0)) {
    context.addIssue({
      code: 'custom',
      message: 'toolChoice "required" needs at least one tool.',
      path: ['toolChoice'],
    });
  }
});

export type ModelInvocationRequest = z.infer<typeof modelInvocationRequestSchema>;

/**
 * The public `model:invoke` IPC contract stays tool-free. Only trusted Main
 * callers construct the full request with provider-native tool definitions.
 */
export const modelInvocationIpcRequestSchema = z.strictObject({
  modelConfigId: configurationIdSchema,
  prompt: modelInvocationPromptSchema,
});

export type ModelInvocationIpcRequest = z.infer<typeof modelInvocationIpcRequestSchema>;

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
  text: z.string().max(MODEL_INVOCATION_LIMITS.responseChars),
  truncated: z.boolean(),
  latencyMs: z.number().int().min(0).max(600000),
  completedAt: configurationTimestampSchema,
  toolCalls: z.array(modelToolCallSchema)
    .min(1)
    .max(MODEL_INVOCATION_LIMITS.toolCalls)
    .optional(),
}).superRefine((value, context) => {
  if (value.text.trim().length === 0 && value.toolCalls === undefined) {
    context.addIssue({
      code: 'custom',
      message: 'Model response must not be blank without tool calls.',
      path: ['text'],
    });
  }
});

export type ModelInvocationResult = z.infer<typeof modelInvocationResultSchema>;
