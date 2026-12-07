import { db, Db, pgCode, Row } from '../db';
import { Crypto } from '../crypto';
import { normalizeCampusEmail } from '../campus-email';

// Port of app/models/User.php. Every function takes an optional last argument `d`
// so it can run inside a transaction (db.tx).

/** Find a student by campus email (through the blind index). Personal columns come back decrypted. */
export async function findUserByEmail(email: string, d: Db = db): Promise<Row | null> {
  const user = await d.one(
    `SELECT id_user, email_kampus, name_user, password_user, role_user
     FROM public."User"
     WHERE email_bidx = :bidx
     LIMIT 1`,
    { bidx: Crypto.blindIndex(normalizeCampusEmail(email)) },
  );
  return user ? Crypto.decryptRow(user) : null;
}

export async function createUser(
  email: string,
  name: string,
  passwordHash: string,
  phone: string,
  studentId: string,
  d: Db = db,
): Promise<number> {
  email = normalizeCampusEmail(email);
  studentId = studentId.trim();

  // Personal data is encrypted before it reaches the database.
  const id = await d.val<number>(
    `INSERT INTO public."User" (email_kampus, email_bidx, name_user, password_user, no_telp, role_user, id_nim, nim_bidx)
     VALUES (:email, :email_bidx, :name, :password, :phone, :role, :student_id, :nim_bidx)
     RETURNING id_user`,
    {
      email: Crypto.protect('email_kampus', email),
      email_bidx: Crypto.blindIndex(email),
      name: Crypto.protect('name_user', name.trim()),
      password: passwordHash,
      phone: Crypto.protect('no_telp', phone.trim()),
      role: 'student',
      student_id: Crypto.protect('id_nim', studentId),
      nim_bidx: Crypto.blindIndex(studentId),
    },
  );
  return Number(id);
}

export async function emailExists(email: string, d: Db = db): Promise<boolean> {
  const v = await d.val('SELECT 1 FROM public."User" WHERE email_bidx = :bidx LIMIT 1', {
    bidx: Crypto.blindIndex(normalizeCampusEmail(email)),
  });
  return v !== null;
}

export async function studentIdExists(studentId: string, d: Db = db): Promise<boolean> {
  const v = await d.val('SELECT 1 FROM public."User" WHERE nim_bidx = :bidx LIMIT 1', {
    bidx: Crypto.blindIndex(studentId),
  });
  return v !== null;
}

export async function getPasswordHashById(userId: number, d: Db = db): Promise<string | null> {
  const v = await d.val<string>('SELECT password_user FROM public."User" WHERE id_user = :id_user LIMIT 1', {
    id_user: userId,
  });
  return v !== null ? String(v) : null;
}

export async function updatePassword(userId: number, passwordHash: string, d: Db = db): Promise<boolean> {
  const n = await d.exec('UPDATE public."User" SET password_user = :password WHERE id_user = :id_user', {
    password: passwordHash,
    id_user: userId,
  });
  return n === 1;
}

/** Used by the profile page. Personal columns are decrypted before they are returned. */
export async function findUserById(userId: number, d: Db = db): Promise<Row | null> {
  const user = await d.one(
    `SELECT id_user, email_kampus, name_user, id_nim, password_user, email_verified_at
     FROM public."User"
     WHERE id_user = :id_user AND role_user = 'student'
     LIMIT 1`,
    { id_user: userId },
  );
  return user ? Crypto.decryptRow(user) : null;
}

export async function profileStats(
  userId: number,
  d: Db = db,
): Promise<{ reports: number; claims: number; returned: number }> {
  // reports = items this student reported, claims = claims submitted,
  // returned = items this student reported that were handed back to their owner.
  const row =
    (await d.one(
      `SELECT
         (SELECT COUNT(*) FROM public.item WHERE id_user_pelapor = :u1) AS reports,
         (SELECT COUNT(*) FROM public.claim WHERE id_user_pengaju = :u2) AS claims,
         (SELECT COUNT(*) FROM public.item WHERE id_user_pelapor = :u3 AND status_barang = 'Claimed') AS returned`,
      { u1: userId, u2: userId, u3: userId },
    )) ?? {};
  return {
    reports: Number(row.reports ?? 0),
    claims: Number(row.claims ?? 0),
    returned: Number(row.returned ?? 0),
  };
}

async function ensureOnboardingColumn(d: Db): Promise<void> {
  await d.exec('ALTER TABLE public."User" ADD COLUMN IF NOT EXISTS onboarding_completed_at TIMESTAMPTZ NULL');
}

export async function hasCompletedOnboarding(userId: number, d: Db = db): Promise<boolean> {
  try {
    const v = await d.val(
      `SELECT onboarding_completed_at FROM public."User" WHERE id_user = :id_user AND role_user = 'student' LIMIT 1`,
      { id_user: userId },
    );
    return v !== null;
  } catch (e) {
    if (pgCode(e) === '42703') {
      await ensureOnboardingColumn(d);
      return false;
    }
    throw e;
  }
}

export async function markOnboardingCompleted(userId: number, d: Db = db): Promise<boolean> {
  try {
    const n = await d.exec(
      `UPDATE public."User" SET onboarding_completed_at = COALESCE(onboarding_completed_at, NOW())
       WHERE id_user = :id_user AND role_user = 'student'`,
      { id_user: userId },
    );
    return n === 1;
  } catch (e) {
    if (pgCode(e) === '42703') {
      await ensureOnboardingColumn(d);
      return markOnboardingCompleted(userId, d);
    }
    throw e;
  }
}
