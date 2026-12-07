import { currentUser } from '@/lib/auth';
import { verifyCsrfToken } from '@/lib/csrf';
import { setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';
import { BackupConfig } from '@/lib/backup/config';
import { BackupManager } from '@/lib/backup/backup-manager';
import { RestoreManager } from '@/lib/backup/restore-manager';
import { date } from '@/lib/backup/time';
import { fiAdminLabel } from '@/lib/backup-ui';
import { resetDbPool } from '@/lib/db';
import { clearSession } from '@/lib/session';

export const maxDuration = 3600;

// Backup Now and Restore (POST target of admin/backups.php). Works without the database.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return redirectTo('/login');
  if (user.role !== 'admin') return new Response('You do not have permission to access this page.', { status: 403 });

  const form = await readForm(req);
  const action = field(form, 'action') || 'backup';

  if (action === 'backup') {
    if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
      await setFlash('fi_flash', { type: 'danger', message: 'The form expired. Please try again.' });
    } else {
      try {
        const result = await BackupManager.run('manual', { trigger: 'dashboard', by: await fiAdminLabel() });
        const status = String(result.status ?? 'FAILED');
        if (status === 'BUSY') {
          await setFlash('fi_flash', { type: 'warning', message: 'Another backup or restore is running. Try again in a moment.' });
        } else if (status === 'SUCCESS') {
          await setFlash('fi_flash', { type: 'success', message: 'Backup finished: the file is stored in Supabase Storage and the run is saved in Supabase.' });
        } else if (status === 'PARTIAL_SUCCESS') {
          await setFlash('fi_flash', { type: 'warning', message: 'The backup was made, but the copy in Supabase Storage is not complete. See the history below.' });
        } else {
          await setFlash('fi_flash', { type: 'danger', message: 'The backup failed. See the history below for the reason.' });
        }
      } catch (e) {
        console.error('[FindIT] Backup Now failed: ' + (e as Error).message);
        await setFlash('fi_flash', { type: 'danger', message: 'The backup could not be started. Check logs/backup.log.' });
      }
    }
    return redirectTo('/admin/backups');
  }

  if (action === 'restore') {
    if (!BackupConfig.bool('RESTORE_WEB_ENABLED', false)) return redirectTo('/admin/backups#restore');

    const kind = field(form, 'kind');
    const name = field(form, 'name');
    const source = field(form, 'source');
    const back = '/admin/backups?' + new URLSearchParams({ restore: '1', kind, name, source }).toString() + '#restore';
    const showResult = async (status: string, error: string, rec?: Record<string, any>) => {
      const line = RestoreManager.summaryLine({ ...(rec ?? { status, error }), channel: 'web', finished_at: rec?.finished_at ?? date('c') });
      await setFlash('restore_result', { status, line });
    };

    // Only a file from our own list can be chosen; never a path typed by the user.
    let selected: Record<string, any> | null = null;
    for (const c of await RestoreManager.candidates()) {
      if (c.kind === kind && c.name === name && c.source === source) {
        selected = c;
        break;
      }
    }
    if (selected === null) {
      await showResult('FAILED', 'That backup file is not in the list any more. Reload the page and choose it again.');
      return redirectTo('/admin/backups#restore');
    }

    if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
      await showResult('FAILED', 'The form expired. Please try again.');
      return redirectTo(back);
    }

    const result = await RestoreManager.restoreMain({
      kind: selected.kind,
      name: selected.name,
      source: selected.source,
      by: await fiAdminLabel(),
      confirm: field(form, 'confirm'),
    });

    // The restored data may not contain this session's account, and the emergency session can only
    // open this page. So after a successful restore the person signs out and goes to the sign-in page.
    if ((result.status ?? '') === 'SUCCESS') {
      await resetDbPool();
      await clearSession();
      return redirectTo('/login?restored=1');
    }
    await showResult(String(result.status ?? 'FAILED'), String(result.error ?? ''), result);
    return redirectTo(back);
  }

  return redirectTo('/admin/backups');
}
