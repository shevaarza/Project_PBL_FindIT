import { redirect } from 'next/navigation';
import { isVerified } from './models/email-verification';
import { SessionUser } from './session';

// Students must verify their campus email before they can report or claim items.

/** Is the signed-in student's campus email verified? Read from the database each time. */
export async function fiStudentIsVerified(userId: number): Promise<boolean> {
  try {
    return await isVerified(userId);
  } catch (e) {
    console.error('[FindIT] Verification check failed: ' + (e as Error).message);
    return false;
  }
}

/**
 * Call after requireRole('student') on pages that report or claim items.
 * An unverified student is sent to the profile page, where the Verify button is
 * (via /flash/verify-required, which leaves the one-time "please verify" message first).
 */
export async function requireVerifiedStudent(user: SessionUser): Promise<void> {
  if (await fiStudentIsVerified(user.id)) return;
  redirect('/flash/verify-required');
}
