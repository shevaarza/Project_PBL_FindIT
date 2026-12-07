import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { Db, wrap } from '../db';
import { BackupConfig } from './config';
import { date, strtotime } from './time';

/**
 * Connection to the database for the backup HISTORY tables (backup_history, restore_history).
 * Separate from lib/db.ts on purpose: the backup system must not depend on the website's own connection.
 */
export class BackupDb {
  /** Tables that hold history. They are never dumped and never touched by a restore. */
  static readonly HISTORY_TABLES = ['backup_history', 'restore_history'];

  private static pool: Pool | null = null;
  private static dbh: Db | null = null;
  private static ready = false;

  /** A Db for the backup database (history tables are created when they do not exist yet). */
  static async pdo(): Promise<Db> {
    if (BackupDb.dbh === null) {
      const pool = new Pool({ ...BackupConfig.connection(BackupConfig.dbName(), 'backup'), max: 3, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 10_000 });
      pool.on('error', (e) => console.error('[FindIT] Backup pool error: ' + e.message));
      BackupDb.pool = pool;
      BackupDb.dbh = wrap(pool, null, pool);
    }
    if (!BackupDb.ready) {
      await BackupDb.ensureSchema(BackupDb.dbh);
      BackupDb.ready = true;
    }
    return BackupDb.dbh;
  }

  /** Close the connection (scripts call this before exiting; restore calls it before the database is replaced). */
  static async close(): Promise<void> {
    const p = BackupDb.pool;
    BackupDb.pool = null;
    BackupDb.dbh = null;
    BackupDb.ready = false;
    if (p) {
      try {
        await p.end();
      } catch {
        /* ignore */
      }
    }
  }

  /** Create the history tables when they do not exist yet (same SQL as migration 012). */
  private static async ensureSchema(d: Db): Promise<void> {
    const exists = await d.val("SELECT to_regclass('public.backup_history') IS NOT NULL AND to_regclass('public.restore_history') IS NOT NULL");
    if (exists) return;

    let sql = '';
    try {
      sql = fs.readFileSync(path.join(BackupConfig.root(), 'database', 'migrations', '012_backup_history.sql'), 'utf8');
    } catch {
      /* handled below */
    }
    if (sql === '') throw new Error('database my sql is missing.');

    // Only the statements; the file's comments are removed first.
    sql = sql.replace(/^\s*--.*$/gm, '');
    for (const statement of sql.split(';').map((s) => s.trim()).filter((s) => s !== '')) {
      await d.exec(statement);
    }
  }

  /** Timestamp text from PostgreSQL -> ISO-8601 (what the rest of the code expects). */
  static iso(value: string | null | undefined): string | null {
    if (value === null || value === undefined || value === '') return null;
    const t = strtotime(value);
    return t === null ? value : date('c', t);
  }
}
