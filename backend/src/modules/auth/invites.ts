import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import { createSession, hashPassword, requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { emailEnabled, sendEmail } from '../../shared/email.js';
import { AppError, conflict, notFound } from '../../shared/errors.js';
import { canManageEmployee, employeeScope } from '../../shared/scope.js';

/**
 * Portal invitations. HR creates a one-time link for an employee; opening it
 * lets them choose a password, which creates their login.
 *
 * The link is the credential, so: the token is random (256 bits), only its
 * hash is stored, it works once, and it expires.
 */
const INVITE_DAYS = 7;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const tokenParam = z.object({ token: z.string().min(20).max(100) });
const passwordInput = z.object({
  password: z.string().min(10, 'Use at least 10 characters.').max(200).refine((p) => new Set(p).size >= 5, 'Choose something less repetitive.'),
});
// One message for every failure, so a link reveals nothing about why it does not work.
const invalid = () => new AppError(404, 'INVITE_INVALID', 'This invitation link is not valid or has expired. Ask People Operations for a new one.');

async function findValid(token: string) {
  const invite = await db.userInvite.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { employee: { select: { id: true, fullName: true, email: true, status: true, organizationId: true, user: { select: { id: true } }, organization: { select: { name: true } } } } },
  });
  if (!invite || invite.acceptedAt || invite.expiresAt < new Date() || invite.employee.user || invite.employee.status === 'DEPARTED') throw invalid();
  return invite;
}

/** Signed-in routes. */
export async function inviteRoutes(app: FastifyInstance) {
  app.post('/employees/:id/invite', { preHandler: requirePermission('employees:update') }, async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const e = await db.employee.findFirst({
      where: { AND: [await employeeScope(req.user), { id }] },
      select: { id: true, fullName: true, email: true, personalEmail: true, status: true, user: { select: { id: true } } },
    });
    if (!e || !(await canManageEmployee(req.user, e.id))) throw notFound('Employee');
    if (e.user) throw conflict(`${e.fullName} already has a login.`);
    if (e.status === 'DEPARTED') throw conflict('Someone who has left cannot be invited.');

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 86_400_000);
    await db.$transaction(async (tx) => {
      // A new invitation replaces any earlier one that was not used.
      await tx.userInvite.deleteMany({ where: { employeeId: e.id, acceptedAt: null } });
      await tx.userInvite.create({ data: { employeeId: e.id, tokenHash: hashToken(token), expiresAt, createdById: req.user.id } });
      await audit(req.user, { action: 'invite.created', entityType: 'Employee', entityId: e.id, employeeId: e.id, summary: `${req.user.name} invited ${e.fullName} to the portal` }, tx);
    });

    const link = `${config.appOrigins[0]}/invite/${token}`;
    // Before day one there is no work mailbox, so the personal address is preferred.
    const to = e.personalEmail ?? e.email;
    const emailed = emailEnabled
      ? await sendEmail({ to, subject: 'Set up your NEXORA account', text: `Hello ${e.fullName},\n\nUse this link to choose a password and open your portal. It works once and expires in ${INVITE_DAYS} days.\n\n${link}` })
      : false;
    // The link is returned once, to the person who created it, so it can be sent by hand.
    return { link, expiresAt, emailedTo: emailed ? to : null, signInEmail: e.email };
  });
}

/** Routes for the person holding the link. No session required. */
export async function publicInviteRoutes(app: FastifyInstance) {
  const limit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  app.get('/auth/invite/:token', limit, async (req) => {
    const invite = await findValid(tokenParam.parse(req.params).token);
    return { fullName: invite.employee.fullName, organizationName: invite.employee.organization.name, signInEmail: invite.employee.email, expiresAt: invite.expiresAt };
  });

  app.post('/auth/invite/:token', limit, async (req, reply) => {
    const { password } = passwordInput.parse(req.body);
    const invite = await findValid(tokenParam.parse(req.params).token);
    const e = invite.employee;
    const passwordHash = await hashPassword(password);

    const user = await db.$transaction(async (tx) => {
      // Claim the invitation first: only one request can flip it from unused to used.
      const { count } = await tx.userInvite.updateMany({ where: { id: invite.id, acceptedAt: null }, data: { acceptedAt: new Date() } });
      if (count === 0) throw invalid();
      const created = await tx.user.create({ data: { organizationId: e.organizationId, email: e.email.toLowerCase(), name: e.fullName, passwordHash, systemRole: 'EMPLOYEE', employeeId: e.id } });
      // Their own tasks on open transitions were waiting for them to exist. Finished ones
      // are linked too, so the portal shows the whole list rather than only what is left.
      await tx.workflowTask.updateMany({
        where: { ownerRole: 'EMPLOYEE', assigneeId: null, workflow: { transitionCase: { employeeId: e.id, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] } } } },
        data: { assigneeId: created.id },
      });
      await audit({ organizationId: e.organizationId, id: created.id }, { action: 'invite.accepted', entityType: 'User', entityId: created.id, employeeId: e.id, summary: `${e.fullName} set up their portal login` }, tx);
      return created;
    });
    // Signs this browser in as the new user (replacing any other session cookie it held).
    await createSession(user.id, req, reply);
    return { ok: true };
  });
}
