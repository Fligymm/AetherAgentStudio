import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ApprovalService } from '../src/electron/main/tools/approval-service';
import { AuditRepository } from '../src/electron/main/tools/audit-repository';
import { ExecutionJournalRepository } from '../src/electron/main/tools/execution-journal';
import { PolicyEngine } from '../src/electron/main/tools/policy-engine';
import { ToolExecutor } from '../src/electron/main/tools/tool-executor';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import { ContextAuthority } from '../src/electron/main/tools/trusted-context';
import {
  registerWorkspaceWriteTools,
} from '../src/electron/main/tools/builtin/workspace-write';

let directory: string;
let manager: DatabaseManager;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-stage2-approval-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function fixture() {
  const agentSession = Object.freeze({ kind: 'agent-session' });
  const approverSession = Object.freeze({ kind: 'approver-session' });
  const authority = new ContextAuthority((session) => session === agentSession ? {
    subjectId: 'agent:stage2', permissions: ['workspace:write'],
    approvalTools: [], approvalRisks: [],
  } : session === approverSession ? {
    subjectId: 'main-approval', permissions: [],
    approvalTools: ['workspace.write-file', 'workspace.mkdir'],
    approvalRisks: ['medium'],
  } : undefined);
  const registry = new ToolRegistry();
  registerWorkspaceWriteTools(registry, { root: directory });
  const policy = new PolicyEngine(registry, authority);
  const audit = new AuditRepository(manager);
  const journal = new ExecutionJournalRepository(manager);
  const approvals = new ApprovalService(manager, policy);
  const executor = new ToolExecutor(registry, policy, audit, approvals, journal, true);
  return { authority, agentContext: authority.issue(agentSession),
    approverContext: authority.issue(approverSession), approvals, executor, journal };
}

describe('Stage2 write approval end-to-end', () => {
  it('requires approval, previews path/bytes and creates once', async () => {
    const test = fixture();
    const request = { toolId: 'workspace.write-file', input: { path: 'note.txt', content: 'hello' },
      context: test.agentContext, requestId: randomUUID(), agentId: randomUUID(), runId: randomUUID() };
    const first = await test.executor.execute(request);
    expect(first).toMatchObject({ status: 'awaiting_approval', reason: 'APPROVAL_REQUIRED' });
    if (first.status !== 'awaiting_approval') throw new Error('expected approval');
    const approval = test.approvals.get(first.approvalId);
    expect(JSON.parse(approval!.previewJson!)).toMatchObject({ operation: 'write-file',
      path: 'note.txt', bytes: 5, createOnly: true });
    expect(approval).toMatchObject({ bindingVersion: 2, status: 'pending' });
    expect(await test.approvals.resolve(first.approvalId, 'approved', test.approverContext)).toBe(true);
    const second = await test.executor.execute({ ...request, approvalId: first.approvalId });
    expect(second).toMatchObject({ status: 'succeeded', data: { path: 'note.txt', bytes: 5, created: true } });
    expect(await readFile(join(directory, 'note.txt'), 'utf8')).toBe('hello');
    expect(test.approvals.get(first.approvalId)?.status).toBe('consumed');
    expect(test.journal.find(request.requestId)).toMatchObject({ state: 'committed' });
  });

  it('does not create when approval is denied', async () => {
    const test = fixture();
    const request = { toolId: 'workspace.mkdir', input: { path: 'blocked' },
      context: test.agentContext, requestId: randomUUID(), agentId: randomUUID(), runId: randomUUID() };
    const first = await test.executor.execute(request);
    if (first.status !== 'awaiting_approval') throw new Error('expected approval');
    expect(await test.approvals.resolve(first.approvalId, 'denied', test.approverContext)).toBe(true);
    const second = await test.executor.execute({ ...request, approvalId: first.approvalId });
    expect(second).toMatchObject({ status: 'denied', reason: 'APPROVAL_NOT_VALID' });
    await expect(stat(join(directory, 'blocked'))).rejects.toThrow();
  });

  it('does not consume an approval with a different run binding', async () => {
    const test = fixture();
    const request = { toolId: 'workspace.mkdir', input: { path: 'bound' },
      context: test.agentContext, requestId: randomUUID(), agentId: randomUUID(), runId: randomUUID() };
    const first = await test.executor.execute(request);
    if (first.status !== 'awaiting_approval') throw new Error('expected approval');
    test.approvals.resolve(first.approvalId, 'approved', test.approverContext);
    const second = await test.executor.execute({ ...request, runId: randomUUID(),
      approvalId: first.approvalId });
    expect(second).toMatchObject({ status: 'denied', reason: 'APPROVAL_NOT_VALID' });
    expect(test.approvals.get(first.approvalId)?.status).toBe('approved');
    await expect(stat(join(directory, 'bound'))).rejects.toThrow();
  });
});