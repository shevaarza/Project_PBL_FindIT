import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { AdminNav, Alert, Footer, PageHeader } from '@/components/ui';
import { requireRole } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { generateCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import { takeFlash } from '@/lib/flash';
import { positiveInt } from '@/lib/http';
import { sniffImageType } from '@/lib/item-photo';

export const metadata: Metadata = { title: 'Edit item report | FindIT Admin' };
export const dynamic = 'force-dynamic';

export default async function EditItemPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  // Only admins can edit item reports.
  await requireRole('admin');

  const itemId = positiveInt((await searchParams).id);
  if (!itemId) redirect('/admin/items');

  let errorMessage = '';
  let item: Record<string, any> | null = null;
  let categories: Record<string, any>[] = [];
  let photoSrc: string | null = null;

  try {
    categories = await db.all('SELECT id_category, name_category FROM public.category ORDER BY name_category ASC');
    const row = await db.one(
      `SELECT kode_laporan, nama_barang, id_kategori, detail_lokasi, tanggal_ditemukan, ciri_umum, ciri_khusus, photo_url
       FROM public.item WHERE kode_laporan = :item_id LIMIT 1`,
      { item_id: itemId },
    );
    if (row) {
      const photo = row.photo_url as Buffer | null;
      delete row.photo_url;
      item = Crypto.decryptRow(row);
      if (photo && photo.length > 0) {
        const mime = sniffImageType(photo);
        if (mime) photoSrc = 'data:' + mime + ';base64,' + Buffer.from(photo).toString('base64');
      }
    }
  } catch (e) {
    console.error('Edit Item error: ' + (e as Error).message);
    errorMessage = 'Unable to process this item report. Please try again later.';
  }

  if (!item && errorMessage === '') notFound();

  // Keep the submitted values visible if validation fails.
  const flash = await takeFlash<{ id: number; error?: string; old?: Record<string, string> }>('edit_item_form');
  if (flash && flash.id === itemId) {
    if (flash.error) errorMessage = flash.error;
    if (item && flash.old) {
      item = { ...item, ...flash.old };
    }
  }
  const it = item ?? {};
  const csrf = await generateCsrfToken();
  const dateValue = it.tanggal_ditemukan instanceof Date ? it.tanggal_ditemukan.toISOString().slice(0, 10) : String(it.tanggal_ditemukan ?? '');

  return (
    <>
      <AdminNav active="items" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <div className="fi-narrow">
            <a href="/admin/items" className="fi-back-link">
              &larr; Back to items
            </a>

            <PageHeader
              eyebrow="Campus lost & found / Inventory"
              title={
                <>
                  Edit item
                  <br />
                  <span>report.</span>
                </>
              }
              lead="Update the item information and keep the report accurate."
              count={'#' + itemId}
              countLabel="Report ID"
            />

            {errorMessage !== '' && <Alert type="danger" message={errorMessage} />}

            <form method="POST" action={'/api/admin/edit-item?id=' + itemId} className="fi-form-card needs-validation" encType="multipart/form-data" noValidate>
              <input type="hidden" name="csrf_token" value={csrf} />

              <section className="fi-form-section">
                <h2 className="fi-form-section-title">Item details</h2>
                <p className="fi-form-section-hint">This information is shown publicly on the item listing.</p>
                {photoSrc ? (
                  <div className="fi-edit-item-photo">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={photoSrc} alt="Reported item photo" style={{ width: '100%', maxWidth: '320px', height: '240px', objectFit: 'cover', borderRadius: '20px' }} />
                  </div>
                ) : (
                  <p className="text-muted small">No photo was uploaded for this item.</p>
                )}
                <div className="mt-3">
                  <label htmlFor="photo" className="form-label">
                    Replace photo
                  </label>
                  <input type="file" className="form-control" id="photo" name="photo" accept="image/jpeg,image/png,image/webp" />
                  <div className="form-text">Upload a new JPG, PNG, or WEBP image. Maximum file size: 5 MB. Leave empty to keep the current photo.</div>
                </div>
                <div id="photo-preview-container" className="mt-3" hidden>
                  <p className="form-label">New photo preview</p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img id="photo-preview" src="" alt="New photo preview" style={{ width: '100%', maxWidth: '320px', height: '240px', objectFit: 'cover', borderRadius: '20px' }} />
                </div>
                <div className="row g-3">
                  <div className="col-12 col-md-7">
                    <label htmlFor="nama_barang" className="form-label">
                      Item name
                      <span className="fi-required" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <input type="text" className="form-control" id="nama_barang" name="nama_barang" maxLength={100} defaultValue={it.nama_barang ?? ''} required />
                    <div className="invalid-feedback">Please enter the item name.</div>
                  </div>

                  <div className="col-12 col-md-5">
                    <label htmlFor="id_kategori" className="form-label">
                      Category
                      <span className="fi-required" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <select className="form-select" id="id_kategori" name="id_kategori" defaultValue={String(it.id_kategori ?? '')} required>
                      <option value="">Select a category</option>
                      {categories.map((c) => (
                        <option key={c.id_category} value={Number(c.id_category)}>
                          {c.name_category}
                        </option>
                      ))}
                    </select>
                    <div className="invalid-feedback">Please choose a category.</div>
                  </div>

                  <div className="col-12 col-md-8">
                    <label htmlFor="detail_lokasi" className="form-label">
                      Location found
                      <span className="fi-required" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <textarea className="form-control" id="detail_lokasi" name="detail_lokasi" rows={2} defaultValue={it.detail_lokasi ?? ''} required />
                    <div className="invalid-feedback">Please tell us where the item was found.</div>
                  </div>

                  <div className="col-12 col-md-4">
                    <label htmlFor="tanggal_ditemukan" className="form-label">
                      Date found
                      <span className="fi-required" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <input type="date" className="form-control" id="tanggal_ditemukan" name="tanggal_ditemukan" defaultValue={dateValue} required />
                    <div className="invalid-feedback">Please choose the date found.</div>
                  </div>

                  <div className="col-12">
                    <label htmlFor="ciri_umum" className="form-label">
                      General features
                    </label>
                    <textarea className="form-control" id="ciri_umum" name="ciri_umum" rows={3} defaultValue={it.ciri_umum ?? ''} />
                  </div>
                </div>
              </section>

              <section className="fi-form-section">
                <h2 className="fi-form-section-title">Verification details</h2>
                <p className="fi-form-section-hint">Private. Used by admins to compare against claim evidence.</p>

                <label htmlFor="ciri_khusus" className="form-label">
                  Distinctive features
                </label>
                <textarea className="form-control" id="ciri_khusus" name="ciri_khusus" rows={3} defaultValue={it.ciri_khusus ?? ''} />
              </section>

              <div className="fi-form-actions">
                <button type="submit" className="btn btn-primary" data-loading-text="Saving...">
                  Save changes
                </button>
                <a href="/admin/items" className="btn btn-outline-secondary">
                  Cancel
                </a>
              </div>
            </form>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}
