import sharp from 'sharp';
import { db } from '@/lib/db';
import { sniffImageType } from '@/lib/item-photo';

(async () => {
  const rows = await db.all('SELECT kode_laporan, status_barang, photo_url FROM public.item ORDER BY kode_laporan');
  for (const r of rows) {
    const b: Buffer | null = r.photo_url ? Buffer.from(r.photo_url) : null;
    if (!b || b.length === 0) {
      console.log(r.kode_laporan, r.status_barang, 'tidak ada foto');
      continue;
    }
    let decode = 'ok';
    try {
      await sharp(b).metadata();
    } catch (e) {
      decode = 'RUSAK: ' + (e as Error).message;
    }
    console.log(r.kode_laporan, r.status_barang, b.length + ' byte', sniffImageType(b) ?? 'TIPE TIDAK DIKENAL', 'awal=' + b.subarray(0, 8).toString('hex'), decode);
  }
  process.exit(0);
})();