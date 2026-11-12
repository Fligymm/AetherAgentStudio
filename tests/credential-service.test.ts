import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import {
  ConfigurationError, ConfigurationRepository,
} from '../src/electron/main/database/configuration-repository';
import { ConfigurationService } from '../src/electron/main/services/configuration-service';
import { CredentialService } from '../src/electron/main/services/credential-service';
import {
  CredentialStoreError, MemoryCredentialStore, type CredentialStore,
} from '../src/electron/main/providers/credential-store';
import { failure, type Result } from '../src/shared/result';

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.data;
}

const draft = () => ({
  name: 'Credential candidate', providerType: 'openai-compatible' as const,
  baseUrl: 'https://api.example.com/v1', modelName: 'test-model',
  capabilities: { streaming: true, toolCalling: false },
});

describe('credential lifecycle service', () => {
  let directory: string;
  let manager: DatabaseManager;
  let repository: ConfigurationRepository;
  let store: MemoryCredentialStore;
  let service: CredentialService;
  let modelId: string;
  let time: string;
  const credentialIds: string[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-credential-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new ConfigurationRepository(manager);
    store = new MemoryCredentialStore();
    modelId = randomUUID();
    time = '2026-11-12T01:00:00.000Z';
    credentialIds.splice(0, credentialIds.length, randomUUID(), randomUUID(), randomUUID());
    const configuration = new ConfigurationService(repository, { id: () => modelId, now: () => time });
    unwrap(configuration.createModel(draft()));
    service = new CredentialService(repository, store, {
      id: () => credentialIds.shift()!,
      now: () => time,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    manager.close();
  });

  it('stores only a detached model projection and a boolean bound state', async () => {
    const secret = 'sk-test-credential-value';
    const ref = `credential:${credentialIds[0]}`;
    time = '2026-11-12T02:00:00.000Z';
    const result = unwrap(await service.save({ id: modelId, expectedVersion: 1, secret }));
    expect(result.model).toMatchObject({
      id: modelId, version: 2, updatedAt: time, credentialBound: true,
    });
    expect(result.credentialBound).toBe(true);
    expect(repository.findModel(modelId)?.credentialRef).toBe(ref);
    expect(await store.get(ref)).toBe(secret);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain('credential:');
  });

  it('replaces a credential and removes the old encrypted entry', async () => {
    const firstRef = `credential:${credentialIds[0]}`;
    const secondRef = `credential:${credentialIds[1]}`;
    time = '2026-11-12T02:00:00.000Z';
    unwrap(await service.save({ id: modelId, expectedVersion: 1, secret: 'sk-first-value' }));
    time = '2026-11-12T03:00:00.000Z';
    const result = unwrap(await service.save({
      id: modelId, expectedVersion: 2, secret: 'sk-second-value',
    }));
    expect(result.model.version).toBe(3);
    expect(repository.findModel(modelId)?.credentialRef).toBe(secondRef);
    expect(await store.get(firstRef)).toBeUndefined();
    expect(await store.get(secondRef)).toBe('sk-second-value');
  });

  it('unbinds and deletes the credential without exposing either value', async () => {
    const ref = `credential:${credentialIds[0]}`;
    time = '2026-11-12T02:00:00.000Z';
    unwrap(await service.save({ id: modelId, expectedVersion: 1, secret: 'sk-remove-value' }));
    time = '2026-11-12T03:00:00.000Z';
    const result = unwrap(await service.delete({ id: modelId, expectedVersion: 2 }));
    expect(result.model).toMatchObject({ version: 3, credentialBound: false });
    expect(result.credentialBound).toBe(false);
    expect(repository.findModel(modelId)?.credentialRef).toBeUndefined();
    expect(await store.get(ref)).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('sk-remove-value');
    expect(JSON.stringify(result)).not.toContain('credential:');
  });

  it('treats deleting an absent credential as a versioned no-op', async () => {
    const result = unwrap(await service.delete({ id: modelId, expectedVersion: 1 }));
    expect(result.model.version).toBe(1);
    expect(result.credentialBound).toBe(false);
    expect(repository.findModel(modelId)?.version).toBe(1);
  });

  it('unbinds even when deleting the encrypted entry fails', async () => {
    const ref = `credential:${credentialIds[0]}`;
    time = '2026-11-12T02:00:00.000Z';
    unwrap(await service.save({ id: modelId, expectedVersion: 1, secret: 'sk-orphan-value' }));
    vi.spyOn(store, 'delete').mockRejectedValueOnce(new CredentialStoreError('CREDENTIAL_UNAVAILABLE'));
    time = '2026-11-12T03:00:00.000Z';
    const result = unwrap(await service.delete({ id: modelId, expectedVersion: 2 }));
    expect(result.credentialBound).toBe(false);
    expect(repository.findModel(modelId)?.credentialRef).toBeUndefined();
    expect(repository.findModel(modelId)?.version).toBe(3);
    expect(await store.get(ref)).toBe('sk-orphan-value');
  });

  it('rejects malformed requests and stale versions before touching the store', async () => {
    const inputs: Array<[unknown, 'VALIDATION_ERROR' | 'CONFLICT']> = [
      [{}, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 1 }, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 1, secret: '' }, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 1, secret: ' value ' }, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 1, secret: 'line\nbreak' }, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 1, secret: 'x'.repeat(8193) }, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 1, secret: 'x',
        credentialRef: `credential:${modelId}` }, 'VALIDATION_ERROR'],
      [{ id: 'bad', expectedVersion: 1, secret: 'x' }, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 0, secret: 'x' }, 'VALIDATION_ERROR'],
      [{ id: modelId, expectedVersion: 2, secret: 'x' }, 'CONFLICT'],
    ];
    for (const [input, code] of inputs) {
      expect(await service.save(input)).toEqual(failure(code));
    }
    expect(await service.save({ id: randomUUID(), expectedVersion: 1, secret: 'x' }))
      .toEqual(failure('NOT_FOUND'));
    expect(repository.findModel(modelId)?.version).toBe(1);
  });

  it('keeps the model unchanged when the credential store fails', async () => {
    const failing: CredentialStore = {
      put: vi.fn().mockRejectedValue(new CredentialStoreError('CREDENTIAL_UNAVAILABLE')),
      get: vi.fn(),
      delete: vi.fn(),
    };
    const failingService = new CredentialService(repository, failing, {
      id: () => randomUUID(), now: () => '2026-11-12T02:00:00.000Z',
    });
    expect(await failingService.save({ id: modelId, expectedVersion: 1, secret: 'sk-test-value' }))
      .toEqual(failure('CREDENTIAL_UNAVAILABLE'));
    expect(repository.findModel(modelId)?.version).toBe(1);
  });

  it('deletes a just-written secret when the database update fails', async () => {
    const generated = credentialIds[0];
    vi.spyOn(repository, 'setModelCredentialReference').mockImplementationOnce(() => {
      throw new ConfigurationError('DATABASE_ERROR');
    });
    expect(await service.save({ id: modelId, expectedVersion: 1, secret: 'sk-test-value' }))
      .toEqual(failure('DATABASE_ERROR'));
    expect(await store.get(`credential:${generated}`)).toBeUndefined();
    expect(repository.findModel(modelId)?.version).toBe(1);
  });

  it('does not roll back a successful bind when old-secret cleanup fails', async () => {
    const firstRef = `credential:${credentialIds[0]}`;
    const secondRef = `credential:${credentialIds[1]}`;
    time = '2026-11-12T02:00:00.000Z';
    unwrap(await service.save({ id: modelId, expectedVersion: 1, secret: 'sk-first-value' }));
    vi.spyOn(store, 'delete').mockRejectedValueOnce(new CredentialStoreError('CREDENTIAL_UNAVAILABLE'));
    time = '2026-11-12T03:00:00.000Z';
    const result = unwrap(await service.save({
      id: modelId, expectedVersion: 2, secret: 'sk-second-value',
    }));
    expect(result.model.version).toBe(3);
    expect(repository.findModel(modelId)?.credentialRef).toBe(secondRef);
    expect(await store.get(firstRef)).toBe('sk-first-value');
    expect(await store.get(secondRef)).toBe('sk-second-value');
  });
});
