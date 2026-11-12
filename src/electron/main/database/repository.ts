import type { SQLInputValue, SQLOutputValue, StatementResultingChanges } from 'node:sqlite';
import { DatabaseManager } from './database-manager.js';

export type DatabaseRow = Record<string, SQLOutputValue>;
export type QueryParameters = readonly SQLInputValue[];

/**
 * Shared Main-side database access boundary for concrete repositories.
 * The manager owns the connection and its lifecycle; repositories only borrow it.
 */
export abstract class DatabaseRepository {
  protected constructor(private readonly databaseManager: DatabaseManager) {}

  protected query<T>(sql: string, parameters: QueryParameters = []): T[] {
    const rows = this.databaseManager.getConnection().prepare(sql).all(...parameters);
    return rows as unknown as T[];
  }

  protected queryOne<T>(sql: string, parameters: QueryParameters = []): T | undefined {
    const row = this.databaseManager.getConnection().prepare(sql).get(...parameters);
    return row as unknown as T | undefined;
  }

  protected execute(sql: string, parameters: QueryParameters = []): StatementResultingChanges {
    return this.databaseManager.getConnection().prepare(sql).run(...parameters);
  }

  protected transaction<T>(operation: () => T): T {
    const database = this.databaseManager.getConnection();
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
}
