import crypto from 'node:crypto';
import { cookies, headers } from 'next/headers';

/**
 * CSRF tokens (replaces app/helpers/csrf.php).
 *
 * middleware.ts gives every visitor a random "fi_csrf" cookie (HttpOnly, SameSite=Lax).
 * The page prints the same value in a hidden field / data-csrf attribute, and a POST is only
 * accepted when the submitted value equals the cookie (double-submit check).
 */

export const CSRF_COOKIE = 'fi_csrf';

/** Token for the form being rendered. */
export async function generateCsrfToken(): Promise<string> {
  const h = await headers();
  // The very first request has no cookie yet: middleware created one and passes it on.
  const fresh = h.get('x-fi-csrf');
  if (fresh) return fresh;
  const store = await cookies();
  return store.get(CSRF_COOKIE)?.value ?? '';
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** The submitted token must match the one saved for this browser. */
export async function verifyCsrfToken(submitted: string | null | undefined): Promise<boolean> {
  const stored = (await cookies()).get(CSRF_COOKIE)?.value ?? '';
  const given = typeof submitted === 'string' ? submitted : '';
  return stored !== '' && given !== '' && safeEqual(stored, given);
}
