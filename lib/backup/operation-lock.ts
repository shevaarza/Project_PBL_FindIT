import fs from 'node:fs';
import { BackupConfig } from './config';
import { date } from './time';

/**
 * Only ONE backup or restore may run at a time. The lock file holds the PID of the running process;
 * a lock whose process no longer exists is a leftover of a crash and is taken over, so a crash can
 * never block backups forever (PHP used flock for the same purpose).
 */
export class OperationLock {
  private constructor(private lockPath: string, private infoPath: string) {}

  private static alive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid < 1) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  }

  private static holder(lockPath: string): number {
    try {
      return parseInt(fs.readFileSync(lockPath, 'utf8').trim(), 10);
    } catch {
      return 0;
    }
  }

  static acquire(operation: string, runId: string | null = null): OperationLock | null {
    let dir: string;
    try {
      dir = BackupConfig.dir('logs');
    } catch {
      return null;
    }
    const lockPath = dir + '/operation.lock';
    const infoPath = dir + '/operation.json';

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(lockPath, 'wx', 0o600);
        fs.writeSync(fd, String(process.pid));
        fs.closeSync(fd);
        try {
          fs.writeFileSync(infoPath, JSON.stringify({ operation, run_id: runId, pid: process.pid, started_at: date('c') }));
        } catch {
          /* info is only for display */
        }
        return new OperationLock(lockPath, infoPath);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return null;
        const pid = OperationLock.holder(lockPath);
        if (pid !== process.pid && OperationLock.alive(pid)) return null;
        // Leftover of a crashed run (or of this same process): take it over.
        try {
          fs.unlinkSync(lockPath);
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  release(): void {
    try { fs.unlinkSync(this.infoPath); } catch { /* ignore */ }
    try { fs.unlinkSync(this.lockPath); } catch { /* ignore */ }
  }

  /** Details of the running operation, or null when nothing is running. */
  static running(): Record<string, any> | null {
    let dir: string;
    try {
      dir = BackupConfig.dir('logs');
    } catch {
      return null;
    }
    const lockPath = dir + '/operation.lock';
    const infoPath = dir + '/operation.json';
    if (!fs.existsSync(lockPath)) {
      try { fs.unlinkSync(infoPath); } catch { /* ignore */ }
      return null;
    }
    const pid = OperationLock.holder(lockPath);
    if (!OperationLock.alive(pid)) {
      // Nobody holds it: any leftover info file is from a crashed run.
      try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
      try { fs.unlinkSync(infoPath); } catch { /* ignore */ }
      return null;
    }
    try {
      const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
      return info && typeof info === 'object' ? info : { operation: 'unknown' };
    } catch {
      return { operation: 'unknown' };
    }
  }
}
