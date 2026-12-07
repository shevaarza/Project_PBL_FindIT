import crypto from 'node:crypto';
import { currentUser } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { verifyCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import { keepInput, setFlash } from '@/lib/flash';
import { field, positiveInt, readForm, redirectTo } from '@/lib/http';
import { createNotification } from '@/lib/notifications';
import { fiStudentIsVerified } from '@/lib/verification';

const chars = (s: string) => [...s].length;

class ClaimError extends Error {}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || user.recovery) return redirectTo('/login');
  if (user.role !== 'student') return new Response('You do not have permission to access this page.', { status: 403 });
  if (!(await fiStudentIsVerified(user.id))) return redirectTo('/flash/verify-required');

  const url = new URL(req.url);
  const itemId = positiveInt(url.searchParams.get('id'));
  if (itemId === null) return new Response('Invalid item ID.', { status: 400 });
  const back = '/claim?id=' + itemId;

  const form = await readForm(req);
  const old = keepInput(form, ['lokasi_kehilangan', 'terakhir_di_lihat', 'ciri_khusus_claim'], 1200);
  const fail = async (error: string) => {
    await setFlash('claim_form', { error, old });
    return redirectTo(back);
  };

  let item: Record<string, any> | null;
  try {
    item = await db.one('SELECT nama_barang, id_user_pelapor FROM public.item WHERE kode_laporan = :id LIMIT 1', { id: itemId });
    if (item) item = Crypto.decryptRow(item);
  } catch (e) {
    console.error('[FindIT] Failed to load claim item: ' + (e as Error).message);
    return new Response('Unable to load this item right now. Please try again later.', { status: 500 });
  }
  if (!item) return new Response('The selected item could not be found.', { status: 404 });

  // A student must not claim an item that they reported themselves.
  if (user.id > 0 && Number(item.id_user_pelapor ?? 0) === user.id) {
    return fail('You cannot claim an item that you reported yourself.');
  }

  const v = (n: string) => field(form, n).trim();
  const lost = v('lokasi_kehilangan');
  const lastSeen = v('terakhir_di_lihat');
  const features = v('ciri_khusus_claim');

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    return fail('Your form session has expired. Please refresh the page and try again.');
  }
  if (lost === '' || lastSeen === '' || features === '') return fail('Please complete all fields before submitting your claim.');
  if (chars(lost) > 5000 || chars(lastSeen) > 5000 || chars(features) > 5000) {
    return fail('Each answer must be no longer than 5,000 characters.');
  }
  if (user.id < 1) return fail('Unable to identify your student account. Please sign in again.');

  try {
    const claimCode = await db.tx(async (t) => {
      // Lock the item row and check its current status.
      const locked = await t.one('SELECT status_barang, id_user_pelapor FROM public.item WHERE kode_laporan = :item_id FOR UPDATE', {
        item_id: itemId,
      });
      if (!locked || locked.status_barang !== 'Found') throw new ClaimError('This item is no longer available for claims.');
      if (Number(locked.id_user_pelapor) === user.id) throw new ClaimError('You cannot claim an item that you reported yourself.');

      // Once a claim is approved, nobody else can claim the item.
      const approved = await t.val(
        "SELECT 1 FROM public.claim WHERE id_item = :item_id AND status_klaim = 'Approved' LIMIT 1",
        { item_id: itemId },
      );
      if (approved) throw new ClaimError('This item is no longer available for claims.');

      // One claim per student per item: a rejected student cannot try again.
      const previous = await t.one(
        'SELECT status_klaim FROM public.claim WHERE id_item = :item_id AND id_user_pengaju = :user_id LIMIT 1',
        { item_id: itemId, user_id: user.id },
      );
      if (previous) {
        throw new ClaimError(
          previous.status_klaim === 'Rejected'
            ? 'Your previous claim for this item was rejected, so you cannot claim it again.'
            : 'You have already submitted a claim for this item.',
        );
      }

      const d = new Date();
      const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const code = 'CLM-' + ymd + '-' + crypto.randomBytes(4).toString('hex').toUpperCase();

      const newClaimId = Number(
        await t.val(
          `INSERT INTO public.claim (kode_klaim, id_item, id_user_pengaju, lokasi_kehilangan, terakhir_di_lihat, ciri_khusus_claim, status_klaim)
           VALUES (:claim_code, :item_id, :user_id, :lost_location, :last_seen, :distinctive_features, :claim_status)
           RETURNING id_claim`,
          {
            claim_code: code,
            item_id: itemId,
            user_id: user.id,
            lost_location: Crypto.protect('lokasi_kehilangan', lost),
            last_seen: Crypto.protect('terakhir_di_lihat', lastSeen),
            distinctive_features: Crypto.protect('ciri_khusus_claim', features),
            claim_status: 'Pending Verification',
          },
        ),
      );

      // The claim now waits for an admin: tell the student it is under review.
      await createNotification(
        {
          user_id: user.id,
          claim_id: newClaimId,
          item_id: itemId,
          type: 'claim_review',
          title: 'Claim under review',
          message:
            'Your claim for "' + String(item!.nama_barang ?? 'this item') +
            '" is being reviewed by an administrator. We will notify you when a decision is made.',
          link: '/my-claims#claim-' + newClaimId,
          dedupe_key: 'claim:' + newClaimId + ':review',
        },
        t,
      );
      return code;
    });

    await setFlash('claim_success_message', 'Your claim has been submitted successfully. Reference: ' + claimCode);
    return redirectTo(back);
  } catch (e) {
    if (e instanceof ClaimError) return fail(e.message);
    console.error('[FindIT] Failed to submit claim: ' + (e as Error).message);
    return fail('We could not submit your claim right now. Please try again.');
  }
}
