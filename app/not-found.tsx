import { Footer } from '@/components/ui';

export default function NotFound() {
  return (
    <>
      <main className="fi-main" id="main">
        <div className="fi-container" style={{ maxWidth: 640, paddingTop: '12vh' }}>
          <p className="fi-eyebrow">FindIT</p>
          <h1>Page not found</h1>
          <p>The page you are looking for does not exist or has moved.</p>
          <p>
            <a className="btn btn-primary btn-sm" href="/">
              Back to homepage
            </a>
          </p>
        </div>
      </main>
      <Footer />
    </>
  );
}
