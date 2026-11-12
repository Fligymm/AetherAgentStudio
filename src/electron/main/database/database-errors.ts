export type DatabaseFailureReason =
  | 'OPEN_FAILED'
  | 'MIGRATION_FAILED'
  | 'INCOMPATIBLE_SCHEMA'
  | 'NOT_READY'
  | 'CLOSED';

export class DatabaseError extends Error {
  constructor(
    readonly reason: DatabaseFailureReason,
    cause?: unknown,
  ) {
    super('Local database initialization failed.');
    this.name = 'DatabaseError';
    if (cause instanceof Error) this.cause = cause;
  }
}
