import { ToolTaskScope, type TaskScopeDiagnostic, type TaskSpawner } from './tool-task-scope.js';

export type JsonValue = null | boolean | number | string
  | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface CompletionPort {
  complete(value: JsonValue): undefined;
  fail(): undefined;
  quiescent(): undefined;
}

/** Review evidence is supplied by trusted Main code, not a proof or imported grant. */
export interface ToolLifecycleReview {
  readonly tasks: string;
  readonly owner: string;
  readonly rejection: string;
  readonly cancellation: string;
  readonly cleanup: string;
  readonly evidence: string;
}

export type LifecycleState = 'CREATED' | 'STARTING' | 'RUNNING' | 'RESULT_NOTIFIED'
  | 'DRAINING_TASKS' | 'QUIESCENT' | 'OUTPUT_CHECKED' | 'AUDITING' | 'COMPLETION_AUDITED' | 'RETURNED'
  | 'QUARANTINED_UNSETTLED' | 'QUARANTINED_DRAINED';
export type Violation = 'START_THROWN' | 'START_RETURN_INVALID' | 'DUPLICATE_RESULT'
  | 'QUIESCENT_BEFORE_RESULT' | 'DUPLICATE_QUIESCENT' | 'NOTIFICATION_AFTER_ISOLATION'
  | 'LATE_NOTIFICATION' | 'REPEATED_START' | 'TASK_SCOPE_FAILED' | 'NOTIFICATION_BEFORE_START'
  | 'CALLER_CANCELLED';
export interface LifecycleDiagnostic {
  readonly state: LifecycleState;
  readonly startCount: number;
  readonly startReturned: boolean;
  readonly resultNotified: boolean;
  readonly quiescenceDeclared: boolean;
  readonly invocationSucceeded: boolean | undefined;
  readonly completionAudit: 'not_attempted' | 'succeeded' | 'failed' | 'invalidated';
  readonly violations: readonly Violation[];
  readonly taskScope: TaskScopeDiagnostic;
}

const inspections = new WeakMap<CompletionPort, () => LifecycleDiagnostic>();

/** Main/test-only snapshot. No raw result, exception, resolver or mutation handle. */
export function inspectCompletionPort(port: CompletionPort): LifecycleDiagnostic | undefined {
  return inspections.get(port)?.();
}

export class ToolLifecycle {
  #state: LifecycleState = 'CREATED';
  #startCount = 0;
  #startReturned = false;
  #invocationEnded = false;
  #notified = false;
  #declared = false;
  #succeeded: boolean | undefined;
  #value: unknown;
  #audit: LifecycleDiagnostic['completionAudit'] = 'not_attempted';
  #auditStarted = false;
  #auditFinished = false;
  readonly #scope: ToolTaskScope;
  readonly #violations = new Set<Violation>();
  #wake: (() => void) | undefined;
  readonly #ready = new Promise<undefined>((resolve) => {
    this.#wake = () => resolve(undefined);
  });
  readonly port: CompletionPort;

  constructor() {
    this.#scope = new ToolTaskScope(
      () => this.#violate('TASK_SCOPE_FAILED'), () => this.#markReady(),
    );
    this.port = Object.freeze({
      complete: (value: JsonValue): undefined => {
        if (!this.#acceptNotification()) return undefined;
        if (this.#notified) { this.#violate('DUPLICATE_RESULT'); return undefined; }
        this.#notified = true;
        this.#succeeded = true;
        this.#value = value;
        this.#refresh();
        return undefined;
      },
      fail: (): undefined => {
        if (!this.#acceptNotification()) return undefined;
        if (this.#notified) { this.#violate('DUPLICATE_RESULT'); return undefined; }
        this.#notified = true;
        this.#succeeded = false;
        this.#refresh();
        return undefined;
      },
      quiescent: (): undefined => {
        if (!this.#acceptNotification()) return undefined;
        if (!this.#notified) { this.#violate('QUIESCENT_BEFORE_RESULT'); return undefined; }
        if (this.#declared) { this.#violate('DUPLICATE_QUIESCENT'); return undefined; }
        this.#declared = true;
        this.#refresh();
        return undefined;
      },
    });
    inspections.set(this.port, () => this.snapshot());
  }

  snapshot(): LifecycleDiagnostic {
    return Object.freeze({
      state: this.#state, startCount: this.#startCount, startReturned: this.#startReturned,
      resultNotified: this.#notified, quiescenceDeclared: this.#declared,
      invocationSucceeded: this.#succeeded, completionAudit: this.#audit,
      violations: Object.freeze([...this.#violations]),
      taskScope: this.#scope.snapshot(),
    });
  }

  startSync(run: (tasks: TaskSpawner) => unknown): void {
    if (!this.#begin()) return;
    // Invocation is synchronous; any admitted background work must use the scope.
    try { this.#value = this.#scope.runRoot(run); this.#succeeded = true; }
    catch { this.#succeeded = false; }
    this.#notified = true;
    this.#declared = true;
    this.#startReturned = true;
    this.#invocationEnded = true;
    this.#refresh();
  }

  startAsync(start: (port: CompletionPort, signal: AbortSignal, tasks: TaskSpawner) => undefined,
    signal?: AbortSignal): void {
    if (!this.#begin()) return;
    const callerSignal = signal ?? new AbortController().signal;
    try {
      const raw: unknown = this.#scope.runRoot((tasks) =>
        start(this.port, callerSignal, tasks));
      if (raw !== undefined) { this.#violate('START_RETURN_INVALID'); return; }
      this.#startReturned = true;
    } catch { this.#violate('START_THROWN'); }
    finally {
      this.#invocationEnded = true;
      this.#refresh();
    }
  }

  /** Caller-owned deadline/cancellation: stop accepting this invocation's result. */
  cancelByCaller(): void {
    if (this.#state === 'RETURNED' || this.#state === 'QUIESCENT' || this.quarantined) return;
    this.#violations.add('CALLER_CANCELLED');
    this.#state = 'QUARANTINED_UNSETTLED';
    this.#value = undefined;
    this.#scope.quarantine();
    this.#scope.sealWhenIdle();
    // Do not wait for uncooperative work; the returned result is unknown.
    this.#wake?.();
    this.#wake = undefined;
  }

  async waitForQuiescence(): Promise<undefined> {
    await this.#ready;
    return undefined;
  }

  get succeeded(): boolean { return this.#succeeded === true; }
  get quarantined(): boolean {
    return this.#state === 'QUARANTINED_UNSETTLED' || this.#state === 'QUARANTINED_DRAINED';
  }

  takeValue(): unknown {
    if (this.#state !== 'QUIESCENT' || !this.succeeded) throw new Error('LIFECYCLE_NOT_READY');
    const value = this.#value;
    this.#value = undefined;
    return value;
  }

  outputChecked(): void {
    if (this.quarantined) return;
    if (this.#state !== 'QUIESCENT') throw new Error('LIFECYCLE_NOT_READY');
    this.#state = 'OUTPUT_CHECKED';
  }

  beginAudit(): boolean {
    if (this.quarantined) return false;
    if (this.#auditStarted || (this.#state !== 'OUTPUT_CHECKED'
      && !(this.#state === 'QUIESCENT' && !this.succeeded))) throw new Error('LIFECYCLE_NOT_READY');
    this.#auditStarted = true;
    this.#state = 'AUDITING';
    return true;
  }

  finishAudit(recorded: boolean): void {
    if (!this.#auditStarted || this.#auditFinished
      || (this.#state !== 'AUDITING' && !this.quarantined)) {
      throw new Error('LIFECYCLE_NOT_READY');
    }
    this.#auditFinished = true;
    if (this.quarantined) { this.#audit = 'invalidated'; return; }
    this.#audit = recorded ? 'succeeded' : 'failed';
    this.#state = 'COMPLETION_AUDITED';
  }

  async auditCheckpoint(): Promise<undefined> {
    // A scheduling checkpoint, not proof that arbitrary unregistered work stopped.
    await Promise.resolve();
    return undefined;
  }

  commitReturn(recorded: boolean): boolean {
    if (this.quarantined) return false;
    if (this.#state !== 'COMPLETION_AUDITED' || !this.#auditFinished
      || this.#audit !== (recorded ? 'succeeded' : 'failed')) throw new Error('LIFECYCLE_NOT_READY');
    if (!this.#scope.commit()) { this.#violate('TASK_SCOPE_FAILED'); return false; }
    // Linearization point: private checks and writes only; no await or user callbacks.
    this.#state = 'RETURNED';
    return true;
  }

  #begin(): boolean {
    if (this.#state !== 'CREATED') { this.#violate('REPEATED_START'); return false; }
    this.#startCount++;
    this.#state = 'STARTING';
    return true;
  }

  #acceptNotification(): boolean {
    if (this.#state === 'CREATED') { this.#violate('NOTIFICATION_BEFORE_START'); return false; }
    if (this.#state === 'RETURNED') { this.#violations.add('LATE_NOTIFICATION'); return false; }
    if (this.quarantined) {
      this.#violations.add('NOTIFICATION_AFTER_ISOLATION');
      return false;
    }
    return true;
  }

  #violate(code: Violation): void {
    this.#violations.add(code);
    if (this.#state !== 'RETURNED') {
      this.#state = 'QUARANTINED_UNSETTLED';
      this.#value = undefined;
      if (this.#auditStarted) this.#audit = 'invalidated';
      this.#scope.quarantine();
      this.#scope.sealWhenIdle();
      this.#markReady();
    }
  }

  #refresh(): void {
    if (this.quarantined) { this.#markReady(); return; }
    if (!this.#startReturned) return;
    this.#state = this.#notified ? 'RESULT_NOTIFIED' : 'RUNNING';
    if (this.#notified && this.#declared) {
      this.#state = 'DRAINING_TASKS';
      this.#scope.sealWhenIdle();
    }
  }

  #markReady(): void {
    if (!this.#invocationEnded || this.#scope.snapshot().pending !== 0) return;
    if (this.quarantined) this.#state = 'QUARANTINED_DRAINED';
    else if (this.#state === 'DRAINING_TASKS') this.#state = 'QUIESCENT';
    else return;
    this.#wake?.();
    this.#wake = undefined;
  }
}
