import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { PNG } from 'pngjs';
import { appEncKey, env } from './env';
import { cookieSecure } from './session';

/**
 * Image captcha (app/helpers/captcha.php + public/captcha.php).
 * The answer is kept in an encrypted cookie ("fi_captcha") instead of $_SESSION: 5 characters,
 * valid for 5 minutes, usable once.
 */

export const CAPTCHA_LENGTH = 5;
export const CAPTCHA_LIFETIME = 300;
const COOKIE = 'fi_captcha';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function key(): Buffer {
  const secret = env('SESSION_SECRET') || appEncKey() || 'findit-dev-session-secret-change-me';
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'findit:captcha:v1', 32));
}

function seal(data: object): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

function unseal(value: string | undefined): { code: string; created_at: number } | null {
  if (!value) return null;
  try {
    const b = Buffer.from(value, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

/** Make a random code, remember it in the cookie (Route Handlers only) and return it. */
export async function generateCaptchaCode(): Promise<string> {
  let code = '';
  for (let i = 0; i < CAPTCHA_LENGTH; i++) code += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  (await cookies()).set(COOKIE, seal({ code, created_at: Math.floor(Date.now() / 1000) }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
    path: '/',
  });
  return code;
}

/** Check the visitor's answer. The code is removed at once so it can only be used one time (Route Handlers only). */
export async function verifyCaptcha(answer: string): Promise<boolean> {
  const store = await cookies();
  const stored = unseal(store.get(COOKIE)?.value);
  store.delete(COOKIE);
  if (!stored || !stored.code) return false;
  if (Math.floor(Date.now() / 1000) - Number(stored.created_at ?? 0) > CAPTCHA_LIFETIME) return false;
  const given = answer.trim().toUpperCase();
  if (given === '' || given.length !== stored.code.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(stored.code));
}

// 5x7 bitmap font (each row is 5 bits)
const FONT: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11], B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e], D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f], F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f], H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c], K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f], M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11], P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d], R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e], T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e], V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11], X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04], Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f], '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02], '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e], '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e], '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
};

/** 200x60 PNG: light background, dark green letters, noise lines and dots (same look as the GD version). */
export function captchaPng(code: string): Buffer {
  const W = 200;
  const H = 60;
  const png = new PNG({ width: W, height: H });
  const put = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (W * y + x) << 2;
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, 246, 243, 236);

  const ri = (a: number, b: number) => crypto.randomInt(a, b + 1);
  const scale = 4;
  for (let i = 0; i < code.length; i++) {
    const rows = FONT[code[i]];
    if (!rows) continue;
    const [r, g, b] = [ri(20, 90), ri(40, 100), ri(20, 90)];
    const ox = 16 + i * 34;
    const oy = ri(6, 22);
    for (let ry = 0; ry < 7; ry++)
      for (let rx = 0; rx < 5; rx++)
        if (rows[ry] & (1 << (4 - rx)))
          for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) put(ox + rx * scale + dx, oy + ry * scale + dy, r, g, b);
  }

  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      put(x0, y0, 150, 170, 120);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  };
  for (let i = 0; i < 5; i++) line(ri(0, 199), ri(0, 59), ri(0, 199), ri(0, 59));
  for (let i = 0; i < 120; i++) put(ri(0, 199), ri(0, 59), 150, 170, 120);

  return PNG.sync.write(png);
}
