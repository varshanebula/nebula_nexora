import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { daysBetween } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { reportingLineIds } from '../../shared/scope.js';
import { notify } from '../notifications/service.js';
import { createOffboarding } from '../transitions/impact.js';

/**
 * Resignations.
 *
 * An employee tells the organisation they intend to leave. That is all it is: it
 * starts nothing by itself. People Operations accept it, which drafts the
 * offboarding with the agreed last day, and the offboarding is then approved
 * and run like any other. Until it is accepted the employee can withdraw it.
 *
 * - The reason is stored encrypted. The employee, their managers and People
 *   Operations can read it; nobody else can.
 * - Nobody accepts their own resignation.
 * - Managers see resignations in their reporting line but do not decide them.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const dateOnly = z.iso.date('Enter a date.').transform((d) => new Date(`${d}T00:00:00.000Z`));
const submitInput = z.object({ lastWorkingDay: dateOnly, reason: z.string().trim().min(10, 'Say a little about why, so the right people can follow up.').max(2000) });
const acceptInput = z.object({ lastWorkingDay: dateOnly, templateId: z.string().optional(), note: z.string().trim().max(500).optional() });

type Row = Awaited<ReturnType<typeof db.resignation.findFirstOrThrow>>;
const isHr = (user: AuthUser) => can(user.systemRole, 'transitions:view_all');

async function present(user: AuthUser, rows: (Row & { employee: { id: string; fullName: string; jobTitle: string; managerId: string | null } })[]) {
  const names = await db.user.findMany({ where: { id: { in: rows.map((r) => r.decidedById).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
  return rows.map((r) => ({
    id: r.id, status: r.status, proposedLastDay: r.proposedLastDay, agreedLastDay: r.agreedLastDay, submittedAt: r.createdAt, decidedAt: r.decidedAt,
    decidedBy: names.find((n) => n.id === r.decidedById)?.name ?? null, note: r.decisionNote, transitionCaseId: r.transitionCaseId,
    reason: decryptJson<{ reason: string }>(r.reasonEncrypted).reason,
    employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle },
    isOwn: r.employeeId === user.employeeId,
    can: {
      withdraw: r.employeeId === user.employeeId && r.status === 'SUBMITTED',
      accept: isHr(user) && r.employeeId !== user.employeeId && r.status === 'SUBMITTED',
    },
  }));
}
const include = { employee: { select: { id: true, fullName: true, jobTitle: true, managerId: true } } } as const;

export async function resignationRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });

  /** Your own: the latest one, and whether you can submit a new one. */
  app.get('/resignations/mine', async (req) => {
    const user = req.user;
    if (!user.employeeId) return { linked: false as const };
    const [employee, rows, openCase] = await Promise.all([
      db.employee.findUniqueOrThrow({ where: { id: user.employeeId }, select: { status: true } }),
      db.resignation.findMany({ where: { employeeId: user.employeeId }, orderBy: { createdAt: 'desc' }, take: 1, include }),
      db.transitionCase.count({ where: { employeeId: user.employeeId, type: 'OFFBOARDING', status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] } } }),
    ]);
    const current = (await present(user, rows))[0] ?? null;
    return { linked: true as const, current, canSubmit: employee.status === 'ACTIVE' && !openCase && current?.status !== 'SUBMITTED' };
  });

  app.post('/resignations', async (req, reply) => {
    const user = req.user;
    if (!user.employeeId) throw forbidden('Your login is not linked to an employee record.');
    const input = submitInput.parse(req.body);
    const employee = await db.employee.findUniqueOrThrow({ where: { id: user.employeeId }, select: { id: true, fullName: true, status: true, managerId: true } });
    if (employee.status !== 'ACTIVE') throw conflict(employee.status === 'ON_NOTICE' ? 'Your departure is already in progress.' : 'Only a current employee can resign.');
    if (daysBetween(new Date(), input.lastWorkingDay) < 0) throw fieldError('lastWorkingDay', 'Choose today or a future date.');
    if (await db.transitionCase.count({ where: { employeeId: employee.id, type: 'OFFBOARDING', status: { in: ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] } } })) throw conflict('Your departure is already being arranged. Talk to People Operations.');

    const created = await db.$transaction(async (tx) => {
      // One open resignation per person, even if two requests arrive together.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`resign:${employee.id}`}))`;
      if (await tx.resignation.count({ where: { employeeId: employee.id, status: 'SUBMITTED' } })) throw conflict('You have already submitted a resignation. Withdraw it first if you want to change it.');
      const row = await tx.resignation.create({ data: { organizationId: user.organizationId, employeeId: employee.id, proposedLastDay: input.lastWorkingDay, reasonEncrypted: encryptJson({ reason: input.reason }) } });
      // The reason and the date stay out of the audit trail.
      await audit(user, { action: 'resignation.submitted', entityType: 'Resignation', entityId: row.id, summary: `${user.name} submitted their resignation` }, tx);
      return row;
    });
    const [hr, manager] = await Promise.all([
      db.user.findMany({ where: { organizationId: user.organizationId, isActive: true, systemRole: { in: ['HR', 'ADMIN'] }, id: { not: user.id } }, select: { id: true } }),
      employee.managerId ? db.user.findFirst({ where: { employeeId: employee.managerId, isActive: true }, select: { id: true } }) : null,
    ]);
    const tell = [...new Set([...hr.map((u) => u.id), ...(manager ? [manager.id] : [])])];
    await notify(user.organizationId, tell.map((userId) => ({ userId, type: 'APPROVAL_REQUIRED' as const, title: `${employee.fullName} has resigned`, body: 'Open it to read the details. People Operations accept it to start the offboarding.', link: '/offboarding?resignations=1' })));
    return reply.status(201).send({ id: created.id });
  });

  app.post('/resignations/:id/withdraw', async (req) => {
    const { id } = idParam.parse(req.params);
    const row = await db.resignation.findFirst({ where: { id, organizationId: req.user.organizationId, employeeId: req.user.employeeId ?? '-' }, include });
    if (!row) throw notFound('Resignation');
    const done = await db.resignation.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
    if (!done.count) throw conflict(row.status === 'ACCEPTED' ? 'It has already been accepted. Talk to People Operations if you have changed your mind.' : 'This resignation is already withdrawn.');
    await audit(req.user, { action: 'resignation.withdrawn', entityType: 'Resignation', entityId: id, summary: `${req.user.name} withdrew their resignation` });
    const hr = await db.user.findMany({ where: { organizationId: req.user.organizationId, isActive: true, systemRole: { in: ['HR', 'ADMIN'] }, id: { not: req.user.id } }, select: { id: true } });
    await notify(req.user.organizationId, hr.map((u) => ({ userId: u.id, type: 'APPROVAL_REQUIRED' as const, title: `${row.employee.fullName} withdrew their resignation`, link: '/offboarding?resignations=1' })));
    return { ok: true };
  });

  /** People Operations see all of them; a manager sees their reporting line; nobody else sees any. */
  app.get('/resignations', async (req) => {
    const user = req.user;
    const line = isHr(user) ? null : user.employeeId ? await reportingLineIds(user.employeeId) : [];
    if (line && !line.length) return { canAccept: false, items: [] };
    const since = new Date(Date.now() - 90 * 86_400_000);
    const rows = await db.resignation.findMany({
      where: { organizationId: user.organizationId, ...(line ? { employeeId: { in: line } } : {}), OR: [{ status: 'SUBMITTED' }, { createdAt: { gte: since } }] },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 100, include,
    });
    const templates = isHr(user) ? await db.workflowTemplate.findMany({ where: { organizationId: user.organizationId, transitionType: 'OFFBOARDING', isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) : [];
    return { canAccept: isHr(user), templates, items: await present(user, rows) };
  });

  /** Accepting agrees the last day and drafts the offboarding. It still has to be approved and run. */
  app.post('/resignations/:id/accept', async (req) => {
    const user = req.user;
    if (!isHr(user)) throw forbidden('People Operations accept resignations.');
    const { id } = idParam.parse(req.params);
    const input = acceptInput.parse(req.body);
    const row = await db.resignation.findFirst({ where: { id, organizationId: user.organizationId }, include });
    if (!row) throw notFound('Resignation');
    if (row.employeeId === user.employeeId) throw forbidden('You cannot accept your own resignation.');
    const templateId = input.templateId ?? (await db.workflowTemplate.findFirst({ where: { organizationId: user.organizationId, transitionType: 'OFFBOARDING', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id;
    if (!templateId) throw conflict('There is no offboarding template. Create one under Templates first.');

    // Claim it first, so two people cannot both start an offboarding from the same resignation.
    const claimed = await db.resignation.updateMany({ where: { id, status: 'SUBMITTED' }, data: { status: 'ACCEPTED', decidedById: user.id, decidedAt: new Date(), agreedLastDay: input.lastWorkingDay, decisionNote: input.note || null } });
    if (!claimed.count) throw conflict(row.status === 'WITHDRAWN' ? 'The employee has withdrawn this resignation.' : 'This resignation has already been accepted.');
    let caseId: string;
    try {
      caseId = (await createOffboarding(user, { employeeId: row.employeeId, lastWorkingDay: input.lastWorkingDay, departureType: 'RESIGNATION', templateId, notes: `Resignation submitted on ${row.createdAt.toISOString().slice(0, 10)}.` })).id;
    } catch (err) {
      await db.resignation.update({ where: { id }, data: { status: 'SUBMITTED', decidedById: null, decidedAt: null, agreedLastDay: null, decisionNote: null } });
      throw err;
    }
    await db.resignation.update({ where: { id }, data: { transitionCaseId: caseId } });
    await audit(user, { action: 'resignation.accepted', entityType: 'Resignation', entityId: id, transitionCaseId: caseId, summary: `${user.name} accepted ${row.employee.fullName}'s resignation and drafted the offboarding` });
    const owner = await db.user.findFirst({ where: { employeeId: row.employeeId, isActive: true }, select: { id: true } });
    if (owner) await notify(user.organizationId, [{ userId: owner.id, type: 'TRANSITION_CREATED', title: 'Your resignation was accepted', body: `Your last working day is ${input.lastWorkingDay.toISOString().slice(0, 10)}. Your offboarding tasks will appear in My workspace once it is approved.${input.note ? ` ${user.name}: ${input.note}` : ''}`, link: '/settings' }]);
    return { ok: true, transitionCaseId: caseId };
  });
}
