// Checks that the backup system is set up correctly on this computer, and says
// what to fix if not.   npm run backup:check
import fs from 'node:fs';
import { Client } from 'pg';
import { BackupConfig } from '@/lib/backup/config';
import { BackupManager } from '@/lib/backup/backup-manager';
import { ProcessRunner } from '@/lib/backup/process-runner';
import { RemoteFactory } from '@/lib/backup/remote-storage';
import { date, strtotime, time } from '@/lib/backup/time';

let problems = 0;
let warnings = 0;

function check(level: 'ok' | 'warn' | 'fail', label: string, detail = ''): void {
  const tag = { ok: ' OK  ', warn: 'WARN ', fail: 'FAIL ' }[level];
  if (level === 'fail') problems++;
  else if (level === 'warn') warnings++;
  console.log(`[${tag}] ${label}` + (detail !== '' ? ` - ${detail}` : ''));
}

async function connect(database: string, role: 'backup' | 'restore'): Promise<Client> {
  const client = new Client({ ...BackupConfig.connection(database, role), connectionTimeoutMillis: 10000 });
  await client.connect();
  return client;
}

async function main() {
  console.log('FindIT backup check\n');

  check('ok', 'Node.js can start programs', process.version);

  // folders
  try {
    const base = BackupConfig.baseDir();
    for (const sub of ['daily', 'logs']) BackupConfig.dir(sub);
    const probe = base + '/.write-test';
    fs.writeFileSync(probe, 'x');
    fs.rmSync(probe, { force: true });
    check('ok', 'Backup folder', base + ' (outside the website, writable)');
  } catch (e) {
    check('fail', 'Backup folder', (e as Error).message);
  }

  // PostgreSQL tools
  for (const tool of ['pg_dump', 'pg_restore', 'psql']) {
    try {
      const path = BackupConfig.tool(tool);
      check('ok', tool, `${path} (version ${(await BackupManager.toolVersion(tool)) ?? '?'})`);
    } catch (e) {
      check('fail', tool, (e as Error).message);
    }
  }

  // database login for backups
  try {
    const client = await connect(BackupConfig.dbName(), 'backup');
    try {
      const serverMajor = Math.floor(parseInt((await client.query('SHOW server_version_num')).rows[0].server_version_num, 10) / 10000);
      check('ok', `Database "${BackupConfig.dbName()}" reachable`, `as ${BackupConfig.creds('backup').user}, PostgreSQL ${serverMajor}`);

      const dumpMajor = parseInt((await BackupManager.toolVersion('pg_dump')) ?? '0', 10);
      if (dumpMajor && dumpMajor < serverMajor) {
        check('fail', 'pg_dump is older than the server', `pg_dump ${dumpMajor} < server ${serverMajor}; set PG_BIN_DIR to the newer bin folder`);
      }

      const missing: string[] = [];
      for (const table of BackupManager.EXPECTED_TABLES) {
        const found = await client.query('SELECT to_regclass($1) IS NOT NULL AS ok', [`public."${table}"`]);
        if (!found.rows[0].ok) missing.push(table);
      }
      check(missing.length ? 'fail' : 'ok', 'Expected tables', missing.length ? 'missing: ' + missing.join(', ') : `all ${BackupManager.EXPECTED_TABLES.length} present`);
    } finally {
      await client.end();
    }
  } catch (e) {
    check('fail', 'Database login for backups', `cannot connect (${BackupManager.classifyPgError((e as Error).message).message})`);
  }

  // restore login
  try {
    const admin = await connect('postgres', 'restore');
    try {
      const user = BackupConfig.creds('restore').user;
      const can = await admin.query('SELECT rolcreatedb OR rolsuper AS ok FROM pg_roles WHERE rolname = $1', [user]);
      if (can.rows[0]?.ok) check('ok', 'Restore login can create databases', 'as ' + user);
      else check('warn', 'Restore login cannot create databases', 'set RESTORE_DB_USER / RESTORE_DB_PASS in .env (needed only for restore)');
    } finally {
      await admin.end();
    }
  } catch {
    check('warn', 'Restore login', 'cannot connect to the "postgres" maintenance database; restore will not work until fixed');
  }

  try {
    check('ok', 'Restore test database', BackupConfig.restoreTestDb());
  } catch (e) {
    check('fail', 'Restore test database', (e as Error).message);
  }

  // remote
  if (!RemoteFactory.isConfigured()) {
    check('warn', 'Remote copy', 'REMOTE_DRIVER is "none": backups will exist on this computer only');
  } else {
    try {
      const remote = RemoteFactory.create()!;
      const test = await remote.test();
      check(test.ok ? 'ok' : 'fail', `Remote copy (${remote.describe()})`, test.message);
    } catch (e) {
      check('fail', 'Remote copy', (e as Error).message);
    }
  }

  // key
  if (BackupConfig.env('APP_ENC_KEY') === '') check('warn', 'APP_ENC_KEY is empty', 'backups will contain readable data; see npm run key:generate');
  else check('ok', 'APP_ENC_KEY is set', 'keep an OFFLINE copy: backups of encrypted columns are unreadable without it');

  check('ok', 'Retention', `${BackupConfig.keepDailyDays()} days of daily backups are kept (the newest valid one is never deleted)`);

  // last backup
  try {
    const last = (await BackupManager.summary()).last_local ?? null;
    if (last === null) {
      check('warn', 'Last backup', 'none yet. Run: npm run backup -- --type=manual');
    } else {
      const finished = strtotime(String(last.finished_at ?? '')) ?? 0;
      const ageHours = (time() - finished) / 3600;
      check(ageHours > 36 ? 'warn' : 'ok', 'Last backup', date('d M Y, H:i', finished) + (ageHours > 36 ? ' - older than 36 hours, is the scheduled task running?' : ''));
    }
  } catch {
    check('warn', 'Last backup', 'could not read the backup history');
  }

  // automatic backups (Windows Task Scheduler)
  if (BackupConfig.isWindows()) {
    const task = await ProcessRunner.run(['schtasks', '/Query', '/TN', 'FindIT Backup'], {}, 15);
    if (task.exit === 0) check('ok', 'Automatic backup', 'task "FindIT Backup" is installed in Task Scheduler');
    else check('warn', 'Automatic backup', 'not installed. Run: powershell -ExecutionPolicy Bypass -File scripts\\windows\\install-scheduler.ps1');
  }

  check('ok', 'Restore from the website', BackupConfig.bool('RESTORE_WEB_ENABLED') ? 'enabled (RESTORE_WEB_ENABLED=true)' : 'off (the terminal restore always works)');

  console.log('\n' + (problems ? `${problems} problem(s) to fix.` : 'No blocking problems.') + (warnings ? ` ${warnings} warning(s).` : ''));
  process.exit(problems ? 1 : 0);
}

main();
