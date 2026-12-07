import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Alert, Badge, Footer, PageHeader, PublicNav } from '@/components/ui';
import { requireRole } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { generateCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import { takeFlash } from '@/lib/flash';
import { fiDate, fiOr } from '@/lib/format';
import { positiveInt } from '@/lib/http';
import { requireVerifiedStudent } from '@/lib/verification';

export const metadata: Metadata = { title: 'Claim item | FindIT' };

export default async function ClaimPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Only logged-in students can submit a claim, and they need a verified campus email.
  const user = await requireRole('student');
  await requireVerifiedStudent(user);

  const sp = await searchParams;
  const itemId = positiveInt(Array.isArray(sp.id) ? sp.id[0] : sp.id);
  if (itemId === null) return <p>Invalid item ID.</p>;

  let item: Record<string, any> | null = null;
  try {
    item = await db.one(
      `SELECT i.kode_laporan, i.nama_barang, i.detail_lokasi, i.tanggal_ditemukan, i.status_barang, i.id_user_pelapor, c.name_category
       FROM public.item AS i LEFT JOIN public.category AS c ON i.id_kategori = c.id_category
       WHERE i.kode_laporan = :item_id LIMIT 1`,
      { item_id: itemId },
    );
    if (item) item = Crypto.decryptRow(item);
  } catch (e) {
    console.error('[FindIT] Failed to load claim item: ' + (e as Error).message);
    return <p>Unable to load this item right now. Please try again later.</p>;
  }
  if (!item) notFound();

  const isOwnReport = user.id > 0 && Number(item.id_user_pelapor ?? 0) === user.id;

  const flash = await takeFlash<{ error?: string; old?: Record<string, string> }>('claim_form');
  const errorMessage = flash?.error ?? '';
  const successMessage = (await takeFlash<string>('claim_success_message')) ?? '';
  const formData = { lokasi_kehilangan: '', terakhir_di_lihat: '', ciri_khusus_claim: '', ...(flash?.old ?? {}) };

  // An item with an approved claim is waiting for pickup and is closed for new claims.
  let hasApprovedClaim = false;
  try {
    hasApprovedClaim = !!(await db.val("SELECT 1 FROM public.claim WHERE id_item = :item_id AND status_klaim = 'Approved' LIMIT 1", { item_id: itemId }));
  } catch (e) {
    console.error('[FindIT] Failed to check approved claim: ' + (e as Error).message);
  }

  // Has this student already claimed this item? (any status: one claim per item)
  let previousClaimStatus: string | null = null;
  if (user.id > 0 && !isOwnReport) {
    try {
      const row = await db.one('SELECT status_klaim FROM public.claim WHERE id_item = :item_id AND id_user_pengaju = :user_id LIMIT 1', {
        item_id: itemId,
        user_id: user.id,
      });
      previousClaimStatus = row ? String(row.status_klaim) : null;
    } catch (e) {
      console.error('[FindIT] Failed to check previous claim: ' + (e as Error).message);
    }
  }

  const csrfToken = await generateCsrfToken();
  const id = Number(item.kode_laporan);

  return (
    <>
      <PublicNav user={user} active="home" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <div className="fi-narrow">
            <a href={`/item-detail?id=${id}`} className="fi-back-link">
              &larr; Back to item
            </a>

            <PageHeader
              eyebrow="Campus lost & found / Claim"
              title={
                <>
                  Claim this
                  <br />
                  <span>item.</span>
                </>
              }
              lead="Tell us a few details that can help the admin verify that this item belongs to you."
            />

            <section className="fi-summary" aria-label="Item summary">
              <div>
                <p className="fi-panel-kicker mb-1">Item report #{id}</p>
                <h2 className="fi-summary-title">{item.nama_barang}</h2>
                <p className="fi-summary-meta">
                  {fiOr(item.name_category ?? '', 'Uncategorized')} &middot; {fiOr(item.detail_lokasi ?? '', 'Location not specified')} &middot;{' '}
                  {fiDate(item.tanggal_ditemukan ?? '')}
                </p>
              </div>
              <Badge status={item.status_barang} />
            </section>

            {errorMessage !== '' && <Alert type="danger" message={errorMessage} />}

            {successMessage !== '' ? (
              <>
                <Alert type="success" message={successMessage} />
                <div className="d-flex flex-wrap gap-2">
                  <a href="/my-claims" className="btn btn-primary">
                    View my claims
                  </a>
                  <a href="/" className="btn btn-outline-secondary">
                    Back to found items
                  </a>
                </div>
              </>
            ) : isOwnReport ? (
              <>
                <Alert
                  type="warning"
                  message="You reported this item as found, so you cannot claim it yourself. Only the real owner can submit a claim."
                />
                <a href="/" className="btn btn-outline-secondary">
                  Back to found items
                </a>
              </>
            ) : previousClaimStatus !== null ? (
              <>
                <Alert
                  type="warning"
                  message={
                    previousClaimStatus === 'Rejected'
                      ? 'Your claim for this item was rejected, so you cannot claim it again.'
                      : 'You have already submitted a claim for this item. You can follow its progress on My claims.'
                  }
                />
                <div className="d-flex flex-wrap gap-2">
                  <a href="/my-claims" className="btn btn-primary">
                    View my claims
                  </a>
                  <a href="/" className="btn btn-outline-secondary">
                    Browse other items
                  </a>
                </div>
              </>
            ) : item.status_barang !== 'Found' || hasApprovedClaim ? (
              <>
                <Alert type="warning" message="This item is not currently available for claims." />
                <a href="/" className="btn btn-outline-secondary">
                  Browse other items
                </a>
              </>
            ) : (
              <form method="POST" action={`/api/claim?id=${id}`} className="fi-form-card needs-validation" noValidate>
                <input type="hidden" name="csrf_token" value={csrfToken} />

                <div className="mb-4">
                  <label htmlFor="lokasi_kehilangan" className="form-label">
                    Where did you lose the item?
                    <span className="fi-required" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <textarea
                    className="form-control"
                    id="lokasi_kehilangan"
                    name="lokasi_kehilangan"
                    rows={3}
                    maxLength={5000}
                    data-counter=""
                    defaultValue={formData.lokasi_kehilangan}
                    required
                  />
                  <div className="invalid-feedback">Please describe where you think you lost it.</div>
                  <div className="form-text">Describe the location where you think you lost it.</div>
                </div>

                <div className="mb-4">
                  <label htmlFor="terakhir_di_lihat" className="form-label">
                    When and where did you last see it?
                    <span className="fi-required" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <textarea
                    className="form-control"
                    id="terakhir_di_lihat"
                    name="terakhir_di_lihat"
                    rows={3}
                    maxLength={5000}
                    data-counter=""
                    defaultValue={formData.terakhir_di_lihat}
                    required
                  />
                  <div className="invalid-feedback">Please tell us when and where you last saw it.</div>
                </div>

                <div className="mb-4">
                  <label htmlFor="ciri_khusus_claim" className="form-label">
                    What makes this item yours?
                    <span className="fi-required" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <textarea
                    className="form-control"
                    id="ciri_khusus_claim"
                    name="ciri_khusus_claim"
                    rows={4}
                    maxLength={5000}
                    data-counter=""
                    defaultValue={formData.ciri_khusus_claim}
                    required
                  />
                  <div className="invalid-feedback">Please describe features only the owner would know.</div>
                  <div className="form-text">
                    Include details only the owner would know, such as a sticker, scratch, case, or other distinctive feature.
                  </div>
                </div>

                <div className="fi-callout">
                  Your information will be reviewed by a FindIT administrator. Submitting a claim does not guarantee approval.
                </div>

                <div className="fi-form-actions">
                  <button type="submit" className="btn btn-primary" data-loading-text="Submitting...">
                    Submit claim
                  </button>
                  <a href={`/item-detail?id=${id}`} className="btn btn-outline-secondary">
                    Cancel
                  </a>
                </div>
              </form>
            )}
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
