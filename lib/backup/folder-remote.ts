import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BackupConfig } from './config';
import { RemoteFactory, RemoteFileInfo, RemoteStorage } from './remote-storage';

/** Remote copy into another folder (USB drive, network share, synced cloud folder). */
export class FolderRemote implements RemoteStorage {
  private root: string;

  constructor(root: string) {
    this.root = root.replace(/[\\/]+$/, '');

    // A "second copy" in the same folder as the first one protects nothing.
    const local = BackupConfig.baseDir();
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/';
    const real = (p: string) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return p;
      }
    };
    const localReal = real(local);
    const remoteReal = real(this.root);
    if (norm(remoteReal).startsWith(norm(localReal)) || norm(localReal).startsWith(norm(remoteReal))) {
      throw new Error('REMOTE_FOLDER_PATH must be a different place from BACKUP_DIR.');
    }
  }

  name(): string {
    return 'folder';
  }

  describe(): string {
    return 'Folder ' + this.root;
  }

  private dir(kind: string): string {
    if (!RemoteFactory.safeKind(kind)) throw new Error('Invalid backup kind.');
    const dir = this.root + '/' + kind;
    if (!fs.existsSync(dir)) {
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      } catch {
        if (!fs.existsSync(dir)) throw new Error('The remote folder could not be created.');
      }
    }
    return dir;
  }

  async upload(localPath: string, remoteName: string, kind: string): Promise<void> {
    RemoteFactory.assertValid(remoteName, kind);
    const dir = this.dir(kind);

    // Copy under a temporary name first, so a half-copied file is never mistaken for a backup.
    const tmp = dir + '/.' + remoteName + '.part';
    try {
      fs.copyFileSync(localPath, tmp);
    } catch {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw new Error('Copying to the remote folder failed.');
    }

    const target = dir + '/' + remoteName;
    try {
      fs.renameSync(tmp, target);
    } catch {
      try { fs.unlinkSync(target); } catch { /* ignore */ }
      try {
        fs.renameSync(tmp, target);
      } catch {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw new Error('Finishing the remote copy failed.');
      }
    }
  }

  async stat(remoteName: string, kind: string): Promise<{ size: number; sha256: string } | null> {
    RemoteFactory.assertValid(remoteName, kind);
    const p = this.dir(kind) + '/' + remoteName;
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return null;
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(p));
    return { size: fs.statSync(p).size, sha256: hash.digest('hex') };
  }

  async listFiles(kind: string): Promise<RemoteFileInfo[]> {
    const dir = this.dir(kind);
    const files: RemoteFileInfo[] = [];
    for (const name of fs.readdirSync(dir)) {
      if (!/^findit_.*\.dump$/.test(name) || !RemoteFactory.safeName(name)) continue;
      const st = fs.statSync(path.join(dir, name));
      files.push({ name, size: st.size, mtime: Math.floor(st.mtimeMs / 1000) });
    }
    return files;
  }

  async download(remoteName: string, kind: string, localPath: string): Promise<void> {
    RemoteFactory.assertValid(remoteName, kind);
    const p = this.dir(kind) + '/' + remoteName;
    try {
      if (!fs.statSync(p).isFile()) throw new Error('x');
      fs.copyFileSync(p, localPath);
    } catch {
      throw new Error('The remote file could not be copied.');
    }
  }

  async delete(remoteName: string, kind: string): Promise<void> {
    RemoteFactory.assertValid(remoteName, kind);
    const dir = this.dir(kind);
    try { fs.unlinkSync(dir + '/' + remoteName); } catch { /* ignore */ }
    try { fs.unlinkSync(dir + '/' + remoteName + '.sha256'); } catch { /* ignore */ }
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      const dir = this.dir('daily');
      const probe = dir + '/.write-test-' + crypto.randomBytes(3).toString('hex');
      try {
        fs.writeFileSync(probe, 'ok');
      } catch {
        return { ok: false, message: 'The remote folder is not writable.' };
      }
      try { fs.unlinkSync(probe); } catch { /* ignore */ }
      return { ok: true, message: 'The remote folder is reachable and writable.' };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
}
