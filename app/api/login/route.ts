import { login } from '@/lib/auth-controller';
import { verifyCsrfToken } from '@/lib/csrf';
import { setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';
import { hasCompletedOnboarding } from '@/lib/models/user';
import { currentUser } from '@/lib/auth';
import { writeSession } from '@/lib/session';

export async function POST(req: Request) {
  // already signed in: same as redirectLoggedInUser()
  const existing = await currentUser();
  if (existing) return redirectTo(existing.role === 'admin' ? '/admin' : '/');

  const form = await readForm(req);
  // we keep the email so the user doesn't have to type it again after an error.
  const email = field(form, 'email').trim();
  const password = field(form, 'password');

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    await setFlash('login_form', { error: 'Your session has expired. Please refresh the page and try again.', email });
    return redirectTo('/login');
  }

  const result = await login(email, password);
  if (result.success && result.user) {
    const user = result.user;
    if (user.role === 'student') {
      try {
        user.onboarding_completed = await hasCompletedOnboarding(user.id);
      } catch {
        /* the guide is checked again on the next page */
      }
    }
    await writeSession(user);
    return redirectTo(result.redirect ?? '/');
  }

  await setFlash('login_form', { error: result.message ?? 'Login failed. Please try again.', email });
  return redirectTo('/login');
}
