import { currentUser } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { verifyCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import { keepInput, setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';
import { processItemPhotoUpload } from '@/lib/item-photo';
import { fiStudentIsVerified } from '@/lib/verification';

const FIELDS = ['nama_barang', 'id_kategori', 'detail_lokasi', 'tanggal_ditemukan', 'ciri_umum', 'ciri_khusus'];
const chars = (s: string) => [...s].length; // mb_strlen

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.recovery) return redirectTo('/login');
  if (user.role !== 'student') return new Response('You do not have permission to access this page.', { status: 403 });
  if (!(await fiStudentIsVerified(user.id))) return redirectTo('/flash/verify-required');

  const form = await readForm(req);
  const old = keepInput(form, FIELDS, 700);
  const fail = async (error: string) => {
    await setFlash('report_item', { error, old });
    return redirectTo('/report-item');
  };

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    return fail('Your form session has expired. Please refresh the page and try again.');
  }

  const v = (n: string) => field(form, n).trim();
  const name = v('nama_barang');
  const categoryId = /^[0-9]+$/.test(v('id_kategori')) ? parseInt(v('id_kategori'), 10) : 0;
  const location = v('detail_lokasi');
  const dateFound = v('tanggal_ditemukan');
  const general = v('ciri_umum');
  const distinctive = v('ciri_khusus');

  if (user.id < 1) return fail('Unable to identify your student account. Please sign in again.');
  if (name === '' || chars(name) > 100) return fail('The item name is required and must not exceed 100 characters.');
  if (!categoryId || categoryId < 1) return fail('Please select a valid category.');
  if (location === '') return fail('Please enter the location where the item was found.');
  if (chars(location) > 5000) return fail('The location must not exceed 5,000 characters.');
  if (dateFound === '') return fail('Please enter the date the item was found.');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateFound);
  const valid = m && (() => {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  })();
  if (!valid) return fail('Please enter a valid date.');
  if (dateFound > today()) return fail('The date found cannot be in the future.');
  if (chars(general) > 5000 || chars(distinctive) > 5000) return fail('Each description must not exceed 5,000 characters.');
  if (distinctive === '') return fail('Please enter the distinctive features. This information will be kept private.');

  let photo: Buffer | null = null;
  try {
    const file = form.get('item_photo');
    photo = await processItemPhotoUpload(file instanceof File ? file : null);
  } catch (e) {
    return fail((e as Error).message);
  }

  try {
    // Make sure the selected category exists.
    const cat = await db.one('SELECT id_category FROM public.category WHERE id_category = :category_id', { category_id: categoryId });
    if (!cat) return fail('The selected category does not exist.');

    await db.exec(
      `INSERT INTO public.item (id_user_pelapor, id_kategori, nama_barang, detail_lokasi, tanggal_ditemukan,
                                ciri_umum, ciri_khusus, photo_url, status_barang)
       VALUES (:reporter_id, :category_id, :name, :location, :date_found, :general_features, :distinctive_features, :photo_url, :status)`,
      {
        reporter_id: user.id,
        category_id: categoryId,
        name: Crypto.protect('nama_barang', name),
        location: Crypto.protect('detail_lokasi', location),
        date_found: dateFound,
        general_features: general !== '' ? Crypto.protect('ciri_umum', general) : null,
        distinctive_features: Crypto.protect('ciri_khusus', distinctive),
        photo_url: photo,
        status: 'Found',
      },
    );
  } catch (e) {
    console.error('Student Report Item error: ' + (e as Error).message);
    return fail('Unable to submit your item report. Please try again later.');
  }

  // Redirect after saving to avoid duplicate submissions.
  await setFlash('home_flash', 'Your found item report has been submitted successfully.');
  return redirectTo('/');
}
