import type { User } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { authenticate, createSession, destroySession, hashPassword, verifyPassword } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { decryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { sendEmail } from '../../shared/email.js';
import { notFound, unauthorized } from '../../shared/errors.js';
import { permissionsFor } from '../../shared/permissions.js';
import { loadSecurity, newToken, normaliseRecoveryCode, passwordRule, sha256 } from '../../shared/security.js';
import { loadModules } from '../../shared/modules.js';
import { verifyCode } from '../../shared/totp.js';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.')),
  password: z.string().min(1, 'Enter your password.').max(200),
});

// Compared against when the email is unknown, so response time does not reveal which emails exist.
const dummyHash = await hashPassword('nexora-timing-equaliser');
const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
const CHALLENGE_MINUTES = 5;
const MAX_CODE_ATTEMPTS = 5;
export const RESET_HOURS = 1;

/**
 * Checks a two-step code: six digits from the authenticator app, or one of the
 * recovery codes. Either is consumed, so neither works twice. The database
 * update is conditional, so two requests with the same code cannot both pass.
 */
export async function consumeSecondFactor(user: Pick<User, 'id' | 'twoFactorSecret' | 'twoFactorLastStep' | 'recoveryCodes'>, code: string): Promise<'totp' | 'recovery' | null> {
  if (!user.twoFactorSecret) return null;
  const step = verifyCode(decryptJson<string>(user.twoFactorSecret), code, user.twoFactorLastStep);
  if (step !== null) {
    const done = await db.user.updateMany({ where: { id: user.id, OR: [{ twoFactorLastStep: null }, { twoFactorLastStep: { lt: step } }] }, data: { twoFactorLastStep: step } });
    return done.count ? 'totp' : null;
  }
  const hash = sha256(normaliseRecoveryCode(code));
  if (!user.recoveryCodes.includes(hash)) return null;
  const done = await db.user.updateMany({ where: { id: user.id, recoveryCodes: { has: hash } }, data: { recoveryCodes: user.recoveryCodes.filter((c) => c !== hash) } });
  return done.count ? 'recovery' : null;
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/login', strict, async (req, reply) => {
    const { email, password } = loginSchema.parse(req.body);
    const user = await db.user.findUnique({ where: { email } });
    const ok = await verifyPassword(password, user?.passwordHash ?? dummyHash);
    if (!user || !ok || !user.isActive) throw unauthorized('Incorrect email or password.');

    if (user.twoFactorEnabledAt) {
      // The password was right, but nobody is signed in yet: a short-lived ticket for the second step.
      const token = newToken();
      await db.loginChallenge.deleteMany({ where: { OR: [{ userId: user.id }, { expiresAt: { lt: new Date() } }] } });
      await db.loginChallenge.create({ data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + CHALLENGE_MINUTES * 60_000) } });
      return { ok: true, twoFactorRequired: true, challenge: token };
    }
    await createSession(user.id, req, reply);
    await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await audit(user, { action: 'auth.login', entityType: 'User', entityId: user.id, summary: `${user.name} signed in` });
    return { ok: true };
  });

  app.post('/auth/login/verify', strict, async (req, reply) => {
    const { challenge, code } = z.object({ challenge: z.string().min(10).max(100), code: z.string().trim().min(6, 'Enter the code.').max(20) }).parse(req.body);
    const row = await db.loginChallenge.findUnique({ where: { tokenHash: sha256(challenge) }, include: { user: true } });
    const expired = unauthorized('This sign-in has expired. Enter your password again.');
    if (!row || row.expiresAt < new Date() || !row.user.isActive) throw expired;
    if (row.attempts >= MAX_CODE_ATTEMPTS) {
      await db.loginChallenge.delete({ where: { id: row.id } });
      await audit(row.user, { action: 'auth.2fa_locked', entityType: 'User', entityId: row.userId, summary: `Too many wrong two-step codes for ${row.user.name}` });
      throw expired;
    }
    const method = await consumeSecondFactor(row.user, code);
    if (!method) {
      await db.loginChallenge.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      throw unauthorized('That code is not right. Check the app and try again.');
    }
    await db.loginChallenge.delete({ where: { id: row.id } });
    await createSession(row.userId, req, reply);
    await db.user.update({ where: { id: row.userId }, data: { lastLoginAt: new Date() } });
    await audit(row.user, { action: 'auth.login', entityType: 'User', entityId: row.userId, summary: `${row.user.name} signed in with ${method === 'totp' ? 'a two-step code' : 'a recovery code'}` });
    return { ok: true, usedRecoveryCode: method === 'recovery', recoveryCodesLeft: method === 'recovery' ? row.user.recoveryCodes.length - 1 : undefined };
  });

  app.post('/auth/logout', async (req, reply) => {
    await destroySession(req, reply);
    return { ok: true };
  });

  // ── Forgotten password ──

  // Always answers the same way, whether or not the address belongs to anyone.
  app.post('/auth/forgot', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const { email } = z.object({ email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.')) }).parse(req.body);
    const user = await db.user.findUnique({ where: { email } });
    if (user?.isActive) {
      const token = newToken();
      await db.passwordReset.deleteMany({ where: { userId: user.id, usedAt: null, createdById: null } });
      await db.passwordReset.create({ data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + RESET_HOURS * 3_600_000) } });
      await sendEmail({ to: user.email, subject: 'Reset your NEXORA password', text: `Hello ${user.name},\n\nUse this link to choose a new password. It works once and expires in ${RESET_HOURS} hour.\n\n${config.appOrigins[0]}/reset/${token}\n\nIf you did not ask for this, ignore this message.` });
      await audit(user, { action: 'auth.reset_requested', entityType: 'User', entityId: user.id, summary: `A password reset was requested for ${user.name}` });
    }
    return { ok: true };
  });

  const resetOf = async (token: string) => {
    const row = await db.passwordReset.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
    if (!row || row.usedAt || row.expiresAt < new Date() || !row.user.isActive) throw notFound('Reset link');
    return row;
  };
  const tokenParam = z.object({ token: z.string().min(10).max(100) });

  app.get('/auth/reset/:token', strict, async (req) => {
    const row = await resetOf(tokenParam.parse(req.params).token);
    return { name: row.user.name, twoFactor: !!row.user.twoFactorEnabledAt };
  });

  app.post('/auth/reset/:token', strict, async (req) => {
    const row = await resetOf(tokenParam.parse(req.params).token);
    const { password } = z.object({ password: passwordRule }).parse(req.body);
    const passwordHash = await hashPassword(password);
    await db.$transaction(async (tx) => {
      const done = await tx.passwordReset.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
      if (!done.count) throw notFound('Reset link');
      await tx.user.update({ where: { id: row.userId }, data: { passwordHash, passwordChangedAt: new Date() } });
      // Whoever knew the old password is signed out everywhere, and other pending links stop working.
      await tx.session.deleteMany({ where: { userId: row.userId } });
      await tx.loginChallenge.deleteMany({ where: { userId: row.userId } });
      await tx.passwordReset.deleteMany({ where: { userId: row.userId, usedAt: null } });
      await audit(row.user, { action: 'auth.password_reset', entityType: 'User', entityId: row.userId, summary: `${row.user.name} chose a new password from a reset link` }, tx);
    });
    // Two-step sign-in is untouched: a reset link alone never gets past it.
    return { ok: true };
  });

  app.get('/auth/me', { preHandler: authenticate }, async (req) => {
    const [org, employee, account, policy] = await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: req.user.organizationId }, select: { name: true, isDemo: true } }),
      req.user.employeeId ? db.employee.findUnique({ where: { id: req.user.employeeId }, select: { jobTitle: true, avatarUrl: true } }) : null,
      db.user.findUniqueOrThrow({ where: { id: req.user.id }, select: { twoFactorEnabledAt: true } }),
      loadSecurity(req.user.organizationId),
    ]);
    // Documents whose current version this person has not accepted yet.
    const required = await db.policyDocument.findMany({ where: { organizationId: req.user.organizationId, isActive: true, requiresAcknowledgement: true }, select: { version: true, acknowledgements: { where: { userId: req.user.id }, select: { version: true } } } });
    const pending = required.filter((d) => !d.acknowledgements.some((a) => a.version === d.version)).length;
    return {
      user: {
        id: req.user.id,
        name: req.user.name,
        email: req.user.email,
        systemRole: req.user.systemRole,
        employeeId: req.user.employeeId,
        jobTitle: employee?.jobTitle ?? null,
        avatarUrl: employee?.avatarUrl ?? null,
        permissions: permissionsFor(req.user.systemRole),
        twoFactorEnabled: !!account.twoFactorEnabledAt,
        /** True when the organisation requires two-step sign-in for this role and it is not set up yet. */
        mustSetUpTwoFactor: policy.requireTwoFactorFor.includes(req.user.systemRole) && !account.twoFactorEnabledAt,
      },
      organization: org,
      /** Optional modules the organisation has switched on. The menu follows this; the server enforces it. */
      modules: await loadModules(req.user.organizationId),
      policiesToRead: pending,
    };
  });
}
