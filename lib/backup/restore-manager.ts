import crypto from 'node:crypto';
import fs from 'node:fs';
import { BackupFailure } from './backup-failure';
import { BackupConfig } from './config';
import { BackupManager } from './backup-manager';
import { BackupStore } from './backup-store';
import { OperationLock } from './operation-lock';
import { DumpConn, PhpDump } from './php-dump';
import { ProcessRunner } from './process-runner';
import { RemoteFactory } from './remote-storage';
import { date, strtotime } from './time';

type Rec = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256File = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

/**
 * Restores the FindIT database from a backup file.
 *
 * Safety rules built into the procedure:
 *  - A pg_dump backup is restored into a NEW temporary database first and checked. Your real database
 *    is not touched until that works. Only then the real database is RENAMED to "<name>_old_<time>"
 *    (never dropped) and the restored one takes its name.
 *  - A backup of the built-in engine is put back in ONE transaction (all or nothing).
 *  - The source backup file is never changed or deleted.
 *  - Only one backup/restore can run at a time (OperationLock).
 *  - The typed confirmation must equal the database name.
 *  - File names are validated; no path or SQL text comes from the user.
 *
 * It needs only .env and the backup folder, so it works when the main database is gone.
 */
export class RestoreManager {
  // ======================================================================
  //  Database state and connections
  // ======================================================================

  private static async connect(database: string, role: 'backup' | 'restore' = 'restore'): Promise<DumpConn> {
    BackupManager.assertPlainName(database);
    return PhpDump.connect(database, role);
  }

  private static async admin(): Promise<DumpConn> {
    return RestoreManager.connect(BackupConfig.env('MAINTENANCE_DB', 'postgres'));
  }

  private static ident(name: string): string {
    BackupManager.assertPlainName(name);
    return '"' + name.replace(/"/g, '""') + '"';
  }

  /** What condition is the main database in? HEALTHY | DAMAGED | MISSING | SERVER_DOWN | AUTH_FAILED | ERROR */
  static async targetState(database: string | null = null): Promise<{ state: string; message: string }> {
    database = database ?? BackupConfig.dbName();

    let admin: DumpConn;
    try {
      admin = await RestoreManager.admin();
    } catch (e) {
      const info = BackupManager.classifyPgError((e as Error).message);
      const state = info.code === 'DB_UNREACHABLE' ? 'SERVER_DOWN' : info.code === 'DB_AUTH' ? 'AUTH_FAILED' : 'ERROR';
      return { state, message: info.message };
    }

    try {
      const exists = await admin.val('SELECT 1 FROM pg_database WHERE datname = :d', { d: database });
      if (!exists) return { state: 'MISSING', message: 'The database "' + database + '" does not exist.' };
    } finally {
      await admin.end();
    }

    let pdo: DumpConn | null = null;
    try {
      pdo = await RestoreManager.connect(database);
      for (const table of BackupManager.EXPECTED_TABLES) await pdo.client.query('SELECT 1 FROM public."' + table + '" LIMIT 1');
      return { state: 'HEALTHY', message: 'The database exists and all tables can be read.' };
    } catch {
      return { state: 'DAMAGED', message: 'The database exists but tables are missing or unreadable.' };
    } finally {
      if (pdo) await pdo.end();
    }
  }

  // ======================================================================
  //  Which backups can be restored
  // ======================================================================

  /**
   * Backups that can be restored. With a remote copy configured (Supabase Storage) the list is exactly
   * what is in the bucket, enriched with the run record. Without a remote, local files are listed.
   */
  static async candidates(includeRemote = true): Promise<Rec[]> {
    const byFile: Record<string, Rec> = {};
    for (const run of await BackupStore.listRuns(500)) {
      if (run.file && !byFile[run.file]) byFile[run.file] = run;
    }

    const items: Rec[] = [];

    if (includeRemote && RemoteFactory.isConfigured()) {
      try {
        const driver = RemoteFactory.create()!;
        for (const kind of ['daily']) {
          for (const remoteFile of await driver.listFiles(kind)) {
            const run = byFile[kind + '/' + remoteFile.name] ?? null;
            items.push({
              kind,
              name: remoteFile.name,
              size: remoteFile.size || Math.trunc(Number(run?.size ?? 0)),
              mtime: remoteFile.mtime || (strtotime(String(run?.finished_at ?? '')) ?? Math.floor(Date.now() / 1000)),
              has_checksum: true,
              type: run?.type ?? kind,
              validation: run?.validation?.status ?? 'NOT_RUN',
              remote: 'SUCCESS',
              run_id: run?.id ?? null,
              source: 'remote',
            });
          }
        }
      } catch (e) {
        BackupStore.log('restore', 'warning', 'remote_list_failed', { detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
      }
    }

    // Files that still sit on this computer (older backups, or BACKUP_KEEP_LOCAL=true).
    const have = items.map((f) => f.kind + '/' + f.name);
    for (const file of await BackupManager.listLocalBackups()) {
      if (have.includes(file.kind + '/' + file.name)) continue;
      file.source = 'local';
      items.push(file);
    }

    return items.sort((a, b) => b.mtime - a.mtime);
  }

  /** The same one-line status text for the website and the terminal. */
  static summaryLine(rec: Rec): string {
    const via = (rec.channel ?? 'web') === 'terminal' ? 'terminal' : 'website';
    const t = rec.finished_at ? strtotime(String(rec.finished_at)) : null;
    const when = t !== null ? date('d M Y, H:i', t) : '-';
    const file = rec.file ? rec.file : 'a backup';

    if ((rec.status ?? '') === 'SUCCESS') {
      let text = 'Restored ' + file + ' from the ' + via + ' on ' + when + '.';
      if (rec.old_database) text += ' Previous database kept as "' + rec.old_database + '".';
      return text;
    }
    return 'Restore of ' + file + ' from the ' + via + ' failed on ' + when + '. ' + String(rec.error ?? '') + ' Nothing was replaced.';
  }

  /** Most recent restore (or null). */
  static async lastRestore(): Promise<Rec | null> {
    for (const item of await BackupStore.listRestores(20)) {
      if ((item.mode ?? '') === 'main' && (item.status ?? '') !== 'REFUSED') {
        item.channel = item.channel ?? (String(item.requested_by ?? '').startsWith('cli:') ? 'terminal' : 'web');
        return item;
      }
    }
    return null;
  }

  // ======================================================================
  //  Restoring the main database
  // ======================================================================

  /** @param opts kind (daily), name, source (local|remote), by, confirm */
  static async restoreMain(opts: Rec): Promise<Rec> {
    const database = BackupConfig.dbName();
    let rec = RestoreManager.newRecord('main', database, opts);

    // Explicit confirmation: the exact database name must be typed (spaces and case are forgiven).
    const typed = String(opts.confirm ?? '').trim();
    if (typed === '' || database.toLowerCase() !== typed.toLowerCase()) {
      return RestoreManager.abort(rec, 'The confirmation text does not match the database name "' + database + '". Type exactly ' + database + ' and try again. Nothing was changed.');
    }

    const lock = OperationLock.acquire('restore', rec.id);
    if (lock === null) return RestoreManager.abort(rec, 'Another backup or restore is already running. Try again when it has finished.');

    let tmpDb: string | null = null;
    let tmpFile: string | null = null;

    try {
      await BackupStore.saveRestore(rec);
      BackupStore.log('restore', 'info', 'restore_started', { restore: rec.id, file: rec.file, source: rec.source, by: rec.requested_by });

      // 1. state of the target database
      const state = await RestoreManager.targetState(database);
      rec.state_before = state.state;
      const bad = ['SERVER_DOWN', 'AUTH_FAILED', 'ERROR'].includes(state.state);
      RestoreManager.step(rec, 'Check the database', bad ? 'FAILED' : 'OK', state.state + ': ' + state.message);
      if (bad) throw new BackupFailure(state.message, 'DB_STATE');

      // 2. the backup file: found, checksum, readable
      const located = await RestoreManager.locateFile(rec, opts);
      const path = located.path;
      tmpFile = located.tmp;
      const run = located.run;
      const info = RestoreManager.verifyFile(path, located.expected);
      RestoreManager.step(rec, 'Verify the backup file', info.ok ? 'OK' : 'FAILED', info.message);
      if (!info.ok) throw new BackupFailure(info.message, 'VERIFY');
      for (const w of info.warnings) rec.warnings.push(w);

      // 3. keep a copy of what exists now (the old database is also kept by renaming it)
      if (['HEALTHY', 'DAMAGED'].includes(state.state)) {
        const safety = await RestoreManager.safetyDump(database);
        RestoreManager.step(rec, 'Save the current database to a file', safety.ok ? 'OK' : 'SKIPPED', safety.message);
        if (safety.ok) rec.safety_backup = safety.file;
      } else {
        RestoreManager.step(rec, 'Save the current database to a file', 'SKIPPED', 'There is no database to save.');
      }

      if (PhpDump.isPhpFormat(path)) {
        // Backup made by the built-in engine: the data is put back into the existing database in ONE
        // transaction (all or nothing). No second database is needed (hosted databases such as Supabase).
        if (!['HEALTHY', 'DAMAGED'].includes(state.state)) {
          throw new BackupFailure('This type of backup can only be restored into a database that already exists. The database "' + database + '" was not found.', 'DB_STATE');
        }
        const conn = await RestoreManager.connect(database);
        try {
          rec.counts = await PhpDump.restore(conn, path, (name, status, detail) => RestoreManager.step(rec, name, status, detail));
        } finally {
          await conn.end();
        }
      } else {
        // 4. restore into a new temporary database and check it
        tmpDb = RestoreManager.tempName(database);
        const admin = await RestoreManager.admin();
        try {
          const built = await RestoreManager.buildDatabase(admin, tmpDb, path, run.table_counts ?? null, rec);
          if (!built.ok) throw new BackupFailure(built.message, 'RESTORE');
          rec.counts = built.counts;

          // 5. swap names (the old database is kept)
          const swap = await RestoreManager.swap(admin, database, tmpDb, state.state !== 'MISSING');
          RestoreManager.step(rec, 'Put the restored database in place', swap.ok ? 'OK' : 'FAILED', swap.message);
          if (!swap.ok) throw new BackupFailure(swap.message, 'SWAP');
          tmpDb = null; // it is now the real database
          rec.old_database = swap.old;
        } finally {
          await admin.end();
        }
      }

      rec.status = 'SUCCESS';
    } catch (e) {
      if (e instanceof BackupFailure) {
        rec.status = 'FAILED';
        rec.error = e.message;
      } else {
        BackupStore.log('restore', 'error', 'unexpected_error', { restore: rec.id, detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
        rec.status = 'FAILED';
        rec.error = 'An unexpected error stopped the restore. Your database was not replaced. See logs/restore.log.';
      }
    }

    // Clean up only OUR temporary artifacts.
    if (tmpDb !== null) await RestoreManager.dropTemp(tmpDb);
    if (tmpFile !== null) {
      try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      try { fs.unlinkSync(tmpFile + '.sha256'); } catch { /* ignore */ }
    }

    rec = await RestoreManager.finish(rec);
    lock.release();

    if (['SUCCESS', 'FAILED'].includes(rec.status) && rec.run_id) {
      const done = rec;
      await BackupStore.updateRun(done.run_id, (run) => {
        run.restores = run.restores ?? [];
        run.restores.push({ id: done.id, at: done.finished_at, by: done.requested_by, channel: done.channel, status: done.status, database: done.database });
        return run;
      });
    }

    return rec;
  }

  // ======================================================================
  //  Test restore (throw-away database)
  // ======================================================================

  /** Restore a backup into the test database and check it. It can only ever touch RESTORE_TEST_DB. */
  static async testRestore(opts: Rec = {}): Promise<Rec> {
    const testDb = BackupConfig.restoreTestDb();

    if (!opts.name) {
      let newest: Rec | null = null;
      for (const file of await RestoreManager.candidates()) {
        if ((file.type ?? '') !== 'pre-restore') {
          newest = file;
          break;
        }
      }
      if (newest === null) {
        const rec = RestoreManager.newRecord('test', testDb, opts);
        return RestoreManager.abort(rec, 'There is no backup to test yet.');
      }
      opts.kind = newest.kind;
      opts.name = newest.name;
      opts.source = newest.source;
    }

    let rec = RestoreManager.newRecord('test', testDb, opts);

    const lock = OperationLock.acquire('restore', rec.id);
    if (lock === null) return RestoreManager.abort(rec, 'Another backup or restore is already running.');

    let tmpFile: string | null = null;

    try {
      await BackupStore.saveRestore(rec);
      BackupStore.log('restore', 'info', 'restore_test_started', { restore: rec.id, file: rec.file });

      const located = await RestoreManager.locateFile(rec, opts);
      tmpFile = located.tmp;
      const path = located.path;
      const info = RestoreManager.verifyFile(path, located.expected);
      RestoreManager.step(rec, 'Verify the backup file', info.ok ? 'OK' : 'FAILED', info.message);
      if (!info.ok) throw new BackupFailure(info.message, 'VERIFY');

      if (PhpDump.isPhpFormat(path)) {
        // A hosted database cannot create a throw-away database. The file is fully decrypted and
        // every table's row count is checked against its end marker instead.
        RestoreManager.step(rec, 'Restore into a test database', 'SKIPPED', 'Not available for this backup type; the whole file was decrypted and its row counts checked instead.');
        rec.counts = PhpDump.inspect(path).counts;
        rec.verify_only = true;
        rec.status = 'SUCCESS';
      } else {
        const admin = await RestoreManager.admin();
        try {
          await RestoreManager.dropDatabase(admin, testDb);
          RestoreManager.step(rec, 'Clear the test database', 'OK', testDb);

          const built = await RestoreManager.buildDatabase(admin, testDb, path, located.run.table_counts ?? null, rec);
          if (!built.ok) throw new BackupFailure(built.message, 'RESTORE');
          rec.counts = built.counts;
          rec.status = 'SUCCESS';
        } finally {
          await admin.end();
        }
      }
    } catch (e) {
      if (e instanceof BackupFailure) {
        rec.status = 'FAILED';
        rec.error = e.message;
      } else {
        BackupStore.log('restore', 'error', 'unexpected_error', { restore: rec.id, detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
        rec.status = 'FAILED';
        rec.error = 'An unexpected error stopped the test. See logs/restore.log.';
      }
    }

    if (tmpFile !== null) {
      try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      try { fs.unlinkSync(tmpFile + '.sha256'); } catch { /* ignore */ }
    }

    rec = await RestoreManager.finish(rec);
    lock.release();
    return rec;
  }

  /** Remove the throw-away test database (only that one). */
  static async dropTestDatabase(): Promise<void> {
    const admin = await RestoreManager.admin();
    try {
      await RestoreManager.dropDatabase(admin, BackupConfig.restoreTestDb());
    } finally {
      await admin.end();
    }
  }

  // ======================================================================
  //  Building blocks
  // ======================================================================

  private static newRecord(mode: string, database: string, opts: Rec): Rec {
    const kind = String(opts.kind ?? '');
    const name = String(opts.name ?? '');
    return {
      id: BackupStore.newRunId(),
      mode,
      status: 'RUNNING',
      database,
      file: kind !== '' && name !== '' ? kind + '/' + name : null,
      source: (opts.source ?? 'local') === 'remote' ? 'remote' : 'local',
      requested_by: opts.by !== undefined && opts.by !== null ? String(opts.by).slice(0, 80) : null,
      channel: String(opts.by ?? '').startsWith('cli:') ? 'terminal' : 'web',
      started_at: BackupStore.now(),
      finished_at: null,
      state_before: null,
      steps: [],
      warnings: [],
      counts: null,
      old_database: null,
      safety_backup: null,
      run_id: null,
      error: null,
    };
  }

  private static step(rec: Rec, name: string, status: string, detail = ''): void {
    rec.steps.push({ name, status, detail, at: BackupStore.now() });
    BackupStore.log('restore', status === 'FAILED' ? 'error' : 'info', 'step', {
      restore: rec.id,
      step: name,
      status,
      detail: ProcessRunner.redact(detail, BackupManager.secrets()),
    });
  }

  private static async finish(rec: Rec): Promise<Rec> {
    rec.finished_at = BackupStore.now();
    try {
      await BackupStore.saveRestore(rec);
    } catch (e) {
      console.error('[FindIT] Could not save restore record: ' + (e as Error).message);
    }
    BackupStore.log('restore', rec.status === 'SUCCESS' ? 'info' : 'error', 'restore_finished', {
      restore: rec.id, mode: rec.mode, status: rec.status, file: rec.file, error: rec.error,
    });
    return rec;
  }

  private static async abort(rec: Rec, message: string): Promise<Rec> {
    // Refused before anything started (e.g. wrong confirmation): not a real restore attempt.
    rec.status = 'REFUSED';
    rec.error = message;
    rec.finished_at = BackupStore.now();
    try {
      await BackupStore.saveRestore(rec);
    } catch {
      /* ignore */
    }
    BackupStore.log('restore', 'warning', 'restore_refused', { restore: rec.id, reason: message, by: rec.requested_by });
    return rec;
  }

  /** Find the file to restore. For a remote file it is first copied to the tmp folder. */
  private static async locateFile(rec: Rec, opts: Rec): Promise<{ path: string; tmp: string | null; expected: string | null; run: Rec }> {
    const kind = String(opts.kind ?? '');
    const name = String(opts.name ?? '');
    RemoteFactory.assertValid(name, kind); // rejects path tricks and odd names

    let run: Rec = {};
    for (const candidate of await BackupStore.listRuns(500)) {
      if ((candidate.file ?? null) === kind + '/' + name) {
        run = candidate;
        rec.run_id = candidate.id;
        break;
      }
    }

    if ((opts.source ?? 'local') === 'remote') {
      const driver = RemoteFactory.create();
      if (driver === null) throw new BackupFailure('No remote copy is configured.', 'REMOTE');

      const tmp = BackupConfig.dir('tmp') + '/restore_' + rec.id + '_' + name;
      try {
        await driver.download(name, kind, tmp);
        await driver.download(name + '.sha256', kind, tmp + '.sha256');
      } catch {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        try { fs.unlinkSync(tmp + '.sha256'); } catch { /* ignore */ }
        throw new BackupFailure('The file could not be fetched from the remote copy.', 'REMOTE');
      }

      const expected = RestoreManager.readChecksum(tmp + '.sha256');
      RestoreManager.step(rec, 'Fetch the backup from the remote copy', 'OK', kind + '/' + name);
      return { path: tmp, tmp, expected, run };
    }

    let path: string;
    try {
      path = BackupManager.resolveLocal(kind, name);
    } catch {
      RestoreManager.step(rec, 'Find the backup file', 'FAILED', 'The backup file was not found.');
      throw new BackupFailure('The backup file was not found.', 'NOT_FOUND');
    }

    const expected = RestoreManager.readChecksum(path + '.sha256') ?? (run.sha256 ?? null);
    RestoreManager.step(rec, 'Find the backup file', 'OK', kind + '/' + name);
    return { path, tmp: null, expected, run };
  }

  private static readChecksum(file: string): string | null {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    const first = fs.readFileSync(file, 'utf8').split(/[ \t\r\n]+/)[0];
    return first && /^[a-f0-9]{64}$/.test(first) ? first : null;
  }

  static verifyFile(path: string, expectedSha: string | null): { ok: boolean; message: string; warnings: string[] } {
    const warnings: string[] = [];

    if (expectedSha === null) {
      warnings.push('No checksum was recorded for this file, so it could only be checked by reading it.');
    } else if (expectedSha !== sha256File(path)) {
      return { ok: false, message: 'The file does not match its checksum. It was changed or damaged.', warnings: [] };
    }

    const check = BackupManager.validateDump(path);
    if (!check.ok) return { ok: false, message: check.message, warnings: [] };

    return { ok: true, message: (expectedSha === null ? 'Readable' : 'Checksum matches') + '; ' + check.message, warnings };
  }

  private static tempName(database: string): string {
    const name = database + '_restoring_' + date('YmdHis');
    BackupManager.assertPlainName(name);
    return name;
  }

  /** Dump the database that is about to be replaced into daily/ (best effort). */
  private static async safetyDump(database: string): Promise<{ ok: boolean; message: string; file: string | null }> {
    try {
      const name = 'findit_pre-restore_' + date('Y-m-d_His') + '.dump';
      const final = BackupConfig.dir('daily') + '/' + name;
      const part = BackupConfig.dir('daily') + '/.' + name + '.part';

      const result = await BackupManager.dumpTo(part, database, 'restore');
      if (!result.ok) return { ok: false, message: 'Skipped (' + result.message + ')', file: null };

      const sha = sha256File(part);
      fs.renameSync(part, final);
      try { fs.chmodSync(final, 0o600); } catch { /* ignore */ }
      fs.writeFileSync(final + '.sha256', sha + '  ' + name + '\n');

      const check = BackupManager.validateDump(final);

      await BackupStore.saveRun({
        id: BackupStore.newRunId(),
        type: 'pre-restore',
        trigger: 'restore',
        started_at: BackupStore.now(),
        finished_at: BackupStore.now(),
        database,
        status: 'SUCCESS',
        file: 'daily/' + name,
        size: fs.statSync(final).size,
        sha256: sha,
        validation: { status: check.ok ? 'PASSED' : 'FAILED', tables: check.tables.length, message: check.ok ? '' : check.message },
        local: { status: 'SUCCESS', error: null },
        remote: { driver: 'none', status: 'NOT_APPLICABLE', attempts: 0 },
        error: null,
        restores: [],
      });

      return { ok: true, message: 'daily/' + name, file: 'daily/' + name };
    } catch {
      return { ok: false, message: 'Skipped (could not write the file).', file: null };
    }
  }

  /** Create `database`, load the backup into it and check the result. */
  private static async buildDatabase(admin: DumpConn, database: string, file: string, expectedCounts: Rec | null, rec: Rec): Promise<{ ok: boolean; message: string; counts: Rec | null }> {
    const fail = (m: string) => ({ ok: false, message: m, counts: null });
    const q = RestoreManager.ident(database);

    try {
      await admin.client.query('CREATE DATABASE ' + q + " ENCODING 'UTF8' TEMPLATE template0");
      RestoreManager.step(rec, 'Create a new empty database', 'OK', database);
    } catch (e) {
      const info = BackupManager.classifyPgError((e as Error).message);
      RestoreManager.step(rec, 'Create a new empty database', 'FAILED', info.message);
      return fail(info.code === 'DB_PERMISSION' ? 'The restore account may not create databases. Set RESTORE_DB_USER / RESTORE_DB_PASS in .env.' : info.message);
    }

    // load the data
    let pgRestore: string;
    try {
      pgRestore = BackupConfig.tool('pg_restore');
    } catch (e) {
      await RestoreManager.dropTemp(database);
      return fail((e as Error).message);
    }

    const creds = BackupConfig.creds('restore');
    const result = await ProcessRunner.run(
      [
        pgRestore, '--no-owner', '--no-privileges', '--exit-on-error', '--no-password',
        '--host=' + BackupConfig.dbHost(), '--port=' + BackupConfig.dbPort(), '--username=' + creds.user,
        '--dbname=' + database, file,
      ],
      { PGPASSWORD: creds.pass },
      900,
    );

    if (result.exit !== 0) {
      const info = BackupManager.classifyPgError(result.stderr, result.timed_out);
      BackupStore.log('restore', 'error', 'pg_restore_failed', { restore: rec.id, exit: result.exit, detail: ProcessRunner.redact(result.stderr, BackupManager.secrets()) });
      RestoreManager.step(rec, 'Load the backup into it', 'FAILED', info.message);
      await RestoreManager.dropTemp(database);
      return fail('The backup could not be loaded: ' + info.message);
    }
    RestoreManager.step(rec, 'Load the backup into it', 'OK', 'pg_restore finished without errors');

    // let the website's own database account use the restored tables
    const grants = await RestoreManager.grantToApp(database);
    RestoreManager.step(rec, 'Give the website account access', grants.ok ? 'OK' : 'SKIPPED', grants.message);

    // validate
    const check = await RestoreManager.validateRestored(database, file, expectedCounts);
    for (const w of check.warnings) rec.warnings.push(w);
    RestoreManager.step(rec, 'Check tables, data and relations', check.ok ? 'OK' : 'FAILED', check.message);

    if (!check.ok) {
      await RestoreManager.dropTemp(database);
      return fail(check.message);
    }
    return { ok: true, message: check.message, counts: check.counts };
  }

  private static async grantToApp(database: string): Promise<{ ok: boolean; message: string }> {
    let pdo: DumpConn | null = null;
    try {
      const app = BackupConfig.env('DB_USER', 'postgres');
      const restoreUser = BackupConfig.creds('restore').user;
      if (app === restoreUser) return { ok: true, message: 'The website uses the same account, nothing to grant.' };

      pdo = await RestoreManager.connect(database);
      const exists = await pdo.val('SELECT 1 FROM pg_roles WHERE rolname = :r', { r: app });
      if (!exists) return { ok: false, message: 'The website account does not exist; nothing was granted.' };

      const role = RestoreManager.ident(app);
      await pdo.client.query('GRANT USAGE ON SCHEMA public TO ' + role);
      await pdo.client.query('GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ' + role);
      await pdo.client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ' + role);
      return { ok: true, message: 'Access given to ' + app + ' (read, insert, update).' };
    } catch {
      return { ok: false, message: 'Could not give access to the website account; grant it manually if the site cannot read data.' };
    } finally {
      if (pdo) await pdo.end();
    }
  }

  private static async validateRestored(database: string, file: string, expectedCounts: Rec | null): Promise<{ ok: boolean; message: string; counts: Rec | null; warnings: string[] }> {
    const warnings: string[] = [];
    let pdo: DumpConn | null = null;
    try {
      pdo = await RestoreManager.connect(database);

      const counts: Record<string, number> = {};
      for (const table of BackupManager.EXPECTED_TABLES) {
        counts[table] = Number(await pdo.val('SELECT COUNT(*) FROM public."' + table + '"'));
      }

      // relations: every foreign key from the backup must exist and be valid
      const fkInDb = Number(await pdo.val("SELECT COUNT(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'public'"));
      const fkInvalid = Number(await pdo.val("SELECT COUNT(*) FROM pg_constraint WHERE contype = 'f' AND NOT convalidated"));

      const list = await ProcessRunner.run([BackupConfig.tool('pg_restore'), '--list', file], {}, 180);
      const fkInDump = (list.stdout.match(/\bFK CONSTRAINT\b/g) ?? []).length;

      if (fkInvalid > 0 || fkInDb < fkInDump) {
        return { ok: false, message: 'Relations between tables are incomplete (' + fkInDb + ' of ' + fkInDump + ' foreign keys valid).', counts, warnings };
      }

      if (counts.admin === 0) warnings.push('The admin table is empty in this backup.');
      if (counts.category === 0) warnings.push('The category table is empty in this backup.');

      if (expectedCounts && typeof expectedCounts === 'object') {
        for (const [table, count] of Object.entries(expectedCounts)) {
          if (table in counts && counts[table] !== Math.trunc(Number(count))) {
            warnings.push('Table ' + table + ' has ' + counts[table] + ' rows; ' + Math.trunc(Number(count)) + ' were counted when the backup was made.');
          }
        }
      }

      const rows = Object.values(counts).reduce((a, b) => a + b, 0);
      return { ok: true, message: Object.keys(counts).length + ' tables readable, ' + rows + ' rows, ' + fkInDb + ' relations valid.', counts, warnings };
    } catch (e) {
      BackupStore.log('restore', 'error', 'validation_error', { detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
      return { ok: false, message: 'The restored database could not be read back.', counts: null, warnings };
    } finally {
      if (pdo) await pdo.end();
    }
  }

  /** Replace `main` by `neu` without ever dropping `main`. */
  private static async swap(admin: DumpConn, main: string, neu: string, mainExists: boolean): Promise<{ ok: boolean; message: string; old: string | null }> {
    const qMain = RestoreManager.ident(main);
    const qNew = RestoreManager.ident(neu);
    const x = (sql: string) => admin.client.query(sql);

    if (!mainExists) {
      try {
        await x('ALTER DATABASE ' + qNew + ' RENAME TO ' + qMain);
        return { ok: true, message: 'The restored database is now "' + main + '".', old: null };
      } catch (e) {
        return { ok: false, message: BackupManager.classifyPgError((e as Error).message).message, old: null };
      }
    }

    const old = main + '_old_' + date('YmdHis');
    const qOld = RestoreManager.ident(old);
    let blocked = false;

    try {
      // keep the website out while the names are swapped
      await x('ALTER DATABASE ' + qMain + ' WITH ALLOW_CONNECTIONS false');
      blocked = true;

      await admin.client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [main]);
      await sleep(500);

      await x('ALTER DATABASE ' + qMain + ' RENAME TO ' + qOld);

      try {
        await x('ALTER DATABASE ' + qNew + ' RENAME TO ' + qMain);
      } catch {
        await x('ALTER DATABASE ' + qOld + ' RENAME TO ' + qMain); // put everything back
        await x('ALTER DATABASE ' + qMain + ' WITH ALLOW_CONNECTIONS true');
        return { ok: false, message: 'The names could not be swapped; the original database was put back.', old: null };
      }

      await x('ALTER DATABASE ' + qOld + ' WITH ALLOW_CONNECTIONS true');
      return { ok: true, message: 'The restored database is now "' + main + '". The previous one was kept as "' + old + '".', old };
    } catch (e) {
      if (blocked) {
        try {
          await x('ALTER DATABASE ' + qMain + ' WITH ALLOW_CONNECTIONS true');
        } catch {
          /* ignore */
        }
      }
      BackupStore.log('restore', 'error', 'swap_failed', { detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
      return {
        ok: false,
        message: 'The database is in use and could not be replaced (close other programs that use it, then try again). Nothing was changed.',
        old: null,
      };
    }
  }

  /** Remove a temporary database that THIS procedure created. */
  private static async dropTemp(database: string): Promise<void> {
    let admin: DumpConn | null = null;
    try {
      if (!database.includes('_restoring_') && database !== BackupConfig.restoreTestDb()) return; // never drop anything that is not ours
      admin = await RestoreManager.admin();
      await RestoreManager.dropDatabase(admin, database);
    } catch {
      BackupStore.log('restore', 'warning', 'temp_cleanup_failed', { database });
    } finally {
      if (admin) await admin.end();
    }
  }

  private static async dropDatabase(admin: DumpConn, database: string): Promise<void> {
    const q = RestoreManager.ident(database);
    const exists = await admin.val('SELECT 1 FROM pg_database WHERE datname = :d', { d: database });
    if (!exists) return;

    // Only throw-away databases may be dropped here.
    if (!database.includes('_restoring_') && database !== BackupConfig.restoreTestDb()) {
      throw new Error('Refusing to drop a database that is not a restore test database.');
    }

    await admin.client.query('ALTER DATABASE ' + q + ' WITH ALLOW_CONNECTIONS false');
    await admin.client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [database]);
    await sleep(300);
    await admin.client.query('DROP DATABASE ' + q);
  }
}
