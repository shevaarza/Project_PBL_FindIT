// Restore the FindIT database from a backup. Works even when the database is gone,
// because it does not use the website's database connection.
//
//   npm run restore -- --status                     what state is the database in?
//   npm run restore -- --list                       backups that can be restored
//   npm run restore                                 step by step (asks what to restore)
//   npm run restore -- --file=daily/findit_2026-11-12_020000.dump --confirm=<database name>
//   add --remote to take the file from the remote copy instead of this computer
//
// Your current database is never dropped: it is renamed to <name>_old_<time> and kept.
import os from 'node:os';
import readline from 'node:readline';
import { BackupConfig } from '@/lib/backup/config';
import { RestoreManager } from '@/lib/backup/restore-manager';
import { date } from '@/lib/backup/time';

let file: [string, string] | null = null;
let confirm: string | null = null;
let remote = false;
let mode = 'interactive';

for (const arg of process.argv.slice(2)) {
  let m: RegExpMatchArray | null;
  if (arg === '--status') mode = 'status';
  else if (arg === '--list') mode = 'list';
  else if (arg === '--remote') remote = true;
  else if ((m = arg.match(/^--file=(daily)\/(findit_[A-Za-z0-9_.-]+\.dump)$/))) {
    file = [m[1], m[2]];
    mode = 'restore';
  } else if ((m = arg.match(/^--confirm=(.+)$/))) confirm = m[1];
  else if (arg === '--help' || arg === '-h') {
    console.log('See the comment at the top of scripts/restore.ts');
    process.exit(0);
  } else {
    console.error('Unknown or invalid option: ' + arg);
    process.exit(1);
  }
}

const show = (line = '') => console.log(line);
const sizeText = (b: number) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1024).toFixed(1) + ' KB');
const ask = (q: string) =>
  new Promise<string>((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(q, (a) => {
      rl.close();
      resolve(a.trim());
    });
  });
const when = (mtime: number) => date('Y-m-d H:i', mtime);

function printResult(rec: Record<string, any>) {
  show();
  for (const step of rec.steps) show(`  [${String(step.status).padEnd(7)}] ${step.name}${step.detail !== '' ? ' - ' + step.detail : ''}`);
  for (const w of rec.warnings) show('  [WARNING] ' + w);
  show();
}

async function main() {
  const database = BackupConfig.dbName();
  const state = await RestoreManager.targetState();

  if (mode === 'status') {
    show(`Database "${database}": ${state.state} - ${state.message}`);
    const last = await RestoreManager.lastRestore();
    if (last) show('Last restore: ' + last.status + ' - ' + RestoreManager.summaryLine(last));
    process.exit(0);
  }

  const candidates = await RestoreManager.candidates();

  if (mode === 'list') {
    if (!candidates.length) {
      show('No backups found in ' + BackupConfig.baseDir());
      process.exit(1);
    }
    candidates.forEach((c, i) =>
      show(`${String(i + 1).padStart(2)}. ${c.kind}/${c.name}  ${when(c.mtime)}  ${sizeText(c.size)}  [${c.source}]${c.validation === 'FAILED' ? '  VALIDATION FAILED' : ''}`),
    );
    process.exit(0);
  }

  show('FindIT restore');
  show(`Database "${database}" is: ${state.state} - ${state.message}`);
  if (['SERVER_DOWN', 'AUTH_FAILED', 'ERROR'].includes(state.state)) {
    show();
    show('A restore needs a working PostgreSQL server and the restore account (RESTORE_DB_USER / RESTORE_DB_PASS).');
    show('Start the PostgreSQL service, or fix .env, and run this again.');
    process.exit(1);
  }

  if (mode === 'interactive') {
    if (!candidates.length) {
      show('No backups were found in ' + BackupConfig.baseDir() + ' (or on the remote copy).');
      process.exit(1);
    }
    show();
    show('Available backups (newest first):');
    candidates.forEach((c, i) =>
      show(`  ${String(i + 1).padStart(2)}. ${c.kind}/${c.name}   ${when(c.mtime)}   ${sizeText(c.size)}   [${c.source}]${c.validation === 'FAILED' ? '  VALIDATION FAILED' : ''}`),
    );
    show();
    const choice = await ask('Number of the backup to restore (or press Enter to cancel): ');
    if (choice === '' || !/^\d+$/.test(choice) || !candidates[parseInt(choice, 10) - 1]) {
      show('Cancelled.');
      process.exit(1);
    }
    const picked = candidates[parseInt(choice, 10) - 1];
    file = [picked.kind, picked.name];
    remote = picked.source === 'remote';

    show();
    show(`This will replace the database "${database}" with the backup from ${when(picked.mtime)}.`);
    show('Your current database is kept (renamed), not deleted.');
    confirm = await ask(`To continue, type the database name (${database}): `);
  }

  if (file === null || confirm === null) {
    console.error('Give both --file=daily/<name>.dump and --confirm=<database name>.');
    process.exit(1);
  }

  const by = 'cli:' + (process.env.USERNAME || process.env.USER || os.userInfo().username || 'user');

  show();
  show('Restoring... (this can take a minute)');

  const rec = await RestoreManager.restoreMain({ kind: file[0], name: file[1], source: remote ? 'remote' : 'local', by, confirm });
  printResult(rec);

  if (rec.status === 'SUCCESS') {
    show('RESTORE SUCCESSFUL. The website can use the database again.');
    show('Status: ' + RestoreManager.summaryLine(rec));
    if (rec.old_database) show('Drop the previous database yourself when you are sure it is not needed.');
    process.exit(0);
  }

  show('RESTORE FAILED: ' + rec.error);
  show('Your database was not replaced. Details: ' + BackupConfig.baseDir() + '/logs/restore.log');
  process.exit(1);
}

main();
