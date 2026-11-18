import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ConfigurationRepository } from '../src/electron/main/database/configuration-repository';
import { RunRepository } from '../src/electron/main/database/run-repository';
import { PendingTurnRepository } from '../src/electron/main/database/pending-turn-repository';
import { AgentRuntimeService } from '../src/electron/main/services/agent-runtime-service';
import type { AgentDefinition } from '../src/shared/agent-definition';
import type { PendingTurnCipher } from '../src/electron/main/database/electron-pending-turn-cipher';
const cipher: PendingTurnCipher = {
  version: 'test-v1',
  encrypt: (value) => Buffer.from(`test:${value}`).toString('base64'),
  decrypt: (value) => Buffer.from(value, 'base64').toString('utf8').replace(/^test:/u, ''),
};

let directory: string;
let manager: DatabaseManager;
let runs: RunRepository;
let pending: PendingTurnRepository;
let agent: AgentDefinition;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-agent-runtime-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  runs = new RunRepository(manager);
  pending = new PendingTurnRepository(manager, cipher);
  const now = new Date().toISOString();
  const modelId = randomUUID();
  new ConfigurationRepository(manager).createModel({
    id: modelId, version: 1, name: 'Model', providerType: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1', modelName: 'model',
    capabilities: { streaming: false, toolCalling: false },
    createdAt: now, updatedAt: now,
  });
  const id = randomUUID();
  manager.getConnection().prepare(`INSERT INTO agent_definitions
    (id, version, model_config_id, definition_json) VALUES (?, 1, ?, '{}')`).run(id, modelId);
  agent = {
    id, version: 1, name: 'Agent', description: '', systemPrompt: 'Be concise.',
    modelConfigId: modelId, toolIds: ['echo'], policyId: randomUUID(),
    executionConfig: { maxIterations: 4, timeoutMs: 1000, maxToolCalls: 2 },
    memoryConfig: { mode: 'none' }, createdAt: now, updatedAt: now,
  };
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function success(text = 'result'): { ok: true; data: {
  providerType: 'openai-compatible'; modelName: string; text: string;
  truncated: boolean; latencyMs: number; completedAt: string;
} } {
  return { ok: true, data: { providerType: 'openai-compatible', modelName: 'model', text,
    truncated: false, latencyMs: 1, completedAt: new Date().toISOString() } };
}

function runtime(invoke: ReturnType<typeof vi.fn>) {
  return new AgentRuntimeService(runs, { find: (id) => id === agent.id ? agent : undefined },
    { invoke } as never, pending);
}

function nativeResponse(calls: { id: string; name: string; arguments: string }[]) {
  return { ok: true, data: { providerType: 'openai-compatible' as const, modelName: 'model',
    text: '', truncated: false, latencyMs: 1, completedAt: new Date().toISOString(),
    toolCalls: calls } };
}

function nativeCall(id: string, name: string, input: unknown) {
  return { id, name, arguments: JSON.stringify(input) };
}

/** Agent with one zero-permission tool and two approval-required tools. */
function queuedAgent(): AgentDefinition {
  return {
    ...agent, toolIds: ['gated', 'echo', 'gated.two'],
    executionConfig: { ...agent.executionConfig, maxIterations: 4, maxToolCalls: 8 },
  };
}

function queuedCatalog() {
  return {
    requiresApproval: (toolId: string) => toolId.startsWith('gated'),
    definitions: () => [],
  };
}

type ToolRequest = { toolId: string; input: { value: string }; requestId: string;
  approvalId?: string };

/**
 * Native turn with three calls in the model's order: approval, zero-permission,
 * approval. Approval creation is the only effect during the first Run.
 */
function approvalFixture() {
  agent = queuedAgent();
  const approvalA = randomUUID();
  const approvalB = randomUUID();
  const model = vi.fn()
    .mockResolvedValueOnce(nativeResponse([
      nativeCall('c1', 'gated', { value: 'A' }),
      nativeCall('c2', 'echo', { value: 'N' }),
      nativeCall('c3', 'gated.two', { value: 'B' }),
    ]))
    .mockResolvedValueOnce(success('all done'));
  const tool = vi.fn().mockImplementation(async (request: ToolRequest) => {
    if (request.approvalId === undefined && request.toolId.startsWith('gated')) {
      return { status: 'awaiting_approval', requestId: request.requestId,
        reason: 'APPROVAL_REQUIRED',
        approvalId: request.toolId === 'gated' ? approvalA : approvalB };
    }
    return { status: 'succeeded', requestId: request.requestId,
      data: { tool: request.toolId, value: request.input.value,
        approved: request.approvalId !== undefined } };
  });
  const service = new AgentRuntimeService(runs, { find: () => agent },
    { invoke: model } as never, pending, { execute: tool } as never,
    queuedCatalog() as never);
  return { service, model, tool, approvalA, approvalB };
}

describe('AgentRuntimeService', () => {
  it('runs one model turn and persists Run/Events without raw text', async () => {
    const invoke = vi.fn().mockResolvedValue(success('hello'));
    const result = await runtime(invoke).run({ agentId: agent.id, prompt: 'Say hello' });
    expect(result).toMatchObject({ ok: true, data: { outputText: 'hello',
      run: { status: 'succeeded', stopReason: 'completed', turnCount: 1 } } });
    if (!result.ok) throw new Error('expected success');
    expect(invoke).toHaveBeenCalledWith({ modelConfigId: agent.modelConfigId,
      prompt: expect.stringContaining('Be concise.\n\nUser: Say hello') }, expect.any(AbortSignal));
    expect(result.data.events.map((event) => event.type)).toEqual([
      'run_created', 'run_started', 'model_requested', 'model_completed', 'run_finished',
    ]);
    expect(runs.detail(result.data.run.id).run.status).toBe('succeeded');
    const summaries = runs.detail(result.data.run.id).events.map((event) => event.summary);
    expect(summaries).not.toContain('Say hello');
    expect(summaries).not.toContain('hello');
  });

  it('forwards an explicit toolChoice to the model invoker', async () => {
    const invoke = vi.fn().mockResolvedValue(success('ok'));
    const result = await runtime(invoke).run({ agentId: agent.id, prompt: 'hi',
      toolChoice: 'none' });
    expect(result).toMatchObject({ ok: true, data: { outputText: 'ok' } });
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ toolChoice: 'none' }),
      expect.any(AbortSignal));
  });

  it('finishes failed when the model invocation fails', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: false,
      error: { code: 'PROVIDER_UNAVAILABLE', message: 'unavailable' } });
    const result = await runtime(invoke).run({ agentId: agent.id, prompt: 'hi' });
    expect(result).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'failed', stopReason: 'failed', errorCode: 'PROVIDER_UNAVAILABLE' } } });
  });

  it('cancels an in-flight run and keeps a terminal cancelled run', async () => {
    const invoke = vi.fn().mockImplementation(async (_input: unknown, signal: AbortSignal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, error: { code: 'PROVIDER_CANCELLED', message: 'cancelled' } };
    });
    const service = runtime(invoke);
    const pending = service.run({ agentId: agent.id, prompt: 'slow' });
    await vi.waitFor(() => expect(service.active()).toHaveLength(1));
    const [runId] = service.active();
    expect(service.cancel(runId)).toBe(true);
    const result = await pending;
    expect(result).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'cancelled', stopReason: 'cancelled' } } });
    expect(service.active()).toEqual([]);
  });

  it('binds a tool approval to the Run and resumes after approval', async () => {
    const approvalId = randomUUID();
    const toolInvoker = vi.fn()
      .mockResolvedValueOnce({ status: 'awaiting_approval', requestId: 'pending',
        reason: 'APPROVAL_REQUIRED', approvalId })
      .mockResolvedValueOnce({ status: 'succeeded', requestId: 'approved',
        data: { echoed: 'ok' } });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: vi.fn() } as never, pending, { execute: toolInvoker } as never);
    const first = await service.invokeTool({ agentId: agent.id, toolId: 'echo',
      input: { value: 'ok' } });
    expect(first).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'awaiting_approval', approvalId } } });
    if (!first.ok) throw new Error('expected waiting');
    const waiting = first.data.run;
    expect(waiting.toolRequestId).toBe(waiting.id);
    expect(first.data.events.map((event) => event.type)).toEqual([
      'run_created', 'run_started', 'tool_requested', 'approval_requested',
    ]);
    const resumed = await service.resumeTool({ runId: waiting.id, toolId: 'echo',
      input: { value: 'ok' }, approvalId });
    expect(resumed).toMatchObject({ ok: true, data: { outputText: '{"echoed":"ok"}',
      run: { status: 'succeeded', stopReason: 'completed', toolCallCount: 1 } } });
    expect(toolInvoker).toHaveBeenLastCalledWith(expect.objectContaining({
      toolId: 'echo', requestId: waiting.id, approvalId,
    }), undefined);
  });

  it('runs a structured model tool call and then a final answer', async () => {
    const model = vi.fn()
      .mockResolvedValueOnce(success(JSON.stringify({ type: 'tool', toolId: 'echo',
        input: { value: 'x' } })))
      .mockResolvedValueOnce(success(JSON.stringify({ type: 'final', text: 'done' })));
    const tool = vi.fn().mockResolvedValue({ status: 'succeeded', requestId: 'x',
      data: { echoed: 'x' } });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, pending, { execute: tool } as never);
    const result = await service.run({ agentId: agent.id, prompt: 'go' });
    expect(result).toMatchObject({ ok: true, data: { outputText: 'done',
      run: { status: 'succeeded', turnCount: 2, toolCallCount: 1 } } });
    expect(tool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: 'echo', input: { value: 'x' }, requestId: expect.any(String) }),
    undefined, agent.id);
    if (!result.ok) throw new Error('expected success');
    expect(result.data.events.map((event) => event.type)).toEqual([
      'run_created', 'run_started', 'model_requested', 'model_completed',
      'tool_requested', 'tool_completed', 'model_requested', 'model_completed', 'run_finished',
    ]);
  });

  it('uses a provider-native tool call instead of structured text', async () => {
    const model = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { providerType: 'openai-compatible',
        modelName: 'model', text: '', truncated: false, latencyMs: 1,
        completedAt: new Date().toISOString(), toolCalls: [{ id: 'call-1', name: 'echo',
          arguments: JSON.stringify({ value: 'native' }) }] } })
      .mockResolvedValueOnce(success('native done'));
    const tool = vi.fn().mockResolvedValue({ status: 'succeeded', requestId: 'x',
      data: { echoed: 'native' } });
    const catalog = { definitions: vi.fn(() => [{ name: 'echo', description: 'Echo',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } } } }]) };
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, pending, { execute: tool } as never, catalog as never);
    const result = await service.run({ agentId: agent.id, prompt: 'native' });
    expect(result).toMatchObject({ ok: true, data: { outputText: 'native done',
      run: { status: 'succeeded', toolCallCount: 1 } } });
    expect(model).toHaveBeenNthCalledWith(1, expect.objectContaining({ tools: [
      expect.objectContaining({ name: 'echo' }),
    ] }), expect.any(AbortSignal));
    expect(tool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: 'echo', input: { value: 'native' }, requestId: expect.any(String) }),
    undefined, agent.id);
  });

  it('runs multiple native tool calls and feeds all results back', async () => {
    const model = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { providerType: 'openai-compatible',
        modelName: 'model', text: '', truncated: false, latencyMs: 1,
        completedAt: new Date().toISOString(), toolCalls: [
          { id: 'call-1', name: 'echo', arguments: JSON.stringify({ value: 'one' }) },
          { id: 'call-2', name: 'echo', arguments: JSON.stringify({ value: 'two' }) },
        ] } })
      .mockResolvedValueOnce(success('both done'));
    const tool = vi.fn()
      .mockResolvedValueOnce({ status: 'succeeded', requestId: 'a', data: { echoed: 'one' } })
      .mockResolvedValueOnce({ status: 'succeeded', requestId: 'b', data: { echoed: 'two' } });
    const catalog = { requiresApproval: () => false,
      definitions: () => [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }] };
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, pending, { execute: tool } as never, catalog as never);
    const result = await service.run({ agentId: agent.id, prompt: 'multi' });
    expect(result).toMatchObject({ ok: true, data: { outputText: 'both done',
      run: { status: 'succeeded', toolCallCount: 2 } } });
    expect(tool).toHaveBeenCalledTimes(2);
    expect(model).toHaveBeenCalledTimes(2);
  });

  it('queues every call in order when a native multi-call turn needs approvals', async () => {
    const { service, tool, approvalA, approvalB } = approvalFixture();
    const result = await service.run({ agentId: agent.id, prompt: 'queue' });
    expect(result).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'awaiting_approval', approvalId: approvalA, toolCallCount: 0 } } });
    if (!result.ok) throw new Error('expected waiting');
    const queued = pending.get(result.data.run.id);
    expect(queued?.calls.map((call) => call.toolId)).toEqual(['gated', 'echo', 'gated.two']);
    expect(queued?.calls.map((call) => call.approvalId)).toEqual([approvalA, null, approvalB]);
    expect(queued?.calls.every((call) => call.result === undefined)).toBe(true);
    // Only the two approval-creation calls ran; the zero-permission call did not.
    expect(tool).toHaveBeenCalledTimes(2);
    expect(tool.mock.calls.map(([request]) => (request as ToolRequest).toolId))
      .toEqual(['gated', 'gated.two']);
    // Each queued call keeps the executor request id used to create its approval.
    expect(queued?.calls[0]?.requestId)
      .toBe((tool.mock.calls[0]![0] as ToolRequest).requestId);
    expect(queued?.calls[2]?.requestId)
      .toBe((tool.mock.calls[1]![0] as ToolRequest).requestId);

    // Bounded discovery maps an approval to the Run without exposing input.
    const linked = service.findApprovalRun({ approvalId: approvalA });
    expect(linked).toMatchObject({ ok: true, data: { runId: result.data.run.id,
      approvals: [
        expect.objectContaining({ approvalId: approvalA, toolId: 'gated', completed: false }),
        expect.objectContaining({ approvalId: approvalB, toolId: 'gated.two', completed: false }),
      ] } });
    expect(JSON.stringify(linked)).not.toContain('value');
    expect(service.findApprovalRun({ approvalId: randomUUID() }))
      .toEqual({ ok: false, error: { code: 'NOT_FOUND', message: expect.any(String) } });
  });

  it('consumes approvals one by one and runs zero-permission calls only at the end', async () => {
    const { service, tool, model, approvalA, approvalB } = approvalFixture();
    const first = await service.run({ agentId: agent.id, prompt: 'queue' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;

    const partial = await service.resumeModel({ runId, approvalId: approvalA });
    expect(partial).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'awaiting_approval' } } });
    let queued = pending.get(runId);
    expect(queued?.calls.map((call) => call.result === undefined))
      .toEqual([false, true, true]);
    // The zero-permission echo call still has not executed.
    expect(tool.mock.calls.filter(([request]) =>
      (request as ToolRequest).toolId === 'echo')).toHaveLength(0);

    const final = await service.resumeModel({ runId, approvalId: approvalB });
    expect(final).toMatchObject({ ok: true, data: { outputText: 'all done',
      run: { status: 'succeeded', turnCount: 2, toolCallCount: 3 } } });
    queued = pending.get(runId);
    expect(queued).toBeUndefined();
    // The zero-permission call executes after both approvals, in original order.
    const executed = tool.mock.calls.map(([request]) => (request as ToolRequest).toolId);
    expect(executed).toEqual(['gated', 'gated.two', 'gated', 'gated.two', 'echo']);
    const prompt = (model.mock.calls[1]![0] as { prompt: string }).prompt;
    const positions = ['"tool":"gated"', '"tool":"echo"', '"tool":"gated.two"']
      .map((needle) => prompt.indexOf(needle));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
  });

  it('keeps prompt results in original order when approvals arrive out of order', async () => {
    const { service, model, approvalA, approvalB } = approvalFixture();
    const first = await service.run({ agentId: agent.id, prompt: 'queue' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    // Approve the later call first; it must not unlock the earlier/non-approval calls.
    const later = await service.resumeModel({ runId, approvalId: approvalB });
    expect(later).toMatchObject({ ok: true, data: { run: { status: 'awaiting_approval' } } });
    expect(pending.get(runId)?.calls.map((call) => call.result === undefined))
      .toEqual([true, true, false]);
    const final = await service.resumeModel({ runId, approvalId: approvalA });
    expect(final).toMatchObject({ ok: true, data: { outputText: 'all done',
      run: { status: 'succeeded', toolCallCount: 3 } } });
    const prompt = (model.mock.calls[1]![0] as { prompt: string }).prompt;
    const positions = ['"tool":"gated"', '"tool":"echo"', '"tool":"gated.two"']
      .map((needle) => prompt.indexOf(needle));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
  });

  it('does not duplicate an approved effect when resumeModel is called twice', async () => {
    const { service, tool, approvalA, approvalB } = approvalFixture();
    const first = await service.run({ agentId: agent.id, prompt: 'queue' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    await service.resumeModel({ runId, approvalId: approvalA });
    const before = pending.get(runId);
    const duplicate = await service.resumeModel({ runId, approvalId: approvalA });
    expect(duplicate).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'awaiting_approval' } } });
    expect(pending.get(runId)).toEqual(before);
    expect(tool.mock.calls.filter(([request]) =>
      (request as ToolRequest).approvalId === approvalA)).toHaveLength(1);
    // The other approval remains resumable.
    const final = await service.resumeModel({ runId, approvalId: approvalB });
    expect(final).toMatchObject({ ok: true, data: { run: { status: 'succeeded' } } });
  });

  it('serializes concurrent resumes for the same Run', async () => {
    const { service, tool, approvalA, approvalB } = approvalFixture();
    const first = await service.run({ agentId: agent.id, prompt: 'queue' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    tool.mockImplementationOnce(async (request: ToolRequest) => {
      await gate;
      return { status: 'succeeded', requestId: request.requestId, data: { value: 'A' } };
    });
    const inFlight = service.resumeModel({ runId, approvalId: approvalA });
    await vi.waitFor(() => expect(service.active()).toContain(runId));
    expect(await service.resumeModel({ runId, approvalId: approvalB }))
      .toEqual({ ok: false, error: { code: 'CONFLICT', message: expect.any(String) } });
    release();
    expect(await inFlight).toMatchObject({ ok: true, data: { run: { status: 'awaiting_approval' } } });
  });

  it('rejects a wrong approval id and changed agent binding', async () => {
    const { service, approvalA, approvalB } = approvalFixture();
    const first = await service.run({ agentId: agent.id, prompt: 'queue' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    expect(await service.resumeModel({ runId, approvalId: randomUUID() }))
      .toEqual({ ok: false, error: { code: 'CONFLICT', message: expect.any(String) } });
    const changed = queuedAgent();
    changed.version = changed.version + 1;
    const restarted = new AgentRuntimeService(runs, { find: () => changed },
      { invoke: vi.fn() } as never, pending, { execute: vi.fn() } as never,
      queuedCatalog() as never);
    expect(await restarted.resumeModel({ runId, approvalId: approvalA }))
      .toEqual({ ok: false, error: { code: 'FORBIDDEN', message: expect.any(String) } });
    // The queue is untouched by rejected resumes.
    expect(pending.get(runId)?.calls.map((call) => call.approvalId))
      .toEqual([approvalA, null, approvalB]);
  });

  it('rejects an approval id that belongs to another Run', async () => {
    const firstFixture = approvalFixture();
    const first = await firstFixture.service.run({ agentId: agent.id, prompt: 'first' });
    if (!first.ok) throw new Error('expected waiting');
    const secondFixture = approvalFixture();
    const second = await secondFixture.service.run({ agentId: agent.id, prompt: 'second' });
    if (!second.ok) throw new Error('expected waiting');
    expect(await firstFixture.service.resumeModel({
      runId: first.data.run.id, approvalId: secondFixture.approvalA,
    })).toEqual({ ok: false, error: { code: 'CONFLICT', message: expect.any(String) } });
  });

  it('fails the Run and clears the queue when an approval cannot be consumed', async () => {
    const { service, tool, approvalA } = approvalFixture();
    const first = await service.run({ agentId: agent.id, prompt: 'queue' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    tool.mockImplementationOnce(async (request: ToolRequest) => ({
      status: 'denied', requestId: request.requestId, reason: 'APPROVAL_NOT_VALID',
    }));
    const resumed = await service.resumeModel({ runId, approvalId: approvalA });
    expect(resumed).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'failed', errorCode: 'APPROVAL_NOT_VALID' } } });
    expect(pending.get(runId)).toBeUndefined();
  });

  it('resumes a queued approval one by one after a Main/DB restart', async () => {
    const first = approvalFixture();
    const waiting = await first.service.run({ agentId: agent.id, prompt: 'queue' });
    if (!waiting.ok) throw new Error('expected waiting');
    const runId = waiting.data.run.id;
    const { approvalA, approvalB } = first;
    const queuedBeforeRestart = pending.get(runId);

    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    runs = new RunRepository(manager);
    pending = new PendingTurnRepository(manager, cipher);
    expect(pending.get(runId)?.calls.map((call) => call.approvalId))
      .toEqual([approvalA, null, approvalB]);

    const model = vi.fn().mockResolvedValueOnce(success('after restart'));
    const tool = vi.fn().mockResolvedValue({ status: 'succeeded', requestId: 'r',
      data: { ok: true } });
    const restarted = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, pending, { execute: tool } as never,
      queuedCatalog() as never);
    const partial = await restarted.resumeModel({ runId, approvalId: approvalA });
    expect(partial).toMatchObject({ ok: true, data: { run: { status: 'awaiting_approval' } } });
    expect(pending.get(runId)?.calls[0]?.result).toBeDefined();
    expect((tool.mock.calls[0]![0] as ToolRequest).requestId)
      .toBe(queuedBeforeRestart?.calls[0]?.requestId);
    const final = await restarted.resumeModel({ runId, approvalId: approvalB });
    expect(final).toMatchObject({ ok: true, data: { outputText: 'after restart',
      run: { status: 'succeeded', toolCallCount: 3 } } });
    expect(tool).toHaveBeenCalledTimes(3);
    expect(pending.get(runId)).toBeUndefined();
  });

  it('fails closed with an explicit reconciliation code when the queue update fails', async () => {
    const { model, tool, approvalA } = approvalFixture();
    let saves = 0;
    const store = {
      save: (turn: Parameters<PendingTurnRepository['save']>[0]) => {
        saves += 1;
        if (saves > 1) throw new Error('disk unavailable');
        pending.save(turn);
      },
      get: (id: string) => pending.get(id),
      delete: (id: string) => pending.delete(id),
      list: (limit: number) => pending.list(limit),
    };
    const guarded = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, store, { execute: tool } as never,
      queuedCatalog() as never);
    const first = await guarded.run({ agentId: agent.id, prompt: 'queue' });
    if (!first.ok) throw new Error('expected waiting');
    expect(saves).toBe(1);
    const resumed = await guarded.resumeModel({ runId: first.data.run.id, approvalId: approvalA });
    expect(resumed).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'failed', errorCode: 'PENDING_RECONCILIATION_REQUIRED' } } });
    expect(pending.get(first.data.run.id)).toBeUndefined();
  });

  it('continues the model loop after an approved tool', async () => {
    const approvalId = randomUUID();
    const model = vi.fn()
      .mockResolvedValueOnce(success(JSON.stringify({ type: 'tool', toolId: 'echo',
        input: { value: 'x' } })))
      .mockResolvedValueOnce(success(JSON.stringify({ type: 'final', text: 'after tool' })));
    const tool = vi.fn()
      .mockResolvedValueOnce({ status: 'awaiting_approval', requestId: 'r',
        reason: 'APPROVAL_REQUIRED', approvalId })
      .mockResolvedValueOnce({ status: 'succeeded', requestId: 'r', data: { echoed: 'x' } });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, pending, { execute: tool } as never);
    const first = await service.run({ agentId: agent.id, prompt: 'go' });
    expect(first).toMatchObject({ ok: true, data: { run: { status: 'awaiting_approval',
      approvalId } } });
    if (!first.ok) throw new Error('expected waiting');
    // The bounded pending turn is durable before the waiting Run is returned.
    expect(pending.get(first.data.run.id)).toEqual(expect.objectContaining({
      runId: first.data.run.id,
      calls: [expect.objectContaining({
        requestId: first.data.run.id, toolId: 'echo', toolInput: { value: 'x' }, approvalId,
      })],
      turnCount: 1, toolCallCount: 0,
    }));
    const resumed = await service.resumeModel({ runId: first.data.run.id, approvalId });
    expect(resumed).toMatchObject({ ok: true, data: { outputText: 'after tool',
      run: { status: 'succeeded', turnCount: 2, toolCallCount: 1 } } });
    expect(tool).toHaveBeenCalledTimes(2);
    expect(model).toHaveBeenCalledTimes(2);
    // Terminal success removes the pending turn.
    expect(pending.get(first.data.run.id)).toBeUndefined();
  });

  it('resumes a durable pending model turn after a Main/DB restart', async () => {
    const approvalId = randomUUID();
    const firstModel = vi.fn().mockResolvedValueOnce(success(JSON.stringify({
      type: 'tool', toolId: 'echo', input: { value: 'x' } })));
    const firstTool = vi.fn().mockResolvedValueOnce({ status: 'awaiting_approval',
      requestId: 'r', reason: 'APPROVAL_REQUIRED', approvalId });
    const firstRuntime = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: firstModel } as never, pending, { execute: firstTool } as never);
    const first = await firstRuntime.run({ agentId: agent.id, prompt: 'go' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    expect(pending.get(runId)).toMatchObject({
      runId, calls: [expect.objectContaining({ toolId: 'echo', approvalId })],
    });

    // Simulate a Main restart: every Main object and the DB connection is new.
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    runs = new RunRepository(manager);
    pending = new PendingTurnRepository(manager, cipher);
    expect(pending.get(runId)).toMatchObject({
      runId, calls: [expect.objectContaining({ toolId: 'echo', approvalId })],
    });

    const model = vi.fn().mockResolvedValueOnce(success(JSON.stringify({
      type: 'final', text: 'after restart' })));
    const tool = vi.fn().mockResolvedValueOnce({ status: 'succeeded', requestId: runId,
      data: { echoed: 'x' } });
    const restarted = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, pending, { execute: tool } as never);
    const resumed = await restarted.resumeModel({ runId, approvalId });
    expect(resumed).toMatchObject({ ok: true, data: { outputText: 'after restart',
      run: { status: 'succeeded', turnCount: 2, toolCallCount: 1 } } });
    expect(tool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: 'echo', input: { value: 'x' }, requestId: expect.any(String), approvalId }),
    undefined, agent.id);
    expect(pending.get(runId)).toBeUndefined();
  });

  it('rejects an approval id that does not match the durable pending turn', async () => {
    const approvalId = randomUUID();
    const tool = vi.fn().mockResolvedValueOnce({ status: 'awaiting_approval',
      requestId: 'r', reason: 'APPROVAL_REQUIRED', approvalId });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: vi.fn().mockResolvedValueOnce(success(JSON.stringify({
        type: 'tool', toolId: 'echo', input: { value: 'x' } }))) } as never,
      pending, { execute: tool } as never);
    const first = await service.run({ agentId: agent.id, prompt: 'go' });
    if (!first.ok) throw new Error('expected waiting');
    expect(await service.resumeModel({ runId: first.data.run.id, approvalId: randomUUID() }))
      .toEqual({ ok: false, error: { code: 'CONFLICT', message: expect.any(String) } });
    expect(pending.get(first.data.run.id)).toMatchObject({
      calls: [expect.objectContaining({ approvalId })],
    });
  });

  it('fails closed and does not leave a resumable Run when persistence fails', async () => {
    const approvalId = randomUUID();
    const store = {
      save: vi.fn(() => { throw new Error('disk unavailable'); }),
      get: vi.fn(() => undefined),
      delete: vi.fn(() => false),
    };
    const tool = vi.fn().mockResolvedValueOnce({ status: 'awaiting_approval',
      requestId: 'r', reason: 'APPROVAL_REQUIRED', approvalId });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: vi.fn().mockResolvedValueOnce(success(JSON.stringify({
        type: 'tool', toolId: 'echo', input: { value: 'x' } }))) } as never,
      store, { execute: tool } as never);
    const result = await service.run({ agentId: agent.id, prompt: 'go' });
    expect(result).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'failed', errorCode: 'PENDING_PERSISTENCE_FAILED' } } });
    if (!result.ok) throw new Error('expected terminal failed Run');
    expect(result.data.run.status).not.toBe('awaiting_approval');
    // No in-memory fallback: the approval can never be resumed.
    expect(await service.resumeModel({ runId: result.data.run.id, approvalId }))
      .toEqual({ ok: false, error: { code: 'CONFLICT', message: expect.any(String) } });
  });

  it('clears the durable pending turn when a resumed model turn is cancelled', async () => {
    const approvalId = randomUUID();
    const slowModel = vi.fn().mockImplementation(async (_input: unknown, signal: AbortSignal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, error: { code: 'PROVIDER_CANCELLED', message: 'cancelled' } };
    });
    const tool = vi.fn()
      .mockResolvedValueOnce({ status: 'awaiting_approval', requestId: 'r',
        reason: 'APPROVAL_REQUIRED', approvalId })
      .mockResolvedValueOnce({ status: 'succeeded', requestId: 'r', data: { echoed: 'x' } });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: vi.fn().mockResolvedValueOnce(success(JSON.stringify({
        type: 'tool', toolId: 'echo', input: { value: 'x' } }))) } as never,
      pending, { execute: tool } as never);
    const first = await service.run({ agentId: agent.id, prompt: 'go' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    // Only the model invoker is replaced for the resumed turn.
    const cancelledRuntime = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: slowModel } as never, pending, { execute: tool } as never);
    const resumed = cancelledRuntime.resumeModel({ runId, approvalId });
    await vi.waitFor(() => expect(cancelledRuntime.active()).toHaveLength(1));
    expect(cancelledRuntime.cancel(runId)).toBe(true);
    const result = await resumed;
    expect(result).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'cancelled', stopReason: 'cancelled' } } });
    expect(pending.get(runId)).toBeUndefined();
  });

  it('clears the durable pending turn when the resumed tool fails', async () => {
    const approvalId = randomUUID();
    const tool = vi.fn()
      .mockResolvedValueOnce({ status: 'awaiting_approval', requestId: 'r',
        reason: 'APPROVAL_REQUIRED', approvalId })
      .mockResolvedValueOnce({ status: 'failed', requestId: 'r', reason: 'EXECUTION_FAILED' });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: vi.fn().mockResolvedValueOnce(success(JSON.stringify({
        type: 'tool', toolId: 'echo', input: { value: 'x' } }))) } as never,
      pending, { execute: tool } as never);
    const first = await service.run({ agentId: agent.id, prompt: 'go' });
    if (!first.ok) throw new Error('expected waiting');
    const runId = first.data.run.id;
    expect(pending.get(runId)).toBeDefined();
    const resumed = await service.resumeModel({ runId, approvalId });
    expect(resumed).toMatchObject({ ok: true, data: { outputText: null,
      run: { status: 'failed', errorCode: 'EXECUTION_FAILED' } } });
    expect(pending.get(runId)).toBeUndefined();
  });

  it('resumes a standalone tool run after approval', async () => {
    const approvalId = randomUUID();
    const tool = vi.fn()
      .mockResolvedValueOnce({ status: 'awaiting_approval', requestId: 'r',
        reason: 'APPROVAL_REQUIRED', approvalId })
      .mockResolvedValueOnce({ status: 'succeeded', requestId: 'r', data: { ok: true } });
    const service = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: vi.fn() } as never, pending, { execute: tool } as never);
    const first = await service.invokeTool({ agentId: agent.id, toolId: 'echo',
      input: { value: 'x' } });
    expect(first).toMatchObject({ ok: true, data: { run: { status: 'awaiting_approval',
      approvalId } } });
    if (!first.ok) throw new Error('expected waiting');
    const resumed = await service.resumeModel({ runId: first.data.run.id, approvalId });
    expect(resumed).toMatchObject({ ok: true, data: { run: { status: 'succeeded',
      toolCallCount: 1 }, outputText: JSON.stringify({ ok: true }) } });
    expect(tool).toHaveBeenCalledTimes(2);
  });

  it('rejects unknown agents and oversized system prompts', async () => {
    const service = runtime(vi.fn());
    expect(await service.run({ agentId: randomUUID(), prompt: 'hi' }))
      .toEqual({ ok: false, error: { code: 'NOT_FOUND', message: expect.any(String) } });
    const long = { ...agent, systemPrompt: 'x'.repeat(5000) };
    const longRuntime = new AgentRuntimeService(runs, { find: () => long },
      { invoke: vi.fn() }, pending);
    expect(await longRuntime.run({ agentId: long.id, prompt: 'hi' }))
      .toEqual({ ok: false, error: { code: 'VALIDATION_ERROR', message: expect.any(String) } });
  });
});
