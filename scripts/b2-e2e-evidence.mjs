import { Buffer } from 'node:buffer';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Reads only fixed persistence evidence from a temporary B2 E2E profile. It
 * deliberately returns booleans; prompts, responses and secrets never leave
 * the profile through this helper.
 */
export async function gatherPersistenceEvidence(profile, marker, secret) {
  const dataDirectory = join(profile, 'data');
  let databaseBytes = Buffer.alloc(0);
  let databaseExists = false;
  try {
    const entries = await readdir(dataDirectory, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.startsWith('aether.sqlite')) continue;
      databaseExists = true;
      databaseBytes = Buffer.concat([databaseBytes, await readFile(join(dataDirectory, entry.name))]);
    }
  } catch {
    // The caller asserts databaseExists; an absent directory is not a pass.
  }

  let credentialText = '';
  try {
    credentialText = await readFile(join(profile, 'credentials.json'), 'utf8');
  } catch {
    // No credential file means no plaintext was written to that path.
  }

  return {
    databaseExists,
    promptMarkerPersisted: databaseBytes.includes(Buffer.from(marker)),
    responsePersisted: databaseBytes.includes(Buffer.from('AETHER_OK')),
    plaintextCredentialPersisted: credentialText.includes(secret),
  };
}