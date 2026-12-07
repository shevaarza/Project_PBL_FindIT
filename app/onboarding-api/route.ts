import { currentUser } from '@/lib/auth';
import { verifyCsrfToken } from '@/lib/csrf';
import { jsonResponse, readForm, field } from '@/lib/http';
import { updateSessionUser } from '@/lib/session';
import { markOnboardingCompleted } from '@/lib/models/user';

/**
 * JSON endpoint to record that the signed-in student completed or dismissed
 * the "How to use FindIT" onboarding guide.
 *
 *   POST action=complete   csrf_token=<token>
 */

async function handle(req: Request): Promise<Response> {
  const user = await currentUser();
  if (!user) return jsonResponse(401, { ok: false, error: 'signed_out' });

  const userId = Number(user.id ?? 0);
  if (user.role !== 'student' || userId < 1) return jsonResponse(403, { ok: false, error: 'forbidden' });

  if (req.method !== 'POST') return jsonResponse(405, { ok: false, error: 'method_not_allowed' });

  const form = await readForm(req);
  const csrf = field(form, 'csrf_token') || (req.headers.get('x-csrf-token') ?? '');
  if (!(await verifyCsrfToken(csrf))) return jsonResponse(419, { ok: false, error: 'csrf' });

  try {
    await markOnboardingCompleted(userId);
    await updateSessionUser({ onboarding_completed: true });
    return jsonResponse(200, { ok: true });
  } catch (e) {
    console.error('[FindIT] Onboarding API error: ' + (e as Error).message);
    return jsonResponse(500, { ok: false, error: 'server_error' });
  }
}

export const GET = handle;
export const POST = handle;
