import { currentUser } from '@/lib/auth';
import { FiAvatar } from '@/lib/avatar';

// Sends the signed-in student's own profile photo. The photo is stored encrypted in the
// database, so it is decrypted here and never served as a normal file.
export async function GET() {
  const user = await currentUser();
  if (!user || user.role !== 'student') return new Response(null, { status: 403 });

  let photo = null;
  try {
    photo = await FiAvatar.photo(Number(user.id));
  } catch (e) {
    console.error('[FindIT] Failed to read the profile photo: ' + (e as Error).message);
  }
  if (photo === null) return new Response(null, { status: 404 });

  return new Response(new Uint8Array(photo.data), {
    status: 200,
    headers: {
      'Content-Type': photo.mime,
      'Content-Length': String(photo.data.length),
      'X-Content-Type-Options': 'nosniff',
      // the page adds ?v=<time>, so a new photo is fetched again
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
