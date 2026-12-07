import { currentUser } from '@/lib/auth';
import { resetPassword } from '@/lib/auth-controller';
import { verifyCsrfToken } from '@/lib/csrf';
import { setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';

export async function POST(req: Request) {
  const existing = await currentUser();
  if (existing) return redirectTo(existing.role === 'admin' ? '/admin' : '/');

  const form = await readForm(req);
  const token = field(form, 'token').trim();
  const back = '/reset-password?token=' + encodeURIComponent(token);

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    await setFlash('reset_form', { error: 'Your session has expired. Please refresh the page and try again.' });
    return redirectTo(back);
  }

  const result = await resetPassword(token, field(form, 'password'), field(form, 'confirm_password'));
  if (result.success) {
    await setFlash('reset_form', { success: result.message ?? '' });
  } else {
    await setFlash('reset_form', { error: result.message ?? 'Could not reset password.' });
  }
  return redirectTo(back);
}
