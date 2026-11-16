import {
  runStartRequestSchema, type RunRuntimeResult, type RunStartRequest,
} from '../../../shared/run.js';
import type { AgentDefinition } from '../../../shared/agent-definition.js';
import type { ModelInvocationResult } from '../../../shared/model-invocation.js';
import type { Result } from '../../../shared/result.js';
import { failure } from '../../../shared/result.js';
import type { RunRepository } from '../database/run-repository.js';
import { RunError } from '../database/run-repository.js';

export interface RuntimeAgentLookup {
  find(id: string): AgentDefinition | undefined;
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

