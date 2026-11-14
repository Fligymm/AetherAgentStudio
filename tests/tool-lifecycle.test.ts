import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ToolLifecycle, inspectCompletionPort, type CompletionPort, type JsonValue }
  from '../src/electron/main/tools/tool-lifecycle';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import { ToolExecutor } from '../src/electron/main/tools/tool-executor';
import { PolicyEngine } from '../src/electron/main/tools/policy-engine';
import { MemoryAuditSink } from '../src/electron/main/tools/audit';
import { authority, context } from './helpers/tool-authority';
import { ToolTaskScope, type OwnedTask, type TaskSpawner } from '../src/electron/main/tools/tool-task-scope';

// No external resources. Tests own manual gates or explicitly drained microtasks.
const review = { tasks: 'Manual completion gate or one explicitly drained microtask',
  owner: 'Lifecycle test', rejection: 'No unowned promises; negative returns are fulfilled',
  cancellation: 'Caller cancellation is cooperative and leaves uncooperative work quarantined',
  cleanup: 'Manual gate before quiescent',
  evidence: 'Counters, state snapshots and explicit gates in this file; process tests separate' };

function fixture(start: (input: unknown, port: CompletionPort, signal: AbortSignal,
  tasks: TaskSpawner) => undefined,
  overrides: Record<string, unknown> = {}) {
  const registry = new ToolRegistry();
  const output = vi.fn((value: unknown) => value);
  // Vitest spies inspect returned values; keep unknown returns outside the spy.
  const invoke = vi.fn();
  registry.register({
    id: 'echo', name: 'Echo', description: 'Lifecycle fixture', kind: 'async',
    start: (input: unknown, port: CompletionPort, signal: AbortSignal, tasks: TaskSpawner) => {
      invoke(); return start(input, port, signal, tasks);
    },
    lifecycleReview: review, inputSchema: z.unknown(), outputSchema: z.unknown().transform(output),
    projectOutput: (value: unknown) => value, riskLevel: 'low', requiredPermissions: [],
    requiresApproval: false, enabled: true, ...overrides,
  } as never);
  const audit = new MemoryAuditSink();
  const executor = new ToolExecutor(registry, new PolicyEngine(registry, authority), audit);
  return { invoke, audit, output, executor };
}

const request = { toolId: 'echo', input: {}, context };

function deferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe('owned tool lifecycle', () => {
  it.each([true, false])('sync success=%s has no asynchronous work', async (success) => {
    const lifecycle = new ToolLifecycle();
    lifecycle.startSync(() => { if (!success) throw new Error('private'); return { ok: true }; });
    await lifecycle.waitForQuiescence();
    expect(lifecycle.snapshot()).toMatchObject({ state: 'QUIESCENT', startCount: 1,
      invocationSucceeded: success });
    if (success) expect(lifecycle.takeValue()).toEqual({ ok: true });
  });

  it('holds synchronous candidates behind start return and exposes only frozen port operations', async () => {
    const lifecycle = new ToolLifecycle();
    lifecycle.startAsync((port, signal) => {
      expect(Object.keys(port).sort()).toEqual(['complete', 'fail', 'quiescent']);
      expect(Object.isFrozen(port)).toBe(true);
      expect(signal.aborted).toBe(false);
      expect(port.complete({ ok: true })).toBeUndefined();
      expect(port.quiescent()).toBeUndefined();
      expect(lifecycle.snapshot()).toMatchObject({ state: 'STARTING', startReturned: false });
      expect(() => lifecycle.takeValue()).toThrow('LIFECYCLE_NOT_READY');
      return undefined;
    });
    await lifecycle.waitForQuiescence();
    const snapshot = inspectCompletionPort(lifecycle.port)!;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.violations)).toBe(true);
    expect(snapshot.state).toBe('QUIESCENT');
    expect(snapshot).not.toHaveProperty('value');
  });

  it.each([true, false])('waits for the declared quiescent notification (success=%s)', async (success) => {
    let port!: CompletionPort;
    let tasks = 1;
    let cleanup = 1;
    const test = fixture((_input, ownedPort) => { port = ownedPort; return undefined; });
    let returns = 0;
    const result = test.executor.execute(request).then((value) => { returns++; return value; });
    expect(inspectCompletionPort(port)?.state).toBe('RUNNING');
    if (success) port.complete({ ok: true }); else port.fail();
    tasks--;
    await Promise.resolve();
    expect(inspectCompletionPort(port)?.state).toBe('RESULT_NOTIFIED');
    expect(returns).toBe(0);
    expect(test.output).not.toHaveBeenCalled();
    expect(test.audit.list()).toHaveLength(1);
    cleanup--;
    expect([tasks, cleanup]).toEqual([0, 0]);
    port.quiescent();
    expect(await result).toMatchObject(success
      ? { status: 'succeeded', data: { ok: true } } : { status: 'failed', reason: 'EXECUTION_FAILED' });
    expect(returns).toBe(1);
    expect(test.invoke).toHaveBeenCalledOnce();
    expect(test.audit.list()).toHaveLength(2);
    expect(test.output).toHaveBeenCalledTimes(success ? 1 : 0);
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'RETURNED', completionAudit: 'succeeded' });
  });

  it('accepts a trusted unregistered notification microtask without claiming task ownership', async () => {
    let tasks = 1;
    const test = fixture((_input, port) => {
      queueMicrotask(() => { tasks--; port.complete({ ok: true }); port.quiescent(); });
      return undefined;
    });
    expect(await test.executor.execute(request)).toMatchObject({ status: 'succeeded' });
    expect(tasks).toBe(0);
    expect(test.invoke).toHaveBeenCalledOnce();
  });

  it.each([
    'early-quiescent', 'double-quiescent', 'double-complete', 'double-fail',
    'complete-fail', 'fail-complete', 'complete-throw', 'complete-invalid-return',
  ])('quarantines %s irreversibly without inspecting subsequent payload', async (scenario) => {
    const trap = vi.fn(() => { throw new Error('must not read payload'); });
    const payload = new Proxy({}, { get: trap, ownKeys: trap, getPrototypeOf: trap });
    let port!: CompletionPort;
    const test = fixture((_input, p) => {
      port = p;
      if (scenario === 'early-quiescent') p.quiescent();
      else if (scenario === 'double-fail' || scenario === 'fail-complete') {
        p.fail();
        if (scenario === 'double-fail') p.fail(); else p.complete(payload);
      } else {
        p.complete({ ok: true });
        if (scenario === 'double-quiescent') { p.quiescent(); p.quiescent(); }
        if (scenario === 'double-complete') p.complete(payload);
        if (scenario === 'complete-fail') p.fail();
        if (scenario === 'complete-throw') throw new Error('private');
        if (scenario === 'complete-invalid-return') return payload as never;
      }
      return undefined;
    });
    const result = test.executor.execute(request);
    port.complete(payload); port.fail(); port.quiescent();
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED',
      externalOutcome: 'unknown' });
    expect(inspectCompletionPort(port)?.state).toBe('QUARANTINED_DRAINED');
    expect(inspectCompletionPort(port)?.violations.length).toBeGreaterThan(0);
    expect(trap).not.toHaveBeenCalled();
    expect(test.output).not.toHaveBeenCalled();
    expect(test.invoke).toHaveBeenCalledOnce();
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it('does not interpret absence of quiescent as a failed or completed execution', async () => {
    let port!: CompletionPort;
    const test = fixture((_input, p) => { port = p; p.complete(null); return undefined; });
    let returned = false;
    void test.executor.execute(request).then(() => { returned = true; });
    await Promise.resolve();
    expect(inspectCompletionPort(port)?.state).toBe('RESULT_NOTIFIED');
    expect(returned).toBe(false);
    expect(test.audit.list()).toHaveLength(1);
  });

  it('invalidates an already queued wake-up before output handling', async () => {
    let port!: CompletionPort;
    const test = fixture((_input, p) => { port = p; p.complete(null); p.quiescent(); return undefined; });
    const result = test.executor.execute(request);
    port.fail();
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(test.output).not.toHaveBeenCalled();
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it('records late notification without altering returned data, reading payload or re-auditing', async () => {
    let port!: CompletionPort;
    const test = fixture((_input, p) => { port = p; p.complete({ ok: true }); p.quiescent(); return undefined; });
    const result = await test.executor.execute(request);
    const getter = vi.fn();
    const trap = vi.fn();
    const payload = new Proxy(Object.defineProperty({}, 'secret', { get: getter }), { ownKeys: trap });
    port.complete(payload); port.fail(); port.quiescent();
    expect(result).toMatchObject({ status: 'succeeded', data: { ok: true } });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'RETURNED', violations: ['LATE_NOTIFICATION'] });
    expect(trap).not.toHaveBeenCalled(); expect(getter).not.toHaveBeenCalled();
    expect(test.invoke).toHaveBeenCalledOnce(); expect(test.audit.list()).toHaveLength(2);
  });

  it('a second start cannot invoke the callback again', () => {
    const lifecycle = new ToolLifecycle();
    const start = vi.fn(() => undefined);
    lifecycle.startAsync(start); lifecycle.startAsync(start);
    expect(start).toHaveBeenCalledOnce();
    expect(lifecycle.snapshot()).toMatchObject({ state: 'QUARANTINED_DRAINED', startCount: 1,
      violations: ['REPEATED_START'] });
  });

  it.each(['async', 'promise', 'thenable', 'getter', 'method', 'constructor', 'species',
    'frozen', 'proxy', 'revoked', 'function'])('rejects %s start return without reflection', async (kind) => {
    const touch = vi.fn(() => { throw new Error('untrusted property access'); });
    const revoked = Proxy.revocable({}, {}); revoked.revoke();
    // Fulfilled promises only. Leaking rejections belongs exclusively in isolated probes.
    const raw: Record<string, unknown> = {
      promise: new Promise<undefined>((resolve) => resolve(undefined)),
      thenable: { then: touch }, getter: Object.defineProperty({}, 'then', { get: touch }),
      method: { then: touch }, constructor: Object.defineProperty({}, 'constructor', { get: touch }),
      species: Object.defineProperty({}, Symbol.species, { get: touch }),
      frozen: Object.freeze({}), proxy: new Proxy({}, {
        get: touch, ownKeys: touch, getPrototypeOf: touch, getOwnPropertyDescriptor: touch,
      }), revoked: revoked.proxy, function: touch,
    };
    let port!: CompletionPort;
    const start = kind === 'async'
      ? async (_input: unknown, p: CompletionPort) => { port = p; }
      : (_input: unknown, p: CompletionPort) => { port = p; return raw[kind]; };
    const test = fixture(start as never);
    const result = await test.executor.execute(request);
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
      violations: ['START_RETURN_INVALID'] });
    expect(result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(touch).not.toHaveBeenCalled();
    expect(test.invoke).toHaveBeenCalledOnce();
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it('quarantines reentrant output notifications and records a protocol failure', async () => {
    let port!: CompletionPort;
    const test = fixture((_input, p) => { port = p; p.complete(null); p.quiescent(); return undefined; },
      { projectOutput: () => { port.fail(); return null; } });
    expect(await test.executor.execute(request)).toMatchObject({
      status: 'failed', reason: 'LIFECYCLE_INVALIDATED', externalOutcome: 'unknown',
    });
    expect(inspectCompletionPort(port)?.state).toBe('QUARANTINED_DRAINED');
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it.each([true, false])('waits for a registered task and its actual cleanup before returning (success=%s)', async (success) => {
    const work = deferred();
    const cleanup = deferred();
    const cleanupStarted = deferred();
    const effects: string[] = [];
    let port!: CompletionPort;
    let owned!: OwnedTask;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      owned = tasks.spawn(async () => { await work.promise; effects.push('work'); }, async () => {
        cleanupStarted.resolve();
        await cleanup.promise;
        effects.push('cleanup');
      });
      if (success) p.complete({ ok: true }); else p.fail();
      p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    expect(inspectCompletionPort(port)).toMatchObject({
      state: 'DRAINING_TASKS', taskScope: { state: 'OPEN', pending: 1 },
    });
    work.resolve();
    await cleanupStarted.promise;
    expect(effects).toEqual(['work']);
    expect(returned).toBe(false);
    expect(test.output).not.toHaveBeenCalled();
    expect(test.audit.list()).toHaveLength(1);
    expect(inspectCompletionPort(port)?.taskScope.tasks[0].status).toBe('CLEANING');
    cleanup.resolve();
    expect(await owned.settled).toMatchObject({ status: 'FULFILLED' });
    expect(await result).toMatchObject({ status: success ? 'succeeded' : 'failed' });
    expect(effects).toEqual(['work', 'cleanup']);
    expect(inspectCompletionPort(port)).toMatchObject({
      state: 'RETURNED', taskScope: { state: 'COMMITTED', pending: 0 },
    });
  });

  it('keeps children owned after their parent settles while draining an open scope', async () => {
    const parentGate = deferred();
    const childGate = deferred();
    const childStarted = deferred();
    const effects: string[] = [];
    let parent!: OwnedTask;
    let child!: OwnedTask;
    let port!: CompletionPort;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      parent = tasks.spawn(async (children) => {
        child = children.spawn(async () => { await childGate.promise; effects.push('child'); });
        childStarted.resolve();
        await parentGate.promise;
        effects.push('parent');
      });
      p.complete(null); p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    parentGate.resolve();
    await childStarted.promise;
    expect(await parent.settled).toMatchObject({ status: 'FULFILLED' });
    expect(child.executionId).toBe(parent.executionId);
    expect(inspectCompletionPort(port)?.taskScope).toMatchObject({
      pending: 1, state: 'OPEN', tasks: [
        { taskId: parent.taskId, parentTaskId: null, status: 'FULFILLED' },
        { taskId: child.taskId, parentTaskId: parent.taskId, status: 'RUNNING' },
      ],
    });
    expect(returned).toBe(false);
    expect(effects).toEqual(['parent']);
    childGate.resolve();
    expect(await child.settled).toMatchObject({ status: 'FULFILLED' });
    expect(await result).toMatchObject({ status: 'succeeded' });
    expect(effects).toEqual(['parent', 'child']);
    expect(inspectCompletionPort(port)?.taskScope.pending).toBe(0);
  });

  it('rejects a sealed registration without invoking its factory or allowing success', async () => {
    const factory = vi.fn();
    let tasks!: TaskSpawner;
    let port!: CompletionPort;
    const test = fixture((_input, p, _signal, owner) => {
      tasks = owner; port = p; p.complete(null); p.quiescent(); return undefined;
    }, { projectOutput: () => { expect(() => tasks.spawn(factory)).toThrow('REGISTRATION_CLOSED'); return null; } });
    const result = await test.executor.execute(request);
    expect(factory).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(inspectCompletionPort(port)).toMatchObject({
      state: 'QUARANTINED_DRAINED', taskScope: { pending: 0, issues: ['REGISTRATION_CLOSED'] },
    });
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it.each(['rejection', 'cleanup'])('observes task %s, keeps cleanup owned and prevents success', async (kind) => {
    const work = deferred();
    const cleanup = vi.fn(async () => { if (kind === 'cleanup') throw new Error('private cleanup'); });
    const unhandled = vi.fn();
    let port!: CompletionPort;
    let owned!: OwnedTask;
    process.on('unhandledRejection', unhandled);
    try {
      const test = fixture((_input, p, _signal, tasks) => {
        port = p;
        owned = tasks.spawn(async () => { await work.promise; }, cleanup);
        p.complete(null); p.quiescent();
        return undefined;
      });
      const result = test.executor.execute(request);
      if (kind === 'rejection') work.reject(new Error('private task')); else work.resolve();
      expect(await owned.settled).toMatchObject({ status: kind === 'rejection' ? 'REJECTED' : 'CLEANUP_FAILED' });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(cleanup).toHaveBeenCalledOnce();
      expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED',
        externalOutcome: 'unknown' });
      expect(test.output).not.toHaveBeenCalled();
      expect(inspectCompletionPort(port)).toMatchObject({
        state: 'QUARANTINED_DRAINED', taskScope: { state: 'QUARANTINED', pending: 0,
          issues: [kind === 'rejection' ? 'TASK_REJECTED' : 'CLEANUP_FAILED'] },
      });
      expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
    } finally { process.off('unhandledRejection', unhandled); }
  });

  it('retains ownership and runs cleanup after async start throws with an outstanding task', async () => {
    const gate = deferred();
    const effects: string[] = [];
    let owned!: OwnedTask;
    let port!: CompletionPort;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      owned = tasks.spawn(async () => { await gate.promise; effects.push('work'); },
        () => { effects.push('cleanup'); });
      throw new Error('private start');
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    expect(inspectCompletionPort(port)).toMatchObject({
      state: 'QUARANTINED_UNSETTLED', taskScope: { pending: 1, state: 'QUARANTINED' },
    });
    expect(returned).toBe(false);
    gate.resolve();
    expect(await owned.settled).toMatchObject({ status: 'FULFILLED' });
    expect(effects).toEqual(['work', 'cleanup']);
    expect(inspectCompletionPort(port)?.taskScope.pending).toBe(0);
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED',
      externalOutcome: 'unknown' });
    expect(inspectCompletionPort(port)?.state).toBe('QUARANTINED_DRAINED');
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it('preserves committed terminal states and rejects stale task references without starting effects', async () => {
    let tasks!: TaskSpawner;
    let port!: CompletionPort;
    let owned!: OwnedTask;
    const effects: string[] = [];
    const test = fixture((_input, p, _signal, owner) => {
      tasks = owner; port = p;
      owned = tasks.spawn(() => { effects.push('owned'); });
      p.complete(null); p.quiescent(); return undefined;
    });
    const result = await test.executor.execute(request);
    expect(result.status).toBe('succeeded');
    expect(await owned.settled).toMatchObject({ status: 'FULFILLED' });
    const factory = vi.fn(() => { effects.push('late'); });
    expect(() => tasks.spawn(factory)).toThrow('REGISTRATION_CLOSED');
    port.complete(null); port.fail(); port.quiescent();
    expect(factory).not.toHaveBeenCalled();
    expect(effects).toEqual(['owned']);
    expect(inspectCompletionPort(port)).toMatchObject({
      state: 'RETURNED', completionAudit: 'succeeded',
      taskScope: { state: 'COMMITTED', pending: 0 },
    });
    expect(test.audit.list()).toHaveLength(2);
  });

  it('gives each execution a separate scope even when the request is reused', async () => {
    const ids: string[] = [];
    const test = fixture((_input, p, _signal, tasks) => {
      ids.push(tasks.executionId); p.complete(null); p.quiescent(); return undefined;
    });
    await Promise.all([test.executor.execute(request), test.executor.execute(request)]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) expect(id).toMatch(/^[a-f0-9-]{36}$/);
  });
});

describe('task scope admission and lifecycle commit guards', () => {
  it('rejects a child capability after its parent has ended even while the root remains open', async () => {
    const issue = vi.fn();
    const scope = new ToolTaskScope(issue, vi.fn());
    let children!: TaskSpawner;
    const parent = scope.runRoot((tasks) => tasks.spawn((childTasks) => { children = childTasks; }));
    await parent.settled;
    expect(scope.snapshot().state).toBe('OPEN');
    const factory = vi.fn();
    expect(() => children.spawn(factory)).toThrow('PARENT_TASK_ENDED');
    expect(factory).not.toHaveBeenCalled();
    expect(scope.snapshot()).toMatchObject({ state: 'QUARANTINED', pending: 0, issues: ['PARENT_TASK_ENDED'] });
    expect(issue).toHaveBeenCalledOnce();
  });

  it('refuses sealing with pending tasks and rejects registrations once idle sealing occurs', async () => {
    const scope = new ToolTaskScope(vi.fn(), vi.fn());
    const gate = deferred();
    const task = scope.runRoot((tasks) => tasks.spawn(async () => { await gate.promise; }));
    scope.sealWhenIdle();
    expect(scope.snapshot()).toMatchObject({ state: 'OPEN', pending: 1 });
    expect(scope.commit()).toBe(false);
    gate.resolve(); await task.settled;
    expect(scope.snapshot()).toMatchObject({ state: 'SETTLED', pending: 0 });
    expect(() => scope.tasks.spawn(vi.fn())).toThrow('REGISTRATION_CLOSED');
    expect(scope.commit()).toBe(false);
  });

  it('rejects audit skipping, premature commits and duplicate transitions without changing a committed terminal state', async () => {
    const lifecycle = new ToolLifecycle();
    expect(() => lifecycle.finishAudit(true)).toThrow('LIFECYCLE_NOT_READY');
    expect(() => lifecycle.beginAudit()).toThrow('LIFECYCLE_NOT_READY');
    expect(() => lifecycle.commitReturn(true)).toThrow('LIFECYCLE_NOT_READY');
    expect(lifecycle.snapshot().state).toBe('CREATED');
    lifecycle.startSync(() => null);
    await lifecycle.waitForQuiescence();
    expect(() => lifecycle.beginAudit()).toThrow('LIFECYCLE_NOT_READY');
    lifecycle.outputChecked();
    lifecycle.beginAudit();
    expect(() => lifecycle.beginAudit()).toThrow('LIFECYCLE_NOT_READY');
    lifecycle.finishAudit(true);
    expect(() => lifecycle.finishAudit(false)).toThrow('LIFECYCLE_NOT_READY');
    expect(() => lifecycle.commitReturn(false)).toThrow('LIFECYCLE_NOT_READY');
    expect(lifecycle.commitReturn(true)).toBe(true);
    const committed = lifecycle.snapshot();
    expect(() => lifecycle.finishAudit(false)).toThrow('LIFECYCLE_NOT_READY');
    expect(() => lifecycle.commitReturn(true)).toThrow('LIFECYCLE_NOT_READY');
    expect(() => lifecycle.outputChecked()).toThrow('LIFECYCLE_NOT_READY');
    expect(lifecycle.snapshot()).toEqual(committed);
  });

  it('atomically refuses a commit when a notification invalidates the checkpoint continuation', async () => {
    const lifecycle = new ToolLifecycle();
    lifecycle.startAsync((p) => { p.complete(null); p.quiescent(); return undefined; });
    await lifecycle.waitForQuiescence();
    lifecycle.outputChecked(); lifecycle.beginAudit(); lifecycle.finishAudit(true);
    const checkpoint = lifecycle.auditCheckpoint();
    queueMicrotask(() => lifecycle.port.fail());
    await checkpoint;
    expect(lifecycle.commitReturn(true)).toBe(false);
    expect(lifecycle.snapshot()).toMatchObject({ state: 'QUARANTINED_DRAINED', completionAudit: 'invalidated' });
  });

  it('catches a synchronous task factory throw and still awaits its cleanup', async () => {
    const scope = new ToolTaskScope(vi.fn(), vi.fn());
    const cleanup = deferred();
    const started = deferred();
    const owned = scope.runRoot((tasks) => tasks.spawn(() => { throw new Error('private task'); }, async () => {
      started.resolve(); await cleanup.promise;
    }));
    await started.promise;
    expect(scope.snapshot()).toMatchObject({ state: 'QUARANTINED', pending: 1,
      tasks: [{ status: 'CLEANING' }], issues: ['TASK_REJECTED'] });
    cleanup.resolve();
    expect(await owned.settled).toMatchObject({ status: 'REJECTED' });
    expect(scope.snapshot().pending).toBe(0);
  });

  it('keeps children started by a cleanup owned until they actually finish', async () => {
    const scope = new ToolTaskScope(vi.fn(), vi.fn());
    const gate = deferred();
    const childStarted = deferred();
    let children!: TaskSpawner;
    let child!: OwnedTask;
    const parent = scope.runRoot((root) => root.spawn((tasks) => { children = tasks; }, () => {
      child = children.spawn(async () => { await gate.promise; });
      childStarted.resolve();
    }));
    scope.sealWhenIdle();
    await childStarted.promise;
    await parent.settled;
    expect(scope.snapshot()).toMatchObject({ state: 'OPEN', pending: 1 });
    gate.resolve(); await child.settled;
    expect(scope.snapshot()).toMatchObject({ state: 'SETTLED', pending: 0 });
    expect(scope.commit()).toBe(true);
  });

  it('bounds task admission and observes every already registered outcome after rejecting overflow', async () => {
    const scope = new ToolTaskScope(vi.fn(), vi.fn());
    const overflow = vi.fn();
    const owned = scope.runRoot((tasks) => {
      const admitted = Array.from({ length: 1024 }, () => tasks.spawn(() => undefined));
      expect(() => tasks.spawn(overflow)).toThrow('TASK_LIMIT');
      return admitted;
    });
    expect(overflow).not.toHaveBeenCalled();
    const outcomes = await Promise.all(owned.map((task) => task.settled));
    expect(outcomes.every((outcome) => outcome.status === 'FULFILLED')).toBe(true);
    expect(scope.snapshot()).toMatchObject({ state: 'QUARANTINED', pending: 0, issues: ['TASK_LIMIT'] });
  });

  it('rejects malformed factories without allocating or invoking a task', () => {
    const scope = new ToolTaskScope(vi.fn(), vi.fn());
    expect(() => scope.runRoot((tasks) => tasks.spawn(null as never))).toThrow('INVALID_TASK');
    expect(scope.snapshot()).toMatchObject({ state: 'QUARANTINED', pending: 0, tasks: [], issues: ['INVALID_TASK'] });
  });
});

describe('synchronous task ownership and quarantined drain', () => {
  it('rejects a committed foreign spawner without changing its old success or allowing the current caller to succeed', async () => {
    const ports: CompletionPort[] = [];
    let foreign!: TaskSpawner;
    const factory = vi.fn();
    const test = fixture((_input, p, _signal, tasks) => {
      ports.push(p);
      if (ports.length === 1) foreign = tasks;
      else expect(() => foreign.spawn(factory)).toThrow('REGISTRATION_CLOSED');
      p.complete(null); p.quiescent();
      return undefined;
    });
    const first = await test.executor.execute(request);
    const second = await test.executor.execute(request);
    expect(first).toMatchObject({ status: 'succeeded', externalOutcome: 'unknown' });
    expect(second).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', externalOutcome: 'unknown' });
    expect(factory).not.toHaveBeenCalled();
    expect(inspectCompletionPort(ports[0])).toMatchObject({ state: 'RETURNED', completionAudit: 'succeeded',
      taskScope: { state: 'COMMITTED', pending: 0 } });
    expect(inspectCompletionPort(ports[1])).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { state: 'QUARANTINED', pending: 0, issues: ['REGISTRATION_CLOSED'] } });
    expect(test.audit.list().filter((event) => event.requestId === first.requestId).map((event) => event.reason))
      .toEqual(['ALLOWED', 'EXECUTED']);
    expect(test.audit.list().filter((event) => event.requestId === second.requestId).map((event) => event.reason))
      .toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it('rejects a cross-execution spawner and drains both executions without starting the foreign factory', async () => {
    const gate = deferred();
    const effects: string[] = [];
    const ports: CompletionPort[] = [];
    let foreign!: TaskSpawner;
    let owned!: OwnedTask;
    const factory = vi.fn(() => { effects.push('foreign'); });
    const test = fixture((_input, p, _signal, tasks) => {
      ports.push(p);
      if (ports.length === 1) {
        foreign = tasks;
        owned = tasks.spawn(async () => { await gate.promise; effects.push('owned'); });
      } else {
        expect(tasks.executionId).not.toBe(foreign.executionId);
        expect(() => foreign.spawn(factory)).toThrow('SCOPE_MISMATCH');
      }
      p.complete(null); p.quiescent();
      return undefined;
    });
    let firstReturned = false;
    const first = test.executor.execute(request).then((value) => { firstReturned = true; return value; });
    const second = await test.executor.execute(request);
    expect(second).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', externalOutcome: 'unknown' });
    expect(factory).not.toHaveBeenCalled();
    expect(firstReturned).toBe(false);
    expect(inspectCompletionPort(ports[0])).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      taskScope: { state: 'QUARANTINED', pending: 1, issues: ['SCOPE_MISMATCH'] } });
    expect(inspectCompletionPort(ports[1])).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { state: 'QUARANTINED', pending: 0, issues: ['SCOPE_MISMATCH'] } });
    gate.resolve();
    await owned.settled;
    const firstResult = await first;
    expect(firstResult).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', externalOutcome: 'unknown' });
    expect(inspectCompletionPort(ports[0])).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { state: 'QUARANTINED', pending: 0 } });
    expect(effects).toEqual(['owned']);
    for (const result of [firstResult, second]) {
      expect(test.audit.list().filter((event) => event.requestId === result.requestId).map((event) => event.reason))
        .toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
    }
  });

  it.each(['root-in-child', 'child-in-root'])('rejects %s even when the tool catches the registration error', async (kind) => {
    const gate = deferred();
    const factory = vi.fn();
    let port!: CompletionPort;
    let parent!: OwnedTask;
    let children!: TaskSpawner;
    const test = fixture((_input, p, _signal, root) => {
      port = p;
      parent = root.spawn((childTasks) => {
        children = childTasks;
        if (kind === 'root-in-child') expect(() => root.spawn(factory)).toThrow('PARENT_MISMATCH');
        return gate.promise;
      });
      if (kind === 'child-in-root') expect(() => children.spawn(factory)).toThrow('PARENT_MISMATCH');
      p.complete(null); p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      taskScope: { state: 'QUARANTINED', pending: 1, issues: ['PARENT_MISMATCH'] } });
    expect(factory).not.toHaveBeenCalled();
    expect(returned).toBe(false);
    expect(test.audit.list()).toHaveLength(1);
    gate.resolve();
    expect(await parent.settled).toMatchObject({ status: 'FULFILLED' });
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', externalOutcome: 'unknown' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { pending: 0, tasks: [{ parentTaskId: null, status: 'FULFILLED' }] } });
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it('rejects child registration after await while keeping the parent promise owned', async () => {
    const gate = deferred();
    const attempted = deferred();
    const finish = deferred();
    const factory = vi.fn();
    let port!: CompletionPort;
    let parent!: OwnedTask;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      parent = tasks.spawn(async (children) => {
        await gate.promise;
        expect(() => children.spawn(factory)).toThrow('REGISTRATION_WINDOW_CLOSED');
        attempted.resolve();
        await finish.promise;
      });
      p.complete(null); p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    gate.resolve(); await attempted.promise;
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      taskScope: { pending: 1, issues: ['REGISTRATION_WINDOW_CLOSED'] } });
    expect(returned).toBe(false);
    expect(factory).not.toHaveBeenCalled();
    expect(test.audit.list()).toHaveLength(1);
    finish.resolve(); await parent.settled;
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED', taskScope: { pending: 0 } });
    expect(test.audit.list().at(-1)).toMatchObject({ reason: 'LIFECYCLE_INVALIDATED', executionStatus: 'failed' });
  });

  it('rejects registration after fulfillment before the scope observer has updated the parent', async () => {
    const gate = deferred();
    const factory = vi.fn();
    let children!: TaskSpawner;
    let parent!: OwnedTask;
    let port!: CompletionPort;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      parent = tasks.spawn((childTasks) => { children = childTasks; return gate.promise; });
      p.complete(null); p.quiescent();
      return undefined;
    });
    const result = test.executor.execute(request);
    gate.resolve();
    expect(inspectCompletionPort(port)?.taskScope).toMatchObject({ pending: 1, tasks: [{ status: 'RUNNING' }] });
    expect(() => children.spawn(factory)).toThrow('REGISTRATION_WINDOW_CLOSED');
    expect(factory).not.toHaveBeenCalled();
    expect(inspectCompletionPort(port)?.taskScope.pending).toBe(1);
    expect(await parent.settled).toMatchObject({ status: 'FULFILLED' });
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', externalOutcome: 'unknown' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { state: 'QUARANTINED', pending: 0 } });
    expect(test.audit.list().map((event) => event.reason)).toEqual(['ALLOWED', 'LIFECYCLE_INVALIDATED']);
  });

  it('rejects an ended parent capability while a sibling still keeps the scope open', async () => {
    const gate = deferred();
    let children!: TaskSpawner;
    let parent!: OwnedTask;
    let sibling!: OwnedTask;
    let port!: CompletionPort;
    const factory = vi.fn();
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      parent = tasks.spawn((childTasks) => { children = childTasks; });
      sibling = tasks.spawn(() => gate.promise);
      p.complete(null); p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    await parent.settled;
    expect(inspectCompletionPort(port)?.taskScope).toMatchObject({ state: 'OPEN', pending: 1 });
    expect(() => children.spawn(factory)).toThrow('PARENT_TASK_ENDED');
    expect(factory).not.toHaveBeenCalled();
    expect(returned).toBe(false);
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_UNSETTLED', taskScope: { pending: 1 } });
    expect(test.audit.list()).toHaveLength(1);
    gate.resolve(); await sibling.settled;
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { pending: 0, issues: ['PARENT_TASK_ENDED'] } });
    expect(test.audit.list().at(-1)?.reason).toBe('LIFECYCLE_INVALIDATED');
  });

  it.each(['protocol-first', 'cleanup-first'])('drains two children without clearing quarantine when cleanup fails (%s)', async (order) => {
    const work = deferred();
    const cleanupStarted = deferred();
    const failedCleanup = deferred();
    const remainingWork = deferred();
    const remainingCleanupStarted = deferred();
    const remainingCleanup = deferred();
    const effects: string[] = [];
    let parent!: OwnedTask;
    let failed!: OwnedTask;
    let remaining!: OwnedTask;
    let port!: CompletionPort;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      parent = tasks.spawn((children) => {
        failed = children.spawn(() => work.promise, async () => {
          cleanupStarted.resolve(); await failedCleanup.promise;
        });
        remaining = children.spawn(() => remainingWork.promise, async () => {
          remainingCleanupStarted.resolve(); await remainingCleanup.promise; effects.push('cleaned');
        });
      });
      p.complete(null); p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    await parent.settled;
    work.resolve(); await cleanupStarted.promise;
    if (order === 'protocol-first') port.fail();
    failedCleanup.reject(new Error('private cleanup'));
    expect(await failed.settled).toMatchObject({ status: 'CLEANUP_FAILED' });
    if (order === 'cleanup-first') port.fail();
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      taskScope: { state: 'QUARANTINED', pending: 1, issues: ['CLEANUP_FAILED'] } });
    expect(returned).toBe(false);
    expect(test.audit.list()).toHaveLength(1);
    remainingWork.resolve(); await remainingCleanupStarted.promise;
    expect(inspectCompletionPort(port)?.taskScope.tasks.at(-1)?.status).toBe('CLEANING');
    expect(inspectCompletionPort(port)?.taskScope.pending).toBe(1);
    expect(returned).toBe(false);
    remainingCleanup.resolve();
    expect(await remaining.settled).toMatchObject({ status: 'FULFILLED' });
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', externalOutcome: 'unknown' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { state: 'QUARANTINED', pending: 0, tasks: [
        { parentTaskId: null, status: 'FULFILLED' },
        { parentTaskId: parent.taskId, status: 'CLEANUP_FAILED' },
        { parentTaskId: parent.taskId, status: 'FULFILLED' },
      ] } });
    expect(effects).toEqual(['cleaned']);
    expect(test.audit.list().map((event) => [event.reason, event.executionStatus]))
      .toEqual([['ALLOWED', 'not_started'], ['LIFECYCLE_INVALIDATED', 'failed']]);
    port.complete(null); port.quiescent();
    expect(inspectCompletionPort(port)?.state).toBe('QUARANTINED_DRAINED');
  });

  it('awaits a throwing factory cleanup and a separately running task before returning protocol failure', async () => {
    const work = deferred();
    const cleanup = deferred();
    const effects: string[] = [];
    let running!: OwnedTask;
    let failed!: OwnedTask;
    let port!: CompletionPort;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      running = tasks.spawn(async () => { await work.promise; effects.push('work'); });
      failed = tasks.spawn(() => { throw new Error('private factory'); },
        async () => { await cleanup.promise; effects.push('cleanup'); });
      p.complete(null); p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      taskScope: { pending: 2, tasks: [{ status: 'RUNNING' }, { status: 'CLEANING' }] } });
    cleanup.resolve();
    expect(await failed.settled).toMatchObject({ status: 'REJECTED' });
    expect(returned).toBe(false);
    expect(inspectCompletionPort(port)?.taskScope.pending).toBe(1);
    expect(test.audit.list()).toHaveLength(1);
    work.resolve(); await running.settled;
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { state: 'QUARANTINED', pending: 0, issues: ['TASK_REJECTED'] } });
    expect(effects).toEqual(['cleanup', 'work']);
    expect(test.audit.list().at(-1)).toMatchObject({ reason: 'LIFECYCLE_INVALIDATED', executionStatus: 'failed' });
  });

  it('does not claim an isolated blocked task stopped at an event-loop checkpoint', async () => {
    const gate = deferred();
    let port!: CompletionPort;
    const test = fixture((_input, p, _signal, tasks) => {
      port = p;
      tasks.spawn(() => gate.promise);
      p.quiescent();
      return undefined;
    });
    let returned = false;
    const result = test.executor.execute(request).then((value) => { returned = true; return value; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(returned).toBe(false);
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      taskScope: { state: 'QUARANTINED', pending: 1 } });
    expect(test.audit.list()).toHaveLength(1);
    gate.resolve();
    expect(await result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED', taskScope: { pending: 0 } });
    expect(test.audit.list().at(-1)?.reason).toBe('LIFECYCLE_INVALIDATED');
  });

  it('cannot reopen the root admission window after its invocation ends', async () => {
    const scope = new ToolTaskScope(vi.fn(), vi.fn());
    const owned = scope.runRoot((tasks) => tasks.spawn(() => undefined));
    await owned.settled;
    const callback = vi.fn();
    expect(() => scope.runRoot(callback)).toThrow('ROOT_REENTRY');
    expect(callback).not.toHaveBeenCalled();
    expect(scope.snapshot()).toMatchObject({ state: 'QUARANTINED', pending: 0, issues: ['ROOT_REENTRY'] });
    expect(scope.commit()).toBe(false);
  });

  it('wakes a caller cancellation without claiming uncooperative work is isolated', async () => {
    let port!: CompletionPort;
    const lifecycle = new ToolLifecycle();
    lifecycle.startAsync((value, _signal, tasks) => {
      port = value;
      tasks.spawn(() => new Promise<never>(() => undefined));
      return undefined;
    });
    lifecycle.cancelByCaller();
    await lifecycle.waitForQuiescence();
    expect(lifecycle.snapshot()).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      violations: ['CALLER_CANCELLED'], completionAudit: 'not_attempted' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_UNSETTLED',
      taskScope: { state: 'QUARANTINED', pending: 1 } });
    expect(() => lifecycle.takeValue()).toThrow('LIFECYCLE_NOT_READY');
  });

  it('ignores caller cancellation after a safe return', async () => {
    const lifecycle = new ToolLifecycle();
    lifecycle.startSync(() => ({ ok: true }));
    await lifecycle.waitForQuiescence();
    lifecycle.cancelByCaller();
    expect(lifecycle.snapshot()).toMatchObject({ state: 'QUIESCENT', violations: [] });
    expect(lifecycle.takeValue()).toEqual({ ok: true });
  });

  it('passes the caller signal to async tools instead of an isolated private signal', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const lifecycle = new ToolLifecycle();
    lifecycle.startAsync((port, signal) => {
      seen = signal;
      port.complete({ ok: true }); port.quiescent(); return undefined;
    }, controller.signal);
    await lifecycle.waitForQuiescence();
    expect(seen).toBe(controller.signal);
  });
});

// Compile-time contract: start must return undefined, not void or Promise.
function checkStartType(port: CompletionPort): undefined { port.complete(null as JsonValue); return undefined; }
void checkStartType;
