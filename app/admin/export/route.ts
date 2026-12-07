import { currentUser } from '@/lib/auth';
import { Crypto } from '@/lib/crypto';
import { db } from '@/lib/db';
import { redirectTo } from '@/lib/http';
import { date } from '@/lib/backup/time';

export const dynamic = 'force-dynamic';

/** PHP fputcsv(): quote a field when it holds a delimiter, quote, escape char or whitespace. */
function csvLine(values: unknown[]): string {
  return (
    values
      .map((v) => {
        const s = v === null || v === undefined ? '' : String(v);
        return /[,"\\\n\r\t ]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      })
      .join(',') + '\n'
  );
}

// Manual extra: download the item-report / claim history as a CSV file (opens in Excel).
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return redirectTo('/login');
  if (user.role !== 'admin') return new Response('You do not have permission to access this page.', { status: 403 });

  const q = new URL(req.url).searchParams;
  const type = q.get('type') ?? 'items';
  if (!['items', 'claims'].includes(type)) return new Response('Unknown export.', { status: 400 });

  const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + 'T00:00:00Z'));
  const from = q.get('from') ?? '';
  const to = q.get('to') ?? '';
  const where: string[] = [];
  const params: Record<string, string> = {};
  if (from !== '' && validDate(from)) {
    where.push('x.created_at >= :from');
    params.from = from + ' 00:00:00';
  }
  if (to !== '' && validDate(to)) {
    where.push('x.created_at < (CAST(:to AS date) + 1)');
    params.to = to;
  }
  const cond = where.length ? 'WHERE ' + where.join(' AND ') : '';

  let sql: string;
  let head: string[];
  if (type === 'items') {
    sql = `SELECT x.kode_laporan, x.nama_barang, c.name_category, x.status_barang, x.tanggal_ditemukan,
                  x.detail_lokasi, l.tempat_ditemukan, x.ciri_umum, x.ciri_khusus, u.name_user, x.created_at
           FROM public.item x
           LEFT JOIN public.category c ON c.id_category = x.id_kategori
           LEFT JOIN public.location l ON l.id_location = x.locationid_location
           LEFT JOIN public."User" u ON u.id_user = x.id_user_pelapor
           ${cond} ORDER BY x.created_at DESC`;
    head = ['Report code', 'Item', 'Category', 'Status', 'Date found', 'Location detail', 'Place', 'General features', 'Special features', 'Reported by', 'Created at'];
  } else {
    sql = `SELECT x.kode_klaim, x.id_item, i.nama_barang, u.name_user, x.status_klaim, x.lokasi_kehilangan,
                  x.terakhir_di_lihat, x.ciri_khusus_claim, x.catatan_admin, x.lokasi_pengambilan, x.created_at, x.updated_at
           FROM public.claim x
           LEFT JOIN public.item i ON i.id_item = x.id_item
           LEFT JOIN public."User" u ON u.id_user = x.id_user_pengaju
           ${cond} ORDER BY x.created_at DESC`;
    head = ['Claim code', 'Item ID', 'Item', 'Claimant', 'Status', 'Lost at', 'Last seen', 'Claimant features', 'Admin note', 'Pickup location', 'Created at', 'Updated at'];
  }

  let rows: Record<string, any>[];
  try {
    rows = await db.all(sql, params);
  } catch (e) {
    console.error('[FindIT] Export failed: ' + (e as Error).message);
    return new Response('Unable to export right now.', { status: 500 });
  }

  // Spreadsheet programs run text that starts with = + - @ as a formula: neutralise it.
  const safe = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return s !== '' && '=+-@\t\r'.includes(s[0]) ? "'" + s : s;
  };

  let body = '﻿' + csvLine(head); // so Excel reads UTF-8 correctly
  for (const r of rows) body += csvLine(Object.values(Crypto.decryptRow(r)).map(safe));

  const file = 'findit_' + type + '_history_' + date('Ymd_His') + '.csv';
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=UTF-8',
      'Content-Disposition': 'attachment; filename="' + file + '"',
      'Cache-Control': 'private, no-store',
    },
  });
}
