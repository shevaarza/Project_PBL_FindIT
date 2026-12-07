import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { BackupFailure } from './backup-failure';
import { BackupConfig } from './config';
import { BackupStore } from './backup-store';
import { OperationLock } from './operation-lock';
import { PhpDump } from './php-dump';
import { ProcessRunner } from './process-runner';
import { RemoteFactory } from './remote-storage';
import { RestoreManager } from './restore-manager';
import { date, strtotime, time } from './time';
import crypto from 'node:crypto';

type Rec = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export { BackupFailure };

/**
 * Creates, validates, copies and cleans up database backups.
 *
 * One backup = a dump file (.dump) plus a .sha256 checksum file, plus a run record in the database
 * (table backup_history).
 *
 * Status of a run:
 *   RUNNING          in progress
 *   SUCCESS          local copy valid AND remote copy verified
 *   PARTIAL_SUCCESS  local copy valid, but the remote copy is missing/failed/not configured
 *   FAILED           no valid local copy was made
 */
export class BackupManager {
  /** Tables that must be inside every backup. */
  static readonly EXPECTED_TABLES = ['User', 'admin', 'category', 'claim', 'item', 'location', 'notification'];

  private static readonly MIN_DUMP_BYTES = 1024;

  // ======================================================================
  //  Running a backup
  // ======================================================================

  /**
   * @param type auto | daily | manual (auto and daily are the scheduled kinds)
   * @param opts force, trigger (task|cli|dashboard), by, retries, retry_delay
   */
  static async run(type = 'auto', opts: Rec = {}): Promise<{ status: string; message: string; runs: Rec[] }> {
    if (!['auto', 'daily', 'manual'].includes(type)) throw new Error('Unknown backup type.');

    const force = !!opts.force || type === 'manual';
    const context = {
      trigger: String(opts.trigger ?? 'cli'),
      by: opts.by !== undefined && opts.by !== null ? String(opts.by) : null,
      retries: Math.max(1, Math.trunc(Number(opts.retries ?? 1))),
      retry_delay: Math.max(1, Math.trunc(Number(opts.retry_delay ?? 30))),
    };

    const lock = OperationLock.acquire('backup');
    if (lock === null) return { status: 'BUSY', message: 'Another backup or restore is already running.', runs: [] };

    try {
      await BackupManager.reapStale();

      // A laptop that was just switched on must not trigger endless repeat backups.
      if (!force && ['auto', 'daily'].includes(type)) {
        const recent = await BackupManager.recentGoodBackup(BackupConfig.minIntervalHours());
        if (recent !== null) {
          BackupStore.log('backup', 'info', 'skipped_recent_backup', { last_run: recent.id });
          const retried = await BackupManager.retryPendingRemote();
          return {
            status: 'SKIPPED',
            message: 'A backup was already made at ' + recent.finished_at + '. Use --force to make another one.',
            runs: retried,
          };
        }
      }

      const runs: Rec[] = [];
      runs.push(await BackupManager.makeBackup(type === 'manual' ? 'manual' : 'daily', context));

      // Earlier copies that never reached the remote get another chance now.
      for (const retried of await BackupManager.retryPendingRemote(runs.map((r) => r.id))) runs.push(retried);

      const anyLocalOk = runs.some((r) => (r.local?.status ?? '') === 'SUCCESS');

      // Old backups are only removed after a NEW valid backup exists.
      if (anyLocalOk) await BackupManager.applyRetention();

      return { status: runs[0].status, message: BackupManager.statusMessage(runs[0]), runs };
    } finally {
      lock.release();
    }
  }

  /** Only retry the copies that are missing on the remote (used by --retry-remote). */
  static async retryRemoteOnly(): Promise<{ status: string; message: string; runs: Rec[] }> {
    const lock = OperationLock.acquire('backup');
    if (lock === null) return { status: 'BUSY', message: 'Another backup or restore is already running.', runs: [] };
    try {
      await BackupManager.reapStale();
      const runs = await BackupManager.retryPendingRemote();
      return { status: 'DONE', message: runs.length + ' remote copy attempt(s) made.', runs };
    } finally {
      lock.release();
    }
  }

  private static newRecord(type: string, context: Rec): Rec {
    return {
      id: BackupStore.newRunId(),
      type,
      trigger: context.trigger,
      requested_by: context.by,
      started_at: BackupStore.now(),
      finished_at: null,
      database: BackupConfig.dbName(),
      status: 'RUNNING',
      file: null,
      size: null,
      sha256: null,
      pg_dump_version: null,
      validation: { status: 'NOT_RUN', tables: 0, message: '' },
      local: { status: 'PENDING', error: null },
      remote: {
        driver: RemoteFactory.driver(),
        status: 'PENDING',
        attempts: 0,
        last_attempt: null,
        verified_at: null,
        error: null,
      },
      error: null,
      restores: [],
    };
  }

  /** Make one new dump (daily or manual). */
  private static async makeBackup(kind: string, context: Rec): Promise<Rec> {
    const run = BackupManager.newRecord(kind, context);
    await BackupStore.saveRun(run);
    BackupStore.log('backup', 'info', 'backup_started', { run: run.id, type: kind, trigger: context.trigger });

    let partFile: string | null = null;

    try {
      const name = 'findit_' + date('Y-m-d_His') + '.dump';
      const dir = BackupConfig.dir('daily');
      const final = dir + '/' + name;
      partFile = dir + '/.' + name + '.part';

      run.engine = BackupConfig.engine();
      run.pg_dump_version = run.engine === 'php' ? null : await BackupManager.toolVersion('pg_dump');

      // 1. dump (with a few retries when PostgreSQL is simply not ready yet)
      let result: Rec | null = null;
      for (let attempt = 1; attempt <= context.retries; attempt++) {
        result = await BackupManager.dumpTo(partFile, null, 'backup');
        if (result.ok || !result.retryable || attempt === context.retries) break;
        BackupStore.log('backup', 'warning', 'database_not_ready_retrying', { run: run.id, attempt });
        await sleep(context.retry_delay * 1000);
      }
      if (!result!.ok) throw new BackupFailure(result!.message, result!.code);

      // 2. validate BEFORE the file is allowed to look like a backup
      const check = BackupManager.validateDump(partFile);
      run.validation = { status: check.ok ? 'PASSED' : 'FAILED', tables: check.tables.length, message: check.message };
      if (!check.ok) throw new BackupFailure('The backup file did not pass validation: ' + check.message, 'VALIDATION');

      // 3. checksum, move into place, checksum file
      const data = fs.readFileSync(partFile);
      const sha = crypto.createHash('sha256').update(data).digest('hex');
      const size = data.length;

      try {
        fs.renameSync(partFile, final);
      } catch {
        throw new BackupFailure('The backup file could not be moved into place.', 'FILESYSTEM');
      }
      try { fs.chmodSync(final, 0o600); } catch { /* ignore */ }
      fs.writeFileSync(final + '.sha256', sha + '  ' + name + '\n');

      run.file = 'daily/' + name;
      run.size = size;
      run.sha256 = sha;
      run.table_counts = await BackupManager.tableCounts();
      run.local = { status: 'SUCCESS', error: null };
      partFile = null;
    } catch (e) {
      if (e instanceof BackupFailure) {
        run.local = { status: 'FAILED', error: e.message };
        run.error = e.message;
        run.error_code = e.codeName;
      } else {
        BackupStore.log('backup', 'error', 'unexpected_error', { run: run.id, detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
        run.local = { status: 'FAILED', error: 'An unexpected error stopped the backup. See the log.' };
        run.error = run.local.error;
        run.error_code = 'UNEXPECTED';
      }
    }

    if (partFile !== null) {
      try { fs.unlinkSync(partFile); } catch { /* ignore */ }
    }

    if (run.local.status === 'SUCCESS') {
      await BackupManager.sendRemote(run);
      BackupManager.dropLocalIfRemoteOk(run);
    } else {
      run.remote.status = 'SKIPPED';
    }

    return BackupManager.finish(run);
  }

  private static async finish(run: Rec): Promise<Rec> {
    run.finished_at = BackupStore.now();
    run.status = BackupManager.computeStatus(run);
    await BackupStore.saveRun(run);

    BackupStore.log('backup', run.status === 'FAILED' ? 'error' : 'info', 'backup_finished', {
      run: run.id,
      type: run.type,
      status: run.status,
      file: run.file,
      size: run.size,
      local: run.local.status,
      remote: run.remote.status,
      error: run.error,
    });
    return run;
  }

  static computeStatus(run: Rec): string {
    if ((run.local?.status ?? '') !== 'SUCCESS') {
      return (run.status ?? '') === 'RUNNING' && (run.local?.status ?? '') === 'PENDING' ? 'RUNNING' : 'FAILED';
    }
    return (run.remote?.status ?? '') === 'SUCCESS' ? 'SUCCESS' : 'PARTIAL_SUCCESS';
  }

  private static statusMessage(run: Rec): string {
    switch (run.status) {
      case 'SUCCESS':
        return 'Backup saved locally and verified on the remote copy.';
      case 'PARTIAL_SUCCESS':
        return run.remote.status === 'NOT_CONFIGURED'
          ? 'Backup saved locally. No remote copy is configured, so there is only ONE copy.'
          : 'Backup saved locally, but the remote copy failed: ' + (run.remote.error ?? 'unknown error');
      default:
        return 'Backup failed: ' + (run.error ?? 'unknown error');
    }
  }

  // ======================================================================
  //  pg_dump and validation
  // ======================================================================

  /** Dump a database into targetFile (custom format, or the built-in engine's format). */
  static async dumpTo(targetFile: string, database: string | null = null, role: 'backup' | 'restore' = 'backup'): Promise<{ ok: boolean; code: string; message: string; retryable: boolean }> {
    database = database ?? BackupConfig.dbName();
    BackupManager.assertPlainName(database);

    if (BackupConfig.engine() === 'php') return BackupManager.dumpWithPhp(targetFile, database, role);

    const creds = BackupConfig.creds(role);

    let pgDump: string;
    try {
      pgDump = BackupConfig.tool('pg_dump');
    } catch (e) {
      return { ok: false, code: 'NO_PG_DUMP', message: (e as Error).message, retryable: false };
    }

    const command = [
      pgDump,
      '--format=custom',
      '--compress=6',
      '--no-owner',
      '--no-password',
      '--host=' + BackupConfig.dbHost(),
      '--port=' + BackupConfig.dbPort(),
      '--username=' + creds.user,
      '--file=' + targetFile,
      '--dbname=' + database,
    ];

    const result = await ProcessRunner.run(command, { PGPASSWORD: creds.pass }, 900);
    if (result.exit === 0 && fs.existsSync(targetFile)) return { ok: true, code: 'OK', message: '', retryable: false };

    try { fs.unlinkSync(targetFile); } catch { /* ignore */ }
    const failure = BackupManager.classifyPgError(result.stderr, result.timed_out);

    BackupStore.log('backup', 'error', 'pg_dump_failed', {
      code: failure.code,
      exit: result.exit,
      detail: ProcessRunner.redact(result.stderr, BackupManager.secrets()),
    });
    return { ok: false, ...failure };
  }

  /** Dump with the built-in engine (no pg_dump needed). */
  private static async dumpWithPhp(targetFile: string, database: string, role: 'backup' | 'restore') {
    let conn;
    try {
      conn = await PhpDump.connect(database, role);
      await PhpDump.write(conn, targetFile);
      return { ok: true, code: 'OK', message: '', retryable: false };
    } catch (e) {
      try { fs.unlinkSync(targetFile); } catch { /* ignore */ }
      if (e instanceof BackupFailure) return { ok: false, code: e.codeName, message: e.message, retryable: false };

      const detail = PhpDump.safeError(e);
      const failure = BackupManager.classifyPgError(detail);
      BackupStore.log('backup', 'error', 'php_dump_failed', { code: failure.code, detail: ProcessRunner.redact(detail, BackupManager.secrets()) });
      return { ok: false, ...failure };
    } finally {
      if (conn) await conn.end();
    }
  }

  /** Turn raw PostgreSQL tool output into a safe message (details only go to the log). */
  static classifyPgError(stderr: string, timedOut = false): { code: string; message: string; retryable: boolean } {
    if (timedOut) return { code: 'TIMEOUT', message: 'The database tool took too long and was stopped.', retryable: false };
    if (/could not connect|connection refused|econnrefused|timed out|server closed the connection|starting up|not accepting connections|could not translate host|enotfound/i.test(stderr)) {
      return { code: 'DB_UNREACHABLE', message: 'PostgreSQL cannot be reached. Check that the PostgreSQL service is running.', retryable: true };
    }
    if (/password authentication failed|no password supplied|authentication failed|role ".*" does not exist/i.test(stderr)) {
      return { code: 'DB_AUTH', message: 'The database login was rejected. Check the backup account in .env.', retryable: false };
    }
    if (/database ".*" does not exist/i.test(stderr)) {
      return { code: 'DB_MISSING', message: 'The database does not exist. Use the recovery procedure (npm run restore).', retryable: false };
    }
    if (/server version mismatch|unsupported version/i.test(stderr)) {
      return { code: 'PG_VERSION', message: 'pg_dump is older than the PostgreSQL server. Set PG_BIN_DIR to the matching version.', retryable: false };
    }
    if (/permission denied/i.test(stderr)) {
      return { code: 'DB_PERMISSION', message: 'The database account does not have enough permission for this job.', retryable: false };
    }
    return { code: 'PG_ERROR', message: 'The database tool reported an error. See logs/backup.log.', retryable: false };
  }

  /**
   * Check that a dump can really be used: size, format header, and that pg_restore can read its
   * contents and finds every expected table + its data. (Files of the built-in engine check themselves.)
   * The pg_restore branch is asynchronous in spirit, but kept synchronous through spawnSync.
   */
  static validateDump(file: string): { ok: boolean; message: string; tables: string[]; missing: string[] } {
    const fail = (m: string, t: string[] = [], missing: string[] = []) => ({ ok: false, message: m, tables: t, missing });

    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return fail('The file does not exist.');

    // Backups made by the built-in engine are checked by the engine itself.
    if (PhpDump.isPhpFormat(file)) return PhpDump.validate(file);

    if (fs.statSync(file).size < BackupManager.MIN_DUMP_BYTES) return fail('The file is empty or too small.');

    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(5);
    fs.readSync(fd, head, 0, 5, 0);
    fs.closeSync(fd);
    if (head.toString('latin1') !== 'PGDMP') return fail('The file is not a PostgreSQL backup.');

    let pgRestore: string;
    try {
      pgRestore = BackupConfig.tool('pg_restore');
    } catch (e) {
      return fail((e as Error).message);
    }

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
    const list = spawnSync(pgRestore, ['--list', file], { encoding: 'utf8', timeout: 180_000, env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'en' }, maxBuffer: 50 * 1024 * 1024 });
    if (list.status !== 0) return fail('pg_restore cannot read this file (it may be damaged).');

    const tables = new Set<string>();
    const withData = new Set<string>();
    for (const line of String(list.stdout).split(/\r?\n/)) {
      let m = line.match(/;\s+\d+\s+\d+\s+TABLE DATA\s+public\s+"?([^"\s]+)"?(\s|$)/);
      if (m) {
        withData.add(m[1]);
        continue;
      }
      m = line.match(/;\s+\d+\s+\d+\s+TABLE\s+public\s+"?([^"\s]+)"?(\s|$)/);
      if (m) tables.add(m[1]);
    }

    const missing = BackupManager.EXPECTED_TABLES.filter((t) => !tables.has(t) || !withData.has(t));
    if (missing.length) return fail('Missing tables: ' + missing.join(', '), [...tables], missing);

    return { ok: true, message: 'All ' + BackupManager.EXPECTED_TABLES.length + ' tables found.', tables: [...tables], missing: [] };
  }

  /** Rows per table right now (informational). Null when it cannot be read; a backup never fails because of this. */
  static async tableCounts(database: string | null = null, role: 'backup' | 'restore' = 'backup'): Promise<Record<string, number> | null> {
    let client: Client | null = null;
    try {
      database = database ?? BackupConfig.dbName();
      BackupManager.assertPlainName(database);
      client = new Client({ ...BackupConfig.connection(database, role), connectionTimeoutMillis: 10_000 });
      client.on('error', () => undefined);
      await client.connect();
      const counts: Record<string, number> = {};
      for (const table of BackupManager.EXPECTED_TABLES) {
        counts[table] = Number((await client.query('SELECT COUNT(*) FROM public."' + table + '"')).rows[0].count);
      }
      return counts;
    } catch {
      return null;
    } finally {
      if (client) await client.end().catch(() => undefined);
    }
  }

  static async toolVersion(tool: string): Promise<string | null> {
    try {
      const r = await ProcessRunner.run([BackupConfig.tool(tool), '--version'], {}, 20);
      const m = r.stdout.match(/(\d+(\.\d+)*)/);
      return r.exit === 0 && m ? m[1] : null;
    } catch {
      return null;
    }
  }

  /** Database and tool names that end up on a command line must be plain. */
  static assertPlainName(name: string): void {
    if (!/^[A-Za-z0-9_.-]{1,63}$/.test(name)) throw new Error('The database name contains unsupported characters.');
  }

  /** Values that must never appear in a log line. */
  static secrets(): string[] {
    return [BackupConfig.creds('backup').pass, BackupConfig.creds('restore').pass, BackupConfig.env('DB_PASS'), BackupConfig.env('APP_ENC_KEY')];
  }

  // ======================================================================
  //  Remote copy
  // ======================================================================

  /** Copy a finished local backup to the remote storage and verify it there. (Changes `run` in place.) */
  private static async sendRemote(run: Rec): Promise<void> {
    const remote = run.remote;
    remote.driver = RemoteFactory.driver();

    if (!RemoteFactory.isConfigured()) {
      remote.status = 'NOT_CONFIGURED';
      remote.error = null;
      return;
    }

    remote.attempts = Math.trunc(Number(remote.attempts)) + 1;
    remote.last_attempt = BackupStore.now();

    try {
      const driver = RemoteFactory.create()!;
      const [kind, name] = String(run.file).split('/', 2) as [string, string];
      const p = BackupConfig.dir(kind) + '/' + name;

      if (!fs.existsSync(p)) throw new Error('The local file is gone, nothing to send.');

      await driver.upload(p, name, kind);
      await driver.upload(p + '.sha256', name + '.sha256', kind);

      // "Uploaded" is not enough: ask the remote what it actually stored.
      const stat = await driver.stat(name, kind);
      if (stat === null) throw new Error('The remote copy cannot be found after upload.');
      if (stat.size !== Math.trunc(Number(run.size)) || String(run.sha256) !== String(stat.sha256)) {
        throw new Error('The remote copy does not match the local file (size or checksum).');
      }

      remote.status = 'SUCCESS';
      remote.verified_at = BackupStore.now();
      remote.error = null;
      remote.location = driver.describe();
    } catch (e) {
      remote.status = 'FAILED';
      remote.error = (e as Error).message;
      BackupStore.log('backup', 'warning', 'remote_copy_failed', {
        run: run.id,
        detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()),
      });
    }
  }

  /** With BACKUP_KEEP_LOCAL=false: remove the local file, but only after the remote copy was verified. */
  private static dropLocalIfRemoteOk(run: Rec): void {
    if (BackupConfig.keepLocal() || (run.remote?.status ?? '') !== 'SUCCESS' || !run.file || run.file_deleted_at) return;

    const [kind, name] = String(run.file).split('/', 2) as [string, string];
    const p = BackupConfig.dir(kind) + '/' + name;

    try { fs.unlinkSync(p + '.sha256'); } catch { /* ignore */ }
    if (fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {
        return; // could not remove it: keep the record honest
      }
    }

    run.file_deleted_at = BackupStore.now();
    run.local_removed = true;
    BackupStore.log('backup', 'info', 'local_copy_removed', { run: run.id, file: run.file });
  }

  /** Retry the remote copy of earlier backups that still have no verified remote copy. */
  private static async retryPendingRemote(skipIds: string[] = []): Promise<Rec[]> {
    if (!RemoteFactory.isConfigured()) return [];
    const updated: Rec[] = [];

    for (const run of await BackupStore.listRuns(60)) {
      if (updated.length >= 10) break;

      const pending =
        (run.local?.status ?? '') === 'SUCCESS' &&
        !run.file_deleted_at &&
        ['FAILED', 'PENDING', 'NOT_CONFIGURED'].includes(run.remote?.status ?? '') &&
        !skipIds.includes(run.id) &&
        !!run.file;
      if (!pending) continue;

      const [kind, name] = String(run.file).split('/', 2) as [string, string];
      if (!fs.existsSync(BackupConfig.dir(kind) + '/' + name)) continue;

      BackupStore.log('backup', 'info', 'remote_retry', { run: run.id });
      await BackupManager.sendRemote(run);
      BackupManager.dropLocalIfRemoteOk(run);
      run.status = BackupManager.computeStatus(run);
      await BackupStore.saveRun(run);
      updated.push(run);
    }
    return updated;
  }

  // ======================================================================
  //  Retention and housekeeping
  // ======================================================================

  private static async applyRetention(): Promise<string[]> {
    const deleted: string[] = [];
    const limits: Record<string, number> = { daily: BackupConfig.keepDailyDays() * 86400 };

    for (const [kind, maxAge] of Object.entries(limits)) {
      const dir = BackupConfig.dir(kind);
      const files = fs
        .readdirSync(dir)
        .filter((f) => /^findit_.*\.dump$/.test(f))
        .map((f) => ({ file: path.join(dir, f), mtime: Math.floor(fs.statSync(path.join(dir, f)).mtimeMs / 1000) }))
        .sort((a, b) => b.mtime - a.mtime);

      // The newest file in each folder is never deleted, however old it is.
      for (const f of files.slice(1)) {
        if (time() - f.mtime <= maxAge) continue;
        const name = path.basename(f.file);
        try { fs.unlinkSync(f.file + '.sha256'); } catch { /* ignore */ }
        try {
          fs.unlinkSync(f.file);
          deleted.push(kind + '/' + name);
          await BackupManager.markFileDeleted(kind + '/' + name);
          BackupStore.log('backup', 'info', 'retention_deleted', { scope: 'local', file: kind + '/' + name });
        } catch {
          /* could not delete */
        }
      }
    }

    // Leftovers of interrupted work.
    const tmpDir = BackupConfig.dir('tmp');
    for (const f of fs.readdirSync(tmpDir)) {
      const p = path.join(tmpDir, f);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && time() - Math.floor(st.mtimeMs / 1000) > 86400) fs.unlinkSync(p);
      } catch {
        /* ignore */
      }
    }

    if (RemoteFactory.isConfigured() && BackupConfig.bool('REMOTE_RETENTION_BY_APP', RemoteFactory.driver() === 'supabase')) {
      await BackupManager.applyRemoteRetention(limits);
    }
    return deleted;
  }

  /** Optional: let this app delete old remote copies. Better done on the server itself. */
  private static async applyRemoteRetention(limits: Record<string, number>): Promise<void> {
    try {
      const driver = RemoteFactory.create()!;
      for (const [kind, maxAge] of Object.entries(limits)) {
        const files = (await driver.listFiles(kind)).sort((a, b) => b.mtime - a.mtime);
        for (const file of files.slice(1)) {
          if (time() - file.mtime > maxAge) {
            await driver.delete(file.name, kind);
            await BackupManager.markRemoteDeleted(kind + '/' + file.name);
            BackupStore.log('backup', 'info', 'retention_deleted', { scope: 'remote', file: kind + '/' + file.name });
          }
        }
      }
    } catch (e) {
      BackupStore.log('backup', 'warning', 'remote_retention_failed', { detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
    }
  }

  private static async markRemoteDeleted(relative: string): Promise<void> {
    for (const run of await BackupStore.listRuns(500)) {
      if ((run.file ?? null) === relative && !run.remote_deleted_at) {
        run.remote_deleted_at = BackupStore.now();
        run.file_deleted_at = run.file_deleted_at ?? BackupStore.now();
        await BackupStore.saveRun(run);
      }
    }
  }

  private static async markFileDeleted(relative: string): Promise<void> {
    for (const run of await BackupStore.listRuns(500)) {
      if ((run.file ?? null) === relative && !run.file_deleted_at) {
        run.file_deleted_at = BackupStore.now();
        await BackupStore.saveRun(run);
      }
    }
  }

  /** A run left in RUNNING state by a crashed process is closed as FAILED. */
  private static async reapStale(): Promise<void> {
    for (const run of await BackupStore.listRuns(50)) {
      if ((run.status ?? '') === 'RUNNING') {
        run.status = 'FAILED';
        run.finished_at = BackupStore.now();
        run.error = 'The process stopped before it finished.';
        if ((run.local?.status ?? '') === 'PENDING') run.local = { status: 'FAILED', error: run.error };
        await BackupStore.saveRun(run);
      }
    }
  }

  private static async recentGoodBackup(hours: number): Promise<Rec | null> {
    if (hours <= 0) return null;
    for (const run of await BackupStore.listRuns(30)) {
      const finished = strtotime(run.finished_at);
      if (
        ['daily', 'manual'].includes(run.type ?? '') &&
        (run.local?.status ?? '') === 'SUCCESS' &&
        (!run.file_deleted_at || (run.local_removed && (run.remote?.status ?? '') === 'SUCCESS')) &&
        run.finished_at &&
        finished !== null &&
        finished > time() - hours * 3600
      ) {
        return run;
      }
    }
    return null;
  }

  // ======================================================================
  //  Reading state (dashboard, restore lists)
  // ======================================================================

  /** History for the dashboard; a RUNNING record without a live process shows as FAILED. */
  static async history(limit = 100): Promise<Rec[]> {
    const running = OperationLock.running();
    const runs = await BackupStore.listRuns(limit);
    for (const run of runs) {
      if ((run.status ?? '') === 'RUNNING' && (!running || (running.run_id ?? run.id) !== run.id)) {
        // Only the newest RUNNING record can belong to a live process.
        if (!running) {
          run.status = 'FAILED';
          run.error = run.error ?? 'The process stopped before it finished.';
        }
      }
    }
    return runs;
  }

  /** Backup files that exist on this computer, newest first. */
  static async listLocalBackups(): Promise<Rec[]> {
    const byFile: Record<string, Rec> = {};
    for (const run of await BackupStore.listRuns(500)) {
      if (run.file && !run.file_deleted_at && !byFile[run.file]) byFile[run.file] = run;
    }

    const items: Rec[] = [];
    for (const kind of ['daily']) {
      const dir = BackupConfig.dir(kind);
      for (const name of fs.readdirSync(dir)) {
        if (!/^findit_.*\.dump$/.test(name) || !RemoteFactory.safeName(name)) continue;
        const p = path.join(dir, name);
        const st = fs.statSync(p);
        const run = byFile[kind + '/' + name] ?? null;
        items.push({
          kind,
          name,
          size: st.size,
          mtime: Math.floor(st.mtimeMs / 1000),
          has_checksum: fs.existsSync(p + '.sha256'),
          type: run?.type ?? 'unknown',
          validation: run?.validation?.status ?? 'NOT_RUN',
          remote: run?.remote?.status ?? 'UNKNOWN',
          run_id: run?.id ?? null,
        });
      }
    }
    return items.sort((a, b) => b.mtime - a.mtime);
  }

  /**
   * Safe full path of a local backup file. Rejects anything that is not exactly one of our own
   * files inside daily/ (path traversal, symlinks, odd names).
   */
  static resolveLocal(kind: string, name: string): string {
    RemoteFactory.assertValid(name, kind);
    if (name.endsWith('.sha256')) throw new Error('Invalid backup file name.');

    let base: string;
    let real: string;
    const p0 = () => {
      base = fs.realpathSync(BackupConfig.dir(kind));
      const p = base + path.sep + name;
      real = fs.realpathSync(p);
      if (fs.lstatSync(p).isSymbolicLink() || !fs.statSync(real).isFile() || path.dirname(real) !== base) throw new Error('x');
    };
    try {
      p0();
    } catch {
      throw new Error('The backup file was not found.');
    }
    return real!;
  }

  /** Everything the Backup Management page needs. */
  static async summary(): Promise<Rec> {
    const runs = await BackupManager.history(200);
    const real = runs.filter((r) => (r.type ?? '') !== 'pre-restore');

    const lastRun = real[0] ?? null;
    let lastLocal: Rec | null = null;
    let lastFull: Rec | null = null;
    let lastTest: Rec | null = null;

    for (const run of real) {
      if (lastLocal === null && (run.local?.status ?? '') === 'SUCCESS') lastLocal = run;
      if (lastFull === null && (run.status ?? '') === 'SUCCESS') lastFull = run;
    }

    for (const rec of await BackupStore.listRestores(30)) {
      if ((rec.mode ?? '') === 'test' && ['SUCCESS', 'FAILED'].includes(rec.status ?? '')) {
        const ok = rec.status === 'SUCCESS';
        lastTest = {
          id: rec.id,
          tested_at: rec.finished_at ?? null,
          file: rec.file ?? null,
          ok,
          message: ok
            ? rec.verify_only
              ? 'The backup file was fully read and checked (not restored into a test database).'
              : 'The backup was restored and checked successfully.'
            : rec.error ?? '',
          counts: rec.counts ?? null,
        };
        break;
      }
    }

    // With Supabase configured this is the list of files in the bucket.
    let files: Rec[];
    try {
      files = await RestoreManager.candidates();
    } catch {
      files = await BackupManager.listLocalBackups();
    }
    const totalSize = files.reduce((a, f) => a + Number(f.size ?? 0), 0);

    const remoteInfo: Rec = { driver: RemoteFactory.driver(), configured: RemoteFactory.isConfigured(), description: null, error: null };
    if (remoteInfo.configured) {
      try {
        remoteInfo.description = RemoteFactory.create()!.describe();
      } catch (e) {
        remoteInfo.error = (e as Error).message;
      }
    }

    let pendingRemote = 0;
    for (const run of real) {
      if ((run.local?.status ?? '') === 'SUCCESS' && !run.file_deleted_at && ['FAILED', 'PENDING', 'NOT_CONFIGURED'].includes(run.remote?.status ?? '')) {
        pendingRemote++;
      }
    }

    const warnings: string[] = [];
    if (lastLocal === null) {
      warnings.push('No backup has been made yet. Press "Backup Now".');
    } else if ((strtotime(lastLocal.finished_at) ?? 0) < time() - 36 * 3600) {
      warnings.push('The last good backup is older than 36 hours.');
    }
    if (!remoteInfo.configured) {
      warnings.push('No remote copy is configured: every backup exists on this computer only.');
    } else if (remoteInfo.error !== null) {
      warnings.push('The remote settings are invalid: ' + remoteInfo.error);
    } else if (pendingRemote > 0) {
      warnings.push(pendingRemote + ' backup(s) have no verified remote copy yet.');
    }
    const engine = BackupConfig.engine();
    if (engine === 'pg_dump') {
      try {
        BackupConfig.tool('pg_dump');
      } catch {
        warnings.push('pg_dump was not found. Set PG_BIN_DIR in .env, or set BACKUP_ENGINE=php.');
      }
    }

    return {
      base_dir: BackupConfig.baseDir(),
      engine,
      running: OperationLock.running(),
      last_run: lastRun,
      last_local: lastLocal,
      last_full: lastFull,
      remote: remoteInfo,
      pending_remote: pendingRemote,
      counts: {
        daily: files.filter((f) => f.kind === 'daily').length,
        total: files.length,
        bytes: totalSize,
      },
      restore_test: lastTest,
      warnings,
    };
  }
}
