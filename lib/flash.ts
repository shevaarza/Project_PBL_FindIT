import { cookies, headers } from 'next/headers';
import { cookieSecure } from './session';

/**
 * One-time messages (replaces $_SESSION['home_flash'], ['profile_flash'], ['fi_flash'],
 * ['claim_success_message'] ...).
 *
 *   Route Handler:  await setFlash('home_flash', 'Report saved.');  then redirect.
 *   Page:           const msg = await takeFlash<string>('home_flash');   // shown once
 *
 * The values travel in a short-lived cookie ("fi_flash"). middleware.ts moves the cookie into
 * the "x-fi-flash" request header on the next page load and deletes it, so a flash is shown once.
 * Keep values small (a message, a few small form values): a cookie holds about 4 KB.
 */

export const FLASH_COOKIE = 'fi_flash';

type Bag = Record<string, unknown>;

function encode(bag: Bag): string {
  return Buffer.from(JSON.stringify(bag), 'utf8').toString('base64url');
}

export function decodeFlash(raw: string | null | undefined): Bag {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Bag) : {};
  } catch {
    return {};
  }
}

/** Route Handlers only. Keeps flashes that were set earlier in the same request. */
export async function setFlash(key: string, value: unknown): Promise<void> {
  const store = await cookies();
  const bag = decodeFlash(store.get(FLASH_COOKIE)?.value);
  bag[key] = value;
  let encoded = encode(bag);
  // Stay inside the browser's cookie limit: drop the oldest other keys first.
  while (encoded.length > 3800) {
    const other = Object.keys(bag).find((k) => k !== key);
    if (!other) break;
    delete bag[other];
    encoded = encode(bag);
  }
  store.set(FLASH_COOKIE, encoded, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
    path: '/',
    maxAge: 600,
  });
}

/** Server Components: the flash value for this page load, or undefined. */
export async function takeFlash<T = unknown>(key: string): Promise<T | undefined> {
  const h = await headers();
  const bag = decodeFlash(h.get('x-fi-flash'));
  return bag[key] as T | undefined;
}

/** Cut a text so it fits in a flash cookie. */
export function clip(value: unknown, max = 500): string {
  return String(value ?? '').slice(0, max);
}

/**
 * Keep what the person typed so the form can be filled again after an error
 * (the PHP pages printed the POSTed values back). Long values are cut to keep the cookie small.
 */
export function keepInput(form: FormData, names: string[], max = 400): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = form.get(n);
    if (typeof v === 'string') out[n] = clip(v, max);
  }
  return out;
}
