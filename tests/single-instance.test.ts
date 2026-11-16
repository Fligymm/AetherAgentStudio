import { describe, expect, it, vi } from 'vitest';
import { acquireSingleInstanceLock } from '../src/electron/main/single-instance';

function fake(acquired: boolean) {
  const listeners = new Map<string, () => void>();
  const app = {
    requestSingleInstanceLock: vi.fn(() => acquired),
    quit: vi.fn(),
    on: vi.fn((event: 'second-instance', listener: () => void) => {
      listeners.set(event, listener);
      return app;
    }),
  };
  return { app, listeners };
}

describe('single-instance acquisition', () => {
  it('registers focus and keeps the primary instance running', () => {
    const { app, listeners } = fake(true);
    const focus = vi.fn();
    expect(acquireSingleInstanceLock(app, focus)).toBe(true);
    expect(app.quit).not.toHaveBeenCalled();
    expect(app.on).toHaveBeenCalledWith('second-instance', focus);
    listeners.get('second-instance')?.();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('quits the losing instance without registering a focus handler', () => {
    const { app } = fake(false);
    const focus = vi.fn();
    expect(acquireSingleInstanceLock(app, focus)).toBe(false);
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(app.on).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });
});