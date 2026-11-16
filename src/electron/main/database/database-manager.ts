import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseError } from './database-errors.js';
import { runMigrations } from './migration-runner.js';
import { migrations } from './migrations.js';

export type DatabaseState = 'not_initialized' | 'initializing' | 'ready' | 'failed' | 'closed';

export class DatabaseManager {
  private database: DatabaseSync | undefined;
  private state: DatabaseState = 'not_initialized';
  private initialization?: Promise<void>;

  constructor(private readonly userDataPath: string) {}

  get currentState(): DatabaseState {
    return this.state;
  }

  get userDataRoot(): string {
    return this.userDataPath;
  }

  get databasePath(): string {
    return join(this.userDataPath, 'data', 'aether.sqlite');
  }

  async initialize(): Promise<void> {
    if (this.state === 'ready') return;
    if (this.initialization) return this.initialization;
    if (this.state === 'closed' || this.state === 'failed') {
      throw new DatabaseError('NOT_READY');
    }
    this.state = 'initializing';
    this.initialization = this.openAndMigrate();
    try {
      await this.initialization;
    } catch (error) {
      if (!this.isClosed()) this.state = 'failed';
      throw error;
    } finally {
      this.initialization = undefined;
    }
  }

  getConnection(): DatabaseSync {
    if (this.state !== 'ready' || !this.database) throw new DatabaseError('NOT_READY');
    return this.database;
  }

  close(): void {
    if (this.state === 'closed') return;
    if (this.database) {
      this.database.close();
      this.database = undefined;
    }
    this.state = 'closed';
  }

  private async openAndMigrate(): Promise<void> {
    let database: DatabaseSync | undefined;
    try {
      await mkdir(join(this.userDataPath, 'data'), { recursive: true });
      database = new DatabaseSync(this.databasePath, {
        timeout: 5000,
        enableForeignKeyConstraints: true,
        defensive: true,
      });
      database.exec('PRAGMA journal_mode = WAL;');
      runMigrations(database, migrations);
      if (this.isClosed()) {
        database.close();
        database = undefined;
        throw new DatabaseError('CLOSED');
      }
      this.database = database;
      database = undefined;
      this.state = 'ready';
    } catch (error) {
      try {
        database?.close();
      } catch (cleanupError) {
        throw new DatabaseError('OPEN_FAILED', cleanupError);
      }
      if (error instanceof DatabaseError) throw error;
      throw new DatabaseError('OPEN_FAILED', error);
    }
  }

  private isClosed(): boolean {
    return this.state === 'closed';
  }
}
