import { db, Db, Row } from '../db';

// Port of app/models/Admin.php. Admin accounts are stored separately from student accounts.

export async function findAdminByEmail(email: string, d: Db = db): Promise<Row | null> {
  return d.one(
    `SELECT id_admin, email_admin, nama_admin, password_admin, level_access
     FROM public.admin
     WHERE LOWER(email_admin) = LOWER(:email)
     LIMIT 1`,
    { email: email.trim() },
  );
}

/** For a trusted setup process that creates an admin account. Returns the new admin id. */
export async function createAdmin(
  email: string,
  name: string,
  passwordHash: string,
  accessLevel: string,
  d: Db = db,
): Promise<number> {
  const id = await d.val<number>(
    `INSERT INTO public.admin (email_admin, nama_admin, password_admin, level_access)
     VALUES (:email, :name, :password, :access_level)
     RETURNING id_admin`,
    { email: email.trim(), name: name.trim(), password: passwordHash, access_level: accessLevel.trim() },
  );
  return Number(id);
}
