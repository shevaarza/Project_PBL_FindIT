import { db, Db, Row } from './db';
import { Crypto } from './crypto';
import { esc, iconSvg } from './html';
import { fiDateTime } from './format';

/**
 * Student notifications (app/helpers/notifications.php).
 *
 * - Rows live in public.notification. Title and message are encrypted (columns "title", "message").
 * - Every query is parameterised and always filtered by the owner (id_user).
 * - A notification is created from a real event only, with a dedupe key such as "claim:12:approved".
 *
 * Admin alerts are different: they are calculated live (lib/admin-alerts.ts).
 */

export const PAGE_SIZE = 10;
export const DROPDOWN_SIZE = 6;
export const FILTERS = ['all', 'claims', 'items'] as const;

const TYPES: Record<string, { label: string; severity: string; icon: string }> = {
  claim_approved: { label: 'Claim approved', severity: 'success', icon: 'check-circle' },
  claim_rejected: { label: 'Claim rejected', severity: 'danger', icon: 'x-circle' },
  claim_review: { label: 'Under review', severity: 'warning', icon: 'clock' },
  item_claimed: { label: 'Item returned', severity: 'success', icon: 'package' },
  general: { label: 'Update', severity: 'info', icon: 'info' },
};

export interface PresentedNotification {
  id: number;
  type: string;
  type_label: string;
  severity: string;
  icon: string;
  title: string;
  message: string;
  link: string | null;
  is_read: boolean;
  ago: string;
  created: string;
}

const SELECT = `
  SELECT id_notification, id_claim, id_item, type, severity, title, message,
         link, is_read, created_at,
         GREATEST(0, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - created_at))::bigint) AS age_seconds
  FROM public.notification`;

export function meta(type: string) {
  return TYPES[type] ?? TYPES.general;
}

/**
 * Only plain internal pages are allowed as a destination, for example "/my-claims#claim-12" or
 * "/item-detail?id=5". Anything else (other sites, javascript:, paths with "//" or "..") is rejected.
 */
export function safeLink(link: string | null | undefined): string | null {
  const l = String(link ?? '').trim();
  if (l === '' || l.length > 255) return null;
  // New style: /page?query#hash   Old style (rows written by the PHP version): page.php?query#hash
  let m = /^\/([a-z][a-z0-9_-]*)(\?[A-Za-z0-9_=&-]*)?(#[A-Za-z0-9_-]+)?$/.exec(l);
  if (m) return l;
  m = /^([a-z][a-z0-9_-]*)\.php(\?[A-Za-z0-9_=&-]*)?(#[A-Za-z0-9_-]+)?$/.exec(l);
  if (m) return '/' + m[1] + (m[2] ?? '') + (m[3] ?? '');
  return null;
}

/** "Just now", "5 min ago", "3 h ago", "2 d ago", or a date for older items. */
export function ago(seconds: number, fallbackDate = ''): string {
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' h ago';
  if (seconds < 7 * 86400) return Math.floor(seconds / 86400) + ' d ago';
  return fallbackDate !== '' ? fallbackDate : Math.floor(seconds / 86400) + ' d ago';
}

// -------------------------------------------------------------- create

export interface NewNotification {
  user_id: number;
  claim_id?: number | null;
  item_id?: number | null;
  type: string;
  title: string;
  message: string;
  link?: string | null;
  dedupe_key?: string | null;
}

/**
 * Save one notification. Call it inside the same transaction as the event (pass the transaction as `d`).
 * Returns true when a new row was created, false when the same event was already notified.
 */
export async function createNotification(data: NewNotification, d: Db = db): Promise<boolean> {
  // A deleted student has no inbox: skip quietly so the admin's decision still saves.
  if (Number(data.user_id ?? 0) < 1) return false;

  const type = TYPES[data.type] ? data.type : 'general';
  const m = meta(type);

  // A savepoint keeps a notification problem from undoing the claim or decision it belongs to.
  const inTx = d.inTransaction;
  try {
    if (inTx) await d.exec('SAVEPOINT fi_notify');

    const n = await d.exec(
      `INSERT INTO public.notification
         (id_user, id_claim, id_item, type, severity, title, message, link, dedupe_key)
       VALUES
         (:user_id, :claim_id, :item_id, :type, :severity, :title, :message, :link, :dedupe_key)
       ON CONFLICT (id_user, dedupe_key) WHERE dedupe_key IS NOT NULL
       DO NOTHING`,
      {
        user_id: Number(data.user_id),
        claim_id: data.claim_id ? Number(data.claim_id) : null,
        item_id: data.item_id ? Number(data.item_id) : null,
        type,
        severity: m.severity,
        title: Crypto.protect('title', [...String(data.title)].slice(0, 150).join('')),
        message: Crypto.protect('message', [...String(data.message)].slice(0, 1000).join('')),
        link: safeLink(data.link ?? null),
        dedupe_key: data.dedupe_key ? String(data.dedupe_key).slice(0, 120) : null,
      },
    );

    if (inTx) await d.exec('RELEASE SAVEPOINT fi_notify');
    return n === 1;
  } catch (e) {
    if (inTx) {
      try {
        await d.exec('ROLLBACK TO SAVEPOINT fi_notify');
      } catch {
        /* the outer transaction is already unusable; the caller will roll it back */
      }
    }
    console.error('[FindIT] Notification could not be saved: ' + (e as Error).message);
    return false;
  }
}

// ---------------------------------------------------------------- read

export async function unreadCount(userId: number, d: Db = db): Promise<number> {
  return Number(
    (await d.val('SELECT COUNT(*) FROM public.notification WHERE id_user = :u AND is_read = FALSE', { u: userId })) ?? 0,
  );
}

export async function latestId(userId: number, d: Db = db): Promise<number> {
  return Number(
    (await d.val('SELECT COALESCE(MAX(id_notification), 0) FROM public.notification WHERE id_user = :u', { u: userId })) ?? 0,
  );
}

/** Newest notifications for the bell dropdown (read and unread). */
export async function recent(userId: number, limit = DROPDOWN_SIZE, d: Db = db): Promise<PresentedNotification[]> {
  const rows = await d.all(
    `${SELECT} WHERE id_user = :u ORDER BY created_at DESC, id_notification DESC LIMIT ${Math.max(1, Math.min(20, limit))}`,
    { u: userId },
  );
  return Crypto.decryptRows(rows).map(present);
}

/** Unread notifications newer than sinceId (used by polling to show a toast). */
export async function unreadSince(userId: number, sinceId: number, limit = 3, d: Db = db): Promise<PresentedNotification[]> {
  const rows = await d.all(
    `${SELECT} WHERE id_user = :u AND is_read = FALSE AND id_notification > :since
     ORDER BY id_notification DESC LIMIT ${Math.max(1, Math.min(5, limit))}`,
    { u: userId, since: sinceId },
  );
  return Crypto.decryptRows(rows).map(present);
}

function filterSql(filter: string): string {
  switch (filter) {
    case 'unread':
      return ' AND is_read = FALSE';
    case 'claims':
      // Older rows (before migration 007) have type "general" but belong to a claim.
      return " AND (type LIKE 'claim\\_%' OR (type = 'general' AND id_claim IS NOT NULL))";
    case 'items':
      return " AND type LIKE 'item\\_%'";
    default:
      return '';
  }
}

/** One page of notifications with server-side filtering. */
export async function page(userId: number, filter: string, pageNo: number, d: Db = db) {
  const f = (FILTERS as readonly string[]).includes(filter) ? filter : 'all';
  const where = ' WHERE id_user = :u' + filterSql(f);

  const total = Number((await d.val('SELECT COUNT(*) FROM public.notification' + where, { u: userId })) ?? 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.max(1, Math.min(pageNo, pages));
  const offset = (current - 1) * PAGE_SIZE;

  const rows = await d.all(
    `${SELECT}${where} ORDER BY created_at DESC, id_notification DESC LIMIT ${PAGE_SIZE} OFFSET ${offset}`,
    { u: userId },
  );

  return { rows: Crypto.decryptRows(rows).map(present), total, pages, page: current, filter: f };
}

/** Numbers for the filter tabs. */
export async function counts(userId: number, d: Db = db) {
  const row =
    (await d.one(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE is_read = FALSE) AS unread,
              COUNT(*) FILTER (WHERE type LIKE 'claim\\_%' OR (type = 'general' AND id_claim IS NOT NULL)) AS claims,
              COUNT(*) FILTER (WHERE type LIKE 'item\\_%') AS items
       FROM public.notification
       WHERE id_user = :u`,
      { u: userId },
    )) ?? {};
  return {
    all: Number(row.total ?? 0),
    unread: Number(row.unread ?? 0),
    claims: Number(row.claims ?? 0),
    items: Number(row.items ?? 0),
  };
}

/** One notification, only if it belongs to this student. */
export async function findOwn(userId: number, id: number, d: Db = db): Promise<PresentedNotification | null> {
  const row = await d.one(`${SELECT} WHERE id_notification = :id AND id_user = :u`, { id, u: userId });
  return row ? present(Crypto.decryptRow(row)) : null;
}

// --------------------------------------------------------------- write

/** The owner check is part of the UPDATE, so another student's ID changes nothing. */
export async function markRead(userId: number, id: number, d: Db = db): Promise<boolean> {
  const n = await d.exec(
    `UPDATE public.notification
     SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
     WHERE id_notification = :id AND id_user = :u AND is_read = FALSE`,
    { id, u: userId },
  );
  return n === 1;
}

export async function markAllRead(userId: number, d: Db = db): Promise<number> {
  return d.exec(
    `UPDATE public.notification
     SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
     WHERE id_user = :u AND is_read = FALSE`,
    { u: userId },
  );
}

// -------------------------------------------------------- presentation

/** Turn a decrypted database row into a clean object for output. */
export function present(row: Row): PresentedNotification {
  let type = String(row.type ?? 'general');
  const title = String(row.title ?? '');

  // Rows created before migration 007 have no type: work it out from the title.
  if (type === 'general') {
    if (title.toLowerCase().includes('approved')) type = 'claim_approved';
    else if (title.toLowerCase().includes('rejected')) type = 'claim_rejected';
  }

  const m = meta(type);
  const claimId = Number(row.id_claim ?? 0);
  const itemId = Number(row.id_item ?? 0);

  let link = safeLink(row.link ?? null);
  if (link === null && claimId > 0) link = '/my-claims#claim-' + claimId;
  else if (link === null && itemId > 0) link = '/item-detail?id=' + itemId;

  const created = String(row.created_at ?? '');
  const dateLabel = created !== '' ? fiDateTime(created).split(',')[0] : '';

  return {
    id: Number(row.id_notification),
    type,
    type_label: m.label,
    severity: m.severity,
    icon: m.icon,
    title,
    message: String(row.message ?? ''),
    link,
    is_read: !!row.is_read,
    ago: ago(Number(row.age_seconds ?? 0), dateLabel),
    created: created !== '' ? fiDateTime(created) : '',
  };
}

/** Where clicking a notification goes: marks it as read, then opens the target. */
export function openUrl(id: number): string {
  return '/notifications?open=' + id;
}

/**
 * HTML for one notification. Used by the page, the dropdown and the polling endpoint, so all
 * three look the same. Every value is escaped here. mode "menu" = compact (bell dropdown),
 * "page" = full (notification page).
 */
export function renderItem(n: PresentedNotification, mode: 'menu' | 'page' = 'menu'): string {
  const id = n.id;
  const unread = !n.is_read;

  let html =
    `<li class="fi-notif fi-notif--${esc(n.severity)}${unread ? ' is-unread' : ''}${mode === 'page' ? ' fi-notif--page' : ''}" data-notif-id="${id}">` +
    `<a class="fi-notif-link" href="${esc(openUrl(id))}">` +
    `<span class="fi-notif-icon" aria-hidden="true">${iconSvg(n.icon, 20)}</span>` +
    `<span class="fi-notif-body">` +
    `<span class="fi-notif-meta">` +
    `<span class="fi-notif-type">${esc(n.type_label)}</span>` +
    `<time class="fi-notif-time" title="${esc(n.created)}">${esc(n.ago)}</time>` +
    `</span>` +
    `<span class="fi-notif-title">${esc(n.title)}</span>` +
    `<span class="fi-notif-msg">${esc(n.message)}</span>` +
    (unread ? `<span class="visually-hidden">Unread</span>` : '') +
    `</span></a>`;

  // No manual "mark as read": opening the bell or the notification page marks everything as read.
  if (mode === 'page' && n.link !== null) {
    html += `<div class="fi-notif-actions"><a class="btn btn-outline-secondary btn-sm" href="${esc(openUrl(id))}">Open</a></div>`;
  }
  return html + '</li>';
}
