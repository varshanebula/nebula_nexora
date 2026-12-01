import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { db } from '../../shared/db.js';
import { addTask, changeTaskStatus, decideTaskApproval, remindTask, removeTask, statusAction, taskInput, updateTask } from '../workflow/tasks.js';
import { activateCase, cancelCase, completeCase, getCaseDetail, listCases, rejectCase, submitCase, updateCaseDetails } from './service.js';

const idParam = z.object({ id: z.string() });
const reasonBody = z.object({ reason: z.string().trim().min(3, 'Give a short reason.').max(500) });

const listQuery = z.object({
  type: z.enum(['ONBOARDING', 'INTERNAL', 'OFFBOARDING']).optional(),
  status: z.enum(['open', 'DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'all']).default('open'),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(12),
});

const detailsBody = z.object({
  mentorId: z.string().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  firstDayPlan: z
    .array(z.object({ time: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM.'), title: z.string().trim().min(2).max(120) }))
    .max(12)
    .optional(),
});

const approvalBody = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(500).optional() });

/**
 * Transition cases, their workflow tasks, and the lifecycle around them.
 * Visibility comes from record scope; each service function checks who may act.
 */
export async function transitionRoutes(app: FastifyInstance) {
  const id = (req: { params: unknown }) => idParam.parse(req.params).id;
  const approver = { preHandler: requirePermission('transitions:approve') };
  const creator = { preHandler: requirePermission('transitions:create') };

  app.get('/transitions', (req) => listCases(req.user, listQuery.parse(req.query)));
  app.get('/transitions/:id', (req) => getCaseDetail(req.user, id(req)));
  app.patch('/transitions/:id', creator, (req) => updateCaseDetails(req.user, id(req), detailsBody.parse(req.body)));

  // Lifecycle
  app.post('/transitions/:id/submit', creator, (req) => submitCase(req.user, id(req)));
  app.post('/transitions/:id/activate', approver, (req) => activateCase(req.user, id(req), ['DRAFT', 'PENDING_APPROVAL']));
  app.post('/transitions/:id/approve', approver, (req) => activateCase(req.user, id(req), ['PENDING_APPROVAL']));
  app.post('/transitions/:id/reject', approver, (req) => rejectCase(req.user, id(req), reasonBody.parse(req.body).reason));
  app.post('/transitions/:id/complete', creator, (req) => completeCase(req.user, id(req)));
  app.post('/transitions/:id/cancel', creator, (req) => cancelCase(req.user, id(req), reasonBody.parse(req.body).reason));

  // Workflow editing
  app.post('/transitions/:id/tasks', creator, async (req, reply) => reply.status(201).send(await addTask(req.user, id(req), taskInput.parse(req.body))));
  app.put('/tasks/:id', creator, (req) => updateTask(req.user, id(req), taskInput.parse(req.body)));
  app.delete('/tasks/:id', creator, async (req, reply) => {
    await removeTask(req.user, id(req));
    return reply.status(204).send();
  });

  // Task execution: open to the task owner, so no capability guard here.
  app.post('/tasks/:id/status', (req) => changeTaskStatus(req.user, id(req), statusAction.parse(req.body)));
  app.post('/tasks/:id/approval', creator, (req) => {
    const body = approvalBody.parse(req.body);
    return decideTaskApproval(req.user, id(req), body.decision, body.note);
  });

  app.post('/tasks/:id/remind', creator, (req) => remindTask(req.user, id(req), z.object({ message: z.string().trim().min(5, 'Write a short message.').max(600) }).parse(req.body).message));

  /** People who can own tasks. Names and roles only. */
  app.get('/users/assignable', creator, async (req) => {
    const users = await db.user.findMany({
      where: { organizationId: req.user.organizationId, isActive: true },
      select: { id: true, name: true, systemRole: true, employee: { select: { jobTitle: true } } },
      orderBy: { name: 'asc' },
    });
    return users.map((u) => ({ id: u.id, name: u.name, systemRole: u.systemRole, jobTitle: u.employee?.jobTitle ?? null }));
  });
}
