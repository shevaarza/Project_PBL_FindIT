import { NextRequest, NextResponse } from 'next/server';

export function middleware(req: NextRequest) {
  const headers = new Headers(req.headers);
  const secure = req.nextUrl.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';

  headers.set('x-pathname', req.nextUrl.pathname);
  headers.delete('x-fi-csrf');
  headers.delete('x-fi-flash');

  let newCsrf = '';
  if (!req.cookies.get('fi_csrf')?.value) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    newCsrf = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    headers.set('x-fi-csrf', newCsrf);
  }

  // Only a real page view (GET, HTML) consumes the flash; images, APIs and form posts do not.
  const flash = req.cookies.get('fi_flash')?.value;
  const wantsHtml = (req.headers.get('accept') ?? '').includes('text/html');
  const consumeFlash = !!flash && req.method === 'GET' && wantsHtml;
  if (consumeFlash) headers.set('x-fi-flash', flash!);

  const res = NextResponse.next({ request: { headers } });

  if (newCsrf) {
    res.cookies.set('fi_csrf', newCsrf, { httpOnly: true, sameSite: 'lax', secure, path: '/' });
  }
  if (consumeFlash) res.cookies.delete('fi_flash');

  return res;
}

export const config = {
  matcher: ['/((?!_next/|assets/|favicon).*)'],
};