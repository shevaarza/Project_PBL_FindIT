import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { env } from './env';
import { databaseIsUp } from './db';
import { clientAddress, SessionUser } from './session';
import { backupDir } from '@/lib/backup/config';

// Emergency ("break-glass") administrator sign-in (app/helpers/recovery.php).
//
// One emergency admin account whose credentials are kept in .env (as a password hash). It works
// ONLY while the database cannot be reached. A recovery session can open nothing except Backup
// Management (lib/auth.ts). The route handler stores the returned user with writeSession().

export const FI_RECOVERY_SESSION_TTL = 1800; // 30 minutes
export const FI_RECOVERY_MAX_FAILS = 5; // wrong attempts before a lock
export const FI_RECOVERY_LOCK_SECONDS = 900; // 15 minutes

export interface RecoveryResult {
  success: boolean;
  message?: string;
  user?: SessionUser;
}

/** Emergency account from .env: [email, password hash]. Empty strings when not set up. */
export function fiRecoveryCredentials(): [string, string] {
  return [env('ADMIN_RECOVERY_EMAIL').toLowerCase(), env('ADMIN_RECOVERY_PASSWORD_HASH')];
}

async function clientKey(): Promise<string> {
  return crypto.createHash('sha256').update(await clientAddress()).digest('hex');
}

type Row = { fails?: number; locked_until?: number; last?: number };
type Data = Record<string, Row>;

/** Read-modify-write the attempt counters (the file lives in the backup folder, outside the website). */
function throttle(change: (data: Data, now: number) => Data): Data {
  let file: string;
  try {
    file = path.join(backupDir('logs'), 'recovery-attempts.json');
  } catch {
    return {};
  }
  let data: Data = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
  } catch {
    data = {};
  }

  // Forget old entries so the file stays small.
  const now = Math.floor(Date.now() / 1000);
  for (const key of Object.keys(data)) {
    if ((data[key]?.last ?? 0) < now - 86400) delete data[key];
  }

  data = change(data, now);
  try {
    fs.writeFileSync(file, JSON.stringify(data));
  } catch (e) {
    console.error('[FindIT] Could not write recovery-attempts.json: ' + (e as Error).message);
  }
  return data;
}

export async function fiRecoveryLockedUntil(): Promise<number> {
  const key = await clientKey();
  let until = 0;
  throttle((data) => {
    until = Number(data[key]?.locked_until ?? 0);
    return data;
  });
  return until > Math.floor(Date.now() / 1000) ? until : 0;
}

/** Try to sign in with the emergency account. */
export async function fiRecoverySignIn(email: string, password: string): Promise<RecoveryResult> {
  if (await databaseIsUp()) {
    return {
      success: false,
      message: 'Emergency sign-in is only available while the database is down. Please use the normal sign-in page.',
    };
  }

  const [savedEmail, savedHash] = fiRecoveryCredentials();
  if (savedEmail === '' || savedHash === '') {
    return { success: false, message: 'Emergency sign-in is not set up. Run "npm run restore" on the server instead.' };
  }

  const lockedUntil = await fiRecoveryLockedUntil();
  const nowSec = Math.floor(Date.now() / 1000);
  if (lockedUntil > 0) {
    const minutes = Math.max(1, Math.ceil((lockedUntil - nowSec) / 60));
    return { success: false, message: `Too many failed attempts. Try again in about ${minutes} minute(s).` };
  }

  // Always run the hash check so a wrong email and a wrong password take the same time.
  let passwordOk = false;
  try {
    passwordOk = await bcrypt.compare(password, savedHash);
  } catch {
    passwordOk = false;
  }
  const a = Buffer.from(savedEmail);
  const b = Buffer.from(email.trim().toLowerCase());
  const emailOk = a.length === b.length && crypto.timingSafeEqual(a, b);

  const key = await clientKey();
  const address = await clientAddress();

  if (!passwordOk || !emailOk) {
    throttle((data, now) => {
      const row: Row = data[key] ?? { fails: 0, locked_until: 0 };
      row.fails = Number(row.fails ?? 0) + 1;
      row.last = now;
      if (row.fails >= FI_RECOVERY_MAX_FAILS) {
        row.locked_until = now + FI_RECOVERY_LOCK_SECONDS;
        row.fails = 0;
      }
      data[key] = row;
      return data;
    });
    console.error(`[FindIT] Failed emergency admin sign-in from ${address}`);
    return { success: false, message: 'Invalid email or password.' };
  }

  throttle((data) => {
    delete data[key];
    return data;
  });

  console.error(`[FindIT] Emergency admin signed in from ${address}`);
  return {
    success: true,
    user: {
      id: 0,
      name: 'Emergency admin',
      email: savedEmail,
      role: 'admin',
      access_level: 'recovery',
      recovery: true,
      recovery_started: Math.floor(Date.now() / 1000),
    },
  };
}
