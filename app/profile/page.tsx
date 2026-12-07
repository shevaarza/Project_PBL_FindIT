import { requireRole } from '@/lib/auth';
import { generateCsrfToken } from '@/lib/csrf';
import { takeFlash } from '@/lib/flash';
import { fiDateTime, numberFormat } from '@/lib/format';
import { FiAvatar } from '@/lib/avatar';
import { findUserById, profileStats } from '@/lib/models/user';
import { Alert, Footer, Icon, PublicNav } from '@/components/ui';
import { Avatar } from '@/components/Avatar';
import type { Row } from '@/lib/db';

export const metadata = { title: 'My profile | FindIT' };

interface ProfileFlash {
  section?: string;
  type: string;
  message: string;
}

export default async function ProfilePage() {
  // Only signed-in students have a profile page.
  const sessionUser = await requireRole('student');
  const userId = Number(sessionUser.id ?? 0);

  // Message left by the previous request (if any).
  const flash = (await takeFlash<ProfileFlash>('profile_flash')) ?? null;

  let account: Row | null = null;
  let stats = { reports: 0, claims: 0, returned: 0 };
  let loadError = '';

  try {
    account = await findUserById(userId);
    stats = await profileStats(userId);
  } catch (e) {
    console.error('[FindIT] Failed to load the profile: ' + (e as Error).message);
    loadError = 'Unable to load your profile. Please try again later.';
  }

  const avatarInfo = await FiAvatar.info(userId);
  const isVerified = account !== null && !!account.email_verified_at;
  const csrfToken = await generateCsrfToken();
  const flashFor = (section: string): ProfileFlash | null => (flash && (flash.section ?? '') === section ? flash : null);
  const verifyFlash = flashFor('verify');
  const photoFlash = flashFor('photo');

  return (
    <>
      <PublicNav user={sessionUser} active="profile" />

      <main className="fi-main" id="main">
        <div className="fi-container">
          <div className="fi-narrow" style={{ width: 'min(760px, 100%)' }}>
            {loadError !== '' || account === null ? (
              <Alert type="danger" message={loadError !== '' ? loadError : 'Your account could not be found.'} />
            ) : (
              <>
                {/* Profile header */}
                <section className="fi-profile-head" aria-labelledby="profileTitle">
                  <button
                    type="button"
                    className="fi-avatar-zoom-btn"
                    data-avatar-zoom=""
                    aria-label="View profile photo larger"
                    title="Click to enlarge"
                  >
                    <Avatar info={avatarInfo} size={84} photoUrl="/avatar" extraClass="fi-avatar--xl" />
                    <span className="fi-avatar-zoom-badge" aria-hidden="true">
                      Zoom
                    </span>
                  </button>
                  <div className="fi-profile-id">
                    <h1 className="fi-profile-name" id="profileTitle">
                      {account.name_user}
                    </h1>
                    <p className="fi-profile-sub">Student &middot; ID {account.id_nim}</p>
                    <div className="fi-profile-badges">
                      <span className="fi-badge fi-badge--info">Student account</span>
                      {isVerified ? (
                        <span className="fi-badge fi-badge--success">Verified</span>
                      ) : (
                        <span className="fi-badge fi-badge--warning">Not verified</span>
                      )}
                    </div>
                  </div>
                </section>

                {/* Email verification */}
                <section
                  className={'fi-profile-card fi-verify-card' + (isVerified ? ' fi-verify-card--ok' : '')}
                  aria-labelledby="verifyTitle"
                  id="verify"
                >
                  <div className="fi-card-title">
                    <span className="fi-card-icon" aria-hidden="true">
                      <Icon name={isVerified ? 'shield-check' : 'mail'} size={22} />
                    </span>
                    <div>
                      <h2 className="fi-profile-h" id="verifyTitle">
                        Email verification
                      </h2>
                      <p className="fi-card-sub">
                        {isVerified ? 'Your campus email is confirmed' : 'Confirm your campus email to use FindIT'}
                      </p>
                    </div>
                  </div>

                  {verifyFlash && (
                    <Alert type={verifyFlash.type} message={verifyFlash.message} autoHide={verifyFlash.type === 'success'} />
                  )}

                  {isVerified ? (
                    <p className="mb-0">
                      Your campus email <strong>{account.email_kampus}</strong> was verified on{' '}
                      {fiDateTime(account.email_verified_at)}. You can report found items and claim items.
                    </p>
                  ) : (
                    <>
                      <p>
                        Before you can report a found item or claim an item, we need to confirm that{' '}
                        <strong>{account.email_kampus}</strong> is really yours.
                      </p>
                      <ol className="fi-verify-steps">
                        <li>
                          Press <strong>Send verification email</strong>.
                        </li>
                        <li>Open the message we send to your campus email.</li>
                        <li>
                          Click the link inside. This page will then show <strong>Verified</strong>.
                        </li>
                      </ol>
                      <form method="POST" action="/api/profile" className="needs-validation" noValidate>
                        <input type="hidden" name="csrf_token" value={csrfToken} />
                        <input type="hidden" name="action" value="send_verification" />
                        <button type="submit" className="btn btn-primary" data-loading-text="Sending...">
                          Send verification email
                        </button>
                      </form>
                      <p className="form-text mt-2 mb-0">
                        The link works for 60 minutes. Check your spam folder if you do not see it.
                      </p>
                    </>
                  )}
                </section>

                {/* Account overview */}
                <section className="fi-profile-card" aria-labelledby="overviewTitle">
                  <h2 className="fi-profile-h" id="overviewTitle">
                    Account overview
                  </h2>
                  <div className="fi-profile-stats">
                    <a className="fi-profile-stat" href="/report-item">
                      <span className="fi-profile-stat-num">{numberFormat(stats.reports)}</span>
                      <span className="fi-profile-stat-label">My reports</span>
                    </a>
                    <a className="fi-profile-stat" href="/my-claims">
                      <span className="fi-profile-stat-num">{numberFormat(stats.claims)}</span>
                      <span className="fi-profile-stat-label">My claims</span>
                    </a>
                    <div className="fi-profile-stat">
                      <span className="fi-profile-stat-num fi-profile-stat-num--ok">{numberFormat(stats.returned)}</span>
                      <span className="fi-profile-stat-label">Returned</span>
                    </div>
                  </div>
                </section>

                {/* Personal information */}
                <section className="fi-profile-card" aria-labelledby="infoTitle">
                  <h2 className="fi-profile-h" id="infoTitle">
                    Personal information
                  </h2>
                  <dl className="fi-profile-info">
                    <div>
                      <dt>Full name</dt>
                      <dd>{account.name_user}</dd>
                    </div>
                    <div>
                      <dt>Student ID</dt>
                      <dd>{account.id_nim}</dd>
                    </div>
                    <div>
                      <dt>Email</dt>
                      <dd>{account.email_kampus}</dd>
                    </div>
                  </dl>
                </section>

                {/* Profile photo */}
                <section className="fi-profile-card" aria-labelledby="photoTitle" id="photo">
                  <h2 className="fi-profile-h" id="photoTitle">
                    Profile photo
                  </h2>

                  {photoFlash && (
                    <Alert type={photoFlash.type} message={photoFlash.message} autoHide={photoFlash.type === 'success'} />
                  )}

                  <form
                    method="POST"
                    action="/api/profile"
                    encType="multipart/form-data"
                    className="fi-profile-upload needs-validation"
                    noValidate
                  >
                    <input type="hidden" name="csrf_token" value={csrfToken} />
                    <input type="hidden" name="action" value="upload_photo" />

                    <div className="fi-profile-preview" data-photo-preview="" aria-hidden="true">
                      <Avatar info={avatarInfo} size={72} photoUrl="/avatar" />
                    </div>

                    <div className="fi-profile-upload-body">
                      <label htmlFor="photo-file" className="form-label">
                        Add a photo
                      </label>
                      <input
                        type="file"
                        className="form-control"
                        id="photo-file"
                        name="photo"
                        accept="image/jpeg,image/png,image/webp"
                        data-photo-input=""
                        required
                      />
                      <div className="form-text">
                        JPG, PNG or WebP. After choosing a photo you can move and zoom it to fit the circle.
                      </div>
                      <div className="invalid-feedback">Please choose a photo.</div>
                      <div className="d-flex flex-wrap gap-2 mt-3">
                        <button type="submit" className="btn btn-primary btn-sm" data-loading-text="Uploading...">
                          Upload photo
                        </button>
                        <button type="button" className="btn btn-outline-secondary btn-sm d-none" data-photo-adjust="">
                          Adjust photo
                        </button>
                      </div>
                    </div>
                  </form>

                  <hr className="fi-profile-rule" />

                  <form method="POST" action="/api/profile" className="needs-validation" noValidate data-avatar-form="">
                    <input type="hidden" name="csrf_token" value={csrfToken} />
                    <input type="hidden" name="action" value="choose_avatar" />

                    <fieldset className="fi-avatar-picker">
                      <legend className="form-label">Or choose an avatar</legend>
                      <div className="fi-avatar-grid">
                        {Object.entries(FiAvatar.PRESETS).map(([key, preset]) => {
                          const checked = avatarInfo.type === 'preset' && avatarInfo.preset === key;
                          return (
                            <label className="fi-avatar-option" key={key}>
                              <input type="radio" name="avatar" value={key} defaultChecked={checked} required />
                              <span
                                className="fi-avatar-option-face"
                                dangerouslySetInnerHTML={{ __html: FiAvatar.presetSvg(key, 64) }}
                              />
                              <span className="visually-hidden">{preset[0]} avatar</span>
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>

                    <button type="submit" className="btn btn-primary btn-sm mt-3">
                      Use this avatar
                    </button>
                  </form>

                  {avatarInfo.type !== 'none' && (
                    <form method="POST" action="/api/profile" className="mt-3 needs-validation" noValidate>
                      <input type="hidden" name="csrf_token" value={csrfToken} />
                      <input type="hidden" name="action" value="remove_photo" />
                      <button
                        type="submit"
                        className="btn btn-outline-secondary btn-sm"
                        data-confirm="Remove your profile picture? The default icon will be shown instead."
                        data-confirm-label="Yes, remove it"
                      >
                        Remove picture
                      </button>
                    </form>
                  )}
                </section>
              </>
            )}
          </div>
        </div>

        {/* Crop dialog: opens after a photo is chosen so it can be moved and zoomed first. */}
        <div
          className="fi-lightbox fi-cropper"
          id="fiCropper"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cropTitle"
          hidden
        >
          <div className="fi-lightbox-backdrop" data-crop-cancel=""></div>
          <div className="fi-crop-card">
            <h2 className="fi-crop-title" id="cropTitle">
              Adjust your photo
            </h2>
            <p className="fi-crop-help">Drag the photo to move it. Use the slider or the mouse wheel to zoom.</p>
            <div
              className="fi-crop-viewport"
              data-crop-viewport=""
              tabIndex={0}
              aria-label="Photo position. Use the arrow keys to move and plus or minus to zoom."
            >
              <img alt="" draggable="false" data-crop-image="" />
              <span className="fi-crop-mask" aria-hidden="true"></span>
            </div>
            <label className="fi-crop-zoom">
              <span>Zoom</span>
              <input type="range" min="1" max="4" step="0.01" defaultValue="1" data-crop-zoom="" aria-label="Zoom" />
            </label>
            <div className="fi-crop-actions">
              <button type="button" className="btn btn-outline-secondary" data-crop-cancel="">
                Cancel
              </button>
              <button type="button" className="btn btn-primary" data-crop-apply="">
                Use this photo
              </button>
            </div>
          </div>
        </div>

        {/* Enlarged profile picture. Click anywhere or press Esc to close it. */}
        <div className="fi-lightbox" id="fiAvatarLightbox" role="dialog" aria-modal="true" aria-label="Profile photo" hidden>
          {/* Soft blurred background. Clicking it closes the picture. */}
          <div className="fi-lightbox-backdrop" data-lightbox-close=""></div>

          {/* JavaScript puts the big picture here when the profile photo is clicked. */}
          <div className="fi-lightbox-stage" data-lightbox-stage=""></div>

          <button type="button" className="fi-lightbox-close" data-lightbox-close="" aria-label="Close">
            &times;
          </button>
        </div>
      </main>

      <Footer />
    </>
  );
}
