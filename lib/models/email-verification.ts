import { db, Db } from '../db';

// Port of app/models/EmailVerification.php.
// One-time links that prove a student can read their campus mailbox.
// Only a SHA-256 hash of the token is stored.

export async function isVerified(userId: number, d: Db = db): Promise<boolean> {
  const v = await d.val('SELECT email_verified_at IS NOT NULL FROM public."User" WHERE id_user = :id', { id: userId });
  return v === true;
}

/** Seconds since the last link was created (to stop people from sending many emails in a row). */
export async function secondsSinceLastLink(userId: number, d: Db = db): Promise<number | null> {
  const v = await d.val(
    `SELECT EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int
     FROM public.email_verifications WHERE id_user = :id`,
    { id: userId },
  );
  return v === null ? null : Number(v);
}

export async function createVerificationToken(userId: number, tokenHash: string, ttlMinutes = 60): Promise<void> {
  await db.tx(async (t) => {
    // An older unused link stops working when a new one is sent.
    await t.exec('UPDATE public.email_verifications SET used_at = NOW() WHERE id_user = :id AND used_at IS NULL', {
      id: userId,
    });
    await t.exec(
      `INSERT INTO public.email_verifications (id_user, token_hash, expires_at)
       VALUES (:id, :hash, NOW() + make_interval(mins => :ttl))`,
      { id: userId, hash: tokenHash, ttl: ttlMinutes },
    );
  });
}

/**
 * Use a link: marks it used and the account verified in one transaction.
 * Returns the user id, or null when the link is wrong, used or expired.
 */
export async function consumeVerificationToken(tokenHash: string): Promise<number | null> {
  return db.tx(async (t) => {
    const userId = await t.val<number>(
      `UPDATE public.email_verifications
       SET used_at = NOW()
       WHERE token_hash = :hash AND used_at IS NULL AND expires_at > NOW()
       RETURNING id_user`,
      { hash: tokenHash },
    );
    if (userId === null) return null;
    await t.exec('UPDATE public."User" SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id_user = :id', {
      id: Number(userId),
    });
    return Number(userId);
  });
}
