import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ApprovalService } from '../src/electron/main/tools/approval-service';
import { PolicyEngine } from '../src/electron/main/tools/policy-engine';
import { requestHash } from '../src/electron/main/tools/approval-binding';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import { authority, context, approver } from './helpers/tool-authority';

describe('ApprovalService', () => {
  let directory: string;
  let manager: DatabaseManager;
  let service: ApprovalService;
  let policy: PolicyEngine;
  let now: number;
  const binding = () => ({ requestId: randomUUID(), toolId: 'echo', input: { value: ' ok ' }, context });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-approval-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const registry = new ToolRegistry();
    for (const id of ['echo', 'other']) registry.register({
      id, name: 'Echo', description: 'Test', inputSchema: z.strictObject({ value: z.string().trim() }),
      outputSchema: z.unknown(), projectOutput: () => null,
      riskLevel: 'medium', requiredPermissions: ['read'], requiresApproval: true, enabled: true,
      kind: 'sync', run: (input) => input,
      lifecycleReview: { tasks: 'None', owner: 'Approval test', rejection: 'No promises',
        cancellation: 'Not supported', cleanup: 'None', evidence: 'Pure echo fixture; service never invokes it' },
    });
    policy = new PolicyEngine(registry, authority);
    now = Date.now();
    service = new ApprovalService(manager, policy, () => now);
  });
  afterEach(async () => {
    manager.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('creates a pending normalized binding without storing raw parameters or identity', () => {
    const request = binding();
    const record = service.create(request);
    expect(record).toMatchObject({
      requestId: request.requestId, toolId: 'echo', status: 'pending',
      requestHash: requestHash('echo', { value: 'ok' }), resolvedAt: null, consumedAt: null,
    });
    expect(JSON.stringify(record)).not.toContain('agent-1');
    expect(service.get(record.id)).toEqual(record);
  });

  it('allows only pending -> approved/denied -> consumed (approved only)', () => {
    const request = binding();
    const record = service.create(request);
    expect(service.consume(record.id, request)).toBe(false);
    expect(service.resolve(record.id, 'approved', approver)).toBe(true);
    expect(service.resolve(record.id, 'denied', approver)).toBe(false);
    expect(service.consume(record.id, request)).toBe(true);
    expect(service.consume(record.id, request)).toBe(false);
    expect(service.resolve(record.id, 'approved', approver)).toBe(false);
    expect(service.get(record.id)).toMatchObject({ status: 'consumed', consumedAt: new Date(now).toISOString() });
    expect(() => service.resolve(record.id, 'consumed' as never)).toThrow('APPROVAL_UNAVAILABLE');
  });

  it('binds agent and run ids for v2 approvals', () => {
    const agentId = randomUUID();
    const runId = randomUUID();
    const request = { ...binding(), agentId, runId };
    const record = service.create(request);
    expect(record).toMatchObject({ bindingVersion: 2 });
    service.resolve(record.id, 'approved', approver);
    expect(service.consume(record.id, { ...request, runId: randomUUID() })).toBe(false);
    expect(service.consume(record.id, { ...request, agentId: randomUUID() })).toBe(false);
    expect(service.consume(record.id, request)).toBe(true);
  });

  it('rolls back consumption when the journal effect throws', () => {
    const request = binding();
    const record = service.create(request);
    service.resolve(record.id, 'approved', approver);
    expect(() => service.consumeWith(record.id, request, () => {
      throw new Error('JOURNAL_FAILED');
    })).toThrow('APPROVAL_UNAVAILABLE');
    expect(service.get(record.id)?.status).toBe('approved');
    expect(service.consume(record.id, request)).toBe(true);
  });

  it('never consumes denied records', () => {
    const request = binding();
    const record = service.create(request);
    expect(service.resolve(record.id, 'denied', approver)).toBe(true);
    expect(service.resolve(record.id, 'approved', approver)).toBe(false);
    expect(service.consume(record.id, request)).toBe(false);
  });

  it.each(['pending', 'approved'] as const)('expires %s records at the exact deadline', (status) => {
    const request = binding();
    const record = service.create(request, 100);
    if (status === 'approved') service.resolve(record.id, 'approved', approver);
    now += 100;
    expect(service.consume(record.id, request)).toBe(false);
    expect(service.resolve(record.id, 'approved', approver)).toBe(false);
    expect(service.get(record.id)?.status).toBe('expired');
  });

  it('rejects tool, parameter, request, identity, actor, and permission mismatches', () => {
    const request = binding();
    const record = service.create(request);
    service.resolve(record.id, 'approved', approver);
    for (const changed of [
      { ...request, toolId: 'other' },
      { ...request, input: { value: 'changed' } },
      { ...request, requestId: randomUUID() },
      { ...request, context: { ...context, agentId: 'agent-2' } },
      { ...request, context: { ...context, actor: 'system' } },
      { ...request, context: { ...context, permissions: ['read', 'write'] } },
    ]) expect(service.consume(record.id, changed)).toBe(false);
    expect(service.get(record.id)?.status).toBe('approved');
    expect(service.consume(record.id, { ...request, input: { value: 'ok' } })).toBe(true);
  });

  it('canonicalizes nested key order while rejecting non-JSON or excessive data', () => {
    expect(requestHash('echo', { b: 2, a: { y: 1, x: 0 } }))
      .toBe(requestHash('echo', { a: { x: 0, y: 1 }, b: 2 }));
    expect(() => requestHash('echo', { value: undefined })).toThrow();
    expect(() => requestHash('echo', { value: 'x'.repeat(65537) })).toThrow();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => requestHash('echo', cycle)).toThrow();
  });

  it('requires a subject and refuses forged flags or approvals', () => {
    for (const invalid of [
      { actor: 'agent', permissions: ['read'] },
      { ...context, approved: true },
      { ...context, approvals: [{ status: 'approved' }] },
    ]) expect(() => service.create({ ...binding(), context: invalid })).toThrow('APPROVAL_UNAVAILABLE');
  });

  it('rejects changed normalization, missing permissions, invalid lifetimes and creation write failure', () => {
    const request = binding();
    expect(() => service.create({ ...request, expectedInputHash: '0'.repeat(64) })).toThrow('APPROVAL_UNAVAILABLE');
    expect(() => service.create({ ...request, context: { ...context, permissions: [] } })).toThrow('APPROVAL_UNAVAILABLE');
    for (const ttl of [0, -1, 3600001, NaN]) expect(() => service.create(request, ttl)).toThrow('APPROVAL_UNAVAILABLE');
    manager.getConnection().exec('PRAGMA query_only = ON');
    expect(() => service.create(request)).toThrow('APPROVAL_UNAVAILABLE');
    manager.getConnection().exec('PRAGMA query_only = OFF');
    expect(manager.getConnection().prepare('SELECT COUNT(*) AS count FROM tool_approvals').get())
      .toEqual({ count: 0 });
  });

  it('rejects policy-version drift and inconsistent normalized execution input', () => {
    const request = binding();
    const record = service.create(request);
    service.resolve(record.id, 'approved', approver);
    expect(service.consume(record.id, { ...request, expectedInputHash: '0'.repeat(64) })).toBe(false);
    manager.getConnection().prepare('UPDATE tool_approvals SET policy_version = ? WHERE id = ?')
      .run('old-policy', record.id);
    expect(service.consume(record.id, request)).toBe(false);
    expect(service.get(record.id)?.status).toBe('approved');
  });

  it('uses the SQLite clock to reject expiry even if the application captured an earlier time', async () => {
    const request = binding();
    const record = service.create(request, 200);
    expect(service.resolve(record.id, 'approved', approver)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 220));
    // The injected application clock is intentionally still before expiry.
    expect(service.consume(record.id, request)).toBe(false);
  });

  it('persists state over close/reopen and across service instances', async () => {
    const request = binding();
    const record = service.create(request);
    service.resolve(record.id, 'approved', approver);
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const reopened = new ApprovalService(manager, policy);
    expect(reopened.get(record.id)?.status).toBe('approved');
    expect(reopened.consume(record.id, request)).toBe(true);
    expect(new ApprovalService(manager, policy).consume(record.id, request)).toBe(false);
  });

  it('allows only one of two concurrent Main callers to consume', async () => {
    const request = binding();
    const record = service.create(request);
    service.resolve(record.id, 'approved', approver);
    const second = new DatabaseManager(directory);
    await second.initialize();
    try {
      const other = new ApprovalService(second, policy);
      const results = await Promise.all([
        Promise.resolve().then(() => service.consume(record.id, request)),
        Promise.resolve().then(() => other.consume(record.id, request)),
      ]);
      expect(results.sort()).toEqual([false, true]);
    } finally { second.close(); }
  });

  it('atomically consumes across truly simultaneous SQLite writer connections', async () => {
    const request = binding();
    const record = service.create(request);
    service.resolve(record.id, 'approved', approver);
    const gate = new SharedArrayBuffer(4);
    const workers = [0, 1].map(() => new Worker(`
      const { workerData, parentPort } = require('node:worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(workerData.path, { timeout: 5000 });
      parentPort.postMessage('ready');
      Atomics.wait(new Int32Array(workerData.gate), 0, 0);
      const r = workerData.record;
      const result = db.prepare(
        "UPDATE tool_approvals SET status = 'consumed', consumed_at = ? WHERE id = ? AND request_id = ? AND tool_id = ? AND request_hash = ? AND context_hash = ? AND policy_version = ? AND status = 'approved' AND expires_at > ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
      ).run(workerData.now, r.id, r.requestId, r.toolId, r.requestHash, r.contextHash, r.policyVersion, workerData.now);
      db.close();
      parentPort.postMessage(Number(result.changes));
    `, { eval: true, workerData: { path: manager.databasePath, gate, record, now: new Date(now).toISOString() } }));
    try {
      const readiness = workers.map((worker) => new Promise<void>((resolve, reject) => {
        worker.once('message', () => resolve());
        worker.once('error', reject);
      }));
      await Promise.all(readiness);
      const results = workers.map((worker) => new Promise<number>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      }));
      Atomics.store(new Int32Array(gate), 0, 1);
      Atomics.notify(new Int32Array(gate), 0);
      expect((await Promise.all(results)).sort()).toEqual([0, 1]);
      expect(service.consume(record.id, request)).toBe(false);
    } finally { await Promise.all(workers.map((worker) => worker.terminate())); }
  });

  it('never authorizes when persistence fails or the database is closed', () => {
    const request = binding();
    const record = service.create(request);
    manager.getConnection().exec(`CREATE TRIGGER fail_approval BEFORE UPDATE ON tool_approvals
      BEGIN SELECT RAISE(ABORT, 'secret internal failure'); END`);
    expect(() => service.resolve(record.id, 'approved', approver)).toThrow('APPROVAL_UNAVAILABLE');
    expect(service.get(record.id)?.status).toBe('pending');
    manager.getConnection().exec('DROP TRIGGER fail_approval');
    service.resolve(record.id, 'approved', approver);
    const statement = vi.spyOn(manager, 'getConnection').mockImplementation(() => { throw new Error('secret'); });
    expect(() => service.consume(record.id, request)).toThrow('APPROVAL_UNAVAILABLE');
    statement.mockRestore();
    expect(service.get(record.id)?.status).toBe('approved');
    manager.close();
    expect(() => service.consume(record.id, request)).toThrow('APPROVAL_UNAVAILABLE');
    expect(() => service.create(request)).toThrow('APPROVAL_UNAVAILABLE');
  });
});
