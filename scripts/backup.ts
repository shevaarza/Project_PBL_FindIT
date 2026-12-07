// Makes a database backup. This is what the scheduler runs.
//
//   npm run backup                                  scheduled backup (daily)
//   npm run backup -- --type=manual                 extra backup right now
//   npm run backup -- --force                       ignore the "backup was made recently" rule
//   npm run backup -- --retry-remote                only retry copies that never reached the remote
//   npm run backup -- --retries=3 --retry-delay=60  wait for PostgreSQL to start (3 tries, 60 s apart)
//
// Exit code: 0 = ok (or skipped), 1 = failed, 2 = saved locally but remote copy missing,
//            3 = another backup/restore is already running.
import { BackupManager } from '@/lib/backup/backup-manager';
import { BackupStore } from '@/lib/backup/backup-store';
import { ProcessRunner } from '@/lib/backup/process-runner';

let type = 'auto';
const options: Record<string, any> = { trigger: 'task', force: false, retries: 1, retry_delay: 30 };
let retryOnly = false;

for (const arg of process.argv.slice(2)) {
  let m: RegExpMatchArray | null;
  if ((m = arg.match(/^--type=(auto|daily|manual)$/))) type = m[1];
  else if (arg === '--force') options.force = true;
  else if (arg === '--retry-remote') retryOnly = true;
  else if ((m = arg.match(/^--retries=(\d{1,2})$/))) options.retries = Math.max(1, parseInt(m[1], 10));
  else if ((m = arg.match(/^--retry-delay=(\d{1,3})$/))) options.retry_delay = Math.max(1, parseInt(m[1], 10));
  else if (arg === '--help' || arg === '-h') {
    console.log('See the comment at the top of scripts/backup.ts');
    process.exit(0);
  } else {
    console.error('Unknown option: ' + arg);
    process.exit(1);
  }
}

if (type === 'manual') options.trigger = 'cli';

async function main() {
  let result: { status: string; message: string; runs: Record<string, any>[] };
  try {
    result = retryOnly ? await BackupManager.retryRemoteOnly() : await BackupManager.run(type, options);
  } catch (e) {
    BackupStore.log('backup', 'error', 'cli_error', { detail: ProcessRunner.redact((e as Error).message, BackupManager.secrets()) });
    console.error('Backup could not start: ' + (e as Error).message);
    process.exit(1);
  }

  console.log(result.status + ': ' + result.message);
  const pad = (s: string, n: number) => s.padEnd(n);
  for (const run of result.runs) {
    console.log(
      `  ${pad(String(run.type), 8)} ${pad(String(run.status), 16)} ${pad(String(run.file ?? '-'), 26)} ${(run.size != null ? (Number(run.size) / 1024).toFixed(1) + ' KB' : '-').padStart(10)}  local=${run.local.status} remote=${run.remote.status}${run.error ? '  (' + run.error + ')' : ''}`,
    );
  }

  switch (result.status) {
    case 'FAILED': process.exit(1);
    case 'PARTIAL_SUCCESS': process.exit(2);
    case 'BUSY': process.exit(3);
    default: process.exit(0);
  }
}

main();
