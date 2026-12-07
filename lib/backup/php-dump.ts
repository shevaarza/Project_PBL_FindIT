import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Client } from 'pg';
import { Db, wrap } from '../db';
import { BackupFailure } from './backup-failure';
import { BackupConfig } from './config';
import { BackupManager } from './backup-manager';
import { BackupStore } from './backup-store';
import { ProcessRunner } from './process-runner';
import { date } from './time';

type Rec = Record<string, any>;

/** A single database connection (a cursor / transaction needs one connection) with the Db helpers on top. */
export type DumpConn = Db & { client: Client; end(): Promise<void> };

/**
 * Backup and restore WITHOUT pg_dump / pg_restore (pure Node + pg).
 *
 * Why it exists: shared hosting (and managed databases such as Supabase) do not give you
 * pg_dump, shell access or the right to create databases.
 *
 * A backup file (.dump, starts with the text FIDUMP1) holds the structure of every table in the
 * "public" schema, every row from ONE consistent snapshot, the value of every sequence and an end
 * marker with the row counts. It is compressed and encrypted (AES-256-GCM) in frames with a key
 * derived from APP_ENC_KEY (the files are byte-compatible with the PHP version).
 *
 * File layout:  "FIDUMP1\n"  then repeated frames:  uint32 length | iv(12) | tag(16) | ciphertext
 * Each frame is zlib-compressed JSON lines. The frame number is bound into the authentication tag.
 */
export class PhpDump {
  static readonly MAGIC = 'FIDUMP1\n';

  private static readonly AAD = 'FIDUMP1|';
  private static readonly FRAME_BYTES = 262144;
  private static readonly MAX_FRAME = 536870912;
  private static readonly ROWS_PER_FETCH = 300;
  private static readonly ROWS_PER_FETCH_BINARY = 5;
  /** A single "rows" record is kept around this size, so reading a backup needs little memory. */
  private static readonly RECORD_BYTES = 1048576;

  // ======================================================================
  //  Small helpers
  // ======================================================================

  static isPhpFormat(file: string): boolean {
    try {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(PhpDump.MAGIC.length);
        fs.readSync(fd, buf, 0, buf.length, 0);
        return buf.toString('latin1') === PhpDump.MAGIC;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  }

  private static q(identifier: string): string {
    return '"' + identifier.replace(/"/g, '""') + '"';
  }

  private static key(): Buffer {
    let raw = BackupConfig.env('APP_ENC_KEY');
    if (raw.startsWith('base64:')) raw = raw.slice(7);
    const key = raw === '' || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw) ? null : Buffer.from(raw, 'base64');
    if (key === null || key.length !== 32) {
      throw new BackupFailure('APP_ENC_KEY is missing or invalid in .env, so the backup file cannot be encrypted or read.', 'NO_KEY');
    }
    return Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), 'findit:backup-file:v1', 32));
  }

  /** Open one connection (autocommit) to a database. */
  static async connect(database: string | null = null, role: 'backup' | 'restore' = 'backup'): Promise<DumpConn> {
    const client = new Client({ ...BackupConfig.connection(database ?? BackupConfig.dbName(), role), connectionTimeoutMillis: 15_000 });
    client.on('error', (e) => console.error('[FindIT] Backup connection error: ' + e.message));
    await client.connect();
    const d = wrap(client as any, client as any, null);
    return Object.assign(d, {
      client,
      end: async () => {
        try {
          await client.end();
        } catch {
          /* ignore */
        }
      },
    }) as DumpConn;
  }

  /** A database error without its DETAIL line (that line can contain row values). */
  static safeError(e: unknown): string {
    let text = e instanceof Error ? e.message : String(e);
    text = text.replace(/\s*(DETAIL|CONTEXT|HINT):[\s\S]*$/, '');
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > 300 ? text.slice(0, 300) + '...' : text;
  }

  // ======================================================================
  //  Reading the structure of the database
  // ======================================================================

  private static async readSchema(pdo: DumpConn): Promise<{ server: string; tables: Rec[]; sequences: Rec[] }> {
    const server = String(await pdo.val('SHOW server_version'));

    const tables: Rec[] = [];
    const list = await pdo.all(
      `SELECT c.oid::bigint AS oid, c.relname FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('backup_history', 'restore_history') ORDER BY c.relname`,
    );

    for (const row of list) {
      const oid = String(row.oid);

      const columns = (
        await pdo.all(
          `SELECT a.attname AS n, format_type(a.atttypid, a.atttypmod) AS t, a.attnotnull AS nn,
                  pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity AS idn, a.attgenerated AS gen,
                  (a.atttypid = 'bytea'::regtype) AS b
           FROM pg_attribute a
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
           WHERE a.attrelid = CAST(:oid AS oid) AND a.attnum > 0 AND NOT a.attisdropped
           ORDER BY a.attnum`,
          { oid },
        )
      ).map((c) => ({
        n: String(c.n),
        t: String(c.t),
        nn: !!c.nn,
        def: c.def === null ? null : String(c.def),
        idn: String(c.idn ?? '').replace(/\0/g, ''),
        gen: String(c.gen ?? '').replace(/\0/g, ''),
        b: !!c.b,
      }));

      const constraints = (
        await pdo.all(
          `SELECT k.conname AS name, k.contype AS kind, pg_get_constraintdef(k.oid) AS def,
                  (SELECT r.relname FROM pg_class r WHERE r.oid = k.confrelid) AS ref
           FROM pg_constraint k
           WHERE k.conrelid = CAST(:oid AS oid) AND k.contype IN ('p', 'u', 'c', 'f', 'x')
           ORDER BY k.conname`,
          { oid },
        )
      ).map((k) => ({ name: String(k.name), kind: String(k.kind), def: String(k.def), ref: k.ref === null ? null : String(k.ref) }));

      const indexes = (
        await pdo.all(
          `SELECT i.indexname AS name, i.indexdef AS def FROM pg_indexes i
           WHERE i.schemaname = 'public' AND i.tablename = :tbl
             AND NOT EXISTS (
                 SELECT 1 FROM pg_constraint k
                 WHERE k.conrelid = CAST(:oid AS oid) AND k.conname = i.indexname AND k.contype IN ('p', 'u', 'x'))
           ORDER BY i.indexname`,
          { tbl: String(row.relname), oid },
        )
      ).map((i) => ({ name: String(i.name), def: String(i.def) }));

      tables.push({ name: String(row.relname), columns, constraints, indexes });
    }

    const owners: Record<string, { kind: string; tbl: string; col: string }> = {};
    const own = await pdo.all(
      `SELECT sc.relname AS seq, d.deptype AS dep, tc.relname AS tbl, a.attname AS col
       FROM pg_depend d
       JOIN pg_class sc ON sc.oid = d.objid AND sc.relkind = 'S'
       JOIN pg_namespace sn ON sn.oid = sc.relnamespace AND sn.nspname = 'public'
       JOIN pg_class tc ON tc.oid = d.refobjid
       JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
       WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')`,
    );
    for (const o of own) owners[String(o.seq)] = { kind: String(o.dep), tbl: String(o.tbl), col: String(o.col) };

    const seqRows = await pdo.all(
      `SELECT sequencename AS name, data_type::text AS type, start_value::text AS start, min_value::text AS min,
              max_value::text AS max, increment_by::text AS inc, cycle, cache_size::text AS cache
       FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename`,
    );
    const sequences = seqRows.map((s) => {
      const owner = owners[String(s.name)];
      return {
        name: String(s.name),
        type: String(s.type),
        start: String(s.start),
        min: String(s.min),
        max: String(s.max),
        inc: String(s.inc),
        cycle: !!s.cycle,
        cache: String(s.cache),
        kind: owner?.kind ?? '',
        tbl: owner?.tbl ?? null,
        col: owner?.col ?? null,
      };
    });

    return { server, tables: PhpDump.sortByDependency(tables), sequences };
  }

  /** Tables that others point to (foreign keys) come first, so rows can be inserted in file order. */
  private static sortByDependency(tables: Rec[]): Rec[] {
    const byName = new Map<string, Rec>();
    const needs = new Map<string, Set<string>>();
    for (const t of tables) {
      byName.set(t.name, t);
      needs.set(t.name, new Set());
    }
    for (const t of tables) {
      for (const k of t.constraints) {
        if (k.kind === 'f' && k.ref !== null && k.ref !== t.name && byName.has(k.ref)) needs.get(t.name)!.add(k.ref);
      }
    }

    const sorted: Rec[] = [];
    const done = new Set<string>();
    while (sorted.length < tables.length) {
      let progress = false;
      for (const [name, t] of byName) {
        if (done.has(name)) continue;
        if ([...needs.get(name)!].every((n) => done.has(n))) {
          sorted.push(t);
          done.add(name);
          progress = true;
        }
      }
      if (!progress) {
        // Circular references: keep the rest in name order (restore reports a clear error if it matters).
        for (const [name, t] of byName) {
          if (!done.has(name)) {
            sorted.push(t);
            done.add(name);
          }
        }
      }
    }
    return sorted;
  }

  /** Columns whose values are stored in the file (generated columns are recalculated by PostgreSQL). */
  private static dataColumns(table: Rec): Rec[] {
    return table.columns.filter((c: Rec) => (c.gen ?? '') !== 's');
  }

  // ======================================================================
  //  Writing a backup
  // ======================================================================

  /** Write a backup of the "public" schema into `target`. */
  static async write(pdo: DumpConn, target: string): Promise<{ tables: number; counts: Record<string, number> }> {
    const key = PhpDump.key();
    let fd: number;
    try {
      fd = fs.openSync(target, 'w');
    } catch {
      throw new BackupFailure('The backup file could not be created.', 'FILESYSTEM');
    }

    const writer = new PhpDumpWriter(fd, key, PhpDump.AAD, PhpDump.FRAME_BYTES);
    let started = false;
    let schema: { tables: Rec[] };
    const counts: Record<string, number> = {};

    try {
      fs.writeSync(fd, PhpDump.MAGIC);

      // One snapshot for everything: all tables are copied as they were at the same moment.
      await pdo.client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      started = true;
      await pdo.client.query("SET LOCAL datestyle = 'ISO, YMD'");
      await pdo.client.query("SET LOCAL intervalstyle = 'postgres'");
      await pdo.client.query('SET LOCAL extra_float_digits = 3');
      await pdo.client.query("SET LOCAL timezone = 'UTC'");

      const sch = await PhpDump.readSchema(pdo);
      schema = sch;
      if (sch.tables.length === 0) throw new BackupFailure('The database has no tables to back up.', 'EMPTY');

      writer.line({
        k: 'header',
        format: 'findit-php',
        version: 1,
        created_at: date('c'),
        database: BackupConfig.dbName(),
        server: sch.server,
        tables: sch.tables,
        sequences: sch.sequences,
      });

      for (const table of sch.tables) counts[table.name] = await PhpDump.dumpTable(pdo, writer, table);

      const seqValues: Record<string, string | null> = {};
      for (const v of await pdo.all("SELECT sequencename AS name, last_value::text AS last FROM pg_sequences WHERE schemaname = 'public'")) {
        seqValues[String(v.name)] = v.last === null ? null : String(v.last);
      }
      writer.line({ k: 'seqvals', v: seqValues });

      writer.line({ k: 'end', counts, rows: Object.values(counts).reduce((a, b) => a + b, 0) });
      writer.flush();

      await pdo.client.query('COMMIT');
      started = false;
    } catch (e) {
      if (started) {
        try {
          await pdo.client.query('ROLLBACK');
        } catch {
          /* ignore */
        }
      }
      try { fs.closeSync(fd); } catch { /* ignore */ }
      try { fs.unlinkSync(target); } catch { /* ignore */ }
      throw e;
    }

    try {
      fs.closeSync(fd);
    } catch {
      try { fs.unlinkSync(target); } catch { /* ignore */ }
      throw new BackupFailure('The backup file could not be written completely (is the disk full?).', 'FILESYSTEM');
    }

    return { tables: schema.tables.length, counts };
  }

  private static async dumpTable(pdo: DumpConn, writer: PhpDumpWriter, table: Rec): Promise<number> {
    const select: string[] = [];
    let binary = false;
    for (const c of PhpDump.dataColumns(table)) {
      const name = PhpDump.q(c.n);
      if (c.b) {
        binary = true;
        select.push(`replace(encode(${name}, 'base64'), chr(10), '')`);
      } else {
        select.push(`${name}::text`);
      }
    }

    const batch = binary ? PhpDump.ROWS_PER_FETCH_BINARY : PhpDump.ROWS_PER_FETCH;
    let count = 0;

    await pdo.client.query('DECLARE fidump_cursor NO SCROLL CURSOR FOR SELECT ' + select.join(', ') + ' FROM public.' + PhpDump.q(table.name));
    try {
      while (true) {
        const res = await pdo.client.query({ text: 'FETCH FORWARD ' + batch + ' FROM fidump_cursor', rowMode: 'array' });
        const rows = res.rows as (string | null)[][];
        if (rows.length === 0) break;
        // Keep every record small: a few photos can add up to many megabytes.
        let group: (string | null)[][] = [];
        let size = 0;
        for (const row of rows) {
          group.push(row);
          for (const value of row) size += value === null ? 1 : Buffer.byteLength(value);
          if (size >= PhpDump.RECORD_BYTES) {
            writer.line({ k: 'rows', t: table.name, r: group });
            group = [];
            size = 0;
          }
        }
        if (group.length) writer.line({ k: 'rows', t: table.name, r: group });
        count += rows.length;
      }
    } finally {
      await pdo.client.query('CLOSE fidump_cursor');
    }
    return count;
  }

  // ======================================================================
  //  Reading and checking a backup
  // ======================================================================

  /** Yields every record of the file, decrypting frame by frame. */
  private static *records(file: string): Generator<Rec> {
    let fd: number;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      throw new BackupFailure('The backup file could not be opened.', 'FILESYSTEM');
    }

    const readExact = (n: number): Buffer => {
      const buf = Buffer.alloc(n);
      let got = 0;
      while (got < n) {
        const r = fs.readSync(fd, buf, got, n - got, null);
        if (r === 0) break;
        got += r;
      }
      return buf.subarray(0, got);
    };

    try {
      if (readExact(PhpDump.MAGIC.length).toString('latin1') !== PhpDump.MAGIC) throw new BackupFailure('The file is not a FindIT backup.', 'FORMAT');

      const key = PhpDump.key();
      let index = 0;

      while (true) {
        const lenBytes = readExact(4);
        if (lenBytes.length === 0) break;
        if (lenBytes.length !== 4) throw new BackupFailure('The backup file is cut off (incomplete).', 'TRUNCATED');

        const length = lenBytes.readUInt32BE(0);
        if (length < 29 || length > PhpDump.MAX_FRAME) throw new BackupFailure('The backup file is damaged.', 'CORRUPT');

        const body = readExact(length);
        if (body.length !== length) throw new BackupFailure('The backup file is cut off (incomplete).', 'TRUNCATED');

        let plain: Buffer;
        try {
          const decipher = crypto.createDecipheriv('aes-256-gcm', key, body.subarray(0, 12), { authTagLength: 16 });
          decipher.setAAD(Buffer.from(PhpDump.AAD + index));
          decipher.setAuthTag(body.subarray(12, 28));
          plain = Buffer.concat([decipher.update(body.subarray(28)), decipher.final()]);
        } catch {
          throw new BackupFailure(
            'The backup could not be decrypted. Either APP_ENC_KEY is not the key used for this backup, or the file is damaged.',
            'DECRYPT',
          );
        }

        let raw: string;
        try {
          raw = zlib.inflateSync(plain).toString('utf8');
        } catch {
          throw new BackupFailure('The backup file is damaged (cannot be decompressed).', 'CORRUPT');
        }

        let offset = 0;
        while (offset < raw.length) {
          let eol = raw.indexOf('\n', offset);
          if (eol === -1) eol = raw.length;
          const line = raw.slice(offset, eol);
          offset = eol + 1;
          if (line === '') continue;
          let record: Rec;
          try {
            record = JSON.parse(line);
          } catch {
            throw new BackupFailure('The backup file is damaged (unreadable record).', 'CORRUPT');
          }
          yield record;
        }
        index++;
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Read the whole file once (decrypting everything) and check it is complete. */
  static inspect(file: string): { header: Rec; seqvals: Rec; counts: Record<string, number> } {
    let header: Rec | null = null;
    let seqvals: Rec = {};
    let end: Rec | null = null;
    const counts: Record<string, number> = {};
    const tables: Record<string, number> = {};

    for (const rec of PhpDump.records(file)) {
      if (end !== null) throw new BackupFailure('The backup file has extra data after its end marker.', 'CORRUPT');

      switch (rec.k ?? '') {
        case 'header':
          if (header !== null) throw new BackupFailure('The backup file is damaged (two headers).', 'CORRUPT');
          header = rec;
          for (const t of rec.tables ?? []) {
            tables[t.name] = PhpDump.dataColumns(t).length;
            counts[t.name] = 0;
          }
          break;

        case 'rows':
          if (header === null || !Object.prototype.hasOwnProperty.call(tables, rec.t ?? '')) {
            throw new BackupFailure('The backup file is damaged (rows without a table).', 'CORRUPT');
          }
          for (const row of rec.r) {
            if (!Array.isArray(row) || row.length !== tables[rec.t]) {
              throw new BackupFailure('The backup file is damaged (a row has the wrong number of columns).', 'CORRUPT');
            }
          }
          counts[rec.t] += rec.r.length;
          break;

        case 'seqvals':
          seqvals = rec.v && typeof rec.v === 'object' ? rec.v : {};
          break;

        case 'end':
          end = rec;
          break;

        default:
          throw new BackupFailure('The backup file contains an unknown record.', 'CORRUPT');
      }
    }

    if (header === null) throw new BackupFailure('The backup file is empty.', 'CORRUPT');
    if (end === null) throw new BackupFailure('The backup file is incomplete: its end marker is missing.', 'TRUNCATED');
    for (const [name, n] of Object.entries(counts)) {
      if (Math.trunc(Number(end.counts?.[name] ?? -1)) !== n) {
        throw new BackupFailure('The row count of table "' + name + '" does not match the end marker.', 'CORRUPT');
      }
    }
    return { header, seqvals, counts };
  }

  /** Same answer shape as BackupManager.validateDump(). */
  static validate(file: string): { ok: boolean; message: string; tables: string[]; missing: string[] } {
    let info;
    try {
      info = PhpDump.inspect(file);
    } catch (e) {
      if (e instanceof BackupFailure) return { ok: false, message: e.message, tables: [], missing: [] };
      return { ok: false, message: 'The backup file could not be read.', tables: [], missing: [] };
    }

    const tables = Object.keys(info.counts);
    const missing = BackupManager.EXPECTED_TABLES.filter((t) => !tables.includes(t));
    if (missing.length) return { ok: false, message: 'Missing tables: ' + missing.join(', '), tables, missing };

    return {
      ok: true,
      message: tables.length + ' tables, ' + Object.values(info.counts).reduce((a, b) => a + b, 0) + ' rows, decrypted and complete.',
      tables,
      missing: [],
    };
  }

  // ======================================================================
  //  Restoring a backup
  // ======================================================================

  /**
   * Put the contents of a backup back into the database, all in ONE transaction:
   * if anything goes wrong nothing at all is changed.
   * Tables that still exist keep their structure and get their rows replaced; deleted tables are
   * created again from the structure saved in the backup.
   */
  static async restore(pdo: DumpConn, file: string, step: (name: string, status: string, detail: string) => void): Promise<Record<string, number>> {
    const info = PhpDump.inspect(file);
    const header = info.header;
    const tables: Record<string, Rec> = {};
    for (const t of header.tables) tables[t.name] = t;
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    step('Read the backup file', 'OK', Object.keys(tables).length + ' tables, ' + sum(info.counts) + ' rows');

    const c = pdo.client;
    let started = false;

    try {
      await c.query('BEGIN');
      started = true;
      await c.query("SET LOCAL lock_timeout = '30s'");
      await c.query("SET LOCAL datestyle = 'ISO, YMD'");
      await c.query("SET LOCAL intervalstyle = 'postgres'");
      await c.query("SET LOCAL timezone = 'UTC'");

      const liveTables = await PhpDump.liveNames(pdo, 'r');
      const liveSeqs = await PhpDump.liveNames(pdo, 'S');

      // 1. sequences that belong to a "serial" column, and the tables that are gone
      for (const s of header.sequences) {
        if (s.kind !== 'i' && !liveSeqs.has(s.name)) await c.query(PhpDump.createSequenceSql(s));
      }

      const created: Record<string, true> = {};
      for (const [name, t] of Object.entries(tables)) {
        if (liveTables.has(name)) {
          await PhpDump.assertColumnsExist(pdo, t);
          continue;
        }
        await c.query(PhpDump.createTableSql(t));
        for (const k of t.constraints) {
          if (k.kind !== 'f') await c.query('ALTER TABLE public.' + PhpDump.q(name) + ' ADD CONSTRAINT ' + PhpDump.q(k.name) + ' ' + k.def);
        }
        for (const i of t.indexes) await c.query(i.def);
        created[name] = true;
      }
      for (const s of header.sequences) {
        if (s.kind === 'a' && created[String(s.tbl)]) {
          await c.query('ALTER SEQUENCE public.' + PhpDump.q(s.name) + ' OWNED BY public.' + PhpDump.q(String(s.tbl)) + '.' + PhpDump.q(String(s.col)));
        }
      }
      const createdNames = Object.keys(created);
      step('Check the table structure', 'OK', createdNames.length ? 'Recreated: ' + createdNames.join(', ') : 'All tables exist');

      // 2. empty the tables (in one statement, so the links between them are not a problem)
      await c.query('TRUNCATE TABLE ' + Object.keys(tables).map((n) => 'public.' + PhpDump.q(n)).join(', '));

      // 3. rows, in the order saved in the file (tables that others point to come first)
      let inserted = 0;
      for (const rec of PhpDump.records(file)) {
        if ((rec.k ?? '') === 'rows') inserted += await PhpDump.insertRows(pdo, tables[rec.t], rec.r);
      }
      step('Copy the rows back', 'OK', inserted + ' rows');

      // 4. links between tables for tables that were recreated
      for (const name of createdNames) {
        for (const k of tables[name].constraints) {
          if (k.kind === 'f') await c.query('ALTER TABLE public.' + PhpDump.q(name) + ' ADD CONSTRAINT ' + PhpDump.q(k.name) + ' ' + k.def);
        }
      }

      // 5. sequences continue where they stopped
      for (const s of header.sequences) {
        const last = info.seqvals[s.name] ?? null;
        await c.query('SELECT setval(CAST($1 AS regclass), CAST($2 AS bigint), CAST($3 AS boolean))', [
          'public.' + PhpDump.q(s.name),
          last === null ? s.start : last,
          last === null ? 'false' : 'true',
        ]);
      }

      // 6. the restored tables must contain exactly what the backup says
      const counts: Record<string, number> = {};
      for (const name of Object.keys(tables)) {
        counts[name] = Number((await c.query('SELECT COUNT(*) FROM public.' + PhpDump.q(name))).rows[0].count);
        if (counts[name] !== Number(info.counts[name])) {
          throw new BackupFailure(
            'After restoring, table "' + name + '" has ' + counts[name] + ' rows but the backup has ' + info.counts[name] + '. Nothing was changed.',
            'COUNT',
          );
        }
      }
      step('Check the row counts', 'OK', 'Every table matches the backup');

      await c.query('COMMIT');
      started = false;
      return counts;
    } catch (e) {
      if (started) await PhpDump.rollback(pdo);
      if (e instanceof BackupFailure) throw e;
      BackupStore.log('restore', 'error', 'php_restore_failed', { detail: ProcessRunner.redact(PhpDump.safeError(e), BackupManager.secrets()) });
      throw new BackupFailure('The database refused the restore (' + PhpDump.safeError(e) + '). Nothing was changed.', 'RESTORE');
    }
  }

  private static async rollback(pdo: DumpConn): Promise<void> {
    try {
      await pdo.client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
  }

  /** names of tables ('r') or sequences ('S') in schema public */
  private static async liveNames(pdo: DumpConn, kind: string): Promise<Set<string>> {
    const rows = await pdo.all(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = :kind`,
      { kind },
    );
    return new Set(rows.map((r) => String(r.relname)));
  }

  private static async assertColumnsExist(pdo: DumpConn, table: Rec): Promise<void> {
    const rows = await pdo.all(
      `SELECT a.attname FROM pg_attribute a
       WHERE a.attrelid = CAST(:rel AS regclass) AND a.attnum > 0 AND NOT a.attisdropped`,
      { rel: 'public.' + PhpDump.q(table.name) },
    );
    const live = new Set(rows.map((r) => String(r.attname)));
    for (const c of PhpDump.dataColumns(table)) {
      if (!live.has(c.n)) {
        throw new BackupFailure(
          'Table "' + table.name + '" no longer has the column "' + c.n + '" that exists in this backup. ' +
            'The structure changed after the backup was made. Nothing was changed.',
          'STRUCTURE',
        );
      }
    }
  }

  private static number(value: string): string {
    if (!/^-?\d{1,20}$/.test(value)) throw new BackupFailure('The backup file is damaged (invalid number).', 'CORRUPT');
    return value;
  }

  private static createSequenceSql(s: Rec): string {
    if (!['smallint', 'integer', 'bigint'].includes(s.type)) throw new BackupFailure('The backup file is damaged (invalid sequence type).', 'CORRUPT');
    return (
      'CREATE SEQUENCE public.' + PhpDump.q(s.name) +
      ' AS ' + s.type +
      ' INCREMENT BY ' + PhpDump.number(s.inc) +
      ' MINVALUE ' + PhpDump.number(s.min) +
      ' MAXVALUE ' + PhpDump.number(s.max) +
      ' START WITH ' + PhpDump.number(s.start) +
      ' CACHE ' + PhpDump.number(s.cache) +
      (s.cycle ? ' CYCLE' : ' NO CYCLE')
    );
  }

  private static createTableSql(table: Rec): string {
    const parts: string[] = [];
    for (const c of table.columns) {
      let sql = PhpDump.q(c.n) + ' ' + c.t;
      if (c.idn === 'a') sql += ' GENERATED ALWAYS AS IDENTITY';
      else if (c.idn === 'd') sql += ' GENERATED BY DEFAULT AS IDENTITY';
      else if (c.gen === 's') sql += ' GENERATED ALWAYS AS (' + c.def + ') STORED';
      else if (c.def !== null) sql += ' DEFAULT ' + c.def;
      if (c.nn) sql += ' NOT NULL';
      parts.push(sql);
    }
    return 'CREATE TABLE public.' + PhpDump.q(table.name) + ' (\n  ' + parts.join(',\n  ') + '\n)';
  }

  private static async insertRows(pdo: DumpConn, table: Rec, rows: (string | null)[][]): Promise<number> {
    const columns = PhpDump.dataColumns(table);
    const names = columns.map((c) => PhpDump.q(c.n)).join(', ');
    const perStatement = Math.max(1, Math.floor(30000 / Math.max(1, columns.length)));
    const overriding = columns.some((c) => c.idn === 'a');

    let total = 0;
    for (let i = 0; i < rows.length; i += perStatement) {
      const chunk = rows.slice(i, i + perStatement);
      let n = 0;
      const tuples = chunk.map(() =>
        '(' + columns.map((c) => (c.b ? `decode($${++n}, 'base64')` : `CAST($${++n} AS ${c.t})`)).join(', ') + ')',
      );
      const sql = 'INSERT INTO public.' + PhpDump.q(table.name) + ' (' + names + ')' + (overriding ? ' OVERRIDING SYSTEM VALUE' : '') + ' VALUES ' + tuples.join(', ');
      await pdo.client.query(sql, chunk.flat());
      total += chunk.length;
    }
    return total;
  }
}

/** Collects JSON lines, then compresses, encrypts and writes them as numbered frames. */
class PhpDumpWriter {
  private index = 0;
  private buffer = '';

  constructor(private fd: number, private key: Buffer, private aad: string, private limit: number) {}

  line(record: Rec): void {
    this.buffer += JSON.stringify(record) + '\n';
    if (Buffer.byteLength(this.buffer) >= this.limit) this.flush();
  }

  flush(): void {
    if (this.buffer === '') return;
    const plain = zlib.deflateSync(Buffer.from(this.buffer, 'utf8'), { level: 6 });
    this.buffer = '';

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(this.aad + this.index));
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();

    const body = Buffer.concat([iv, tag, enc]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length, 0);
    const frame = Buffer.concat([head, body]);
    if (fs.writeSync(this.fd, frame) !== frame.length) {
      throw new BackupFailure('The backup file could not be written completely (is the disk full?).', 'FILESYSTEM');
    }
    this.index++;
  }
}
