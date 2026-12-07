// Creates the secret key that encrypts the database columns and the backup.
//   npm run key:generate             -> prints a key
//   npm run key:generate -- --write  -> adds APP_ENC_KEY to .env (only if none is set)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const key = crypto.randomBytes(32).toString('base64');
const envPath = path.join(process.cwd(), '.env');

if (!process.argv.includes('--write')) {
  console.log(`APP_ENC_KEY=${key}\n\nAdd this line to .env, then keep an OFFLINE copy of it.`);
  process.exit(0);
}

let env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

if (/^APP_ENC_KEY=[ \t]*\S+/m.test(env)) {
  console.error('APP_ENC_KEY already exists in .env - not replacing it.\nReplacing the key would make existing encrypted data unreadable.');
  process.exit(1);
}

if (/^APP_ENC_KEY=[ \t]*\r?$/m.test(env)) {
  env = env.replace(/^APP_ENC_KEY=[ \t]*\r?$/m, () => 'APP_ENC_KEY=' + key);
} else {
  env = env.replace(/\s+$/, '') + `\n\nAPP_ENC_KEY=${key}\n`;
}

fs.writeFileSync(envPath, env);
console.log(
  `Key written to .env\n\nIMPORTANT: copy this key to a safe place OFFLINE (password manager, USB).\nIf it is lost, encrypted data and backups can NEVER be recovered:\n\n  APP_ENC_KEY=${key}`,
);
