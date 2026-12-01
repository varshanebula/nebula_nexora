import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { caseScope, employeeScope } from '../../shared/scope.js';

/**
 * Access records and assets.
 *
 * NEXORA never changes access in another system. The flow is deliberate:
 *   1. Security decides (revoke / retain, or grant / deny).
 *   2. A different person applies the change in the real system.
 *   3. That person confirms it here — only then does the record change.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const idParam = z.object({ id: z.string() });

const grantInput = z.object({ employeeId: z.string(), system: z.string().trim().min(2, 'Name the system.').max(80), level: z.string().trim().max(60).nullish().transform((v) => v || null) });
const decisionInput = z.object({ decision: z.enum(['GRANT', 'DENY', 'REVOKE', 'RETAIN']), note: z.string().trim().max(500).optional() });
const assetInput = z.object({
  employeeId: z.string(),
  name: z.string().trim().min(2, 'Name the asset.').max(80),
  assetTag: z.string().trim().min(2, 'Enter the asset tag.').max(40),
  category: z.string().trim().min(2, 'Enter a category.').max(40),
});
const noteInput = z.object({ note: z.string().trim().max(500).optional() });

const grantSelect = {
  id: true, system: true, level: true, status: true, decision: true, decisionNote: true, decidedAt: true, confirmedAt: true, transitionCaseId: true, isDemo: true,
  decidedBy: { select: { id: true, name: true } }, confirmedBy: { select: { name: true } },
} as const;
const assetSelect = { id: true, name: true, assetTag: true, category: true, status: true, returnNote: true, returnedAt: true, isDemo: true, verifiedBy: { select: { name: true } } } as const;

type GrantRow = Awaited<ReturnType<typeof db.accessGrant.findFirst<{ select: typeof grantSelect }>>>;

/** Adds what the current user may do with an access entry. */
export function presentGrant(user: AuthUser, g: NonNullable<GrantRow>, caseActive: boolean) {
  const underReview = !!g.transitionCaseId && caseActive;
  const needsConfirm = g.decision !== null && g.decision !== 'RETAIN' && !g.confirmedAt;
  const { decidedBy, confirmedBy, ...rest } = g;
  return {
    ...rest, decidedBy: decidedBy?.name ?? null, confirmedBy: confirmedBy?.name ?? null,
    canDecide: underReview && !g.confirmedAt && can(user.systemRole, 'access:review'),
    // Separation of duties: whoever decided cannot also confirm it was done.
    canConfirm: underReview && needsConfirm && can(user.systemRole, 'access:apply') && decidedBy?.id !== user.id,
  };
}

/** Access entries and assets for one employee, if the user may see that employee. */
export async function accessAndAssets(user: AuthUser, employeeId: string, caseId?: string) {
  const [grants, assets, activeCase] = await Promise.all([
    db.accessGrant.findMany({ where: { employeeId, organizationId: user.organizationId, ...(caseId ? { OR: [{ transitionCaseId: caseId }, { status: 'ACTIVE' }] } : {}) }, select: grantSelect, orderBy: [{ status: 'asc' }, { system: 'asc' }] }),
    db.asset.findMany({ where: { employeeId, organizationId: user.organizationId }, select: assetSelect, orderBy: [{ status: 'asc' }, { name: 'asc' }] }),
    db.transitionCase.findFirst({ where: { employeeId, status: 'ACTIVE', accessGrants: { some: {} } }, select: { id: true } }),
  ]);
  const manageAssets = can(user.systemRole, 'assets:manage');
  return {
    grants: grants.map((g) => presentGrant(user, g, !!activeCase && g.transitionCaseId === activeCase.id)),
    assets: assets.map((a) => ({ ...a, verifiedBy: a.verifiedBy?.name ?? null, canReturn: manageAssets && a.status === 'ASSIGNED' })),
    canAddGrant: can(user.systemRole, 'access:apply'),
    canAddAsset: manageAssets,
  };
}

async function employeeInScope(user: AuthUser, employeeId: string) {
  const e = await db.employee.findFirst({ where: { AND: [await employeeScope(user), { id: employeeId }] }, select: { id: true, fullName: true } });
  if (!e) throw notFound('Employee');
  return e;
}

/** Loads an access entry that is under review in an active case the user can see. */
async function loadUnderReview(user: AuthUser, id: string) {
  const g = await db.accessGrant.findFirst({
    where: { id, organizationId: user.organizationId, transitionCase: await caseScope(user) },
    include: { employee: { select: { id: true, fullName: true } }, transitionCase: { select: { id: true, status: true } } },
  });
  if (!g) throw notFound('Access entry');
  if (g.transitionCase?.status !== 'ACTIVE') throw conflict('Access can only be reviewed while the transition is active.');
  return g;
}

export async function accessRoutes(app: FastifyInstance) {
  app.get('/employees/:id/access', async (req) => {
    const { id } = idParam.parse(req.params);
    await employeeInScope(req.user, id);
    return accessAndAssets(req.user, id);
  });

  /** Record access that already exists, so it can be reviewed later. */
  app.post('/access', { preHandler: requirePermission('access:apply') }, async (req, reply) => {
    const input = grantInput.parse(req.body);
    const e = await employeeInScope(req.user, input.employeeId);
    const dup = await db.accessGrant.findFirst({ where: { employeeId: e.id, system: { equals: input.system, mode: 'insensitive' }, status: { in: ['ACTIVE', 'PENDING_GRANT'] } }, select: { id: true } });
    if (dup) throw fieldError('system', 'This access is already recorded.');
    const created = await db.$transaction(async (tx) => {
      const g = await tx.accessGrant.create({ data: { ...input, organizationId: req.user.organizationId, confirmedById: req.user.id, confirmedAt: new Date() } });
      await audit(req.user, { action: 'access.recorded', entityType: 'AccessGrant', entityId: g.id, employeeId: e.id, summary: `${req.user.name} recorded ${e.fullName}'s access to ${g.system}` }, tx);
      return g;
    });
    return reply.status(201).send({ id: created.id });
  });

  app.post('/access/:id/decision', { preHandler: requirePermission('access:review') }, async (req) => {
    const { decision, note } = decisionInput.parse(req.body);
    const g = await loadUnderReview(req.user, idParam.parse(req.params).id);
    if (g.confirmedAt) throw conflict('This change has already been applied and confirmed.');
    const allowed = g.status === 'PENDING_GRANT' ? ['GRANT', 'DENY'] : ['REVOKE', 'RETAIN'];
    if (!allowed.includes(decision)) throw conflict(g.status === 'PENDING_GRANT' ? 'New access can be granted or denied.' : 'Existing access can be revoked or retained.');
    // Keeping access for someone who is leaving or moving, or refusing access a role needs, must be justified.
    if ((decision === 'RETAIN' || decision === 'DENY') && (!note || note.length < 5)) throw fieldError('note', decision === 'RETAIN' ? 'Explain why this access should be kept.' : 'Explain why this access is denied.');

    await db.$transaction(async (tx) => {
      await tx.accessGrant.update({ where: { id: g.id }, data: { decision, decisionNote: note ?? null, decidedById: req.user.id, decidedAt: new Date() } });
      const verb = { GRANT: 'approved granting', DENY: 'denied', REVOKE: 'decided to revoke', RETAIN: 'decided to retain' }[decision];
      await audit(req.user, { action: 'access.decided', entityType: 'AccessGrant', entityId: g.id, employeeId: g.employee.id, transitionCaseId: g.transitionCaseId, summary: `${req.user.name} ${verb} ${g.employee.fullName}'s access to ${g.system}`, metadata: note ? { reason: note } : undefined }, tx);
    });
    return { ok: true };
  });

  /** "I made this change in the real system." Changes the record to match. */
  app.post('/access/:id/confirm', { preHandler: requirePermission('access:apply') }, async (req) => {
    const g = await loadUnderReview(req.user, idParam.parse(req.params).id);
    if (!g.decision) throw conflict('This entry has no review decision yet.');
    if (g.decision === 'RETAIN') throw conflict('Retained access needs no change.');
    if (g.confirmedAt) throw conflict('This change is already confirmed.');
    if (g.decidedById === req.user.id) throw forbidden('The person who made the decision cannot also confirm it was applied.');
    const decision = g.decision as 'REVOKE' | 'GRANT' | 'DENY';
    const status = ({ REVOKE: 'REVOKED', GRANT: 'ACTIVE', DENY: 'DENIED' } as const)[decision];

    await db.$transaction(async (tx) => {
      const { count } = await tx.accessGrant.updateMany({ where: { id: g.id, confirmedAt: null, decision }, data: { status, confirmedById: req.user.id, confirmedAt: new Date() } });
      if (count === 0) throw conflict('This entry was just changed by someone else. Refresh and try again.');
      const verb = { REVOKE: 'confirmed revoking', GRANT: 'confirmed granting', DENY: 'closed the denied request for' }[decision];
      await audit(req.user, { action: 'access.confirmed', entityType: 'AccessGrant', entityId: g.id, employeeId: g.employee.id, transitionCaseId: g.transitionCaseId, summary: `${req.user.name} ${verb} ${g.employee.fullName}'s access to ${g.system}` }, tx);
    });
    return { ok: true, status };
  });

  // ── Assets ──
  const manageAssets = { preHandler: requirePermission('assets:manage') };

  app.post('/assets', manageAssets, async (req, reply) => {
    const input = assetInput.parse(req.body);
    const e = await employeeInScope(req.user, input.employeeId);
    if (await db.asset.findFirst({ where: { organizationId: req.user.organizationId, assetTag: { equals: input.assetTag, mode: 'insensitive' } }, select: { id: true } })) throw fieldError('assetTag', 'This asset tag is already in use.');
    const created = await db.$transaction(async (tx) => {
      const a = await tx.asset.create({ data: { ...input, organizationId: req.user.organizationId } });
      await audit(req.user, { action: 'asset.assigned', entityType: 'Asset', entityId: a.id, employeeId: e.id, summary: `${req.user.name} assigned ${a.name} (${a.assetTag}) to ${e.fullName}` }, tx);
      return a;
    });
    return reply.status(201).send({ id: created.id });
  });

  const closeAsset = (status: 'RETURNED' | 'WRITTEN_OFF') => async (req: { user: AuthUser; params: unknown; body: unknown }) => {
    const { note } = noteInput.parse(req.body ?? {});
    const a = await db.asset.findFirst({ where: { id: idParam.parse(req.params).id, organizationId: req.user.organizationId }, include: { employee: { select: { id: true, fullName: true } } } });
    if (!a || !a.employee) throw notFound('Asset');
    await employeeInScope(req.user, a.employee.id);
    if (status === 'WRITTEN_OFF' && (!note || note.length < 5)) throw fieldError('note', 'Explain why this asset is being written off.');

    await db.$transaction(async (tx) => {
      const { count } = await tx.asset.updateMany({ where: { id: a.id, status: 'ASSIGNED' }, data: { status, returnNote: note ?? null, returnedAt: new Date(), verifiedById: req.user.id } });
      if (count === 0) throw conflict('This asset is no longer assigned.');
      const open = await tx.transitionCase.findFirst({ where: { employeeId: a.employee!.id, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      await audit(req.user, { action: status === 'RETURNED' ? 'asset.returned' : 'asset.written_off', entityType: 'Asset', entityId: a.id, employeeId: a.employee!.id, transitionCaseId: open?.id, summary: `${req.user.name} ${status === 'RETURNED' ? 'verified the return of' : 'wrote off'} ${a.name} (${a.assetTag}) from ${a.employee!.fullName}`, metadata: note ? { reason: note } : undefined }, tx);
    });
    return { ok: true };
  };
  app.post('/assets/:id/return', manageAssets, closeAsset('RETURNED'));
  app.post('/assets/:id/write-off', manageAssets, closeAsset('WRITTEN_OFF'));
}
