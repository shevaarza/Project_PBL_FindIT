import { db } from '@/lib/db';
import { requireRole } from '@/lib/auth';
import { requireVerifiedStudent } from '@/lib/verification';
import { generateCsrfToken } from '@/lib/csrf';
import { takeFlash } from '@/lib/flash';
import { Alert, Footer, PageHeader, PublicNav } from '@/components/ui';

export const metadata = { title: 'Report found item | FindIT' };

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default async function ReportItemPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // only logged-in students can report found items.
  const user = await requireRole('student');
  // An unverified student is sent to the profile page right away
  await requireVerifiedStudent(user);

  const flash = await takeFlash<{ error?: string; old?: Record<string, string> }>('report_item');
  let errorMessage = flash?.error ?? '';
  const old = flash?.old ?? {};

  const formData = {
    nama_barang: old.nama_barang ?? '',
    id_kategori: old.id_kategori ?? '',
    detail_lokasi: old.detail_lokasi ?? '',
    tanggal_ditemukan: old.tanggal_ditemukan ?? today(),
    ciri_umum: old.ciri_umum ?? '',
    ciri_khusus: old.ciri_khusus ?? '',
  };

  let categories: { id_category: number; name_category: string }[] = [];
  try {
    categories = (await db.all('SELECT id_category, name_category FROM public.category ORDER BY name_category ASC')) as typeof categories;
  } catch (e) {
    console.error('Student Report Item error: ' + (e as Error).message);
    errorMessage = 'Unable to submit your item report. Please try again later.';
  }

  const sp = await searchParams;
  const successMessage = sp.created === '1' ? 'Your found item report has been submitted successfully.' : '';
  const csrf = await generateCsrfToken();

  return (
    <>
      <PublicNav user={user} active="report" />

      <main className="fi-main" id="main">
        <div className="fi-container">
          <div className="fi-narrow">
            <a href="/" className="fi-back-link">
              &larr; Back to found items
            </a>

            <PageHeader
              eyebrow="Campus lost & found / Report item"
              title={
                <>
                  Report a<br />
                  <span>found item.</span>
                </>
              }
              lead="Share the general details so the owner can recognize the item. Keep distinctive features private for verification."
            />

            {errorMessage !== '' && <Alert type="danger" message={errorMessage} />}
            {successMessage !== '' && <Alert type="success" message={successMessage} autoHide />}

            <form
              method="POST"
              action="/api/report-item"
              className="fi-form-card needs-validation"
              encType="multipart/form-data"
              noValidate
            >
              <input type="hidden" name="csrf_token" value={csrf} />

              <section className="fi-form-section">
                <h2 className="fi-form-section-title">Item details</h2>
                <p className="fi-form-section-hint">This information is shown publicly on the item listing.</p>

                <div className="row g-3">
                  <div className="col-12 col-md-7">
                    <label htmlFor="nama_barang" className="form-label">
                      Item name
                      <span className="fi-required" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <input
                      type="text"
                      className="form-control"
                      id="nama_barang"
                      name="nama_barang"
                      maxLength={100}
                      placeholder="Example: Black wireless headphones"
                      defaultValue={formData.nama_barang}
                      required
                    />
                    <div className="invalid-feedback">Please enter the item name.</div>
                  </div>

                  <div className="col-12 col-md-5">
                    <label htmlFor="id_kategori" className="form-label">
                      Category
                      <span className="fi-required" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <select className="form-select" id="id_kategori" name="id_kategori" defaultValue={formData.id_kategori} required>
                      <option value="">Select a category</option>
                      {categories.map((category) => (
                        <option key={category.id_category} value={Number(category.id_category)}>
                          {category.name_category}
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
                    <textarea
                      className="form-control"
                      id="detail_lokasi"
                      name="detail_lokasi"
                      rows={2}
                      maxLength={5000}
                      placeholder="Example: IT Building, 5th floor corridor"
                      defaultValue={formData.detail_lokasi}
                      required
                    ></textarea>
                    <div className="invalid-feedback">Please tell us where you found the item.</div>
                  </div>

                  <div className="col-12 col-md-4">
                    <label htmlFor="tanggal_ditemukan" className="form-label">
                      Date found
                      <span className="fi-required" aria-hidden="true">
                        *
                      </span>
                    </label>
                    <input
                      type="date"
                      className="form-control"
                      id="tanggal_ditemukan"
                      name="tanggal_ditemukan"
                      max={today()}
                      defaultValue={formData.tanggal_ditemukan}
                      required
                    />
                    <div className="invalid-feedback">Choose a date that is not in the future.</div>
                  </div>

                  <div className="col-12">
                    <label htmlFor="item_photo" className="form-label">
                      Item photo
                    </label>
                    <input
                      type="file"
                      className="form-control"
                      id="item_photo"
                      name="item_photo"
                      accept="image/jpeg,image/png,image/webp"
                    />
                    <div className="form-text">
                      Upload a clear photo of the found item. JPG, PNG, or WEBP. After choosing a photo you can move and zoom it to
                      crop.
                    </div>
                    <div className="invalid-feedback">Please select a valid image file.</div>
                    <div id="photo-preview-container" className="mt-3 d-none">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        id="photo-preview"
                        src=""
                        alt="Selected item photo preview"
                        className="img-fluid rounded"
                        style={{ maxHeight: 240, objectFit: 'contain' }}
                      />
                      <div>
                        <button type="button" className="btn btn-outline-secondary btn-sm mt-2" id="photo-adjust">
                          Adjust photo
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="col-12">
                    <label htmlFor="ciri_umum" className="form-label">
                      General features
                    </label>
                    <textarea
                      className="form-control"
                      id="ciri_umum"
                      name="ciri_umum"
                      rows={3}
                      maxLength={5000}
                      data-counter=""
                      placeholder="Describe the item's visible appearance, such as color and brand."
                      defaultValue={formData.ciri_umum}
                    ></textarea>
                  </div>
                </div>
              </section>

              <section className="fi-form-section">
                <h2 className="fi-form-section-title">Verification details</h2>
                <p className="fi-form-section-hint">Only the admin can see this. It is used to verify ownership claims.</p>

                <label htmlFor="ciri_khusus" className="form-label">
                  Distinctive features (private)
                  <span className="fi-required" aria-hidden="true">
                    *
                  </span>
                </label>
                <textarea
                  className="form-control"
                  id="ciri_khusus"
                  name="ciri_khusus"
                  rows={3}
                  maxLength={5000}
                  data-counter=""
                  placeholder="Enter details only the finder and admin should know."
                  defaultValue={formData.ciri_khusus}
                  required
                ></textarea>
                <div className="invalid-feedback">Please add at least one distinctive feature for verification.</div>

                <div className="fi-callout mt-3">
                  This information will not be shown on the public item listing. The admin will use it to help verify ownership
                  claims.
                </div>
              </section>

              <div className="fi-form-actions">
                <button type="submit" className="btn btn-primary" data-loading-text="Submitting...">
                  Submit report
                </button>
                <a href="/" className="btn btn-outline-secondary">
                  Cancel
                </a>
              </div>
            </form>
          </div>
        </div>
      </main>

      {/* Crop dialog: opens after a photo is chosen so it can be moved and zoomed first. */}
      <div
        className="fi-lightbox fi-cropper fi-cropper-rect"
        id="fiItemCropper"
        role="dialog"
        aria-modal="true"
        aria-labelledby="itemCropTitle"
        hidden
      >
        <div className="fi-lightbox-backdrop" data-item-crop-cancel=""></div>
        <div className="fi-crop-card">
          <h2 className="fi-crop-title" id="itemCropTitle">
            Crop your photo
          </h2>
          <p className="fi-crop-help">Drag the photo to move it. Use the slider or the mouse wheel to zoom.</p>
          <div
            className="fi-crop-viewport"
            data-item-crop-viewport=""
            tabIndex={0}
            aria-label="Photo position. Use the arrow keys to move and plus or minus to zoom."
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt="" draggable="false" data-item-crop-image="" />
            <span className="fi-crop-mask" aria-hidden="true"></span>
            <span className="fi-crop-grid" aria-hidden="true"></span>
          </div>
          <label className="fi-crop-zoom">
            <span>Zoom</span>
            <input type="range" min="1" max="4" step="0.01" defaultValue="1" data-item-crop-zoom="" aria-label="Zoom" />
          </label>
          <div className="fi-crop-actions">
            <button type="button" className="btn btn-outline-secondary" data-item-crop-cancel="">
              Cancel
            </button>
            <button type="button" className="btn btn-primary" data-item-crop-apply="">
              Use this photo
            </button>
          </div>
        </div>
      </div>
      <Footer />
    </>
  );
}
