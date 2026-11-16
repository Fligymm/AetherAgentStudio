import type { ToolCancelStatus } from '../../../shared/ipc.js';
export type { ToolCancelStatus } from '../../../shared/ipc.js';

export interface ToolInvocationHandle {
  readonly signal: AbortSignal;
  /** Idempotent; removes only this registration from the active table. */
  finish(): void;
}

interface ActiveInvocation {
  readonly controller: AbortController;
  readonly owner: object | undefined;
}

/**
 * Main-only active invocation table keyed by requestId.
 *
 * Cancellation is cooperative: it aborts the signal passed to the executor and
 * never claims to stop an effect that ignores the signal. Entries are removed
 * only by the invocation that created them, so a late finish cannot delete a
 * newer registration that reused the same requestId.
 */
export class ToolInvocationRegistry {
  private readonly active = new Map<string, ActiveInvocation>();

  begin(requestId: string, owner?: object): ToolInvocationHandle | undefined {
    if (this.active.has(requestId)) return undefined;
    const controller = new AbortController();
    this.active.set(requestId, { controller, owner });
    let finished = false;
    return Object.freeze({
      signal: controller.signal,
      finish: () => {
        if (finished) return;
        finished = true;
        const entry = this.active.get(requestId);
        if (entry?.controller === controller) this.active.delete(requestId);
      },
    });
  }

  cancel(requestId: string, owner?: object): ToolCancelStatus {
    const entry = this.active.get(requestId);
    if (!entry || entry.owner !== owner) return 'not_found';
    if (entry.controller.signal.aborted) return 'already_cancelled';
    entry.controller.abort();
    return 'cancelled';
  }

  /** Aborts every invocation owned by a destroyed window or renderer. */
  cancelOwner(owner: object): void {
    for (const entry of this.active.values()) {
      if (entry.owner === owner) entry.controller.abort();
    }
  }

  /** Best-effort shutdown path; the executor still records its own terminal state. */
  cancelAll(): void {
    for (const entry of this.active.values()) entry.controller.abort();
  }

  get activeCount(): number {
    return this.active.size;
  }
}