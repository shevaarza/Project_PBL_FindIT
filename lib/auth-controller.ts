import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db, pgCode } from './db';
import { appUrl } from './env';
import {
  CAMPUS_EMAIL_ERROR, campusEmailNim, isCampusStudentEmail, isValidEmail, normalizeCampusEmail,
} from './campus-email';
import { sendResetPasswordEmail } from './mailer';
import { findAdminByEmail } from './models/admin';
import { findValidByTokenHash, markResetUsed, createResetToken } from './models/password-reset';
import {
  createUser, emailExists, findUserByEmail, getPasswordHashById, studentIdExists, updatePassword,
} from './models/user';
import type { SessionUser } from './session';

// Port of app/controllers/AuthController.php. The session itself is written by the Route Handler
// (writeSession) from the `user` this returns.

export interface AuthResult {
  success: boolean;
  message?: string;
  role?: 'student' | 'admin';
  redirect?: string;
  user?: SessionUser;
}

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

export async function register(data: Record<string, string>): Promise<AuthResult> {
  const name = (data.name ?? '').trim();
  const email = normalizeCampusEmail(data.email ?? '');
  const phone = (data.phone ?? '').trim();
  if (!/^[0-9]{10,15}$/.test(phone)) {
    return { success: false, message: 'Please enter a valid phone number using 10 to 15 digits.' };
  }
  const studentId = (data.student_id ?? '').trim();
  const password = data.password ?? '';
  const confirmPassword = data.confirm_password ?? '';

  if (name === '' || email === '' || phone === '' || studentId === '' || password === '' || confirmPassword === '') {
    return { success: false, message: 'Please complete all required fields.' };
  }
  if (!isCampusStudentEmail(email)) return { success: false, message: CAMPUS_EMAIL_ERROR };
  const emailNim = campusEmailNim(email);
  if (!/^[0-9]{12}$/.test(studentId) || emailNim === null || studentId !== emailNim) {
    return { success: false, message: 'Your student ID must be 12 digits and match the NIM in your campus email.' };
  }
  if (!isValidEmail(email) || bytes(email) > 100 || bytes(name) > 50 || bytes(phone) > 15 || bytes(studentId) > 20) {
    return { success: false, message: 'Please check your information and try again.' };
  }
  if (password !== confirmPassword) return { success: false, message: 'The passwords do not match.' };
  if (bytes(password) < 8) return { success: false, message: 'Your password must contain at least 8 characters.' };

  try {
    if (await emailExists(email)) return { success: false, message: 'This campus email is already registered.' };
    if (await studentIdExists(studentId)) return { success: false, message: 'This student ID is already registered.' };

    const passwordHash = await bcrypt.hash(password, 10);
    const userId = await createUser(email, name, passwordHash, phone, studentId);

    return {
      success: true,
      message: 'Your account has been created. Welcome to FindIT!',
      role: 'student',
      redirect: '/',
      user: { id: userId, name, email, role: 'student' },
    };
  } catch (e) {
    if (pgCode(e) === '23505') {
      return { success: false, message: 'This campus email or student ID is already registered.' };
    }
    console.error('[FindIT] Registration failed: ' + (e as Error).message);
    return { success: false, message: 'Registration could not be completed. Please try again.' };
  }
}

export async function login(emailInput: string, password: string): Promise<AuthResult> {
  const email = normalizeCampusEmail(emailInput);
  if (email === '' || password === '') return { success: false, message: 'Please enter your email and password.' };

  try {
    // admin and student accounts live in different tables, so both are checked.
    const admin = await findAdminByEmail(email);
    if (admin !== null && (await bcrypt.compare(password, String(admin.password_admin)))) {
      return {
        success: true,
        role: 'admin',
        redirect: '/admin',
        user: {
          id: Number(admin.id_admin),
          name: admin.nama_admin,
          email: admin.email_admin,
          role: 'admin',
          access_level: admin.level_access,
        },
      };
    }

    if (!isCampusStudentEmail(email)) return { success: false, message: CAMPUS_EMAIL_ERROR };

    const user = await findUserByEmail(email);
    if (user !== null && (await bcrypt.compare(password, String(user.password_user)))) {
      return {
        success: true,
        role: 'student',
        redirect: '/',
        user: { id: Number(user.id_user), name: user.name_user, email: user.email_kampus, role: 'student' },
      };
    }
    return { success: false, message: 'Invalid email or password.' };
  } catch (e) {
    console.error('[FindIT] Login failed: ' + (e as Error).message);
    return { success: false, message: 'Login is temporarily unavailable. Please try again.' };
  }
}

export async function requestPasswordReset(emailInput: string): Promise<AuthResult> {
  const email = normalizeCampusEmail(emailInput);
  if (email === '' || !isValidEmail(email)) return { success: false, message: 'Please enter a valid campus email address.' };
  if (!isCampusStudentEmail(email)) return { success: false, message: CAMPUS_EMAIL_ERROR };

  const generic: AuthResult = {
    success: true,
    message: 'If that campus email is registered, we have sent a password reset link. Please check your inbox.',
  };

  try {
    const user = await findUserByEmail(email);
    if (user === null) return generic;

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await createResetToken(Number(user.id_user), tokenHash, 30);

    const resetUrl = appUrl() + '/reset-password?token=' + encodeURIComponent(rawToken);
    const sent = await sendResetPasswordEmail(user.email_kampus, user.name_user ?? 'Student', resetUrl);
    if (!sent) console.error('[FindIT] Failed to send password reset email to user ID ' + Number(user.id_user));
    return generic;
  } catch (e) {
    console.error('[FindIT] Password reset request error: ' + (e as Error).message);
    return { success: false, message: 'Unable to process your request right now. Please try again.' };
  }
}

export async function validateResetToken(rawTokenInput: string): Promise<boolean> {
  const rawToken = rawTokenInput.trim();
  if (!/^[a-f0-9]{64}$/.test(rawToken)) return false;
  try {
    return (await findValidByTokenHash(crypto.createHash('sha256').update(rawToken).digest('hex'))) !== null;
  } catch (e) {
    console.error('[FindIT] Token validation error: ' + (e as Error).message);
    return false;
  }
}

export async function resetPassword(rawTokenInput: string, password: string, confirmPassword: string): Promise<AuthResult> {
  const rawToken = rawTokenInput.trim();
  if (!/^[a-f0-9]{64}$/.test(rawToken)) return { success: false, message: 'This password reset link is invalid or has expired.' };
  if (password === '' || confirmPassword === '') return { success: false, message: 'Please enter and confirm your new password.' };
  if (password !== confirmPassword) return { success: false, message: 'The passwords do not match.' };
  if (bytes(password) < 8) return { success: false, message: 'Your password must contain at least 8 characters.' };

  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  try {
    const resetRow = await findValidByTokenHash(tokenHash);
    if (resetRow === null) return { success: false, message: 'This password reset link is invalid or has expired.' };

    const userId = Number(resetRow.id_user);
    const oldHash = await getPasswordHashById(userId);
    if (oldHash === null) return { success: false, message: 'Could not find your account. Please try again.' };
    if (await bcrypt.compare(password, oldHash)) {
      return { success: false, message: 'Your new password must be different from your previous password.' };
    }

    const newHash = await bcrypt.hash(password, 10);
    const used = await db.tx(async (t) => {
      if (!(await markResetUsed(Number(resetRow.id_reset), t))) return false;
      await updatePassword(userId, newHash, t);
      return true;
    });
    if (!used) return { success: false, message: 'This password reset link has already been used.' };
    return { success: true, message: 'Your password has been updated. You can now sign in.' };
  } catch (e) {
    console.error('[FindIT] Password reset failed: ' + (e as Error).message);
    return { success: false, message: 'Could not update your password. Please try again.' };
  }
}
