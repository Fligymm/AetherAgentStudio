import type { DatabaseManager } from './database/database-manager.js';
import { DatabaseError } from './database/database-errors.js';
import { createToolRuntime, type ToolRuntime } from './tools/runtime.js';

/**
 * Main startup boundary for database initialization and tool-runtime recovery.
 *
 * Extracted from main.ts so the fail-closed startup contract can be tested
 * without Electron. Window creation remains in main.ts and only runs after
 * this function returns `status: 'ready'`.
 */
export interface StartupHooks {
  /** Runs after the database is ready and before the tool runtime is created. */
  readonly onDatabaseReady: (manager: DatabaseManager) => void;
  readonly quit: () => void;
  readonly warn: (message: string) => void;
  readonly error: (message: string) => void;
}

export type StartupResult =
  | { readonly status: 'ready'; readonly toolRuntime: ToolRuntime }
  | {
    readonly status: 'quit';
    readonly reason: 'DATABASE_INIT_FAILED' | 'JOURNAL_RECOVERY_FAILED';
  };

export async function runStartup(
  manager: DatabaseManager,
  hooks: StartupHooks,
): Promise<StartupResult> {
  try {
    await manager.initialize();
  } catch (error) {
    const reason = error instanceof DatabaseError ? error.reason : 'UNKNOWN';
    hooks.error(`Database initialization failed: ${reason}`);
    // There is no window to trigger the normal all-windows-closed path.
    // Explicitly enter Electron's normal quit lifecycle so the connection
    // cleanup handler still runs and the process cannot remain resident.
    hooks.quit();
    return { status: 'quit', reason: 'DATABASE_INIT_FAILED' };
  }

  hooks.onDatabaseReady(manager);

  const toolRuntime = createToolRuntime(manager, { builtins: true });
  let recovery: ReturnType<ToolRuntime['recover']>;
  try {
    recovery = toolRuntime.recover();
  } catch {
    // A corrupt journal must not be treated as an empty journal or replayed.
    hooks.error('Tool journal recovery failed');
    hooks.quit();
    return { status: 'quit', reason: 'JOURNAL_RECOVERY_FAILED' };
  }
  if (recovery.status === 'RECONCILE_REQUIRED') {
    // C1 effects have an independent filesystem observation path. Reconcile
    // only those intents; no effect is replayed and all other intents remain open.
    try {
      const c1Recovery = await toolRuntime.recoverC1Effects();
      if (c1Recovery.status === 'C1_RECOVERED') {
        hooks.warn(`C1 effect recovery closed ${c1Recovery.results.length} intent(s)`);
      }
    } catch {
      hooks.warn('C1 effect recovery failed; intents remain open');
    }
    // Open intents may have produced external effects; never replay automatically.
    hooks.warn(`Tool journal has ${recovery.intents.length} open intent(s); manual reconciliation required`);
  }
  return { status: 'ready', toolRuntime };
}