import { currentUser } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { verifyCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import { keepInput, setFlash } from '@/lib/flash';
import { field, positiveInt, readForm, redirectTo } from '@/lib/http';
import { PHOTO_MAX_BYTES, sniffImageType } from '@/lib/item-photo';

const chars = (s: string) => [...s].length;

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return redirectTo('/login');
  if (user.role !== 'admin') return new Response('You do not have permission to access this page.', { status: 403 });

  const form = await readForm(req);
  const itemId = positiveInt(new URL(req.url).searchParams.get('id'));
  if (!itemId) return redirectTo('/admin/items');

  const names = ['nama_barang', 'id_kategori', 'detail_lokasi', 'tanggal_ditemukan', 'ciri_umum', 'ciri_khusus'];
  const old = keepInput(form, names, 5200);
  const fail = async (error: string) => {
    await setFlash('edit_item_form', { id: itemId, error, old });
    return redirectTo('/admin/edit-item?id=' + itemId);
  };

  try {
    const exists = await db.one('SELECT kode_laporan FROM public.item WHERE kode_laporan = :id LIMIT 1', { id: itemId });
    if (!exists) return new Response('The requested item report was not found.', { status: 404 });

    if (!(await verifyCsrfToken(field(form, 'csrf_token')))) return fail('Your form session has expired. Please refresh the page and try again.');

    const v = (n: string) => field(form, n).trim();
    const name = v('nama_barang');
    const categoryId = /^[+-]?\d+$/.test(v('id_kategori')) ? parseInt(v('id_kategori'), 10) : 0;
    const location = v('detail_lokasi');
    const dateFound = v('tanggal_ditemukan');
    const general = v('ciri_umum');
    const distinctive = v('ciri_khusus');

    // Validate an optional replacement photo.
    let photoData: Buffer | null = null;
    let uploadError = '';
    const up = form.get('photo');
    if (up instanceof File && !(up.size === 0 && (up.name ?? '') === '')) {
      if (up.size > PHOTO_MAX_BYTES) uploadError = 'The photo must not exceed 5 MB.';
      else {
        const buf = Buffer.from(await up.arrayBuffer());
        if (!sniffImageType(buf)) uploadError = 'Only JPG, PNG, and WEBP photos are allowed.';
        else photoData = buf;
      }
    }

    const m = dateFound.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const validDate = !!m && (() => {
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
    })();

    if (uploadError !== '') return fail(uploadError);
    if (name === '' || chars(name) > 100) return fail('The item name is required and must not exceed 100 characters.');
    if (!categoryId || categoryId < 1) return fail('Please select a valid category.');
    if (location === '') return fail('Please enter the item location.');
    if (dateFound === '') return fail('Please enter the date the item was found.');
    if (!validDate) return fail('Please enter a valid date.');

    const cat = await db.one('SELECT id_category FROM public.category WHERE id_category = :category_id', { category_id: categoryId });
    if (!cat) return fail('The selected category does not exist.');

    await db.exec(
      `UPDATE public.item
       SET nama_barang = :name, id_kategori = :category_id, detail_lokasi = :location, tanggal_ditemukan = :date_found,
           ciri_umum = :general_features, ciri_khusus = :distinctive_features,
           photo_url = COALESCE(:photo_data, photo_url)
       WHERE kode_laporan = :item_id`,
      {
        name: Crypto.protect('nama_barang', name),
        category_id: categoryId,
        location: Crypto.protect('detail_lokasi', location),
        date_found: dateFound,
        general_features: general !== '' ? Crypto.protect('ciri_umum', general) : null,
        distinctive_features: distinctive !== '' ? Crypto.protect('ciri_khusus', distinctive) : null,
        item_id: itemId,
        photo_data: photoData,
      },
    );
  } catch (e) {
    console.error('Edit Item error: ' + (e as Error).message);
    return fail('Unable to process this item report. Please try again later.');
  }

  return redirectTo('/admin/items?updated=1');
}
