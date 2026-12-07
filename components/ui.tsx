import QRCode from 'qrcode';
import type { ReactNode } from 'react';
import { ICON_PATHS, clampIconSize } from '@/lib/html';
import { fiStatusClass } from '@/lib/format';
import type { SessionUser } from '@/lib/session';
import { generateCsrfToken } from '@/lib/csrf';
import { db } from '@/lib/db';
import * as Notify from '@/lib/notifications';
import { collectAlerts, summarizeAlerts, renderAlertItem } from '@/lib/admin-alerts';
import { hasCompletedOnboarding } from '@/lib/models/user';
import { NavAvatar } from '@/components/Avatar';

/**
 * Shared interface pieces (app/helpers/ui.php). The markup and class names are the same as the
 * PHP version, because style.css and app.js are used unchanged.
 */

void db;

// ---------------------------------------------------------------- small pieces

/** Small inline SVG icons (stroke style, they take the text colour). */
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const s = clampIconSize(size);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] ?? ICON_PATHS.info }}
    />
  );
}

/** Status badge (fiBadge). */
export function Badge({ status, fallback = 'Not set' }: { status?: string | null; fallback?: string }) {
  const label = String(status ?? '').trim() !== '' ? String(status) : fallback;
  return <span className={`fi-badge ${fiStatusClass(status)}`}>{label}</span>;
}

/** Verified / Not verified badge for a student's campus email. Other roles show a dash. */
export function VerifiedBadge({ role, verifiedAt }: { role: string; verifiedAt?: string | null }) {
  if (role.toLowerCase() !== 'student') return <span className="text-muted">&ndash;</span>;
  const ok = String(verifiedAt ?? '').trim() !== '';
  return <span className={`fi-badge ${ok ? 'fi-badge--success' : 'fi-badge--warning'}`}>{ok ? 'Verified' : 'Not verified'}</span>;
}

/** The hero block at the top of a page (fiPageHeader). `title` is JSX, e.g. <>Found <span>items</span></>. */
export function PageHeader({
  eyebrow,
  title,
  lead = '',
  count = null,
  countLabel = '',
}: {
  eyebrow: string;
  title: ReactNode;
  lead?: string;
  count?: string | null;
  countLabel?: string;
}) {
  return (
    <header className="fi-hero">
      <div className="fi-hero-text">
        <p className="fi-eyebrow">{eyebrow}</p>
        <h1 className="fi-title">{title}</h1>
        {lead !== '' && <p className="fi-lead">{lead}</p>}
      </div>
      {count !== null && (
        <div className="fi-count" role="group" aria-label={countLabel}>
          <span className="fi-count-number">{count}</span>
          <span className="fi-count-label">{countLabel}</span>
        </div>
      )}
    </header>
  );
}

const ALERT_ICONS: Record<string, string> = { success: 'check-circle', danger: 'x-circle', warning: 'alert-triangle', info: 'info' };
const ALERT_LABELS: Record<string, string> = { success: 'Done', danger: 'Something went wrong', warning: 'Heads up', info: 'Note' };

/** Dismissible message box (fiAlert). */
export function Alert({ type, message, autoHide = false }: { type: string; message: string; autoHide?: boolean }) {
  const t = ['success', 'danger', 'warning', 'info'].includes(type) ? type : 'info';
  return (
    <div
      className={`alert alert-${t} fi-alert fi-alert--rich`}
      role={t === 'danger' ? 'alert' : 'status'}
      {...(autoHide ? { 'data-autohide': '6000' } : {})}
    >
      <span className="fi-alert-icon" aria-hidden="true">
        <Icon name={ALERT_ICONS[t]} size={20} />
      </span>
      <div className="fi-alert-text">
        <strong className="fi-alert-label">{ALERT_LABELS[t]}</strong>
        <span className="fi-alert-message">{message}</span>
      </div>
      <button type="button" className="fi-alert-close" data-bs-dismiss="alert" aria-label="Dismiss message">
        <Icon name="x" size={16} />
      </button>
      {autoHide && <span className="fi-alert-timer" aria-hidden="true"></span>}
    </div>
  );
}

/** Empty list message (fiEmptyState). */
export function EmptyState({ title, text, action, mark = '+' }: { title: string; text: string; action?: ReactNode; mark?: string }) {
  return (
    <div className="fi-empty">
      <div className="fi-empty-mark" aria-hidden="true">
        {mark}
      </div>
      <h2 className="fi-empty-title">{title}</h2>
      <p className="fi-empty-text">{text}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

export function Footer({ note = 'Helping students reconnect with their lost belongings.' }: { note?: string }) {
  return (
    <footer className="fi-footer">
      <div className="fi-container fi-footer-inner">
        <span>FindIT &middot; Campus Lost &amp; Found</span>
        <span>{note}</span>
        <nav className="fi-footer-links" aria-label="Footer">
          <a href="/about">About</a>
          <a href="/privacy">Privacy</a>
          <a href="/privacy#contact">Contact</a>
        </nav>
       
      </div>
    </footer>
  );
}

/**
 * Pickup QR code as a PNG image generated on the server (no browser script needed),
 * with a download link. Used on the student's My claims page and the admin claim page.
 */
export async function QrBlock({ token, fileName, caption, note = '' }: { token: string; fileName: string; caption: string; note?: string }) {
  let uri = '';
  try {
    // Error correction level M, 8 px per module, 4 modules of quiet zone (same as the PHP generator).
    uri = await QRCode.toDataURL(token, { errorCorrectionLevel: 'M', margin: 4, scale: 8 });
  } catch (e) {
    console.error('[FindIT] QR generation failed: ' + (e as Error).message);
    return (
      <>
        <span className="fi-field-label">Pickup QR code</span>
        <p className="text-danger small">The QR code could not be generated.</p>
      </>
    );
  }
  const safeName = fileName.replace(/[^A-Za-z0-9._-]+/g, '-') || 'FindIT-pickup-qr';
  return (
    <>
      <span className="fi-field-label">Pickup QR code</span>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 18, marginTop: 6 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={uri}
          width={220}
          height={220}
          alt={`Pickup QR code for ${caption}`}
          style={{ width: 220, height: 220, maxWidth: '100%', background: '#fff', border: '1px solid #d9d4c3', borderRadius: 12, padding: 6, imageRendering: 'pixelated' }}
        />
        <div style={{ flex: '1 1 220px' }}>
          {note !== '' && <p className="fi-field-value mb-2">{note}</p>}
          <a className="btn btn-primary btn-sm" href={uri} download={`${safeName}.png`}>
            Download QR Code
          </a>
        </div>
      </div>
    </>
  );
}

// ------------------------------------------------------------------- bell

interface BellOptions {
  mode: 'student' | 'admin';
  endpoint: string;
  csrf: string;
  count: number;
  severity: string;
  itemsHtml: string;
  extra: Record<string, string>;
  title: string;
  footerHref: string;
  footerLabel: string;
  emptyIcon: string;
  emptyTitle: string;
  emptyText: string;
  active: boolean;
}

/** The bell + dropdown shared by students (their notifications) and admins (live alerts). */
function BellMarkup(o: BellOptions) {
  const badge = o.count > 99 ? '99+' : String(o.count);
  const noun = o.mode === 'admin' ? 'alerts' : 'unread notifications';
  const label = o.title + (o.count > 0 ? `, ${o.count} ${noun}` : ', nothing new');
  const hasItems = o.itemsHtml !== '';
  return (
    <div
      className={`fi-bell dropdown${o.active ? ' is-current' : ''}`}
      data-fi-bell=""
      data-mode={o.mode}
      data-endpoint={o.endpoint}
      data-csrf={o.csrf}
      data-poll="45"
      data-title={o.title}
      {...o.extra}
    >
      <a
        href={o.footerHref}
        className="fi-bell-btn"
        id={`fiBellBtn-${o.mode}`}
        role="button"
        data-bs-toggle="dropdown"
        data-bs-auto-close="outside"
        aria-expanded="false"
        aria-haspopup="true"
        aria-label={label}
        data-bell-button=""
      >
        <Icon name="bell" size={22} />
        <span className={`fi-bell-badge fi-bell-badge--${o.severity}`} data-bell-badge="" hidden={o.count <= 0}>
          {badge}
        </span>
      </a>
      <div className="dropdown-menu dropdown-menu-end fi-bell-menu" aria-labelledby={`fiBellBtn-${o.mode}`}>
        <div className="fi-bell-head">
          <h2 className="fi-bell-title">{o.title}</h2>
        </div>
        <ul className="fi-notif-list" data-bell-list="" hidden={!hasItems} dangerouslySetInnerHTML={{ __html: o.itemsHtml }} />
        <div className="fi-bell-empty" data-bell-empty="" hidden={hasItems}>
          <span className="fi-bell-empty-icon" aria-hidden="true">
            <Icon name={o.emptyIcon} size={24} />
          </span>
          <strong>{o.emptyTitle}</strong>
          <span>{o.emptyText}</span>
        </div>
        <div className="fi-bell-foot">
          <a href={o.footerHref}>{o.footerLabel}</a>
        </div>
      </div>
      <span className="visually-hidden" role="status" aria-live="polite" data-bell-live=""></span>
    </div>
  );
}

/** Bell for a signed-in student. If anything fails the navbar still renders (with no badge). */
async function StudentBell({ user, active }: { user: SessionUser; active: string }) {
  let unread = 0;
  let latest = 0;
  let itemsHtml = '';
  if (user.id > 0) {
    try {
      unread = await Notify.unreadCount(user.id);
      latest = await Notify.latestId(user.id);
      for (const n of await Notify.recent(user.id)) itemsHtml += Notify.renderItem(n, 'menu');
    } catch (e) {
      console.error('[FindIT] Failed to load the notification bell: ' + (e as Error).message);
    }
  }
  return BellMarkup({
    mode: 'student',
    endpoint: '/notifications-api',
    csrf: await generateCsrfToken(),
    count: unread,
    severity: 'danger',
    itemsHtml,
    extra: { 'data-latest-id': String(latest) },
    title: 'Notifications',
    footerHref: '/notifications',
    footerLabel: 'View all notifications',
    emptyIcon: 'inbox',
    emptyTitle: 'You are all caught up',
    emptyText: 'Decisions about your claims will show up here.',
    active: active === 'notifications',
  });
}

/** Bell for admins: live alerts (claims waiting, new reports, backup problems). */
async function AdminBell() {
  let alerts: Awaited<ReturnType<typeof collectAlerts>> = [];
  try {
    alerts = await collectAlerts();
  } catch (e) {
    console.error('[FindIT] Failed to load admin alerts: ' + (e as Error).message);
  }
  const summary = summarizeAlerts(alerts);
  let itemsHtml = '';
  const counts: Record<string, number> = {};
  for (const a of alerts) {
    itemsHtml += renderAlertItem(a, 'menu');
    counts[a.key] = Number(a.count);
  }
  return BellMarkup({
    mode: 'admin',
    endpoint: '/admin/alerts-api',
    csrf: '',
    count: summary.count,
    severity: summary.severity === 'danger' ? 'danger' : 'warning',
    itemsHtml,
    extra: { 'data-counts': JSON.stringify(counts) },
    title: 'Alerts',
    footerHref: '/admin',
    footerLabel: 'Open dashboard',
    emptyIcon: 'shield-check',
    emptyTitle: 'All clear',
    emptyText: 'Nothing needs your attention right now.',
    active: false,
  });
}

// ------------------------------------------------------------------- navbars

function NavLink({ href, label, k, active }: { href: string; label: string; k: string; active: string }) {
  return (
    <li className="nav-item">
      <a className={'nav-link' + (k === active ? ' active' : '')} href={href} {...(k === active ? { 'aria-current': 'page' as const } : {})}>
        {label}
      </a>
    </li>
  );
}

function Toggler() {
  return (
    <button
      className="navbar-toggler fi-toggler"
      type="button"
      data-bs-toggle="collapse"
      data-bs-target="#fiNav"
      aria-controls="fiNav"
      aria-expanded="false"
      aria-label="Toggle navigation"
    >
      <span className="navbar-toggler-icon"></span>
    </button>
  );
}

/** Top navigation of the public / student pages (fiPublicNav). */
export async function PublicNav({ user, active = '' }: { user: SessionUser | null; active?: string }) {
  const role = user?.role ?? '';
  return (
    <>
      <header className="fi-navbar">
        <nav className="navbar navbar-expand-md" aria-label="Main navigation">
          <div className="fi-container">
            <a className="fi-brand" href="/">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/assets/images/findit-logo.png" alt="FindIT Logo" className="fi-brand-logo" />
              <span className="fi-brand-name">FindIT</span>
            </a>
            {role === 'student' && user && <StudentBell user={user} active={active} />}
            <Toggler />
            <div className="collapse navbar-collapse" id="fiNav">
              <ul className="navbar-nav ms-auto align-items-md-center gap-md-1">
                <NavLink href="/" label="Home" k="home" active={active} />
                {role === 'student' && user ? (
                  <>
                    <NavLink href="/report-item" label="Report found item" k="report" active={active} />
                    <NavLink href="/my-claims" label="My claims" k="claims" active={active} />
                    <li className="nav-item">
                      <a
                        className={'fi-nav-profile' + (active === 'profile' ? ' active' : '')}
                        href="/profile"
                        {...(active === 'profile' ? { 'aria-current': 'page' as const } : {})}
                      >
                        <NavAvatar userId={user.id} />
                        <span className="fi-nav-user">{user.name || 'Student'}</span>
                      </a>
                    </li>
                    <li className="nav-item ms-md-2">
                      <a className="btn btn-outline-secondary btn-sm" href="/logout">
                        Sign out
                      </a>
                    </li>
                  </>
                ) : role === 'admin' ? (
                  <>
                    <li className="nav-item">
                      <a className="nav-link" href="/admin">
                        Admin dashboard
                      </a>
                    </li>
                    <li className="nav-item ms-md-2">
                      <a className="btn btn-outline-secondary btn-sm" href="/logout">
                        Sign out
                      </a>
                    </li>
                  </>
                ) : (
                  <>
                    <NavLink href="/login" label="Sign in" k="login" active={active} />
                    <li className="nav-item ms-md-2">
                      <a className="btn btn-primary btn-sm" href="/register">
                        Register
                      </a>
                    </li>
                  </>
                )}
              </ul>
            </div>
          </div>
        </nav>
      </header>
      {role === 'student' && user && <StudentGuideModal user={user} />}
    </>
  );
}

/** Top navigation of the admin pages (fiAdminNav). */
export async function AdminNav({ active = '' }: { active?: string }) {
  return (
    <header className="fi-navbar fi-navbar--admin">
      <nav className="navbar navbar-expand-md" aria-label="Admin navigation">
        <div className="fi-container">
          <a className="fi-brand" href="/admin">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/images/findit-logo.png" alt="FindIT Logo" className="fi-brand-logo" />
            <span className="fi-brand-name">FindIT</span>
            <small className="fi-brand-tag">Admin</small>
          </a>
          <AdminBell />
          <Toggler />
          <div className="collapse navbar-collapse" id="fiNav">
            <ul className="navbar-nav ms-auto align-items-md-center gap-md-1">
              <NavLink href="/admin" label="Dashboard" k="dashboard" active={active} />
              <NavLink href="/admin/items" label="Item" k="items" active={active} />
              <NavLink href="/admin/claims" label="Claim" k="claims" active={active} />
              <NavLink href="/admin/users" label="User Management" k="users" active={active} />
              <NavLink href="/admin/backups" label="Backup" k="backups" active={active} />
              <li className="nav-item">
                <a className="nav-link" href="/">
                  View site
                </a>
              </li>
              <li className="nav-item ms-md-2">
                <a className="btn btn-outline-secondary btn-sm" href="/logout">
                  Sign out
                </a>
              </li>
            </ul>
          </div>
        </div>
      </nav>
    </header>
  );
}

// ------------------------------------------------------- student guide (tour)

const GUIDE_STEPS = [
  {
    icon: 'package',
    badge: 'Step 1 of 5 · Browse & Search',
    title: 'Find lost items on the campus dashboard',
    text: 'Use this search and category filter bar to look up reported items by name, category, or discovery location.',
    tip: 'Distinctive details are kept hidden from public cards so only the true owner can verify them.',
    target: '.fi-toolbar--standalone, #found-items-heading',
  },
  {
    icon: 'shield-check',
    badge: 'Step 2 of 5 · Item Details & Claim',
    title: 'Inspect item details and submit a claim',
    text: 'Click "View details" on any item card to check where and when it was found, then press "Claim this item" if it belongs to you.',
    tip: 'You can submit one claim per item. Remember to verify your campus email on your Profile page first.',
    target: '.fi-item-grid .fi-item-card .btn-primary, .fi-item-grid .btn-primary, .fi-item-grid, .fi-empty-boxed',
  },
  {
    icon: 'inbox',
    badge: 'Step 3 of 5 · Report Found Items',
    title: 'Help others by reporting items you find',
    text: 'Found something on campus? Click "Report found item" to share its category, location, date, optional photo, and private verification details.',
    tip: 'If you do not want to carry the item, you can hand it over to the Administration Office for safekeeping.',
    target: '.fi-hero-actions a[href="/report-item"], #fiNav a[href="/report-item"]',
  },
  {
    icon: 'clock',
    badge: 'Step 4 of 5 · Track Claims & Pickup QR',
    title: 'Track approval and get your Pickup QR Code',
    text: 'Open "My claims" anytime to see whether your claim is Pending Verification, Approved, or Rejected.',
    tip: 'Once approved, your unique Pickup Code, pickup location, and downloadable QR Code appear right on that page.',
    target: '.fi-hero-actions a[href="/my-claims"], #fiNav a[href="/my-claims"]',
  },
  {
    icon: 'bell',
    badge: 'Step 5 of 5 · Notifications & Profile',
    title: 'Stay updated and personalize your account',
    text: 'Click the notification bell here for instant claim updates, and open your Profile to verify your campus email, upload a photo, or change your password.',
    tip: 'Verify your campus email in Profile so you can report found items and submit claims right away.',
    target: '[data-bell-button], .fi-nav-profile',
  },
];

/**
 * The 5-step "How to use FindIT" spotlight tour. Shown ONLY ONCE to signed-in students whose
 * onboarding_completed_at is still NULL (app.js opens it and posts to /onboarding-api when done).
 */
async function StudentGuideModal({ user }: { user: SessionUser }) {
  if (!(user.id > 0)) return null;

  let completed = !!user.onboarding_completed;
  if (!completed) {
    try {
      completed = await hasCompletedOnboarding(user.id);
    } catch (e) {
      console.error('[FindIT] Onboarding status check failed: ' + (e as Error).message);
    }
  }
  // Once completed or dismissed, do not render the guide at all.
  if (completed) return null;

  const csrf = await generateCsrfToken();
  const total = GUIDE_STEPS.length;

  return (
    <div
      className="fi-guide-modal"
      id="fiGuideModal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fiGuideHeading"
      data-fi-guide=""
      data-auto-open="1"
      data-endpoint="/onboarding-api"
      data-csrf={csrf}
      hidden
    >
      <div className="fi-guide-backdrop" data-guide-dismiss=""></div>
      <div className="fi-guide-spotlight" data-guide-spotlight="" hidden></div>
      <div className="fi-guide-card" data-guide-card="" data-placement="center">
        <div className="fi-guide-arrow" data-guide-arrow="" aria-hidden="true"></div>
        <div className="fi-guide-top">
          <span className="fi-guide-eyebrow" id="fiGuideHeading">
            Welcome to FindIT &middot; Quick Guide
          </span>
          <button type="button" className="fi-guide-close" data-guide-dismiss="" aria-label="Close guide">
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="fi-guide-body">
          {GUIDE_STEPS.map((s, idx) => (
            <div key={idx} className="fi-guide-step" data-guide-step={idx} data-guide-target={s.target} hidden={idx !== 0}>
              <div className="fi-guide-step-head">
                <span className="fi-guide-icon" aria-hidden="true">
                  <Icon name={s.icon} size={22} />
                </span>
                <span className="fi-guide-badge">{s.badge}</span>
              </div>
              <h3 className="fi-guide-title">{s.title}</h3>
              <p className="fi-guide-text">{s.text}</p>
              <div className="fi-guide-tip">
                <strong>Tip:</strong> {s.tip}
              </div>
            </div>
          ))}
        </div>
        <div className="fi-guide-foot">
          <div className="fi-guide-dots" role="tablist" aria-label="Guide steps">
            {GUIDE_STEPS.map((_, idx) => (
              <button
                key={idx}
                type="button"
                className={'fi-guide-dot' + (idx === 0 ? ' is-active' : '')}
                data-guide-dot={idx}
                aria-label={`Go to step ${idx + 1} of ${total}`}
              ></button>
            ))}
          </div>
          <div className="fi-guide-actions">
            <button type="button" className="btn btn-link btn-sm fi-guide-skip" data-guide-skip="">
              Skip guide
            </button>
            <button type="button" className="btn btn-outline-secondary btn-sm" data-guide-prev="" hidden>
              Back
            </button>
            <button type="button" className="btn btn-primary btn-sm" data-guide-next="">
              Next
            </button>
            <button type="button" className="btn btn-primary btn-sm" data-guide-finish="" hidden>
              Got it, let&apos;s start
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
