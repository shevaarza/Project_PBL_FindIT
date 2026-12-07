import type { Metadata } from 'next';
import { Alert, AdminNav, EmptyState, Footer, PageHeader } from '@/components/ui';
import { BackupNowButton, RestoreNowButton } from '@/components/backup-widgets';
import { requireRole } from '@/lib/auth';
import { BackupConfig } from '@/lib/backup/config';
import { BackupManager } from '@/lib/backup/backup-manager';
import { RestoreManager } from '@/lib/backup/restore-manager';
import { date } from '@/lib/backup/time';
import { BackupBadge, fiBytes, fiWhen } from '@/lib/backup-ui';
import { generateCsrfToken } from '@/lib/csrf';
import { takeFlash } from '@/lib/flash';

export const metadata: Metadata = { title: 'Backup Management | FindIT Admin' };
export const dynamic = 'force-dynamic';

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export default async function BackupsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Admin only. Does not need the database, so it still opens when the database is gone.
  await requireRole('admin');

  const sp = await searchParams;
  const flash = await takeFlash<{ type: string; message: string }>('fi_flash');
  const restoreResult = await takeFlash<{ status: string; line: string }>('restore_result');

  const webEnabled = BackupConfig.bool('RESTORE_WEB_ENABLED', false);
  const dbName = BackupConfig.dbName();

  const candidates = await RestoreManager.candidates();

  // Only a file from our own list can be chosen; never a path typed by the user.
  let selected: Record<string, any> | null = null;
  if (webEnabled && sp.name !== undefined && sp.kind !== undefined && sp.source !== undefined) {
    selected = candidates.find((c) => c.kind === first(sp.kind) && c.name === first(sp.name) && c.source === first(sp.source)) ?? null;
  }

  const runs = await BackupManager.history(100);
  const state = await RestoreManager.targetState();
  const lastRestore = await RestoreManager.lastRestore();
  const s = await BackupManager.summary();
  const last = s.last_run;
  const csrf = await generateCsrfToken();

  return (
    <>
      <AdminNav active="backups" />
      <main className="fi-main" id="main">
        <div className="fi-container">
          <PageHeader
            eyebrow="Campus lost & found / Backup"
            title={
              <>
                Backup
                <br />
                <span>management.</span>
              </>
            }
            lead="Back up the database, restore it from a backup, and review every run."
            count={String(s.counts.total)}
            countLabel="Backup files"
          />

          {flash && <Alert type={flash.type} message={flash.message} autoHide />}
          {s.warnings.map((w: string, i: number) => (
            <Alert key={i} type="warning" message={w} />
          ))}

          <section className="fi-stat-grid" aria-label="Backup summary">
            <div className="fi-stat fi-stat--lime">
              <span className="fi-stat-value">{last ? fiWhen(last.finished_at ?? last.started_at ?? null) : '–'}</span>
              <span className="fi-stat-label">Last backup</span>
            </div>
            <div className="fi-stat fi-stat--lilac">
              <span className="fi-stat-value">{last ? <BackupBadge status={last.remote?.status ?? ''} /> : '–'}</span>
              <span className="fi-stat-label">Remote copy</span>
            </div>
            <div className="fi-stat fi-stat--clay">
              <span className="fi-stat-value">{fiBytes(s.counts.bytes)}</span>
              <span className="fi-stat-label">{Math.trunc(s.counts.daily)} backup file(s) kept</span>
            </div>
          </section>

          <section className="fi-action-grid" aria-label="Backup actions">
            <div className="fi-action-card">
              <h2>Process status</h2>
              <p>
                {s.running ? (
                  <>
                    <BackupBadge status="RUNNING" /> A backup or restore is running now.
                  </>
                ) : last ? (
                  <>
                    <BackupBadge status={last.status ?? ''} /> Last run: {fiWhen(last.started_at ?? null)} ({String(last.type ?? '')}).
                  </>
                ) : (
                  <>No backup has run yet.</>
                )}
              </p>
              <p className="small text-muted mb-1">Method: {s.engine === 'php' ? 'built-in engine (no pg_dump needed)' : 'pg_dump'}</p>
              <p className="small text-muted mb-0">
                Remote: {String(s.remote.description ?? (s.remote.configured ? 'configured' : 'not configured'))}
              </p>
            </div>

            <div className="fi-action-card">
              <h2>Backup now</h2>
              <p>Make a backup immediately. It is also made automatically by the scheduled task .</p>
              <form method="post" action="/api/admin/backups">
                <input type="hidden" name="csrf_token" value={csrf} />
                <input type="hidden" name="action" value="backup" />
                <BackupNowButton running={!!s.running} />
              </form>
            </div>
          </section>

          {restoreResult && <Alert type={restoreResult.status === 'SUCCESS' ? 'success' : 'danger'} message={restoreResult.line} />}

          {state.state === 'MISSING' && (
            <Alert
              type="warning"
              message={`The database "${dbName}" does not exist right now, so the website is offline. Choose a backup under "Restore data" below: it will create "${dbName}" again with the same settings from .env.`}
            />
          )}

          <section className="fi-action-grid" aria-label="Database state">
            <div className="fi-action-card">
              <h2>Database &quot;{dbName}&quot;</h2>
              <p>
                <BackupBadge status={state.state} /> {String(state.message)}
              </p>
              {lastRestore ? (
                <p className="mb-0">
                  <strong>Last restore:</strong> <BackupBadge status={String(lastRestore.status)} />{' '}
                  <span className="badge text-bg-light">{(lastRestore.channel ?? 'web') === 'terminal' ? 'Terminal' : 'Website'}</span>
                  <br />
                  <small className="text-muted">{RestoreManager.summaryLine(lastRestore)}</small>
                </p>
              ) : (
                <p className="small text-muted mb-0">No restore has been done yet.</p>
              )}
            </div>
          </section>

          {selected !== null && webEnabled && (
            <section aria-labelledby="confirm-heading">
              <div className="fi-section-head">
                <div>
                  <p className="fi-eyebrow mb-1">Confirm</p>
                  <h2 id="confirm-heading">Restore {selected.name}</h2>
                </div>
              </div>
              <Alert
                type="warning"
                message={`The current data will be replaced by this backup. Data entered after ${fiWhen(date('c', Number(selected.mtime)))} will not be in it. A safety copy of the current data is saved as a backup file first.`}
              />
              <form method="post" action="/api/admin/backups" className="fi-table-panel p-3" autoComplete="off">
                <input type="hidden" name="csrf_token" value={csrf} />
                <input type="hidden" name="action" value="restore" />
                <input type="hidden" name="kind" value={selected.kind} />
                <input type="hidden" name="name" value={selected.name} />
                <input type="hidden" name="source" value={selected.source} />
                <label htmlFor="confirm" className="form-label">
                  Type the database name <strong>{dbName}</strong> to confirm
                </label>
                <input className="form-control mb-1" id="confirm" name="confirm" required placeholder={dbName} autoComplete="off" spellCheck={false} />
                <p className="small text-muted mb-3">This is not a password. Just type the database name shown above ({dbName}).</p>
                <RestoreNowButton />{' '}
                <a className="btn btn-outline-secondary" href="/admin/backups#restore">
                  Cancel
                </a>
              </form>
            </section>
          )}

          <section id="restore" aria-labelledby="files-heading">
            <div className="fi-section-head">
              <div>
                <p className="fi-eyebrow mb-1">Backups</p>
                <h2 id="files-heading">Restore data</h2>
              </div>
            </div>
            {!webEnabled && (
              <Alert type="info" message="Restoring from this page is switched off (RESTORE_WEB_ENABLED=false). Use the command line, or enable it in .env." />
            )}
            {candidates.length === 0 ? (
              <div className="fi-empty-boxed">
                <EmptyState title="No backup files" text='Press "Backup Now" above to make the first one.' />
              </div>
            ) : (
              <div className="fi-table-panel">
                <div className="fi-table-wrap">
                  <table className="table fi-table">
                    <thead>
                      <tr>
                        <th scope="col">File</th>
                        <th scope="col">Time</th>
                        <th scope="col">Where</th>
                        <th scope="col">Size</th>
                        <th scope="col">Validation</th>
                        <th scope="col">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {candidates.map((c) => (
                        <tr key={`${c.kind}/${c.name}/${c.source}`}>
                          <td data-label="File">
                            <span className="fi-cell-name">{c.kind + '/' + c.name}</span>
                            {(c.type ?? '') === 'pre-restore' && (
                              <>
                                <br />
                                <small className="text-muted">Safety copy made automatically before a restore</small>
                              </>
                            )}
                          </td>
                          <td data-label="Time">{fiWhen(date('c', Number(c.mtime)))}</td>
                          <td data-label="Where">{c.source === 'remote' ? 'Supabase Storage' : 'This computer (old copy)'}</td>
                          <td data-label="Size">{fiBytes(c.size)}</td>
                          <td data-label="Validation">
                            <BackupBadge status={c.validation} />
                          </td>
                          <td data-label="Action">
                            {webEnabled ? (
                              <a
                                className="btn btn-sm btn-outline-secondary"
                                href={`/admin/backups?restore=1&${new URLSearchParams({ kind: c.kind, name: c.name, source: c.source }).toString()}`}
                              >
                                Restore
                              </a>
                            ) : (
                              <>–</>
                            )}{' '}
                            {c.source === 'remote' && (
                              <form method="post" action="/admin/backup-download" className="d-inline">
                                <input type="hidden" name="csrf_token" value={csrf} />
                                <input type="hidden" name="kind" value={c.kind} />
                                <input type="hidden" name="name" value={c.name} />
                                <button type="submit" className="btn btn-sm btn-outline-secondary" title="Download this backup file to your computer">
                                  Download
                                </button>
                              </form>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>

          <section id="export" aria-labelledby="export-heading">
            <div className="fi-section-head">
              <div>
                <p className="fi-eyebrow mb-1">Manual extra</p>
                <h2 id="export-heading">Extract history data </h2>
              </div>
            </div>
            <div className="fi-table-panel p-3">
              <p className="small text-muted">
                Backups live only in Supabase. When you need a copy on your own computer, download a backup file with the <strong>Download</strong>{' '}
                button above, or export the readable history of item reports and claims here (CSV, opens in Excel).
              </p>
              <form method="get" action="/admin/export" className="row g-2 align-items-end">
                <div className="col-12 col-md-3">
                  <label className="form-label" htmlFor="exp-type">
                    Data
                  </label>
                  <select className="form-select" id="exp-type" name="type">
                    <option value="items">Item reports</option>
                    <option value="claims">Claims</option>
                  </select>
                </div>
                <div className="col-6 col-md-3">
                  <label className="form-label" htmlFor="exp-from">
                    From
                  </label>
                  <input className="form-control" type="date" id="exp-from" name="from" />
                </div>
                <div className="col-6 col-md-3">
                  <label className="form-label" htmlFor="exp-to">
                    Until
                  </label>
                  <input className="form-control" type="date" id="exp-to" name="to" />
                </div>
                <div className="col-12 col-md-3">
                  <button type="submit" className="btn btn-primary w-100">
                    Export CSV
                  </button>
                </div>
              </form>
            </div>
          </section>

          <section id="history" aria-labelledby="history-heading">
            <div className="fi-section-head">
              <div>
                <p className="fi-eyebrow mb-1">Log</p>
                <h2 id="history-heading">Runs</h2>
              </div>
            </div>
            {runs.length === 0 ? (
              <div className="fi-empty-boxed">
                <EmptyState title="No backups yet" text='Press "Backup Now" on the Backup Management page.' />
              </div>
            ) : (
              <div className="fi-table-panel">
                <div className="fi-table-wrap">
                  <table className="table fi-table">
                    <thead>
                      <tr>
                        <th scope="col">File</th>
                        <th scope="col">Time</th>
                        <th scope="col">Type</th>
                        <th scope="col">Size</th>
                        <th scope="col">Result</th>
                        <th scope="col">Validation</th>
                        <th scope="col">Remote</th>
                        <th scope="col">Restore</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.map((r) => {
                        const restores: Record<string, any>[] = r.restores ?? [];
                        const lastOne = restores.length ? restores[restores.length - 1] : null;
                        const channel = lastOne ? lastOne.channel ?? (String(lastOne.by ?? '').startsWith('cli:') ? 'terminal' : 'web') : 'web';
                        return (
                          <tr key={r.id}>
                            <td data-label="File">
                              <span className="fi-cell-name">{String(r.file ?? '').split('/').pop() || '–'}</span>
                              {r.error && (
                                <>
                                  <br />
                                  <small className="text-muted">{String(r.error)}</small>
                                </>
                              )}
                            </td>
                            <td data-label="Time">{fiWhen(r.started_at ?? null)}</td>
                            <td data-label="Type">{(r.type ?? '') === 'pre-restore' ? 'Safety copy' : String(r.type ?? '')}</td>
                            <td data-label="Size">{r.size !== undefined && r.size !== null ? fiBytes(r.size) : '–'}</td>
                            <td data-label="Result">
                              <BackupBadge status={r.status ?? ''} />
                            </td>
                            <td data-label="Validation">
                              <BackupBadge status={r.validation?.status ?? 'NOT_RUN'} />
                            </td>
                            <td data-label="Remote">
                              <BackupBadge status={r.remote?.status ?? ''} />
                            </td>
                            <td data-label="Restore">
                              {lastOne ? (
                                <>
                                  <BackupBadge status={String(lastOne.status ?? 'SUCCESS')} />
                                  <small className="text-muted d-block">
                                    {channel === 'terminal' ? 'Terminal' : 'Website'}, {fiWhen(String(lastOne.at ?? ''))}
                                  </small>
                                </>
                              ) : (
                                <>–</>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        </div>
      </main>
      <Footer note="Admin workspace" />
    </>
  );
}
