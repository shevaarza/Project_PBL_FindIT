import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { currentUser } from '@/lib/auth';
import { verifyCsrfToken } from '@/lib/csrf';
import { setFlash } from '@/lib/flash';
import { field, readForm, redirectTo } from '@/lib/http';
import { BackupConfig } from '@/lib/backup/config';
import { BackupStore } from '@/lib/backup/backup-store';
import { RemoteFactory } from '@/lib/backup/remote-storage';
import { RestoreManager } from '@/lib/backup/restore-manager';
import { fiAdminLabel } from '@/lib/backup-ui';

export const maxDuration = 3600;

// Manual extra: an admin downloads a backup file from Supabase Storage to their own computer.
// Nothing is stored locally by the system itself; the file is streamed and the temp copy removed.
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return redirectTo('/login');
  if (user.role !== 'admin') return new Response('You do not have permission to access this page.', { status: 403 });

  const form = await readForm(req);
  if (!(await verifyCsrfToken(field(form, 'csrf_token')))) {
    await setFlash('fi_flash', { type: 'danger', message: 'The form expired. Please try again.' });
    return redirectTo('/admin/backups#restore');
  }

  const kind = field(form, 'kind');
  const name = field(form, 'name');
  let tmp: string | null = null;

  try {
    // Only a file that really is in our own list can be downloaded.
    let found: Record<string, any> | null = null;
    for (const c of await RestoreManager.candidates()) {
      if (c.kind === kind && c.name === name && c.source === 'remote') {
        found = c;
        break;
      }
    }
    if (found === null) throw new Error('That backup file is not in Supabase Storage any more.');

    const driver = RemoteFactory.create()!;
    tmp = BackupConfig.dir('tmp') + '/download_' + crypto.randomBytes(6).toString('hex') + '.dump';
    await driver.download(name, kind, tmp);

    BackupStore.log('backup', 'info', 'backup_downloaded', { file: kind + '/' + name, by: await fiAdminLabel() });

    const file = tmp;
    const size = fs.statSync(file).size;
    const stream = fs.createReadStream(file);
    const cleanup = () => {
      try { fs.unlinkSync(file); } catch { /* ignore */ }
    };
    stream.on('close', cleanup);
    stream.on('error', cleanup);
    tmp = null; // removed when the stream is closed

    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="' + name + '"',
        'Content-Length': String(size),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (e) {
    console.error('[FindIT] Backup download failed: ' + (e as Error).message);
    if (tmp !== null) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
    await setFlash('fi_flash', { type: 'danger', message: (e as Error).message });
    return redirectTo('/admin/backups#restore');
  }
}
