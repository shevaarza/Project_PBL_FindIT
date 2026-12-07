import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BackupConfig } from './config';
import { RemoteFactory, RemoteFileInfo, RemoteStorage } from './remote-storage';
import { strtotime } from './time';

/**
 * Remote copy in a private Supabase Storage bucket (HTTPS only).
 *
 * .env: REMOTE_DRIVER=supabase, SUPABASE_SERVICE_KEY, SUPABASE_BUCKET (default findit-backups, created PRIVATE),
 * SUPABASE_URL (derived from DB_USER "postgres.<ref>" when empty).
 * Files go to <bucket>/daily/<file>.dump (+ its .sha256).
 */
export class SupabaseRemote implements RemoteStorage {
  private url: string;
  private key: string;
  private bucket: string;

  constructor(url: string, key: string, bucket: string) {
    url = url.trim().replace(/\/+$/, '');
    let host = '';
    let scheme = '';
    try {
      const u = new URL(url);
      host = u.hostname;
      scheme = u.protocol.replace(':', '');
    } catch {
      /* invalid */
    }
    const local = host === 'localhost' || host === '127.0.0.1';
    if (host === '' || (scheme !== 'https' && !(local && scheme === 'http'))) {
      throw new Error('SUPABASE_URL must be an https:// address (for example https://abcdxyz.supabase.co).');
    }
    if (key === '') throw new Error('SUPABASE_SERVICE_KEY is not set in .env.');
    if (!/^[a-z0-9][a-z0-9._-]{2,62}$/.test(bucket)) {
      throw new Error('SUPABASE_BUCKET may only contain lowercase letters, digits, dot, dash and underscore (3-63 characters).');
    }
    this.url = url;
    this.key = key;
    this.bucket = bucket;
  }

  static fromEnv(): SupabaseRemote {
    let url = BackupConfig.env('SUPABASE_URL');
    const m = BackupConfig.env('DB_USER').match(/^postgres\.([a-z0-9]{10,40})$/);
    if (url === '' && m) url = 'https://' + m[1] + '.supabase.co';
    if (url === '') throw new Error('SUPABASE_URL is not set in .env.');
    return new SupabaseRemote(url, BackupConfig.env('SUPABASE_SERVICE_KEY'), BackupConfig.env('SUPABASE_BUCKET', 'findit-backups'));
  }

  name(): string {
    return 'supabase';
  }

  describe(): string {
    return 'Supabase Storage, bucket "' + this.bucket + '" (' + new URL(this.url).hostname + ')';
  }

  // ------------------------------------------------------------- plumbing

  private objectPath(kind: string, name: string): string {
    return encodeURIComponent(kind) + '/' + encodeURIComponent(name);
  }

  private async request(
    method: string,
    p: string,
    opt: { json?: unknown; upload?: string; download?: string; headers?: Record<string, string> } = {},
  ): Promise<{ code: number; body: string }> {
    const headers: Record<string, string> = { apikey: this.key, ...(opt.headers ?? {}) };
    // Old-style keys are JWTs and go in the Authorization header too; new "sb_secret_" keys do not.
    if (!this.key.startsWith('sb_')) headers.Authorization = 'Bearer ' + this.key;

    let body: any;
    const init: Record<string, any> = { method, redirect: 'manual', signal: AbortSignal.timeout(600_000) };
    if (opt.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opt.json);
    }
    if (opt.upload !== undefined) {
      let size: number;
      try {
        size = fs.statSync(opt.upload).size;
      } catch {
        throw new Error('The local backup file could not be opened.');
      }
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Length'] = String(size);
      body = Readable.toWeb(fs.createReadStream(opt.upload));
      init.duplex = 'half';
    }
    init.headers = headers;
    if (body !== undefined) init.body = body;

    try {
      const res = await fetch(this.url + '/storage/v1' + p, init);
      if (opt.download !== undefined) {
        if (res.ok && res.body) {
          await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(opt.download));
        } else {
          await res.arrayBuffer().catch(() => undefined);
        }
        return { code: res.status, body: '' };
      }
      return { code: res.status, body: await res.text() };
    } catch (e) {
      if (opt.download !== undefined) {
        try { fs.unlinkSync(opt.download); } catch { /* ignore */ }
      }
      const cause = (e as any)?.cause?.message ?? (e as Error).message;
      throw new Error('Could not reach Supabase Storage (' + cause + ').');
    }
  }

  /** Safe, short reason for a failed call. The key is never part of it. */
  private fail(what: string, r: { code: number; body: string }): Error {
    let reason = 'HTTP ' + r.code;
    if (r.code === 401 || r.code === 403) {
      reason = 'the key was rejected (check SUPABASE_SERVICE_KEY: it must be the service_role / secret key)';
    } else if (r.code === 413) {
      reason = 'the file is larger than the bucket allows (free plan: 50 MB by default)';
    } else if (r.code === 404) {
      reason = 'not found';
    } else {
      try {
        const data = JSON.parse(r.body);
        if (data && typeof data.message === 'string') reason += ': ' + data.message.replace(/\s+/g, ' ').slice(0, 160);
      } catch {
        /* no json */
      }
    }
    return new Error(what + ' failed: ' + reason + '.');
  }

  private async ensureBucket(): Promise<void> {
    const r = await this.request('GET', '/bucket/' + encodeURIComponent(this.bucket));
    if (r.code === 200) return;
    if (r.code === 401 || r.code === 403) throw this.fail('Opening the Supabase bucket', r);

    const create = await this.request('POST', '/bucket', { json: { id: this.bucket, name: this.bucket, public: false } });
    // 409 = it was created in the meantime
    if ((create.code < 200 || create.code >= 300) && create.code !== 409) throw this.fail('Creating the Supabase bucket', create);
  }

  // ------------------------------------------------------------ interface

  async upload(localPath: string, remoteName: string, kind: string): Promise<void> {
    RemoteFactory.assertValid(remoteName, kind);
    await this.ensureBucket();
    const r = await this.request('POST', '/object/' + encodeURIComponent(this.bucket) + '/' + this.objectPath(kind, remoteName), {
      upload: localPath,
      headers: { 'x-upsert': 'true' },
    });
    if (r.code < 200 || r.code >= 300) throw this.fail('Uploading to Supabase Storage', r);
  }

  async stat(remoteName: string, kind: string): Promise<{ size: number; sha256: string } | null> {
    RemoteFactory.assertValid(remoteName, kind);
    // Download it again and measure what was really stored (an "uploaded" answer is not proof).
    const tmp = BackupConfig.dir('tmp') + '/remote_check_' + crypto.randomBytes(4).toString('hex');
    try {
      const r = await this.request('GET', '/object/authenticated/' + encodeURIComponent(this.bucket) + '/' + this.objectPath(kind, remoteName), { download: tmp });
      if (r.code === 404 || r.code === 400) return null;
      if (r.code !== 200) throw this.fail('Checking the copy on Supabase Storage', r);
      const data = fs.readFileSync(tmp);
      return { size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }

  async listFiles(kind: string): Promise<RemoteFileInfo[]> {
    if (!RemoteFactory.safeKind(kind)) throw new Error('Invalid backup kind.');
    const r = await this.request('POST', '/object/list/' + encodeURIComponent(this.bucket), {
      json: { prefix: kind, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } },
    });
    if (r.code === 404) return [];
    if (r.code !== 200) throw this.fail('Listing the Supabase bucket', r);

    let items: any[] = [];
    try {
      const parsed = JSON.parse(r.body);
      items = Array.isArray(parsed) ? parsed : [];
    } catch {
      items = [];
    }
    const files: RemoteFileInfo[] = [];
    for (const item of items) {
      const name = String(item?.name ?? '');
      if (!RemoteFactory.safeName(name) || name.endsWith('.sha256')) continue;
      const when = String(item?.updated_at ?? item?.created_at ?? '');
      files.push({ name, size: Math.trunc(Number(item?.metadata?.size ?? 0)), mtime: when !== '' ? strtotime(when) ?? 0 : 0 });
    }
    return files;
  }

  async download(remoteName: string, kind: string, localPath: string): Promise<void> {
    RemoteFactory.assertValid(remoteName, kind);
    const tmp = localPath + '.part';
    const r = await this.request('GET', '/object/authenticated/' + encodeURIComponent(this.bucket) + '/' + this.objectPath(kind, remoteName), { download: tmp });
    if (r.code !== 200) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw this.fail('Downloading from Supabase Storage', r);
    }
    try {
      fs.renameSync(tmp, localPath);
    } catch {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw new Error('The downloaded file could not be saved.');
    }
  }

  async delete(remoteName: string, kind: string): Promise<void> {
    RemoteFactory.assertValid(remoteName, kind);
    for (const name of [remoteName, remoteName + '.sha256']) {
      const r = await this.request('DELETE', '/object/' + encodeURIComponent(this.bucket) + '/' + this.objectPath(kind, name));
      if ((r.code < 200 || r.code >= 300) && r.code !== 404 && r.code !== 400) throw this.fail('Deleting from Supabase Storage', r);
    }
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.ensureBucket();
      const probe = BackupConfig.dir('tmp') + '/remote_probe_' + crypto.randomBytes(3).toString('hex');
      fs.writeFileSync(probe, 'ok');
      const p = '/object/' + encodeURIComponent(this.bucket) + '/daily/' + encodeURIComponent('.write-test-' + crypto.randomBytes(3).toString('hex'));
      try {
        const r = await this.request('POST', p, { upload: probe, headers: { 'x-upsert': 'true' } });
        if (r.code < 200 || r.code >= 300) throw this.fail('Writing a test file to Supabase Storage', r);
        await this.request('DELETE', p);
      } finally {
        try { fs.unlinkSync(probe); } catch { /* ignore */ }
      }
      return { ok: true, message: 'The Supabase bucket "' + this.bucket + '" is reachable and writable.' };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }
}
