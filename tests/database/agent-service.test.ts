import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import { AgentRepository } from '../../src/electron/main/database/agent-repository';
import { AgentService } from '../../src/electron/main/services/agent-service';
import { ConfigurationRepository } from '../../src/electron/main/database/configuration-repository';
import { failure, type Result } from '../../src/shared/result';
import type { AgentDefinition } from '../../src/shared/agent-definition';
import {
  BUILTIN_POLICY_ID, policyReferenceExists,
} from '../../src/electron/main/tools/policy-catalog';

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.data;
}

// New external fixtures only, closed after each test and retained for inspection.
describe('Agent persistence', () => {
  let manager: DatabaseManager;
  let directory: string;
  let repository: AgentRepository;
  let service: AgentService;
  let id: string;
  let modelId: string;
  let policyId: string;
  let now: string;
  const otherManagers: DatabaseManager[] = [];
  const draft = () => ({
    name: "Agent' --", description: 'description', systemPrompt: 'Prompt\nunchanged',
    modelConfigId: modelId, policyId, toolIds: ['file.read'],
    executionConfig: { maxIterations: 5, timeoutMs: 1000, maxToolCalls: 2 },
    memoryConfig: { mode: 'none' as const },
  });
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-agent-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
    id = randomUUID();
    modelId = randomUUID();
    policyId = randomUUID();
    now = '2026-11-12T01:00:00.000Z';
    new ConfigurationRepository(manager).createModel({
      id: modelId, version: 1, name: 'Model', providerType: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1', modelName: 'model',
      capabilities: { streaming: true, toolCalling: false },
      credentialRef: `credential:${modelId}`, createdAt: now, updatedAt: now,
    });
    repository = new AgentRepository(manager, (key) => key === policyId);
    service = new AgentService(repository, { id: () => id, now: () => now });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const other of otherManagers.splice(0)) other.close();
    manager.close();
  });

  it('creates and updates definitions with immutable historical snapshots', () => {
    const first = unwrap(service.create(draft()));
    expect(first).toEqual({ ...draft(), id, version: 1, createdAt: now, updatedAt: now });
    now = '2026-11-12T02:00:00.000Z';
    const second = unwrap(service.update({
      id, expectedVersion: 1, draft: { ...draft(), name: 'Renamed' },
    }));
    expect(second).toMatchObject({ name: 'Renamed', version: 2, createdAt: first.createdAt });
    expect(unwrap(service.get(id))).toEqual(second);
    expect(unwrap(service.getVersion(id, 1))).toEqual({ agentId: id, version: 1, definition: first });
    expect(unwrap(service.getVersion(id, 2)).definition).toEqual(second);
    expect(JSON.stringify(second)).not.toContain('credential');
    expect(manager.getConnection().prepare('SELECT count(*) AS count FROM agent_versions').get())
      .toEqual({ count: 2 });
  });

  it('copies configuration into an independent identity and first history version', async () => {
    const first = unwrap(service.create(draft()));
    unwrap(service.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'Source V2' } }));
    const sourceId = id;
    id = randomUUID();
    now = '2026-11-12T03:00:00.000Z';
    const copied = unwrap(service.copy({ sourceId, expectedVersion: 2, name: ' Copy ' }));
    expect(copied).toEqual({
      ...first, id, name: 'Copy', version: 1, createdAt: now, updatedAt: now,
    });
    expect(unwrap(service.getVersion(id, 1)).definition).toEqual(copied);
    expect(service.getVersion(id, 2)).toEqual(failure('NOT_FOUND'));
    unwrap(service.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'Copy edit' } }));
    expect(unwrap(service.get(sourceId)).name).toBe('Source V2');
    expect(unwrap(service.getVersion(sourceId, 1)).definition).toEqual(first);
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const reopened = new AgentService(new AgentRepository(manager));
    expect(unwrap(reopened.getVersion(id, 1)).definition).toEqual(copied);
  });

  it('validates copy requests, stale sources and generated ID collisions', () => {
    unwrap(service.create(draft()));
    const sourceId = id;
    for (const input of [{}, { sourceId, expectedVersion: 1, name: '' },
      { sourceId, expectedVersion: 1, name: 'x'.repeat(101) },
      { sourceId, expectedVersion: 0, name: 'Copy' },
      { sourceId: 'bad', expectedVersion: 1, name: 'Copy' },
      { sourceId, expectedVersion: 1, name: 'Copy', permissions: ['all'] }]) {
      expect(service.copy(input)).toEqual(failure('VALIDATION_ERROR'));
      expect(() => repository.copy(input as never, randomUUID(), now)).toThrow('VALIDATION_ERROR');
    }
    expect(service.copy({ sourceId, expectedVersion: 1, name: 'Copy' }))
      .toEqual(failure('CONFLICT'));
    id = randomUUID();
    expect(service.copy({ sourceId, expectedVersion: 2, name: 'Copy' }))
      .toEqual(failure('CONFLICT'));
    expect(service.copy({ sourceId: randomUUID(), expectedVersion: 1, name: 'Copy' }))
      .toEqual(failure('NOT_FOUND'));
    expect(service.get(id)).toEqual(failure('NOT_FOUND'));
  });

  it('revalidates copy policy references and rolls back failed initial snapshots', () => {
    const source = unwrap(service.create(draft()));
    id = randomUUID();
    const request = { sourceId: source.id, expectedVersion: 1, name: 'Copy' };
    expect(new AgentService(new AgentRepository(manager)).copy(request))
      .toEqual(failure('VALIDATION_ERROR'));
    manager.getConnection().exec(`CREATE TRIGGER reject_copy BEFORE INSERT ON agent_versions
      BEGIN SELECT RAISE(ABORT, 'PRIVATE COPY ERROR'); END`);
    expect(service.copy(request)).toEqual(failure('DATABASE_ERROR'));
    expect(service.get(id)).toEqual(failure('NOT_FOUND'));
    expect(unwrap(service.get(source.id))).toEqual(source);
    expect(manager.getConnection().prepare('SELECT count(*) AS count FROM agent_versions').get())
      .toEqual({ count: 1 });
  });

  it('rejects invalid copy metadata, backward clocks, corrupt history and read-only storage', () => {
    const source = unwrap(service.create(draft()));
    id = randomUUID();
    const request = { sourceId: source.id, expectedVersion: 1, name: 'Copy' };
    now = '2026-11-11T00:00:00.000Z';
    expect(service.copy(request)).toEqual(failure('CONFLICT'));
    now = 'PRIVATE CLOCK';
    expect(service.copy(request)).toEqual(failure('INTERNAL_ERROR'));
    expect(() => repository.copy(request, id, now)).toThrow('VALIDATION_ERROR');
    now = source.updatedAt;
    expect(() => repository.copy(request, 'bad', now)).toThrow('VALIDATION_ERROR');
    manager.getConnection().exec('PRAGMA query_only = ON');
    expect(service.copy(request)).toEqual(failure('DATABASE_ERROR'));
    manager.getConnection().exec('PRAGMA query_only = OFF');
    manager.getConnection().prepare('DELETE FROM agent_versions WHERE agent_id = ?').run(source.id);
    expect(service.copy(request)).toEqual(failure('DATABASE_ERROR'));
    expect(service.get(id)).toEqual(failure('NOT_FOUND'));
    manager.close();
    expect(service.copy(request)).toEqual(failure('DATABASE_ERROR'));
  });

  it('rejects a copy if a competing connection updates the source before the transaction', async () => {
    const source = unwrap(service.create(draft()));
    id = randomUUID();
    const other = new DatabaseManager(directory);
    otherManagers.push(other);
    await other.initialize();
    const competitor = new AgentService(new AgentRepository(other, (key) => key === policyId));
    const original = repository.copy.bind(repository);
    vi.spyOn(repository, 'copy').mockImplementationOnce((request, key, time) => {
      unwrap(competitor.update({
        id: source.id, expectedVersion: 1, draft: { ...draft(), name: 'Changed' },
      }));
      return original(request, key, time);
    });
    expect(service.copy({ sourceId: source.id, expectedVersion: 1, name: 'Copy' }))
      .toEqual(failure('CONFLICT'));
    expect(service.get(id)).toEqual(failure('NOT_FOUND'));
  });

  it('searches literal names and descriptions with bounded ID pagination, not prompts', () => {
    const ids = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
    ];
    for (const [index, key] of ids.entries()) {
      id = key;
      unwrap(service.create({
        ...draft(), name: index === 0 ? 'Alpha %_' : 'Other',
        description: index === 1 ? 'ALPHA description' : '',
        systemPrompt: 'Alpha prompt',
      }));
    }
    const first = unwrap(service.list({ limit: 1, query: ' alpha ' }));
    expect(first.items.map((item) => item.id)).toEqual([ids[0]]);
    expect(first.nextAfterId).toBe(ids[0]);
    const last = unwrap(service.list({ limit: 1, query: 'alpha', afterId: first.nextAfterId }));
    expect(last.items.map((item) => item.id)).toEqual([ids[1]]);
    expect(last).not.toHaveProperty('nextAfterId');
    expect(unwrap(service.list({ limit: 20, query: '%_' })).items.map((item) => item.id))
      .toEqual([ids[0]]);
    expect(unwrap(service.list({ limit: 20, query: "' OR 1=1 --" }))).toEqual({ items: [] });
    expect(unwrap(service.list({ limit: 20, query: 'prompt' }))).toEqual({ items: [] });
  });

  it('rejects invalid search text at both layers and fails closed on matching corrupt data', () => {
    unwrap(service.create(draft()));
    for (const query of ['', '  ', 'x'.repeat(101), 'a\u0000b', 1]) {
      expect(service.list({ limit: 1, query })).toEqual(failure('VALIDATION_ERROR'));
      expect(() => repository.list({ limit: 1, query } as never)).toThrow('VALIDATION_ERROR');
    }
    manager.getConnection().prepare(`UPDATE agent_definitions SET definition_json =
      json_set(definition_json, '$.version', 2) WHERE id = ?`).run(id);
    expect(service.list({ limit: 1, query: 'Agent' })).toEqual(failure('DATABASE_ERROR'));
    manager.close();
    expect(service.list({ limit: 1, query: 'Agent' })).toEqual(failure('DATABASE_ERROR'));
  });

  it('uses the code-owned policy catalog only after explicit trusted Main injection', async () => {
    const recognized = new AgentService(new AgentRepository(manager, policyReferenceExists),
      { id: () => id, now: () => now });
    const input = { ...draft(), policyId: BUILTIN_POLICY_ID };
    expect(new AgentService(new AgentRepository(manager)).create(input))
      .toEqual(failure('VALIDATION_ERROR'));
    expect(recognized.create({ ...input, policyId: randomUUID() }))
      .toEqual(failure('VALIDATION_ERROR'));
    const first = unwrap(recognized.create(input));
    expect(first.policyId).toBe(BUILTIN_POLICY_ID);
    const updated = unwrap(recognized.update({
      id, expectedVersion: 1, draft: { ...input, name: 'With catalog' },
    }));
    expect(updated).toMatchObject({ policyId: BUILTIN_POLICY_ID, version: 2 });
    expect(unwrap(recognized.getVersion(id, 1)).definition).toEqual(first);
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const reopened = new AgentService(new AgentRepository(manager, policyReferenceExists));
    expect(unwrap(reopened.get(id))).toEqual(updated);
    expect(reopened.update({ id, expectedVersion: 2, draft: { ...input, policyId: randomUUID() } }))
      .toEqual(failure('VALIDATION_ERROR'));
    expect(unwrap(reopened.get(id))).toEqual(updated);
  });

  it('validates bounded list requests in both Service and Repository', () => {
    expect(unwrap(service.list({ limit: 20 }))).toEqual({ items: [] });
    for (const input of [{}, undefined, { limit: 0 }, { limit: 21 }, { limit: 1.5 },
      { limit: '1' }, { limit: 1, afterId: "' OR 1=1 --" }, { limit: 1, permissions: [] }]) {
      expect(service.list(input)).toEqual(failure('VALIDATION_ERROR'));
      expect(() => repository.list(input as never)).toThrow('VALIDATION_ERROR');
    }
    for (const input of [{ agentId: id }, { agentId: 'bad', limit: 1 },
      { agentId: id, limit: 21 }, { agentId: id, limit: 1, afterVersion: 0 },
      { agentId: id, limit: 1, afterVersion: 1.5 },
      { agentId: id, limit: 1, afterVersion: 2147483648 },
      { agentId: id, limit: 1, extra: true }]) {
      expect(service.listVersions(input)).toEqual(failure('VALIDATION_ERROR'));
      expect(() => repository.listVersions(input as never)).toThrow('VALIDATION_ERROR');
    }
  });

  it('pages Agents by immutable ID without joining model credentials', () => {
    const ids = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
    ];
    for (const key of [...ids].reverse()) {
      id = key;
      unwrap(service.create(draft()));
    }
    const first = unwrap(service.list({ limit: 2 }));
    expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 2));
    expect(first.nextAfterId).toBe(ids[1]);
    expect(JSON.stringify(first)).not.toContain('credential');
    unwrap(service.update({ id: ids[0], expectedVersion: 1, draft: { ...draft(), name: 'Z' } }));
    const last = unwrap(service.list({ limit: 2, afterId: first.nextAfterId }));
    expect(last.items.map((item) => item.id)).toEqual(ids.slice(2));
    expect(last).not.toHaveProperty('nextAfterId');
    expect(unwrap(service.list({ limit: 3 }))).not.toHaveProperty('nextAfterId');
    expect(unwrap(service.list({ limit: 1, afterId: ids[2] }))).toEqual({ items: [] });
  });

  it('pages history by version, isolates Agent IDs and includes newly appended versions', () => {
    unwrap(service.create(draft()));
    const originalId = id;
    id = randomUUID();
    unwrap(service.create(draft()));
    id = originalId;
    unwrap(service.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'V2' } }));
    const first = unwrap(service.listVersions({ agentId: id, limit: 1 }));
    expect(first.items.map((item) => item.version)).toEqual([1]);
    expect(first.nextAfterVersion).toBe(1);
    unwrap(service.update({ id, expectedVersion: 2, draft: { ...draft(), name: 'V3' } }));
    const last = unwrap(service.listVersions({
      agentId: id, limit: 2, afterVersion: first.nextAfterVersion,
    }));
    expect(last.items.map((item) => item.version)).toEqual([2, 3]);
    expect(last.items.every((item) => item.agentId === id && item.definition.id === id)).toBe(true);
    expect(last).not.toHaveProperty('nextAfterVersion');
    expect(unwrap(service.listVersions({ agentId: id, limit: 1, afterVersion: 2147483647 })))
      .toEqual({ items: [] });
    expect(service.listVersions({ agentId: randomUUID(), limit: 1 }))
      .toEqual(failure('NOT_FOUND'));
  });

  it('fails entire list pages on invalid bindings or malformed history', () => {
    unwrap(service.create(draft()));
    manager.getConnection().prepare(`UPDATE agent_definitions SET definition_json =
      json_set(definition_json, '$.id', ?) WHERE id = ?`).run(randomUUID(), id);
    expect(service.list({ limit: 20 })).toEqual(failure('DATABASE_ERROR'));
    manager.getConnection().prepare(`UPDATE agent_definitions SET definition_json =
      (SELECT definition_json FROM agent_versions WHERE agent_id = ? AND version = 1)
      WHERE id = ?`).run(id, id);
    manager.getConnection().prepare(`UPDATE agent_versions SET definition_json =
      json_set(definition_json, '$.version', 2) WHERE agent_id = ?`).run(id);
    expect(service.listVersions({ agentId: id, limit: 20 })).toEqual(failure('DATABASE_ERROR'));
  });

  it('supports read-only pagination and returns fixed errors for closed databases', () => {
    unwrap(service.create(draft()));
    manager.getConnection().exec('PRAGMA query_only = ON');
    expect(unwrap(service.list({ limit: 1 })).items).toHaveLength(1);
    expect(unwrap(service.listVersions({ agentId: id, limit: 1 })).items).toHaveLength(1);
    manager.close();
    expect(service.list({ limit: 1 })).toEqual(failure('DATABASE_ERROR'));
    expect(service.listVersions({ agentId: id, limit: 1 })).toEqual(failure('DATABASE_ERROR'));
  });

  it('retains current and historical data across an independent database reopen', async () => {
    const first = unwrap(service.create(draft()));
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const reopened = new AgentService(new AgentRepository(manager));
    expect(unwrap(reopened.get(id))).toEqual(first);
    expect(unwrap(reopened.getVersion(id, 1)).definition).toEqual(first);
    // Read access does not grant reference recognition for subsequent writes.
    expect(reopened.update({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('VALIDATION_ERROR'));
  });

  it('rejects duplicate IDs, stale versions and client-owned metadata without writes', () => {
    unwrap(service.create(draft()));
    expect(service.create(draft())).toEqual(failure('CONFLICT'));
    for (const patch of [{ id }, { version: 2 }, { permissions: ['all'] }, { apiKey: 'private' }])
      expect(service.create({ ...draft(), ...patch })).toEqual(failure('VALIDATION_ERROR'));
    unwrap(service.update({ id, expectedVersion: 1, draft: draft() }));
    expect(service.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'Stale' } }))
      .toEqual(failure('CONFLICT'));
    expect(unwrap(service.get(id)).version).toBe(2);
    expect(service.getVersion(id, 3)).toEqual(failure('NOT_FOUND'));
  });

  it('rejects missing models, unknown policies, absent resolvers and lookup exceptions', () => {
    expect(service.create({ ...draft(), modelConfigId: randomUUID() }))
      .toEqual(failure('VALIDATION_ERROR'));
    expect(service.create({ ...draft(), policyId: randomUUID() }))
      .toEqual(failure('VALIDATION_ERROR'));
    for (const lookup of [undefined, () => { throw new Error('PRIVATE'); },
      () => 'true' as unknown as boolean]) {
      const denied = new AgentService(new AgentRepository(manager, lookup));
      expect(denied.create(draft())).toEqual(failure('VALIDATION_ERROR'));
    }
    expect(manager.getConnection().prepare('SELECT * FROM agent_definitions').all()).toEqual([]);
    expect(manager.getConnection().prepare('SELECT * FROM agent_versions').all()).toEqual([]);
  });

  it('revalidates references on updates without modifying current or historical data', () => {
    const first = unwrap(service.create(draft()));
    for (const patch of [{ policyId: randomUUID() }, { modelConfigId: randomUUID() }])
      expect(service.update({ id, expectedVersion: 1, draft: { ...draft(), ...patch } }))
        .toEqual(failure('VALIDATION_ERROR'));
    const denied = new AgentService(new AgentRepository(manager));
    expect(denied.update({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('VALIDATION_ERROR'));
    expect(unwrap(service.get(id))).toEqual(first);
    expect(service.getVersion(id, 2)).toEqual(failure('NOT_FOUND'));
  });

  it.each(['create', 'update'] as const)('rolls back %s when the history insert fails', (operation) => {
    const first = operation === 'update' ? unwrap(service.create(draft())) : undefined;
    manager.getConnection().exec(`CREATE TRIGGER reject_snapshot BEFORE INSERT ON agent_versions
      BEGIN SELECT RAISE(ABORT, 'PRIVATE HISTORY ERROR'); END`);
    const result = operation === 'create' ? service.create(draft())
      : service.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'Not saved' } });
    expect(result).toEqual(failure('DATABASE_ERROR'));
    expect(service.get(id)).toEqual(first ? { ok: true, data: first } : failure('NOT_FOUND'));
    expect(manager.getConnection().prepare('SELECT count(*) AS count FROM agent_versions').get())
      .toEqual({ count: first ? 1 : 0 });
    manager.getConnection().exec('DROP TRIGGER reject_snapshot');
    expect((operation === 'create' ? service.create(draft())
      : service.update({ id, expectedVersion: 1, draft: draft() })).ok).toBe(true);
  });

  it('rejects a competing connection update between the Service read and Repository write', async () => {
    unwrap(service.create(draft()));
    const other = new DatabaseManager(directory);
    otherManagers.push(other);
    await other.initialize();
    const winner = new AgentService(new AgentRepository(other, (key) => key === policyId));
    const original = repository.update.bind(repository);
    vi.spyOn(repository, 'update').mockImplementationOnce((value, expectedVersion) => {
      unwrap(winner.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'Winner' } }));
      return original(value, expectedVersion);
    });
    expect(service.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'Loser' } }))
      .toEqual(failure('CONFLICT'));
    expect(unwrap(service.get(id))).toMatchObject({ version: 2, name: 'Winner' });
    expect(unwrap(service.getVersion(id, 2)).definition.name).toBe('Winner');
  });

  it('rejects backward clocks and invalid generated metadata', () => {
    const first = unwrap(service.create(draft()));
    now = '2026-11-11T01:00:00.000Z';
    expect(service.update({ id, expectedVersion: 1, draft: draft() })).toEqual(failure('CONFLICT'));
    now = 'PRIVATE CLOCK';
    expect(service.update({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('INTERNAL_ERROR'));
    expect(service.create(draft())).toEqual(failure('INTERNAL_ERROR'));
    const invalidId = new AgentService(repository, { id: () => 'bad', now: () => first.createdAt });
    expect(invalidId.create(draft())).toEqual(failure('INTERNAL_ERROR'));
    expect(unwrap(service.get(id))).toEqual(first);
  });

  it('validates repository version and creation metadata independently of Service', () => {
    const first = unwrap(service.create(draft()));
    for (const [value, expected] of [
      [{ ...first, version: 3 }, 1],
      [{ ...first, version: 2, createdAt: '2026-11-11T01:00:00.000Z' }, 1],
      [{ ...first, version: 2 }, 0],
    ] as [AgentDefinition, number][])
      expect(() => repository.update(value, expected)).toThrow('VALIDATION_ERROR');
    expect(() => repository.create({ ...first, id: randomUUID(), version: 2 }))
      .toThrow('VALIDATION_ERROR');
    expect(unwrap(service.get(id))).toEqual(first);
  });

  it('validates IDs and version lookups and returns fixed missing-record errors', () => {
    expect(service.get('bad')).toEqual(failure('VALIDATION_ERROR'));
    expect(service.get(id)).toEqual(failure('NOT_FOUND'));
    expect(service.update({ id, expectedVersion: 1, draft: draft() })).toEqual(failure('NOT_FOUND'));
    expect(service.update({})).toEqual(failure('VALIDATION_ERROR'));
    for (const version of [0, 1.5, 2147483648, '1'])
      expect(service.getVersion(id, version)).toEqual(failure('VALIDATION_ERROR'));
    expect(service.getVersion('bad', 1)).toEqual(failure('VALIDATION_ERROR'));
    expect(service.getVersion(id, 1)).toEqual(failure('NOT_FOUND'));
    expect(() => repository.find('bad')).toThrow('VALIDATION_ERROR');
    expect(() => repository.findVersion(id, 0)).toThrow('VALIDATION_ERROR');
  });

  it('maps read-only and closed database errors without leaking prompts or SQL', () => {
    const first = unwrap(service.create(draft()));
    manager.getConnection().exec('PRAGMA query_only = ON');
    expect(service.update({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('DATABASE_ERROR'));
    expect(unwrap(service.get(id))).toEqual(first);
    manager.close();
    expect(service.get(id)).toEqual(failure('DATABASE_ERROR'));
    expect(service.getVersion(id, 1)).toEqual(failure('DATABASE_ERROR'));
    expect(service.create(draft())).toEqual(failure('DATABASE_ERROR'));
  });

  it('fails closed on corrupted snapshot bindings and refuses to extend missing history', () => {
    unwrap(service.create(draft()));
    manager.getConnection().prepare(
      "UPDATE agent_versions SET definition_json = json_set(definition_json, '$.id', ?) WHERE agent_id = ?",
    ).run(randomUUID(), id);
    expect(service.getVersion(id, 1)).toEqual(failure('DATABASE_ERROR'));
    expect(service.update({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('DATABASE_ERROR'));
    manager.getConnection().prepare('DELETE FROM agent_versions WHERE agent_id = ?').run(id);
    expect(service.update({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('DATABASE_ERROR'));
    expect(unwrap(service.get(id)).version).toBe(1);
  });

  it('rejects malformed or oversized persisted JSON before using it', () => {
    unwrap(service.create(draft()));
    manager.getConnection().exec('PRAGMA ignore_check_constraints = ON');
    for (const json of ['{', 'x'.repeat(262145), '{}']) {
      manager.getConnection().prepare('UPDATE agent_definitions SET definition_json = ? WHERE id = ?')
        .run(json, id);
      expect(service.get(id)).toEqual(failure('DATABASE_ERROR'));
    }
  });

  it('retains model references in both current data and historical snapshots', () => {
    unwrap(service.create(draft()));
    const secondModel = randomUUID();
    const configurations = new ConfigurationRepository(manager);
    configurations.createModel({
      ...configurations.findModel(modelId)!, id: secondModel,
    });
    unwrap(service.update({
      id, expectedVersion: 1, draft: { ...draft(), modelConfigId: secondModel },
    }));
    for (const key of [modelId, secondModel])
      expect(() => manager.getConnection().prepare('DELETE FROM model_configurations WHERE id = ?')
        .run(key)).toThrow();
    const first = unwrap(service.getVersion(id, 1)).definition;
    expect(() => manager.getConnection().prepare(`INSERT INTO agent_versions
      (agent_id, version, model_config_id, definition_json) VALUES (?, ?, ?, ?)`)
      .run(id, 1, modelId, JSON.stringify(first))).toThrow();
  });

  it('deletes the current definition and all history versions', async () => {
    unwrap(service.create(draft()));
    unwrap(service.update({ id, expectedVersion: 1, draft: { ...draft(), name: 'To delete' } }));
    expect(unwrap(service.listVersions({ agentId: id, limit: 20 })).items.map((item) => item.version))
      .toEqual([1, 2]);
    expect(service.delete({ id, expectedVersion: 2 })).toEqual({ ok: true, data: null });
    expect(service.get(id)).toEqual(failure('NOT_FOUND'));
    expect(service.listVersions({ agentId: id, limit: 20 })).toEqual(failure('NOT_FOUND'));
    expect(manager.getConnection().prepare('SELECT count(*) AS count FROM agent_definitions').get())
      .toEqual({ count: 0 });
    expect(manager.getConnection().prepare('SELECT count(*) AS count FROM agent_versions').get())
      .toEqual({ count: 0 });
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const reopened = new AgentService(new AgentRepository(manager));
    expect(reopened.get(id)).toEqual(failure('NOT_FOUND'));
  });

  it('rejects a stale delete without changing current or historical data', () => {
    const first = unwrap(service.create(draft()));
    const second = unwrap(service.update({
      id, expectedVersion: 1, draft: { ...draft(), name: 'Still here' },
    }));
    expect(service.delete({ id, expectedVersion: 1 })).toEqual(failure('CONFLICT'));
    expect(unwrap(service.get(id))).toEqual(second);
    expect(unwrap(service.getVersion(id, 1)).definition).toEqual(first);
    expect(unwrap(service.getVersion(id, 2)).definition).toEqual(second);
    expect(unwrap(service.listVersions({ agentId: id, limit: 20 })).items).toHaveLength(2);
  });

  it('returns NOT_FOUND for a missing Agent and validates delete input', () => {
    expect(service.delete({ id: randomUUID(), expectedVersion: 1 })).toEqual(failure('NOT_FOUND'));
    for (const input of [undefined, {}, { id: 'bad', expectedVersion: 1 },
      { id, expectedVersion: 0 }, { id, expectedVersion: 1.5 },
      { id, expectedVersion: 1, force: true }]) {
      expect(service.delete(input)).toEqual(failure('VALIDATION_ERROR'));
      expect(() => repository.delete(input as never)).toThrow('VALIDATION_ERROR');
    }
  });

  it('rolls back deleted history when deleting the current definition fails', () => {
    const first = unwrap(service.create(draft()));
    const second = unwrap(service.update({
      id, expectedVersion: 1, draft: { ...draft(), name: 'Rollback' },
    }));
    manager.getConnection().exec(`CREATE TRIGGER reject_agent_delete
      BEFORE DELETE ON agent_definitions
      BEGIN SELECT RAISE(ABORT, 'PRIVATE DELETE ERROR'); END`);
    expect(service.delete({ id, expectedVersion: 2 })).toEqual(failure('DATABASE_ERROR'));
    expect(unwrap(service.get(id))).toEqual(second);
    expect(unwrap(service.getVersion(id, 1)).definition).toEqual(first);
    expect(unwrap(service.listVersions({ agentId: id, limit: 20 })).items.map((item) => item.version))
      .toEqual([1, 2]);
    manager.getConnection().exec('DROP TRIGGER reject_agent_delete');
    expect(service.delete({ id, expectedVersion: 2 })).toEqual({ ok: true, data: null });
    expect(service.get(id)).toEqual(failure('NOT_FOUND'));
  });
});
