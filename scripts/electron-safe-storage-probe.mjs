/* global process, console */
import { app } from 'electron';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createElectronCredentialStore,
  ElectronSafeStorageEncryption,
} from '../dist-electron/electron/main/providers/electron-credential-store.js';
import { DatabaseManager } from '../dist-electron/electron/main/database/database-manager.js';
import { ConfigurationRepository } from '../dist-electron/electron/main/database/configuration-repository.js';
import { ConfigurationService } from '../dist-electron/electron/main/services/configuration-service.js';
import { CredentialService } from '../dist-electron/electron/main/services/credential-service.js';

const profile = process.env.AETHER_SAFE_STORAGE_PROFILE;
if (!profile) {
  console.error('safe-storage-probe: missing profile');
  process.exit(2);
}
app.setPath('userData', profile);
app.setPath('sessionData', profile);

const draft = {
  name: 'Safe storage smoke',
  providerType: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  modelName: 'safe-storage-smoke',
  capabilities: { streaming: true, toolCalling: false },
};

let stage = 'start';
let manager;

function report(value, code = 0) {
  console.log(JSON.stringify(value));
  app.exit(code);
}

async function main() {
  const mode = process.argv.at(-1);
  stage = 'ready';
  await app.whenReady();
  stage = 'availability';
  const encryption = new ElectronSafeStorageEncryption();
  if (!encryption.isAvailable()) {
    report({ ok: false, stage: 'unavailable', available: false }, 3);
    return;
  }

  stage = 'payload';
  const ref = process.env.AETHER_SAFE_STORAGE_REF;
  const secret = process.env.AETHER_SAFE_STORAGE_SECRET;
  if (!ref || !secret) throw new Error('missing test payload');

  stage = 'database';
  manager = new DatabaseManager(profile);
  await manager.initialize();
  const repository = new ConfigurationRepository(manager);
  const store = createElectronCredentialStore();
  const filePath = join(profile, 'credentials.json');
  const credentialService = new CredentialService(repository, store);

  if (mode === 'write') {
    stage = 'encrypt-roundtrip';
    const encrypted = encryption.encrypt(secret);
    if (encryption.decrypt(encrypted) !== secret) throw new Error('encryption failed');

    stage = 'create-model';
    const configuration = new ConfigurationService(repository);
    const created = configuration.createModel(draft);
    if (!created.ok) throw new Error('model creation failed');
    const model = created.data;

    stage = 'save-credential';
    const saved = await credentialService.save({
      id: model.id, expectedVersion: model.version, secret,
    });
    if (!saved.ok || saved.data.credentialBound !== true
      || saved.data.model.credentialBound !== true) {
      throw new Error('credential save failed');
    }
    const stored = repository.findModel(model.id);
    if (!stored?.credentialRef) throw new Error('credential reference missing');
    if (await store.get(stored.credentialRef) !== secret) {
      throw new Error('ciphertext read-back failed');
    }

    stage = 'at-rest';
    const raw = await readFile(filePath, 'utf8');
    if (raw.includes(secret)) throw new Error('plaintext at rest');
    const document = JSON.parse(raw);
    if (document.version !== 1 || typeof document.entries?.[stored.credentialRef] !== 'string') {
      throw new Error('invalid stored document');
    }
    manager.close();
    manager = undefined;
    report({
      ok: true, stage: 'written', available: true, encryptedAtRest: true,
      modelId: model.id, expectedVersion: saved.data.model.version,
    });
    return;
  }

  if (mode === 'reopen-delete') {
    const modelId = process.env.AETHER_SAFE_STORAGE_MODEL_ID;
    const expectedVersion = Number(process.env.AETHER_SAFE_STORAGE_EXPECTED_VERSION);
    if (!modelId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      throw new Error('missing test model');
    }

    stage = 'reopen-read';
    const stored = repository.findModel(modelId);
    if (!stored?.credentialRef) throw new Error('credential reference missing');
    if (await store.get(stored.credentialRef) !== secret) {
      throw new Error('reopen read failed');
    }

    stage = 'unbind';
    const deleted = await credentialService.delete({ id: modelId, expectedVersion });
    if (!deleted.ok || deleted.data.credentialBound !== false
      || deleted.data.model.credentialBound !== false) {
      throw new Error('credential unbind failed');
    }
    const after = repository.findModel(modelId);
    if (after?.credentialRef !== undefined) throw new Error('binding survived unbind');
    if (await store.get(stored.credentialRef) !== undefined) {
      throw new Error('ciphertext survived unbind');
    }

    stage = 'idempotent-unbind';
    const again = await credentialService.delete({
      id: modelId, expectedVersion: deleted.data.model.version,
    });
    if (!again.ok || again.data.credentialBound !== false) {
      throw new Error('idempotent unbind failed');
    }

    stage = 'delete-at-rest';
    const raw = await readFile(filePath, 'utf8');
    if (raw.includes(secret) || raw.includes(stored.credentialRef)) {
      throw new Error('deleted entry persisted');
    }
    const document = JSON.parse(raw);
    if (!document.entries || Object.keys(document.entries).length !== 0) {
      throw new Error('deleted entry persisted');
    }
    manager.close();
    manager = undefined;
    report({
      ok: true, stage: 'reopened-and-unbound', available: true,
      reopened: true, unbound: true, idempotentUnbind: true,
      absentAfterReopen: true, encryptedAtRest: true,
    });
    return;
  }

  throw new Error('unknown mode');
}

main().catch((error) => {
  manager?.close();
  const code = error && typeof error.code === 'string' ? error.code : 'unknown';
  console.error(`safe-storage-probe: operation failed at ${stage} code=${code}`);
  app.exit(2);
});