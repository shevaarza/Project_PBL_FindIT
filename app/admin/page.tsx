import type { Metadata } from 'next';
import { AdminNav, Alert, Footer, Icon, PageHeader } from '@/components/ui';
import { collectAlerts, renderAlertItem } from '@/lib/admin-alerts';
import { requireRole } from '@/lib/auth';
import { db } from '@/lib/db';
import { numberFormat } from '@/lib/format';

export const metadata: Metadata = { title: 'Admin dashboard | FindIT' };
export const dynamic = 'force-dynamic';

export default async function AdminDashboardPage() {
  // only admin can access this dashboard
  const admin = await requireRole('admin');

  // Live alerts for the "Needs attention" panel (claims waiting, new reports, backup problems).
  let alerts: Awaited<ReturnType<typeof collectAlerts>> = [];
  try {
    alerts = await collectAlerts();
  } catch (e) {
    console.error('[FindIT] Dashboard alerts error: ' + (e as Error).message);
  }

  // Load the numbers shown on the dashboard cards.
  let stats: { items: number | null; available: number | null; pending: number | null; approved: number | null } = {
    items: null,
    available: null,
    pending: null,
    approved: null,
  };
  let statsError = false;
  try {
    const row = await db.one(`
      SELECT
        (SELECT COUNT(*) FROM public.item) AS items,
        (SELECT COUNT(*) FROM public.item WHERE status_barang = 'Found') AS available,
        (SELECT COUNT(*) FROM public.claim WHERE status_klaim = 'Pending Verification') AS pending,
        (SELECT COUNT(*) FROM public.claim WHERE status_klaim = 'Approved') AS approved
    `);
    if (row) {
      stats = { items: Number(row.items), available: Number(row.available), pending: Number(row.pending), approved: Number(row.approved) };
    }
  } catch (e) {
    console.error('[FindIT] Dashboard statistics error: ' + (e as Error).message);
    statsError = true;
  }

  const show = (v: number | null) => (v === null ? '–' : numberFormat(v));
  const alertsHtml = alerts.map((a) => renderAlertItem(a, 'card')).join('');

  return (
    <>
      <AdminNav active="dashboard" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <PageHeader
            eyebrow="Campus lost & found / Admin"
            title={
              <>
                Admin
                <br />
                <span>dashboard.</span>
              </>
            }
            lead={'Welcome back, ' + (admin.name ?? 'Administrator') + '. Manage reported items and review student claims.'}
          />

          {statsError && <Alert type="warning" message="The statistics could not be loaded right now. You can still use the links below." />}

          <section className="fi-attention" aria-labelledby="fi-attention-title">
            <h2 className="fi-attention-title" id="fi-attention-title">
              Needs attention
            </h2>
            {alerts.length === 0 ? (
              <div className="fi-attention-clear" role="status">
                <Icon name="shield-check" size={28} />
                <div>
                  <strong>All clear</strong>
                  <span>No claims are waiting and nothing needs your attention right now.</span>
                </div>
              </div>
            ) : (
              <ul className="fi-notif-list fi-notif-list--page" dangerouslySetInnerHTML={{ __html: alertsHtml }} />
            )}
          </section>

          <section className="fi-stat-grid" aria-label="Summary">
            <div className="fi-stat fi-stat--lime">
              <span className="fi-stat-value">{show(stats.pending)}</span>
              <span className="fi-stat-label">Claims to review</span>
            </div>
            <div className="fi-stat">
              <span className="fi-stat-value">{show(stats.available)}</span>
              <span className="fi-stat-label">Items available</span>
            </div>
            <div className="fi-stat fi-stat--lilac">
              <span className="fi-stat-value">{show(stats.items)}</span>
              <span className="fi-stat-label">Total item reports</span>
            </div>
            <div className="fi-stat fi-stat--clay">
              <span className="fi-stat-value">{show(stats.approved)}</span>
              <span className="fi-stat-label">Claims approved</span>
            </div>
          </section>

          <section className="fi-action-grid" aria-label="Admin shortcuts">
            <div className="fi-action-card">
              <h2>Manage items</h2>
              <p>Review, add, and edit items reported by students.</p>
              <a href="/admin/items" className="btn btn-primary">
                View items
              </a>
            </div>

            <div className="fi-action-card">
              <h2>Manage claims</h2>
              <p>Review claim requests, compare the evidence with the original report, and approve or reject.</p>
              <a href="/admin/claims" className="btn btn-primary">
                View claims{stats.pending ? ' (' + Number(stats.pending) + ' waiting)' : ''}
              </a>
            </div>
          </section>
        </div>
      </main>
      <Footer note="Admin workspace" />
    </>
  );
}
