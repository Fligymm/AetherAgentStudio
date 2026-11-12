import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import {
  CredentialStoreError, FileCredentialStore, type EncryptionProvider,
} from './credential-store.js';

/**
 * EncryptionProvider backed by Electron `safeStorage`, which delegates to the
 * OS credential protection facility (macOS Keychain, Windows DPAPI, or the
 * configured libsecret/kwallet backend on Linux).
 *
 * Every failure is mapped to the fixed CREDENTIAL_UNAVAILABLE code so raw
 * `safeStorage` errors (and anything they might carry) never escape.
 */
export class ElectronSafeStorageEncryption implements EncryptionProvider {
  isAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  encrypt(value: string): Buffer {
    if (!this.isAvailable()) throw new CredentialStoreError('CREDENTIAL_UNAVAILABLE');
    try {
      return safeStorage.encryptString(value);
    } catch {
      throw new CredentialStoreError('CREDENTIAL_UNAVAILABLE');
    }
  }

  decrypt(value: Buffer): string {
    if (!this.isAvailable()) throw new CredentialStoreError('CREDENTIAL_UNAVAILABLE');
    try {
      return safeStorage.decryptString(value);
    } catch {
      throw new CredentialStoreError('CREDENTIAL_UNAVAILABLE');
    }
  }
}

/**
 * Creates the file-backed credential store under Electron's user-data
 * directory.
 *
 * Call this only after the application is ready: `app.getPath('userData')`
 * is not reliable before `app.whenReady()` resolves, and `safeStorage` needs
 * its OS backend initialized. Ciphertext is OS-protected, but
 * `credentials.json` is still a local artifact owned by the user's profile;
 * treat it as sensitive and never copy it into normal configuration, logs, or
 * renderer data.
 */
export function createElectronCredentialStore(filePath?: string): FileCredentialStore {
  return new FileCredentialStore({
    filePath: filePath ?? join(app.getPath('userData'), 'credentials.json'),
    encryption: new ElectronSafeStorageEncryption(),
  });
}