import { BackupStore } from '@/lib/backup/backup-store';
import { db } from '@/lib/db';
import { esc, iconSvg } from '@/lib/html';

/**
 * Admin alerts for FindIT (app/helpers/admin_alerts.php).
 *
 * Admins are in their own table (public.admin), so alerts are NOT stored as rows. They are worked out
 * live from the current state of the system: claims waiting for a decision, new found-item reports in
 * the last 24 hours, and the latest backup run when it failed or only partly worked.
 * Nothing internal (error text, paths, credentials) is ever put in an alert.
 */

export interface AdminAlert {
  key: string;
  count: number;
  severity: 'danger' | 'warning' | 'info';
  icon: string;
  label: string;
  title: string;
  message: string;
  link: string;
  action: string;
}

/** A pending claim older than this is shown as urgent. */
export const OVERDUE_HOURS = 72;

/** Most important first. */
export async function collectAlerts(): Promise<AdminAlert[]> {
  const alerts: AdminAlert[] = [];

  // 1. Claims waiting for review.
  try {
    const row = await db.one(
      `SELECT
          COUNT(*) AS pending,
          COUNT(*) FILTER (WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours') AS pending_new,
          COALESCE(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - MIN(created_at)))::bigint, 0) AS oldest_seconds,
          MIN(id_claim) AS first_id
       FROM public.claim
       WHERE status_klaim = 'Pending Verification'`,
    );
    const pending = Number(row?.pending ?? 0);

    if (pending > 0) {
      const fresh = Number(row!.pending_new);
      const oldestHours = Math.floor(Number(row!.oldest_seconds) / 3600);
      const overdue = oldestHours >= OVERDUE_HOURS;

      const parts: string[] = [];
      if (fresh > 0) parts.push(fresh + ' submitted in the last 24 hours');
      if (oldestHours >= 24) parts.push('the oldest has waited ' + Math.floor(oldestHours / 24) + ' days');

      const joined = parts.join(', ');
      alerts.push({
        key: 'claims-pending',
        count: pending,
        severity: overdue ? 'danger' : 'warning',
        icon: overdue ? 'alert-triangle' : 'clock',
        label: overdue ? 'Overdue' : 'Needs review',
        title: pending === 1 ? '1 claim is waiting for review' : pending + ' claims are waiting for review',
        message: parts.length ? joined.charAt(0).toUpperCase() + joined.slice(1) + '.' : 'Compare the evidence and approve or reject.',
        // One waiting claim opens directly; several open the claim list.
        link: pending === 1 ? '/admin/claim-detail?id=' + Number(row!.first_id) : '/admin/claims',
        action: 'Review claims',
      });
    }
  } catch (e) {
    console.error('[FindIT] Admin alert (claims) failed: ' + (e as Error).message);
  }

  // 2. New item reports.
  try {
    const newItems = Number(await db.val("SELECT COUNT(*) FROM public.item WHERE created_at >= CURRENT_TIMESTAMP - INTERVAL '24 hours'"));
    if (newItems > 0) {
      alerts.push({
        key: 'items-new',
        count: newItems,
        severity: 'info',
        icon: 'package',
        label: 'New reports',
        title: newItems === 1 ? '1 new found item reported' : newItems + ' new found items reported',
        message: 'Reported in the last 24 hours. Check the details look right.',
        link: '/admin/items',
        action: 'View items',
      });
    }
  } catch (e) {
    console.error('[FindIT] Admin alert (items) failed: ' + (e as Error).message);
  }

  // 3. Backup problems (read from the backup log, not from the database).
  const backup = await backupAlert();
  if (backup !== null) alerts.push(backup);

  // Most urgent first, keeping the order above inside the same severity (Array.sort is stable).
  const rank = { danger: 0, warning: 1, info: 2 };
  return alerts.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

async function backupAlert(): Promise<AdminAlert | null> {
  let runs: Record<string, any>[];
  try {
    runs = await BackupStore.listRuns(1);
  } catch {
    // No backup folder or settings yet: nothing reliable to report.
    return null;
  }

  const run = runs[0];
  if (!run || typeof run !== 'object') return null;
  const status = String(run.status ?? '');

  if (status === 'FAILED') {
    return {
      key: 'backup-failed',
      count: 1,
      severity: 'danger',
      icon: 'database',
      label: 'Backup failed',
      title: 'The latest backup failed',
      message: 'No new backup was saved. Open the backup page to see what happened and run it again.',
      link: '/admin/backups',
      action: 'Open backups',
    };
  }

  // A local-only backup is normal when no remote copy is configured; only warn on a real failure.
  if (status === 'PARTIAL_SUCCESS' && !['NOT_CONFIGURED', 'SKIPPED'].includes(String(run.remote?.status ?? ''))) {
    return {
      key: 'backup-partial',
      count: 1,
      severity: 'warning',
      icon: 'database',
      label: 'Backup incomplete',
      title: 'The latest backup has only one copy',
      message: 'It was saved locally, but the second copy was not confirmed.',
      link: '/admin/backups',
      action: 'Open backups',
    };
  }
  return null;
}

/** HTML for one alert in the bell dropdown ('menu') or on the dashboard ('card'). All values are escaped. */
export function renderAlertItem(a: AdminAlert, mode: 'menu' | 'card' | 'page' = 'menu'): string {
  const card = mode === 'card' || mode === 'page';
  let html =
    '<li class="fi-notif fi-notif--' + esc(a.severity) + (card ? ' fi-notif--page' : '') + ' is-alert" data-alert-key="' + esc(a.key) + '">';
  html += '<a class="fi-notif-link" href="' + esc(a.link) + '">';
  html += '<span class="fi-notif-icon" aria-hidden="true">' + iconSvg(a.icon, 20) + '</span>';
  html += '<span class="fi-notif-body">';
  html += '<span class="fi-notif-meta"><span class="fi-notif-type">' + esc(a.label) + '</span></span>';
  html += '<span class="fi-notif-title">' + esc(a.title) + '</span>';
  html += '<span class="fi-notif-msg">' + esc(a.message) + '</span>';
  html += '</span></a>';

  if (card) {
    html += '<div class="fi-notif-actions"><a class="btn btn-outline-secondary btn-sm" href="' + esc(a.link) + '">' + esc(a.action) + '</a></div>';
  }
  return html + '</li>';
}

/** Short summary used for the bell badge colour and screen readers. */
export function summarizeAlerts(alerts: AdminAlert[]): { count: number; severity: string } {
  let severity = 'info';
  for (const a of alerts) {
    if (a.severity === 'danger') {
      severity = 'danger';
      break;
    }
    if (a.severity === 'warning') severity = 'warning';
  }
  // Only alerts that need an action count towards the badge.
  return { count: alerts.filter((a) => a.severity !== 'info').length, severity };
}
