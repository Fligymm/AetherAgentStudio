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
    expect(tool).toHaveBeenCalledWith({ toolId: 'echo', input: { value: 'x' },
      requestId: expect.any(String) }, undefined);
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
    expect(tool).toHaveBeenCalledWith({ toolId: 'echo', input: { value: 'native' },
      requestId: expect.any(String) }, undefined);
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
      runId: first.data.run.id, toolId: 'echo', toolInput: { value: 'x' },
      turnCount: 1, toolCallCount: 0, approvalId,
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
    expect(pending.get(runId)).toMatchObject({ runId, approvalId });

    // Simulate a Main restart: every Main object and the DB connection is new.
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    runs = new RunRepository(manager);
    pending = new PendingTurnRepository(manager, cipher);
    expect(pending.get(runId)).toMatchObject({ runId, approvalId, toolId: 'echo' });

    const model = vi.fn().mockResolvedValueOnce(success(JSON.stringify({
      type: 'final', text: 'after restart' })));
    const tool = vi.fn().mockResolvedValueOnce({ status: 'succeeded', requestId: runId,
      data: { echoed: 'x' } });
    const restarted = new AgentRuntimeService(runs, { find: () => agent },
      { invoke: model } as never, pending, { execute: tool } as never);
    const resumed = await restarted.resumeModel({ runId, approvalId });
    expect(resumed).toMatchObject({ ok: true, data: { outputText: 'after restart',
      run: { status: 'succeeded', turnCount: 2, toolCallCount: 1 } } });
    expect(tool).toHaveBeenCalledWith({ toolId: 'echo', input: { value: 'x' },
      requestId: runId, approvalId }, undefined);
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
    expect(pending.get(first.data.run.id)).toMatchObject({ approvalId });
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