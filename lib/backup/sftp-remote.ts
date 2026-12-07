import fs from 'node:fs';
import { BackupConfig } from './config';
import { BackupStore } from './backup-store';
import { ProcessResult, ProcessRunner } from './process-runner';
import { RemoteFactory, RemoteFileInfo, RemoteStorage } from './remote-storage';

/**
 * Remote copy to a Linux server over SSH, using the OpenSSH "ssh" and "scp" programs.
 * Login must work without a password prompt, i.e. with an SSH key.
 * Recommended: a dedicated account that can only write into its own backup folder.
 */
export class SftpRemote implements RemoteStorage {
  private host: string;
  private port: number;
  private user: string;
  private dir: string;
  private keyFile: string;
  private knownHosts: string;

  constructor(host: string, port: number, user: string, dir: string, keyFile = '', knownHosts = '') {
    // Everything below ends up in a command on the server, so keep it strictly plain.
    if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) throw new Error('REMOTE_SFTP_HOST is not a valid host name.');
    if (!/^[A-Za-z0-9._-]{1,32}$/.test(user)) throw new Error('REMOTE_SFTP_USER is not valid.');
    if (!/^[A-Za-z0-9._/-]{1,150}$/.test(dir) || dir.includes('..')) {
      throw new Error('REMOTE_SFTP_DIR may only contain letters, digits, . _ - and /.');
    }
    if (port < 1 || port > 65535) throw new Error('REMOTE_SFTP_PORT is not valid.');
    if (keyFile !== '' && !(fs.existsSync(keyFile) && fs.statSync(keyFile).isFile())) throw new Error('REMOTE_SFTP_KEY was not found.');

    this.host = host;
    this.port = port;
    this.user = user;
    this.dir = dir.replace(/\/+$/, '');
    this.keyFile = keyFile;
    this.knownHosts = knownHosts;
  }

  static fromEnv(): SftpRemote {
    const host = BackupConfig.env('REMOTE_SFTP_HOST');
    const user = BackupConfig.env('REMOTE_SFTP_USER');
    if (host === '' || user === '') throw new Error('REMOTE_SFTP_HOST and REMOTE_SFTP_USER must be set in .env.');
    return new SftpRemote(
      host,
      BackupConfig.int('REMOTE_SFTP_PORT', 22, 1, 65535),
      user,
      BackupConfig.env('REMOTE_SFTP_DIR', 'findit-backups'),
      BackupConfig.env('REMOTE_SFTP_KEY'),
      BackupConfig.env('REMOTE_SFTP_KNOWN_HOSTS'),
    );
  }

  name(): string {
    return 'sftp';
  }

  describe(): string {
    return 'SFTP ' + this.user + '@' + this.host + ':' + this.dir;
  }

  // ------------------------------------------------------------- plumbing

  private options(portFlag: string): string[] {
    const opts = [
      portFlag, String(this.port),
      '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=15',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
    ];
    if (this.keyFile !== '') opts.push('-i', this.keyFile, '-o', 'IdentitiesOnly=yes');
    if (this.knownHosts !== '') opts.push('-o', 'UserKnownHostsFile=' + this.knownHosts);
    return opts;
  }

  /** Run one command on the server. Arguments are validated, then single-quoted. */
  private ssh(remoteCommand: string, timeout = 120): Promise<ProcessResult> {
    return ProcessRunner.run([BackupConfig.tool('ssh'), ...this.options('-p'), this.user + '@' + this.host, remoteCommand], {}, timeout);
  }

  private scp(from: string, to: string, timeout = 900): Promise<ProcessResult> {
    return ProcessRunner.run([BackupConfig.tool('scp'), ...this.options('-P'), from, to], {}, timeout);
  }

  private remotePath(kind: string, name = ''): string {
    RemoteFactory.assertValid(name === '' ? 'findit_x.dump' : name, kind);
    return this.dir + '/' + kind + (name !== '' ? '/' + name : '');
  }

  private fail(what: string, result: ProcessResult): Error {
    BackupStore.log('backup', 'error', 'sftp_failed', {
      step: what,
      exit: result.exit,
      detail: ProcessRunner.redact(result.stderr, []),
    });
    return new Error('The SFTP step "' + what + '" failed.');
  }

  // ----------------------------------------------------------- interface

  async upload(localPath: string, remoteName: string, kind: string): Promise<void> {
    const final = this.remotePath(kind, remoteName);
    const part = this.dir + '/' + kind + '/.' + remoteName + '.part';

    let r = await this.ssh("mkdir -p -- '" + this.dir + "/daily'");
    if (r.exit !== 0) throw this.fail('prepare folders', r);

    r = await this.scp(localPath, this.user + '@' + this.host + ':' + part);
    if (r.exit !== 0) throw this.fail('upload', r);

    r = await this.ssh("mv -f -- '" + part + "' '" + final + "'");
    if (r.exit !== 0) throw this.fail('finish upload', r);
  }

  async stat(remoteName: string, kind: string): Promise<{ size: number; sha256: string } | null> {
    const p = this.remotePath(kind, remoteName);
    const r = await this.ssh("sha256sum -- '" + p + "' && stat -c %s -- '" + p + "'");
    if (r.exit !== 0) return null;

    const lines = r.stdout.trim().split(/\r?\n/);
    const m = lines[0]?.match(/^([a-f0-9]{64})\s/);
    if (lines.length < 2 || !m || !/^[0-9]+$/.test(lines[1].trim())) return null;
    return { size: parseInt(lines[1].trim(), 10), sha256: m[1] };
  }

  async listFiles(kind: string): Promise<RemoteFileInfo[]> {
    const dir = this.remotePath(kind);
    const r = await this.ssh("find '" + dir + "' -maxdepth 1 -type f -name 'findit_*.dump' -printf '%f|%s|%T@\\n'");
    if (r.exit !== 0) throw this.fail('list files', r);

    const files: RemoteFileInfo[] = [];
    for (const line of r.stdout.trim().split(/\r?\n/)) {
      const parts = line.split('|');
      if (parts.length === 3 && RemoteFactory.safeName(parts[0]) && /^[0-9]+$/.test(parts[1])) {
        files.push({ name: parts[0], size: parseInt(parts[1], 10), mtime: Math.trunc(parseFloat(parts[2])) });
      }
    }
    return files;
  }

  async download(remoteName: string, kind: string, localPath: string): Promise<void> {
    const r = await this.scp(this.user + '@' + this.host + ':' + this.remotePath(kind, remoteName), localPath);
    if (r.exit !== 0 || !fs.existsSync(localPath)) throw this.fail('download', r);
  }

  async delete(remoteName: string, kind: string): Promise<void> {
    const p = this.remotePath(kind, remoteName);
    const r = await this.ssh("rm -f -- '" + p + "' '" + p + ".sha256'");
    if (r.exit !== 0) throw this.fail('delete', r);
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    let r: ProcessResult;
    try {
      r = await this.ssh("mkdir -p -- '" + this.dir + "/daily' && echo ok", 40);
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }

    if (r.exit === 0 && r.stdout.trim() === 'ok') {
      return { ok: true, message: 'The server accepts the SSH key and the backup folder is writable.' };
    }

    const err = r.stderr.toLowerCase();
    let why = 'The SSH connection failed.';
    if (err.includes('permission denied')) why = 'The server rejected the SSH key.';
    else if (err.includes('timed out') || err.includes('refused')) why = 'The server could not be reached.';
    else if (err.includes('host key')) why = 'The server host key changed or is not trusted.';
    return { ok: false, message: why };
  }
}
