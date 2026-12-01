import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../../shared/audit.js';
import { hashPassword, verifyPassword } from '../../shared/auth.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { loadSecurity, newRecoveryCodes, passwordRule } from '../../shared/security.js';
import { newSecret, otpauthUrl, verifyCode } from '../../shared/totp.js';
import { consumeSecondFactor } from '../auth/routes.js';
import { notify } from '../notifications/service.js';

/**
 * A person's own account: password, two-step sign-in, and where they are
 * signed in. Every change that weakens the account asks for the password
 * again, so an unattended, unlocked browser is not enough to make it.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
const ISSUER = 'NEXORA';

const me = (req: FastifyRequest) => db.user.findUniqueOrThrow({ where: { id: req.user.id } });
async function confirmPassword(req: FastifyRequest, password: string) {
  const user = await me(req);
  if (!(await verifyPassword(password, user.passwordHash))) throw fieldError('password', 'That is not your current password.');
  return user;
}
/** Tells the account owner about a security change, in case it was not them. */
const alert = (req: FastifyRequest, title: string, body: string) => notify(req.user.organizationId, [{ userId: req.user.id, type: 'SECURITY_ALERT', title, body, link: '/settings?tab=security' }]);

export async function accountRoutes(app: FastifyInstance) {
  app.get('/account', async (req) => {
    const [user, sessions, policy] = await Promise.all([
      me(req),
      db.session.findMany({ where: { userId: req.user.id, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, select: { id: true, userAgent: true, ipAddress: true, createdAt: true } }),
      loadSecurity(req.user.organizationId),
    ]);
    return {
      name: user.name, email: user.email, systemRole: user.systemRole, lastLoginAt: user.lastLoginAt, passwordChangedAt: user.passwordChangedAt,
      twoFactor: { enabled: !!user.twoFactorEnabledAt, enabledAt: user.twoFactorEnabledAt, recoveryCodesLeft: user.twoFactorEnabledAt ? user.recoveryCodes.length : 0, required: policy.requireTwoFactorFor.includes(user.systemRole) },
      sessions: sessions.map((s) => ({ ...s, current: s.id === req.sessionId })),
    };
  });

  app.post('/account/password', strict, async (req) => {
    const input = z.object({ password: z.string().min(1, 'Enter your current password.').max(200), newPassword: passwordRule }).parse(req.body);
    const user = await confirmPassword(req, input.password);
    if (await verifyPassword(input.newPassword, user.passwordHash)) throw fieldError('newPassword', 'Choose a password you have not just been using.');
    const passwordHash = await hashPassword(input.newPassword);
    await db.$transaction([
      db.user.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date() } }),
      // Everywhere else is signed out; this browser stays signed in.
      db.session.deleteMany({ where: { userId: user.id, id: { not: req.sessionId } } }),
      db.passwordReset.deleteMany({ where: { userId: user.id, usedAt: null } }),
    ]);
    await audit(req.user, { action: 'auth.password_changed', entityType: 'User', entityId: user.id, summary: `${user.name} changed their password` });
    await alert(req, 'Your password was changed', 'Other devices were signed out. If this was not you, tell an administrator now.');
    return { ok: true };
  });

  app.delete('/account/sessions/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    if (id === req.sessionId) throw conflict('To end this session, sign out.');
    const done = await db.session.deleteMany({ where: { id, userId: req.user.id } });
    if (!done.count) throw notFound('Session');
    return reply.status(204).send();
  });

  app.post('/account/sessions/revoke-others', async (req) => {
    const done = await db.session.deleteMany({ where: { userId: req.user.id, id: { not: req.sessionId } } });
    return { ended: done.count };
  });

  // ── Two-step sign-in ──

  /** Step 1: a new secret, kept aside until a code proves the app has it. Nothing changes for sign-in yet. */
  app.post('/account/2fa/setup', strict, async (req) => {
    const { password } = z.object({ password: z.string().min(1, 'Enter your password.').max(200) }).parse(req.body);
    const user = await confirmPassword(req, password);
    if (user.twoFactorEnabledAt) throw conflict('Two-step sign-in is already on.');
    const secret = newSecret();
    await db.user.update({ where: { id: user.id }, data: { twoFactorSecret: encryptJson(secret), twoFactorLastStep: null } });
    return { secret, otpauthUrl: otpauthUrl(secret, user.email, ISSUER) };
  });

  /** Step 2: a correct code turns it on and returns the recovery codes, once. */
  app.post('/account/2fa/enable', strict, async (req) => {
    const { code } = z.object({ code: z.string().trim().min(6, 'Enter the six-digit code.').max(10) }).parse(req.body);
    const user = await me(req);
    if (user.twoFactorEnabledAt) throw conflict('Two-step sign-in is already on.');
    if (!user.twoFactorSecret) throw conflict('Start the setup first.');
    const step = verifyCode(decryptJson<string>(user.twoFactorSecret), code, null);
    if (step === null) throw fieldError('code', 'That code is not right. Check the time on your phone and try the next code.');
    const { codes, hashes } = newRecoveryCodes();
    await db.user.update({ where: { id: user.id }, data: { twoFactorEnabledAt: new Date(), twoFactorLastStep: step, recoveryCodes: hashes } });
    await audit(req.user, { action: 'auth.2fa_enabled', entityType: 'User', entityId: user.id, summary: `${user.name} turned on two-step sign-in` });
    await alert(req, 'Two-step sign-in is on', 'You will be asked for a code each time you sign in.');
    return { recoveryCodes: codes };
  });

  const reauth = z.object({ password: z.string().min(1, 'Enter your password.').max(200), code: z.string().trim().min(6, 'Enter a code.').max(20) });
  async function confirmBoth(req: FastifyRequest) {
    const input = reauth.parse(req.body);
    const user = await confirmPassword(req, input.password);
    if (!user.twoFactorEnabledAt) throw conflict('Two-step sign-in is not on.');
    if (!(await consumeSecondFactor(user, input.code))) throw fieldError('code', 'That code is not right.');
    return user;
  }

  app.post('/account/2fa/disable', strict, async (req) => {
    const policy = await loadSecurity(req.user.organizationId);
    if (policy.requireTwoFactorFor.includes(req.user.systemRole)) throw forbidden('Your organisation requires two-step sign-in for your role, so it cannot be turned off.');
    const user = await confirmBoth(req);
    await db.user.update({ where: { id: user.id }, data: { twoFactorEnabledAt: null, twoFactorSecret: null, twoFactorLastStep: null, recoveryCodes: [] } });
    await audit(req.user, { action: 'auth.2fa_disabled', entityType: 'User', entityId: user.id, summary: `${user.name} turned off two-step sign-in` });
    await alert(req, 'Two-step sign-in was turned off', 'If this was not you, change your password and tell an administrator now.');
    return { ok: true };
  });

  /** Replaces all recovery codes. The old ones stop working. */
  app.post('/account/2fa/recovery-codes', strict, async (req) => {
    const user = await confirmBoth(req);
    const { codes, hashes } = newRecoveryCodes();
    await db.user.update({ where: { id: user.id }, data: { recoveryCodes: hashes } });
    await audit(req.user, { action: 'auth.recovery_codes_replaced', entityType: 'User', entityId: user.id, summary: `${user.name} replaced their recovery codes` });
    return { recoveryCodes: codes };
  });
}
