import { currentUser } from '@/lib/auth';
import { verifyCsrfToken } from '@/lib/csrf';
import { databaseIsUp } from '@/lib/db';
import { setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';
import { fiRecoverySignIn } from '@/lib/recovery';
import { writeSession } from '@/lib/session';

export async function POST(req: Request) {
  // Database is fine: there is nothing to recover, use the normal sign-in page.
  if (await databaseIsUp()) return redirectTo('/login');

  const existing = await currentUser();
  if (existing?.recovery) return redirectTo('/admin/backups#restore');

  const form = await readForm(req);
  const email = field(form, 'email').trim();

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    await setFlash('recovery_form', { error: 'Your session has expired. Please refresh the page and try again.', email });
    return redirectTo('/recovery-login');
  }

  const result = await fiRecoverySignIn(email, field(form, 'password'));
  if (result.success && result.user) {
    await writeSession(result.user);
    return redirectTo('/admin/backups#restore');
  }
  await setFlash('recovery_form', { error: result.message ?? 'Invalid email or password.', email });
  return redirectTo('/recovery-login');
}
