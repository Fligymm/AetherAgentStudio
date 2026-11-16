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

  async run(input: unknown, signal?: AbortSignal): Promise<Result<RunRuntimeResult>> {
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
      const prompt = system.length === 0
        ? parsed.prompt
        : `${system}\n\nUser: ${parsed.prompt}`;
      if (prompt.length > PROMPT_LIMIT || prompt.trim().length === 0) {
        return failure('VALIDATION_ERROR');
      }

      const run = this.runs.create(agent.id);
      const controller = new AbortController();
      this.#active.set(run.id, controller);
      const onAbort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.runs.start(run.id);
        this.runs.appendEvent(run.id, 'model_requested', 'model');
        const result = await this.models.invoke({
          modelConfigId: agent.modelConfigId, prompt,
        }, controller.signal);
        if (controller.signal.aborted) {
          const finished = this.runs.finish(run.id, {
            status: 'cancelled', stopReason: 'cancelled', turnCount: 1,
          });
          const detail = this.runs.detail(run.id);
          return { ok: true, data: { run: finished, events: detail.events, outputText: null } };
        }
        if (!result.ok) {
          const finished = this.runs.finish(run.id, {
            status: 'failed', stopReason: 'failed', errorCode: result.error.code, turnCount: 1,
          });
          const detail = this.runs.detail(run.id);
          return { ok: true, data: { run: finished, events: detail.events, outputText: null } };
        }
        this.runs.appendEvent(run.id, 'model_completed', 'completed');
        this.runs.updateProgress(run.id, 1, 0);
        const finished = this.runs.finish(run.id, {
          status: 'succeeded', stopReason: 'completed', turnCount: 1,
        });
        const detail = this.runs.detail(run.id);
        return { ok: true, data: {
          run: finished, events: detail.events, outputText: result.data.text,
        } };
      } finally {
        signal?.removeEventListener('abort', onAbort);
        this.#active.delete(run.id);
      }
    } catch (error) {
      return runtimeFailure(error);
    }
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

