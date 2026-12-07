import sharp from 'sharp';
import { db, Db } from './db';
import { Crypto } from './crypto';

/**
 * Student profile picture (app/helpers/avatar.php).
 *
 * A student has either:
 *   - an uploaded photo (stored encrypted in public.user_photo, AES-256-GCM), or
 *   - one of the built-in avatars below (only its key, e.g. "a1", is stored), or
 *   - nothing (a default person icon is shown).
 */

export interface AvatarInfo {
  type: 'none' | 'preset' | 'photo';
  preset: string | null;
  v: number;
}

const MAX_BYTES = 2097152; // 2 MB
const ALLOWED: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const FORMAT_MIME: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** Built-in avatars: key => [label, background, skin, hair, shirt]. */
const PRESETS: Record<string, [string, string, string, string, string]> = {
  a1: ['Sage', '#E4F0B5', '#F1C9A5', '#3B2A20', '#66794A'],
  a2: ['Lilac', '#E6E8FA', '#E8B896', '#1F1A17', '#54478F'],
  a3: ['Clay', '#F0DDD0', '#D9A67E', '#5A3A24', '#8A3B32'],
  a4: ['Sky', '#D8ECF5', '#F5D3B3', '#8A5A2B', '#2F6C8F'],
  a5: ['Sand', '#F7ECC8', '#C98F66', '#241B16', '#77601F'],
  a6: ['Mint', '#D6EFE2', '#F0C4A0', '#6B3E26', '#2F7A5A'],
  a7: ['Rose', '#F6E0DC', '#E5B28D', '#2B1E18', '#B2546A'],
  a8: ['Stone', '#ECE9DF', '#B98260', '#161212', '#5A6150'],
};

/** Hairstyle per preset, so the avatars do not look identical. */
const STYLES: Record<string, string> = {
  a1: 'short', a2: 'long', a3: 'bun', a4: 'short',
  a5: 'long', a6: 'bun', a7: 'long', a8: 'short',
};

function escAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

export class FiAvatar {
  static readonly MAX_BYTES = MAX_BYTES;
  static readonly ALLOWED = ALLOWED;
  static readonly PRESETS = PRESETS;

  static isPreset(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(PRESETS, key);
  }

  // ------------------------------------------------------------ database

  /** Current picture of a student, without the photo bytes. */
  static async info(userId: number, d: Db = db): Promise<AvatarInfo> {
    const none: AvatarInfo = { type: 'none', preset: null, v: 0 };
    let row;
    try {
      row = await d.one(
        `SELECT avatar_preset,
                (foto_data IS NOT NULL) AS has_photo,
                EXTRACT(EPOCH FROM updated_at)::bigint AS v
         FROM public.user_photo
         WHERE id_user = :id`,
        { id: userId },
      );
    } catch (e) {
      console.error('[FindIT] Failed to load the profile picture: ' + (e as Error).message);
      return none;
    }

    if (!row) return none;
    if (row.has_photo) return { type: 'photo', preset: null, v: Number(row.v) || 0 };
    if (row.avatar_preset && FiAvatar.isPreset(String(row.avatar_preset))) {
      return { type: 'preset', preset: String(row.avatar_preset), v: Number(row.v) || 0 };
    }
    return none;
  }

  /** Decrypted photo for output, or null. */
  static async photo(userId: number, d: Db = db): Promise<{ mime: string; data: Buffer } | null> {
    const row = await d.one(
      'SELECT mime, foto_data FROM public.user_photo WHERE id_user = :id AND foto_data IS NOT NULL',
      { id: userId },
    );
    if (!row || !Object.prototype.hasOwnProperty.call(ALLOWED, String(row.mime))) return null;

    const plain = Crypto.reveal('foto_data', row.foto_data) ?? '';
    const b64 = plain.replace(/\s+/g, '');
    if (b64 === '' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
    return { mime: String(row.mime), data: Buffer.from(b64, 'base64') };
  }

  static async setPreset(userId: number, key: string, d: Db = db): Promise<boolean> {
    if (!FiAvatar.isPreset(key)) return false;

    await d.exec(
      `INSERT INTO public.user_photo (id_user, avatar_preset, mime, foto_data, updated_at)
       VALUES (:id, :preset, NULL, NULL, CURRENT_TIMESTAMP)
       ON CONFLICT (id_user) DO UPDATE
          SET avatar_preset = EXCLUDED.avatar_preset,
              mime = NULL,
              foto_data = NULL,
              updated_at = CURRENT_TIMESTAMP`,
      { id: userId, preset: key },
    );
    return true;
  }

  /**
   * Validate an uploaded file and store it. Returns null on success or an error message.
   * The image is re-encoded (sharp), which removes hidden data and metadata (EXIF, scripts).
   */
  static async savePhoto(userId: number, file: unknown, d: Db = db): Promise<string | null> {
    if (!(file instanceof File) || file.size === 0 || file.name === '') {
      return 'Please choose a photo first.';
    }
    if (file.size > MAX_BYTES) {
      return 'The photo is too large. The maximum size is 2 MB.';
    }

    const input = Buffer.from(await file.arrayBuffer());

    // Check the real content, not the file name or the browser's claim.
    let format = '';
    let width = 0;
    let height = 0;
    try {
      const meta = await sharp(input, { limitInputPixels: false }).metadata();
      format = String(meta.format ?? '');
      width = meta.width ?? 0;
      height = meta.height ?? 0;
    } catch {
      return 'Only JPG, PNG or WebP photos are allowed.';
    }
    if (!FORMAT_MIME[format]) {
      return 'Only JPG, PNG or WebP photos are allowed.';
    }
    if (width < 1 || height < 1 || width * height > 25000000) {
      return 'This photo has an unsupported size.';
    }

    const binary = await FiAvatar.normalize(input);
    if (binary === null) {
      return 'This photo could not be processed. Please try another one.';
    }

    await d.exec(
      `INSERT INTO public.user_photo (id_user, avatar_preset, mime, foto_data, updated_at)
       VALUES (:id, NULL, :mime, :data, CURRENT_TIMESTAMP)
       ON CONFLICT (id_user) DO UPDATE
          SET avatar_preset = NULL,
              mime = EXCLUDED.mime,
              foto_data = EXCLUDED.foto_data,
              updated_at = CURRENT_TIMESTAMP`,
      {
        id: userId,
        mime: 'image/jpeg',
        data: Crypto.protect('foto_data', binary.toString('base64')),
      },
    );
    return null;
  }

  static async remove(userId: number, d: Db = db): Promise<void> {
    await d.exec('DELETE FROM public.user_photo WHERE id_user = :id', { id: userId });
  }

  /** Apply EXIF rotation, crop to a centered square, shrink to 400x400 and save as JPEG without metadata. */
  private static async normalize(input: Buffer): Promise<Buffer | null> {
    try {
      const out = await sharp(input, { limitInputPixels: 25000000 })
        .rotate()
        .resize(400, 400, { fit: 'cover', position: 'centre' })
        .flatten({ background: '#ffffff' }) // flatten transparency
        .jpeg({ quality: 86 })
        .toBuffer(); // metadata is dropped by default
      return out.length > 0 ? out : null;
    } catch (e) {
      console.error('[FindIT] Photo processing failed: ' + (e as Error).message);
      return null;
    }
  }

  // ------------------------------------------------------------- display

  /** Inline SVG of a built-in avatar. */
  static presetSvg(key: string, size = 96): string {
    if (!FiAvatar.isPreset(key)) return FiAvatar.defaultSvg(size);

    const [, bg, skin, hair, shirt] = PRESETS[key];
    const style = STYLES[key] ?? 'short';

    let back = '';
    let front = '';
    if (style === 'long') {
      back = `<path d="M26 46c0-17 9-26 24-26s24 9 24 26v22H26z" fill="${hair}"/>`;
      front = `<path d="M31 44c4-10 12-14 19-14s15 4 19 14c-8-4-14-6-19-6s-11 2-19 6z" fill="${hair}"/>`;
    } else if (style === 'bun') {
      back = `<circle cx="50" cy="19" r="9" fill="${hair}"/>`;
      front = `<path d="M31 45c1-12 9-17 19-17s18 5 19 17c-6-5-12-7-19-7s-13 2-19 7z" fill="${hair}"/>`;
    } else {
      front = `<path d="M31 46c0-13 8-19 19-19s19 6 19 19c-5-5-11-8-19-8s-14 3-19 8z" fill="${hair}"/>`;
    }

    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" role="img" aria-hidden="true" focusable="false">` +
      `<rect width="100" height="100" fill="${bg}"/>` +
      back +
      `<path d="M14 100c0-20 15-30 36-30s36 10 36 30z" fill="${shirt}"/>` +
      `<rect x="43" y="58" width="14" height="14" rx="5" fill="${skin}"/>` +
      `<ellipse cx="50" cy="46" rx="19" ry="21" fill="${skin}"/>` +
      front +
      `<circle cx="43" cy="48" r="1.8" fill="#2B2B2B"/><circle cx="57" cy="48" r="1.8" fill="#2B2B2B"/>` +
      `<path d="M44 57q6 4 12 0" fill="none" stroke="#2B2B2B" stroke-width="1.6" stroke-linecap="round"/>` +
      `</svg>`
    );
  }

  /** Default person icon (no picture chosen). */
  static defaultSvg(size = 96): string {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" role="img" aria-hidden="true" focusable="false">` +
      `<rect width="100" height="100" fill="#E6E8FA"/>` +
      `<circle cx="50" cy="38" r="15" fill="none" stroke="#54478F" stroke-width="5"/>` +
      `<path d="M22 84c0-17 12-25 28-25s28 8 28 25" fill="none" stroke="#54478F" stroke-width="5" stroke-linecap="round"/>` +
      `</svg>`
    );
  }

  /** Inner HTML of the round avatar (image, preset SVG or default icon). */
  static inner(info: AvatarInfo, size = 40, photoUrl = '/avatar'): string {
    if (info.type === 'photo') {
      const src = `${photoUrl}?v=${Math.trunc(info.v || 0)}`;
      return `<img src="${escAttr(src)}" width="${size}" height="${size}" alt="" loading="lazy">`;
    }
    if (info.type === 'preset') return FiAvatar.presetSvg(String(info.preset), size);
    return FiAvatar.defaultSvg(size);
  }

  /** Round avatar as an HTML string (the component in components/Avatar.tsx prints the same markup). */
  static render(info: AvatarInfo, size = 40, photoUrl = '/avatar', extraClass = ''): string {
    const cls = `fi-avatar ${extraClass}`.trim();
    return `<span class="${escAttr(cls)}" style="width:${size}px;height:${size}px;" data-fi-avatar>${FiAvatar.inner(info, size, photoUrl)}</span>`;
  }
}
