import crypto from 'node:crypto';
import { currentUser } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { verifyCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import { clip, setFlash } from '@/lib/flash';
import { field, positiveInt, readForm, redirectTo } from '@/lib/http';
import { createNotification } from '@/lib/notifications';

/** PHP RuntimeException: its message is safe to show to the admin. */
class RuntimeError extends Error {}

const chars = (s: string) => [...s].length;
/** mb_strimwidth($s, 0, 300, '...') for plain text. */
const strimwidth = (s: string, width: number, trim: string) => {
  const a = [...s];
  return a.length <= width ? s : a.slice(0, width - [...trim].length).join('') + trim;
};

export async function POST(req: Request) {
  const admin = await currentUser();
  if (!admin) return redirectTo('/login');
  if (admin.role !== 'admin') return new Response('You do not have permission to access this page.', { status: 403 });

  const claimId = positiveInt(new URL(req.url).searchParams.get('id'));
  if (!claimId) return new Response('Invalid claim ID.', { status: 400 });

  const form = await readForm(req);
  const decision = field(form, 'decision');
  const adminNote = field(form, 'catatan_admin').trim();
  const pickupLocation = field(form, 'lokasi_pengambilan').trim();

  const fail = async (error: string) => {
    await setFlash('claim_decision', { id: claimId, error, note: clip(field(form, 'catatan_admin'), 5200), location: clip(field(form, 'lokasi_pengambilan'), 300) });
    return redirectTo('/admin/claim-detail?id=' + claimId);
  };

  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) return fail('Your form session has expired. Refresh the page and try again.');
  if (!['approve', 'reject'].includes(decision)) return fail('Invalid decision. Please choose approve or reject.');
  if (adminNote === '') return fail('Please enter an admin note explaining your decision.');
  if (chars(adminNote) > 5000) return fail('The admin note must not exceed 5,000 characters.');
  if (decision === 'approve' && (pickupLocation === '' || chars(pickupLocation) > 100)) return fail('Enter a pickup location of no more than 100 characters.');

  const adminId = Number(admin.id ?? 0);
  if (adminId < 1) return fail('Your admin session is invalid. Please sign in again.');

  try {
    // Use one transaction so related claim and item updates stay consistent.
    await db.tx(async (t) => {
      // Lock the selected claim to prevent simultaneous decisions.
      const lockedClaim = await t.one(
        `SELECT id_claim, id_item, id_user_pengaju, status_klaim FROM public.claim WHERE id_claim = :claim_id FOR UPDATE`,
        { claim_id: claimId },
      );
      if (!lockedClaim) throw new RuntimeError('Claim request not found.');

      // Only pending claims can receive an admin decision.
      if (lockedClaim.status_klaim !== 'Pending Verification') {
        throw new RuntimeError('This claim has already been reviewed and cannot be changed again.');
      }

      const itemId = Number(lockedClaim.id_item ?? 0);
      let lockedItem: Record<string, any> | null = null;

      if (decision === 'approve') {
        if (itemId < 1) throw new RuntimeError('This claim is not linked to an available item.');

        // Lock the item so another transaction cannot change its status concurrently.
        lockedItem = await t.one(`SELECT status_barang, id_user_pelapor FROM public.item WHERE kode_laporan = :item_id FOR UPDATE`, { item_id: itemId });

        // Safety net: never approve a claim made by the item's own reporter.
        if (lockedItem && Number(lockedItem.id_user_pelapor) === Number(lockedClaim.id_user_pengaju)) {
          throw new RuntimeError('This claim cannot be approved because the claimant reported this item. Please reject it.');
        }
        // An item can only be claimed while it is marked as found.
        if (!lockedItem || lockedItem.status_barang !== 'Found') throw new RuntimeError('This item is no longer available for approval.');
      }

      const approve = decision === 'approve';
      const newStatus = approve ? 'Approved' : 'Rejected';
      const pickupCode = approve ? 'PICK-' + crypto.randomBytes(4).toString('hex').toUpperCase() : null;
      const savedPickupLocation = approve ? pickupLocation : null;

      // Save the admin decision only if the claim is still pending.
      const updated = await t.exec(
        `UPDATE public.claim
         SET status_klaim = :status, catatan_admin = :admin_note, id_admin_verifikator = :admin_id,
             kode_pengambilan = :pickup_code, lokasi_pengambilan = :pickup_location, updated_at = CURRENT_TIMESTAMP
         WHERE id_claim = :claim_id AND status_klaim = :pending_status`,
        {
          status: newStatus,
          admin_note: Crypto.protect('catatan_admin', adminNote),
          admin_id: adminId,
          pickup_code: Crypto.protect('kode_pengambilan', pickupCode),
          pickup_location: Crypto.protect('lokasi_pengambilan', savedPickupLocation),
          claim_id: claimId,
          pending_status: 'Pending Verification',
        },
      );
      if (updated !== 1) throw new RuntimeError('The claim was not updated. Reload the page and try again.');

      // Tell the student about the decision (same transaction; dedupe key = one decision, one notification).
      const itemRow = itemId > 0 ? await t.one('SELECT nama_barang FROM public.item WHERE kode_laporan = :id', { id: itemId }) : null;
      const decrypted = itemRow ? Crypto.decryptRow(itemRow) : null;
      const rawName = String(decrypted?.nama_barang ?? '').trim();
      const itemName = rawName !== '' ? String(decrypted!.nama_barang) : 'your reported item';
      const claimantId = Number(lockedClaim.id_user_pengaju);

      if (approve) {
        let msg = 'Your claim for "' + itemName + '" has been approved. Open My Claims to see your pickup code and QR code.';
        if (savedPickupLocation) msg += ' Pickup location: ' + savedPickupLocation + '.';
        await createNotification(
          {
            user_id: claimantId, claim_id: claimId, item_id: itemId > 0 ? itemId : null, type: 'claim_approved', title: 'Claim approved',
            message: msg, link: '/my-claims#claim-' + claimId, dedupe_key: 'claim:' + claimId + ':approved',
          },
          t,
        );
      } else {
        await createNotification(
          {
            user_id: claimantId, claim_id: claimId, item_id: itemId > 0 ? itemId : null, type: 'claim_rejected', title: 'Claim rejected',
            message: 'Your claim for "' + itemName + '" could not be approved. Admin note: ' + strimwidth(adminNote, 300, '...'),
            link: '/my-claims#claim-' + claimId, dedupe_key: 'claim:' + claimId + ':rejected',
          },
          t,
        );
      }

      if (approve) {
        // Approval marks the item Claimed and deletes its photo at the same moment.
        const claimedRows = await t.exec(
          `UPDATE public.item SET status_barang = 'Claimed', photo_url = NULL WHERE kode_laporan = :item_id AND status_barang = 'Found'`,
          { item_id: itemId },
        );
        if (claimedRows !== 1) throw new RuntimeError('This item is no longer available for approval.');

        // Reject other pending claims because this item has already been claimed.
        const rejected = await t.all(
          `UPDATE public.claim
           SET status_klaim = :rejected_status, catatan_admin = :admin_note, id_admin_verifikator = :admin_id,
               kode_pengambilan = NULL, lokasi_pengambilan = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE id_item = :item_id AND id_claim <> :approved_claim_id AND status_klaim = :pending_status
           RETURNING id_claim, id_user_pengaju`,
          {
            rejected_status: 'Rejected',
            admin_note: Crypto.protect('catatan_admin', 'This item has already been claimed by another student.'),
            admin_id: adminId,
            item_id: itemId,
            approved_claim_id: claimId,
            pending_status: 'Pending Verification',
          },
        );

        for (const r of rejected) {
          await createNotification(
            {
              user_id: Number(r.id_user_pengaju), claim_id: Number(r.id_claim), item_id: itemId, type: 'claim_rejected', title: 'Claim rejected',
              message: 'Your claim for "' + itemName + '" could not be approved because this item has already been returned to another student.',
              link: '/my-claims#claim-' + Number(r.id_claim), dedupe_key: 'claim:' + Number(r.id_claim) + ':rejected',
            },
            t,
          );
        }

        // Let the student who found and reported the item know it reached its owner.
        const reporterId = Number(lockedItem?.id_user_pelapor ?? 0);
        if (reporterId > 0 && reporterId !== claimantId) {
          await createNotification(
            {
              user_id: reporterId, claim_id: null, item_id: itemId, type: 'item_claimed', title: 'Your found item was returned',
              message: 'The item you reported, "' + itemName + '", has been claimed by its owner. Thank you for helping a fellow student.',
              link: '/item-detail?id=' + itemId, dedupe_key: 'item:' + itemId + ':returned',
            },
            t,
          );
        }
      }
    });
  } catch (e) {
    console.error('[FindIT] Claim decision failed: ' + (e as Error).message);
    return fail(e instanceof RuntimeError ? e.message : 'Unable to save the decision. Please try again.');
  }

  // Redirect to prevent the form from being submitted again on refresh.
  return redirectTo('/admin/claim-detail?id=' + claimId + '&updated=1');
}
