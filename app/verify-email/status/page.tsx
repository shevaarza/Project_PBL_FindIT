import type { Metadata } from 'next';
import { Alert, Footer, PublicNav } from '@/components/ui';

export const metadata: Metadata = { title: 'Verify email | FindIT' };

export default async function VerifyEmailStatusPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const raw = Array.isArray(sp.state) ? sp.state[0] : sp.state;
  const state = raw === 'ok' || raw === 'error' ? raw : 'invalid';

  return (
    <>
      <PublicNav user={null} active="" />
      <main className="fi-auth" id="main">
        <div className="fi-auth-card">
          <div className="fi-auth-head">
            <a href="/" className="fi-brand">
              FindIT<span>.</span>
            </a>
            {state === 'ok' ? <p>Your campus email is verified.</p> : <p>Email verification</p>}
          </div>

          {state === 'ok' ? (
            <>
              <Alert type="success" message="Thank you! Your account is verified. Sign in to report found items and claim items." />
              <a href="/login" className="btn btn-primary w-100">
                Sign in
              </a>
            </>
          ) : state === 'error' ? (
            <Alert type="danger" message="We could not verify your email right now. Please try again in a moment." />
          ) : (
            <>
              <Alert type="danger" message="This verification link is not valid. It may have expired or already been used." />
              <p className="small text-muted">Sign in, open your profile, and press &quot;Send verification email&quot; to get a new link.</p>
              <a href="/login" className="btn btn-primary w-100">
                Go to sign in
              </a>
            </>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}
