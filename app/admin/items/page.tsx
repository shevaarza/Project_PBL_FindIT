import type { Metadata } from 'next';
import { AdminNav, Alert, Badge, EmptyState, Footer, PageHeader } from '@/components/ui';
import { requireRole } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { db } from '@/lib/db';
import { fiDate, fiOr, numberFormat } from '@/lib/format';

export const metadata: Metadata = { title: 'Manage items | FindIT Admin' };
export const dynamic = 'force-dynamic';

const SCRIPT = `
    document.addEventListener('DOMContentLoaded', function() {
        const searchInput = document.getElementById('item-search');
        const categoryFilter = document.getElementById('category-filter');
        const statusFilter = document.getElementById('status-filter');
        const resetButton = document.getElementById('reset-filters');
        const visibleCount = document.getElementById('visible-count');
        const noResultsRow = document.getElementById('no-filter-results');
        const itemRows = Array.from(
            document.querySelectorAll('#items-table-body tr[data-search]')
        );

        if (!searchInput || !categoryFilter || !statusFilter || !visibleCount) {
            return;
        }

        function filterItems() {
            const searchTerm = searchInput.value.trim().toLowerCase();
            const selectedCategory = categoryFilter.value.toLowerCase();
            const selectedStatus = statusFilter.value.toLowerCase();
            let visibleItems = 0;

            itemRows.forEach(function(row) {
                const searchableText = row.dataset.search || '';
                const category = (row.dataset.category || '').toLowerCase();
                const status = (row.dataset.status || '').toLowerCase();

                const matchesSearch = searchableText.includes(searchTerm);
                const matchesCategory = selectedCategory === '' || category === selectedCategory;
                const matchesStatus = selectedStatus === '' || status === selectedStatus;
                const shouldShow = matchesSearch && matchesCategory && matchesStatus;

                row.hidden = !shouldShow;

                if (shouldShow) {
                    visibleItems++;
                }
            });

            visibleCount.textContent = visibleItems;

            if (noResultsRow) {
                noResultsRow.hidden = visibleItems !== 0;
            }
        }

        searchInput.addEventListener('input', filterItems);
        categoryFilter.addEventListener('change', filterItems);
        statusFilter.addEventListener('change', filterItems);

        resetButton.addEventListener('click', function() {
            searchInput.value = '';
            categoryFilter.value = '';
            statusFilter.value = '';
            filterItems();
            searchInput.focus();
        });
    });
`;

const natSort = (list: string[]) => list.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));

export default async function AdminItemsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // only admins can access this page.
  await requireRole('admin');

  const sp = await searchParams;
  const flag = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : sp[k]) === '1';
  let successMessage = '';
  if (flag('updated')) successMessage = 'Item report updated successfully.';
  else if (flag('created')) successMessage = 'Item report created successfully.';

  let items: Record<string, any>[] = [];
  let categories: string[] = [];
  let errorMessage = '';

  try {
    // load item reports with their category and reporter names.
    const rows = await db.all(`
      SELECT i.kode_laporan, i.nama_barang, i.status_barang, i.tanggal_ditemukan, i.detail_lokasi,
             c.name_category, u.name_user
      FROM public.item AS i
      LEFT JOIN public.category AS c ON i.id_kategori = c.id_category
      LEFT JOIN public."User" AS u ON i.id_user_pelapor = u.id_user
      ORDER BY i.created_at DESC
    `);
    items = Crypto.decryptRows(rows);
    // build the category filter from categories actually in use.
    categories = natSort([...new Set(items.map((i) => String(i.name_category ?? '')).filter((c) => c !== ''))]);
  } catch (e) {
    // keep technical database details in the server log.
    console.error('Manage Items error: ' + (e as Error).message);
    errorMessage = 'Unable to load item reports. Please try again later.';
  }

  const totalItems = items.length;

  // Collect the statuses that exist so the status filter only shows useful options.
  const statuses = natSort([...new Set(items.map((r) => String(r.status_barang ?? '').trim()).filter((s) => s !== ''))]);

  return (
    <>
      <AdminNav active="items" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <PageHeader
            eyebrow="Campus lost & found / 01"
            title={
              <>
                Manage
                <br />
                <span>items.</span>
              </>
            }
            lead="Every item has a story. Keep track of reported belongings and help them find their way back."
            count={numberFormat(totalItems)}
            countLabel="Total reports"
          />

          <section aria-labelledby="item-reports-heading">
            <div className="fi-section-head">
              <div>
                <p className="fi-eyebrow mb-1">The inventory</p>
                <h2 id="item-reports-heading">Item reports</h2>
              </div>
              <a href="/admin/add-item" className="btn btn-primary">
                + Add item
              </a>
            </div>

            {errorMessage !== '' ? (
              <Alert type="danger" message={errorMessage} />
            ) : (
              <>
                {successMessage !== '' && <Alert type="success" message={successMessage} autoHide />}

                {totalItems === 0 ? (
                  <div className="fi-empty-boxed">
                    <EmptyState
                      title="No item reports yet"
                      text="When an item is reported, its information will appear here."
                      action={
                        <a href="/admin/add-item" className="btn btn-primary">
                          Add the first item
                        </a>
                      }
                    />
                  </div>
                ) : (
                  <>
                    <div className="fi-toolbar">
                      <div className="fi-toolbar-field">
                        <label htmlFor="item-search">Search items</label>
                        <input type="search" className="form-control" id="item-search" placeholder="Name, location, reporter or ID..." autoComplete="off" />
                      </div>

                      <div className="fi-toolbar-field">
                        <label htmlFor="category-filter">Category</label>
                        <select className="form-select" id="category-filter">
                          <option value="">All categories</option>
                          {categories.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="fi-toolbar-field">
                        <label htmlFor="status-filter">Status</label>
                        <select className="form-select" id="status-filter">
                          <option value="">All statuses</option>
                          {statuses.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="fi-results-bar" aria-live="polite">
                      <p>
                        Showing <strong id="visible-count">{totalItems}</strong> of {numberFormat(totalItems)} reports
                      </p>
                      <button type="button" className="btn btn-sm btn-outline-secondary" id="reset-filters">
                        Reset filters
                      </button>
                    </div>

                    <div className="fi-table-panel">
                      <div className="fi-table-wrap">
                        <table className="table fi-table">
                          <thead>
                            <tr>
                              <th scope="col">Report</th>
                              <th scope="col">Item</th>
                              <th scope="col">Category</th>
                              <th scope="col">Location</th>
                              <th scope="col">Reporter</th>
                              <th scope="col">Date found</th>
                              <th scope="col">Status</th>
                              <th scope="col">Action</th>
                            </tr>
                          </thead>
                          <tbody id="items-table-body">
                            {items.map((item) => {
                              const reportId = String(item.kode_laporan);
                              const itemName = String(item.nama_barang ?? '');
                              const categoryName = String(item.name_category ?? '');
                              const location = String(item.detail_lokasi ?? '');
                              const reporter = String(item.name_user ?? '');
                              const status = String(item.status_barang ?? '');
                              const dateFound = String(item.tanggal_ditemukan ?? '');
                              const searchText = [reportId, itemName, categoryName, location, reporter, status, dateFound].join(' ').toLowerCase();
                              return (
                                <tr key={reportId} data-search={searchText} data-category={categoryName} data-status={status}>
                                  <td data-label="Report">
                                    <span className="fi-code">#{Number(item.kode_laporan)}</span>
                                  </td>
                                  <td data-label="Item">
                                    <span className="fi-cell-name">{itemName}</span>
                                  </td>
                                  <td data-label="Category">
                                    <span className="fi-chip">{fiOr(categoryName, 'Uncategorized')}</span>
                                  </td>
                                  <td data-label="Location">{fiOr(location, 'Not specified')}</td>
                                  <td data-label="Reporter">{fiOr(reporter, 'Unknown')}</td>
                                  <td data-label="Date found">{fiDate(dateFound)}</td>
                                  <td data-label="Status">
                                    <Badge status={status} fallback="Unknown" />
                                  </td>
                                  <td data-label="Action">
                                    <a href={`/admin/edit-item?id=${Number(item.kode_laporan)}`} className="btn btn-sm btn-outline-secondary">
                                      Edit
                                    </a>
                                  </td>
                                </tr>
                              );
                            })}

                            <tr id="no-filter-results" hidden>
                              <td colSpan={8} data-label="">
                                <EmptyState title="No matching items" text="Try another search term or reset the filters." mark="?" />
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        </div>
      </main>
      <Footer note="Built for the IT student community." />
      <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
    </>
  );
}
