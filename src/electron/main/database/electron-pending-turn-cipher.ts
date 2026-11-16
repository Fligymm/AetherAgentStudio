import { Buffer } from 'node:buffer';
import { safeStorage } from 'electron';

export interface PendingTurnCipher {
  readonly version: string;
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

/**
 * Main-only at-rest cipher for the bounded pending-turn payload. safeStorage
 * uses the OS user profile key; it is not a replacement for a full database
 * encryption product, but removes plaintext prompt/tool input from SQLite.
 */
export class ElectronPendingTurnCipher implements PendingTurnCipher {
  readonly version = 'safe-storage-v1';

  encrypt(plaintext: string): string {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('PENDING_CIPHER_UNAVAILABLE');
    return safeStorage.encryptString(plaintext).toString('base64');
  }

  decrypt(ciphertext: string): string {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('PENDING_CIPHER_UNAVAILABLE');
    return safeStorage.decryptString(Buffer.from(ciphertext, 'base64'));
  }
}