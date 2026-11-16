import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ConfigurationRepository } from '../src/electron/main/database/configuration-repository';
import { RunRepository } from '../src/electron/main/database/run-repository';
import { AgentRuntimeService } from '../src/electron/main/services/agent-runtime-service';
import type { AgentDefinition } from '../src/shared/agent-definition';

let directory: string;
let manager: DatabaseManager;
let runs: RunRepository;
let agent: AgentDefinition;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-agent-runtime-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  runs = new RunRepository(manager);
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
    modelConfigId: modelId, toolIds: [], policyId: randomUUID(),
    executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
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
    { invoke } as never);
}

describe('AgentRuntimeService', () => {
  it('runs one model turn and persists Run/Events without raw text', async () => {
    const invoke = vi.fn().mockResolvedValue(success('hello'));
    const result = await runtime(invoke).run({ agentId: agent.id, prompt: 'Say hello' });
    expect(result).toMatchObject({ ok: true, data: { outputText: 'hello',
      run: { status: 'succeeded', stopReason: 'completed', turnCount: 1 } } });
    if (!result.ok) throw new Error('expected success');
    expect(invoke).toHaveBeenCalledWith({ modelConfigId: agent.modelConfigId,
      prompt: 'Be concise.\n\nUser: Say hello' }, expect.any(AbortSignal));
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

  it('rejects unknown agents and oversized system prompts', async () => {
    const service = runtime(vi.fn());
    expect(await service.run({ agentId: randomUUID(), prompt: 'hi' }))
      .toEqual({ ok: false, error: { code: 'NOT_FOUND', message: expect.any(String) } });
    const long = { ...agent, systemPrompt: 'x'.repeat(5000) };
    const longRuntime = new AgentRuntimeService(runs, { find: () => long }, { invoke: vi.fn() });
    expect(await longRuntime.run({ agentId: long.id, prompt: 'hi' }))
      .toEqual({ ok: false, error: { code: 'VALIDATION_ERROR', message: expect.any(String) } });
  });
});