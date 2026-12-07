import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Alert, Footer, PublicNav } from '@/components/ui';
import { currentUser } from '@/lib/auth';
import { generateCsrfToken } from '@/lib/csrf';
import { databaseIsUp } from '@/lib/db';
import { takeFlash } from '@/lib/flash';

export const metadata: Metadata = { title: 'Administrator recovery | FindIT' };

// Emergency administrator sign-in. Works without the database, and only while the
// database cannot be reached. Normal students and admins use /login.
export default async function RecoveryLoginPage() {
  // Database is fine: there is nothing to recover, use the normal sign-in page.
  if (await databaseIsUp()) redirect('/login');

  // Already signed in as the emergency admin: go straight to Backup Management.
  const user = await currentUser();
  if (user?.recovery) redirect('/admin/backups#restore');

  const flash = await takeFlash<{ error?: string; email?: string }>('recovery_form');
  const errorMessage = flash?.error ?? '';
  const email = flash?.email ?? '';
  const csrfToken = await generateCsrfToken();

  return (
    <>
      <PublicNav user={null} active="" />
      <main className="fi-auth" id="main">
        <div className="fi-auth-card">
          <div className="fi-auth-head">
            <a href="/login" className="fi-brand">
              FindIT<span>.</span>
            </a>
            <p>Administrator recovery. The database is not available, so only the emergency administrator can sign in to restore it.</p>
          </div>

          {errorMessage !== '' && <Alert type="danger" message={errorMessage} />}

          <form method="POST" action="/api/recovery-login" className="needs-validation" noValidate>
            <input type="hidden" name="csrf_token" value={csrfToken} />

            <div className="mb-3">
              <label htmlFor="email" className="form-label">
                Emergency admin email
              </label>
              <input
                type="email"
                className="form-control"
                id="email"
                name="email"
                maxLength={100}
                defaultValue={email}
                autoComplete="username"
                required
              />
              <div className="invalid-feedback">Please enter the emergency admin email.</div>
            </div>

            <div className="mb-4">
              <label htmlFor="password" className="form-label">
                Password
              </label>
              <input type="password" className="form-control" id="password" name="password" autoComplete="current-password" required />
              <div className="invalid-feedback">Please enter your password.</div>
            </div>

            <button type="submit" className="btn btn-primary w-100" data-loading-text="Signing in...">
              Sign in
            </button>
          </form>

          <p className="fi-auth-foot">
            <a href="/" className="small">
              &larr; Back to homepage
            </a>
          </p>
        </div>
      </main>
      <Footer />
    </>
  );
}
