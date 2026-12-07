import type { Metadata } from 'next';
import { AdminNav, Alert, Badge, EmptyState, Footer, PageHeader, VerifiedBadge } from '@/components/ui';
import { requireRole } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { db } from '@/lib/db';
import { fiDate, fiOr, numberFormat } from '@/lib/format';

export const metadata: Metadata = { title: 'User Management | FindIT Admin' };
export const dynamic = 'force-dynamic';

const USERS_PER_PAGE = 20;

export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Admin only. This page is READ-ONLY: there is no edit or delete here, and the password hash is never selected.
  await requireRole('admin');

  const sp = await searchParams;
  const raw = parseInt(String(Array.isArray(sp.page) ? sp.page[0] : sp.page ?? '1'), 10);
  let page = Math.max(1, Number.isNaN(raw) ? 1 : raw);
  let users: Record<string, any>[] = [];
  let total = 0;
  let pages = 1;
  let errorMessage = '';

  try {
    total = Number(await db.val('SELECT COUNT(*) FROM public."User"'));
    pages = Math.max(1, Math.ceil(total / USERS_PER_PAGE));
    page = Math.min(page, pages);

    const rows = await db.all(
      `SELECT id_user, name_user, id_nim, email_kampus, role_user, email_verified_at, created_at
       FROM public."User"
       ORDER BY id_user ASC
       LIMIT :limit OFFSET :offset`,
      { limit: USERS_PER_PAGE, offset: (page - 1) * USERS_PER_PAGE },
    );
    users = Crypto.decryptRows(rows);
  } catch (e) {
    console.error('[FindIT] User Management error: ' + (e as Error).message);
    errorMessage = 'Unable to load users. Please try again later.';
    pages = 1;
  }

  return (
    <>
      <AdminNav active="users" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <PageHeader
            eyebrow="Campus lost & found / Users"
            title={
              <>
                User
                <br />
                <span>management.</span>
              </>
            }
            lead="A read-only list of registered accounts."
            count={numberFormat(total)}
            countLabel="Registered users"
          />
          <section aria-labelledby="users-heading">
            <div className="fi-section-head">
              <div>
                <p className="fi-eyebrow mb-1">Accounts</p>
                <h2 id="users-heading">Users</h2>
              </div>
            </div>

            {errorMessage !== '' ? (
              <Alert type="danger" message={errorMessage} />
            ) : total === 0 ? (
              <div className="fi-empty-boxed">
                <EmptyState title="No users yet" text="Registered accounts will appear here." />
              </div>
            ) : (
              <>
                <div className="fi-table-panel">
                  <div className="fi-table-wrap">
                    <table className="table fi-table">
                      <thead>
                        <tr>
                          <th scope="col">ID</th>
                          <th scope="col">Name</th>
                          <th scope="col">NIM</th>
                          <th scope="col">Email</th>
                          <th scope="col">Role</th>
                          <th scope="col">Verification</th>
                          <th scope="col">Registered</th>
                        </tr>
                      </thead>
                      <tbody>
                        {users.map((u) => (
                          <tr key={u.id_user}>
                            <td data-label="ID">
                              <span className="fi-code">#{Number(u.id_user)}</span>
                            </td>
                            <td data-label="Name">
                              <span className="fi-cell-name">{String(u.name_user)}</span>
                            </td>
                            <td data-label="NIM">{fiOr(String(u.id_nim ?? ''), '–')}</td>
                            <td data-label="Email">{String(u.email_kampus)}</td>
                            <td data-label="Role">
                              <Badge status={String(u.role_user)} fallback="Unknown" />
                            </td>
                            <td data-label="Verification">
                              <VerifiedBadge role={String(u.role_user)} verifiedAt={u.email_verified_at ?? null} />
                            </td>
                            <td data-label="Registered">{fiDate(String(u.created_at ?? ''))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {pages > 1 && (
                  <nav className="fi-results-bar" aria-label="Pagination">
                    <p>
                      Page <strong>{page}</strong> of {pages}
                    </p>
                    <div className="d-flex gap-2">
                      {page > 1 && (
                        <a className="btn btn-sm btn-outline-secondary" href={`?page=${page - 1}`}>
                          Previous
                        </a>
                      )}
                      {page < pages && (
                        <a className="btn btn-sm btn-outline-secondary" href={`?page=${page + 1}`}>
                          Next
                        </a>
                      )}
                    </div>
                  </nav>
                )}
              </>
            )}
          </section>
        </div>
      </main>
      <Footer note="Admin workspace" />
    </>
  );
}
