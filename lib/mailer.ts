import nodemailer from 'nodemailer';
import { mailEncryption, mailFromAddress, mailFromName, mailHost, mailPassword, mailPort, mailUsername } from './env';
import { esc } from './html';
import { isValidEmail } from './campus-email';

/**
 * SMTP mailer (app/helpers/mailer.php). Supports plain SMTP (Mailpit on 127.0.0.1:1025),
 * STARTTLS (port 587, MAIL_ENCRYPTION=tls) and SMTPS (port 465, MAIL_ENCRYPTION=ssl).
 */

export async function sendResetPasswordEmail(toEmail: string, toName: string, resetUrl: string): Promise<boolean> {
  const safeName = toName.replace(/[\r\n]+/g, ' ').trim();
  const subject = 'Reset your FindIT password';
  const shownName = safeName !== '' ? safeName : 'Student';

  const textBody =
    `Hi ${shownName},\r\n\r\n` +
    `We received a request to reset your FindIT account password.\r\n` +
    `Open the link below to set a new password (valid for 30 minutes):\r\n\r\n` +
    `${resetUrl}\r\n\r\n` +
    `If you did not request this, you can safely ignore this email.\r\n`;

  const htmlBody =
    `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.6;">` +
    `<p>Hi ${esc(shownName)},</p>` +
    `<p>We received a request to reset your <strong>FindIT</strong> account password.</p>` +
    `<p><a href="${esc(resetUrl)}" style="display:inline-block;padding:10px 18px;background:#0d6efd;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Reset Password</a></p>` +
    `<p>Or copy and paste this link into your browser (valid for 30 minutes):<br><a href="${esc(resetUrl)}">${esc(resetUrl)}</a></p>` +
    `<p style="color:#6b7280;font-size:13px;">If you did not request a password reset, you can safely ignore this email.</p>` +
    `</body></html>`;

  return sendMail(toEmail, toName, subject, textBody, htmlBody);
}

/** Verification link for the campus email (sent when the student presses "Send verification email"). */
export async function sendVerificationEmail(toEmail: string, toName: string, verifyUrl: string): Promise<boolean> {
  const safeName = toName.replace(/[\r\n]+/g, ' ').trim();
  const subject = 'Verify your FindIT campus email';
  const shownName = safeName !== '' ? safeName : 'Student';

  const textBody =
    `Hi ${shownName},\r\n\r\n` +
    `Please confirm that this campus email belongs to you.\r\n` +
    `Open the link below to verify your FindIT account (valid for 60 minutes):\r\n\r\n` +
    `${verifyUrl}\r\n\r\n` +
    `After that you can report found items and claim items.\r\n` +
    `If you did not request this, you can safely ignore this email.\r\n`;

  const htmlBody =
    `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.6;">` +
    `<p>Hi ${esc(shownName)},</p>` +
    `<p>Please confirm that this campus email belongs to you, so your <strong>FindIT</strong> account can be verified.</p>` +
    `<p><a href="${esc(verifyUrl)}" style="display:inline-block;padding:10px 18px;background:#0f3d2e;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Verify my email</a></p>` +
    `<p>Or copy and paste this link into your browser (valid for 60 minutes):<br><a href="${esc(verifyUrl)}">${esc(verifyUrl)}</a></p>` +
    `<p style="color:#6b7280;font-size:13px;">After that you can report found items and claim items. If you did not request this, you can safely ignore this email.</p>` +
    `</body></html>`;

  return sendMail(toEmail, toName, subject, textBody, htmlBody);
}

/** Sends one email through the SMTP settings in .env. Returns false (and logs) on any failure. */
export async function sendMail(
  toEmail: string,
  toName: string,
  subject: string,
  textBody: string,
  htmlBody: string,
): Promise<boolean> {
  const host = mailHost();
  const port = mailPort();
  const username = mailUsername();
  let password = mailPassword();
  const encryption = mailEncryption();
  let fromAddress = mailFromAddress();
  const fromName = mailFromName();

  // Strip spaces if a 16-character Gmail App Password was pasted with spaces.
  if (host.toLowerCase().includes('gmail.com')) password = password.replace(/ /g, '');

  // Gmail rejects/spams .local sender addresses; default From to MAIL_USERNAME when set.
  if (username !== '' && isValidEmail(username) && (fromAddress === '' || fromAddress.toLowerCase().endsWith('.local'))) {
    fromAddress = username;
  }

  const safeName = toName.replace(/[\r\n]+/g, ' ').trim();
  const safeFromName = fromName.replace(/[\r\n]+/g, ' ').trim() || 'FindIT';
  const safeTo = toEmail.replace(/[\r\n]+/g, '').trim();

  if (safeTo === '' || !isValidEmail(safeTo)) return false;

  const transport = nodemailer.createTransport({
    host,
    port,
    secure: encryption === 'ssl',
    requireTLS: encryption === 'tls',
    ignoreTLS: encryption === '',
    auth: username !== '' && password !== '' ? { user: username, pass: password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 15_000,
  });

  try {
    await transport.sendMail({
      from: { name: safeFromName, address: fromAddress },
      to: { name: safeName !== '' ? safeName : safeTo, address: safeTo },
      subject,
      text: textBody,
      html: htmlBody,
    });
    return true;
  } catch (e) {
    console.error(`[FindIT] SMTP error (${host}:${port}): ${(e as Error).message}`);
    return false;
  } finally {
    transport.close();
  }
}
