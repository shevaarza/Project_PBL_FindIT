import crypto from 'node:crypto';
import { db } from '@/lib/db';
import { currentUser } from '@/lib/auth';
import { positiveInt } from '@/lib/http';
import { sniffImageType } from '@/lib/item-photo';

/**
 * GET /item-photo/<kode_laporan>: the stored photo of an item.
 * Public while the item is "Found"; otherwise only a signed-in admin can see it.
 */
function notFound(): Response {
  return new Response('Not found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const id = positiveInt((await params).id);
  if (id === null) return notFound();

  let row: { photo_url: Buffer | null; status_barang: string } | null;
  try {
    row = (await db.one('SELECT photo_url, status_barang FROM public.item WHERE kode_laporan = :id', { id })) as typeof row;
  } catch (e) {
    console.error('[FindIT] Failed to load item photo: ' + (e as Error).message);
    return notFound();
  }
  if (!row || !row.photo_url || row.photo_url.length === 0) return notFound();

  if (row.status_barang !== 'Found') {
    const user = await currentUser();
    if (!user || user.role !== 'admin') return notFound();
  }

  const bytes = Buffer.from(row.photo_url);
  const type = sniffImageType(bytes);
  if (!type) return notFound();

  const etag = '"' + crypto.createHash('md5').update(bytes).digest('hex') + '"';
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Cache-Control': 'private, no-cache',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  };

  const inm = req.headers.get('if-none-match');
  if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) {
    return new Response(null, { status: 304, headers });
  }

  headers['Content-Length'] = String(bytes.length);
  return new Response(new Uint8Array(bytes), { status: 200, headers });
}
