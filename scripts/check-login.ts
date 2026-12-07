import bcrypt from 'bcryptjs';
import { findAdminByEmail } from '@/lib/models/admin';

(async () => {
  const a = await findAdminByEmail('findit@gmail.com');
  if (!a) {
    console.log('ADMIN TIDAK DITEMUKAN');
  } else {
    console.log({
      id: a.id_admin,
      email: a.email_admin,
      hash_awal: String(a.password_admin).slice(0, 7),
      password_cocok: await bcrypt.compare('Admin12345', String(a.password_admin)),
    });
  }
  process.exit(0);
})();