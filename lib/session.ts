import crypto from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { appEncKey, appUrl, env } from './env';

/**
 * Sessions (replaces PHP's $_SESSION).
 *
 * The signed-in user lives in an encrypted, tamper-proof cookie ("fi_session", AES-256-GCM).
 * It works without a database, so the emergency administrator sign-in keeps working while the
 * database is down. Cookies can only be changed inside Route Handlers (app/api/**), so every
 * form is posted to a Route Handler that calls writeSession()/clearSession() and redirects.
 *
 * Server Components may only READ the session (currentUser() in lib/auth.ts).
 */

export const SESSION_COOKIE = 'fi_session';
export const SESSION_MAX_AGE = 12 * 3600; // seconds; a browser-session cookie that also expires after 12 h

export interface SessionUser {
  id: number;
  name: string;
  email: string;
  role: 'student' | 'admin';
  access_level?: string;
  /** Emergency administrator (not a database account), see lib/recovery.ts */
  recovery?: boolean;
  recovery_started?: number;
  /** Cached so the one-time student guide is not looked up on every page. */
  onboarding_completed?: boolean;
}

export interface SessionData {
  user?: SessionUser;
  iat: number;
}

function sessionKey(): Buffer {
  // Prefer a dedicated secret, otherwise derive it from APP_ENC_KEY (never the key itself).
  const secret = env('SESSION_SECRET') || appEncKey() || 'findit-dev-session-secret-change-me';
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'findit:session:v1', 32));
}

export function sealSession(data: SessionData): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', sessionKey(), iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

export function unsealSession(value: string | undefined): SessionData | null {
  if (!value) return null;
  try {
    const blob = Buffer.from(value, 'base64url');
    if (blob.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', sessionKey(), blob.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(blob.subarray(12, 28));
    const json = Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf8');
    const data = JSON.parse(json) as SessionData;
    if (!data || typeof data.iat !== 'number') return null;
    if (Date.now() / 1000 - data.iat > SESSION_MAX_AGE) return null;
    return data;
  } catch {
    return null;
  }
}

export function cookieSecure(): boolean {
  return appUrl().startsWith('https://');
}

/** Current session data (read only). null when signed out, expired or tampered with. */
export async function readSession(): Promise<SessionData | null> {
  const store = await cookies();
  const data = unsealSession(store.get(SESSION_COOKIE)?.value);
  if (!data) return null;

  // An emergency session lives only 30 minutes (auth.php recoverySessionFresh()).
  const u = data.user;
  if (u?.recovery) {
    const started = Number(u.recovery_started ?? 0);
    if (!(started > 0 && Math.floor(Date.now() / 1000) - started <= 1800)) return null;
  }
  return data;
}

/** Route Handlers only: store the signed-in user (a new cookie each time = session fixation safe). */
export async function writeSession(user: SessionUser): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, sealSession({ user, iat: Math.floor(Date.now() / 1000) }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
    path: '/',
  });
}

/** Route Handlers only: update fields of the signed-in user without changing the login time. */
export async function updateSessionUser(patch: Partial<SessionUser>): Promise<void> {
  const current = await readSession();
  if (!current?.user) return;
  const store = await cookies();
  store.set(SESSION_COOKIE, sealSession({ user: { ...current.user, ...patch }, iat: current.iat }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
    path: '/',
  });
}

/** Route Handlers only: sign out (session cookie removed). */
export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}

/** Client address (PHP's $_SERVER['REMOTE_ADDR']). */
export async function clientAddress(): Promise<string> {
  const h = await headers();
  const fwd = h.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return h.get('x-real-ip') ?? 'unknown';
}
