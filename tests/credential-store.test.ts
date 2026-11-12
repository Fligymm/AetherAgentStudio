import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import {
  mkdtemp, readFile, readdir, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CredentialStoreError, FileCredentialStore, MemoryCredentialStore,
  type CredentialStoreErrorCode,
  type EncryptionProvider,
} from '../src/electron/main/providers/credential-store';

// Test-only reversible transform with a fixed magic header and XOR byte. It is
// explicitly not cryptography and carries no key material; it exists only to
// make ciphertext distinguishable from plaintext in the assertions below.
const TEST_MAGIC = Buffer.from('aether-test-cipher-v1:', 'utf8');
const TEST_XOR_BYTE = 0x5a;

class TestEncryption implements EncryptionProvider {
  available = true;

  encrypt(value: string): Buffer {
    const plaintext = Buffer.from(value, 'utf8');
    const ciphertext = Buffer.alloc(TEST_MAGIC.length + plaintext.length);
    TEST_MAGIC.copy(ciphertext);
    for (let index = 0; index < plaintext.length; index += 1) {
      ciphertext[TEST_MAGIC.length + index] = plaintext[index] ^ TEST_XOR_BYTE;
    }
    return ciphertext;
  }

  decrypt(value: Buffer): string {
    if (value.length < TEST_MAGIC.length
      || !value.subarray(0, TEST_MAGIC.length).equals(TEST_MAGIC)) {
      throw new Error('Invalid test ciphertext.');
    }
    const plaintext = Buffer.alloc(value.length - TEST_MAGIC.length);
    for (let index = 0; index < plaintext.length; index += 1) {
      plaintext[index] = value[TEST_MAGIC.length + index] ^ TEST_XOR_BYTE;
    }
    return plaintext.toString('utf8');
  }

  isAvailable(): boolean {
    return this.available;
  }
}

const SECRET = 'sk-test-only-secret-value';
const refFor = () => `credential:${randomUUID()}`;

interface StoredDocument {
  version: number;
  entries: Record<string, string>;
}

let directory: string;
let filePath: string;
let encryption: TestEncryption;
let store: FileCredentialStore;

async function expectFailure(
  operation: Promise<unknown>,
  code: CredentialStoreErrorCode,
): Promise<CredentialStoreError> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(CredentialStoreError);
    const failure = error as CredentialStoreError;
    expect(failure.name).toBe('CredentialStoreError');
    expect(failure.code).toBe(code);
    return failure;
  }
  throw new Error('Expected the credential operation to fail.');
}

async function readDocument(): Promise<StoredDocument> {
  return JSON.parse(await readFile(filePath, 'utf8')) as StoredDocument;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-credential-store-'));
  filePath = join(directory, 'credentials.json');
  encryption = new TestEncryption();
  store = new FileCredentialStore({ filePath, encryption });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('MemoryCredentialStore', () => {
  it('stores, overwrites and deletes a secret by reference', async () => {
    const memory = new MemoryCredentialStore();
    const ref = refFor();
    await expect(memory.get(ref)).resolves.toBeUndefined();
    await memory.put(ref, SECRET);
    await expect(memory.get(ref)).resolves.toBe(SECRET);
    await memory.put(ref, 'sk-rotated-test-value');
    await expect(memory.get(ref)).resolves.toBe('sk-rotated-test-value');
    await expect(memory.delete(ref)).resolves.toBe(true);
    await expect(memory.delete(ref)).resolves.toBe(false);
    await expect(memory.get(ref)).resolves.toBeUndefined();
  });

  it('rejects invalid references with a validation failure', async () => {
    const memory = new MemoryCredentialStore();
    for (const ref of [
      randomUUID(),
      'credential:not-a-uuid',
      `credential:${randomUUID().toUpperCase()}`,
      'credential:',
    ]) {
      await expectFailure(memory.put(ref, SECRET), 'VALIDATION_ERROR');
      await expectFailure(memory.get(ref), 'VALIDATION_ERROR');
      await expectFailure(memory.delete(ref), 'VALIDATION_ERROR');
    }
  });

  it('rejects invalid secrets with a validation failure', async () => {
    const memory = new MemoryCredentialStore();
    for (const secret of ['', ` ${SECRET}`, `${SECRET} `, `${SECRET}\n`, 'x'.repeat(8193)]) {
      await expectFailure(memory.put(refFor(), secret), 'VALIDATION_ERROR');
    }
    await expect(memory.get(refFor())).resolves.toBeUndefined();
  });

  it('keeps secrets out of fixed validation errors', async () => {
    const memory = new MemoryCredentialStore();
    const failure = await expectFailure(memory.put(refFor(), ` ${SECRET}`), 'VALIDATION_ERROR');
    expect(failure.message).toBe('The credential reference or secret is invalid.');
    expect(failure.stack ?? '').not.toContain(SECRET);
    expect(JSON.stringify(failure)).not.toContain(SECRET);
  });
});

describe('FileCredentialStore', () => {
  it('treats a missing document as an empty store', async () => {
    const nestedPath = join(directory, 'nested', 'credentials.json');
    const missing = new FileCredentialStore({ filePath: nestedPath, encryption });
    const ref = refFor();
    await expect(missing.get(ref)).resolves.toBeUndefined();
    await expect(missing.delete(ref)).resolves.toBe(false);
    await expect(readFile(nestedPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('persists an encrypted secret across store instances', async () => {
    const ref = refFor();
    await store.put(ref, SECRET);
    const reopened = new FileCredentialStore({ filePath, encryption });
    await expect(reopened.get(ref)).resolves.toBe(SECRET);
    await expect(reopened.get(refFor())).resolves.toBeUndefined();
  });

  it('writes versioned base64 ciphertext instead of plaintext', async () => {
    const ref = refFor();
    await store.put(ref, SECRET);
    const raw = await readFile(filePath, 'utf8');
    expect(raw).not.toContain(SECRET);
    const document = await readDocument();
    expect(document.version).toBe(1);
    expect(Object.keys(document.entries)).toEqual([ref]);
    const ciphertext = document.entries[ref];
    expect(ciphertext).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(Buffer.from(ciphertext, 'base64').toString('utf8')).not.toContain(SECRET);
    expect(encryption.decrypt(Buffer.from(ciphertext, 'base64'))).toBe(SECRET);
  });

  it('leaves no temporary file behind after a write', async () => {
    await store.put(refFor(), SECRET);
    await expect(readdir(directory)).resolves.toEqual(['credentials.json']);
  });

  it('persists deletion and reports whether an entry existed', async () => {
    const ref = refFor();
    await store.put(ref, SECRET);
    await expect(store.delete(ref)).resolves.toBe(true);
    const reopened = new FileCredentialStore({ filePath, encryption });
    await expect(reopened.get(ref)).resolves.toBeUndefined();
    await expect(reopened.delete(ref)).resolves.toBe(false);
    expect((await readDocument()).entries).toEqual({});
  });

  it('rejects invalid input before touching storage', async () => {
    await expectFailure(store.put('credential:not-a-uuid', SECRET), 'VALIDATION_ERROR');
    await expectFailure(store.put(refFor(), ` ${SECRET}`), 'VALIDATION_ERROR');
    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('fails closed on corrupt JSON and preserves the file', async () => {
    const corrupted = '{"version":1,"entries":';
    await writeFile(filePath, corrupted, 'utf8');
    await expectFailure(store.get(refFor()), 'CREDENTIAL_UNAVAILABLE');
    await expectFailure(store.put(refFor(), SECRET), 'CREDENTIAL_UNAVAILABLE');
    await expect(readFile(filePath, 'utf8')).resolves.toBe(corrupted);
  });

  it('fails closed on an unsupported document version', async () => {
    const document = JSON.stringify({ version: 2, entries: {} });
    await writeFile(filePath, document, 'utf8');
    await expectFailure(store.put(refFor(), SECRET), 'CREDENTIAL_UNAVAILABLE');
    await expectFailure(store.delete(refFor()), 'CREDENTIAL_UNAVAILABLE');
    await expect(readFile(filePath, 'utf8')).resolves.toBe(document);
  });

  it('fails closed on invalid document shapes', async () => {
    const ref = refFor();
    for (const document of [
      { version: 1, entries: [] },
      { version: 1, entries: {}, extra: true },
      { version: 1 },
      { version: 1, entries: { [ref]: 42 } },
      { version: 1, entries: { 'credential:not-a-uuid': 'AAAA' } },
    ]) {
      const raw = JSON.stringify(document);
      await writeFile(filePath, raw, 'utf8');
      await expectFailure(store.get(ref), 'CREDENTIAL_UNAVAILABLE');
      await expect(readFile(filePath, 'utf8')).resolves.toBe(raw);
    }
  });

  it('fails closed on invalid base64 ciphertext', async () => {
    const ref = refFor();
    for (const ciphertext of ['%%%not-base64%%%', 'abc', 'Y2lwaG', '']) {
      await writeFile(
        filePath,
        JSON.stringify({ version: 1, entries: { [ref]: ciphertext } }),
        'utf8',
      );
      await expectFailure(store.get(ref), 'CREDENTIAL_UNAVAILABLE');
    }
  });

  it('fails closed when valid base64 does not decrypt', async () => {
    const ref = refFor();
    await writeFile(filePath, JSON.stringify({
      version: 1,
      entries: { [ref]: Buffer.from('forged-ciphertext').toString('base64') },
    }), 'utf8');
    await expectFailure(store.get(ref), 'CREDENTIAL_UNAVAILABLE');
    // Deletion needs no plaintext, so an unusable entry can still be removed.
    await expect(store.delete(ref)).resolves.toBe(true);
  });

  it('fails closed when encryption is unavailable', async () => {
    const ref = refFor();
    await store.put(ref, SECRET);
    const rawBefore = await readFile(filePath, 'utf8');
    encryption.available = false;
    const failure = await expectFailure(
      store.put(refFor(), SECRET),
      'CREDENTIAL_UNAVAILABLE',
    );
    expect(failure.message).toBe('The credential is unavailable.');
    await expectFailure(store.get(ref), 'CREDENTIAL_UNAVAILABLE');
    // A missing entry is reported as missing before encryption is consulted.
    await expect(store.get(refFor())).resolves.toBeUndefined();
    await expect(readFile(filePath, 'utf8')).resolves.toBe(rawBefore);
  });

  it('does not create a plaintext file when encryption is unavailable', async () => {
    encryption.available = false;
    await expectFailure(store.put(refFor(), SECRET), 'CREDENTIAL_UNAVAILABLE');
    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serializes concurrent puts without losing entries', async () => {
    const refs = [refFor(), refFor(), refFor()];
    await Promise.all(refs.map((ref, index) => store.put(ref, `${SECRET}-${index}`)));
    const reopened = new FileCredentialStore({ filePath, encryption });
    for (const [index, ref] of refs.entries()) {
      await expect(reopened.get(ref)).resolves.toBe(`${SECRET}-${index}`);
    }
    expect(Object.keys((await readDocument()).entries)).toHaveLength(refs.length);
  });

  it('serializes concurrent puts and deletes against one instance', async () => {
    const kept = refFor();
    const removed = refFor();
    const added = refFor();
    await store.put(kept, SECRET);
    await store.put(removed, SECRET);
    await Promise.all([store.delete(removed), store.put(added, 'sk-concurrent-test-value')]);
    const reopened = new FileCredentialStore({ filePath, encryption });
    await expect(reopened.get(kept)).resolves.toBe(SECRET);
    await expect(reopened.get(removed)).resolves.toBeUndefined();
    await expect(reopened.get(added)).resolves.toBe('sk-concurrent-test-value');
    expect(Object.keys((await readDocument()).entries)).toHaveLength(2);
  });
});