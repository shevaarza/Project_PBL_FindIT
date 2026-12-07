import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env as readEnv, projectRoot } from '../env';

/**
 * Settings for the backup / restore system, read straight from .env (app/backup/BackupConfig.php).
 * It deliberately does NOT use the database: backup, history and recovery must keep working when
 * the main database is down or deleted.
 */

const SUBDIRS = ['daily', 'logs', 'outbox', 'tmp'] as const;
export type BackupSubdir = (typeof SUBDIRS)[number];

const toolCache: Record<string, string> = {};

export class BackupConfig {
  static root(): string {
    return projectRoot();
  }

  static isWindows(): boolean {
    return process.platform === 'win32';
  }

  // ----------------------------------------------------------------- .env

  static env(key: string, def = ''): string {
    const v = readEnv(key).trim();
    return v === '' ? def : v;
  }

  static int(key: string, def: number, min: number, max: number): number {
    const raw = BackupConfig.env(key, String(def));
    const value = /^[0-9]+$/.test(raw) ? parseInt(raw, 10) : def;
    return Math.max(min, Math.min(max, value));
  }

  static bool(key: string, def = false): boolean {
    const raw = BackupConfig.env(key, def ? 'true' : 'false').toLowerCase();
    return ['1', 'true', 'yes', 'on'].includes(raw);
  }

  /** Time zone used for backup file names and logs (APP_TIMEZONE, default Asia/Jakarta). */
  static timezone(): string {
    const zone = BackupConfig.env('APP_TIMEZONE', 'Asia/Jakarta');
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      return zone;
    } catch {
      return 'UTC';
    }
  }

  // ----------------------------------------------------------------- paths

  /** The backup directory. It must live OUTSIDE the website folder. */
  static baseDir(): string {
    let dir = BackupConfig.env('BACKUP_DIR');
    if (dir === '') {
      // CHANGED: on Vercel only the temp folder is writable (backups are made from your own computer).
      if (process.env.VERCEL) {
        dir = path.join(os.tmpdir(), 'FindIT_Backups');
      } else {
        dir = BackupConfig.isWindows() ? 'C:\\FindIT_Backups' : path.join(path.dirname(BackupConfig.root()), 'FindIT_Backups');
      }
    }
    dir = dir.replace(/[\\/]+$/, '');
    BackupConfig.assertOutsideWebsite(dir);
    return dir;
  }

  /** Get (and create if needed) one of the known sub folders. */
  static dir(sub: string): string {
    if (!(SUBDIRS as readonly string[]).includes(sub)) throw new Error('Unknown backup folder.');
    const p = path.join(BackupConfig.baseDir(), sub);
    if (!fs.existsSync(p)) {
      try {
        fs.mkdirSync(p, { recursive: true, mode: 0o700 });
      } catch {
        if (!fs.existsSync(p)) throw new Error('The backup folder could not be created: ' + p);
      }
    }
    return p;
  }

  private static assertOutsideWebsite(dir: string): void {
    let root: string;
    try {
      root = fs.realpathSync(BackupConfig.root());
    } catch {
      return;
    }
    let probe = dir;
    // The folder may not exist yet: test the nearest parent that does.
    while (probe !== '' && !fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    let real: string;
    try {
      real = fs.realpathSync(probe);
    } catch {
      return;
    }
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/';
    if (norm(real).startsWith(norm(root))) {
      throw new Error(
        `BACKUP_DIR must be outside the website folder (${root}), otherwise backups could be downloaded through the web server.`,
      );
    }
  }

  // -------------------------------------------------------------- database

  static dbHost(): string {
    return BackupConfig.env('DB_HOST', '127.0.0.1');
  }

  static dbPort(): string {
    return BackupConfig.env('DB_PORT', '5432');
  }

  /** "disable" | "allow" | ... or '' (DB_SSLMODE, e.g. "require" for Supabase). */
  static sslMode(): string {
    const ssl = BackupConfig.env('DB_SSLMODE').toLowerCase();
    return ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(ssl) ? ssl : '';
  }

  /** The `pg` connection settings for one database (counterpart of the PDO DSN). */
  static connection(database: string, role: 'backup' | 'restore'): {
    host: string; port: number; database: string; user: string; password: string; ssl?: { rejectUnauthorized: boolean } | boolean;
  } {
    const c = BackupConfig.creds(role);
    const ssl = BackupConfig.sslMode();
    return {
      host: BackupConfig.dbHost(),
      port: parseInt(BackupConfig.dbPort(), 10) || 5432,
      database,
      user: c.user,
      password: c.pass,
      ...(ssl !== '' && ssl !== 'disable' && ssl !== 'allow' && ssl !== 'prefer' ? { ssl: { rejectUnauthorized: ssl === 'verify-full' || ssl === 'verify-ca' } } : {}),
    };
  }

  /**
   * Which program makes the backups:
   *   pg_dump - PostgreSQL's own tools (needs pg_dump + pg_restore)
   *   php     - built-in engine (PhpDump port), needs nothing but a database connection
   * BACKUP_ENGINE=auto (default) uses pg_dump when it is installed, otherwise the built-in engine.
   */
  static engine(): 'pg_dump' | 'php' {
    const wanted = BackupConfig.env('BACKUP_ENGINE', 'auto').toLowerCase();
    if (wanted === 'php') return 'php';
    try {
      BackupConfig.tool('pg_dump');
      BackupConfig.tool('pg_restore');
      return 'pg_dump';
    } catch {
      /* fall through */
    }
    return wanted === 'pg_dump' ? 'pg_dump' : 'php';
  }

  /** The one database that backups are made from and restores replace. */
  static dbName(): string {
    return BackupConfig.env('DB_NAME', 'FindIT');
  }

  /** Database login for a job: 'backup' (read only is enough) or 'restore' (needs CREATE DATABASE). */
  static creds(role: string): { user: string; pass: string } {
    const prefix = role === 'restore' ? 'RESTORE_DB_' : 'BACKUP_DB_';
    const user = BackupConfig.env(prefix + 'USER');
    if (user !== '') return { user, pass: BackupConfig.env(prefix + 'PASS') };
    return { user: BackupConfig.env('DB_USER', 'postgres'), pass: BackupConfig.env('DB_PASS') };
  }

  /** Name of the throw-away database used to test restores. */
  static restoreTestDb(): string {
    const name = BackupConfig.env('RESTORE_TEST_DB', 'findit_restore_test');
    // Safety: never let a test restore touch the real database.
    if (!/^[a-z0-9_]{3,40}$/.test(name) || !name.includes('test') || name.toLowerCase() === BackupConfig.dbName().toLowerCase()) {
      throw new Error('RESTORE_TEST_DB must be lowercase letters/digits/underscores, contain "test" and differ from DB_NAME.');
    }
    return name;
  }

  // ------------------------------------------------------------- retention

  /**
   * BACKUP_KEEP_LOCAL=false (the default when REMOTE_DRIVER=supabase): once a backup is verified on
   * the remote copy, the local file is removed again. Never removed unless the remote copy was
   * downloaded again and matched.
   */
  static keepLocal(): boolean {
    return BackupConfig.bool('BACKUP_KEEP_LOCAL', BackupConfig.env('REMOTE_DRIVER', 'none') !== 'supabase');
  }

  static keepDailyDays(): number {
    return BackupConfig.int('BACKUP_KEEP_DAILY_DAYS', 7, 1, 3650);
  }

  /** Skip a scheduled backup if a good one was made less than this many hours ago. */
  static minIntervalHours(): number {
    return BackupConfig.int('BACKUP_MIN_INTERVAL_HOURS', 12, 0, 720);
  }

  // ----------------------------------------------------------------- tools

  /** Full path of a PostgreSQL / OpenSSH program (PG_BIN_DIR first, then usual folders, then PATH). */
  static tool(name: string): string {
    if (toolCache[name]) return toolCache[name];
    const exe = BackupConfig.isWindows() ? name + '.exe' : name;
    const candidates: string[] = [];

    const sortNewest = (list: string[]) => list.sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
    const globVersions = (parent: string, sub: string): string[] => {
      try {
        return sortNewest(fs.readdirSync(parent).map((v) => path.join(parent, v, sub, exe)));
      } catch {
        return [];
      }
    };

    if (['pg_dump', 'pg_restore', 'psql'].includes(name)) {
      const configured = BackupConfig.env('PG_BIN_DIR');
      if (configured !== '') candidates.push(path.join(configured.replace(/[\\/]+$/, ''), exe));
      if (BackupConfig.isWindows()) {
        candidates.push(
          ...globVersions('C:\\Program Files\\PostgreSQL', 'bin'),
          ...globVersions('C:\\Program Files (x86)\\PostgreSQL', 'bin'),
          ...globVersions('C:\\laragon\\bin\\postgresql', 'bin'),
        );
      } else {
        candidates.push(...globVersions('/usr/lib/postgresql', 'bin'));
      }
    } else if (BackupConfig.isWindows()) {
      candidates.push('C:\\Windows\\System32\\OpenSSH\\' + exe);
    }

    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
      if (dir !== '') candidates.push(path.join(dir.replace(/[\\/]+$/, ''), exe));
    }

    for (const c of candidates) {
      try {
        if (fs.statSync(c).isFile()) {
          fs.accessSync(c, fs.constants.X_OK);
          return (toolCache[name] = c);
        }
      } catch {
        /* next */
      }
    }
    throw new Error(`${name} was not found. Install it, or set PG_BIN_DIR in .env (for PostgreSQL, the folder that contains pg_dump).`);
  }

  /** Free-form helper kept for the scripts (hostname shown in logs). */
  static hostname(): string {
    return os.hostname();
  }
}

/** Folder helper used by lib/recovery.ts and the scripts: backupDir('logs'). */
export function backupDir(sub: BackupSubdir): string {
  return BackupConfig.dir(sub);
}