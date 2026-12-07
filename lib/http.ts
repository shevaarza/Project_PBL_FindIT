/**
 * Small helpers for Route Handlers (the POST targets of the forms and the JSON endpoints).
 */

/** 303 "See Other" redirect (the answer to a POST, like header('Location: ...'); exit;). Cookies set with next/headers are kept. */
export function redirectTo(path: string): Response {
  return new Response(null, { status: 303, headers: { Location: path } });
}

export function jsonResponse(status: number, payload: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    },
  });
}

export function textResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=UTF-8' } });
}

/** Read a posted form (urlencoded or multipart). Returns an empty form when the body is not a form. */
export async function readForm(req: Request): Promise<FormData> {
  try {
    return await req.formData();
  } catch {
    return new FormData();
  }
}

/** A string field of a posted form ('' when missing, like $_POST['x'] ?? ''). */
export function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

/** Positive integer from text, or null (filter_var(..., FILTER_VALIDATE_INT) with min 1). */
export function positiveInt(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!/^[0-9]+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}
