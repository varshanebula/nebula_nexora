import type { Prisma, SystemRole, TicketStatus } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { notify } from '../notifications/service.js';

/**
 * HR helpdesk.
 *
 * Anyone can raise a ticket. Its category decides which team sees it: payroll
 * questions go to payroll, IT to IT, everything else to people operations.
 * Only that team (and administrators) can read it, because tickets often
 * contain personal matters. Nobody handles a ticket they raised themselves.
 * Internal notes between handlers are never shown to the requester.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });

type Team = 'HR' | 'IT' | 'PAYROLL';
export const CATEGORIES: Record<string, { label: string; team: Team }> = {
  PAYROLL: { label: 'Pay and payslips', team: 'PAYROLL' },
  LEAVE: { label: 'Leave', team: 'HR' },
  ATTENDANCE: { label: 'Attendance', team: 'HR' },
  POLICY: { label: 'Policies and benefits', team: 'HR' },
  DOCUMENTS: { label: 'Letters and documents', team: 'HR' },
  IT: { label: 'IT and access', team: 'IT' },
  OTHER: { label: 'Something else', team: 'HR' },
};
const CATEGORY_KEYS = Object.keys(CATEGORIES) as [string, ...string[]];
const TEAM_ROLES: Record<Team, SystemRole[]> = { HR: ['HR', 'ADMIN'], IT: ['IT', 'ADMIN'], PAYROLL: ['PAYROLL', 'ADMIN'] };
const OPEN: TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING'];

/** Categories whose tickets this person may handle. Empty for anyone who is not on a support team. */
function queueOf(user: AuthUser): string[] {
  if (!can(user.systemRole, 'helpdesk:agent')) return [];
  return CATEGORY_KEYS.filter((k) => TEAM_ROLES[CATEGORIES[k]!.team].includes(user.systemRole));
}
const handles = (user: AuthUser, t: { category: string; requesterId: string }) => t.requesterId !== user.id && queueOf(user).includes(t.category);
const teamUsers = (organizationId: string, category: string, except: string) =>
  db.user.findMany({ where: { organizationId, isActive: true, systemRole: { in: TEAM_ROLES[CATEGORIES[category]!.team] }, id: { not: except } }, select: { id: true, name: true } });

const listInclude = { requester: { select: { id: true, name: true, employee: { select: { jobTitle: true, department: { select: { name: true } } } } } }, assignee: { select: { id: true, name: true } }, _count: { select: { messages: true } } } as const;
type ListRow = Prisma.TicketGetPayload<{ include: typeof listInclude }>;
const summary = (t: ListRow, user: AuthUser) => ({
  id: t.id, number: t.number, subject: t.subject, category: t.category, categoryLabel: CATEGORIES[t.category]?.label ?? t.category, status: t.status, priority: t.priority,
  createdAt: t.createdAt, updatedAt: t.updatedAt, resolvedAt: t.resolvedAt, awaitingFirstResponse: !t.firstResponseAt && OPEN.includes(t.status), isDemo: t.isDemo,
  requester: { id: t.requester.id, name: t.requester.name, jobTitle: t.requester.employee?.jobTitle ?? null, department: t.requester.employee?.department?.name ?? null },
  assignee: t.assignee, isMine: t.requesterId === user.id, messages: t._count.messages,
});

const createInput = z.object({
  category: z.enum(CATEGORY_KEYS, 'Choose what this is about.'),
  subject: z.string().trim().min(5, 'Give it a short subject.').max(120),
  body: z.string().trim().min(10, 'Describe what you need.').max(4000),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
});

export async function createTicket(user: AuthUser, input: z.infer<typeof createInput>) {
  const ticket = await db.$transaction(async (tx) => {
    // Numbers count up per organisation; the lock stops two tickets taking the same one.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ticket:${user.organizationId}`}))`;
    const last = await tx.ticket.aggregate({ where: { organizationId: user.organizationId }, _max: { number: true } });
    return tx.ticket.create({ data: { organizationId: user.organizationId, number: (last._max.number ?? 1000) + 1, requesterId: user.id, category: input.category, subject: input.subject, priority: input.priority, messages: { create: { authorId: user.id, body: input.body } } } });
  });
  // The subject can be personal, so neither the audit trail nor the notification carries it.
  await audit(user, { action: 'helpdesk.created', entityType: 'Ticket', entityId: ticket.id, summary: `${user.name} raised helpdesk ticket #${ticket.number} (${CATEGORIES[input.category]!.label.toLowerCase()})` });
  await notify(user.organizationId, (await teamUsers(user.organizationId, input.category, user.id)).map((u) => ({ userId: u.id, type: 'HELPDESK_TICKET' as const, title: `New ticket #${ticket.number}: ${CATEGORIES[input.category]!.label}`, body: `Raised by ${user.name}.`, link: `/helpdesk/${ticket.id}` })));
  return getTicket(user, ticket.id);
}

export async function myTickets(user: AuthUser) {
  const rows = await db.ticket.findMany({ where: { organizationId: user.organizationId, requesterId: user.id }, include: listInclude, orderBy: { updatedAt: 'desc' }, take: 100 });
  return { isAgent: queueOf(user).length > 0, categories: CATEGORY_KEYS.map((k) => ({ key: k, label: CATEGORIES[k]!.label })), items: rows.map((t) => summary(t, user)) };
}

const queueQuery = z.object({ view: z.enum(['open', 'mine', 'unassigned', 'resolved']).default('open'), category: z.enum(CATEGORY_KEYS).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(30) });

export async function queue(user: AuthUser, q: z.infer<typeof queueQuery>) {
  const categories = queueOf(user);
  if (!categories.length) throw forbidden();
  const mineToHandle: Prisma.TicketWhereInput = { organizationId: user.organizationId, category: { in: q.category && categories.includes(q.category) ? [q.category] : categories }, requesterId: { not: user.id } };
  const where: Prisma.TicketWhereInput = {
    ...mineToHandle,
    ...(q.view === 'resolved' ? { status: { in: ['RESOLVED', 'CLOSED'] } } : { status: { in: OPEN } }),
    ...(q.view === 'mine' ? { assigneeId: user.id } : q.view === 'unassigned' ? { assigneeId: null } : {}),
  };
  const [total, rows, open, unassigned, waiting, mine] = await Promise.all([
    db.ticket.count({ where }),
    db.ticket.findMany({ where, include: listInclude, orderBy: q.view === 'resolved' ? { resolvedAt: 'desc' } : [{ priority: 'desc' }, { createdAt: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    db.ticket.count({ where: { ...mineToHandle, status: { in: OPEN } } }),
    db.ticket.count({ where: { ...mineToHandle, status: { in: OPEN }, assigneeId: null } }),
    db.ticket.count({ where: { ...mineToHandle, status: 'WAITING' } }),
    db.ticket.count({ where: { ...mineToHandle, status: { in: OPEN }, assigneeId: user.id } }),
  ]);
  return { total, page: q.page, pageSize: q.pageSize, counts: { open, unassigned, waiting, mine }, categories: categories.map((k) => ({ key: k, label: CATEGORIES[k]!.label })), items: rows.map((t) => summary(t, user)) };
}

async function load(user: AuthUser, id: string) {
  const t = await db.ticket.findFirst({ where: { id, organizationId: user.organizationId }, include: listInclude });
  const own = t?.requesterId === user.id;
  // Not found for anyone who neither raised it nor is on the team it belongs to.
  if (!t || (!own && !handles(user, t))) throw notFound('Ticket');
  return { t, own, handler: !own };
}

export async function getTicket(user: AuthUser, id: string) {
  const { t, own, handler } = await load(user, id);
  const messages = await db.ticketMessage.findMany({ where: { ticketId: id, ...(handler ? {} : { internal: false }) }, orderBy: { createdAt: 'asc' }, include: { author: { select: { id: true, name: true } } } });
  const team = handler ? await teamUsers(user.organizationId, t.category, t.requesterId) : [];
  const closed = t.status === 'CLOSED';
  return {
    ...summary(t, user),
    messages: messages.map((m) => ({ id: m.id, body: m.body, internal: m.internal, createdAt: m.createdAt, author: m.author?.name ?? 'Someone who has left', fromRequester: m.authorId === t.requesterId })),
    team, // who it can be assigned to
    categories: handler ? CATEGORY_KEYS.map((k) => ({ key: k, label: CATEGORIES[k]!.label })) : [],
    can: {
      reply: !closed,
      handle: handler && !closed,
      // The requester confirms a fix, or says it is not fixed.
      close: own && t.status === 'RESOLVED',
      reopen: own && t.status === 'RESOLVED',
    },
  };
}

const replyInput = z.object({ body: z.string().trim().min(1, 'Write a reply.').max(4000), internal: z.boolean().default(false), setStatus: z.enum(['WAITING', 'RESOLVED']).optional() });

export async function addReply(user: AuthUser, id: string, input: z.infer<typeof replyInput>) {
  const { t, own, handler } = await load(user, id);
  if (t.status === 'CLOSED') throw conflict('This ticket is closed. Raise a new one if you need more help.');
  if (own && (input.internal || input.setStatus)) throw forbidden();
  const data: Prisma.TicketUpdateInput = {};
  if (handler && !input.internal) {
    if (!t.firstResponseAt) data.firstResponseAt = new Date();
    // Whoever answers first owns it unless it is already someone's.
    if (!t.assigneeId) data.assignee = { connect: { id: user.id } };
    data.status = input.setStatus ?? (t.status === 'OPEN' ? 'IN_PROGRESS' : t.status);
    if (input.setStatus === 'RESOLVED') data.resolvedAt = new Date();
  }
  // A reply from the requester puts it back in front of the team.
  if (own && (t.status === 'WAITING' || t.status === 'RESOLVED')) { data.status = t.assigneeId ? 'IN_PROGRESS' : 'OPEN'; data.resolvedAt = null; }
  await db.$transaction([
    db.ticketMessage.create({ data: { ticketId: id, authorId: user.id, body: input.body, internal: handler && input.internal } }),
    db.ticket.update({ where: { id }, data: { ...data, updatedAt: new Date() } }),
  ]);
  if (handler && !input.internal) {
    await notify(user.organizationId, [{ userId: t.requesterId, type: 'HELPDESK_REPLY', title: input.setStatus === 'RESOLVED' ? `Ticket #${t.number} was resolved` : `Reply on ticket #${t.number}`, body: `From ${user.name}.`, link: `/helpdesk/${id}` }]);
    if (input.setStatus === 'RESOLVED') await audit(user, { action: 'helpdesk.resolved', entityType: 'Ticket', entityId: id, summary: `${user.name} resolved helpdesk ticket #${t.number}` });
  } else if (own) {
    const to = t.assigneeId ? [{ id: t.assigneeId }] : await teamUsers(user.organizationId, t.category, user.id);
    await notify(user.organizationId, to.map((u) => ({ userId: u.id, type: 'HELPDESK_REPLY' as const, title: `Reply on ticket #${t.number}`, body: `From ${user.name}.`, link: `/helpdesk/${id}` })));
  }
  return getTicket(user, id);
}

const updateInput = z.object({
  status: z.enum(['OPEN', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED']).optional(),
  assigneeId: z.string().nullable().optional(),
  category: z.enum(CATEGORY_KEYS).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
});

export async function updateTicket(user: AuthUser, id: string, input: z.infer<typeof updateInput>) {
  const { t, own, handler } = await load(user, id);
  if (t.status === 'CLOSED') throw conflict('This ticket is closed.');
  const data: Prisma.TicketUncheckedUpdateInput = {};
  if (own) {
    // The requester can only confirm a fix or say it is not fixed.
    if (input.assigneeId !== undefined || input.category || input.priority) throw forbidden();
    if (t.status !== 'RESOLVED' || (input.status !== 'CLOSED' && input.status !== 'OPEN')) throw conflict('You can close or reopen a ticket once it has been resolved.');
    data.status = input.status === 'CLOSED' ? 'CLOSED' : t.assigneeId ? 'IN_PROGRESS' : 'OPEN';
    if (input.status === 'OPEN') data.resolvedAt = null;
  } else if (handler) {
    if (input.status === 'CLOSED') throw fieldError('status', 'Only the person who raised it closes a ticket. Mark it resolved instead.');
    if (input.status) { data.status = input.status; data.resolvedAt = input.status === 'RESOLVED' ? new Date() : null; }
    if (input.priority) data.priority = input.priority;
    if (input.category && input.category !== t.category) {
      data.category = input.category;
      // Moving it to another team takes it off the current handler unless they are on that team too.
      const stillTheirs = t.assigneeId && (await teamUsers(user.organizationId, input.category, t.requesterId)).some((u) => u.id === t.assigneeId);
      if (!stillTheirs) data.assigneeId = null;
    }
    if (input.assigneeId !== undefined) {
      const team = await teamUsers(user.organizationId, input.category ?? t.category, t.requesterId);
      if (input.assigneeId !== null && !team.some((u) => u.id === input.assigneeId)) throw fieldError('assigneeId', 'Choose someone on the team that handles this.');
      data.assigneeId = input.assigneeId;
      if (input.assigneeId && t.status === 'OPEN' && !input.status) data.status = 'IN_PROGRESS';
    }
  }
  await db.ticket.update({ where: { id }, data });
  if (handler && input.category && input.category !== t.category) {
    await notify(user.organizationId, (await teamUsers(user.organizationId, input.category, t.requesterId)).filter((u) => u.id !== user.id).map((u) => ({ userId: u.id, type: 'HELPDESK_TICKET' as const, title: `Ticket #${t.number} was moved to ${CATEGORIES[input.category!]!.label}`, body: `By ${user.name}.`, link: `/helpdesk/${id}` })));
    // The person who moved it may no longer be allowed to see it.
    if (!queueOf(user).includes(input.category)) return { moved: true as const };
  }
  if (handler && input.status === 'RESOLVED') await notify(user.organizationId, [{ userId: t.requesterId, type: 'HELPDESK_REPLY', title: `Ticket #${t.number} was resolved`, body: `By ${user.name}. Reopen it if it is not fixed.`, link: `/helpdesk/${id}` }]);
  if (handler && input.assigneeId && input.assigneeId !== user.id) await notify(user.organizationId, [{ userId: input.assigneeId, type: 'HELPDESK_TICKET', title: `Ticket #${t.number} was assigned to you`, body: `By ${user.name}.`, link: `/helpdesk/${id}` }]);
  return getTicket(user, id);
}

export async function helpdeskRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  app.get('/helpdesk/mine', (req) => myTickets(req.user));
  app.get('/helpdesk/queue', (req) => queue(req.user, queueQuery.parse(req.query)));
  app.post('/helpdesk/tickets', async (req, reply) => reply.status(201).send(await createTicket(req.user, createInput.parse(req.body))));
  app.get('/helpdesk/tickets/:id', (req) => getTicket(req.user, idParam.parse(req.params).id));
  app.post('/helpdesk/tickets/:id/reply', (req) => addReply(req.user, idParam.parse(req.params).id, replyInput.parse(req.body)));
  app.patch('/helpdesk/tickets/:id', (req) => updateTicket(req.user, idParam.parse(req.params).id, updateInput.parse(req.body)));
}
