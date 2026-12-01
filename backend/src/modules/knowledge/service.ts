import type { KnowledgeStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { canManageEmployee, employeeScope } from '../../shared/scope.js';
import { notify } from '../notifications/service.js';
import { structureWithAi } from './ai-structure.js';
import { answersSchema, contentSchema, QUESTIONS, structure, type Answers } from './structure.js';

/**
 * Knowledge handover lifecycle. Each step is a different person's judgement,
 * and none can be skipped:
 *
 *   CAPTURED             the owner has answered the capture questions
 *   STRUCTURED           the answers are arranged into documentation
 *   OWNER_APPROVED       the owner has reviewed the document and stands by it
 *   SUCCESSOR_VALIDATED  the successor confirms they can work from it
 *   VERIFIED             the owner's manager (or People Operations) confirms
 *
 * A document existing proves nothing. It becomes VERIFIED only through all four.
 */

const OPEN = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE'] as const;
const TYPES = ['PROJECT', 'OPERATIONAL_PROCEDURE', 'DEPLOYMENT_PROCEDURE', 'INCIDENT_RESOLUTION', 'BUSINESS_PROCESS', 'CUSTOMER', 'TECHNICAL_ARCHITECTURE', 'RECURRING_RESPONSIBILITY', 'TROUBLESHOOTING'] as const;
const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const optionalId = z.string().nullish().transform((v) => v || null);

export const createInput = z.object({
  title: z.string().trim().min(4, 'Give this a clear title.').max(140),
  type: z.enum(TYPES),
  /** Defaults to the signed-in employee. People Operations may capture on someone's behalf. */
  ownerId: optionalId,
  successorId: optionalId,
  responsibilityId: optionalId,
  answers: answersSchema,
});
export const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  type: z.enum(TYPES).optional(),
  status: z.enum(['CAPTURED', 'STRUCTURED', 'OWNER_APPROVED', 'SUCCESSOR_VALIDATED', 'VERIFIED']).optional(),
  view: z.enum(['all', 'mine', 'to_validate', 'to_confirm', 'not_verified']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});

const person = { select: { id: true, fullName: true, jobTitle: true, avatarUrl: true } } satisfies Prisma.EmployeeDefaultArgs;
const include = {
  owner: { select: { ...person.select, managerId: true, user: { select: { id: true } } } },
  successor: { select: { ...person.select, user: { select: { id: true } } } },
  responsibility: { select: { id: true, name: true } },
  transitionCase: { select: { id: true, type: true, status: true, employeeId: true } },
  verifiedBy: { select: { name: true } },
} satisfies Prisma.KnowledgeItemInclude;
type Row = Prisma.KnowledgeItemGetPayload<{ include: typeof include }>;

/** Seen by: org-wide roles; the owner; the successor; and anyone who can see the owner. */
async function visibility(user: AuthUser): Promise<Prisma.KnowledgeItemWhereInput> {
  const org = { organizationId: user.organizationId };
  if (can(user.systemRole, 'employees:view_all')) return org;
  return { ...org, OR: [{ owner: await employeeScope(user) }, ...(user.employeeId ? [{ successorId: user.employeeId }] : [])] };
}

/** What the current user is to this item, and therefore what they may do next. */
async function relation(user: AuthUser, k: Row) {
  const isOwner = !!user.employeeId && k.ownerId === user.employeeId;
  const isSuccessor = !!user.employeeId && k.successorId === user.employeeId;
  // The confirming manager must be someone above the owner (or HR/admin) and not a party to the handover.
  const manages = !isOwner && (await canManageEmployee(user, k.ownerId));
  return { isOwner, isSuccessor, manages };
}

function steps(k: Row) {
  const order: KnowledgeStatus[] = ['CAPTURED', 'STRUCTURED', 'OWNER_APPROVED', 'SUCCESSOR_VALIDATED', 'VERIFIED'];
  const at = order.indexOf(k.status);
  return [
    { key: 'CAPTURED', label: 'Captured', by: k.owner.fullName },
    { key: 'STRUCTURED', label: 'Structured', by: null },
    { key: 'OWNER_APPROVED', label: 'Owner approved', by: k.owner.fullName },
    { key: 'SUCCESSOR_VALIDATED', label: 'Successor validated', by: k.successor?.fullName ?? null },
    { key: 'VERIFIED', label: 'Manager confirmed', by: k.verifiedBy?.name ?? null },
  ].map((s, i) => ({ ...s, done: i <= at }));
}

async function present(user: AuthUser, k: Row, full: boolean) {
  const r = await relation(user, k);
  const editable = (r.isOwner || r.manages) && (k.status === 'CAPTURED' || k.status === 'STRUCTURED');
  const { user: _ou, managerId: _m, ...owner } = k.owner;
  const successor = k.successor && { id: k.successor.id, fullName: k.successor.fullName, jobTitle: k.successor.jobTitle, avatarUrl: k.successor.avatarUrl, hasLogin: !!k.successor.user };
  return {
    id: k.id, title: k.title, type: k.type, status: k.status, isDemo: k.isDemo, updatedAt: k.updatedAt, createdAt: k.createdAt,
    owner, successor, responsibility: k.responsibility,
    transition: k.transitionCase && (OPEN as readonly string[]).includes(k.transitionCase.status) ? { id: k.transitionCase.id, type: k.transitionCase.type } : null,
    reviewNote: k.reviewNote, verifiedBy: k.verifiedBy?.name ?? null,
    ownerApprovedAt: k.ownerApprovedAt, successorValidatedAt: k.successorValidatedAt, verifiedAt: k.verifiedAt,
    steps: steps(k),
    ...(full ? { answers: k.rawAnswers as Answers, content: (k.content as Record<string, unknown>) ?? {}, questions: QUESTIONS } : {}),
    can: {
      editAnswers: editable,
      structure: editable && k.status === 'CAPTURED',
      editContent: editable && k.status === 'STRUCTURED',
      // Only the owner can say "this is right" about their own knowledge.
      approve: r.isOwner && k.status === 'STRUCTURED',
      setSuccessor: (r.isOwner || r.manages) && k.status !== 'VERIFIED' && k.status !== 'SUCCESSOR_VALIDATED',
      // Only the successor can say "I can work from this".
      validate: r.isSuccessor && k.status === 'OWNER_APPROVED',
      sendBack: r.isSuccessor && k.status === 'OWNER_APPROVED',
      confirm: r.manages && !r.isSuccessor && k.status === 'SUCCESSOR_VALIDATED',
      delete: (r.isOwner || r.manages) && (k.status === 'CAPTURED' || k.status === 'STRUCTURED'),
    },
    waitingOn:
      k.status === 'CAPTURED' ? `${k.owner.fullName} to structure it`
      : k.status === 'STRUCTURED' ? `${k.owner.fullName} to review and approve`
      : k.status === 'OWNER_APPROVED' ? (k.successor ? `${k.successor.fullName} to validate` : 'a successor to be chosen')
      : k.status === 'SUCCESSOR_VALIDATED' ? `${k.owner.fullName}'s manager to confirm`
      : null,
  };
}

export async function listKnowledge(user: AuthUser, q: z.infer<typeof listQuery>) {
  const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
  const me = user.employeeId;
  const view: Prisma.KnowledgeItemWhereInput =
    q.view === 'mine' ? { ownerId: me ?? '-' }
    : q.view === 'to_validate' ? { successorId: me ?? '-', status: 'OWNER_APPROVED' }
    : q.view === 'to_confirm' ? { status: 'SUCCESSOR_VALIDATED', ownerId: { not: me ?? '-' } }
    : q.view === 'not_verified' ? { status: { not: 'VERIFIED' } }
    : {};
  const where: Prisma.KnowledgeItemWhereInput = {
    AND: [await visibility(user), view, q.type ? { type: q.type } : {}, q.status ? { status: q.status } : {}, contains ? { OR: [{ title: contains }, { owner: { fullName: contains } }] } : {}],
  };
  const [rows, total, mine, toValidate] = await Promise.all([
    db.knowledgeItem.findMany({ where, include, orderBy: { updatedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    db.knowledgeItem.count({ where }),
    me ? db.knowledgeItem.count({ where: { ownerId: me, status: { not: 'VERIFIED' } } }) : 0,
    me ? db.knowledgeItem.count({ where: { successorId: me, status: 'OWNER_APPROVED' } }) : 0,
  ]);
  return { items: await Promise.all(rows.map((k) => present(user, k, false))), total, page: q.page, pageSize: q.pageSize, counts: { mine, toValidate }, canCapture: !!me || can(user.systemRole, 'knowledge:manage') };
}

async function load(user: AuthUser, id: string) {
  const k = await db.knowledgeItem.findFirst({ where: { AND: [await visibility(user), { id }] }, include });
  if (!k) throw notFound('Knowledge item');
  return k;
}

export const getKnowledge = async (user: AuthUser, id: string) => present(user, await load(user, id), true);

/** People who could take this over: current employees who are not themselves leaving. */
async function assertSuccessor(organizationId: string, successorId: string | null, ownerId: string) {
  if (!successorId) return;
  if (successorId === ownerId) throw fieldError('successorId', 'The successor must be someone else.');
  const ok = await db.employee.findFirst({ where: { id: successorId, organizationId, status: { in: ['ACTIVE', 'PRE_JOINING'] }, transitionCases: { none: { type: 'OFFBOARDING', status: { in: [...OPEN] } } } }, select: { id: true } });
  if (!ok) throw fieldError('successorId', 'Choose a current employee who is not leaving.');
}

export async function createKnowledge(user: AuthUser, input: z.infer<typeof createInput>) {
  const ownerId = input.ownerId ?? user.employeeId;
  if (!ownerId) throw fieldError('ownerId', 'Choose whose knowledge this is.');
  if (ownerId !== user.employeeId && !(can(user.systemRole, 'knowledge:manage') && (await canManageEmployee(user, ownerId)))) throw forbidden('You can capture your own knowledge, or that of people you manage.');
  const owner = await db.employee.findFirst({ where: { id: ownerId, organizationId: user.organizationId, status: { not: 'DEPARTED' } }, select: { id: true, fullName: true } });
  if (!owner) throw fieldError('ownerId', 'Choose a current employee.');

  let transitionCaseId: string | null = null;
  let successorId = input.successorId;
  if (input.responsibilityId) {
    const r = await db.responsibility.findFirst({
      where: { id: input.responsibilityId, organizationId: user.organizationId, OR: [{ ownerId }, { transitionCase: { employeeId: ownerId } }] },
      select: { transitionCaseId: true, transitionCase: { select: { status: true } }, successors: { select: { employeeId: true }, take: 1 } },
    });
    if (!r) throw fieldError('responsibilityId', 'Choose one of their responsibilities.');
    if (r.transitionCase && (OPEN as readonly string[]).includes(r.transitionCase.status)) transitionCaseId = r.transitionCaseId;
    // The person taking over the responsibility is the natural reader of its documentation.
    successorId ??= r.successors[0]?.employeeId ?? null;
  }
  // Otherwise attach it to the owner's move or departure, if one is under way.
  transitionCaseId ??= (await db.transitionCase.findFirst({ where: { employeeId: ownerId, type: { in: ['OFFBOARDING', 'INTERNAL'] }, status: { in: [...OPEN] } }, orderBy: { createdAt: 'desc' }, select: { id: true } }))?.id ?? null;
  await assertSuccessor(user.organizationId, successorId, ownerId);

  const created = await db.$transaction(async (tx) => {
    const k = await tx.knowledgeItem.create({ data: { organizationId: user.organizationId, title: input.title, type: input.type, ownerId, successorId, responsibilityId: input.responsibilityId, transitionCaseId, rawAnswers: input.answers, status: 'CAPTURED' } });
    await audit(user, { action: 'knowledge.captured', entityType: 'KnowledgeItem', entityId: k.id, employeeId: ownerId, transitionCaseId, summary: `${user.name} captured “${k.title}”${ownerId === user.employeeId ? '' : ` on behalf of ${owner.fullName}`}` }, tx);
    return k;
  });
  return { id: created.id };
}

/** Changing the answers means the document no longer reflects them, so it goes back to the start. */
export async function updateAnswers(user: AuthUser, id: string, input: { title: string; type: (typeof TYPES)[number]; answers: Answers }) {
  const k = await load(user, id);
  if (!(await present(user, k, false)).can.editAnswers) throw k.status === 'CAPTURED' || k.status === 'STRUCTURED' ? forbidden() : conflict('This has already been approved. It can no longer be edited.');
  await db.$transaction(async (tx) => {
    await tx.knowledgeItem.update({ where: { id }, data: { title: input.title, type: input.type, rawAnswers: input.answers, status: 'CAPTURED', content: {}, reviewNote: null } });
    await audit(user, { action: 'knowledge.updated', entityType: 'KnowledgeItem', entityId: id, employeeId: k.ownerId, transitionCaseId: k.transitionCaseId, summary: `${user.name} revised the answers for “${input.title}”` }, tx);
  });
  return { ok: true };
}

export async function structureKnowledge(user: AuthUser, id: string) {
  const k = await load(user, id);
  if (!(await present(user, k, false)).can.structure) throw k.status === 'CAPTURED' ? forbidden() : conflict('This has already been structured.');
  const answers = answersSchema.parse(k.rawAnswers);
  // AI when it is configured and answers well; otherwise the rules. Either way the owner reviews it next.
  const { content, generatedBy, emptySections } = (await structureWithAi(answers)) ?? structure(answers);
  await db.$transaction(async (tx) => {
    await tx.knowledgeItem.update({ where: { id }, data: { status: 'STRUCTURED', content: { ...content, generatedBy } } });
    await audit(user, { action: 'knowledge.structured', entityType: 'KnowledgeItem', entityId: id, employeeId: k.ownerId, transitionCaseId: k.transitionCaseId, summary: `“${k.title}” was arranged into documentation for review` }, tx);
  });
  return { ok: true, generatedBy, emptySections };
}

export async function updateContent(user: AuthUser, id: string, raw: unknown) {
  const k = await load(user, id);
  if (!(await present(user, k, false)).can.editContent) throw k.status === 'STRUCTURED' ? forbidden() : conflict('The document can only be edited while it is being reviewed by its owner.');
  const content = contentSchema.parse(raw);
  const previous = (k.content as { generatedBy?: string } | null)?.generatedBy ?? 'rules';
  await db.$transaction(async (tx) => {
    await tx.knowledgeItem.update({ where: { id }, data: { content: { ...content, generatedBy: previous, editedByOwner: true } } });
    await audit(user, { action: 'knowledge.edited', entityType: 'KnowledgeItem', entityId: id, employeeId: k.ownerId, transitionCaseId: k.transitionCaseId, summary: `${user.name} edited the document “${k.title}”` }, tx);
  });
  return { ok: true };
}

export async function setSuccessor(user: AuthUser, id: string, successorId: string | null) {
  const k = await load(user, id);
  if (!(await present(user, k, false)).can.setSuccessor) throw forbidden();
  await assertSuccessor(user.organizationId, successorId, k.ownerId);
  const successor = successorId ? await db.employee.findUnique({ where: { id: successorId }, select: { fullName: true, user: { select: { id: true } } } }) : null;
  await db.$transaction(async (tx) => {
    await tx.knowledgeItem.update({ where: { id }, data: { successorId } });
    await audit(user, { action: 'knowledge.successor', entityType: 'KnowledgeItem', entityId: id, employeeId: k.ownerId, transitionCaseId: k.transitionCaseId, summary: successor ? `${user.name} named ${successor.fullName} as successor for “${k.title}”` : `${user.name} removed the successor for “${k.title}”` }, tx);
    // If it is already approved, the new successor has something to do straight away.
    if (k.status === 'OWNER_APPROVED' && successor?.user && successor.user.id !== user.id) {
      await notify(user.organizationId, [{ userId: successor.user.id, type: 'KNOWLEDGE_VALIDATION_REQUIRED', title: `Please validate “${k.title}”`, body: `${k.owner.fullName} has documented this for you.`, link: `/knowledge/${id}` }], tx);
    }
  });
  return { ok: true };
}

/** One lifecycle step, with the status re-checked in the write. */
async function advance(user: AuthUser, k: Row, from: KnowledgeStatus, data: Prisma.KnowledgeItemUncheckedUpdateInput, action: string, summary: string, note?: string, tell?: { userId: string | undefined; title: string; body?: string }) {
  await db.$transaction(async (tx) => {
    const { count } = await tx.knowledgeItem.updateMany({ where: { id: k.id, status: from }, data });
    if (count === 0) throw conflict('This was just changed by someone else. Refresh and try again.');
    await audit(user, { action, entityType: 'KnowledgeItem', entityId: k.id, employeeId: k.ownerId, transitionCaseId: k.transitionCaseId, summary, metadata: note ? { reason: note } : undefined }, tx);
    if (tell?.userId && tell.userId !== user.id) await notify(user.organizationId, [{ userId: tell.userId, type: 'KNOWLEDGE_VALIDATION_REQUIRED', title: tell.title, body: tell.body, link: `/knowledge/${k.id}` }], tx);
  });
  return { ok: true };
}

export async function approveKnowledge(user: AuthUser, id: string) {
  const k = await load(user, id);
  const p = await present(user, k, false);
  if (!p.can.approve) throw k.status !== 'STRUCTURED' ? conflict('Only a structured document can be approved.') : forbidden('Only the person whose knowledge this is can approve it.');
  contentSchema.parse(k.content); // an approved document must at least have a summary
  return advance(user, k, 'STRUCTURED', { status: 'OWNER_APPROVED', ownerApprovedAt: new Date(), reviewNote: null }, 'knowledge.approved', `${user.name} approved “${k.title}”`, undefined, { userId: k.successor?.user?.id, title: `Please validate “${k.title}”`, body: `${k.owner.fullName} has documented this for you. Confirm you can work from it, or send back your questions.` });
}

export async function validateKnowledge(user: AuthUser, id: string) {
  const k = await load(user, id);
  const p = await present(user, k, false);
  if (!p.can.validate) throw k.status !== 'OWNER_APPROVED' ? conflict('This is not waiting for validation.') : forbidden('Only the named successor can validate this.');
  const manager = k.owner.managerId ? await db.user.findFirst({ where: { employeeId: k.owner.managerId, isActive: true }, select: { id: true } }) : null;
  return advance(user, k, 'OWNER_APPROVED', { status: 'SUCCESSOR_VALIDATED', successorValidatedAt: new Date() }, 'knowledge.validated', `${user.name} validated “${k.title}”`, undefined, { userId: manager?.id, title: `Please confirm “${k.title}”`, body: `${user.name} has validated ${k.owner.fullName}'s handover. Your confirmation marks it verified.` });
}

/** The successor is not satisfied: back to the owner with their questions. */
export async function returnKnowledge(user: AuthUser, id: string, note: string) {
  const k = await load(user, id);
  if (!(await present(user, k, false)).can.sendBack) throw k.status !== 'OWNER_APPROVED' ? conflict('This is not waiting for validation.') : forbidden('Only the named successor can send this back.');
  return advance(user, k, 'OWNER_APPROVED', { status: 'STRUCTURED', ownerApprovedAt: null, reviewNote: note }, 'knowledge.returned', `${user.name} sent “${k.title}” back with questions`, note, { userId: k.owner.user?.id, title: `${user.name} has questions about “${k.title}”`, body: note });
}

export async function confirmKnowledge(user: AuthUser, id: string) {
  const k = await load(user, id);
  if (!(await present(user, k, false)).can.confirm) throw k.status !== 'SUCCESSOR_VALIDATED' ? conflict('The successor has not validated this yet.') : forbidden("Only the owner's manager or People Operations can confirm this, and not the successor.");
  return advance(user, k, 'SUCCESSOR_VALIDATED', { status: 'VERIFIED', verifiedAt: new Date(), verifiedById: user.id }, 'knowledge.verified', `${user.name} confirmed “${k.title}” as verified`);
}

export async function deleteKnowledge(user: AuthUser, id: string) {
  const k = await load(user, id);
  if (!(await present(user, k, false)).can.delete) throw k.status === 'CAPTURED' || k.status === 'STRUCTURED' ? forbidden() : conflict('Approved knowledge is kept. It can no longer be deleted.');
  await db.$transaction(async (tx) => {
    await tx.knowledgeItem.delete({ where: { id } });
    await audit(user, { action: 'knowledge.deleted', entityType: 'KnowledgeItem', entityId: id, employeeId: k.ownerId, transitionCaseId: k.transitionCaseId, summary: `${user.name} deleted the draft “${k.title}”` }, tx);
  });
}

/** For capture forms: what can be documented and who could take it over. */
export async function captureOptions(user: AuthUser, ownerId: string | null) {
  const owner = ownerId ?? user.employeeId;
  const [responsibilities, people] = await Promise.all([
    owner ? db.responsibility.findMany({ where: { organizationId: user.organizationId, OR: [{ ownerId: owner }, { transitionCase: { employeeId: owner, status: { in: [...OPEN] } } }] }, select: { id: true, name: true, needsDocumentation: true, _count: { select: { knowledgeItems: true } } }, orderBy: { name: 'asc' } }) : [],
    db.employee.findMany({ where: { organizationId: user.organizationId, status: 'ACTIVE', id: { not: owner ?? undefined }, transitionCases: { none: { type: 'OFFBOARDING', status: { in: [...OPEN] } } } }, select: { id: true, fullName: true, jobTitle: true }, orderBy: { fullName: 'asc' } }),
  ]);
  return { questions: QUESTIONS, types: TYPES, responsibilities: responsibilities.map((r) => ({ id: r.id, name: r.name, needsDocumentation: r.needsDocumentation, knowledgeItems: r._count.knowledgeItems })), people };
}
