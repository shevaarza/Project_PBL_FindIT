import type { Metadata } from 'next';
import { CaptchaRefresh } from '@/components/auth-widgets';
import { Alert, Footer, PublicNav } from '@/components/ui';
import { redirectLoggedInUser } from '@/lib/auth';
import { generateCsrfToken } from '@/lib/csrf';
import { takeFlash } from '@/lib/flash';

export const metadata: Metadata = { title: 'Forgot password | FindIT' };

export default async function ForgotPasswordPage() {
  await redirectLoggedInUser();

  const flash = await takeFlash<{ error?: string; success?: string; email?: string }>('forgot_form');
  const errorMessage = flash?.error ?? '';
  const successMessage = flash?.success ?? '';
  const email = flash?.email ?? '';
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
            <p>Enter your Polinema student email and we&apos;ll send you a reset link.</p>
          </div>

          {errorMessage !== '' && <Alert type="danger" message={errorMessage} />}
          {successMessage !== '' && <Alert type="success" message={successMessage} />}

          <form method="POST" action="/api/forgot-password" className="needs-validation" noValidate>
            <input type="hidden" name="csrf_token" value={csrfToken} />

            <div className="mb-4">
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
                autoComplete="email"
                required
              />
              <div className="form-text">Only Polinema student emails (@student.polinema.ac.id) are supported.</div>
              <div className="invalid-feedback">Please enter your Polinema student email.</div>
            </div>

            <div className="mt-3">
              <label htmlFor="captcha" className="form-label">
                Verify that you are not a bot
              </label>

              <div className="d-flex align-items-center gap-2 mb-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  id="captcha-image"
                  src="/captcha"
                  alt="Captcha code"
                  width={200}
                  height={60}
                  style={{ border: '1px solid #ddd', borderRadius: 8 }}
                />
                <CaptchaRefresh />
              </div>

              <input
                type="text"
                className="form-control"
                id="captcha"
                name="captcha"
                maxLength={5}
                autoComplete="off"
                placeholder="Type the characters above"
                required
              />
            </div>

            <button type="submit" className="btn btn-primary w-100 mt-3" data-loading-text="Sending reset link...">
              Send reset link
            </button>
          </form>

          <p className="fi-auth-foot">
            Remembered your password? <a href="/login">Sign in</a>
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
