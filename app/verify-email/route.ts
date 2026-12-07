import crypto from 'node:crypto';
import { currentUser } from '@/lib/auth';
import { setFlash } from '@/lib/flash';
import { redirectTo } from '@/lib/http';
import { consumeVerificationToken } from '@/lib/models/email-verification';

// Opened from the link in the verification email. It does not need the student to be signed in,
// because the one-time link itself proves that the person can read the campus mailbox.
// The result page is /verify-email/status (a Server Component cannot set the flash cookie).
export async function GET(req: Request) {
  const token = (new URL(req.url).searchParams.get('token') ?? '').trim();
  let state: 'ok' | 'invalid' | 'error' = 'invalid';

  if (/^[a-f0-9]{64}$/.test(token)) {
    try {
      const userId = await consumeVerificationToken(crypto.createHash('sha256').update(token).digest('hex'));
      state = userId !== null ? 'ok' : 'invalid';
    } catch (e) {
      console.error('[FindIT] Email verification failed: ' + (e as Error).message);
      state = 'error';
    }
  }

  const user = await currentUser();
  const signedIn = !!user && user.role === 'student';

  // Signed in on this browser: go straight to the profile with a message.
  if (state === 'ok' && signedIn) {
    await setFlash('profile_flash', {
      section: 'verify',
      type: 'success',
      message: 'Your campus email is verified. You can now report found items and claim items.',
    });
    return redirectTo('/profile#verify');
  }
  return redirectTo('/verify-email/status?state=' + state);
}
