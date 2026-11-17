import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  agentRunSchema, isTerminalRunStatus, runEventSchema, runEventTypeSchema,
  runListRequestSchema, runPageSchema, type AgentRun, type RunDetail, type RunEventType,
  type RunListRequest, type RunPage, type RunStatus, type RunStopReason,
} from '../../../shared/run.js';
import { configurationIdSchema } from '../../../shared/configuration-fields.js';
import type { DatabaseManager } from './database-manager.js';
import { DatabaseRepository, type DatabaseRow } from './repository.js';

export type RunErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONFLICT' | 'DATABASE_ERROR';
export class RunError extends Error {
  constructor(readonly code: RunErrorCode) { super(code); this.name = 'RunError'; }
}

const runIdSchema = z.uuid();
const errorCodeSchema = z.string().regex(/^[A-Z0-9_]{1,80}$/u);
const summarySchema = z.string().max(240);

function now(): string { return new Date().toISOString(); }

function readRun(row: DatabaseRow): AgentRun {
  return agentRunSchema.parse({
    id: row.id,
    agentId: row.agent_id,
    agentVersion: row.agent_version,
    modelConfigId: row.model_config_id,
    status: row.status,
    stopReason: row.stop_reason ?? null,
    turnCount: row.turn_count,
    toolCallCount: row.tool_call_count,
    errorCode: row.error_code ?? null,
    approvalId: row.approval_id ?? null,
    toolRequestId: row.tool_request_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
  });
}

function readEvent(row: DatabaseRow) {
  return runEventSchema.parse({
    id: row.id,
    runId: row.run_id,
    sequence: row.sequence,
    type: row.type,
    summary: row.summary ?? null,
    createdAt: row.created_at,
  });
}

type FinishInput = {
  readonly status: Extract<RunStatus, 'succeeded' | 'failed' | 'cancelled' | 'timed_out'>;
  readonly stopReason: RunStopReason;
  readonly errorCode?: string;
  readonly turnCount?: number;
  readonly toolCallCount?: number;
};

/**
 * Main-only durable Run/Event store. It deliberately stores no prompt or model
 * response text: summaries are bounded and the runtime remains the owner of
 * transient content.
 */
export class RunRepository extends DatabaseRepository {
  constructor(manager: DatabaseManager) { super(manager); }

  private access<T>(operation: () => T): T {
    try { return operation(); }
    catch (error) {
      if (error instanceof RunError) throw error;
      throw new RunError('DATABASE_ERROR');
    }
  }

  private requireRun(id: string): AgentRun {
    const key = runIdSchema.safeParse(id);
    if (!key.success) throw new RunError('VALIDATION_ERROR');
    const row = this.queryOne<DatabaseRow>('SELECT * FROM agent_runs WHERE id = ?', [key.data]);
    if (!row) throw new RunError('NOT_FOUND');
    return readRun(row);
  }

  create(agentId: string): AgentRun {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success) throw new RunError('VALIDATION_ERROR');
    return this.access(() => this.transaction(() => {
      const agent = this.queryOne<DatabaseRow>(
        'SELECT version, model_config_id FROM agent_definitions WHERE id = ?', [key.data]);
      if (!agent) throw new RunError('NOT_FOUND');
      const id = randomUUID();
      const created = now();
      this.execute(`INSERT INTO agent_runs
        (id, agent_id, agent_version, model_config_id, status, stop_reason,
         turn_count, tool_call_count, error_code, created_at, updated_at, started_at, finished_at)
        VALUES (?, ?, ?, ?, 'queued', NULL, 0, 0, NULL, ?, ?, NULL, NULL)`, [
        id, key.data, agent.version, agent.model_config_id, created, created,
      ]);
      this.execute(`INSERT INTO agent_run_events
        (id, run_id, sequence, type, summary, created_at) VALUES (?, ?, 0, 'run_created', NULL, ?)`,
      [randomUUID(), id, created]);
      return this.requireRun(id);
    }));
  }

  start(id: string): AgentRun {
    return this.access(() => this.transaction(() => {
      const run = this.requireRun(id);
      if (run.status !== 'queued') throw new RunError('CONFLICT');
      const at = now();
      const changed = this.execute(`UPDATE agent_runs
        SET status = 'running', started_at = ?, updated_at = ?
        WHERE id = ? AND status = 'queued'`, [at, at, run.id]);
      if (changed.changes !== 1) throw new RunError('CONFLICT');
      this.insertEvent(run.id, 'run_started', null, at);
      return this.requireRun(run.id);
    }));
  }

  awaitApproval(id: string, approvalId?: string, toolRequestId?: string): AgentRun {
    const approval = approvalId === undefined ? null : z.uuid().safeParse(approvalId);
    const request = toolRequestId === undefined ? null : z.uuid().safeParse(toolRequestId);
    if ((approval !== null && !approval.success) || (request !== null && !request.success)) {
      throw new RunError('VALIDATION_ERROR');
    }
    return this.access(() => this.transaction(() => {
      const run = this.requireRun(id);
      if (run.status !== 'running') throw new RunError('CONFLICT');
      const at = now();
      const changed = this.execute(`UPDATE agent_runs
        SET status = 'awaiting_approval', approval_id = ?, tool_request_id = ?, updated_at = ?
        WHERE id = ? AND status = 'running'`,
      [approval === null ? null : approval.data, request === null ? null : request.data, at, run.id]);
      if (changed.changes !== 1) throw new RunError('CONFLICT');
      this.insertEvent(run.id, 'approval_requested', null, at);
      return this.requireRun(run.id);
    }));
  }

  resolveApproval(id: string, approved: boolean, summary?: string): AgentRun {
    return this.access(() => this.transaction(() => {
      const run = this.requireRun(id);
      if (run.status !== 'awaiting_approval') throw new RunError('CONFLICT');
      const at = now();
      const text = summary === undefined ? null : summarySchema.parse(summary);
      if (approved) {
        const changed = this.execute(`UPDATE agent_runs
          SET status = 'running', updated_at = ?
          WHERE id = ? AND status = 'awaiting_approval'`, [at, run.id]);
        if (changed.changes !== 1) throw new RunError('CONFLICT');
        this.insertEvent(run.id, 'approval_resolved', text ?? 'approved', at);
        return this.requireRun(run.id);
      }
      const changed = this.execute(`UPDATE agent_runs
        SET status = 'failed', stop_reason = 'approval_denied', updated_at = ?, finished_at = ?
        WHERE id = ? AND status = 'awaiting_approval'`, [at, at, run.id]);
      if (changed.changes !== 1) throw new RunError('CONFLICT');
      this.insertEvent(run.id, 'approval_resolved', text ?? 'denied', at);
      this.insertEvent(run.id, 'run_failed', 'approval_denied', at);
      return this.requireRun(run.id);
    }));
  }

  appendEvent(id: string, type: RunEventType, summary?: string): void {
    const parsedType = runEventTypeSchema.safeParse(type);
    const parsedSummary = summary === undefined ? null : summarySchema.safeParse(summary);
    if (!parsedType.success || (parsedSummary !== null && !parsedSummary.success)) {
      throw new RunError('VALIDATION_ERROR');
    }
    this.access(() => this.transaction(() => {
      const run = this.requireRun(id);
      if (isTerminalRunStatus(run.status)) throw new RunError('CONFLICT');
      this.insertEvent(run.id, parsedType.data,
        parsedSummary === null ? null : parsedSummary.data, now());
    }));
  }

  updateProgress(id: string, turnCount: number, toolCallCount: number): AgentRun {
    return this.access(() => this.transaction(() => {
      const run = this.requireRun(id);
      if (isTerminalRunStatus(run.status)) throw new RunError('CONFLICT');
      if (!Number.isSafeInteger(turnCount) || turnCount < 0 || turnCount > 100
        || !Number.isSafeInteger(toolCallCount) || toolCallCount < 0 || toolCallCount > 100) {
        throw new RunError('VALIDATION_ERROR');
      }
      const at = now();
      this.execute(`UPDATE agent_runs SET turn_count = ?, tool_call_count = ?, updated_at = ?
        WHERE id = ?`, [turnCount, toolCallCount, at, run.id]);
      return this.requireRun(run.id);
    }));
  }

  /**
 * Cancel every active Run for an Agent. Used when the Agent is deleted so no
 * queued/running/awaiting run can continue against a removed definition.
 */
cancelActiveForAgent(agentId: string): readonly string[] {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success) throw new RunError('VALIDATION_ERROR');
    return this.access(() => this.transaction(() => {
      const rows = this.query<DatabaseRow>(`SELECT id FROM agent_runs
        WHERE agent_id = ? AND status IN ('queued','running','awaiting_approval')
        ORDER BY created_at ASC, id ASC`, [key.data]);
      const at = now();
      for (const row of rows) {
        const id = configurationIdSchema.parse(row.id);
        const changed = this.execute(`UPDATE agent_runs SET status = 'cancelled',
          stop_reason = 'cancelled', updated_at = ?, finished_at = ?
          WHERE id = ? AND status IN ('queued','running','awaiting_approval')`, [at, at, id]);
        if (changed.changes !== 1) throw new RunError('CONFLICT');
        this.insertEvent(id, 'run_cancelled', 'cancelled', at);
      }
      return rows.map((row) => configurationIdSchema.parse(row.id));
    }));
  }

  finish(id: string, input: FinishInput): AgentRun {
    const parsed = z.strictObject({
      status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']),
      stopReason: z.enum(['completed', 'failed', 'cancelled', 'timed_out', 'max_iterations',
        'policy_denied', 'approval_denied', 'approval_expired', 'error']),
      errorCode: errorCodeSchema.optional(),
      turnCount: z.number().int().min(0).max(100).optional(),
      toolCallCount: z.number().int().min(0).max(100).optional(),
    }).safeParse(input);
    if (!parsed.success) throw new RunError('VALIDATION_ERROR');
    return this.access(() => this.transaction(() => {
      const run = this.requireRun(id);
      if (isTerminalRunStatus(run.status)) throw new RunError('CONFLICT');
      const at = now();
      const changed = this.execute(`UPDATE agent_runs SET status = ?, stop_reason = ?,
        error_code = ?, turn_count = COALESCE(?, turn_count),
        tool_call_count = COALESCE(?, tool_call_count), updated_at = ?, finished_at = ?
        WHERE id = ? AND status IN ('queued','running','awaiting_approval')`, [
        parsed.data.status, parsed.data.stopReason, parsed.data.errorCode ?? null,
        parsed.data.turnCount ?? null, parsed.data.toolCallCount ?? null, at, at, run.id,
      ]);
      if (changed.changes !== 1) throw new RunError('CONFLICT');
      this.insertEvent(run.id, parsed.data.status === 'succeeded' ? 'run_finished'
        : parsed.data.status === 'cancelled' ? 'run_cancelled' : 'run_failed',
      parsed.data.stopReason, at);
      return this.requireRun(run.id);
    }));
  }

  get(id: string): AgentRun {
    return this.access(() => this.requireRun(id));
  }

  detail(id: string): RunDetail {
    return this.access(() => {
      const run = this.requireRun(id);
      const rows = this.query<DatabaseRow>(`SELECT * FROM agent_run_events
        WHERE run_id = ? ORDER BY sequence ASC LIMIT 1001`, [run.id]);
      if (rows.length > 1000) throw new RunError('DATABASE_ERROR');
      return { run, events: rows.map(readEvent) };
    });
  }

  list(input: RunListRequest): RunPage {
    const parsed = runListRequestSchema.safeParse(input);
    if (!parsed.success) throw new RunError('VALIDATION_ERROR');
    const request = parsed.data;
    return this.access(() => {
      const clauses: string[] = [];
      const values: unknown[] = [];
      if (request.agentId !== undefined) { clauses.push('agent_id = ?'); values.push(request.agentId); }
      if (request.status !== undefined) { clauses.push('status = ?'); values.push(request.status); }
      if (request.beforeCreatedAt !== undefined && request.beforeId !== undefined) {
        clauses.push('(created_at < ? OR (created_at = ? AND id < ?))');
        values.push(request.beforeCreatedAt, request.beforeCreatedAt, request.beforeId);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = this.query<DatabaseRow>(`SELECT * FROM agent_runs ${where}
        ORDER BY created_at DESC, id DESC LIMIT ?`, [...values, request.limit + 1] as never);
      const items = rows.slice(0, request.limit).map(readRun);
      const last = rows.length > request.limit ? items[items.length - 1] : undefined;
      return runPageSchema.parse({
        items,
        next: last === undefined ? null : { createdAt: last.createdAt, id: last.id },
      });
    });
  }

  private insertEvent(runId: string, type: RunEventType, summary: string | null, at: string): void {
    const row = this.queryOne<DatabaseRow>(`SELECT COALESCE(MAX(sequence), -1) AS last
      FROM agent_run_events WHERE run_id = ?`, [runId]);
    const sequence = Number(row?.last ?? -1) + 1;
    if (!Number.isSafeInteger(sequence) || sequence > 100000)
      throw new RunError('DATABASE_ERROR');
    this.execute(`INSERT INTO agent_run_events
      (id, run_id, sequence, type, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [randomUUID(), runId, sequence, type, summary, at]);
  }
}