import { z } from 'zod';
import type { CompletionPort, JsonValue, ToolLifecycleReview } from './tool-lifecycle.js';
import type { TaskSpawner } from './tool-task-scope.js';

export const toolRiskLevelSchema = z.enum(['low', 'medium', 'high', 'critical']);
export type ToolRiskLevel = z.infer<typeof toolRiskLevelSchema>;

const toolIdSchema = z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/).max(100);
const boundedText = z.string().trim().min(1).max(500);

export interface ToolDefinition<Input extends z.ZodType = z.ZodType> {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Input;
  readonly outputSchema: z.ZodType;
  readonly projectOutput: (output: unknown) => unknown;
  readonly riskLevel: ToolRiskLevel;
  readonly requiredPermissions: readonly string[];
  readonly requiresApproval: boolean;
  readonly approvalPreview?: (input: unknown) => unknown;
  readonly enabled: boolean;
}

/** Task admission is limited to synchronous invocation/runner/cleanup prefixes, not after await. */
export type RegisteredTool<Input extends z.ZodType = z.ZodType, Output extends JsonValue = JsonValue> =
  ToolDefinition<Input> & { readonly lifecycleReview: ToolLifecycleReview } & (
    | { readonly kind: 'sync'; readonly run: (input: z.output<Input>, tasks: TaskSpawner) => Output }
    | { readonly kind: 'async'; readonly start:
      (input: z.output<Input>, port: CompletionPort, signal: AbortSignal, tasks: TaskSpawner) => undefined }
  );

export type ToolMetadata = Omit<ToolDefinition, 'projectOutput'>;

export type RegistryErrorCode =
  | 'INVALID_DEFINITION'
  | 'DUPLICATE_TOOL'
  | 'UNKNOWN_TOOL'
  | 'DISABLED_TOOL';

export class ToolRegistryError extends Error {
  constructor(readonly code: RegistryErrorCode) {
    super(code);
    this.name = 'ToolRegistryError';
  }
}

function validateDefinition<Input extends z.ZodType, Output extends JsonValue>(
  definition: RegisteredTool<Input, Output>,
): void {
  const metadata = { ...definition };
  // Never silently accept an old execute callback or mixed lifecycle interfaces.
  const { kind, lifecycleReview, ...fields } = metadata;
  const callback = kind === 'sync' ? 'run' : 'start';
  const record = fields as Record<string, unknown>;
  if ((kind !== 'sync' && kind !== 'async') || typeof record[callback] !== 'function') {
    throw new ToolRegistryError('INVALID_DEFINITION');
  }
  delete record[callback];
  const reviewText = z.string().trim().min(1).max(2000);
  if (!z.strictObject({
    tasks: reviewText, owner: reviewText, rejection: reviewText,
    cancellation: reviewText, cleanup: reviewText, evidence: reviewText,
  }).safeParse(lifecycleReview).success) throw new ToolRegistryError('INVALID_DEFINITION');
  const parsed = z.strictObject({
    id: toolIdSchema,
    name: boundedText,
    description: boundedText,
    inputSchema: z.custom<z.ZodType>((value) =>
      Boolean(value && typeof value === 'object' && 'safeParse' in value
        && typeof value.safeParse === 'function')),
    outputSchema: z.custom<z.ZodType>((value) => value instanceof z.ZodType),
    projectOutput: z.custom<(output: unknown) => unknown>((value) => typeof value === 'function'),
    riskLevel: toolRiskLevelSchema,
    requiredPermissions: z.array(z.string().trim().min(1).max(100)).max(32),
    requiresApproval: z.boolean(),
    approvalPreview: z.custom<(input: unknown) => unknown>((value) =>
      value === undefined || typeof value === 'function').optional(),
    enabled: z.boolean(),
  }).safeParse(record);
  if (!parsed.success || new Set(definition.requiredPermissions).size !== definition.requiredPermissions.length) {
    throw new ToolRegistryError('INVALID_DEFINITION');
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();

  register<Input extends z.ZodType, Output extends JsonValue>(
    tool: RegisteredTool<Input, Output>,
  ): void {
    validateDefinition(tool);
    if (this.tools.has(tool.id)) throw new ToolRegistryError('DUPLICATE_TOOL');
    this.tools.set(tool.id, Object.freeze({ ...tool,
      requiredPermissions: Object.freeze([...tool.requiredPermissions]),
      lifecycleReview: Object.freeze({ ...tool.lifecycleReview }),
    }) as RegisteredTool);
  }

  get(toolId: string): RegisteredTool {
    const tool = this.tools.get(toolId);
    if (!tool) throw new ToolRegistryError('UNKNOWN_TOOL');
    if (!tool.enabled) throw new ToolRegistryError('DISABLED_TOOL');
    return tool;
  }

  list(): ToolMetadata[] {
    return [...this.tools.values()].map((tool) => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      riskLevel: tool.riskLevel,
      requiredPermissions: tool.requiredPermissions,
      requiresApproval: tool.requiresApproval,
      enabled: tool.enabled,
    }));
  }

  has(toolId: string): boolean {
    return this.tools.has(toolId);
  }
}
