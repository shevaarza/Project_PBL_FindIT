import { db, Db, Row } from '../db';

// Port of app/models/PasswordReset.php.

export async function createResetToken(userId: number, tokenHash: string, ttlMinutes = 30): Promise<void> {
  await db.tx(async (t) => {
    // Invalidate any previous unused reset tokens for this student.
    await t.exec('DELETE FROM public.password_resets WHERE id_user = :id_user AND used_at IS NULL', { id_user: userId });
    await t.exec(
      `INSERT INTO public.password_resets (id_user, token_hash, expires_at)
       VALUES (:id_user, :token_hash, NOW() + make_interval(mins => :ttl))`,
      { id_user: userId, token_hash: tokenHash, ttl: ttlMinutes },
    );
  });
}

export async function findValidByTokenHash(tokenHash: string, d: Db = db): Promise<Row | null> {
  return d.one(
    `SELECT id_reset, id_user
     FROM public.password_resets
     WHERE token_hash = :token_hash AND used_at IS NULL AND expires_at > NOW()
     LIMIT 1`,
    { token_hash: tokenHash },
  );
}

export async function markResetUsed(resetId: number, d: Db = db): Promise<boolean> {
  const n = await d.exec(
    `UPDATE public.password_resets SET used_at = NOW()
     WHERE id_reset = :id_reset AND used_at IS NULL AND expires_at > NOW()`,
    { id_reset: resetId },
  );
  return n === 1;
}
