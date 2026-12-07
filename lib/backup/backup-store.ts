import crypto from 'node:crypto';
import fs from 'node:fs';
import { BackupConfig } from './config';
import { BackupDb } from './backup-db';
import { date, strtotime } from './time';

type Rec = Record<string, any>;

/**
 * Records of every backup / restore run. They are stored in the database (tables backup_history
 * and restore_history), so what the admin page shows is exactly what is in the database.
 * Plain text logs (logs/backup.log, logs/restore.log) stay as files, for debugging only.
 */
export class BackupStore {
  private static readonly LOG_MAX_BYTES = 5 * 1024 * 1024;

  static newRunId(): string {
    return date('Ymd-His') + '-' + crypto.randomBytes(2).toString('hex');
  }

  static validRunId(id: string): boolean {
    return /^\d{8}-\d{6}-[a-f0-9]{4}$/.test(id);
  }

  static now(): string {
    return date('c');
  }

  private static ts(value: unknown): string | null {
    if (typeof value !== 'string' || value === '') return null;
    const t = strtotime(value);
    return t === null ? null : date('c', t);
  }

  private static json(v: unknown): string {
    return JSON.stringify(v);
  }

  private static parse(value: unknown): Rec | null {
    if (value && typeof value === 'object') return value as Rec;
    if (typeof value === 'string') {
      try {
        const d = JSON.parse(value);
        return d && typeof d === 'object' ? d : null;
      } catch {
        return null;
      }
    }
    return null;
  }

  // ------------------------------------------------------------ backup runs
  // If the database cannot be reached the record is parked in the outbox folder (inside BACKUP_DIR)
  // and sent on the next successful call, so nothing is lost.

  /** Save (insert or update) a run record. */
  static async saveRun(run: Rec): Promise<void> {
    if (!BackupStore.validRunId(String(run.id ?? ''))) throw new Error('Invalid run id.');
    try {
      await BackupStore.writeRun(run);
      await BackupStore.flushOutbox();
    } catch (e) {
      BackupStore.park('run', run, e as Error);
    }
  }

  private static async writeRun(run: Rec): Promise<void> {
    const remote = run.remote ?? {};
    const d = await BackupDb.pdo();
    await d.exec(
      `INSERT INTO public.backup_history
         (id, type, trigger, requested_by, status, engine, file, size_bytes, sha256, validation,
          remote_status, remote_location, table_counts, message, started_at, finished_at, file_deleted_at, data)
       VALUES
         (:id, :type, :trigger, :by, :status, :engine, :file, :size, :sha, :validation,
          :rstatus, :rloc, CAST(:counts AS jsonb), :message, :started, :finished, :deleted, CAST(:data AS jsonb))
       ON CONFLICT (id) DO UPDATE SET
         type = EXCLUDED.type, trigger = EXCLUDED.trigger, requested_by = EXCLUDED.requested_by,
         status = EXCLUDED.status, engine = EXCLUDED.engine, file = EXCLUDED.file,
         size_bytes = EXCLUDED.size_bytes, sha256 = EXCLUDED.sha256, validation = EXCLUDED.validation,
         remote_status = EXCLUDED.remote_status, remote_location = EXCLUDED.remote_location,
         table_counts = EXCLUDED.table_counts, message = EXCLUDED.message,
         started_at = EXCLUDED.started_at, finished_at = EXCLUDED.finished_at,
         file_deleted_at = EXCLUDED.file_deleted_at, data = EXCLUDED.data`,
      {
        id: String(run.id),
        type: String(run.type ?? 'manual'),
        trigger: run.trigger !== undefined && run.trigger !== null ? String(run.trigger) : null,
        by: run.requested_by ?? null,
        status: String(run.status ?? 'RUNNING'),
        engine: run.engine ?? null,
        file: run.file ?? null,
        size: run.size !== undefined && run.size !== null ? Math.trunc(Number(run.size)) : null,
        sha: run.sha256 ?? null,
        validation: run.validation?.status ?? null,
        rstatus: remote.status ?? null,
        rloc: remote.location ?? null,
        counts: run.table_counts !== undefined && run.table_counts !== null ? BackupStore.json(run.table_counts) : null,
        message: run.error ?? run.validation?.message ?? null,
        started: BackupStore.ts(run.started_at) ?? date('c'),
        finished: BackupStore.ts(run.finished_at),
        deleted: BackupStore.ts(run.file_deleted_at),
        data: BackupStore.json(run),
      },
    );
  }

  static async loadRun(id: string): Promise<Rec | null> {
    if (!BackupStore.validRunId(id)) return null;
    const d = await BackupDb.pdo();
    return BackupStore.parse(await d.val('SELECT data FROM public.backup_history WHERE id = :id', { id }));
  }

  /** Newest first. */
  static async listRuns(limit = 300): Promise<Rec[]> {
    let rows: Rec[];
    try {
      await BackupStore.flushOutboxQuietly();
      const d = await BackupDb.pdo();
      rows = await d.all('SELECT data FROM public.backup_history ORDER BY started_at DESC, id DESC LIMIT :n', { n: Math.max(1, limit) });
    } catch {
      return BackupStore.readOutbox('run').slice(0, limit); // database unreachable
    }
    const runs: Rec[] = [];
    for (const r of rows) {
      const data = BackupStore.parse(r.data);
      if (data && data.id !== undefined) runs.push(data);
    }
    return runs;
  }

  /** Update one run safely (reload, change, save). */
  static async updateRun(id: string, change: (run: Rec) => Rec | void | Promise<Rec | void>): Promise<Rec | null> {
    let run = await BackupStore.loadRun(id);
    if (run === null) return null;
    run = ((await change(run)) as Rec | undefined) ?? run;
    await BackupStore.saveRun(run);
    return run;
  }

  // ------------------------------------------------------ restore records

  static async saveRestore(restore: Rec): Promise<void> {
    if (!BackupStore.validRunId(String(restore.id ?? ''))) throw new Error('Invalid restore id.');
    try {
      await BackupStore.writeRestore(restore);
      await BackupStore.flushOutbox();
    } catch (e) {
      BackupStore.park('restore', restore, e as Error);
    }
  }

  private static async writeRestore(r: Rec): Promise<void> {
    const d = await BackupDb.pdo();
    await d.exec(
      `INSERT INTO public.restore_history
         (id, mode, status, file, source, requested_by, channel, run_id, old_database, safety_backup,
          counts, error, started_at, finished_at, data)
       VALUES
         (:id, :mode, :status, :file, :source, :by, :channel, :run, :old, :safety,
          CAST(:counts AS jsonb), :error, :started, :finished, CAST(:data AS jsonb))
       ON CONFLICT (id) DO UPDATE SET
         mode = EXCLUDED.mode, status = EXCLUDED.status, file = EXCLUDED.file, source = EXCLUDED.source,
         requested_by = EXCLUDED.requested_by, channel = EXCLUDED.channel, run_id = EXCLUDED.run_id,
         old_database = EXCLUDED.old_database, safety_backup = EXCLUDED.safety_backup,
         counts = EXCLUDED.counts, error = EXCLUDED.error,
         started_at = EXCLUDED.started_at, finished_at = EXCLUDED.finished_at, data = EXCLUDED.data`,
      {
        id: String(r.id),
        mode: String(r.mode ?? 'main'),
        status: String(r.status ?? 'RUNNING'),
        file: r.file ?? null,
        source: r.source ?? null,
        by: r.requested_by ?? null,
        channel: r.channel ?? null,
        run: r.run_id ?? null,
        old: r.old_database ?? null,
        safety: r.safety_backup ?? null,
        counts: r.counts !== undefined && r.counts !== null ? BackupStore.json(r.counts) : null,
        error: r.error ?? null,
        started: BackupStore.ts(r.started_at) ?? date('c'),
        finished: BackupStore.ts(r.finished_at),
        data: BackupStore.json(r),
      },
    );
  }

  /** Newest first. */
  static async listRestores(limit = 50): Promise<Rec[]> {
    let rows: Rec[];
    try {
      await BackupStore.flushOutboxQuietly();
      const d = await BackupDb.pdo();
      rows = await d.all('SELECT data FROM public.restore_history ORDER BY started_at DESC, id DESC LIMIT :n', { n: Math.max(1, limit) });
    } catch {
      return BackupStore.readOutbox('restore').slice(0, limit); // database unreachable
    }
    const items: Rec[] = [];
    for (const r of rows) {
      const data = BackupStore.parse(r.data);
      if (data && data.id !== undefined) items.push(data);
    }
    return items;
  }

  // ------------------------------------------------------------- outbox

  /** Database unreachable: keep the record in a file until it can be sent. */
  private static park(kind: string, record: Rec, e: Error): void {
    console.error('[FindIT] Backup history could not be saved to the database: ' + e.message);
    try {
      const file = BackupConfig.dir('outbox') + '/' + kind + '_' + record.id + '.json';
      fs.writeFileSync(file, BackupStore.json(record), { mode: 0o600 });
    } catch (inner) {
      console.error('[FindIT] Backup history outbox failed: ' + (inner as Error).message);
    }
  }

  private static outboxFiles(): string[] {
    const dir = BackupConfig.dir('outbox');
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => dir + '/' + f);
  }

  private static async flushOutbox(): Promise<void> {
    for (const file of BackupStore.outboxFiles()) {
      const record = BackupStore.parse((() => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } })());
      if (!record || !BackupStore.validRunId(String(record.id ?? ''))) {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
        continue;
      }
      // The database copy may be newer than the parked one: only add what is missing.
      const isRun = file.split('/').pop()!.startsWith('run_');
      const table = isRun ? 'backup_history' : 'restore_history';
      const d = await BackupDb.pdo();
      const has = await d.val('SELECT 1 FROM public.' + table + ' WHERE id = :id', { id: record.id });
      if (!has) {
        if (isRun) await BackupStore.writeRun(record);
        else await BackupStore.writeRestore(record);
      }
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    }
  }

  /** Records waiting in the outbox (newest first), used when the database cannot be read. */
  private static readOutbox(kind: string): Rec[] {
    let files: string[] = [];
    try {
      files = BackupStore.outboxFiles().filter((f) => f.split('/').pop()!.startsWith(kind + '_'));
    } catch {
      return [];
    }
    files.sort().reverse();
    const out: Rec[] = [];
    for (const file of files) {
      try {
        const data = BackupStore.parse(fs.readFileSync(file, 'utf8'));
        if (data && data.id !== undefined) out.push(data);
      } catch {
        /* skip */
      }
    }
    return out;
  }

  private static async flushOutboxQuietly(): Promise<void> {
    try {
      await BackupStore.flushOutbox();
    } catch {
      // reading must still work
    }
  }

  /** Append one JSON line to logs/<channel>.log. Never throws. */
  static log(channel: string, level: string, event: string, context: Rec = {}): void {
    try {
      if (!['backup', 'restore'].includes(channel)) return;
      const file = BackupConfig.dir('logs') + '/' + channel + '.log';
      try {
        if (fs.statSync(file).size > BackupStore.LOG_MAX_BYTES) fs.renameSync(file, file + '.1');
      } catch {
        /* no file yet */
      }
      const line = JSON.stringify({ time: date('c'), pid: process.pid, level, event, ...context });
      fs.appendFileSync(file, line + '\n');
    } catch (e) {
      console.error('[FindIT] Backup log write failed: ' + (e as Error).message);
    }
  }
}
