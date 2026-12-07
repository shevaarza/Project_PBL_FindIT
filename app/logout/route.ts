import { databaseIsUp } from '@/lib/db';
import { redirectTo } from '@/lib/http';
import { clearSession } from '@/lib/session';

export async function GET() {
  // We clear the session so the next person using this browser isn't logged in.
  const dbUp = await databaseIsUp();
  await clearSession();
  // While the database is down the person returns to the emergency sign-in.
  return redirectTo(dbUp ? '/login' : '/recovery-login');
}
