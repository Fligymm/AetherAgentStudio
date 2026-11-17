import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ConfigurationRepository } from '../src/electron/main/database/configuration-repository';
import { RunError, RunRepository } from '../src/electron/main/database/run-repository';

let directory: string;
let manager: DatabaseManager;
let repository: RunRepository;
let agentId: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-run-repository-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  repository = new RunRepository(manager);
  const now = new Date().toISOString();
  const modelId = randomUUID();
  new ConfigurationRepository(manager).createModel({
    id: modelId, version: 1, name: 'Model', providerType: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1', modelName: 'model',
    capabilities: { streaming: false, toolCalling: false },
    credentialRef: `credential:${modelId}`, createdAt: now, updatedAt: now,
  });
  agentId = randomUUID();
  manager.getConnection().prepare(`INSERT INTO agent_definitions
    (id, version, model_config_id, definition_json) VALUES (?, 1, ?, '{}')`)
    .run(agentId, modelId);
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

describe('RunRepository', () => {
  it('creates, starts, records events and finishes a run', () => {
    const created = repository.create(agentId);
    expect(created).toMatchObject({ status: 'queued', agentId, agentVersion: 1,
      turnCount: 0, toolCallCount: 0, stopReason: null, startedAt: null, finishedAt: null });
    expect(repository.detail(created.id).events).toEqual([
      expect.objectContaining({ sequence: 0, type: 'run_created' }),
    ]);
    const running = repository.start(created.id);
    expect(running.status).toBe('running');
    expect(running.startedAt).not.toBeNull();
    repository.appendEvent(created.id, 'model_requested', 'model');
    repository.updateProgress(created.id, 1, 0);
    const finished = repository.finish(created.id, {
      status: 'succeeded', stopReason: 'completed', turnCount: 1,
    });
    expect(finished).toMatchObject({ status: 'succeeded', stopReason: 'completed',
      turnCount: 1, finishedAt: expect.any(String) });
    const detail = repository.detail(created.id);
    expect(detail.events.map((event) => event.type)).toEqual([
      'run_created', 'run_started', 'model_requested', 'run_finished',
    ]);
    expect(detail.events.at(-1)?.summary).toBe('completed');
  });

  it('supports approval transitions and rejects invalid/terminal transitions', () => {
    const run = repository.create(agentId);
    repository.start(run.id);
    expect(repository.awaitApproval(run.id).status).toBe('awaiting_approval');
    expect(repository.resolveApproval(run.id, true).status).toBe('running');
    const finished = repository.finish(run.id, { status: 'succeeded', stopReason: 'completed' });
    expect(finished.status).toBe('succeeded');
    expect(() => repository.start(run.id)).toThrow(RunError);
    expect(() => repository.appendEvent(run.id, 'model_requested')).toThrow(RunError);
    expect(() => repository.finish(run.id, { status: 'failed', stopReason: 'failed' }))
      .toThrow(RunError);

    const denied = repository.create(agentId);
    repository.start(denied.id);
    repository.awaitApproval(denied.id);
    expect(repository.resolveApproval(denied.id, false)).toMatchObject({
      status: 'failed', stopReason: 'approval_denied',
    });
    expect(repository.detail(denied.id).events.map((event) => event.type))
      .toEqual(['run_created', 'run_started', 'approval_requested',
        'approval_resolved', 'run_failed']);
  });

  it('cancels every active run for an agent and preserves terminal runs', () => {
    const queued = repository.create(agentId);
    const running = repository.create(agentId);
    repository.start(running.id);
    const awaiting = repository.create(agentId);
    repository.start(awaiting.id);
    repository.awaitApproval(awaiting.id);
    const finished = repository.create(agentId);
    repository.start(finished.id);
    repository.finish(finished.id, { status: 'succeeded', stopReason: 'completed' });
    const cancelled = repository.cancelActiveForAgent(agentId);
    expect([...cancelled].sort()).toEqual([queued.id, running.id, awaiting.id].sort());
    for (const id of [queued.id, running.id, awaiting.id]) {
      expect(repository.get(id)).toMatchObject({ status: 'cancelled',
        stopReason: 'cancelled', finishedAt: expect.any(String) });
      expect(repository.detail(id).events.at(-1)?.type).toBe('run_cancelled');
    }
    expect(repository.get(finished.id).status).toBe('succeeded');
    expect(repository.cancelActiveForAgent(agentId)).toEqual([]);
    expect(() => repository.cancelActiveForAgent('not-a-uuid')).toThrow(RunError);
  });

  it('rejects unknown agents and invalid finish input', () => {
    expect(() => repository.create(randomUUID())).toThrow(RunError);
    const run = repository.create(agentId);
    expect(() => repository.finish(run.id, { status: 'succeeded', stopReason: 'completed',
      turnCount: 101 })).toThrow(RunError);
  });

  it('lists newest runs with filters and a stable cursor', async () => {
    const first = repository.create(agentId);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = repository.create(agentId);
    await new Promise((resolve) => setTimeout(resolve, 2));
    const third = repository.create(agentId);
    const page = repository.list({ limit: 2 });
    expect(page.items.map((run) => run.id)).toEqual([third.id, second.id]);
    expect(page.next).toEqual({ createdAt: second.createdAt, id: second.id });
    const next = repository.list({ limit: 2, beforeCreatedAt: page.next!.createdAt,
      beforeId: page.next!.id });
    expect(next.items.map((run) => run.id)).toEqual([first.id]);
    expect(next.next).toBeNull();
    expect(repository.list({ limit: 2, status: 'queued' }).items).toHaveLength(2);
    expect(repository.list({ limit: 2, agentId: randomUUID() }).items).toEqual([]);
  });
});