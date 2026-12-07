import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import LegacyScripts from '@/components/LegacyScripts';
import { databaseIsUp } from '@/lib/db';
import { currentUser } from '@/lib/auth';

// Every page depends on the signed-in user and on live database data.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'FindIT - Lost and Found',
  icons: {
    icon: [
      { url: '/assets/images/favicon.ico?v=1', sizes: '48x48' },
      { url: '/assets/images/favicon.svg?v=1', type: 'image/svg+xml' },
    ],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#F6F3EC',
};

// Pages that keep working without the database (config.php: Backup Management, the emergency
// sign-in, sign-out; about.php and privacy.php never opened the database at all).
const WORKS_WITHOUT_DATABASE = ['/admin/backups', '/recovery-login', '/logout', '/about', '/privacy'];

export default async function RootLayout({ children }: { children: ReactNode }) {
  const path = (await headers()).get('x-pathname') ?? '';
  let content: ReactNode = children;

  if (!WORKS_WITHOUT_DATABASE.includes(path) && !(await databaseIsUp())) {
    // Signed-in admins are sent straight to Backup Management (it works without the database).
    const user = await currentUser();
    if (user?.role === 'admin') redirect('/admin/backups#restore');
    content = <MaintenancePage />;
  }

  return (
    <html lang="en">
      <head>
        <link rel="stylesheet" href="/assets/vendor/bootstrap/css/bootstrap.min.css" />
        <link rel="stylesheet" href="/assets/css/style.css" />
      </head>
      <body className="fi-body">
        <a className="fi-skip-link" href="#main">
          Skip to content
        </a>
        {content}
        <LegacyScripts />
      </body>
    </html>
  );
}

/** Shown instead of a crash when the database cannot be reached (app/helpers/maintenance.php). */
function MaintenancePage() {
  return (
    <main className="fi-main" id="main">
      <div className="fi-container" style={{ maxWidth: 640, paddingTop: '12vh' }}>
        <p className="fi-eyebrow">FindIT</p>
        <h1>We&apos;ll be right back.</h1>
        <p>The website is being maintained and its data is being recovered. Please try again in a few minutes.</p>
        <p className="small text-muted mb-2">
          For the administrator: sign in with the emergency account to open Backup Management and restore the database.
        </p>
        <p>
          <a className="btn btn-outline-secondary btn-sm" href="/recovery-login">
            Administrator recovery sign-in
          </a>
        </p>
        <p className="small text-muted mb-1">No emergency account yet? Run this on the server computer:</p>
        <p className="small">
          <code>npm run restore</code>
        </p>
      </div>
    </main>
  );
}
