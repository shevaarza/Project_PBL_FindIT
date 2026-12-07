import type { Metadata } from 'next';
import { AdminNav, Alert, Badge, EmptyState, Footer, PageHeader } from '@/components/ui';
import { requireRole } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { db } from '@/lib/db';
import { fiDateTime, fiOr, numberFormat } from '@/lib/format';

export const metadata: Metadata = { title: 'Manage claims | FindIT Admin' };
export const dynamic = 'force-dynamic';

const SCRIPT = `
document.addEventListener('DOMContentLoaded', function () {
    const searchInput = document.getElementById('claim-search');
    const statusFilter = document.getElementById('claim-status-filter');
    const resetButton = document.getElementById('reset-claim-filters');
    const visibleCount = document.getElementById('claim-visible-count');
    const noResultsRow = document.getElementById('no-claim-results');
    const claimRows = Array.from(
        document.querySelectorAll('#claims-table-body tr[data-search]')
    );

    if (!searchInput || !statusFilter || !resetButton || !visibleCount) {
        return;
    }

    function filterClaims() {
        const searchTerm = searchInput.value.trim().toLowerCase();
        const selectedStatus = statusFilter.value.toLowerCase();
        let visibleClaims = 0;

        claimRows.forEach(function (row) {
            const searchText = row.dataset.search || '';
            const status = row.dataset.status || '';

            const matchesSearch = searchText.includes(searchTerm);
            const matchesStatus = selectedStatus === '' || status === selectedStatus;
            const shouldShow = matchesSearch && matchesStatus;

            row.hidden = !shouldShow;

            if (shouldShow) {
                visibleClaims++;
            }
        });

        visibleCount.textContent = visibleClaims;

        if (noResultsRow) {
            noResultsRow.hidden = visibleClaims !== 0;
        }
    }

    searchInput.addEventListener('input', filterClaims);
    statusFilter.addEventListener('change', filterClaims);

    resetButton.addEventListener('click', function () {
        searchInput.value = '';
        statusFilter.value = '';
        filterClaims();
        searchInput.focus();
    });
});
`;

export default async function AdminClaimsPage() {
  // only admins can access this page.
  await requireRole('admin');

  let claims: Record<string, any>[] = [];
  let errorMessage = '';

  try {
    // get claim requests together with the related item and student.
    const rows = await db.all(`
      SELECT
        c.id_claim, c.kode_klaim, c.status_klaim, c.created_at, c.updated_at,
        c.lokasi_kehilangan, c.terakhir_di_lihat, c.ciri_khusus_claim, c.catatan_admin,
        c.kode_pengambilan, c.lokasi_pengambilan,
        i.kode_laporan, i.nama_barang, i.status_barang,
        u.name_user, u.email_kampus
      FROM public.claim AS c
      LEFT JOIN public.item AS i ON c.id_item = i.kode_laporan
      LEFT JOIN public."User" AS u ON c.id_user_pengaju = u.id_user
      ORDER BY c.created_at DESC NULLS LAST, c.id_claim DESC
    `);
    claims = Crypto.decryptRows(rows);
  } catch (e) {
    // keep database details in the server log, not in the page.
    console.error('Manage Claims error: ' + (e as Error).message);
    errorMessage = 'Unable to load claim requests. Please try again later.';
  }

  const totalClaims = claims.length;

  // Count claims waiting for a decision so the admin sees what needs attention first.
  const pendingCount = claims.filter((r) => (r.status_klaim ?? '') === 'Pending Verification').length;

  const statusSet = new Set<string>();
  for (const row of claims) {
    const s = String(row.status_klaim ?? '').trim();
    if (s !== '') statusSet.add(s);
  }
  const claimStatuses = [...statusSet].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));

  return (
    <>
      <AdminNav active="claims" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <PageHeader
            eyebrow="Campus lost & found / 02"
            title={
              <>
                Manage
                <br />
                <span>claims.</span>
              </>
            }
            lead="Review student claim requests and check the information submitted for each reported item."
            count={numberFormat(totalClaims)}
            countLabel="Total claims"
          />

          <section aria-labelledby="claims-heading">
            <div className="fi-section-head">
              <div>
                <p className="fi-eyebrow mb-1">Claim management</p>
                <h2 id="claims-heading">Claim requests</h2>
              </div>

              {pendingCount > 0 && <span className="fi-badge fi-badge--warning">{pendingCount} waiting for review</span>}
            </div>

            {errorMessage !== '' ? (
              <Alert type="danger" message={errorMessage} />
            ) : totalClaims === 0 ? (
              <div className="fi-empty-boxed">
                <EmptyState title="No claim requests yet" text="Student claim requests will appear here after they submit a claim for an item." />
              </div>
            ) : (
              <>
                <div className="fi-toolbar">
                  <div className="fi-toolbar-field">
                    <label htmlFor="claim-search">Search claims</label>
                    <input type="search" className="form-control" id="claim-search" placeholder="Claim code, item or student..." autoComplete="off" />
                  </div>

                  <div className="fi-toolbar-field">
                    <label htmlFor="claim-status-filter">Claim status</label>
                    <select className="form-select" id="claim-status-filter">
                      <option value="">All statuses</option>
                      {claimStatuses.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="fi-results-bar" aria-live="polite">
                  <p>
                    Showing <strong id="claim-visible-count">{totalClaims}</strong> of {numberFormat(totalClaims)} claims
                  </p>
                  <button type="button" className="btn btn-sm btn-outline-secondary" id="reset-claim-filters">
                    Reset filters
                  </button>
                </div>

                <div className="fi-table-panel">
                  <div className="fi-table-wrap">
                    <table className="table fi-table">
                      <thead>
                        <tr>
                          <th scope="col">Claim</th>
                          <th scope="col">Item</th>
                          <th scope="col">Student</th>
                          <th scope="col">Submitted</th>
                          <th scope="col">Claim status</th>
                          <th scope="col">Pickup code</th>
                          <th scope="col">Action</th>
                        </tr>
                      </thead>
                      <tbody id="claims-table-body">
                        {claims.map((claim) => {
                          const claimCode = String(claim.kode_klaim ?? '');
                          const itemName = String(claim.nama_barang ?? '');
                          const studentName = String(claim.name_user ?? '');
                          const studentEmail = String(claim.email_kampus ?? '');
                          const claimStatus = String(claim.status_klaim ?? '');
                          const submittedAt = String(claim.created_at ?? '');
                          const pickupCode = String(claim.kode_pengambilan ?? '');
                          const searchText = [String(claim.id_claim ?? ''), claimCode, itemName, studentName, studentEmail, claimStatus].join(' ').toLowerCase();
                          return (
                            <tr key={claim.id_claim} data-search={searchText} data-status={claimStatus.toLowerCase()}>
                              <td data-label="Claim">
                                <span className="fi-cell-name">{claimCode !== '' ? claimCode : 'Claim #' + claim.id_claim}</span>
                                <span className="fi-cell-meta">Internal ID: #{Number(claim.id_claim)}</span>
                              </td>
                              <td data-label="Item">
                                <span className="fi-cell-name">{fiOr(itemName, 'Item unavailable')}</span>
                                <span className="fi-cell-meta">
                                  {claim.kode_laporan !== null && claim.kode_laporan !== undefined ? 'Report #' + Number(claim.kode_laporan) : 'No linked item'}
                                </span>
                              </td>
                              <td data-label="Student">
                                <span className="fi-cell-name">{fiOr(studentName, 'Unknown student')}</span>
                                <span className="fi-cell-meta">{studentEmail}</span>
                              </td>
                              <td data-label="Submitted">{fiDateTime(submittedAt)}</td>
                              <td data-label="Status">
                                <Badge status={claimStatus} />
                              </td>
                              <td data-label="Pickup code">{pickupCode !== '' ? <span className="fi-code">{pickupCode}</span> : <>&mdash;</>}</td>
                              <td data-label="Action">
                                <a href={`/admin/claim-detail?id=${Number(claim.id_claim)}`} className="btn btn-sm btn-outline-secondary">
                                  View details
                                </a>
                              </td>
                            </tr>
                          );
                        })}

                        <tr id="no-claim-results" hidden>
                          <td colSpan={7} data-label="">
                            <EmptyState title="No matching claims" text="Try another search term or reset the filters." mark="?" />
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </main>
      <Footer note="Claim requests / Admin workspace" />
      <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
    </>
  );
}
