import { z } from 'zod';
import {
  runStartRequestSchema, runToolRequestSchema, runResumeRequestSchema,
  type RunRuntimeResult, type RunStartRequest, type RunToolRequest,
} from '../../../shared/run.js';
import type { AgentDefinition } from '../../../shared/agent-definition.js';
import type { ModelInvocationResult } from '../../../shared/model-invocation.js';
import type { Result } from '../../../shared/result.js';
import { failure } from '../../../shared/result.js';
import type { RunRepository } from '../database/run-repository.js';
import type { ToolExecutionResult } from '../../../shared/ipc.js';
import { RunError } from '../database/run-repository.js';

export interface RuntimeAgentLookup {
  find(id: string): AgentDefinition | undefined;
}

export interface RuntimeToolInvoker {
  execute(input: { toolId: string; input: unknown; requestId?: string; approvalId?: string },
    owner?: object): Promise<ToolExecutionResult>;
}

export interface RuntimeModelInvoker {
  invoke(input: { modelConfigId: string; prompt: string }, signal?: AbortSignal):
  Promise<Result<ModelInvocationResult>>;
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
  return failure('INTERNAL_ERROR');
}

/**
 * Minimal Main-only Agent Runtime: one bounded model call, one Run and its
 * events. It does not call tools, does not stream and does not persist prompt or
 * response text. Tool execution remains a separate gated path.
 */
export class AgentRuntimeService {
  readonly #active = new Map<string, AbortController>();

  constructor(
    private readonly runs: RunRepository,
    private readonly agents: RuntimeAgentLookup,
    private readonly models: RuntimeModelInvoker,
    private readonly tools?: RuntimeToolInvoker,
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
        let prompt = basePrompt + protocol;
        let turnCount = 0;
        let toolCallCount = 0;
        const maxTurns = Math.min(agent.executionConfig.maxIterations, MAX_MODEL_TURNS);
        while (turnCount < maxTurns) {
          if (controller.signal.aborted) return this.cancelled(run.id, turnCount, toolCallCount);
          turnCount += 1;
          this.runs.appendEvent(run.id, 'model_requested', 'model');
          const model = await this.models.invoke({ modelConfigId: agent.modelConfigId, prompt },
            controller.signal);
          if (controller.signal.aborted) return this.cancelled(run.id, turnCount, toolCallCount);
          if (!model.ok) return this.failed(run.id, model.error.code, turnCount, toolCallCount);
          this.runs.appendEvent(run.id, 'model_completed', 'completed');
          const step = parseStep(model.data.text);
          if (step === undefined || step.type === 'final') {
            const text = step?.type === 'final' ? step.text : model.data.text;
            this.runs.updateProgress(run.id, turnCount, toolCallCount);
            const finished = this.runs.finish(run.id, {
              status: 'succeeded', stopReason: 'completed', turnCount, toolCallCount,
            });
            const detail = this.runs.detail(run.id);
            return { ok: true, data: { run: finished, events: detail.events, outputText: text } };
          }
          if (!agent.toolIds.includes(step.toolId)) {
            return this.failed(run.id, 'POLICY_DENIED', turnCount, toolCallCount);
          }
          if (!this.tools) return this.failed(run.id, 'TOOL_UNAVAILABLE', turnCount, toolCallCount);
          if (toolCallCount >= agent.executionConfig.maxToolCalls) {
            return this.failed(run.id, 'MAX_TOOL_CALLS', turnCount, toolCallCount);
          }
          this.runs.appendEvent(run.id, 'tool_requested', step.toolId);
          const tool = await this.tools.execute({ toolId: step.toolId, input: step.input,
            requestId: run.id }, owner);
          if (tool.status === 'awaiting_approval') {
            if (!tool.approvalId) return this.failed(run.id, 'APPROVAL_UNAVAILABLE', turnCount, toolCallCount);
            this.runs.updateProgress(run.id, turnCount, toolCallCount);
            const waiting = this.runs.awaitApproval(run.id, tool.approvalId, run.id);
            const detail = this.runs.detail(run.id);
            return { ok: true, data: { run: waiting, events: detail.events, outputText: null } };
          }
          if (tool.status !== 'succeeded') {
            return this.failed(run.id, tool.reason ?? 'TOOL_FAILED', turnCount, toolCallCount + 1);
          }
          toolCallCount += 1;
          this.runs.appendEvent(run.id, 'tool_completed', 'completed');
          const resultText = JSON.stringify(tool.data ?? null).slice(0, 2000);
          const next = `${basePrompt}${protocol}\nTool result (${step.toolId}): ${resultText}`;
          prompt = next.length <= PROMPT_LIMIT ? next : next.slice(0, PROMPT_LIMIT);
        }
        this.runs.updateProgress(run.id, turnCount, toolCallCount);
        return this.failed(run.id, 'MAX_ITERATIONS', turnCount, toolCallCount, 'max_iterations');
      } finally {
        signal?.removeEventListener('abort', onAbort);
        this.#active.delete(run.id);
      }
    } catch (error) {
      return runtimeFailure(error);
    }
  }

  private cancelled(runId: string, turnCount: number, toolCallCount: number): Result<RunRuntimeResult> {
    const finished = this.runs.finish(runId, {
      status: 'cancelled', stopReason: 'cancelled', turnCount, toolCallCount,
    });
    const detail = this.runs.detail(runId);
    return { ok: true, data: { run: finished, events: detail.events, outputText: null } };
  }

  private failed(runId: string, reason: string, turnCount: number, toolCallCount: number,
    stopReason: 'failed' | 'max_iterations' = 'failed'): Result<RunRuntimeResult> {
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

