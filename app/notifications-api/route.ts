import { currentUser } from '@/lib/auth';
import { verifyCsrfToken } from '@/lib/csrf';
import { jsonResponse, readForm, field } from '@/lib/http';
import { iconSvg } from '@/lib/html';
import * as FiNotify from '@/lib/notifications';

/**
 * Small JSON endpoint behind the notification bell.
 *
 *   GET  ?action=summary&since=<id>   unread count, dropdown HTML, new items for a toast
 *   POST action=mark_read  id=<id>    mark one of MY notifications as read
 *   POST action=mark_all              mark all of MY notifications as read
 *
 * Students only. POST needs the CSRF token (header X-CSRF-Token or field csrf_token).
 */

export async function GET(req: Request) {
  const auth = await check();
  if (auth instanceof Response) return auth;
  const userId = auth;

  try {
    const raw = new URL(req.url).searchParams.get('since') ?? '';
    const since = /^[0-9]+$/.test(raw.trim()) && Number.isSafeInteger(parseInt(raw, 10)) ? parseInt(raw, 10) : 0;

    let html = '';
    for (const n of await FiNotify.recent(userId)) html += FiNotify.renderItem(n, 'menu');

    const toasts = [];
    for (const n of (await FiNotify.unreadSince(userId, since)).reverse()) {
      toasts.push({
        id: n.id,
        title: n.title,
        message: n.message,
        severity: n.severity,
        icon: iconSvg(n.icon, 20),
        url: FiNotify.openUrl(n.id),
      });
    }

    return jsonResponse(200, {
      ok: true,
      unread: await FiNotify.unreadCount(userId),
      latest_id: await FiNotify.latestId(userId),
      html,
      toasts,
    });
  } catch (e) {
    return failed(e);
  }
}

export async function POST(req: Request) {
  const auth = await check();
  if (auth instanceof Response) return auth;
  const userId = auth;

  try {
    const form = await readForm(req);

    // State-changing request: the CSRF token must match this session.
    const token = req.headers.get('x-csrf-token') ?? field(form, 'csrf_token');
    if (!(await verifyCsrfToken(token))) return jsonResponse(403, { ok: false, error: 'csrf' });

    const action = field(form, 'action');

    if (action === 'mark_read') {
      const rawId = field(form, 'id').trim();
      const id = /^[+-]?[0-9]+$/.test(rawId) ? parseInt(rawId, 10) : NaN;
      if (!Number.isSafeInteger(id) || id < 1) return jsonResponse(400, { ok: false, error: 'bad_id' });
      // The owner check lives in the UPDATE: another student's ID simply changes nothing.
      await FiNotify.markRead(userId, id);
    } else if (action === 'mark_all') {
      await FiNotify.markAllRead(userId);
    } else {
      return jsonResponse(400, { ok: false, error: 'bad_action' });
    }

    return jsonResponse(200, { ok: true, unread: await FiNotify.unreadCount(userId) });
  } catch (e) {
    return failed(e);
  }
}

// Other methods
const notAllowed = () => jsonResponse(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET, POST' });
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;

/** Authentication and role: a JSON answer, never a redirect to the login page. */
async function check(): Promise<number | Response> {
  const user = await currentUser();
  if (!user) return jsonResponse(401, { ok: false, error: 'signed_out' });
  const userId = Number(user.id ?? 0);
  if (user.role !== 'student' || userId < 1) return jsonResponse(403, { ok: false, error: 'forbidden' });
  return userId;
}

function failed(e: unknown): Response {
  // Details stay in the server log; the browser only gets a generic code.
  console.error('[FindIT] Notification API failed: ' + (e as Error).message);
  return jsonResponse(500, { ok: false, error: 'server' });
}
