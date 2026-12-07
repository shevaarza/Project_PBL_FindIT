import { currentUser } from '@/lib/auth';
import { date, strtotime } from '@/lib/backup/time';

// Small helpers shared by the admin backup pages (app/helpers/backup_ui.php). The backup system itself
// does not need the database, so these pages keep working if it is down.

/** Status badge (fiBackupBadge). */
export function BackupBadge({ status }: { status?: string | null }) {
  const s = String(status ?? '');
  let cls: string;
  switch (s) {
    case 'SUCCESS':
    case 'OK':
    case 'VALID':
    case 'HEALTHY':
    case 'PASSED':
      cls = 'fi-badge--success';
      break;
    case 'PARTIAL_SUCCESS':
    case 'RUNNING':
    case 'PENDING':
    case 'NOT_CONFIGURED':
    case 'NOT_RUN':
    case 'SKIPPED':
      cls = 'fi-badge--warning';
      break;
    case 'FAILED':
    case 'INVALID':
    case 'DAMAGED':
      cls = 'fi-badge--danger';
      break;
    default:
      cls = 'fi-badge--neutral';
  }
  const labels: Record<string, string> = { NOT_APPLICABLE: 'Not needed', REFUSED: 'Refused' };
  const label = s === '' ? 'Unknown' : labels[s] ?? s.replace(/_/g, ' ');
  return <span className={`fi-badge ${cls}`}>{label}</span>;
}

/** Human readable size (fiBytes). */
export function fiBytes(value: unknown): string {
  let bytes = Number(value) || 0;
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (bytes < 1024 || unit === 'GB') {
      return (unit === 'B' ? String(Math.trunc(bytes)) : bytes.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })) + ' ' + unit;
    }
    bytes /= 1024;
  }
  return '';
}

/** Date and time in the backup time zone, "05 Dec 2026, 21:59" (fiWhen). */
export function fiWhen(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '–';
  const t = strtotime(value);
  return t === null ? String(value) : date('d M Y, H:i', t);
}

/** "admin#<id> <name>" for the backup log (fiAdminLabel). */
export async function fiAdminLabel(): Promise<string> {
  const user = await currentUser();
  return 'admin#' + Number(user?.id ?? 0) + ' ' + String(user?.name ?? '');
}
