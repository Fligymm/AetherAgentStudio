export interface SingleInstanceApplication {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  on(event: 'second-instance', listener: () => void): unknown;
}

/**
 * Electron's ProcessSingleton is profile-scoped. Acquire it before database or
 * window startup so two processes never migrate/close the same SQLite profile.
 * The returned boolean must gate app.whenReady(); the losing process quits.
 */
export function acquireSingleInstanceLock(application: SingleInstanceApplication,
  focus: () => void): boolean {
  const acquired = application.requestSingleInstanceLock();
  if (!acquired) {
    application.quit();
    return false;
  }
  application.on('second-instance', focus);
  return true;
}