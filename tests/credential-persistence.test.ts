import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ConfigurationRepository } from '../src/electron/main/database/configuration-repository';
import { ConfigurationService } from '../src/electron/main/services/configuration-service';
import { CredentialService } from '../src/electron/main/services/credential-service';
import {
  FileCredentialStore, type EncryptionProvider,
} from '../src/electron/main/providers/credential-store';
import { failure, type Result } from '../src/shared/result';

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.data;
}

const PREFIX = 'aether-test-cipher:';
let encryptionAvailable = true;
const encryption: EncryptionProvider = {
  isAvailable: () => encryptionAvailable,
  encrypt: (value) => Buffer.from(`${PREFIX}${value}`, 'utf8'),
  decrypt: (value) => {
    const text = value.toString('utf8');
    if (!text.startsWith(PREFIX)) throw new Error('invalid test ciphertext');
    return text.slice(PREFIX.length);
  },
};

const draft = () => ({
  name: 'Persistent candidate', providerType: 'openai-compatible' as const,
  baseUrl: 'https://api.example.com/v1', modelName: 'test-model',
  capabilities: { streaming: true, toolCalling: false },
});

describe('credential persistence through the file store', () => {
  let directory: string;
  let filePath: string;
  let manager: DatabaseManager;
  let repository: ConfigurationRepository;
  let store: FileCredentialStore;
  let modelId: string;
  let credentialId: string;
  let time: string;

  const service = () => new CredentialService(repository, store, {
    id: () => credentialId, now: () => time,
  });
  const serviceWithIds = (...ids: string[]) => {
    let index = 0;
    return new CredentialService(repository, store, {
      id: () => ids[index++]!, now: () => time,
    });
  };

  beforeEach(async () => {
    encryptionAvailable = true;
    directory = await mkdtemp(join(tmpdir(), 'aether-credential-persistence-'));
    filePath = join(directory, 'credentials.json');
    store = new FileCredentialStore({ filePath, encryption });
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new ConfigurationRepository(manager);
    modelId = randomUUID();
    credentialId = randomUUID();
    time = '2026-11-12T01:00:00.000Z';
    unwrap(new ConfigurationService(repository, { id: () => modelId, now: () => time })
      .createModel(draft()));
  });

  afterEach(async () => {
    manager.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('survives a database/store reopen and removes both artifacts on unbind', async () => {
    const ref = `credential:${credentialId}`;
    time = '2026-11-12T02:00:00.000Z';
    unwrap(await service().save({ id: modelId, expectedVersion: 1, secret: 'sk-test-persistence-value' }));
    const document = await readFile(filePath, 'utf8');
    expect(document).not.toContain('sk-test-persistence-value');
    expect(await store.get(ref)).toBe('sk-test-persistence-value');

    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new ConfigurationRepository(manager);
    store = new FileCredentialStore({ filePath, encryption });
    expect(repository.findModel(modelId)?.credentialRef).toBe(ref);
    expect(await store.get(ref)).toBe('sk-test-persistence-value');

    time = '2026-11-12T03:00:00.000Z';
    const removed = unwrap(await service().delete({ id: modelId, expectedVersion: 2 }));
    expect(removed.credentialBound).toBe(false);
    expect(repository.findModel(modelId)).not.toHaveProperty('credentialRef');
    expect(await store.get(ref)).toBeUndefined();

    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new ConfigurationRepository(manager);
    store = new FileCredentialStore({ filePath, encryption });
    expect(repository.findModel(modelId)?.credentialRef).toBeUndefined();
    expect(await store.get(ref)).toBeUndefined();
    expect(unwrap(await service().delete({ id: modelId, expectedVersion: 3 })))
      .toMatchObject({ credentialBound: false, model: { version: 3 } });
  });

  it('persists a replacement and removes the previous file entry', async () => {
    const firstId = randomUUID();
    const secondId = randomUUID();
    const firstRef = `credential:${firstId}`;
    const secondRef = `credential:${secondId}`;
    time = '2026-11-12T02:00:00.000Z';
    unwrap(await serviceWithIds(firstId).save({
      id: modelId, expectedVersion: 1, secret: 'sk-first-persisted',
    }));
    time = '2026-11-12T03:00:00.000Z';
    unwrap(await serviceWithIds(secondId).save({
      id: modelId, expectedVersion: 2, secret: 'sk-second-persisted',
    }));
    expect(repository.findModel(modelId)?.credentialRef).toBe(secondRef);
    expect(await store.get(firstRef)).toBeUndefined();
    expect(await store.get(secondRef)).toBe('sk-second-persisted');

    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new ConfigurationRepository(manager);
    store = new FileCredentialStore({ filePath, encryption });
    expect(repository.findModel(modelId)?.credentialRef).toBe(secondRef);
    expect(await store.get(firstRef)).toBeUndefined();
    expect(await store.get(secondRef)).toBe('sk-second-persisted');
  });

  it('fails closed without changing the binding when encryption is unavailable', async () => {
    encryptionAvailable = false;
    expect(await service().save({
      id: modelId, expectedVersion: 1, secret: 'sk-unavailable-value',
    })).toEqual(failure('CREDENTIAL_UNAVAILABLE'));
    expect(repository.findModel(modelId)?.version).toBe(1);
    expect(repository.findModel(modelId)).not.toHaveProperty('credentialRef');
  });
});
