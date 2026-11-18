import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  approvalRunRequestSchema, approvalRunResultSchema,
  runStartRequestSchema, runToolRequestSchema, runResumeRequestSchema, runResumeModelRequestSchema,
  type ApprovalRunResult, type RunRuntimeResult, type RunStartRequest, type RunToolRequest,
} from '../../../shared/run.js';
import type { AgentDefinition } from '../../../shared/agent-definition.js';
import type { ModelInvocationResult, ModelToolChoice, ModelToolDefinition } from '../../../shared/model-invocation.js';
import type { Result } from '../../../shared/result.js';
import { failure } from '../../../shared/result.js';
import type { RunRepository } from '../database/run-repository.js';
import type { ToolExecutionResult } from '../../../shared/ipc.js';
import { RunError } from '../database/run-repository.js';
import {
  PENDING_TURN_LIMITS, PendingTurnError,
  type PendingCall, type PendingTurn, type PendingTurnStore,
} from '../database/pending-turn-repository.js';

export interface RuntimeAgentLookup {
  find(id: string): AgentDefinition | undefined;
}

export interface RuntimeToolInvoker {
  execute(input: { toolId: string; input: unknown; requestId?: string; approvalId?: string;
    runId?: string }, owner?: object, agentId?: string): Promise<ToolExecutionResult>;
}

export interface RuntimeModelInvoker {
  invoke(input: { modelConfigId: string; prompt: string; tools?: readonly ModelToolDefinition[];
    toolChoice?: ModelToolChoice },
    signal?: AbortSignal): Promise<Result<ModelInvocationResult>>;
}

export interface RuntimeToolCatalog {
  definitions(toolIds: readonly string[]): readonly ModelToolDefinition[];
  requiresApproval(toolId: string): boolean;
}

const PROMPT_LIMIT = 4096;
const SYSTEM_LIMIT = 3000;
const MAX_MODEL_TURNS = 4;
/** Bounded scan for approval -> Run linkage; queue rows are at most 50. */
const PENDING_DISCOVERY_LIMIT = 50;

interface QueuedCall {
  readonly requestId: string;
  readonly toolId: string;
  readonly input: unknown;
  readonly requiresApproval: boolean;
}

/** Bounded tool-result text kept only for prompt reconstruction. */
function boundedResultText(value: unknown): string {
  try {
    const encoded: unknown = JSON.stringify(value ?? null);
    return (typeof encoded === 'string' ? encoded : 'null')
      .slice(0, PENDING_TURN_LIMITS.resultJson);
  } catch {
    return 'null';
  }
}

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
 * An approval-pending model turn is persisted through a Main-only
 * PendingTurnStore before the Run is returned as `awaiting_approval`, so one or
 * more approvals can be retried one by one after a Main restart. The encrypted
 * payload keeps the bounded base prompt, protocol and the ordered queue of calls
 * (request id, tool id, tool input, nullable approval id and optional bounded
 * result); the model response is never persisted. If the pending queue cannot be
 * stored the Run fails closed instead of being returned as resumable.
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
          basePrompt + protocol, 0, 0, owner, controller, parsed.toolChoice);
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
    controller: AbortController, toolChoice?: ModelToolChoice): Promise<Result<RunRuntimeResult>> {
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
        ...(toolDefinitions.length === 0 ? {} : { tools: toolDefinitions }),
        ...(toolChoice === undefined ? {} : { toolChoice }) }, controller.signal);
      if (controller.signal.aborted) return this.cancelled(runId, turnCount, toolCallCount);
      if (!model.ok) return this.failed(runId, model.error.code, turnCount, toolCallCount);
      this.runs.appendEvent(runId, 'model_completed', 'completed');
      let step = parseStep(model.data.text);
      if (model.data.toolCalls !== undefined && model.data.toolCalls.length > 0) {
        if (model.data.toolCalls.length > 1) {
          if (!this.catalog || !this.tools) {
            return this.failed(runId, 'MULTIPLE_TOOL_CALLS_UNSUPPORTED', turnCount, toolCallCount);
          }
          const calls: QueuedCall[] = [];
          for (const call of model.data.toolCalls) {
            if (!agent.toolIds.includes(call.name)) {
              return this.failed(runId, 'MULTIPLE_TOOL_CALLS_UNSUPPORTED', turnCount, toolCallCount);
            }
            let input: unknown;
            try {
              input = JSON.parse(call.arguments);
            } catch {
              return this.failed(runId, 'MULTIPLE_TOOL_CALLS_UNSUPPORTED', turnCount, toolCallCount);
            }
            calls.push({ requestId: randomUUID(), toolId: call.name, input,
              requiresApproval: this.catalog.requiresApproval(call.name) });
          }
          if (calls.length > PENDING_TURN_LIMITS.calls) {
            return this.failed(runId, 'PENDING_QUEUE_TOO_LARGE', turnCount, toolCallCount);
          }
          if (toolCallCount + calls.length > agent.executionConfig.maxToolCalls) {
            return this.failed(runId, 'MAX_TOOL_CALLS', turnCount, toolCallCount);
          }
          // B4 gate remains closed: a call the catalog says needs approval is
          // never executed here. Queue the whole ordered turn and stop; even the
          // zero-permission calls wait until every approval has completed.
          if (calls.some((call) => call.requiresApproval)) {
            return this.beginApprovalQueue(runId, basePrompt, protocol, calls,
              turnCount, toolCallCount, owner, agent.id, toolChoice);
          }
          for (const call of calls) this.runs.appendEvent(runId, 'tool_requested', call.toolId);
          const results = await Promise.all(calls.map((call) =>
            this.tools!.execute({ toolId: call.toolId, input: call.input,
              requestId: call.requestId, runId }, owner)));
          if (results.some((result) => result.status !== 'succeeded')) {
            return this.failed(runId, 'MULTIPLE_TOOL_CALLS_FAILED', turnCount, toolCallCount);
          }
          toolCallCount += calls.length;
          for (const [index, call] of calls.entries()) {
            this.runs.appendEvent(runId, 'tool_completed', call.toolId);
            const value = boundedResultText(results[index]?.data);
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
        requestId: runId, runId }, owner, agent.id);
      if (tool.status === 'awaiting_approval') {
        if (!tool.approvalId) return this.failed(runId, 'APPROVAL_UNAVAILABLE', turnCount, toolCallCount);
        this.runs.updateProgress(runId, turnCount, toolCallCount);
        const waiting = this.runs.awaitApproval(runId, tool.approvalId, runId);
        // Store the bounded base prompt (not the protocol/result suffix) so the
        // resume path can rebuild the next model prompt exactly as the in-memory
        // path did. A storage failure must never leave a resumable-looking Run.
        // A single call is the one-element form of the same ordered queue; the
        // legacy Run-id request id is preserved for pending approvals.
        if (!this.savePending({
          runId, prompt: basePrompt, protocol,
          calls: [{ requestId: runId, toolId: step.toolId, toolInput: step.input,
            approvalId: tool.approvalId }],
          turnCount, toolCallCount, updatedAt: new Date().toISOString(),
          ...(toolChoice === undefined ? {} : { toolChoice }),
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
      const resultText = boundedResultText(tool.data);
      const next = `${basePrompt}${protocol}\nTool result (${step.toolId}): ${resultText}`;
      prompt = next.length <= PROMPT_LIMIT ? next : next.slice(0, PROMPT_LIMIT);
    }
    this.runs.updateProgress(runId, turnCount, toolCallCount);
    return this.failed(runId, 'MAX_ITERATIONS', turnCount, toolCallCount, 'max_iterations');
  }

  /**
   * Queue a native multi-call turn that contains at least one approval-required
   * call. Only the executor's approval-creation path runs here (it returns
   * `awaiting_approval` without an effect); every other call waits, including
   * the zero-permission calls that would otherwise be executable.
   */
  private async beginApprovalQueue(runId: string, basePrompt: string, protocol: string,
    calls: readonly QueuedCall[], turnCount: number, toolCallCount: number,
    owner: object | undefined, agentId: string, toolChoice?: ModelToolChoice): Promise<Result<RunRuntimeResult>> {
    for (const call of calls) this.runs.appendEvent(runId, 'tool_requested', call.toolId);
    const queued: PendingCall[] = [];
    for (const call of calls) {
      let approvalId: string | null = null;
      if (call.requiresApproval) {
        const result = await this.tools!.execute({ toolId: call.toolId, input: call.input,
          requestId: call.requestId, runId }, owner);
        if (result.status === 'awaiting_approval') {
          if (!result.approvalId) {
            return this.failed(runId, 'APPROVAL_UNAVAILABLE', turnCount, toolCallCount);
          }
          approvalId = result.approvalId;
        } else if (result.status === 'succeeded') {
          // The catalog said this call needs approval but the executor ran it.
          // Never continue as if it were queued; the journal keeps the effect
          // reconcilable and the Run fails closed.
          return this.failed(runId, 'APPROVAL_CLASSIFICATION_MISMATCH', turnCount, toolCallCount);
        } else {
          return this.failed(runId, result.reason ?? 'TOOL_FAILED', turnCount, toolCallCount);
        }
      }
      queued.push({ requestId: call.requestId, toolId: call.toolId,
        toolInput: call.input, approvalId });
    }
    const first = queued.find((call) => call.approvalId !== null);
    if (!first || first.approvalId === null) {
      return this.failed(runId, 'APPROVAL_UNAVAILABLE', turnCount, toolCallCount);
    }
    this.runs.updateProgress(runId, turnCount, toolCallCount);
    const waiting = this.runs.awaitApproval(runId, first.approvalId, first.requestId);
    if (!this.savePending({ runId, prompt: basePrompt, protocol, calls: queued,
      turnCount, toolCallCount, updatedAt: new Date().toISOString(),
      ...(toolChoice === undefined ? {} : { toolChoice }) })) {
      return this.failed(runId, 'PENDING_PERSISTENCE_FAILED', turnCount, toolCallCount);
    }
    const detail = this.runs.detail(runId);
    return { ok: true, data: { run: waiting, events: detail.events, outputText: null } };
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
      if (!pending) return failure('CONFLICT');
      const run = this.runs.get(parsed.data.runId);
      if (run.status !== 'awaiting_approval') return failure('CONFLICT');
      // The approval must belong to this Run's ordered queue. Any approval in the
      // queue can be resumed; Run.approvalId only names the first one.
      const index = pending.calls.findIndex((call) => call.approvalId === parsed.data.approvalId);
      if (index < 0) return failure('CONFLICT');
      if (!this.tools) return failure('INTERNAL_ERROR');
      const agent = this.agents.find(run.agentId);
      // The Run is bound to the agent version captured at creation; a changed
      // definition/policy/tool set must be started as a new Run, not resumed.
      if (!agent || agent.version !== run.agentVersion
        || pending.calls.some((call) => !agent.toolIds.includes(call.toolId))) {
        return failure('FORBIDDEN');
      }
      if (pending.kind === 'tool') {
        return await this.resumeStandaloneTool(run.id, pending, parsed.data.approvalId, owner, agent.id);
      }
      // Serialize resumes for one Run. Two concurrent approvals could otherwise
      // load the same queue and last-writer-wins the other call's durable result.
      if (this.#active.has(run.id)) return failure('CONFLICT');
      const controller = new AbortController();
      this.#active.set(run.id, controller);
      try {
        const calls = pending.calls.map((call) => ({ ...call }));
        const approved = calls[index]!;
        // A durable result means this approved effect already happened, including
        // in a previous Main process. Never invoke the tool a second time.
        if (approved.result === undefined) {
          const tool = await this.tools.execute({ toolId: approved.toolId,
            input: approved.toolInput, requestId: approved.requestId,
            approvalId: parsed.data.approvalId, runId: run.id }, owner, agent.id);
          if (tool.status === 'awaiting_approval') {
            // The grant was not actually approved; leave the queue resumable.
            const detail = this.runs.detail(run.id);
            return { ok: true, data: { run: detail.run, events: detail.events, outputText: null } };
          }
          if (tool.status !== 'succeeded') {
            return this.failed(run.id, tool.reason ?? 'TOOL_FAILED',
              pending.turnCount, pending.toolCallCount + 1);
          }
          approved.result = boundedResultText(tool.data);
          this.runs.appendEvent(run.id, 'tool_completed', 'completed');
          if (!this.savePending(this.updatedTurn(pending, calls))) {
            // The effect is journaled, but the encrypted queue could not record
            // it. Fail closed with an explicit reconciliation requirement.
            return this.failed(run.id, 'PENDING_RECONCILIATION_REQUIRED',
              pending.turnCount, pending.toolCallCount);
          }
        }
        // Other approval-required calls keep the entire turn pending: the
        // already-executable zero-permission calls must not run yet.
        if (calls.some((call) => call.approvalId !== null && call.result === undefined)) {
          const detail = this.runs.detail(run.id);
          return { ok: true, data: { run: detail.run, events: detail.events, outputText: null } };
        }
        // Every approval is complete. Run the remaining zero-permission calls in
        // the model's original order and keep their bounded results.
        let executed = 0;
        for (const call of calls) {
          if (call.approvalId !== null || call.result !== undefined) continue;
          const tool = await this.tools.execute({ toolId: call.toolId, input: call.toolInput,
            requestId: call.requestId, runId: run.id }, owner, agent.id);
          if (tool.status === 'awaiting_approval') {
            // The catalog classified this as non-approval; an approval here is a
            // fail-closed mismatch, not a second queue.
            return this.failed(run.id, 'UNEXPECTED_APPROVAL',
              pending.turnCount, pending.toolCallCount + executed);
          }
          if (tool.status !== 'succeeded') {
            return this.failed(run.id, tool.reason ?? 'TOOL_FAILED',
              pending.turnCount, pending.toolCallCount + executed + 1);
          }
          call.result = boundedResultText(tool.data);
          executed += 1;
          this.runs.appendEvent(run.id, 'tool_completed', 'completed');
        }
        if (executed > 0 && !this.savePending(this.updatedTurn(pending, calls))) {
          return this.failed(run.id, 'PENDING_RECONCILIATION_REQUIRED',
            pending.turnCount, pending.toolCallCount);
        }
        const toolCallCount = pending.toolCallCount + calls.length;
        const results = calls.map((call) =>
          `\nTool result (${call.toolId}): ${call.result ?? 'null'}`).join('');
        const next = `${pending.prompt}${pending.protocol}${results}`;
        const prompt = next.length <= PROMPT_LIMIT ? next : next.slice(0, PROMPT_LIMIT);
        this.runs.updateProgress(run.id, pending.turnCount, toolCallCount);
        this.runs.resolveApproval(run.id, true, 'tool-approved');
        // The queue is consumed; a later model turn may persist a fresh one.
        this.clearPending(run.id);
        return await this.modelTurns(run.id, agent, pending.prompt,
          pending.protocol, prompt, pending.turnCount, toolCallCount, owner, controller,
          pending.toolChoice);
      } finally {
        this.#active.delete(run.id);
      }
    } catch (error) {
      return runtimeFailure(error);
    }
  }

  private async resumeStandaloneTool(runId: string, pending: PendingTurn,
    approvalId: string, owner: object | undefined, agentId: string): Promise<Result<RunRuntimeResult>> {
    const call = pending.calls[0];
    if (pending.calls.length !== 1 || !call || call.approvalId !== approvalId) {
      return failure('CONFLICT');
    }
    if (!this.tools) return failure('INTERNAL_ERROR');
    if (this.#active.has(runId)) return failure('CONFLICT');
    const controller = new AbortController();
    this.#active.set(runId, controller);
    try {
      const result = await this.tools.execute({ toolId: call.toolId, input: call.toolInput,
        requestId: call.requestId, approvalId, runId }, owner, agentId);
      if (result.status === 'awaiting_approval') {
        const detail = this.runs.detail(runId);
        return { ok: true, data: { run: detail.run, events: detail.events, outputText: null } };
      }
      if (result.status !== 'succeeded') {
        return this.failed(runId, result.reason ?? 'TOOL_FAILED', 0, 1);
      }
      this.runs.appendEvent(runId, 'tool_completed', 'completed');
      this.runs.resolveApproval(runId, true, 'tool-approved');
      this.runs.updateProgress(runId, 0, 1);
      const finished = this.runs.finish(runId, {
        status: 'succeeded', stopReason: 'completed', toolCallCount: 1,
      });
      this.clearPending(runId);
      const detail = this.runs.detail(runId);
      const text = result.data === undefined ? null : JSON.stringify(result.data).slice(0, 16384);
      return { ok: true, data: { run: finished, events: detail.events, outputText: text } };
    } finally {
      this.#active.delete(runId);
    }
  }

  private updatedTurn(pending: PendingTurn, calls: PendingCall[]): PendingTurn {
    return { ...pending, calls, updatedAt: new Date().toISOString() };
  }

  /**
   * Bounded discovery for the renderer: map an approval id to its waiting Run
   * and list the queue's approval references. Tool input never leaves the
   * encrypted pending payload; stale/non-awaiting queues are not linked.
   */
  findApprovalRun(input: unknown): Result<ApprovalRunResult> {
    const parsed = approvalRunRequestSchema.safeParse(input);
    if (!parsed.success) return failure('VALIDATION_ERROR');
    try {
      const turns = this.pending.list?.(PENDING_DISCOVERY_LIMIT) ?? [];
      for (const turn of turns) {
        if (!turn.calls.some((call) => call.approvalId === parsed.data.approvalId)) continue;
        let awaiting = false;
        try { awaiting = this.runs.get(turn.runId).status === 'awaiting_approval'; }
        catch { continue; }
        if (!awaiting) continue;
        return { ok: true, data: approvalRunResultSchema.parse({
          runId: turn.runId,
          approvals: turn.calls.flatMap((call) => call.approvalId === null ? [] : [{
            approvalId: call.approvalId,
            requestId: call.requestId,
            toolId: call.toolId,
            completed: call.result !== undefined,
          }]),
        }) };
      }
      return failure('NOT_FOUND');
    } catch (error) {
      return failure(error instanceof PendingTurnError && error.code === 'VALIDATION_ERROR'
        ? 'VALIDATION_ERROR' : 'DATABASE_ERROR');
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
        requestId: run.id, approvalId: parsed.data.approvalId, runId: run.id,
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
          requestId: run.id, runId: run.id }, owner, agent.id);
        if (result.status === 'awaiting_approval') {
          if (!result.approvalId) return this.failed(run.id, 'APPROVAL_UNAVAILABLE', 0, 0);
          const waiting = this.runs.awaitApproval(run.id, result.approvalId, run.id);
          const saved = this.savePending({
            runId: run.id, kind: 'tool', prompt: 'Standalone tool invocation', protocol: '',
            calls: [{ requestId: run.id, toolId: request.toolId, toolInput: request.input,
              approvalId: result.approvalId }],
            turnCount: 0, toolCallCount: 0, updatedAt: new Date().toISOString(),
          });
          if (!saved) return this.failed(run.id, 'PENDING_PERSISTENCE_FAILED', 0, 0);
          const detail = this.runs.detail(run.id);
          return { ok: true, data: { run: waiting, events: detail.events, outputText: null } };
        }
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

