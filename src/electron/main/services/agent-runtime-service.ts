import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  runStartRequestSchema, runToolRequestSchema, runResumeRequestSchema, runResumeModelRequestSchema,
  type RunRuntimeResult, type RunStartRequest, type RunToolRequest,
} from '../../../shared/run.js';
import type { AgentDefinition } from '../../../shared/agent-definition.js';
import type { ModelInvocationResult, ModelToolDefinition } from '../../../shared/model-invocation.js';
import type { Result } from '../../../shared/result.js';
import { failure } from '../../../shared/result.js';
import type { RunRepository } from '../database/run-repository.js';
import type { ToolExecutionResult } from '../../../shared/ipc.js';
import { RunError } from '../database/run-repository.js';
import { PendingTurnError, type PendingTurn, type PendingTurnStore }
  from '../database/pending-turn-repository.js';

export interface RuntimeAgentLookup {
  find(id: string): AgentDefinition | undefined;
}

export interface RuntimeToolInvoker {
  execute(input: { toolId: string; input: unknown; requestId?: string; approvalId?: string },
    owner?: object): Promise<ToolExecutionResult>;
}

export interface RuntimeModelInvoker {
  invoke(input: { modelConfigId: string; prompt: string; tools?: readonly ModelToolDefinition[] },
    signal?: AbortSignal): Promise<Result<ModelInvocationResult>>;
}

export interface RuntimeToolCatalog {
  definitions(toolIds: readonly string[]): readonly ModelToolDefinition[];
  requiresApproval(toolId: string): boolean;
}

const PROMPT_LIMIT = 4096;
const SYSTEM_LIMIT = 3000;
const MAX_MODEL_TURNS = 4;
const stepSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('final'), text: z.string().min(1).max(16384) }),
  z.strictObject({ type: z.literal('tool'),
    toolId: z.string().regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u).max(100),
    input: z.unknown() }),
]);
function parseStep(text: string): z.infer<typeof stepSchema> | undefined {
  try {
    const parsed = stepSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch { return undefined; }
}

function runtimeFailure(error: unknown): Result<RunRuntimeResult> {
  if (error instanceof RunError) {
    return failure(error.code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR'
      : error.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'DATABASE_ERROR');
  }
  if (error instanceof PendingTurnError) {
    return failure(error.code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'DATABASE_ERROR');
  }
  return failure('INTERNAL_ERROR');
}

/**
 * Minimal Main-only Agent Runtime: one bounded model call, one Run and its
 * events. It does not stream and never persists model response text. Tool
 * execution remains a separate gated path.
 *
 * The single approval-pending model turn is persisted through a Main-only
 * PendingTurnStore before the Run is returned as `awaiting_approval`, so an
 * approval can be retried after a Main restart. The store keeps the bounded base
 * prompt, protocol, tool id, tool input and counters in local plaintext; the
 * model response is never persisted. If the pending turn cannot be stored the
 * Run fails closed instead of being returned as resumable.
 */
export class AgentRuntimeService {
  readonly #active = new Map<string, AbortController>();

  constructor(
    private readonly runs: RunRepository,
    private readonly agents: RuntimeAgentLookup,
    private readonly models: RuntimeModelInvoker,
    private readonly pending: PendingTurnStore,
    private readonly tools?: RuntimeToolInvoker,
    private readonly catalog?: RuntimeToolCatalog,
  ) {}

  async run(input: unknown, signal?: AbortSignal, owner?: object): Promise<Result<RunRuntimeResult>> {
    const parsed: RunStartRequest | undefined = (() => {
      const result = runStartRequestSchema.safeParse(input);
      return result.success ? result.data : undefined;
    })();
    if (!parsed) return failure('VALIDATION_ERROR');
    try {
      const agent = this.agents.find(parsed.agentId);
      if (!agent) return failure('NOT_FOUND');
      const system = agent.systemPrompt.trim();
      if (system.length > SYSTEM_LIMIT) return failure('VALIDATION_ERROR');
      const basePrompt = system.length === 0
        ? parsed.prompt
        : `${system}\n\nUser: ${parsed.prompt}`;
      if (basePrompt.length > PROMPT_LIMIT || basePrompt.trim().length === 0) {
        return failure('VALIDATION_ERROR');
      }
      const tools = agent.toolIds.length > 0 && this.tools !== undefined;
      const protocol = tools
        ? `\n\nReply only with JSON. For a tool call: {"type":"tool","toolId":"<id>","input":{...}}. Available tools: ${agent.toolIds.join(', ')}. Otherwise: {"type":"final","text":"<answer>"}.`
        : `\n\nReply only with JSON: {"type":"final","text":"<answer>"}.`;

      if (basePrompt.length + protocol.length > PROMPT_LIMIT) return failure('VALIDATION_ERROR');

      const run = this.runs.create(agent.id);
      const controller = new AbortController();
      this.#active.set(run.id, controller);
      const onAbort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.runs.start(run.id);
        return await this.modelTurns(run.id, agent, basePrompt, protocol,
          basePrompt + protocol, 0, 0, owner, controller);
      } finally {
        signal?.removeEventListener('abort', onAbort);
        this.#active.delete(run.id);
      }
    } catch (error) {
      return runtimeFailure(error);
    }
  }

  private async modelTurns(runId: string, agent: AgentDefinition, basePrompt: string,
    protocol: string, initialPrompt: string, initialTurnCount: number,
    initialToolCallCount: number, owner: object | undefined,
    controller: AbortController): Promise<Result<RunRuntimeResult>> {
    let prompt = initialPrompt;
    let turnCount = initialTurnCount;
    let toolCallCount = initialToolCallCount;
    const maxTurns = Math.min(agent.executionConfig.maxIterations, MAX_MODEL_TURNS);
    while (turnCount < maxTurns) {
      if (controller.signal.aborted) return this.cancelled(runId, turnCount, toolCallCount);
      turnCount += 1;
      this.runs.appendEvent(runId, 'model_requested', 'model');
      const toolDefinitions = this.catalog?.definitions(agent.toolIds) ?? [];
      const model = await this.models.invoke({ modelConfigId: agent.modelConfigId, prompt,
        ...(toolDefinitions.length === 0 ? {} : { tools: toolDefinitions }) },
      controller.signal);
      if (controller.signal.aborted) return this.cancelled(runId, turnCount, toolCallCount);
      if (!model.ok) return this.failed(runId, model.error.code, turnCount, toolCallCount);
      this.runs.appendEvent(runId, 'model_completed', 'completed');
      let step = parseStep(model.data.text);
      if (model.data.toolCalls !== undefined && model.data.toolCalls.length > 0) {
        if (model.data.toolCalls.length > 1) {
          if (!this.catalog || !this.tools) {
            return this.failed(runId, 'MULTIPLE_TOOL_CALLS_UNSUPPORTED', turnCount, toolCallCount);
          }
          const calls = model.data.toolCalls.map((call) => {
            if (!agent.toolIds.includes(call.name)
              || this.catalog!.requiresApproval(call.name)) {
              return null;
            }
            try {
              const input: unknown = JSON.parse(call.arguments);
              return { id: call.id, toolId: call.name, input };
            } catch { return null; }
          });
          if (calls.some((call) => call === null)) {
            return this.failed(runId, 'MULTIPLE_TOOL_CALLS_UNSUPPORTED', turnCount, toolCallCount);
          }
          const accepted = calls as { id: string; toolId: string; input: unknown }[];
          if (toolCallCount + accepted.length > agent.executionConfig.maxToolCalls) {
            return this.failed(runId, 'MAX_TOOL_CALLS', turnCount, toolCallCount);
          }
          for (const call of accepted) this.runs.appendEvent(runId, 'tool_requested', call.toolId);
          const results = await Promise.all(accepted.map((call) =>
            this.tools!.execute({ toolId: call.toolId, input: call.input,
              requestId: randomUUID() }, owner)));
          if (results.some((result) => result.status !== 'succeeded')) {
            return this.failed(runId, 'MULTIPLE_TOOL_CALLS_FAILED', turnCount, toolCallCount);
          }
          toolCallCount += accepted.length;
          for (const [index, call] of accepted.entries()) {
            this.runs.appendEvent(runId, 'tool_completed', call.toolId);
            const value = JSON.stringify(results[index]?.data ?? null).slice(0, 1000);
            const next = `${prompt}\nTool result (${call.toolId}): ${value}`;
            prompt = next.length <= PROMPT_LIMIT ? next : next.slice(0, PROMPT_LIMIT);
          }
          continue;
        }
        const call = model.data.toolCalls[0];
        try {
          const input: unknown = JSON.parse(call.arguments);
          step = { type: 'tool', toolId: call.name, input };
        } catch {
          return this.failed(runId, 'INVALID_TOOL_ARGUMENTS', turnCount, toolCallCount);
        }
      }
      if (step === undefined || step.type === 'final') {
        const text = step?.type === 'final' ? step.text : model.data.text;
        this.runs.updateProgress(runId, turnCount, toolCallCount);
        const finished = this.runs.finish(runId, {
          status: 'succeeded', stopReason: 'completed', turnCount, toolCallCount,
        });
        this.clearPending(runId);
        const detail = this.runs.detail(runId);
        return { ok: true, data: { run: finished, events: detail.events, outputText: text } };
      }
      if (!agent.toolIds.includes(step.toolId)) {
        return this.failed(runId, 'POLICY_DENIED', turnCount, toolCallCount);
      }
      if (!this.tools) return this.failed(runId, 'TOOL_UNAVAILABLE', turnCount, toolCallCount);
      if (toolCallCount >= agent.executionConfig.maxToolCalls) {
        return this.failed(runId, 'MAX_TOOL_CALLS', turnCount, toolCallCount);
      }
      this.runs.appendEvent(runId, 'tool_requested', step.toolId);
      const tool = await this.tools.execute({ toolId: step.toolId, input: step.input,
        requestId: runId }, owner);
      if (tool.status === 'awaiting_approval') {
        if (!tool.approvalId) return this.failed(runId, 'APPROVAL_UNAVAILABLE', turnCount, toolCallCount);
        this.runs.updateProgress(runId, turnCount, toolCallCount);
        const waiting = this.runs.awaitApproval(runId, tool.approvalId, runId);
        // Store the bounded base prompt (not the protocol/result suffix) so the
        // resume path can rebuild the next model prompt exactly as the in-memory
        // path did. A storage failure must never leave a resumable-looking Run.
        if (!this.savePending({
          runId, prompt: basePrompt, protocol, toolId: step.toolId, toolInput: step.input,
          turnCount, toolCallCount, approvalId: tool.approvalId,
          updatedAt: new Date().toISOString(),
        })) {
          return this.failed(runId, 'PENDING_PERSISTENCE_FAILED', turnCount, toolCallCount);
        }
        const detail = this.runs.detail(runId);
        return { ok: true, data: { run: waiting, events: detail.events, outputText: null } };
      }
      if (tool.status !== 'succeeded') {
        return this.failed(runId, tool.reason ?? 'TOOL_FAILED', turnCount, toolCallCount + 1);
      }
      toolCallCount += 1;
      this.runs.appendEvent(runId, 'tool_completed', 'completed');
      const resultText = JSON.stringify(tool.data ?? null).slice(0, 2000);
      const next = `${basePrompt}${protocol}\nTool result (${step.toolId}): ${resultText}`;
      prompt = next.length <= PROMPT_LIMIT ? next : next.slice(0, PROMPT_LIMIT);
    }
    this.runs.updateProgress(runId, turnCount, toolCallCount);
    return this.failed(runId, 'MAX_ITERATIONS', turnCount, toolCallCount, 'max_iterations');
  }

  /** Fail closed: a pending turn that cannot be stored is not resumable. */
  private savePending(turn: PendingTurn): boolean {
    try {
      this.pending.save(turn);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Best-effort cleanup on any terminal path. A stale row cannot be resumed
   * because resumeModel also requires the Run to still be awaiting_approval.
   */
  private clearPending(runId: string): void {
    try {
      this.pending.delete(runId);
    } catch { /* Keep the Run's terminal result; cleanup is not resumability. */ }
  }

  private cancelled(runId: string, turnCount: number, toolCallCount: number): Result<RunRuntimeResult> {
    const finished = this.runs.finish(runId, {
      status: 'cancelled', stopReason: 'cancelled', turnCount, toolCallCount,
    });
    this.clearPending(runId);
    const detail = this.runs.detail(runId);
    return { ok: true, data: { run: finished, events: detail.events, outputText: null } };
  }

  private failed(runId: string, reason: string, turnCount: number, toolCallCount: number,
    stopReason: 'failed' | 'max_iterations' = 'failed'): Result<RunRuntimeResult> {
    this.clearPending(runId);
    const finished = this.runs.finish(runId, {
      status: 'failed', stopReason, errorCode: reason, turnCount, toolCallCount,
    });
    const detail = this.runs.detail(runId);
    return { ok: true, data: { run: finished, events: detail.events, outputText: null } };
  }


  async invokeTool(input: unknown, owner?: object): Promise<Result<RunRuntimeResult>> {
    const parsed = runToolRequestSchema.safeParse(input);
    if (!parsed.success) return failure('VALIDATION_ERROR');
    return this.toolRun(parsed.data, owner);
  }

  async resumeModel(input: unknown, owner?: object): Promise<Result<RunRuntimeResult>> {
    const parsed = runResumeModelRequestSchema.safeParse(input);
    if (!parsed.success) return failure('VALIDATION_ERROR');
    try {
      // Durable pending state is the only resume source; there is no in-memory
      // fallback. A missing/foreign/corrupt row is not resumable.
      const pending = this.pending.get(parsed.data.runId);
      if (!pending || pending.approvalId !== parsed.data.approvalId) return failure('CONFLICT');
      const run = this.runs.get(parsed.data.runId);
      if (run.status !== 'awaiting_approval'
        || run.approvalId !== parsed.data.approvalId) return failure('CONFLICT');
      if (!this.tools) return failure('INTERNAL_ERROR');
      const agent = this.agents.find(run.agentId);
      // The Run is bound to the agent version captured at creation; a changed
      // definition/policy/tool set must be started as a new Run, not resumed.
      if (!agent || agent.version !== run.agentVersion
        || !agent.toolIds.includes(pending.toolId)) return failure('FORBIDDEN');
      const controller = new AbortController();
      this.#active.set(run.id, controller);
      try {
        const tool = await this.tools.execute({ toolId: pending.toolId,
          input: pending.toolInput, requestId: run.id, approvalId: parsed.data.approvalId }, owner);
        if (tool.status === 'awaiting_approval') {
          return { ok: true, data: { run: this.runs.get(run.id),
            events: this.runs.detail(run.id).events, outputText: null } };
        }
        if (tool.status !== 'succeeded') {
          return this.failed(run.id, tool.reason ?? 'TOOL_FAILED',
            pending.turnCount, pending.toolCallCount + 1);
        }
        this.runs.appendEvent(run.id, 'tool_completed', 'completed');
        this.runs.resolveApproval(run.id, true, 'tool-approved');
        const toolCallCount = pending.toolCallCount + 1;
        const resultText = JSON.stringify(tool.data ?? null).slice(0, 2000);
        const next = `${pending.prompt}${pending.protocol}\nTool result (${pending.toolId}): ${resultText}`;
        const prompt = next.length <= PROMPT_LIMIT ? next : next.slice(0, PROMPT_LIMIT);
        return await this.modelTurns(run.id, agent, pending.prompt,
          pending.protocol, prompt, pending.turnCount, toolCallCount, owner, controller);
      } finally {
        this.#active.delete(run.id);
      }
    } catch (error) {
      return runtimeFailure(error);
    }
  }

  async resumeTool(input: unknown, owner?: object): Promise<Result<RunRuntimeResult>> {
    const parsed = runResumeRequestSchema.safeParse(input);
    if (!parsed.success) return failure('VALIDATION_ERROR');
    const run = this.runs.get(parsed.data.runId);
    if (run.status !== 'awaiting_approval') return failure('CONFLICT');
    const agent = this.agents.find(run.agentId);
    if (!agent || !agent.toolIds.includes(parsed.data.toolId)) return failure('FORBIDDEN');
    if (!this.tools) return failure('INTERNAL_ERROR');
    try {
      const result = await this.tools.execute({
        toolId: parsed.data.toolId, input: parsed.data.input,
        requestId: run.id, approvalId: parsed.data.approvalId,
      }, owner);
      return this.completeToolRun(run.id, result);
    } catch (error) {
      return runtimeFailure(error);
    }
  }

  private async toolRun(request: RunToolRequest, owner?: object): Promise<Result<RunRuntimeResult>> {
    try {
      const agent = this.agents.find(request.agentId);
      if (!agent) return failure('NOT_FOUND');
      if (!agent.toolIds.includes(request.toolId)) return failure('FORBIDDEN');
      if (!this.tools) return failure('INTERNAL_ERROR');
      const run = this.runs.create(agent.id);
      this.runs.start(run.id);
      this.runs.appendEvent(run.id, 'tool_requested', request.toolId);
      try {
        const result = await this.tools.execute({ toolId: request.toolId, input: request.input,
          requestId: run.id }, owner);
        return this.completeToolRun(run.id, result);
      } catch (error) { return runtimeFailure(error); }
    } catch (error) { return runtimeFailure(error); }
  }

  private completeToolRun(runId: string, result: ToolExecutionResult): Result<RunRuntimeResult> {
    if (result.status === 'awaiting_approval') {
      const waiting = this.runs.awaitApproval(runId, result.approvalId, runId);
      const detail = this.runs.detail(runId);
      return { ok: true, data: { run: waiting, events: detail.events, outputText: null } };
    }
    if (result.status === 'succeeded') {
      this.runs.appendEvent(runId, 'tool_completed', 'completed');
      this.runs.updateProgress(runId, 0, 1);
      const finished = this.runs.finish(runId, {
        status: 'succeeded', stopReason: 'completed', toolCallCount: 1,
      });
      const detail = this.runs.detail(runId);
      const text = result.data === undefined ? null : JSON.stringify(result.data).slice(0, 16384);
      return { ok: true, data: { run: finished, events: detail.events, outputText: text } };
    }
    const finished = this.runs.finish(runId, {
      status: 'failed', stopReason: 'failed', errorCode: result.reason,
    });
    const detail = this.runs.detail(runId);
    return { ok: true, data: { run: finished, events: detail.events, outputText: null } };
  }

  cancel(runId: string): boolean {
    const controller = this.#active.get(runId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  active(): readonly string[] {
    return [...this.#active.keys()];
  }
}

