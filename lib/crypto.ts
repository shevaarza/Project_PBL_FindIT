import crypto from 'node:crypto';
import { appEncKey } from './env';

/**
 * Field-level encryption for FindIT. Byte-for-byte compatible with app/helpers/crypto.php,
 * so existing encrypted rows (and backups) keep working with the same APP_ENC_KEY.
 *
 * - Algorithm: AES-256-GCM. The column name is the AAD ("context"), so a value copied into a
 *   different column does not decrypt.
 * - Stored format:  enc:v1:<base64( iv(12) | tag(16) | ciphertext )>
 * - Sub keys are derived from the master key with HKDF-SHA256 (info "findit:<purpose>:v1").
 * - Blind index: HMAC-SHA256 of the lower-cased value, used to look up encrypted email / NIM.
 */

const PREFIX = 'enc:v1:';
const IV_LEN = 12;
const TAG_LEN = 16;

export interface FieldSpec {
  pk: string;
  table: string;
  columns: string[];
}

export const FIELD_MAP: Record<string, FieldSpec> = {
  User: {
    pk: 'id_user',
    table: 'public."User"',
    columns: ['email_kampus', 'name_user', 'no_telp', 'id_nim'],
  },
  item: {
    pk: 'kode_laporan',
    table: 'public.item',
    columns: ['nama_barang', 'detail_lokasi', 'ciri_umum', 'ciri_khusus'],
  },
  claim: {
    pk: 'id_claim',
    table: 'public.claim',
    columns: [
      'lokasi_kehilangan', 'terakhir_di_lihat', 'ciri_khusus_claim',
      'catatan_admin', 'kode_pengambilan', 'lokasi_pengambilan',
    ],
  },
  pickup: { pk: 'id_pickup', table: 'public.pickup_token', columns: ['token_enc'] },
  notification: { pk: 'id_notification', table: 'public.notification', columns: ['title', 'message'] },
};

let masterKey: Buffer | null = null;
let masterRaw = '';
const subKeys = new Map<string, Buffer>();

export function fields(): string[] {
  const all = new Set<string>();
  for (const spec of Object.values(FIELD_MAP)) for (const c of spec.columns) all.add(c);
  return [...all];
}

/** Parse and validate a key string from .env ("base64:" prefix is optional). */
export function parseKey(raw: string): Buffer {
  let value = raw.trim();
  if (value.startsWith('base64:')) value = value.slice(7);
  const key = /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? Buffer.from(value, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) {
    throw new Error('APP_ENC_KEY is missing or invalid. Run: npm run key:generate -- --write');
  }
  return key;
}

function master(): Buffer {
  const raw = appEncKey();
  if (masterKey === null || raw !== masterRaw) {
    masterKey = parseKey(raw);
    masterRaw = raw;
    subKeys.clear();
  }
  return masterKey;
}

/** Independent keys for each purpose ('field', 'blind', ...), derived from the master key. */
export function subKey(purpose: string): Buffer {
  let k = subKeys.get(purpose);
  if (!k) {
    k = Buffer.from(crypto.hkdfSync('sha256', master(), Buffer.alloc(0), 'findit:' + purpose + ':v1', 32));
    subKeys.set(purpose, k);
  }
  return k;
}

// ------------------------------------------------------------ low-level AEAD

/** iv | tag | ciphertext */
export function seal(plain: Buffer | string, key: Buffer, aad: string): Buffer {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(typeof plain === 'string' ? Buffer.from(plain, 'utf8') : plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

export function open(blob: Buffer, key: Buffer, aad: string): Buffer {
  if (blob.length < IV_LEN + TAG_LEN) throw new Error('Encrypted value is malformed.');
  const iv = blob.subarray(0, IV_LEN);
  const tag = blob.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ct = blob.subarray(IV_LEN + TAG_LEN);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new Error('Decryption failed (wrong key or tampered data).');
  }
}

// ------------------------------------------------------------ field values

export function isEncrypted(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

/** Encrypt one value for storage. null stays null; an already encrypted value is not encrypted twice. */
export function protect(column: string, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (isEncrypted(value)) return value;
  return PREFIX + seal(value, subKey('field'), column).toString('base64');
}

/** Decrypt one stored value. Plain (not yet migrated) values pass through. Throws if it cannot be opened. */
export function reveal(column: string, value: string | null | undefined): string | null {
  if (value === null || value === undefined || !isEncrypted(value)) return (value ?? null) as string | null;
  const blob = Buffer.from(value.slice(PREFIX.length), 'base64');
  return open(blob, subKey('field'), column).toString('utf8');
}

/** Decrypt every known sensitive column of a result row. */
export function decryptRow<T extends Record<string, any>>(row: T): T {
  const out: Record<string, any> = { ...row };
  for (const column of fields()) {
    const v = out[column];
    if (typeof v === 'string' && isEncrypted(v)) {
      try {
        out[column] = reveal(column, v);
      } catch (e) {
        console.error('[FindIT] Could not decrypt column ' + column + ': ' + (e as Error).message);
        out[column] = '[unreadable]';
      }
    }
  }
  return out as T;
}

export function decryptRows<T extends Record<string, any>>(rows: T[]): T[] {
  return rows.map((r) => decryptRow(r));
}

/** PHP strtolower() only touches ASCII letters; do the same so blind indexes match old data. */
function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Deterministic keyed hash used to look up encrypted email / NIM values. */
export function blindIndex(value: string): string {
  return crypto.createHmac('sha256', subKey('blind')).update(asciiLower(value.trim()), 'utf8').digest('hex');
}

/** Namespace object so code can read like the PHP original: Crypto.protect(...), Crypto.blindIndex(...). */
export const Crypto = {
  FIELD_MAP,
  fields,
  parseKey,
  subKey,
  seal,
  open,
  isEncrypted,
  protect,
  reveal,
  decryptRow,
  decryptRows,
  blindIndex,
};
