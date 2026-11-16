import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from '../../../shared/configuration-fields.js';
import type { DatabaseManager } from './database-manager.js';
import { DatabaseRepository, type DatabaseRow } from './repository.js';
import type { PendingTurnCipher } from './electron-pending-turn-cipher.js';

/**
 * Main-only durable store for one pending model turn per Run.
 *
 * SECURITY / PRIVACY: v9 stored prompt/protocol/tool input as plaintext. v10
 * stores the bounded payload only as a safeStorage ciphertext; legacy plaintext
 * rows are re-encrypted on first read. No model response text is persisted.
 */
export const PENDING_TURN_LIMITS = Object.freeze({
  prompt: 4096,
  protocol: 1024,
  toolInputJson: 16384,
  count: 100,
});

const toolIdSchema = z.string()
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u)
  .max(100);

export const pendingTurnSchema = z.strictObject({
  runId: configurationIdSchema,
  prompt: z.string().min(1).max(PENDING_TURN_LIMITS.prompt),
  protocol: z.string().max(PENDING_TURN_LIMITS.protocol),
  toolId: toolIdSchema,
  /** Model-supplied tool input; only bounded JSON is storable. */
  toolInput: z.unknown(),
  turnCount: z.number().int().min(0).max(PENDING_TURN_LIMITS.count),
  toolCallCount: z.number().int().min(0).max(PENDING_TURN_LIMITS.count),
  approvalId: configurationIdSchema,
  updatedAt: configurationTimestampSchema,
});
export type PendingTurn = z.infer<typeof pendingTurnSchema>;

/** Narrow port so the runtime never depends on SQLite details. */
export interface PendingTurnStore {
  save(turn: PendingTurn): void;
  get(runId: string): PendingTurn | undefined;
  delete(runId: string): boolean;
}

export type PendingTurnErrorCode = 'VALIDATION_ERROR' | 'DATABASE_ERROR';
export class PendingTurnError extends Error {
  constructor(readonly code: PendingTurnErrorCode) {
    super(code);
    this.name = 'PendingTurnError';
  }
}

function encodeToolInput(value: unknown): string {
  let text: string | undefined;
  try {
    const encoded: unknown = JSON.stringify(value);
    text = typeof encoded === 'string' ? encoded : undefined;
  } catch {
    text = undefined;
  }
  if (text === undefined || text.length > PENDING_TURN_LIMITS.toolInputJson) {
    throw new PendingTurnError('VALIDATION_ERROR');
  }
  return text;
}

function encodePayload(turn: PendingTurn, toolInputJson: string): string {
  return JSON.stringify({
    prompt: turn.prompt,
    protocol: turn.protocol,
    toolId: turn.toolId,
    toolInput: JSON.parse(toolInputJson),
    turnCount: turn.turnCount,
    toolCallCount: turn.toolCallCount,
  });
}

function decodeLegacy(row: DatabaseRow): PendingTurn {
  let toolInput: unknown;
  try {
    toolInput = JSON.parse(String(row.tool_input_json));
  } catch {
    throw new PendingTurnError('DATABASE_ERROR');
  }
  const parsed = pendingTurnSchema.safeParse({
    runId: row.run_id,
    prompt: row.prompt,
    protocol: row.protocol,
    toolId: row.tool_id,
    toolInput,
    turnCount: row.turn_count,
    toolCallCount: row.tool_call_count,
    approvalId: row.approval_id,
    updatedAt: row.updated_at,
  });
  if (!parsed.success) throw new PendingTurnError('DATABASE_ERROR');
  return parsed.data;
}

function decodeEncrypted(row: DatabaseRow, cipher: PendingTurnCipher): PendingTurn {
  if (typeof row.payload_ciphertext !== 'string' || row.payload_ciphertext.length > 65536
    || row.cipher_version !== cipher.version) throw new PendingTurnError('DATABASE_ERROR');
  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(cipher.decrypt(row.payload_ciphertext));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('payload');
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    throw new PendingTurnError('DATABASE_ERROR');
  }
  const parsed = pendingTurnSchema.safeParse({
    ...payload,
    runId: row.run_id,
    approvalId: row.approval_id,
    updatedAt: row.updated_at,
  });
  if (!parsed.success) throw new PendingTurnError('DATABASE_ERROR');
  if (parsed.data.toolId !== row.tool_id
    || parsed.data.turnCount !== row.turn_count
    || parsed.data.toolCallCount !== row.tool_call_count) {
    throw new PendingTurnError('DATABASE_ERROR');
  }
  return parsed.data;
}

export class PendingTurnRepository extends DatabaseRepository implements PendingTurnStore {
  constructor(manager: DatabaseManager, private readonly cipher: PendingTurnCipher) {
    super(manager);
  }

  private access<T>(operation: () => T): T {
    try {
      return operation();
    } catch (error) {
      if (error instanceof PendingTurnError) throw error;
      throw new PendingTurnError('DATABASE_ERROR');
    }
  }

  save(turn: PendingTurn): void {
    const parsed = pendingTurnSchema.safeParse(turn);
    if (!parsed.success) throw new PendingTurnError('VALIDATION_ERROR');
    const record = parsed.data;
    const toolInputJson = encodeToolInput(record.toolInput);
    const payload = encodePayload(record, toolInputJson);
    const ciphertext = this.access(() => this.cipher.encrypt(payload));
    if (ciphertext.length > 65536) throw new PendingTurnError('VALIDATION_ERROR');
    this.access(() => this.execute(`INSERT INTO agent_run_pending_turns
      (run_id, prompt, protocol, tool_id, tool_input_json, turn_count, tool_call_count,
       approval_id, updated_at, payload_ciphertext, cipher_version)
      VALUES (?, '[encrypted]', '', ?, '{}', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        prompt = excluded.prompt, protocol = excluded.protocol, tool_id = excluded.tool_id,
        tool_input_json = excluded.tool_input_json, turn_count = excluded.turn_count,
        tool_call_count = excluded.tool_call_count, approval_id = excluded.approval_id,
        updated_at = excluded.updated_at, payload_ciphertext = excluded.payload_ciphertext,
        cipher_version = excluded.cipher_version`, [
      record.runId, record.toolId, record.turnCount, record.toolCallCount,
      record.approvalId, record.updatedAt, ciphertext, this.cipher.version,
    ]));
  }

  get(runId: string): PendingTurn | undefined {
    const key = configurationIdSchema.safeParse(runId);
    if (!key.success) throw new PendingTurnError('VALIDATION_ERROR');
    return this.access(() => {
      const row = this.queryOne<DatabaseRow>(
        'SELECT * FROM agent_run_pending_turns WHERE run_id = ?', [key.data]);
      if (row === undefined) return undefined;
      if (typeof row.payload_ciphertext === 'string') return decodeEncrypted(row, this.cipher);
      const legacy = decodeLegacy(row);
      this.save(legacy);
      return legacy;
    });
  }

  pruneOrphans(): number {
    return this.access(() => Number(this.execute(`DELETE FROM agent_run_pending_turns
      WHERE NOT EXISTS (SELECT 1 FROM agent_runs
        WHERE agent_runs.id = agent_run_pending_turns.run_id
          AND agent_runs.status = 'awaiting_approval')`).changes));
  }

  delete(runId: string): boolean {
    const key = configurationIdSchema.safeParse(runId);
    if (!key.success) throw new PendingTurnError('VALIDATION_ERROR');
    return this.access(() => this.execute(
      'DELETE FROM agent_run_pending_turns WHERE run_id = ?', [key.data]).changes === 1);
  }
}