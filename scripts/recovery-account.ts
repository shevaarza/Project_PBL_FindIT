// Sets up the emergency administrator used when the database is down.
//   npm run recovery:account
// It asks for an email and a password (at least 12 characters), then writes
// ADMIN_RECOVERY_EMAIL and ADMIN_RECOVERY_PASSWORD_HASH to .env. Only the hash is stored.
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const envPath = path.join(process.cwd(), '.env');

function ask(label: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Do not echo the password.
      (rl as any)._writeToOutput = (s: string) => {
        if (s.includes(label)) (rl as any).output.write(s);
      };
    }
    rl.question(label, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  const email = (await ask('Emergency admin email: ')).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('That is not a valid email address.');

  const password = await ask('Password (min. 12 characters): ', true);
  if (Buffer.byteLength(password) < 12) fail('The password must be at least 12 characters.');
  if (password !== (await ask('Repeat password: ', true))) fail('The passwords do not match.');

  // Same format as PHP password_hash(): $2y$10$...
  const hash = bcrypt.hashSync(password, 10).replace(/^\$2[ab]\$/, '$2y$');
  let env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

  const set = (text: string, key: string, value: string) => {
    const line = `${key}=${value}`;
    const re = new RegExp('^' + key + '=.*$', 'm');
    return re.test(text) ? text.replace(re, () => line) : text.replace(/[\r\n]+$/, '') + '\n' + line + '\n';
  };

  env = set(env, 'ADMIN_RECOVERY_EMAIL', email);
  env = set(env, 'ADMIN_RECOVERY_PASSWORD_HASH', hash);

  try {
    fs.writeFileSync(envPath, env);
  } catch {
    fail('Could not write .env.');
  }

  console.log('Done. The emergency admin is saved in .env (password stored as a hash only).');
  console.log('Sign in at /recovery-login while the database is down.');
}

main();
