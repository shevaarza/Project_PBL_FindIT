/**
 * Text helpers from app/helpers/ui.php. React escapes text by itself, so these return plain
 * strings (fiE() is not needed in JSX). For strings built into raw HTML use esc() from lib/html.ts.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** Text, or the fallback when empty (fiOr). */
export function fiOr(value: unknown, fallback = 'Not provided'): string {
  const text = String(value ?? '').trim();
  return text !== '' ? text : fallback;
}

interface Parts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
}

/** Read a PostgreSQL date / timestamp text ("2026-12-04", "2026-12-04 10:11:12+07") like PHP strtotime + date(). */
function parseStamp(text: string): Parts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/.exec(text);
  if (m) {
    const [, y, mo, d, h, mi, , tz] = m;
    if (!tz) return { y: +y, mo: +mo, d: +d, h: +(h ?? 0), mi: +(mi ?? 0) };
  }
  const t = new Date(text);
  if (Number.isNaN(t.getTime())) return null;
  return { y: t.getFullYear(), mo: t.getMonth() + 1, d: t.getDate(), h: t.getHours(), mi: t.getMinutes() };
}

/** 04 Dec 2026 (fiDate) */
export function fiDate(value: unknown, fallback = 'Not specified'): string {
  const text = String(value ?? '').trim();
  if (text === '') return fallback;
  const p = parseStamp(text);
  return p ? `${pad(p.d)} ${MONTHS[p.mo - 1]} ${p.y}` : text;
}

/** 04 Dec 2026, 10:11 (fiDateTime) */
export function fiDateTime(value: unknown, fallback = 'Not available'): string {
  const text = String(value ?? '').trim();
  if (text === '') return fallback;
  const p = parseStamp(text);
  return p ? `${pad(p.d)} ${MONTHS[p.mo - 1]} ${p.y}, ${pad(p.h)}:${pad(p.mi)}` : text;
}

/** Unix seconds of a timestamp text (PHP strtotime), or null. */
export function strtotime(value: unknown): number | null {
  const text = String(value ?? '').trim();
  if (text === '') return null;
  const t = new Date(text.includes('T') || /[+-]\d{2}(:?\d{2})?$|Z$/.test(text) ? text : text.replace(' ', 'T'));
  return Number.isNaN(t.getTime()) ? null : Math.floor(t.getTime() / 1000);
}

/** PHP number_format($n) */
export function numberFormat(n: number, decimals = 0): string {
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** CSS class of a status badge (fiStatusClass). */
export function fiStatusClass(status: unknown): string {
  switch (String(status ?? '').trim().toLowerCase()) {
    case 'ditemukan':
    case 'disetujui':
    case 'approved':
    case 'found':
      return 'fi-badge--success';
    case 'menunggu verifikasi':
    case 'menunggu':
    case 'pending':
    case 'pending verification':
      return 'fi-badge--warning';
    case 'ditolak':
    case 'rejected':
      return 'fi-badge--danger';
    case 'diklaim':
    case 'selesai':
    case 'claimed':
      return 'fi-badge--info';
    default:
      return 'fi-badge--neutral';
  }
}
