import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import {
  mkdir, open, readFile, rename, unlink, type FileHandle,
} from 'node:fs/promises';
import { dirname } from 'node:path';
import { credentialRefSchema, credentialSecretSchema } from '../../../shared/model-provider.js';

/**
 * Encrypts credential values before they are persisted. Implementations must
 * not fall back to plaintext when encryption is unavailable.
 */
export interface EncryptionProvider {
  isAvailable(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

/** Main-only credential storage port. Only references ever leave this layer. */
export interface CredentialStore {
  put(ref: string, secret: string): Promise<void>;
  get(ref: string): Promise<string | undefined>;
  delete(ref: string): Promise<boolean>;
}

export type CredentialStoreErrorCode =
  | 'VALIDATION_ERROR'
  | 'CREDENTIAL_UNAVAILABLE'
  | 'INTERNAL_ERROR';

const ERROR_MESSAGES: Record<CredentialStoreErrorCode, string> = {
  VALIDATION_ERROR: 'The credential reference or secret is invalid.',
  CREDENTIAL_UNAVAILABLE: 'The credential is unavailable.',
  INTERNAL_ERROR: 'The credential operation could not be completed.',
};

/**
 * Fixed failure taxonomy for credential storage. Messages are constants and no
 * cause is retained, so neither a secret nor a filesystem path can surface
 * through an error chain.
 */
export class CredentialStoreError extends Error {
  constructor(readonly code: CredentialStoreErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'CredentialStoreError';
  }
}

function unavailable(): CredentialStoreError {
  return new CredentialStoreError('CREDENTIAL_UNAVAILABLE');
}

function parseRef(ref: string): string {
  const parsed = credentialRefSchema.safeParse(ref);
  if (!parsed.success) throw new CredentialStoreError('VALIDATION_ERROR');
  return parsed.data;
}

function parseSecret(secret: string): string {
  const parsed = credentialSecretSchema.safeParse(secret);
  if (!parsed.success) throw new CredentialStoreError('VALIDATION_ERROR');
  return parsed.data;
}

/**
 * In-memory store. Useful for tests and for composing a credential store when
 * no durable location is available; contents disappear with the process.
 */
export class MemoryCredentialStore implements CredentialStore {
  private readonly entries = new Map<string, string>();

  async put(ref: string, secret: string): Promise<void> {
    this.entries.set(parseRef(ref), parseSecret(secret));
  }

  async get(ref: string): Promise<string | undefined> {
    return this.entries.get(parseRef(ref));
  }

  async delete(ref: string): Promise<boolean> {
    return this.entries.delete(parseRef(ref));
  }
}

const DOCUMENT_VERSION = 1;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCanonicalBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) return false;
  const decoded = Buffer.from(value, 'base64');
  return decoded.length > 0 && decoded.toString('base64') === value;
}

function parseDocument(value: unknown): Map<string, string> {
  if (!isRecord(value)) throw unavailable();
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes('version') || !keys.includes('entries')) {
    throw unavailable();
  }
  if (value.version !== DOCUMENT_VERSION || !isRecord(value.entries)) throw unavailable();
  const entries = new Map<string, string>();
  for (const [ref, ciphertext] of Object.entries(value.entries)) {
    if (!credentialRefSchema.safeParse(ref).success
      || typeof ciphertext !== 'string' || !isCanonicalBase64(ciphertext)) {
      throw unavailable();
    }
    entries.set(ref, ciphertext);
  }
  return entries;
}

/**
 * Durable credential store backed by a single JSON document that holds only
 * base64 ciphertext. A corrupt, invalid or unsupported document fails closed
 * and is never silently reset or overwritten.
 */
export class FileCredentialStore implements CredentialStore {
  private readonly filePath: string;
  private readonly encryption: EncryptionProvider;
  private entries: Map<string, string> | undefined;
  // Operations on one instance run in submission order so concurrent writes
  // cannot lose entries through a stale read-modify-write cycle.
  private queue: Promise<unknown> = Promise.resolve();

  constructor({ filePath, encryption }: { filePath: string; encryption: EncryptionProvider }) {
    this.filePath = filePath;
    this.encryption = encryption;
  }

  put(ref: string, secret: string): Promise<void> {
    return this.serialize(async () => {
      const parsedRef = parseRef(ref);
      const parsedSecret = parseSecret(secret);
      const entries = await this.load();
      const ciphertext = this.encrypt(parsedSecret);
      const next = new Map(entries);
      next.set(parsedRef, ciphertext.toString('base64'));
      await this.persist(next);
      this.entries = next;
    });
  }

  get(ref: string): Promise<string | undefined> {
    return this.serialize(async () => {
      const parsedRef = parseRef(ref);
      const entries = await this.load();
      const ciphertext = entries.get(parsedRef);
      if (ciphertext === undefined) return undefined;
      return this.decrypt(ciphertext);
    });
  }

  delete(ref: string): Promise<boolean> {
    return this.serialize(async () => {
      const parsedRef = parseRef(ref);
      const entries = await this.load();
      if (!entries.has(parsedRef)) return false;
      const next = new Map(entries);
      next.delete(parsedRef);
      await this.persist(next);
      this.entries = next;
      return true;
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private isEncryptionAvailable(): boolean {
    try {
      return this.encryption.isAvailable();
    } catch {
      return false;
    }
  }

  private encrypt(secret: string): Buffer {
    if (!this.isEncryptionAvailable()) throw unavailable();
    let ciphertext: Buffer;
    try {
      ciphertext = this.encryption.encrypt(secret);
    } catch {
      throw unavailable();
    }
    if (!Buffer.isBuffer(ciphertext) || ciphertext.length === 0) throw unavailable();
    return ciphertext;
  }

  private decrypt(ciphertext: string): string {
    if (!this.isEncryptionAvailable()) throw unavailable();
    try {
      return this.encryption.decrypt(Buffer.from(ciphertext, 'base64'));
    } catch {
      throw unavailable();
    }
  }

  private async load(): Promise<Map<string, string>> {
    if (this.entries) return this.entries;
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.entries = new Map();
        return this.entries;
      }
      throw unavailable();
    }
    let document: unknown;
    try {
      document = JSON.parse(raw) as unknown;
    } catch {
      throw unavailable();
    }
    this.entries = parseDocument(document);
    return this.entries;
  }

  private async persist(entries: Map<string, string>): Promise<void> {
    const directory = dirname(this.filePath);
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    let handle: FileHandle | undefined;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      handle = await open(temporaryPath, 'wx', 0o600);
      const document = JSON.stringify({
        version: DOCUMENT_VERSION,
        entries: Object.fromEntries(entries),
      });
      await handle.writeFile(document, 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
      // On Windows rename replaces an existing target. If it fails, the
      // previous document is left untouched; only the temp file is removed.
      await rename(temporaryPath, this.filePath);
    } catch {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // Best effort cleanup of the descriptor.
        }
      }
      try {
        await unlink(temporaryPath);
      } catch {
        // Best effort cleanup of the temp file.
      }
      throw unavailable();
    }
  }
}