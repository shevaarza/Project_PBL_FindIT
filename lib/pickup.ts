import crypto from 'node:crypto';
import { db, Db } from './db';
import { Crypto } from './crypto';

/**
 * QR pickup tokens (app/helpers/pickup.php).
 *
 * The QR code shown to the student contains a random token (48 hex characters). The database keeps
 * its SHA-256 hash for lookups, plus an encrypted copy so the student can open the QR code again.
 * The short pickup code (PICK-XXXXXXXX) stays the human-readable code.
 */

/** A new unguessable token: 192 bits from the system's secure random generator. */
export function pickupNewToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function pickupHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Create the pickup token for an approved claim. One claim can only ever have one token:
 * if it already exists nothing changes. Returns the plain token.
 */
export async function pickupEnsureToken(claimId: number, d: Db = db): Promise<string> {
  const stored = await d.val<string>('SELECT token_enc FROM public.pickup_token WHERE id_claim = :claim_id', {
    claim_id: claimId,
  });
  if (typeof stored === 'string' && stored !== '') return String(Crypto.reveal('token_enc', stored));

  const token = pickupNewToken();
  const inserted = await d.exec(
    `INSERT INTO public.pickup_token (id_claim, token_hash, token_enc)
     VALUES (:claim_id, :hash, :enc)
     ON CONFLICT (id_claim) DO NOTHING`,
    { claim_id: claimId, hash: pickupHash(token), enc: Crypto.protect('token_enc', token) },
  );
  if (inserted === 1) return token;

  // Another request created it at the same moment: use that one.
  const again = await d.val<string>('SELECT token_enc FROM public.pickup_token WHERE id_claim = :claim_id', {
    claim_id: claimId,
  });
  return String(Crypto.reveal('token_enc', String(again)));
}
