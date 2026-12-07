import crypto from 'node:crypto';
import { currentUser } from '@/lib/auth';
import { verifyCsrfToken } from '@/lib/csrf';
import { setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';
import { appUrl } from '@/lib/env';
import { FiAvatar } from '@/lib/avatar';
import { findUserById } from '@/lib/models/user';
import { createVerificationToken, isVerified, secondsSinceLastLink } from '@/lib/models/email-verification';
import { sendVerificationEmail } from '@/lib/mailer';

export async function POST(req: Request) {
  // Only signed-in students have a profile page.
  const sessionUser = await currentUser();
  if (!sessionUser) return redirectTo('/login');
  if (sessionUser.role !== 'student' || sessionUser.recovery) return new Response('Forbidden', { status: 403 });
  const userId = Number(sessionUser.id ?? 0);

  const form = await readForm(req);
  const action = field(form, 'action');
  const section = action === 'send_verification' ? 'verify' : 'photo';

  /** Remember a message across the redirect (so a refresh never re-submits a form). */
  const profileFlash = async (sec: string, type: string, message: string): Promise<Response> => {
    await setFlash('profile_flash', { section: sec, type, message });
    return redirectTo('/profile#' + encodeURIComponent(sec));
  };

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    return profileFlash(section, 'danger', 'Your session has expired. Please refresh the page and try again.');
  }

  try {
    switch (action) {
      case 'upload_photo': {
        const error = await FiAvatar.savePhoto(userId, form.get('photo'));
        return error === null
          ? profileFlash('photo', 'success', 'Your profile photo has been updated.')
          : profileFlash('photo', 'danger', error);
      }

      case 'choose_avatar':
        return (await FiAvatar.setPreset(userId, field(form, 'avatar')))
          ? profileFlash('photo', 'success', 'Your avatar has been updated.')
          : profileFlash('photo', 'danger', 'Please choose one of the avatars.');

      case 'remove_photo':
        await FiAvatar.remove(userId);
        return profileFlash('photo', 'success', 'Your profile picture has been removed.');

      case 'send_verification': {
        const account = await findUserById(userId);

        if (account === null) {
          return profileFlash('verify', 'danger', 'Your account could not be found.');
        }
        if (await isVerified(userId)) {
          return profileFlash('verify', 'success', 'Your campus email is already verified.');
        }

        // One link per minute, so the button cannot be used to flood a mailbox.
        const wait = await secondsSinceLastLink(userId);
        if (wait !== null && wait < 60) {
          return profileFlash(
            'verify',
            'warning',
            'A link was just sent. Please wait ' + (60 - wait) + ' seconds before asking for another one.',
          );
        }

        const rawToken = crypto.randomBytes(32).toString('hex');
        await createVerificationToken(userId, crypto.createHash('sha256').update(rawToken).digest('hex'), 60);

        const sent = await sendVerificationEmail(
          String(account.email_kampus),
          String(account.name_user ?? 'Student'),
          `${appUrl()}/verify-email?token=${rawToken}`,
        );

        if (!sent) {
          console.error('[FindIT] Failed to send verification email to user ID ' + userId);
          return profileFlash('verify', 'danger', 'We could not send the email right now. Please try again in a moment.');
        }

        return profileFlash(
          'verify',
          'success',
          'We sent a verification link to ' + account.email_kampus + '. Open it within 60 minutes.',
        );
      }

      default:
        return profileFlash(section, 'danger', 'Unknown action.');
    }
  } catch (e) {
    console.error('[FindIT] Profile update failed: ' + (e as Error).message);
    return profileFlash(section, 'danger', 'Your changes could not be saved. Please try again.');
  }
}
