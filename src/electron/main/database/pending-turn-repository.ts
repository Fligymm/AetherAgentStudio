import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from '../../../shared/configuration-fields.js';
import type { DatabaseManager } from './database-manager.js';
import { DatabaseRepository, type DatabaseRow } from './repository.js';

/**
 * Main-only durable store for one pending model turn per Run (migration v9).
 *
 * SECURITY / PRIVACY: the prompt, protocol and model-supplied tool input are
 * stored as local plaintext in the application SQLite database. The runtime
 * already keeps these values in memory; persisting them is what allows the
 * approval-resumed model loop to survive a Main restart. They stay bounded and
 * are deleted when the Run reaches any terminal state. No model response text
 * is persisted here or anywhere else.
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

function decode(row: DatabaseRow): PendingTurn {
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

export class PendingTurnRepository extends DatabaseRepository implements PendingTurnStore {
  constructor(manager: DatabaseManager) { super(manager); }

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
    this.access(() => this.execute(`INSERT INTO agent_run_pending_turns
      (run_id, prompt, protocol, tool_id, tool_input_json, turn_count, tool_call_count,
       approval_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        prompt = excluded.prompt, protocol = excluded.protocol, tool_id = excluded.tool_id,
        tool_input_json = excluded.tool_input_json, turn_count = excluded.turn_count,
        tool_call_count = excluded.tool_call_count, approval_id = excluded.approval_id,
        updated_at = excluded.updated_at`, [
      record.runId, record.prompt, record.protocol, record.toolId, toolInputJson,
      record.turnCount, record.toolCallCount, record.approvalId, record.updatedAt,
    ]));
  }

  get(runId: string): PendingTurn | undefined {
    const key = configurationIdSchema.safeParse(runId);
    if (!key.success) throw new PendingTurnError('VALIDATION_ERROR');
    return this.access(() => {
      const row = this.queryOne<DatabaseRow>(
        'SELECT * FROM agent_run_pending_turns WHERE run_id = ?', [key.data]);
      return row === undefined ? undefined : decode(row);
    });
  }

  delete(runId: string): boolean {
    const key = configurationIdSchema.safeParse(runId);
    if (!key.success) throw new PendingTurnError('VALIDATION_ERROR');
    return this.access(() => this.execute(
      'DELETE FROM agent_run_pending_turns WHERE run_id = ?', [key.data]).changes === 1);
  }
}