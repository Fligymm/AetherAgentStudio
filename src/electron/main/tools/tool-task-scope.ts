import { randomUUID } from 'node:crypto';

export type TaskScopeState = 'OPEN' | 'SEALED' | 'SETTLED' | 'COMMITTED' | 'QUARANTINED';
export type TaskStatus = 'RUNNING' | 'CLEANING' | 'FULFILLED' | 'REJECTED' | 'CLEANUP_FAILED';
export type TaskScopeIssue = 'REGISTRATION_CLOSED' | 'PARENT_TASK_ENDED'
  | 'INVALID_TASK' | 'TASK_LIMIT' | 'TASK_REJECTED' | 'CLEANUP_FAILED'
  | 'REGISTRATION_WINDOW_CLOSED' | 'SCOPE_MISMATCH' | 'PARENT_MISMATCH' | 'ROOT_REENTRY';
export interface TaskOutcome {
  readonly executionId: string;
  readonly taskId: number;
  readonly status: 'FULFILLED' | 'REJECTED' | 'CLEANUP_FAILED';
}
export interface OwnedTask {
  readonly executionId: string;
  readonly taskId: number;
  readonly settled: Promise<TaskOutcome>;
}
export interface TaskSpawner {
  readonly executionId: string;
  /** Only the synchronous prefix of the owning invocation, runner or cleanup may spawn. */
  spawn(run: (children: TaskSpawner) => void | Promise<void>,
    cleanup?: () => void | Promise<void>): OwnedTask;
}
export interface TaskScopeDiagnostic {
  readonly executionId: string;
  readonly state: TaskScopeState;
  readonly pending: number;
  readonly tasks: readonly {
    readonly taskId: number;
    readonly parentTaskId: number | null;
    readonly status: TaskStatus;
  }[];
  readonly issues: readonly TaskScopeIssue[];
}
interface TaskRecord {
  taskId: number;
  parentTaskId: number | null;
  status: TaskStatus;
  active: boolean;
}

// Synchronous dynamic context only; never propagated through Promise continuations.
let current: { scope: ToolTaskScope; parent: TaskRecord | undefined } | undefined;

/** Trusted Main task factories only. This does not intercept global async APIs. */
export class ToolTaskScope {
  readonly executionId = randomUUID();
  readonly tasks: TaskSpawner;
  #state: TaskScopeState = 'OPEN';
  #pending = 0;
  #drainRequested = false;
  #drainedNotified = false;
  #rootStarted = false;
  readonly #records: TaskRecord[] = [];
  readonly #issues = new Set<TaskScopeIssue>();

  constructor(
    private readonly onIssue: () => void,
    private readonly onSettled: () => void,
  ) {
    this.tasks = this.#spawner();
  }

  snapshot(): TaskScopeDiagnostic {
    return Object.freeze({
      executionId: this.executionId, state: this.#state, pending: this.#pending,
      tasks: Object.freeze(this.#records.map(({ taskId, parentTaskId, status }) =>
        Object.freeze({ taskId, parentTaskId, status }))),
      issues: Object.freeze([...this.#issues]),
    });
  }

  /** Main-only invocation boundary. Tools receive the spawner, never this method. */
  runRoot<T>(run: (tasks: TaskSpawner) => T): T {
    if (this.#rootStarted) return this.#reject('ROOT_REENTRY');
    if (this.#state !== 'OPEN') return this.#reject('REGISTRATION_CLOSED');
    this.#rootStarted = true;
    return this.#within(undefined, () => run(this.tasks));
  }

  sealWhenIdle(): void {
    this.#drainRequested = true;
    this.#sealIfIdle();
  }

  quarantine(): void {
    if (this.#state !== 'COMMITTED') this.#state = 'QUARANTINED';
  }

  commit(): boolean {
    if (this.#state !== 'SETTLED' || this.#pending !== 0 || this.#issues.size !== 0) return false;
    this.#state = 'COMMITTED';
    return true;
  }

  #spawner(parent?: TaskRecord): TaskSpawner {
    return Object.freeze({
      executionId: this.executionId,
      spawn: (run: (children: TaskSpawner) => void | Promise<void>,
        cleanup?: () => void | Promise<void>) => this.#spawn(parent, run, cleanup),
    });
  }

  #within<T>(parent: TaskRecord | undefined, run: () => T): T {
    const previous = current;
    current = { scope: this, parent };
    try { return run(); }
    finally { current = previous; }
  }

  #spawn(parent: TaskRecord | undefined, run: (children: TaskSpawner) => void | Promise<void>,
    cleanup?: () => void | Promise<void>): OwnedTask {
    if (this.#state !== 'OPEN') return this.#reject('REGISTRATION_CLOSED');
    if (parent && !parent.active) return this.#reject('PARENT_TASK_ENDED');
    if (!current) return this.#reject('REGISTRATION_WINDOW_CLOSED');
    if (current.scope !== this) return this.#reject('SCOPE_MISMATCH');
    if (current.parent !== parent) return this.#reject('PARENT_MISMATCH');
    if (typeof run !== 'function' || (cleanup !== undefined && typeof cleanup !== 'function')) {
      return this.#reject('INVALID_TASK');
    }
    if (this.#records.length >= 1024) return this.#reject('TASK_LIMIT');
    const record: TaskRecord = {
      taskId: this.#records.length + 1, parentTaskId: parent?.taskId ?? null,
      status: 'RUNNING', active: true,
    };
    this.#records.push(record);
    this.#pending++;
    let resolve!: (outcome: TaskOutcome) => void;
    const settled = new Promise<TaskOutcome>((done) => { resolve = done; });
    // Registration precedes factory invocation; even a synchronous throw stays owned.
    const observed = this.#run(record, run, cleanup, resolve);
    void observed.catch(() => this.#issue('TASK_REJECTED'));
    return Object.freeze({ executionId: this.executionId, taskId: record.taskId, settled });
  }

  async #run(record: TaskRecord, run: (children: TaskSpawner) => void | Promise<void>,
    cleanup: (() => void | Promise<void>) | undefined, resolve: (outcome: TaskOutcome) => void): Promise<void> {
    let status: TaskOutcome['status'] = 'FULFILLED';
    try {
      await this.#within(record, () => run(this.#spawner(record)));
    } catch {
      status = 'REJECTED';
      this.#issue('TASK_REJECTED');
    }
    if (cleanup) {
      record.status = 'CLEANING';
      try { await this.#within(record, cleanup); }
      catch {
        status = 'CLEANUP_FAILED';
        this.#issue('CLEANUP_FAILED');
      }
    }
    record.status = status;
    record.active = false;
    this.#pending--;
    resolve(Object.freeze({ executionId: this.executionId, taskId: record.taskId, status }));
    this.#sealIfIdle();
  }

  #reject(issue: TaskScopeIssue): never {
    this.#issue(issue);
    // A caught foreign-capability error must not leave the caller eligible for success.
    if (current && current.scope !== this) current.scope.#issue(issue);
    throw new Error(issue);
  }

  #issue(issue: TaskScopeIssue): void {
    this.#issues.add(issue);
    this.quarantine();
    this.onIssue();
  }

  #sealIfIdle(): void {
    if (!this.#drainRequested || this.#pending !== 0 || this.#drainedNotified) return;
    if (this.#state === 'OPEN') {
      this.#state = 'SEALED';
      this.#state = 'SETTLED';
    }
    if (this.#state !== 'SETTLED' && this.#state !== 'QUARANTINED') return;
    this.#drainedNotified = true;
    this.onSettled();
  }
}
