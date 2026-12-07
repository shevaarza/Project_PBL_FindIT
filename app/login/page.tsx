import type { Metadata } from 'next';
import { Alert, Footer, PublicNav } from '@/components/ui';
import { redirectLoggedInUser } from '@/lib/auth';
import { generateCsrfToken } from '@/lib/csrf';
import { takeFlash } from '@/lib/flash';

export const metadata: Metadata = { title: 'Sign in | FindIT' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // if someone is already logged in, send them to the right page.
  await redirectLoggedInUser();

  const sp = await searchParams;
  const flash = await takeFlash<{ error?: string; email?: string }>('login_form');
  const errorMessage = flash?.error ?? '';
  const email = flash?.email ?? '';
  // Shown after a successful database restore (see /admin/backups).
  const restoredNotice = sp.restored === '1';
  const csrfToken = await generateCsrfToken();

  return (
    <>
      <PublicNav user={null} active="login" />
      <main className="fi-auth" id="main">
        <div className="fi-auth-card">
          <div className="fi-auth-head">
            <a href="/" className="fi-brand">
              FindIT<span>.</span>
            </a>
            <p>Welcome back! Sign in to your account.</p>
          </div>

          {restoredNotice && errorMessage === '' && <Alert type="success" message="The database was restored. Please sign in again." />}
          {errorMessage !== '' && <Alert type="danger" message={errorMessage} />}

          <form method="POST" action="/api/login" className="needs-validation" noValidate>
            <input type="hidden" name="csrf_token" value={csrfToken} />

            <div className="mb-3">
              <label htmlFor="email" className="form-label">
                Campus email
              </label>
              <input
                type="email"
                className="form-control"
                id="email"
                name="email"
                maxLength={100}
                defaultValue={email}
                placeholder="NIM@student.polinema.ac.id"
                autoComplete="username"
                required
              />
              <div className="form-text">Sign in with your Polinema student email.</div>
              <div className="invalid-feedback">Please enter a valid email address.</div>
            </div>

            <div className="mb-4">
              <div className="d-flex justify-content-between align-items-center">
                <label htmlFor="password" className="form-label mb-1">
                  Password
                </label>
                <a href="/forgot-password" className="small">
                  Forgot password?
                </a>
              </div>
              <div className="input-group has-validation">
                <input
                  type="password"
                  className="form-control"
                  id="password"
                  name="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  required
                />
                <button type="button" className="btn fi-pass-toggle" data-toggle-password="#password" aria-label="Show or hide password">
                  Show
                </button>
                <div className="invalid-feedback">Please enter your password.</div>
              </div>
            </div>

            <button type="submit" className="btn btn-primary w-100" data-loading-text="Signing in...">
              Sign in
            </button>
          </form>

          <p className="fi-auth-foot small text-muted">
            Use your FindIT password here, not your campus email password. FindIT never asks for that password. <a href="/about">About FindIT</a>
          </p>

          <p className="fi-auth-foot">
            Don&apos;t have an account? <a href="/register">Create one</a>
          </p>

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
