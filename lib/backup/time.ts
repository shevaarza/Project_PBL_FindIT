import { BackupConfig } from './config';

/** PHP date() in the backup time zone (APP_TIMEZONE, default Asia/Jakarta). Supports the characters the backup code uses. */
function parts(ts: number, zone: string) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset',
  });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(ts * 1000))) o[p.type] = p.value;
  const tz = (o.timeZoneName ?? 'GMT').replace('GMT', '');
  const off = tz === '' ? '+00:00' : tz;
  return { ...o, off } as Record<string, string>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function date(format: string, ts: number = Math.floor(Date.now() / 1000), zone = BackupConfig.timezone()): string {
  const p = parts(ts, zone);
  let out = '';
  for (const ch of format) {
    switch (ch) {
      case 'c': out += `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${p.off}`; break;
      case 'Y': out += p.year; break;
      case 'm': out += p.month; break;
      case 'd': out += p.day; break;
      case 'H': out += p.hour; break;
      case 'i': out += p.minute; break;
      case 's': out += p.second; break;
      case 'M': out += MONTHS[parseInt(p.month, 10) - 1]; break;
      default: out += ch;
    }
  }
  return out;
}

/** strtotime(): seconds since epoch or null. Text without a zone is read as UTC (like the pg timestamps). */
export function strtotime(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  let s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}(:?\d{2})?)$/.test(s)) s += 'Z';
  s = s.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : Math.floor(t / 1000);
}

export const time = () => Math.floor(Date.now() / 1000);
