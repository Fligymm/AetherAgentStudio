import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { AuditError, AuditRepository } from '../src/electron/main/tools/audit-repository';
import { ContextAuthority } from '../src/electron/main/tools/trusted-context';
import { ExecutionJournalRepository, executionRequestHash } from '../src/electron/main/tools/execution-journal';
import { PolicyEngine } from '../src/electron/main/tools/policy-engine';
import { ReconciliationService } from '../src/electron/main/tools/reconciliation-service';
import { ToolExecutor } from '../src/electron/main/tools/tool-executor';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import type { CompletionPort } from '../src/electron/main/tools/tool-lifecycle';

const session = Object.freeze({});
const reconcileSession = Object.freeze({});
const authority = new ContextAuthority((candidate) => {
  if (candidate === session) return {
    subjectId: 'c1-effect-test', permissions: ['c1:effect'], approvalTools: [], approvalRisks: [],
  };
  if (candidate === reconcileSession) return {
    subjectId: 'c1-reconcile-test', permissions: ['tool:reconcile'], approvalTools: [], approvalRisks: [],
  };
  return undefined;
});
const context = authority.issue(session);
const requestId = '00000000-0000-4000-8000-000000000111';
const effectId = '00000000-0000-4000-8000-000000000222';
const inputSchema = z.strictObject({
  effectId: z.uuid(), value: z.string().min(1).max(100), delayMs: z.number().int().min(0).max(1000).optional(),
});
const outputSchema = z.strictObject({ effectId: z.uuid(), bytes: z.number().int().nonnegative() });

type Input = z.output<typeof inputSchema>;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function effectPath(directory: string, id: string): string { return join(directory, `${id}.json`); }

function createTool(directory: string, options: { delayBeforeCompleteMs?: number } = {}) {
  return {
    id: 'c1.effect', name: 'C1 effect', description: 'Controlled file effect for C1 evidence',
    inputSchema, outputSchema, projectOutput: (value: unknown) => value,
    riskLevel: 'low' as const, requiredPermissions: ['c1:effect'], requiresApproval: false, enabled: true,
    lifecycleReview: {
      tasks: 'One registered file-effect task', owner: 'C1 test fixture',
      rejection: 'Rejected task drains without success', cancellation: 'Cooperative AbortSignal before write',
      cleanup: 'No timers/listeners survive; file effect is idempotent by effectId',
      evidence: 'Journal + audit + real filesystem observation',
    },
    kind: 'async' as const,
    start: (input: Input, port: CompletionPort, signal: AbortSignal, tasks: { spawn: (run: () => Promise<void>, cleanup?: () => Promise<void> | void) => unknown }) => {
      void tasks.spawn(async () => {
        if (input.delayMs) await sleep(input.delayMs);
        if (signal.aborted) { port.fail(); port.quiescent(); return; }
        const text = JSON.stringify({ effectId: input.effectId, value: input.value });
        await writeFile(effectPath(directory, input.effectId), text, { flag: 'wx', encoding: 'utf8' });
        if (options.delayBeforeCompleteMs) await sleep(options.delayBeforeCompleteMs);
        port.complete({ effectId: input.effectId, bytes: Buffer.byteLength(text) });
        port.quiescent();
      }, () => undefined);
      return undefined;
    },
  };
}

let directory: string;
let effects: string;
let manager: DatabaseManager;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-c1-effect-'));
  effects = await mkdtemp(join(tmpdir(), 'aether-c1-effects-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
  await rm(effects, { recursive: true, force: true });
});

function fixture(tool = createTool(effects, { delayBeforeCompleteMs: 0 })) {
  const registry = new ToolRegistry();
  registry.register(tool as never);
  const journal = new ExecutionJournalRepository(manager);
  const audit = new AuditRepository(manager);
  const executor = new ToolExecutor(registry, new PolicyEngine(registry, authority), audit,
    undefined, journal, true);
  return { registry, journal, audit, executor };
}

const request = (overrides: Partial<Input> = {}) => ({
  toolId: 'c1.effect', requestId, context,
  input: { effectId, value: 'bounded effect', ...overrides },
});

describe('C1 real-effect closure fixture', () => {
  it('writes a real file effect and atomically commits journal + audit', async () => {
    const test = fixture();
    const result = await test.executor.execute(request());
    expect(result).toMatchObject({ status: 'succeeded', journalStatus: 'committed',
      externalOutcome: 'unknown', executionCompleted: true });
    await expect(readFile(effectPath(effects, effectId), 'utf8'))
      .resolves.toBe(JSON.stringify({ effectId, value: 'bounded effect' }));
    expect(test.journal.find(requestId)).toMatchObject({ state: 'committed' });
    expect(test.journal.find(requestId)?.result).toMatchObject({ effectId });
    expect(test.audit.findByRequestId(requestId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'EXECUTED', executionStatus: 'succeeded' }),
    ]));
  });

  it('does not write the effect when cancelled before the effect starts', async () => {
    const test = fixture(createTool(effects, { delayBeforeCompleteMs: 0 }));
    const controller = new AbortController();
    const pending = test.executor.execute(request({ delayMs: 200 }), { signal: controller.signal });
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_CANCELLED',
      externalOutcome: 'unknown', journalStatus: 'failed' });
    await expect(readFile(effectPath(effects, effectId), 'utf8')).rejects.toThrow();
  });

  it('does not report success when the effect exists but completion is timed out', async () => {
    const test = fixture(createTool(effects, { delayBeforeCompleteMs: 200 }));
    const result = await test.executor.execute(request(), { timeoutMs: 30 });
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_TIMED_OUT',
      externalOutcome: 'unknown', journalStatus: 'failed' });
    await expect(readFile(effectPath(effects, effectId), 'utf8')).resolves.toContain('bounded effect');
    expect(test.journal.find(requestId)?.state).toBe('failed');
  });

  it('closes a crashed post-effect intent with filesystem evidence', async () => {
    const journal = new ExecutionJournalRepository(manager);
    const hash = executionRequestHash('c1.effect', { effectId, value: 'bounded effect' },
      authority.verify(context)!);
    expect(journal.begin(requestId, 'c1.effect', hash)).toEqual({ status: 'started' });
    await writeFile(effectPath(effects, effectId),
      JSON.stringify({ effectId, value: 'bounded effect' }), 'utf8');
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const recovery = new ExecutionJournalRepository(manager);
    expect(recovery.recover()).toMatchObject({ status: 'RECONCILE_REQUIRED' });

    const audit = new AuditRepository(manager);
    const reconciliation = new ReconciliationService(manager, authority, recovery, audit);
    const result = reconciliation.reconcileOpenIntent({
      requestId, outcome: 'effect_present', source: 'filesystem_manifest',
      reference: effectId, observedAt: new Date().toISOString(),
      operator: 'c1-test',
    }, authority.issue(reconcileSession));
    expect(result).toMatchObject({ status: 'reconciled', outcome: 'effect_present',
      journalState: 'failed', reason: 'RECONCILED_EFFECT_PRESENT' });
    expect(recovery.find(requestId)).toMatchObject({ state: 'failed',
      reason: 'RECONCILED_EFFECT_PRESENT' });
    expect(audit.findByRequestId(requestId)).toContainEqual(expect.objectContaining({
      reason: 'RECONCILED_EFFECT_PRESENT', executionStatus: 'failed',
    }));
  });

  it('runs two independent real effects concurrently without cross-request replay', async () => {
    const test = fixture(createTool(effects, { delayBeforeCompleteMs: 0 }));
    const secondEffectId = '00000000-0000-4000-8000-000000000333';
    const secondRequestId = '00000000-0000-4000-8000-000000000444';
    const [first, second] = await Promise.all([
      test.executor.execute(request()),
      test.executor.execute({ toolId: 'c1.effect', requestId: secondRequestId, context,
        input: { effectId: secondEffectId, value: 'second effect' } }),
    ]);
    expect(first).toMatchObject({ status: 'succeeded', journalStatus: 'committed' });
    expect(second).toMatchObject({ status: 'succeeded', journalStatus: 'committed' });
    await expect(readFile(effectPath(effects, effectId), 'utf8')).resolves.toContain('bounded effect');
    await expect(readFile(effectPath(effects, secondEffectId), 'utf8')).resolves.toContain('second effect');
    expect(test.journal.find(requestId)?.state).toBe('committed');
    expect(test.journal.find(secondRequestId)?.state).toBe('committed');
  });

  it('does not turn a late completion after timeout into a second success', async () => {
    const test = fixture(createTool(effects, { delayBeforeCompleteMs: 150 }));
    const first = await test.executor.execute(request(), { timeoutMs: 25 });
    expect(first).toMatchObject({ status: 'failed', reason: 'EXECUTION_TIMED_OUT',
      journalStatus: 'failed' });
    await sleep(200);
    const second = await test.executor.execute(request());
    expect(second.status).toBe('failed');
    await expect(readFile(effectPath(effects, effectId), 'utf8')).resolves.toContain('bounded effect');
  });

  it('recovers an intent left by a real abrupt child process after the effect', async () => {
    const hash = executionRequestHash('c1.effect', { effectId, value: 'bounded effect' },
      authority.verify(context)!);
    const file = effectPath(effects, effectId);
    manager.close();
    const childCode = `
      import { DatabaseSync } from 'node:sqlite';
      import fs from 'node:fs';
      const [dbPath, effectFile, id, requestHash] = process.argv.slice(1);
      const db = new DatabaseSync(dbPath);
      const now = new Date().toISOString();
      db.prepare(\`INSERT INTO tool_execution_journal
        (request_id, tool_id, request_hash, state, result_json, reason, created_at, updated_at)
        VALUES (?, 'c1.effect', ?, 'intent', NULL, NULL, ?, ?)\`).run(id, requestHash, now, now);
      fs.writeFileSync(effectFile, JSON.stringify({ effectId: id, value: 'bounded effect' }));
      process.exit(7);
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', childCode,
      manager.databasePath, file, requestId, hash], { encoding: 'utf8' });
    expect(child.status).toBe(7);

    manager = new DatabaseManager(directory);
    await manager.initialize();
    const journal = new ExecutionJournalRepository(manager);
    expect(journal.recover()).toMatchObject({ status: 'RECONCILE_REQUIRED' });
    await expect(readFile(file, 'utf8')).resolves.toContain('bounded effect');
    const audit = new AuditRepository(manager);
    const reconciliation = new ReconciliationService(manager, authority, journal, audit);
    const result = reconciliation.reconcileOpenIntent({
      requestId, outcome: 'effect_present', source: 'filesystem_manifest',
      reference: effectId, observedAt: new Date().toISOString(), operator: 'c1-test',
    }, authority.issue(reconcileSession));
    expect(result).toMatchObject({ status: 'reconciled', reason: 'RECONCILED_EFFECT_PRESENT' });
  });

  it('rolls back the journal commit when the completion audit fails', async () => {
    const registry = new ToolRegistry();
    registry.register(createTool(effects) as never);
    const journal = new ExecutionJournalRepository(manager);
    const failingAudit = {
      record(event: { reason: string }): undefined {
        if (event.reason === 'EXECUTED') throw new AuditError();
        return undefined;
      },
    };
    const executor = new ToolExecutor(registry, new PolicyEngine(registry, authority),
      failingAudit, undefined, journal, true);
    const result = await executor.execute(request());
    expect(result).toMatchObject({ status: 'failed', reason: 'JOURNAL_FAILED_AFTER_EXECUTION',
      externalOutcome: 'unknown', executionCompleted: true, journalStatus: 'unknown' });
    await expect(readFile(effectPath(effects, effectId), 'utf8')).resolves.toContain('bounded effect');
    expect(journal.find(requestId)?.state).toBe('intent');
  });
});