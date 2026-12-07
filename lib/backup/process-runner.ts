import { spawn } from 'node:child_process';

export interface ProcessResult {
  exit: number;
  stdout: string;
  stderr: string;
  timed_out: boolean;
}

/**
 * Runs an external program safely. The command is an ARRAY (program + separate arguments), so
 * nothing is passed through a shell and nothing a user types can become a command.
 * A timeout stops programs that hang.
 */
export class ProcessRunner {
  static async run(command: string[], extraEnv: Record<string, string> = {}, timeoutSeconds = 300): Promise<ProcessResult> {
    const env = { ...process.env, LC_ALL: 'C', LANGUAGE: 'en', PGCONNECT_TIMEOUT: '15', ...extraEnv };
    const LIMIT = 200_000;

    return new Promise<ProcessResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;
      const done = (r: ProcessResult) => {
        if (settled) return;
        settled = true;
        resolve(r);
      };

      let child;
      try {
        child = spawn(command[0], command.slice(1), { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch {
        return done({ exit: -1, stdout: '', stderr: 'The program could not be started.', timed_out: false });
      }

      child.stdout.on('data', (b: Buffer) => { if (stdout.length < LIMIT) stdout += b.toString('utf8'); });
      child.stderr.on('data', (b: Buffer) => { if (stderr.length < LIMIT) stderr += b.toString('utf8'); });
      child.on('error', () => done({ exit: -1, stdout: '', stderr: 'The program could not be started.', timed_out: false }));

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 300).unref();
      }, timeoutSeconds * 1000);

      child.on('close', (code) => {
        clearTimeout(timer);
        done({ exit: timedOut ? -1 : (code ?? -1), stdout: stdout.slice(0, LIMIT), stderr: stderr.slice(0, LIMIT), timed_out: timedOut });
      });
    });
  }

  /** Remove secrets from text before it is logged or shown. */
  static redact(text: string, secrets: unknown[]): string {
    for (const secret of secrets) {
      if (typeof secret === 'string' && secret.length >= 3) text = text.split(secret).join('***');
    }
    // Keep logs short and on one line each.
    text = text.replace(/\s+/g, ' ').trim();
    return text.length > 600 ? text.slice(0, 600) + '...' : text;
  }
}
