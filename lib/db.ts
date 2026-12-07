import { Pool, PoolClient, types } from 'pg';
import { env } from './env';

/**
 * PostgreSQL access (replaces PDO in config/config.php).
 *
 * - Every query is parameterised. Use `:name` placeholders with an object, or `$1` with an array.
 * - Result values behave like PDO's: COUNT()/bigint come back as numbers, and date / timestamp
 *   columns come back as the raw text PostgreSQL prints ("2026-12-04 10:11:12"), never as JS Dates.
 *   bytea columns come back as Buffer.
 * - `await db.tx(async (t) => { ... })` runs a transaction (BEGIN/COMMIT/ROLLBACK) like
 *   $pdo->beginTransaction(). Inside it, use `t` instead of `db`.
 */

types.setTypeParser(20, (v) => Number(v)); // int8 / bigint
types.setTypeParser(1082, (v) => v); // date
types.setTypeParser(1114, (v) => v); // timestamp without time zone
types.setTypeParser(1184, (v) => v); // timestamp with time zone

export type Row = Record<string, any>;
export type Params = unknown[] | Record<string, unknown>;

export interface QueryResult {
  rows: Row[];
  rowCount: number;
}

export interface Db {
  /** Run a statement and return rows + rowCount. */
  query(sql: string, params?: Params): Promise<QueryResult>;
  /** All rows. */
  all(sql: string, params?: Params): Promise<Row[]>;
  /** First row or null (PDO fetch() that returns false -> null). */
  one(sql: string, params?: Params): Promise<Row | null>;
  /** First column of the first row, or null (PDO fetchColumn()). */
  val<T = any>(sql: string, params?: Params): Promise<T | null>;
  /** Statement without result rows; returns the number of affected rows (PDO rowCount()). */
  exec(sql: string, params?: Params): Promise<number>;
  /** Transaction. Rolls back when the callback throws. */
  tx<T>(fn: (t: Db) => Promise<T>): Promise<T>;
  /** True while inside tx(). */
  readonly inTransaction: boolean;
}

/** Convert ":name" placeholders to "$1" style. "::type" casts and quoted text are left alone. */
function toPositional(sql: string, params: Params | undefined): { text: string; values: unknown[] } {
  if (params === undefined) return { text: sql, values: [] };
  if (Array.isArray(params)) return { text: sql, values: params };

  const values: unknown[] = [];
  const index = new Map<string, number>();
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      // copy a quoted string untouched ('' is an escaped quote)
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === ':' && sql[i + 1] === ':') {
      out += '::';
      i += 2;
      continue;
    }
    if (ch === ':' && /[A-Za-z_]/.test(sql[i + 1] ?? '') && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? '')) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const name = sql.slice(i + 1, j);
      if (!(name in params)) throw new Error(`Missing SQL parameter :${name}`);
      let n = index.get(name);
      if (n === undefined) {
        values.push((params as Record<string, unknown>)[name]);
        n = values.length;
        index.set(name, n);
      }
      out += '$' + n;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return { text: out, values };
}

function sslOption(host: string): false | { rejectUnauthorized: boolean } {
  const mode = env('DB_SSLMODE').toLowerCase();
  if (mode === 'disable' || mode === 'allow') return false;
  if (mode === 'verify-full' || mode === 'verify-ca') return { rejectUnauthorized: true };
  if (mode === 'require' || mode === 'prefer') return { rejectUnauthorized: false };
  // not set: the PHP/libpq default tries SSL; here remote hosts get SSL, local ones do not.
  const local = ['localhost', '127.0.0.1', '::1', ''].includes(host);
  return local ? false : { rejectUnauthorized: false };
}

export interface DbSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

/** Connection settings from .env, with the same defaults as config/config.php. */
export function dbSettings(): DbSettings {
  return {
    host: env('DB_HOST', '127.0.0.1'),
    port: parseInt(env('DB_PORT', '5432'), 10) || 5432,
    database: env('DB_NAME', 'FindIT'),
    user: env('DB_USER', 'postgres'),
    password: env('DB_PASS', '1'),
  };
}

/** Open a pool for any database (the backup/restore code needs maintenance connections too). */
export function createPool(overrides: Partial<DbSettings> & { max?: number } = {}): Pool {
  const s = { ...dbSettings(), ...overrides };
  const pool = new Pool({
    host: s.host,
    port: s.port,
    database: s.database,
    user: s.user,
    password: s.password,
    ssl: sslOption(s.host),
    max: overrides.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
  });
  pool.on('error', (e) => console.error('[FindIT] PostgreSQL pool error: ' + e.message));
  return pool;
}

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** Wrap any pg Pool / PoolClient in the Db interface. */
export function wrap(target: Queryable, client: PoolClient | null = null, pool: Pool | null = null): Db {
  const run = async (sql: string, params?: Params): Promise<QueryResult> => {
    const { text, values } = toPositional(sql, params);
    const res = await (target as Pool).query(text, values as any[]);
    return { rows: res.rows ?? [], rowCount: res.rowCount ?? 0 };
  };

  const api: Db = {
    query: run,
    all: async (sql, params) => (await run(sql, params)).rows,
    one: async (sql, params) => (await run(sql, params)).rows[0] ?? null,
    val: async (sql, params) => {
      const row = (await run(sql, params)).rows[0];
      if (!row) return null;
      const first = Object.values(row)[0];
      return (first ?? null) as any;
    },
    exec: async (sql, params) => (await run(sql, params)).rowCount,
    inTransaction: client !== null,
    async tx<T>(fn: (t: Db) => Promise<T>): Promise<T> {
      if (client) {
        // already in a transaction: nested call joins it
        return fn(api);
      }
      const c = await (pool as Pool).connect();
      try {
        await c.query('BEGIN');
        const result = await fn(wrap(c, c, pool));
        await c.query('COMMIT');
        return result;
      } catch (e) {
        try {
          await c.query('ROLLBACK');
        } catch {
          /* connection is already unusable */
        }
        throw e;
      } finally {
        c.release();
      }
    },
  };
  return api;
}

const g = globalThis as unknown as { __finditPool?: Pool; __finditDb?: Db };

function pool(): Pool {
  if (!g.__finditPool) g.__finditPool = createPool();
  return g.__finditPool;
}

/** The shared application database (replaces the global $pdo). */
export const db: Db = {
  query: (s, p) => (g.__finditDb ??= wrap(pool(), null, pool())).query(s, p),
  all: (s, p) => (g.__finditDb ??= wrap(pool(), null, pool())).all(s, p),
  one: (s, p) => (g.__finditDb ??= wrap(pool(), null, pool())).one(s, p),
  val: (s, p) => (g.__finditDb ??= wrap(pool(), null, pool())).val(s, p),
  exec: (s, p) => (g.__finditDb ??= wrap(pool(), null, pool())).exec(s, p),
  tx: (fn) => (g.__finditDb ??= wrap(pool(), null, pool())).tx(fn),
  inTransaction: false,
};

/** Close and forget the shared pool (used by restore, which replaces the whole database). */
export async function resetDbPool(): Promise<void> {
  const p = g.__finditPool;
  g.__finditPool = undefined;
  g.__finditDb = undefined;
  if (p) {
    try {
      await p.end();
    } catch {
      /* ignore */
    }
  }
}

let lastOk = 0;

/**
 * Is the database reachable? (config.php showed the maintenance page when it was not.)
 * A success is remembered for 5 seconds so a busy page does not ping on every query.
 */
export async function databaseIsUp(): Promise<boolean> {
  if (Date.now() - lastOk < 5000) return true;
  try {
    await db.query('SELECT 1');
    lastOk = Date.now();
    return true;
  } catch (e) {
    lastOk = 0;
    console.error('[FindIT] PostgreSQL connection failed: ' + (e as Error).message);
    return false;
  }
}

/** PostgreSQL error code of a thrown pg error ("23505" = unique violation, like PDOException::getCode()). */
export function pgCode(e: unknown): string {
  return String((e as { code?: string } | null)?.code ?? '');
}
