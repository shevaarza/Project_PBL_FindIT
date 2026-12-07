import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';
import * as FiNotify from '@/lib/notifications';
import { Alert, EmptyState, Footer, PageHeader, PublicNav } from '@/components/ui';

export const metadata = { title: 'Notifications | FindIT' };

type SP = Record<string, string | string[] | undefined>;

function first(v: string | string[] | undefined): string | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === 'string' ? x : null;
}

/** FILTER_VALIDATE_INT: optional sign, digits, surrounding whitespace allowed. */
function validInt(v: string | null): number | null {
  if (v === null) return null;
  const s = v.trim();
  if (!/^[+-]?(0|[1-9][0-9]*)$/.test(s)) return null;
  const n = parseInt(s, 10);
  return Number.isSafeInteger(n) ? n : null;
}

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<SP> }) {
  // Only signed-in students can access their notifications.
  const user = await requireRole('student');
  const userId = Number(user.id ?? 0);
  if (userId < 1) redirect('/login');

  const sp = await searchParams;

  // Filter and page come from the URL; anything unexpected falls back to the defaults.
  const rawFilter = first(sp.f) ?? 'all';
  const filter = (FiNotify.FILTERS as readonly string[]).includes(rawFilter) ? rawFilter : 'all';
  const p = validInt(first(sp.p));
  const pageNumber = p && p > 0 ? p : 1;

  const query = (f: string, pg: number): string => {
    const parts = new URLSearchParams();
    if (f !== 'all') parts.set('f', f);
    if (pg > 1) parts.set('p', String(pg));
    const s = parts.toString();
    return s !== '' ? '?' + s : '';
  };

  // Clicking a notification: mark it as read, then open the claim or item it is about.
  // Only the owner's own notification can be opened, so another ID just returns to the list.
  const openId = validInt(first(sp.open));
  if (openId && openId > 0) {
    let target = '/notifications';

    try {
      const own = await FiNotify.findOwn(userId, openId);
      if (own) {
        await FiNotify.markRead(userId, openId);
        // present() already validated the link; check once more before redirecting.
        target = FiNotify.safeLink(own.link) ?? target;
      }
    } catch (e) {
      console.error('[FindIT] Failed to open a notification: ' + (e as Error).message);
    }

    redirect(target);
  }

  let errorMessage = '';
  let result: Awaited<ReturnType<typeof FiNotify.page>> = { rows: [], total: 0, pages: 1, page: 1, filter };
  let counts: Awaited<ReturnType<typeof FiNotify.counts>> = { all: 0, unread: 0, claims: 0, items: 0 };

  try {
    result = await FiNotify.page(userId, filter, pageNumber);
    counts = await FiNotify.counts(userId);

    // Opening this page means the student has seen their notifications: mark them all as read.
    // The rows above were loaded first, so unread ones still look "new" on this visit only.
    if (counts.unread > 0) {
      await FiNotify.markAllRead(userId);
    }
  } catch (e) {
    console.error('[FindIT] Failed to load notifications: ' + (e as Error).message);
    errorMessage = 'Unable to load notifications. Please try again later.';
  }

  const tabs: [string, string][] = [
    ['all', 'All'],
    ['claims', 'Claims'],
    ['items', 'Items'],
  ];

  const emptyText: Record<string, [string, string]> = {
    all: ['You are all caught up', 'Updates about your claims and reported items will appear here.'],
    claims: ['No claim updates yet', 'When an admin reviews one of your claims, you will see it here.'],
    items: ['No item updates yet', 'You will be told here when an item you reported is returned to its owner.'],
  };

  const current = result.filter;
  const listHtml = result.rows.map((n) => FiNotify.renderItem(n, 'page')).join('');
  const from = Math.max(1, result.page - 2);
  const to = Math.min(result.pages, result.page + 2);
  const nums: number[] = [];
  for (let i = from; i <= to; i++) nums.push(i);

  return (
    <>
      <PublicNav user={user} active="notifications" />

      <main className="fi-main" id="main">
        <div className="fi-container">
          <PageHeader
            eyebrow="Campus lost & found / Updates"
            title={
              <>
                Your <span>notifications.</span>
              </>
            }
            lead="Stay up to date with decisions about your claims and the items you reported."
            count={String(counts.unread)}
            countLabel="New this visit"
          />

          {errorMessage !== '' && <Alert type="danger" message={errorMessage} />}

          <section className="fi-notif-toolbar" aria-label="Filter notifications">
            <nav className="fi-notif-tabs" aria-label="Notification filters">
              {tabs.map(([key, label]) => (
                <a
                  key={key}
                  className={'fi-notif-tab' + (current === key ? ' is-active' : '')}
                  href={`/notifications${query(key, 1)}`}
                  {...(current === key ? { 'aria-current': 'page' as const } : {})}
                >
                  {label}
                  <span className="fi-notif-tab-count">{counts[key as 'all' | 'claims' | 'items']}</span>
                </a>
              ))}
            </nav>
          </section>

          {result.rows.length === 0 && errorMessage === '' ? (
            <section className="fi-panel">
              <EmptyState
                title={emptyText[current][0]}
                text={emptyText[current][1]}
                action={
                  current !== 'all' ? (
                    <a className="btn btn-outline-secondary btn-sm" href="/notifications">
                      Show all notifications
                    </a>
                  ) : undefined
                }
              />
            </section>
          ) : result.rows.length > 0 ? (
            <>
              <section aria-label="Notification list">
                <ul className="fi-notif-list fi-notif-list--page" dangerouslySetInnerHTML={{ __html: listHtml }} />
              </section>

              {result.pages > 1 && (
                <nav className="fi-pager" aria-label="Notification pages">
                  {result.page > 1 && (
                    <a className="fi-pager-link" href={`/notifications${query(current, result.page - 1)}`} rel="prev">
                      Previous
                    </a>
                  )}
                  {nums.map((i) => (
                    <a
                      key={i}
                      className={'fi-pager-link' + (i === result.page ? ' is-active' : '')}
                      href={`/notifications${query(current, i)}`}
                      {...(i === result.page ? { 'aria-current': 'page' as const } : {})}
                    >
                      {i}
                    </a>
                  ))}
                  {result.page < result.pages && (
                    <a className="fi-pager-link" href={`/notifications${query(current, result.page + 1)}`} rel="next">
                      Next
                    </a>
                  )}
                </nav>
              )}
            </>
          ) : null}
        </div>
      </main>

      <Footer />
    </>
  );
}
