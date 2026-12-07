/**
 * Item photo upload and sniffing (app/helpers/item-photo.php).
 */

export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/** MIME type from the first bytes (like finfo), or null when it is not a JPEG, PNG or WEBP image. */
export function sniffImageType(data: Uint8Array | Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  const b = data;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Validate and read an uploaded item photo.
 * Returns the binary data, or null when no photo was uploaded. Throws Error when the photo is invalid.
 */
export async function processItemPhotoUpload(file: File | null | undefined): Promise<Buffer | null> {
  if (!file || typeof file === 'string' || typeof (file as File).arrayBuffer !== 'function') return null;

  // An empty file input is posted as an unnamed, empty file (UPLOAD_ERR_NO_FILE).
  if (file.size === 0 && (file.name ?? '') === '') return null;

  if (file.size > PHOTO_MAX_BYTES) {
    throw new Error('The maximum photo size is 5 MB.');
  }

  let data: Buffer;
  try {
    data = Buffer.from(await file.arrayBuffer());
  } catch {
    throw new Error('Unable to read the uploaded photo.');
  }

  if (data.length > PHOTO_MAX_BYTES) {
    throw new Error('The maximum photo size is 5 MB.');
  }
  if (sniffImageType(data) === null) {
    throw new Error('Only JPG, PNG, and WEBP images are allowed.');
  }
  return data;
}
