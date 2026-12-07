// Full disaster rehearsal, on the TEST database only (never the real one):
//   1. restore the newest backup into the test database
//   2. make a backup FROM the test database
//   3. delete (drop) the test database
//   4. restore from that backup
//   5. verify tables, row counts, relations, and that encrypted data can still be decrypted
//
// Run this once after setting up, to prove the whole chain works:  npm run restore:drill
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Client } from 'pg';
import { BackupConfig } from '@/lib/backup/config';
import { BackupManager } from '@/lib/backup/backup-manager';
import { RestoreManager } from '@/lib/backup/restore-manager';
import { date } from '@/lib/backup/time';
import { Crypto } from '@/lib/crypto';

const stepLine = (status: string, text: string) => console.log(`  [${status.padEnd(4)}] ${text}`);
const fail = (text: string): never => {
  stepLine('FAIL', text);
  console.log('\nDRILL FAILED');
  process.exit(1);
};

async function main() {
  const testDb = BackupConfig.restoreTestDb();
  console.log(`Restore drill on database "${testDb}" (the real database is not touched)\n`);

  // 1
  const first = await RestoreManager.testRestore({ by: 'cli:drill' });
  if (first.status !== 'SUCCESS') fail('Step 1: could not restore the newest backup into the test database: ' + first.error);
  const before = first.counts as Record<string, number>;
  stepLine('OK', `Step 1: newest backup restored into the test database (${Object.values(before).reduce((a, b) => a + Number(b), 0)} rows)`);

  // 2
  const name = 'findit_drill_' + date('Ymd_His') + '.dump';
  const path = BackupConfig.dir('daily') + '/' + name;
  const dump = await BackupManager.dumpTo(path + '.part', testDb, 'backup');
  if (!dump.ok) fail('Step 2: backing up the test database failed: ' + dump.message);
  fs.renameSync(path + '.part', path);
  fs.writeFileSync(path + '.sha256', crypto.createHash('sha256').update(fs.readFileSync(path)).digest('hex') + '  ' + name + '\n');
  stepLine('OK', `Step 2: backup made from the test database (${name})`);

  // 3
  const cleanup = () => {
    for (const f of [path, path + '.sha256']) fs.rmSync(f, { force: true });
  };
  try {
    await RestoreManager.dropTestDatabase();
  } catch {
    cleanup();
    fail('Step 3: could not delete the test database.');
  }
  const gone = await RestoreManager.targetState(testDb);
  if (gone.state !== 'MISSING') fail('Step 3: the test database still exists.');
  stepLine('OK', `Step 3: test database deleted (state: ${gone.state})`);

  // 4
  const second = await RestoreManager.testRestore({ kind: 'daily', name, source: 'local', by: 'cli:drill' });
  cleanup();
  if (second.status !== 'SUCCESS') fail('Step 4: restore after deletion failed: ' + second.error);
  stepLine('OK', 'Step 4: database rebuilt from the backup');

  // 5
  if (JSON.stringify(sorted(second.counts)) !== JSON.stringify(sorted(before))) fail('Step 5: row counts differ from before the deletion.');
  stepLine('OK', 'Step 5a: every table has exactly the same number of rows as before');

  if (BackupConfig.env('APP_ENC_KEY') === '') {
    stepLine('SKIP', 'Step 5b: APP_ENC_KEY is empty, nothing to decrypt');
  } else {
    try {
      const client = new Client(BackupConfig.connection(testDb, 'restore'));
      await client.connect();
      let row: Record<string, any> | undefined;
      try {
        row = (await client.query('SELECT name_user, email_kampus FROM public."User" ORDER BY id_user LIMIT 1')).rows[0];
      } finally {
        await client.end();
      }
      if (row) {
        const plain = Crypto.decryptRow(row);
        if (plain.name_user === '[unreadable]' || Crypto.isEncrypted(plain.email_kampus)) fail('Step 5b: encrypted data could not be decrypted with the current APP_ENC_KEY.');
        stepLine('OK', `Step 5b: encrypted data decrypts correctly (first account: ${plain.name_user})`);
      } else {
        stepLine('SKIP', 'Step 5b: no user rows to check');
      }
    } catch {
      fail('Step 5b: could not read the restored data.');
    }
  }

  console.log('\nDRILL PASSED: a deleted database can be rebuilt from a backup.');
  process.exit(0);
}

function sorted(o: Record<string, number>) {
  return Object.keys(o).sort().map((k) => [k, Number(o[k])]);
}

main();
