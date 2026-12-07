import fs from 'node:fs';
import path from 'node:path';

/**
 * Configuration comes from .env, exactly like the PHP version (config/config.php and
 * BackupConfig::env). The file is parsed RAW on purpose (like parse_ini_file(..., INI_SCANNER_RAW)):
 * Next.js "expands" $VARIABLES inside .env values, which would corrupt bcrypt hashes
 * ($2y$10$...) and passwords that contain a dollar sign. Real environment variables
 * (hosting dashboards) are used when a key is not in a file.
 */

const FILES = ['.env.local', '.env'];
let cache: Record<string, string> | null = null;

export function projectRoot(): string {
  return process.cwd();
}

function parseFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const rawLine of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith(';') || line.startsWith('#') || line.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value[0] === '"' && value.endsWith('"')) || (value[0] === "'" && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function load(): Record<string, string> {
  if (cache) return cache;
  const merged: Record<string, string> = {};
  // Lowest priority first: .env, then .env.local overrides it.
  for (const name of [...FILES].reverse()) {
    Object.assign(merged, parseFile(path.join(projectRoot(), name)));
  }
  cache = merged;
  return merged;
}

/** Forget the cached .env (used after a script rewrites the file). */
export function resetEnvCache(): void {
  cache = null;
}

/** Value of a .env key (trimmed). Falls back to the real environment, then to `fallback`. */
export function env(key: string, fallback = ''): string {
  const fromFile = load()[key];
  if (fromFile !== undefined) return fromFile.trim();
  const fromProcess = process.env[key];
  if (fromProcess !== undefined) return String(fromProcess).trim();
  return fallback;
}

export function envBool(key: string, fallback = false): boolean {
  const v = env(key, '').toLowerCase();
  if (v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v);
}

// ---- Values used all over the app (same names as the PHP constants) ----

export const appEncKey = (): string => env('APP_ENC_KEY');
export const appUrl = (): string => env('APP_URL', 'http://localhost:3000').replace(/\/+$/, '');
export const mailHost = (): string => env('MAIL_HOST', '127.0.0.1');
export const mailPort = (): number => parseInt(env('MAIL_PORT', '1025'), 10) || 1025;
export const mailUsername = (): string => env('MAIL_USERNAME');
export const mailPassword = (): string => env('MAIL_PASSWORD');
export const mailEncryption = (): string => env('MAIL_ENCRYPTION').toLowerCase();
export const mailFromAddress = (): string => env('MAIL_FROM_ADDRESS', 'noreply@findit.local');
export const mailFromName = (): string => env('MAIL_FROM_NAME', 'FindIT');
