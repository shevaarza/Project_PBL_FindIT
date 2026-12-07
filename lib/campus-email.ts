// Only Polinema student accounts may register or sign in:  <12-digit NIM>@student.polinema.ac.id

export const CAMPUS_EMAIL_DOMAIN = 'student.polinema.ac.id';

export const CAMPUS_EMAIL_ERROR = 'Please use your student email in the format NIM@student.polinema.ac.id.';

/** Emails are compared in lowercase everywhere (storage, lookup, login). */
export function normalizeCampusEmail(email: string): string {
  return email.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export function isCampusStudentEmail(email: string): boolean {
  // ^...$ without the multiline flag: a trailing newline cannot sneak through (trimmed anyway).
  return /^[0-9]{12}@student\.polinema\.ac\.id$/.test(normalizeCampusEmail(email));
}

/** The NIM taken from the email address, if it is a valid campus student email. */
export function campusEmailNim(email: string): string | null {
  const e = normalizeCampusEmail(email);
  if (!isCampusStudentEmail(e)) return null;
  return e.slice(0, e.indexOf('@'));
}

/** filter_var($email, FILTER_VALIDATE_EMAIL) - a practical check. */
export function isValidEmail(email: string): boolean {
  return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(
    email,
  );
}
