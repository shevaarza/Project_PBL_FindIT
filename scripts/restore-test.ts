// Periodic restore test: restores a backup into the throw-away database
// (RESTORE_TEST_DB, default findit_restore_test) and checks tables, data and relations.
// It can never touch the real database. Schedule it weekly.
//
//   npm run restore:test                                    newest local backup
//   npm run restore:test -- --file=daily/findit_....dump
import { RestoreManager } from '@/lib/backup/restore-manager';

const opts: Record<string, any> = { by: 'cli:restore-test' };
for (const arg of process.argv.slice(2)) {
  const m = arg.match(/^--file=(daily)\/(findit_[A-Za-z0-9_.-]+\.dump)$/);
  if (m) Object.assign(opts, { kind: m[1], name: m[2], source: 'local' });
  else {
    console.error('Unknown or invalid option: ' + arg);
    process.exit(1);
  }
}

async function main() {
  let rec: Record<string, any>;
  try {
    rec = await RestoreManager.testRestore(opts);
  } catch (e) {
    console.error('The restore test could not start: ' + (e as Error).message);
    process.exit(1);
  }

  for (const step of rec.steps) console.log(`  [${String(step.status).padEnd(7)}] ${step.name}${step.detail !== '' ? ' - ' + step.detail : ''}`);
  for (const w of rec.warnings) console.log('  [WARNING] ' + w);

  if (rec.status === 'SUCCESS') {
    console.log('\nRESTORE TEST PASSED (' + rec.file + ')');
    for (const [table, n] of Object.entries(rec.counts ?? {})) console.log(`  ${table.padEnd(13)} ${n} rows`);
    process.exit(0);
  }

  console.log('\nRESTORE TEST FAILED: ' + rec.error);
  process.exit(1);
}

main();
