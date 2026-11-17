import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from '../../../shared/configuration-fields.js';
import { RUN_PENDING_QUEUE_LIMIT } from '../../../shared/run.js';
import { modelToolChoiceSchema } from '../../../shared/model-invocation.js';
import type { DatabaseManager } from './database-manager.js';
import { DatabaseRepository, type DatabaseRow } from './repository.js';
import type { PendingTurnCipher } from './electron-pending-turn-cipher.js';

/**
 * Main-only durable store for one pending model turn per Run.
 *
 * SECURITY / PRIVACY: v9 stored prompt/protocol/tool input as plaintext. v10
 * stores the bounded payload only as a safeStorage ciphertext; legacy plaintext
 * rows are re-encrypted on first read. The payload holds the ordered queue of
 * calls for the waiting model turn, including per-call results needed to rebuild
 * the next prompt. No model response text is persisted.
 */
export const PENDING_TURN_LIMITS = Object.freeze({
  prompt: 4096,
  protocol: 1024,
  toolInputJson: 16384,
  resultJson: 2000,
  calls: RUN_PENDING_QUEUE_LIMIT,
  count: 100,
  ciphertext: 65536,
});

const toolIdSchema = z.string()
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u)
  .max(100);

/**
 * One queued call. `approvalId` is null for a zero-permission call that can run
 * only after every approval-required call in the same original turn has run.
 * `result` is the bounded JSON text kept so the prompt can be rebuilt in the
 * model's original call order after a restart.
 */
export const pendingCallSchema = z.strictObject({
  requestId: configurationIdSchema,
  toolId: toolIdSchema,
  toolInput: z.unknown(),
  approvalId: configurationIdSchema.nullable(),
  result: z.string().max(PENDING_TURN_LIMITS.resultJson).optional(),
});
export type PendingCall = z.infer<typeof pendingCallSchema>;

export const pendingTurnSchema = z.strictObject({
  runId: configurationIdSchema,
  kind: z.enum(['model', 'tool']).optional(),
  prompt: z.string().min(1).max(PENDING_TURN_LIMITS.prompt),
  protocol: z.string().max(PENDING_TURN_LIMITS.protocol),
  /** Ordered as the model emitted the calls; never reordered by approval order. */
  calls: z.array(pendingCallSchema).min(1).max(PENDING_TURN_LIMITS.calls),
  turnCount: z.number().int().min(0).max(PENDING_TURN_LIMITS.count),
  toolCallCount: z.number().int().min(0).max(PENDING_TURN_LIMITS.count),
  toolChoice: modelToolChoiceSchema.optional(),
  updatedAt: configurationTimestampSchema,
});
export type PendingTurn = z.infer<typeof pendingTurnSchema>;

/**
 * v9/v10 single-call payload shape. It is decoded for backward compatibility but
 * never written again: new rows always use the ordered `calls` queue.
 */
export const pendingTurnLegacySchema = z.strictObject({
  runId: configurationIdSchema,
  prompt: z.string().min(1).max(PENDING_TURN_LIMITS.prompt),
  protocol: z.string().max(PENDING_TURN_LIMITS.protocol),
  toolId: toolIdSchema,
  toolInput: z.unknown(),
  turnCount: z.number().int().min(0).max(PENDING_TURN_LIMITS.count),
  toolCallCount: z.number().int().min(0).max(PENDING_TURN_LIMITS.count),
  approvalId: configurationIdSchema,
  updatedAt: configurationTimestampSchema,
});
export type PendingTurnLegacy = z.infer<typeof pendingTurnLegacySchema>;

const pendingTurnInputSchema = z.union([pendingTurnSchema, pendingTurnLegacySchema]);
export type PendingTurnInput = z.infer<typeof pendingTurnInputSchema>;

/** Narrow port so the runtime never depends on SQLite details. */
export interface PendingTurnStore {
  save(turn: PendingTurn): void;
  get(runId: string): PendingTurn | undefined;
  delete(runId: string): boolean;
  /** Bounded, read-only discovery for Run/approval linkage. */
  list?(limit: number): PendingTurn[];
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

/**
 * Legacy rows bound the tool request id to the Run id (the old resume path
 * reused it). Keeping that mapping preserves already-pending approvals across
 * the upgrade.
 */
function legacyRequestId(runId: string): string {
  return runId;
}

function normalizeTurn(input: PendingTurnInput): PendingTurn {
  if ('calls' in input) return input;
  return {
    runId: input.runId,
    prompt: input.prompt,
    protocol: input.protocol,
    calls: [{
      requestId: legacyRequestId(input.runId),
      toolId: input.toolId,
      toolInput: input.toolInput,
      approvalId: input.approvalId,
    }],
    turnCount: input.turnCount,
    toolCallCount: input.toolCallCount,
    updatedAt: input.updatedAt,
  };
}

function encodePayload(turn: PendingTurn): string {
  const calls = turn.calls.map((call) => ({
    requestId: call.requestId,
    toolId: call.toolId,
    toolInput: JSON.parse(encodeToolInput(call.toolInput)) as unknown,
    approvalId: call.approvalId,
    ...(call.result === undefined ? {} : { result: call.result }),
  }));
  return JSON.stringify({
    ...(turn.kind === undefined ? {} : { kind: turn.kind }),
    prompt: turn.prompt,
    protocol: turn.protocol,
    calls,
    turnCount: turn.turnCount,
    toolCallCount: turn.toolCallCount,
    ...(turn.toolChoice === undefined ? {} : { toolChoice: turn.toolChoice }),
  });
}

/** First real approval, or the Run id as a UUID sentinel for a queue with none. */
function plaintextApprovalId(turn: PendingTurn): string {
  return turn.calls.find((call) => call.approvalId !== null)?.approvalId ?? turn.runId;
}

function decodeLegacy(row: DatabaseRow): PendingTurn {
  let toolInput: unknown;
  try {
    toolInput = JSON.parse(String(row.tool_input_json));
  } catch {
    throw new PendingTurnError('DATABASE_ERROR');
  }
  const parsed = pendingTurnLegacySchema.safeParse({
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
  return normalizeTurn(parsed.data);
}

function decodeEncrypted(row: DatabaseRow, cipher: PendingTurnCipher): PendingTurn {
  if (typeof row.payload_ciphertext !== 'string'
    || row.payload_ciphertext.length > PENDING_TURN_LIMITS.ciphertext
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
  const hasQueue = Object.prototype.hasOwnProperty.call(payload, 'calls');
  const parsed = hasQueue
    ? pendingTurnSchema.safeParse({
      ...payload, runId: row.run_id, updatedAt: row.updated_at,
    })
    : pendingTurnLegacySchema.safeParse({
      ...payload, runId: row.run_id, approvalId: row.approval_id,
      updatedAt: row.updated_at,
    });
  if (!parsed.success) throw new PendingTurnError('DATABASE_ERROR');
  const turn = normalizeTurn(parsed.data);
  // The plaintext columns are only a bounded index; the ciphertext stays the
  // authority. A mismatch means corruption or tampering, never "no pending".
  if (turn.calls[0]?.toolId !== row.tool_id
    || plaintextApprovalId(turn) !== row.approval_id
    || turn.turnCount !== row.turn_count
    || turn.toolCallCount !== row.tool_call_count) {
    throw new PendingTurnError('DATABASE_ERROR');
  }
  return turn;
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

  save(input: PendingTurnInput): void {
    const parsed = pendingTurnInputSchema.safeParse(input);
    if (!parsed.success) throw new PendingTurnError('VALIDATION_ERROR');
    const record = normalizeTurn(parsed.data);
    const payload = encodePayload(record);
    const ciphertext = this.access(() => this.cipher.encrypt(payload));
    if (ciphertext.length > PENDING_TURN_LIMITS.ciphertext) {
      throw new PendingTurnError('VALIDATION_ERROR');
    }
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
      record.runId, record.calls[0]!.toolId, record.turnCount, record.toolCallCount,
      plaintextApprovalId(record), record.updatedAt, ciphertext, this.cipher.version,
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

  /**
   * Bounded read-only view used only to map an approval id to its Run. It never
   * returns tool input; legacy plaintext rows are re-encrypted like `get` does.
   */
  list(limit = 20): PendingTurn[] {
    const parsed = z.number().int().min(1).max(50).safeParse(limit);
    if (!parsed.success) throw new PendingTurnError('VALIDATION_ERROR');
    return this.access(() => {
      const rows = this.query<DatabaseRow>(`SELECT * FROM agent_run_pending_turns
        ORDER BY updated_at DESC, run_id DESC LIMIT ?`, [parsed.data]);
      return rows.map((row) => {
        if (typeof row.payload_ciphertext === 'string') return decodeEncrypted(row, this.cipher);
        const legacy = decodeLegacy(row);
        this.save(legacy);
        return legacy;
      });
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
