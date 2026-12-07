import { currentUser } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { verifyCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import { keepInput, setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';

const chars = (s: string) => [...s].length;

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return redirectTo('/login');
  if (user.role !== 'admin') return new Response('You do not have permission to access this page.', { status: 403 });

  const form = await readForm(req);
  const names = ['nama_barang', 'id_kategori', 'id_user_pelapor', 'detail_lokasi', 'tanggal_ditemukan', 'ciri_umum', 'ciri_khusus'];
  const old = keepInput(form, names, 5200);
  const fail = async (error: string) => {
    await setFlash('add_item_form', { error, old });
    return redirectTo('/admin/add-item');
  };

  try {
    if (!(await verifyCsrfToken(field(form, 'csrf_token')))) return fail('Your form session has expired. Please refresh the page and try again.');

    const v = (n: string) => field(form, n).trim();
    const name = v('nama_barang');
    const categoryId = /^[+-]?\d+$/.test(v('id_kategori')) ? parseInt(v('id_kategori'), 10) : 0;
    const reporterId = /^[+-]?\d+$/.test(v('id_user_pelapor')) ? parseInt(v('id_user_pelapor'), 10) : 0;
    const location = v('detail_lokasi');
    const dateFound = v('tanggal_ditemukan');
    const general = v('ciri_umum');
    const distinctive = v('ciri_khusus');

    // Validate required fields and input lengths.
    if (name === '' || chars(name) > 100) return fail('The item name is required and must not exceed 100 characters.');
    if (!categoryId || categoryId < 1) return fail('Please select a valid category.');
    if (!reporterId || reporterId < 1) return fail('Please select a valid student reporter.');
    if (location === '') return fail('Please enter the location where the item was found.');
    if (chars(location) > 5000) return fail('The location must not exceed 5,000 characters.');
    if (dateFound === '') return fail('Please enter the date the item was found.');
    const m = dateFound.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const validDate = !!m && (() => {
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[1] >= 1;
    })();
    if (!validDate) return fail('Please enter a valid date.');
    if (chars(general) > 5000 || chars(distinctive) > 5000) return fail('Each item description must not exceed 5,000 characters.');

    // Make sure the selected category and reporter exist.
    const check = await db.one(
      `SELECT EXISTS (SELECT 1 FROM public.category WHERE id_category = :category_id) AS category_exists,
              EXISTS (SELECT 1 FROM public."User" WHERE id_user = :reporter_id AND role_user = 'student') AS reporter_exists`,
      { category_id: categoryId, reporter_id: reporterId },
    );
    if (!check || check.category_exists !== true) return fail('The selected category does not exist.');
    if (check.reporter_exists !== true) return fail('The selected student account does not exist.');

    // Create the report with the default found status.
    await db.val(
      `INSERT INTO public.item (id_user_pelapor, id_kategori, nama_barang, detail_lokasi, tanggal_ditemukan, ciri_umum, ciri_khusus, status_barang)
       VALUES (:reporter_id, :category_id, :name, :location, :date_found, :general_features, :distinctive_features, :status)
       RETURNING kode_laporan`,
      {
        reporter_id: reporterId,
        category_id: categoryId,
        // item text is stored encrypted.
        name: Crypto.protect('nama_barang', name),
        location: Crypto.protect('detail_lokasi', location),
        date_found: dateFound,
        general_features: general !== '' ? Crypto.protect('ciri_umum', general) : null,
        distinctive_features: distinctive !== '' ? Crypto.protect('ciri_khusus', distinctive) : null,
        status: 'Found',
      },
    );
  } catch (e) {
    // Keep technical database details in the server log.
    console.error('Add Item error: ' + (e as Error).message);
    return fail('Unable to create the item report. Please try again later.');
  }

  // Return to the inventory after creating the report.
  return redirectTo('/admin/items?created=1');
}
