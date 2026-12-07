import { forbidden, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { readSession, SessionUser } from './session';

/**
 * Access checks for pages (app/helpers/auth.php). They run in Server Components and Route Handlers.
 * A failed check redirects (or answers 403), so code after `await requireRole(...)` can trust the user.
 */

export type { SessionUser };

export async function currentUser(): Promise<SessionUser | null> {
  const data = await readSession();
  const u = data?.user;
  return u && u.id !== undefined && u.role ? u : null;
}

export async function isLoggedIn(): Promise<boolean> {
  return (await currentUser()) !== null;
}

/** The emergency administrator (see lib/recovery.ts) is not a database account. */
export async function isRecoverySession(): Promise<boolean> {
  return !!(await currentUser())?.recovery;
}

async function requestPath(): Promise<string> {
  return (await headers()).get('x-pathname') ?? '';
}

/** An emergency session may only open Backup Management (it is 30 minutes long, readSession() enforces that). */
async function recoverySessionAllowed(): Promise<boolean> {
  return (await requestPath()) === '/admin/backups';
}

export async function requireLogin(): Promise<SessionUser> {
  const user = await currentUser();

  // A visitor without a valid login needs to sign in first.
  if (!user) redirect('/login');

  // Emergency sessions must not reach anything else, for example after the database is back.
  if (user.recovery && !(await recoverySessionAllowed())) {
    redirect('/admin/backups#restore');
  }
  return user;
}

export async function requireRole(requiredRole: 'student' | 'admin'): Promise<SessionUser> {
  const user = await requireLogin();
  // A logged-in student must not open an admin-only page (answers 403).
  if (user.role !== requiredRole) forbidden();
  return user;
}

/** Send users to the correct area if they are already signed in. */
export async function redirectLoggedInUser(): Promise<void> {
  const user = await currentUser();
  if (!user) return;
  redirect(user.role === 'admin' ? '/admin' : '/');
}
