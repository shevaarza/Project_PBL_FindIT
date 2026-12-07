import { register } from '@/lib/auth-controller';
import { currentUser } from '@/lib/auth';
import { verifyCaptcha } from '@/lib/captcha';
import { verifyCsrfToken } from '@/lib/csrf';
import { keepInput, setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';
import { writeSession } from '@/lib/session';

export async function POST(req: Request) {
  const existing = await currentUser();
  if (existing) return redirectTo(existing.role === 'admin' ? '/admin' : '/');

  const form = await readForm(req);
  const trimmed = (n: string) => field(form, n).trim();
  const old = { ...keepInput(form, ['name', 'email', 'phone', 'student_id'], 120) };
  for (const k of Object.keys(old)) old[k] = old[k].trim();

  const fail = async (error: string) => {
    await setFlash('register_form', { error, old });
    return redirectTo('/register');
  };

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    return fail('Your session has expired. Please refresh the page and try again.');
  }
  if (!(await verifyCaptcha(field(form, 'captcha')))) {
    return fail('The captcha code is incorrect. Please try again.');
  }

  const result = await register({
    name: trimmed('name'),
    email: trimmed('email'),
    phone: trimmed('phone'),
    student_id: trimmed('student_id'),
    password: field(form, 'password'),
    confirm_password: field(form, 'confirm_password'),
  });

  if (result.success && result.user) {
    await writeSession(result.user);
    await setFlash('home_flash', 'Welcome to FindIT, ' + trimmed('name') + '! Your account has been created.');
    return redirectTo('/');
  }
  return fail(result.message ?? 'Registration failed. Please try again.');
}
