import { currentUser } from '@/lib/auth';
import { collectAlerts, renderAlertItem, summarizeAlerts } from '@/lib/admin-alerts';
import { iconSvg } from '@/lib/html';
import { jsonResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * JSON endpoint behind the admin bell (read only). Returns the live alerts: claims waiting, new item
 * reports, backup problems. Admins only; students get 403 and signed-out visitors get 401.
 */
export async function GET() {
  const user = await currentUser();
  if (!user) return jsonResponse(401, { ok: false, error: 'signed_out' });
  if (user.role !== 'admin') return jsonResponse(403, { ok: false, error: 'forbidden' });

  try {
    const alerts = await collectAlerts();
    const summary = summarizeAlerts(alerts);

    let html = '';
    const items = alerts.map((a) => {
      html += renderAlertItem(a, 'menu');
      return { key: a.key, count: a.count, title: a.title, message: a.message, severity: a.severity, icon: iconSvg(a.icon, 20), url: a.link };
    });

    return jsonResponse(200, {
      ok: true,
      unread: summary.count,
      severity: summary.severity === 'danger' ? 'danger' : 'warning',
      html,
      toasts: items,
    });
  } catch (e) {
    console.error('[FindIT] Admin alerts API failed: ' + (e as Error).message);
    return jsonResponse(500, { ok: false, error: 'server' });
  }
}

export async function POST() {
  return jsonResponse(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' });
}
