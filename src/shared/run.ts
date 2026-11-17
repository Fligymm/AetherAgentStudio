import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from './configuration-fields.js';
import { modelToolChoiceSchema } from './model-invocation.js';

export const RUN_LIMITS = Object.freeze({
  pageSize: 50,
  turnCount: 100,
  toolCallCount: 100,
  eventSummary: 240,
});

/**
 * Upper bound for one persisted per-call approval queue. A model turn with more
 * calls requiring approval fails closed instead of growing the encrypted
 * pending payload without bound.
 */
export const RUN_PENDING_QUEUE_LIMIT = 16;

const runToolIdSchema = z.string()
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u)
  .max(100);

export const runStatusSchema = z.enum([
  'queued', 'running', 'awaiting_approval', 'succeeded', 'failed', 'cancelled', 'timed_out',
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const terminalRunStatuses = Object.freeze([
  'succeeded', 'failed', 'cancelled', 'timed_out',
] as const);

export const runStopReasonSchema = z.enum([
  'completed', 'failed', 'cancelled', 'timed_out', 'max_iterations',
  'policy_denied', 'approval_denied', 'approval_expired', 'error',
]);
export type RunStopReason = z.infer<typeof runStopReasonSchema>;

export const runEventTypeSchema = z.enum([
  'run_created', 'run_started', 'model_requested', 'model_completed',
  'tool_requested', 'tool_completed', 'approval_requested', 'approval_resolved',
  'run_finished', 'run_cancelled', 'run_failed',
]);
export type RunEventType = z.infer<typeof runEventTypeSchema>;

export const agentRunSchema = z.strictObject({
  id: configurationIdSchema,
  agentId: configurationIdSchema,
  agentVersion: z.number().int().min(1).max(2147483647),
  modelConfigId: configurationIdSchema,
  status: runStatusSchema,
  stopReason: runStopReasonSchema.nullable(),
  turnCount: z.number().int().min(0).max(RUN_LIMITS.turnCount),
  toolCallCount: z.number().int().min(0).max(RUN_LIMITS.toolCallCount),
  errorCode: z.string().regex(/^[A-Z0-9_]{1,80}$/u).nullable(),
  approvalId: z.uuid().nullable(),
  toolRequestId: z.uuid().nullable(),
  createdAt: configurationTimestampSchema,
  updatedAt: configurationTimestampSchema,
  startedAt: configurationTimestampSchema.nullable(),
  finishedAt: configurationTimestampSchema.nullable(),
});
export type AgentRun = z.infer<typeof agentRunSchema>;

export const runEventSchema = z.strictObject({
  id: configurationIdSchema,
  runId: configurationIdSchema,
  sequence: z.number().int().min(0).max(100000),
  type: runEventTypeSchema,
  summary: z.string().max(RUN_LIMITS.eventSummary).nullable(),
  createdAt: configurationTimestampSchema,
});
export type RunEvent = z.infer<typeof runEventSchema>;

export const runListRequestSchema = z.strictObject({
  limit: z.number().int().min(1).max(RUN_LIMITS.pageSize),
  agentId: configurationIdSchema.optional(),
  status: runStatusSchema.optional(),
  beforeCreatedAt: configurationTimestampSchema.optional(),
  beforeId: configurationIdSchema.optional(),
}).refine((value) => (value.beforeCreatedAt === undefined) === (value.beforeId === undefined), {
  message: 'Run cursor requires both fields.',
});
export type RunListRequest = z.infer<typeof runListRequestSchema>;

export const runPageSchema = z.strictObject({
  items: z.array(agentRunSchema).max(RUN_LIMITS.pageSize),
  next: z.strictObject({
    createdAt: configurationTimestampSchema,
    id: configurationIdSchema,
  }).nullable(),
});
export type RunPage = z.infer<typeof runPageSchema>;

export const runStartRequestSchema = z.strictObject({
  agentId: configurationIdSchema,
  prompt: z.string().min(1).max(2048)
    .refine((value) => value.trim().length > 0)
    .refine((value) => ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return (code < 32 && character !== '\n' && character !== '\t') || code === 127;
    })),
  toolChoice: modelToolChoiceSchema.optional(),
});
export type RunStartRequest = z.infer<typeof runStartRequestSchema>;

export const runToolRequestSchema = z.strictObject({
  agentId: configurationIdSchema,
  toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u).max(100),
  input: z.unknown(),
});
export type RunToolRequest = z.infer<typeof runToolRequestSchema>;

export const runResumeModelRequestSchema = z.strictObject({
  runId: configurationIdSchema,
  approvalId: configurationIdSchema,
});
export type RunResumeModelRequest = z.infer<typeof runResumeModelRequestSchema>;

export const runResumeRequestSchema = z.strictObject({
  runId: configurationIdSchema,
  toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u).max(100),
  input: z.unknown(),
  approvalId: configurationIdSchema,
});
export type RunResumeRequest = z.infer<typeof runResumeRequestSchema>;

export const runCancelRequestSchema = z.strictObject({ runId: configurationIdSchema });
export type RunCancelRequest = z.infer<typeof runCancelRequestSchema>;

export const runRuntimeResultSchema = z.strictObject({
  run: agentRunSchema,
  events: z.array(runEventSchema).max(1000),
  outputText: z.string().min(1).max(16384).nullable(),
});
export type RunRuntimeResult = z.infer<typeof runRuntimeResultSchema>;

export const runDetailSchema = z.strictObject({
  run: agentRunSchema,
  events: z.array(runEventSchema).max(1000),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

/**
 * Bounded, input-free projection of the approvals linked to one Run's pending
 * queue. It lets the renderer map an approval back to its Run without exposing
 * tool input; the pending queue itself stays Main-only and encrypted.
 */
export const runApprovalRefSchema = z.strictObject({
  approvalId: configurationIdSchema,
  requestId: configurationIdSchema,
  toolId: runToolIdSchema,
  completed: z.boolean(),
});
export type RunApprovalRef = z.infer<typeof runApprovalRefSchema>;

export const approvalRunRequestSchema = z.strictObject({
  approvalId: configurationIdSchema,
});
export type ApprovalRunRequest = z.infer<typeof approvalRunRequestSchema>;

export const approvalRunResultSchema = z.strictObject({
  runId: configurationIdSchema,
  approvals: z.array(runApprovalRefSchema).max(RUN_PENDING_QUEUE_LIMIT),
});
export type ApprovalRunResult = z.infer<typeof approvalRunResultSchema>;

export function isTerminalRunStatus(status: RunStatus): boolean {
  return (terminalRunStatuses as readonly string[]).includes(status);
}
