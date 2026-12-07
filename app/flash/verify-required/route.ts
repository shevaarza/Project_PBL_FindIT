import { setFlash } from '@/lib/flash';
import { redirectTo } from '@/lib/http';

// Where requireVerifiedStudent() (lib/verification.ts) sends an unverified student: leave the
// one-time "please verify" message, then open the profile page at the verification section.
export async function GET() {
  await setFlash('profile_flash', {
    section: 'verify',
    type: 'warning',
    message: 'Please verify your campus email first. After that you can report found items and claim items.',
  });
  return redirectTo('/profile#verify');
}
