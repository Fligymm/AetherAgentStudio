import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import {
  ConfigurationRepository,
} from '../../src/electron/main/database/configuration-repository';
import { ConfigurationService } from '../../src/electron/main/services/configuration-service';
import { failure, type Result } from '../../src/shared/result';
import { defaultAppSettings } from '../../src/shared/app-settings';
import { AgentRepository } from '../../src/electron/main/database/agent-repository';
import { AgentService } from '../../src/electron/main/services/agent-service';
import { BUILTIN_POLICY_ID, policyReferenceExists } from '../../src/electron/main/tools/policy-catalog';

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.data;
}
const draft = () => ({
  name: "Cloud' --", providerType: 'openai-compatible' as const,
  baseUrl: 'https://api.example.com/v1', modelName: 'model',
  capabilities: { streaming: true, toolCalling: false },
});

// New external fixtures only; retain all scenes, including successful tests.
describe('configuration persistence and service', () => {
  let directory: string;
  let manager: DatabaseManager;
  let repository: ConfigurationRepository;
  let service: ConfigurationService;
  let now: string;
  let id: string;
  const otherManagers: DatabaseManager[] = [];
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-config-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new ConfigurationRepository(manager);
    id = randomUUID();
    now = '2026-11-12T01:00:00.000Z';
    service = new ConfigurationService(repository, { id: () => id, now: () => now });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const other of otherManagers.splice(0)) other.close();
    manager.close();
  });

  it('creates, reads and updates a model using Main metadata and bound SQL', () => {
    const created = unwrap(service.createModel(draft()));
    expect(created).toEqual({
      ...draft(), id, version: 1, createdAt: now, updatedAt: now, credentialBound: false,
    });
    expect(unwrap(service.getModel(id))).toEqual(created);
    now = '2026-11-12T02:00:00.000Z';
    const updated = unwrap(service.updateModel({
      id, expectedVersion: 1, draft: { ...draft(), name: 'Renamed' },
    }));
    expect(updated).toMatchObject({
      version: 2, name: 'Renamed', updatedAt: now, createdAt: created.createdAt,
    });
    expect(manager.getConnection().prepare('SELECT COUNT(*) AS count FROM model_configurations')
      .get()).toEqual({ count: 1 });
  });

  it('deletes only the expected unreferenced model and retains deletion after reopen', async () => {
    unwrap(service.createModel(draft()));
    const otherId = randomUUID();
    repository.createModel({
      ...draft(), id: otherId, version: 1, createdAt: now, updatedAt: now,
    });
    unwrap(service.initializeSettings());
    expect(unwrap(service.deleteModel({ id, expectedVersion: 1 }))).toEqual({ id });
    expect(service.getModel(id)).toEqual(failure('NOT_FOUND'));
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('NOT_FOUND'));
    expect(repository.findModel(otherId)).toBeDefined();
    expect(service.getSettings().ok).toBe(true);
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const reopened = new ConfigurationService(new ConfigurationRepository(manager));
    expect(reopened.getModel(id)).toEqual(failure('NOT_FOUND'));
    expect(reopened.getModel(otherId).ok).toBe(true);
  });

  it('validates deletion strictly at both layers and refuses stale versions', () => {
    unwrap(service.createModel(draft()));
    for (const input of [undefined, {}, { id: 'bad', expectedVersion: 1 },
      { id, expectedVersion: 0 }, { id, expectedVersion: 1.5 },
      { id, expectedVersion: '1' }, { id, expectedVersion: 2147483648 },
      { id, expectedVersion: 1, force: true }]) {
      expect(service.deleteModel(input)).toEqual(failure('VALIDATION_ERROR'));
      expect(() => repository.deleteModel(input as never)).toThrow('VALIDATION_ERROR');
    }
    unwrap(service.updateModel({ id, expectedVersion: 1, draft: draft() }));
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('CONFLICT'));
    expect(unwrap(service.getModel(id)).version).toBe(2);
  });

  it('permits deletion at the maximum version without requiring an increment', () => {
    unwrap(service.createModel(draft()));
    manager.getConnection().prepare('UPDATE model_configurations SET version = ? WHERE id = ?')
      .run(2147483647, id);
    expect(unwrap(service.deleteModel({ id, expectedVersion: 2147483647 }))).toEqual({ id });
  });

  it('refuses deletion of a credential-bound model without changing its binding', () => {
    const original = repository.createModel({
      ...draft(), id, version: 1, createdAt: now, updatedAt: now, credentialRef: `credential:${id}`,
    });
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('CONFLICT'));
    expect(repository.findModel(id)).toEqual(original);
  });

  it('protects current and historical Agent model references without cascading', () => {
    unwrap(service.createModel(draft()));
    const agentId = randomUUID();
    const agents = new AgentService(new AgentRepository(manager, policyReferenceExists),
      { id: () => agentId, now: () => now });
    const agentDraft = {
      name: 'Agent', description: '', systemPrompt: 'Test', modelConfigId: id,
      policyId: BUILTIN_POLICY_ID, toolIds: [],
      executionConfig: { maxIterations: 1, timeoutMs: 1000, maxToolCalls: 0 },
      memoryConfig: { mode: 'none' },
    };
    const first = unwrap(agents.create(agentDraft));
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('CONFLICT'));
    const replacement = randomUUID();
    repository.createModel({
      ...draft(), id: replacement, version: 1, createdAt: now, updatedAt: now,
    });
    unwrap(agents.update({
      id: agentId, expectedVersion: 1, draft: { ...agentDraft, modelConfigId: replacement },
    }));
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('CONFLICT'));
    expect(service.deleteModel({ id: replacement, expectedVersion: 1 })).toEqual(failure('CONFLICT'));
    expect(unwrap(agents.getVersion(agentId, 1)).definition).toEqual(first);
    expect(repository.findModel(id)).toBeDefined();
    expect(repository.findModel(replacement)).toBeDefined();
  });

  it('rejects a delete request after a competing connection changes the version', async () => {
    unwrap(service.createModel(draft()));
    const other = new DatabaseManager(directory);
    otherManagers.push(other);
    await other.initialize();
    const competitor = new ConfigurationService(new ConfigurationRepository(other));
    const original = repository.deleteModel.bind(repository);
    vi.spyOn(repository, 'deleteModel').mockImplementationOnce((input) => {
      unwrap(competitor.updateModel({
        id, expectedVersion: 1, draft: { ...draft(), name: 'Winner' },
      }));
      return original(input);
    });
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('CONFLICT'));
    expect(unwrap(service.getModel(id))).toMatchObject({ name: 'Winner', version: 2 });
  });

  it('rolls back SQL deletion failures and maps read-only or closed database errors', () => {
    const original = unwrap(service.createModel(draft()));
    manager.getConnection().exec(`CREATE TRIGGER reject_delete
      BEFORE DELETE ON model_configurations BEGIN SELECT RAISE(ABORT, 'PRIVATE'); END`);
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('DATABASE_ERROR'));
    expect(unwrap(service.getModel(id))).toEqual(original);
    manager.getConnection().exec('DROP TRIGGER reject_delete; PRAGMA query_only = ON');
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('DATABASE_ERROR'));
    expect(unwrap(service.getModel(id))).toEqual(original);
    manager.close();
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('DATABASE_ERROR'));
  });

  it('refuses to delete corrupt records instead of using deletion as repair', () => {
    unwrap(service.createModel(draft()));
    manager.getConnection().exec('PRAGMA ignore_check_constraints = ON');
    manager.getConnection().prepare('UPDATE model_configurations SET streaming = 2 WHERE id = ?')
      .run(id);
    expect(service.deleteModel({ id, expectedVersion: 1 })).toEqual(failure('DATABASE_ERROR'));
    expect(manager.getConnection().prepare('SELECT streaming FROM model_configurations WHERE id = ?')
      .get(id)).toEqual({ streaming: 2 });
  });

  it('lists an empty database and validates bounded pagination at both layers', () => {
    expect(unwrap(service.listModels({ limit: 100 }))).toEqual({ items: [] });
    for (const input of [undefined, {}, { limit: 0 }, { limit: 101 }, { limit: 1.5 },
      { limit: '2' }, { limit: 1, afterId: "' OR 1=1 --" },
      { limit: 1, credentialRef: 'private' }]) {
      expect(service.listModels(input)).toEqual(failure('VALIDATION_ERROR'));
      expect(() => repository.listModels(input as never)).toThrow('VALIDATION_ERROR');
    }
  });

  it('pages deterministically by ID with bound state but no credential references', () => {
    const ids = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
    ];
    for (const key of [...ids].reverse()) repository.createModel({
      ...draft(), id: key, version: 1, createdAt: now, updatedAt: now,
      credentialRef: `credential:${key}`,
    });
    const first = unwrap(service.listModels({ limit: 2 }));
    expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 2));
    expect(first.nextAfterId).toBe(ids[1]);
    expect(first.items.map((item) => item.credentialBound)).toEqual([true, true]);
    expect(JSON.stringify(first)).not.toContain('credentialRef');
    expect(JSON.stringify(first)).not.toContain('credential:');
    const last = unwrap(service.listModels({ limit: 2, afterId: first.nextAfterId }));
    expect(last.items.map((item) => item.id)).toEqual(ids.slice(2));
    expect(last).not.toHaveProperty('nextAfterId');
    expect(unwrap(service.listModels({ limit: 1, afterId: ids[2] }))).toEqual({ items: [] });
    expect(unwrap(service.listModels({ limit: 3 }))).not.toHaveProperty('nextAfterId');
  });

  it('keeps pagination positions stable when model metadata changes', () => {
    const firstId = '00000000-0000-4000-8000-000000000001';
    const secondId = '00000000-0000-4000-8000-000000000002';
    for (const key of [firstId, secondId]) repository.createModel({
      ...draft(), id: key, version: 1, createdAt: now, updatedAt: now,
    });
    const first = unwrap(service.listModels({ limit: 1 }));
    unwrap(service.updateModel({
      id: firstId, expectedVersion: 1, draft: { ...draft(), name: 'Changed' },
    }));
    expect(unwrap(service.listModels({ limit: 1, afterId: first.nextAfterId }))
      .items.map((item) => item.id)).toEqual([secondId]);
  });

  it('fails a whole page on corrupt data and maps closed database errors', () => {
    unwrap(service.createModel(draft()));
    manager.getConnection().exec('PRAGMA ignore_check_constraints = ON');
    manager.getConnection().prepare('UPDATE model_configurations SET streaming = 2 WHERE id = ?')
      .run(id);
    expect(service.listModels({ limit: 10 })).toEqual(failure('DATABASE_ERROR'));
    manager.close();
    expect(service.listModels({ limit: 10 })).toEqual(failure('DATABASE_ERROR'));
  });

  it('persists models and settings across independent database reopen', async () => {
    const model = unwrap(service.createModel(draft()));
    unwrap(service.initializeSettings());
    const settings = unwrap(service.updateSettings({
      expectedVersion: 1,
      draft: { navigationDensity: 'compact', reduceMotion: true, appearance: 'dark' },
    }));
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const reopened = new ConfigurationService(new ConfigurationRepository(manager));
    expect(unwrap(reopened.getModel(model.id))).toEqual(model);
    expect(unwrap(reopened.getSettings())).toEqual(settings);
  });

  it('does not overwrite existing IDs or accept client metadata and secret fields', () => {
    unwrap(service.createModel(draft()));
    expect(service.createModel(draft())).toEqual(failure('CONFLICT'));
    for (const patch of [{ apiKey: 'PRIVATE' }, { credentialRef: `credential:${randomUUID()}` },
      { id }, { version: 2 }, { permissions: ['all'] }])
      expect(service.createModel({ ...draft(), ...patch })).toEqual(failure('VALIDATION_ERROR'));
    expect(unwrap(service.getModel(id)).version).toBe(1);
  });

  it('rejects stale versions without replacing current model data', () => {
    unwrap(service.createModel(draft()));
    const request = { id, expectedVersion: 1, draft: { ...draft(), name: 'First' } };
    unwrap(service.updateModel(request));
    expect(service.updateModel({ ...request, draft: { ...draft(), name: 'Stale' } }))
      .toEqual(failure('CONFLICT'));
    expect(unwrap(service.getModel(id)).name).toBe('First');
  });

  it('rejects a competing update between the service read and repository write', async () => {
    unwrap(service.createModel(draft()));
    const second = new DatabaseManager(directory);
    otherManagers.push(second);
    await second.initialize();
    const competitor = new ConfigurationService(new ConfigurationRepository(second));
    const original = repository.updateModel.bind(repository);
    vi.spyOn(repository, 'updateModel').mockImplementationOnce((model, expected) => {
      unwrap(competitor.updateModel({
        id, expectedVersion: 1, draft: { ...draft(), name: 'Winner' },
      }));
      return original(model, expected);
    });
    expect(service.updateModel({
      id, expectedVersion: 1, draft: { ...draft(), name: 'Loser' },
    })).toEqual(failure('CONFLICT'));
    expect(unwrap(service.getModel(id))).toMatchObject({ name: 'Winner', version: 2 });
  });

  it('never returns a credential reference and preserves it for a metadata-only edit', () => {
    repository.createModel({
      ...draft(), id, version: 1, createdAt: now, updatedAt: now, credentialRef: `credential:${id}`,
    });
    expect(unwrap(service.getModel(id))).not.toHaveProperty('credentialRef');
    expect(unwrap(service.updateModel({
      id, expectedVersion: 1, draft: { ...draft(), name: 'Metadata' },
    }))).not.toHaveProperty('credentialRef');
    expect(repository.findModel(id)?.credentialRef).toBe(`credential:${id}`);
  });

  it.each([
    { baseUrl: 'https://other.example.com/v1' },
    { modelName: 'different' },
    { providerType: 'ollama', baseUrl: 'http://localhost:11434' },
  ])('clears credential binding when a target field changes (%#)', (patch) => {
    repository.createModel({
      ...draft(), id, version: 1, createdAt: now, updatedAt: now, credentialRef: `credential:${id}`,
    });
    unwrap(service.updateModel({ id, expectedVersion: 1, draft: { ...draft(), ...patch } }));
    expect(repository.findModel(id)).not.toHaveProperty('credentialRef');
  });

  it('rejects generic credential rebinding at the repository boundary', () => {
    const previous = repository.createModel({
      ...draft(), id, version: 1, createdAt: now, updatedAt: now, credentialRef: `credential:${id}`,
    });
    expect(() => repository.updateModel({
      ...previous, version: 2, credentialRef: `credential:${randomUUID()}`,
    }, 1)).toThrow('VALIDATION_ERROR');
    expect(() => repository.updateModel({
      ...previous, version: 2, baseUrl: 'https://other.example.com',
    }, 1)).toThrow('VALIDATION_ERROR');
    expect(repository.findModel(id)).toEqual(previous);
  });

  it('initializes settings explicitly and idempotently without resetting user preferences', () => {
    expect(service.getSettings()).toEqual(failure('NOT_FOUND'));
    expect(unwrap(service.initializeSettings())).toMatchObject({ ...defaultAppSettings(), version: 1 });
    const changed = unwrap(service.updateSettings({
      expectedVersion: 1, draft: { ...defaultAppSettings(), reduceMotion: true },
    }));
    expect(unwrap(service.initializeSettings())).toEqual(changed);
    expect(service.updateSettings({ expectedVersion: 1, draft: defaultAppSettings() }))
      .toEqual(failure('CONFLICT'));
  });

  it('rejects invalid preferences, missing records, IDs and update envelopes', () => {
    expect(service.getModel('invalid')).toEqual(failure('VALIDATION_ERROR'));
    expect(service.getModel(randomUUID())).toEqual(failure('NOT_FOUND'));
    expect(service.updateModel({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('NOT_FOUND'));
    expect(service.updateSettings({ expectedVersion: 1, draft: defaultAppSettings() }))
      .toEqual(failure('NOT_FOUND'));
    unwrap(service.initializeSettings());
    for (const patch of [{ allowShell: true }, { reduceMotion: 'true' }, { appearance: 'light' }])
      expect(service.updateSettings({
        expectedVersion: 1, draft: { ...defaultAppSettings(), ...patch },
      })).toEqual(failure('VALIDATION_ERROR'));
    expect(service.updateModel({})).toEqual(failure('VALIDATION_ERROR'));
    expect(service.getSettings().ok).toBe(true);
  });

  it('refuses backward clocks and invalid generated metadata without writing', () => {
    const created = unwrap(service.createModel(draft()));
    const settings = unwrap(service.initializeSettings());
    now = '2026-11-11T00:00:00.000Z';
    expect(service.updateModel({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('CONFLICT'));
    expect(service.updateSettings({ expectedVersion: 1, draft: defaultAppSettings() }))
      .toEqual(failure('CONFLICT'));
    now = 'PRIVATE_CLOCK';
    expect(service.createModel(draft())).toEqual(failure('INTERNAL_ERROR'));
    expect(unwrap(service.getModel(id))).toEqual(created);
    expect(unwrap(service.getSettings())).toEqual(settings);
  });

  it('maps closed, read-only and failed SQL to fixed errors without fallback data', () => {
    unwrap(service.createModel(draft()));
    manager.getConnection().exec('PRAGMA query_only = ON');
    expect(service.initializeSettings()).toEqual(failure('DATABASE_ERROR'));
    expect(service.updateModel({ id, expectedVersion: 1, draft: draft() }))
      .toEqual(failure('DATABASE_ERROR'));
    expect(unwrap(service.getModel(id)).version).toBe(1);
    manager.close();
    expect(service.getModel(id)).toEqual(failure('DATABASE_ERROR'));
    expect(service.getSettings()).toEqual(failure('DATABASE_ERROR'));
  });

  it('fails closed on malformed persisted records instead of normalizing corruption', () => {
    unwrap(service.createModel(draft()));
    unwrap(service.initializeSettings());
    manager.getConnection().exec('PRAGMA ignore_check_constraints = ON');
    manager.getConnection().prepare('UPDATE model_configurations SET streaming = 2 WHERE id = ?')
      .run(id);
    manager.getConnection().exec('UPDATE app_settings SET reduce_motion = 2 WHERE id = 1');
    expect(service.getModel(id)).toEqual(failure('DATABASE_ERROR'));
    expect(service.getSettings()).toEqual(failure('DATABASE_ERROR'));
  });

  it('rolls back rejected updates and preserves singleton data across connections', async () => {
    unwrap(service.initializeSettings());
    const second = new DatabaseManager(directory);
    otherManagers.push(second);
    await second.initialize();
    const competitor = new ConfigurationService(new ConfigurationRepository(second));
    const original = repository.updateSettings.bind(repository);
    vi.spyOn(repository, 'updateSettings').mockImplementationOnce((settings, expected) => {
      unwrap(competitor.updateSettings({
        expectedVersion: 1, draft: { ...defaultAppSettings(), reduceMotion: true },
      }));
      return original(settings, expected);
    });
    expect(service.updateSettings({ expectedVersion: 1, draft: defaultAppSettings() }))
      .toEqual(failure('CONFLICT'));
    expect(unwrap(service.getSettings())).toMatchObject({ version: 2, reduceMotion: true });
  });
});
