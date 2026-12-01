import type { Prisma, ReviewStatus } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { reportingLineIds } from '../../shared/scope.js';
import { localDate } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { parseDate } from '../time/calc.js';
import { loadPolicy } from '../time/policy.js';

/**
 * Performance: goals and review cycles.
 *
 * - Goals belong to an employee; they and their reporting line can see and update them.
 * - A review cycle gives each person a review: they assess themselves, their manager
 *   writes a review and shares it, and the employee acknowledges it.
 * - The manager's review and rating are hidden from the employee until shared, and the
 *   employee's self-assessment is hidden from the manager until submitted. Both are
 *   stored encrypted. Nobody reviews themselves.
 * - Ratings are never shown to other managers, to payroll, or to the AI assistant.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const dateString = z.iso.date('Enter a date.');
const optionalDate = z.preprocess((v) => v || null, dateString.nullable());
const manages = (user: AuthUser) => can(user.systemRole, 'performance:manage');
const today = async (organizationId: string) => localDate((await loadPolicy(organizationId)).timezone);

/** Own, anyone in your reporting line, or everyone with `performance:manage`. Not found otherwise. */
async function relationTo(user: AuthUser, employeeId: string): Promise<'self' | 'manager' | 'hr'> {
  if (user.employeeId === employeeId) return 'self';
  if (user.employeeId && (await reportingLineIds(user.employeeId)).includes(employeeId)) return 'manager';
  if (manages(user)) return 'hr';
  throw notFound('Employee');
}

// ── Goals ──

const goalInput = z.object({
  employeeId: z.string().optional(),
  title: z.string().trim().min(4, 'Say what the goal is.').max(140),
  description: z.string().trim().max(1000).nullish().transform((v) => v || null),
  dueDate: optionalDate,
});
const goalInclude = { updates: { orderBy: { createdAt: 'desc' as const }, take: 5 }, employee: { select: { id: true, fullName: true } } };
type GoalRow = Prisma.GoalGetPayload<{ include: typeof goalInclude }>;

async function presentGoals(rows: GoalRow[]) {
  const authors = await db.user.findMany({ where: { id: { in: rows.flatMap((g) => g.updates.map((u) => u.authorId)).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
  return rows.map((g) => ({
    id: g.id, title: g.title, description: g.description, dueDate: g.dueDate, progress: g.progress, status: g.status, createdAt: g.createdAt, isDemo: g.isDemo,
    employee: { id: g.employee.id, name: g.employee.fullName },
    updates: g.updates.map((u) => ({ id: u.id, progress: u.progress, note: u.note, createdAt: u.createdAt, by: authors.find((a) => a.id === u.authorId)?.name ?? null })),
  }));
}

export async function listGoals(user: AuthUser, employeeId?: string) {
  const id = employeeId ?? user.employeeId;
  if (!id) return { linked: false as const, items: [], canEdit: false };
  await relationTo(user, id);
  const rows = await db.goal.findMany({ where: { employeeId: id, organizationId: user.organizationId }, include: goalInclude, orderBy: [{ status: 'asc' }, { dueDate: 'asc' }] });
  return { linked: true as const, items: await presentGoals(rows), canEdit: true };
}

async function goalOf(user: AuthUser, id: string) {
  const goal = await db.goal.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!goal) throw notFound('Goal');
  await relationTo(user, goal.employeeId);
  return goal;
}
const oneGoal = async (id: string) => (await presentGoals([await db.goal.findUniqueOrThrow({ where: { id }, include: goalInclude })]))[0]!;

export async function saveGoal(user: AuthUser, id: string | null, input: z.infer<typeof goalInput>) {
  const data = { title: input.title, description: input.description, dueDate: input.dueDate ? parseDate(input.dueDate) : null };
  if (id) {
    await goalOf(user, id);
    await db.goal.update({ where: { id }, data });
    return oneGoal(id);
  }
  const employeeId = input.employeeId ?? user.employeeId;
  if (!employeeId) throw forbidden('Your login is not linked to an employee record.');
  await relationTo(user, employeeId);
  const goal = await db.goal.create({ data: { ...data, organizationId: user.organizationId, employeeId, createdById: user.id } });
  if (employeeId !== user.employeeId) {
    const recipient = await db.user.findFirst({ where: { employeeId, isActive: true }, select: { id: true } });
    await notify(user.organizationId, [recipient ? { userId: recipient.id, type: 'REVIEW_DUE', title: 'A goal was set for you', body: `${user.name}: ${input.title}`, link: '/performance' } : null]);
  }
  return oneGoal(goal.id);
}

const progressInput = z.object({ progress: z.number().int().min(0).max(100), note: z.string().trim().max(500).nullish().transform((v) => v || null), status: z.enum(['ACTIVE', 'DONE', 'DROPPED']).optional() });

export async function updateProgress(user: AuthUser, id: string, input: z.infer<typeof progressInput>) {
  const goal = await goalOf(user, id);
  // Reaching 100% finishes the goal unless told otherwise; reopening a finished goal needs an explicit status.
  const status = input.status ?? (input.progress === 100 ? 'DONE' : goal.status === 'DONE' ? 'ACTIVE' : goal.status);
  await db.$transaction([
    db.goalUpdate.create({ data: { goalId: id, authorId: user.id, progress: input.progress, note: input.note } }),
    db.goal.update({ where: { id }, data: { progress: input.progress, status } }),
  ]);
  return oneGoal(id);
}

export async function removeGoal(user: AuthUser, id: string) {
  const goal = await goalOf(user, id);
  if (await db.goalUpdate.count({ where: { goalId: id } })) throw conflict('This goal has progress recorded. Mark it as dropped instead of deleting it.');
  await db.goal.delete({ where: { id: goal.id } });
}

// ── Review cycles (people operations) ──

const cycleInput = z.object({ name: z.string().trim().min(3, 'Give the cycle a name.').max(80), periodStart: dateString, periodEnd: dateString, selfDueDate: dateString, managerDueDate: dateString })
  .refine((c) => c.periodEnd > c.periodStart, { path: ['periodEnd'], message: 'The period must end after it starts.' })
  .refine((c) => c.managerDueDate >= c.selfDueDate, { path: ['managerDueDate'], message: 'Managers need to be due on or after the self-assessments.' });

const cycleCounts = (reviews: { status: ReviewStatus; reviewerId: string | null }[]) => ({
  total: reviews.length,
  selfDone: reviews.filter((r) => r.status !== 'SELF_PENDING').length,
  shared: reviews.filter((r) => r.status === 'SHARED' || r.status === 'ACKNOWLEDGED').length,
  acknowledged: reviews.filter((r) => r.status === 'ACKNOWLEDGED').length,
  noReviewer: reviews.filter((r) => !r.reviewerId).length,
});

export async function listCycles(user: AuthUser) {
  const rows = await db.reviewCycle.findMany({ where: { organizationId: user.organizationId }, orderBy: { periodEnd: 'desc' }, include: { reviews: { select: { status: true, reviewerId: true } } }, take: 30 });
  return rows.map((c) => ({ id: c.id, name: c.name, periodStart: c.periodStart, periodEnd: c.periodEnd, selfDueDate: c.selfDueDate, managerDueDate: c.managerDueDate, status: c.status, isDemo: c.isDemo, counts: cycleCounts(c.reviews) }));
}

export async function createCycle(user: AuthUser, input: z.infer<typeof cycleInput>) {
  const row = await db.reviewCycle.create({ data: { organizationId: user.organizationId, name: input.name, periodStart: parseDate(input.periodStart), periodEnd: parseDate(input.periodEnd), selfDueDate: parseDate(input.selfDueDate), managerDueDate: parseDate(input.managerDueDate), createdById: user.id } });
  await audit(user, { action: 'performance.cycle_created', entityType: 'ReviewCycle', entityId: row.id, summary: `Created review cycle “${row.name}”` });
  return getCycle(user, row.id);
}

async function cycleOf(user: AuthUser, id: string) {
  const c = await db.reviewCycle.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!c) throw notFound('Review cycle');
  return c;
}

interface ManagerReview { strengths: string; improvements: string; summary: string; rating: number }

export async function getCycle(user: AuthUser, id: string) {
  const c = await cycleOf(user, id);
  const reviews = await db.review.findMany({ where: { cycleId: id }, include: { employee: { select: { id: true, fullName: true, jobTitle: true, department: { select: { name: true } } } }, reviewer: { select: { id: true, fullName: true } } }, orderBy: { employee: { fullName: 'asc' } } });
  // Ratings only for reviews that have been shared: a manager's draft is theirs until then.
  const ratings = [0, 0, 0, 0, 0];
  const rows = reviews.map((r) => {
    const shared = r.status === 'SHARED' || r.status === 'ACKNOWLEDGED';
    const rating = shared && r.managerEncrypted ? decryptJson<ManagerReview>(r.managerEncrypted).rating : null;
    if (rating) ratings[rating - 1]!++;
    return { id: r.id, status: r.status, rating, employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle, department: r.employee.department?.name ?? null }, reviewer: r.reviewer ? { id: r.reviewer.id, name: r.reviewer.fullName } : null };
  });
  return { id: c.id, name: c.name, periodStart: c.periodStart, periodEnd: c.periodEnd, selfDueDate: c.selfDueDate, managerDueDate: c.managerDueDate, status: c.status, counts: cycleCounts(reviews), ratings, reviews: rows };
}

/** Starts the cycle: one review per current employee, reviewed by their manager as of now. */
export async function launchCycle(user: AuthUser, id: string) {
  const c = await cycleOf(user, id);
  if (c.status !== 'DRAFT') throw conflict(`This cycle is already ${c.status.toLowerCase()}.`);
  if (await db.reviewCycle.findFirst({ where: { organizationId: user.organizationId, status: 'ACTIVE' }, select: { id: true } })) throw conflict('Another review cycle is running. Close it first.');
  const people = await db.employee.findMany({ where: { organizationId: user.organizationId, status: { in: ['ACTIVE', 'ON_NOTICE'] }, joiningDate: { lte: c.periodEnd } }, select: { id: true, managerId: true, user: { select: { id: true, isActive: true } } } });
  if (!people.length) throw conflict('Nobody was employed during this period.');
  await db.$transaction(async (tx) => {
    const done = await tx.reviewCycle.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'ACTIVE', launchedAt: new Date() } });
    if (!done.count) throw conflict('This cycle was changed elsewhere. Reload and try again.');
    await tx.review.createMany({ data: people.map((p) => ({ cycleId: id, employeeId: p.id, reviewerId: p.managerId })) });
    await audit(user, { action: 'performance.cycle_launched', entityType: 'ReviewCycle', entityId: id, summary: `Started review cycle “${c.name}” for ${people.length} people` }, tx);
    await notify(user.organizationId, people.filter((p) => p.user?.isActive).map((p) => ({ userId: p.user!.id, type: 'REVIEW_DUE' as const, title: `Your self-assessment for ${c.name} is open`, body: `Due ${c.selfDueDate.toISOString().slice(0, 10)}.`, link: '/performance?tab=reviews', dedupeKey: `review:${id}:${p.id}` })), tx);
  });
  return getCycle(user, id);
}

export async function closeCycle(user: AuthUser, id: string) {
  const c = await cycleOf(user, id);
  const done = await db.reviewCycle.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'CLOSED', closedAt: new Date() } });
  if (!done.count) throw conflict('Only a running cycle can be closed.');
  await audit(user, { action: 'performance.cycle_closed', entityType: 'ReviewCycle', entityId: id, summary: `Closed review cycle “${c.name}”` });
  return getCycle(user, id);
}

// ── Reviews ──

const selfInput = z.object({ achievements: z.string().trim().max(3000).default(''), challenges: z.string().trim().max(3000).default(''), nextGoals: z.string().trim().max(3000).default(''), rating: z.number().int().min(1).max(5).nullable().default(null) });
const managerInput = z.object({ strengths: z.string().trim().max(3000).default(''), improvements: z.string().trim().max(3000).default(''), summary: z.string().trim().max(3000).default(''), rating: z.number().int().min(1).max(5).nullable().default(null) });
const reviewInclude = { cycle: true, employee: { select: { id: true, fullName: true, jobTitle: true, managerId: true, department: { select: { name: true } } } }, reviewer: { select: { id: true, fullName: true } } } as const;

async function reviewFor(user: AuthUser, id: string) {
  const r = await db.review.findFirst({ where: { id, cycle: { organizationId: user.organizationId } }, include: reviewInclude });
  if (!r) throw notFound('Review');
  const role = r.employeeId === user.employeeId ? 'subject' : r.reviewerId && r.reviewerId === user.employeeId ? 'reviewer' : manages(user) ? 'hr' : null;
  // Being someone's senior manager does not make their review yours to read: only the assigned reviewer writes and sees it.
  if (!role) throw notFound('Review');
  return { r, role: role as 'subject' | 'reviewer' | 'hr' };
}

export async function getReview(user: AuthUser, id: string) {
  const { r, role } = await reviewFor(user, id);
  const open = r.cycle.status === 'ACTIVE';
  const shared = r.status === 'SHARED' || r.status === 'ACKNOWLEDGED';
  const selfSubmitted = r.status !== 'SELF_PENDING' && !!r.selfSubmittedAt;
  const goals = await db.goal.findMany({ where: { employeeId: r.employeeId, createdAt: { lte: new Date(r.cycle.periodEnd.getTime() + 86_400_000) }, status: { not: 'DROPPED' } }, select: { id: true, title: true, progress: true, status: true }, orderBy: { createdAt: 'asc' } });
  return {
    id: r.id, status: r.status, role,
    cycle: { id: r.cycle.id, name: r.cycle.name, periodStart: r.cycle.periodStart, periodEnd: r.cycle.periodEnd, selfDueDate: r.cycle.selfDueDate, managerDueDate: r.cycle.managerDueDate, status: r.cycle.status },
    employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle, department: r.employee.department?.name ?? null },
    reviewer: r.reviewer ? { id: r.reviewer.id, name: r.reviewer.fullName } : null,
    goals,
    // The employee always sees their own; others only once it has been submitted.
    self: r.selfEncrypted && (role === 'subject' || selfSubmitted) ? decryptJson<z.infer<typeof selfInput>>(r.selfEncrypted) : null,
    selfSubmittedAt: r.selfSubmittedAt,
    // The reviewer always sees their own draft; everyone else only once it has been shared.
    manager: r.managerEncrypted && (role === 'reviewer' || shared) ? decryptJson<z.infer<typeof managerInput>>(r.managerEncrypted) : null,
    sharedAt: r.sharedAt,
    response: r.responseEncrypted && shared ? decryptJson<{ comment: string }>(r.responseEncrypted).comment : null,
    acknowledgedAt: r.acknowledgedAt,
    can: {
      editSelf: open && role === 'subject' && r.status === 'SELF_PENDING',
      editManager: open && role === 'reviewer' && r.status === 'MANAGER_PENDING',
      acknowledge: role === 'subject' && r.status === 'SHARED',
      skipSelf: open && role === 'hr' && r.status === 'SELF_PENDING',
      reassign: open && role === 'hr' && !shared,
    },
  };
}

const mustBeOpen = (r: { cycle: { status: string } }) => { if (r.cycle.status !== 'ACTIVE') throw conflict('This review cycle is closed.'); };

export async function saveSelf(user: AuthUser, id: string, input: z.infer<typeof selfInput>, submit: boolean) {
  const { r, role } = await reviewFor(user, id);
  if (role !== 'subject') throw forbidden('Only the employee writes their own self-assessment.');
  mustBeOpen(r);
  if (r.status !== 'SELF_PENDING') throw conflict('Your self-assessment has already been submitted.');
  if (submit) {
    if (input.achievements.length < 20) throw fieldError('achievements', 'Write a few sentences about what you achieved.');
    if (!input.rating) throw fieldError('rating', 'Choose how you would rate the period.');
  }
  await db.review.update({ where: { id }, data: { selfEncrypted: encryptJson(input), ...(submit ? { status: 'MANAGER_PENDING', selfSubmittedAt: new Date() } : {}) } });
  if (submit && r.reviewerId) {
    const reviewer = await db.user.findFirst({ where: { employeeId: r.reviewerId, isActive: true }, select: { id: true } });
    await notify(user.organizationId, [reviewer ? { userId: reviewer.id, type: 'REVIEW_DUE', title: `${r.employee.fullName}'s self-assessment is in`, body: `Write your review for ${r.cycle.name}. Due ${r.cycle.managerDueDate.toISOString().slice(0, 10)}.`, link: `/performance/reviews/${id}` } : null]);
  }
  return getReview(user, id);
}

export async function saveManager(user: AuthUser, id: string, input: z.infer<typeof managerInput>, share: boolean) {
  const { r, role } = await reviewFor(user, id);
  if (role !== 'reviewer') throw forbidden('Only the assigned reviewer writes this review.');
  mustBeOpen(r);
  if (r.status === 'SELF_PENDING') throw conflict(`${r.employee.fullName} has not submitted their self-assessment yet.`);
  if (r.status !== 'MANAGER_PENDING') throw conflict('This review has already been shared.');
  if (share) {
    if (input.summary.length < 20) throw fieldError('summary', 'Write a few sentences summarising the period.');
    if (!input.rating) throw fieldError('rating', 'Choose a rating.');
  }
  await db.review.update({ where: { id }, data: { managerEncrypted: encryptJson(input), ...(share ? { status: 'SHARED', sharedAt: new Date() } : {}) } });
  if (share) {
    // The audit trail records that it happened, never what was written or the rating.
    await audit(user, { action: 'performance.review_shared', entityType: 'Review', entityId: id, summary: `${user.name} shared a review for ${r.cycle.name}` });
    const subject = await db.user.findFirst({ where: { employeeId: r.employeeId, isActive: true }, select: { id: true } });
    await notify(user.organizationId, [subject ? { userId: subject.id, type: 'REVIEW_SHARED', title: `Your review for ${r.cycle.name} is ready`, body: `From ${user.name}. Read and acknowledge it.`, link: `/performance/reviews/${id}` } : null]);
  }
  return getReview(user, id);
}

export async function acknowledge(user: AuthUser, id: string, comment: string) {
  const { r, role } = await reviewFor(user, id);
  if (role !== 'subject') throw forbidden('Only the employee acknowledges their review.');
  const done = await db.review.updateMany({ where: { id, status: 'SHARED' }, data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date(), responseEncrypted: comment ? encryptJson({ comment }) : null } });
  if (!done.count) throw conflict(r.status === 'ACKNOWLEDGED' ? 'You have already acknowledged this review.' : 'This review has not been shared with you yet.');
  return getReview(user, id);
}

/** People operations: move a stuck review on, or change who writes it. */
export async function skipSelf(user: AuthUser, id: string) {
  const { r } = await reviewFor(user, id);
  mustBeOpen(r);
  if (r.employeeId === user.employeeId) throw forbidden('You cannot skip your own self-assessment.');
  const done = await db.review.updateMany({ where: { id, status: 'SELF_PENDING' }, data: { status: 'MANAGER_PENDING' } });
  if (!done.count) throw conflict('The self-assessment was already submitted.');
  await audit(user, { action: 'performance.self_skipped', entityType: 'Review', entityId: id, summary: `Moved ${r.employee.fullName}'s review on without a self-assessment` });
  return getReview(user, id);
}

export async function reassign(user: AuthUser, id: string, reviewerId: string) {
  const { r } = await reviewFor(user, id);
  mustBeOpen(r);
  if (r.status === 'SHARED' || r.status === 'ACKNOWLEDGED') throw conflict('This review has already been shared.');
  if (reviewerId === r.employeeId) throw fieldError('reviewerId', 'Nobody reviews themselves.');
  const reviewer = await db.employee.findFirst({ where: { id: reviewerId, organizationId: user.organizationId, status: { in: ['ACTIVE', 'ON_NOTICE'] } }, select: { id: true, fullName: true } });
  if (!reviewer) throw fieldError('reviewerId', 'Choose a current employee.');
  // A new reviewer starts from a blank page: the previous reviewer's draft is not handed over.
  await db.review.update({ where: { id }, data: { reviewerId, managerEncrypted: null } });
  await audit(user, { action: 'performance.reviewer_changed', entityType: 'Review', entityId: id, summary: `Made ${reviewer.fullName} the reviewer for ${r.employee.fullName}` });
  return getReview(user, id);
}

/** Everything the Performance page needs about reviews for this person. */
export async function myReviews(user: AuthUser) {
  const base = { canManage: manages(user), today: await today(user.organizationId) };
  if (!user.employeeId) return { ...base, linked: false as const, mine: [], toWrite: [], team: [] };
  const line = await reportingLineIds(user.employeeId);
  const [mine, toWrite, team] = await Promise.all([
    db.review.findMany({ where: { employeeId: user.employeeId, cycle: { status: { not: 'DRAFT' } } }, include: { cycle: true, reviewer: { select: { fullName: true } } }, orderBy: { cycle: { periodEnd: 'desc' } } }),
    db.review.findMany({ where: { reviewerId: user.employeeId, cycle: { status: 'ACTIVE' } }, include: { cycle: true, employee: { select: { id: true, fullName: true, jobTitle: true } } }, orderBy: { employee: { fullName: 'asc' } } }),
    line.length ? db.employee.findMany({ where: { id: { in: line }, status: { in: ['ACTIVE', 'ON_NOTICE'] } }, select: { id: true, fullName: true, jobTitle: true, managerId: true, goals: { where: { status: { not: 'DROPPED' } }, select: { progress: true, status: true } } }, orderBy: { fullName: 'asc' } }) : [],
  ]);
  return {
    ...base, linked: true as const,
    mine: mine.map((r) => ({ id: r.id, status: r.status, cycle: r.cycle.name, cycleStatus: r.cycle.status, selfDueDate: r.cycle.selfDueDate, reviewer: r.reviewer?.fullName ?? null })),
    toWrite: toWrite.map((r) => ({ id: r.id, status: r.status, cycle: r.cycle.name, managerDueDate: r.cycle.managerDueDate, employee: { id: r.employee.id, name: r.employee.fullName, jobTitle: r.employee.jobTitle } })),
    team: team.map((e) => ({ id: e.id, name: e.fullName, jobTitle: e.jobTitle, direct: e.managerId === user.employeeId, goals: e.goals.length, done: e.goals.filter((g) => g.status === 'DONE').length, averageProgress: e.goals.length ? Math.round(e.goals.reduce((n, g) => n + g.progress, 0) / e.goals.length) : null })),
  };
}

export async function performanceRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const manage = { preHandler: requirePermission('performance:manage') };

  app.get('/goals', (req) => listGoals(req.user, z.object({ employeeId: z.string().optional() }).parse(req.query).employeeId));
  app.post('/goals', async (req, reply) => reply.status(201).send(await saveGoal(req.user, null, goalInput.parse(req.body))));
  app.put('/goals/:id', (req) => saveGoal(req.user, idParam.parse(req.params).id, goalInput.parse(req.body)));
  app.post('/goals/:id/progress', (req) => updateProgress(req.user, idParam.parse(req.params).id, progressInput.parse(req.body)));
  app.delete('/goals/:id', async (req, reply) => {
    await removeGoal(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });

  app.get('/reviews/mine', (req) => myReviews(req.user));
  app.get('/reviews/:id', (req) => getReview(req.user, idParam.parse(req.params).id));
  app.put('/reviews/:id/self', (req) => saveSelf(req.user, idParam.parse(req.params).id, selfInput.parse(req.body), false));
  app.post('/reviews/:id/self/submit', (req) => saveSelf(req.user, idParam.parse(req.params).id, selfInput.parse(req.body), true));
  app.put('/reviews/:id/manager', (req) => saveManager(req.user, idParam.parse(req.params).id, managerInput.parse(req.body), false));
  app.post('/reviews/:id/share', (req) => saveManager(req.user, idParam.parse(req.params).id, managerInput.parse(req.body), true));
  app.post('/reviews/:id/acknowledge', (req) => acknowledge(req.user, idParam.parse(req.params).id, z.object({ comment: z.string().trim().max(2000).default('') }).parse(req.body ?? {}).comment));
  app.post('/reviews/:id/skip-self', manage, (req) => skipSelf(req.user, idParam.parse(req.params).id));
  app.put('/reviews/:id/reviewer', manage, (req) => reassign(req.user, idParam.parse(req.params).id, z.object({ reviewerId: z.string().min(1, 'Choose a reviewer.') }).parse(req.body).reviewerId));

  app.get('/review-cycles', manage, (req) => listCycles(req.user));
  app.post('/review-cycles', manage, async (req, reply) => reply.status(201).send(await createCycle(req.user, cycleInput.parse(req.body))));
  app.get('/review-cycles/:id', manage, (req) => getCycle(req.user, idParam.parse(req.params).id));
  app.post('/review-cycles/:id/launch', manage, (req) => launchCycle(req.user, idParam.parse(req.params).id));
  app.post('/review-cycles/:id/close', manage, (req) => closeCycle(req.user, idParam.parse(req.params).id));
}
