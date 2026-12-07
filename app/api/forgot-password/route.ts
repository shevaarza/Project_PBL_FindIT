import { currentUser } from '@/lib/auth';
import { requestPasswordReset } from '@/lib/auth-controller';
import { verifyCaptcha } from '@/lib/captcha';
import { verifyCsrfToken } from '@/lib/csrf';
import { setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';

export async function POST(req: Request) {
  const existing = await currentUser();
  if (existing) return redirectTo(existing.role === 'admin' ? '/admin' : '/');

  const form = await readForm(req);
  const email = field(form, 'email').trim();
  let error = '';
  let success = '';
  let keep = email;

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    error = 'Your session has expired. Please refresh the page and try again.';
  } else if (!(await verifyCaptcha(field(form, 'captcha')))) {
    error = 'The captcha code is incorrect. Please try again.';
  } else {
    const result = await requestPasswordReset(email);
    if (result.success) {
      success = result.message ?? '';
      keep = '';
    } else {
      error = result.message ?? 'Unable to process your request.';
    }
  }

  await setFlash('forgot_form', { error, success, email: keep });
  return redirectTo('/forgot-password');
}
