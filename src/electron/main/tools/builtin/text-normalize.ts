import { z } from 'zod';
import type { RegisteredTool, ToolRegistry } from '../tool-registry.js';

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 8 || code === 11 || code === 12
      || (code >= 14 && code <= 31) || code === 127) return true;
  }
  return false;
}

export const textNormalizeInputSchema = z.strictObject({
  text: z.string().min(1).max(4096)
    .refine((value) => value.trim().length > 0, 'TEXT_REQUIRED')
    .refine((value) => !hasControlCharacter(value), 'CONTROL_CHARACTERS_NOT_ALLOWED'),
  lowercase: z.boolean().optional(),
});

export const textNormalizeOutputSchema = z.strictObject({
  text: z.string().min(1).max(8192),
});

export type TextNormalizeInput = z.infer<typeof textNormalizeInputSchema>;
export type TextNormalizeOutput = z.infer<typeof textNormalizeOutputSchema>;

/** Pure normalization; no external state, clock, randomness or I/O. */
export function normalizeText(input: TextNormalizeInput): TextNormalizeOutput {
  const normalized = input.text.trim().replace(/\s+/gu, ' ');
  return { text: input.lowercase === true ? normalized.toLowerCase() : normalized };
}

/**
 * First production tool. It declares no permissions, requires no approval and
 * has no external effects. The executor still applies Policy, Audit and Journal.
 */
export const TEXT_NORMALIZE_TOOL: RegisteredTool<typeof textNormalizeInputSchema, TextNormalizeOutput> = {
  id: 'text.normalize',
  name: 'Normalize text',
  description: 'Trims surrounding whitespace, collapses whitespace runs, and optionally lowercases bounded text. No files, network, model, shell, credentials, direct database writes, clipboard or subprocess access.',
  inputSchema: textNormalizeInputSchema,
  outputSchema: textNormalizeOutputSchema,
  projectOutput: (output: unknown): TextNormalizeOutput => {
    const parsed = textNormalizeOutputSchema.parse(output);
    return { text: parsed.text };
  },
  riskLevel: 'low',
  requiredPermissions: [],
  requiresApproval: false,
  enabled: true,
  lifecycleReview: {
    tasks: 'None; synchronous run returns a bounded pure value.',
    owner: 'Tool runtime built-in owner',
    rejection: 'No external effect; rejection leaves no partial state.',
    cancellation: 'Synchronous invocation completes before cooperative cancellation can preempt it.',
    cleanup: 'None; no handles, listeners or tasks are created.',
    evidence: 'P2-1 tests cover success, unknown tool, missing permission, duplicate requestId, audit, journal and output projection.',
  },
  kind: 'sync',
  run: (input: TextNormalizeInput) => normalizeText(input),
};

export function registerBuiltinTools(registry: ToolRegistry): void {
  registry.register(TEXT_NORMALIZE_TOOL);
}