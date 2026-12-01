import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { caseScope } from '../../shared/scope.js';
import { caseLink, notify } from '../notifications/service.js';
import { readinessForCase, readinessInclude } from '../readiness/service.js';
import { canManageCase, TYPE_LABEL } from '../transitions/service.js';
import { evaluateGate } from './gates.js';

type Tx = Prisma.TransactionClient;

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date.')
  .transform((v) => new Date(`${v}T00:00:00Z`));

export const taskInput = z.object({
  title: z.string().trim().min(3, 'Give the task a title.').max(160),
  description: z.string().trim().max(1000).nullish().transform((v) => v || null),
  ownerRole: z.enum(['HR', 'IT', 'MANAGER', 'SECURITY', 'EMPLOYEE', 'SUCCESSOR', 'PAYROLL']),
  assigneeId: z.string().nullish().transform((v) => v || null),
  dueDate: dateOnly,
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).default('MEDIUM'),
  isCritical: z.boolean().default(false),
  requiresEvidence: z.boolean().default(false),
  requiresApproval: z.boolean().default(false),
  gate: z.enum(['NONE', 'RESPONSIBILITY_PLAN', 'HANDOVER_VALIDATION', 'ACCESS_REVIEW', 'ACCESS_CHANGES', 'ASSET_RETURN', 'DETAILS_SUBMITTED', 'DETAILS_VERIFIED', 'KNOWLEDGE_CAPTURED', 'SETTLEMENT_APPROVED', 'SALARY_SET']).default('NONE'),
  dependsOn: z.array(z.string()).max(20).default([]),
});
export type TaskInput = z.infer<typeof taskInput>;

export const statusAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start') }),
  z.object({ action: z.literal('complete') }),
  z.object({ action: z.literal('block'), reason: z.string().trim().min(5, 'Say what is blocking this task.').max(500) }),
  z.object({ action: z.literal('unblock') }),
  z.object({ action: z.literal('reopen') }),
  z.object({ action: z.literal('skip'), reason: z.string().trim().min(5, 'Say why this task is not needed.').max(500) }),
]);
export type StatusAction = z.infer<typeof statusAction>;

/** Loads a task with its case, if the user may see the case. */
async function loadTask(user: AuthUser, taskId: string) {
  const task = await db.workflowTask.findFirst({
    where: { id: taskId, workflow: { transitionCase: await caseScope(user) } },
    include: {
      workflow: { include: { transitionCase: { include: { employee: { select: { id: true, fullName: true, managerId: true } } } } } },
      dependencies: { include: { dependsOn: { select: { title: true, status: true } } } },
      _count: { select: { documents: true } },
    },
  });
  if (!task) throw notFound('Task');
  const c = task.workflow.transitionCase;
  return { task, c, manage: await canManageCase(user, c) };
}

/** Throws if a dependency would point outside the workflow or create a loop. */
async function validateDependencies(tx: Tx, workflowId: string, taskId: string | null, dependsOn: string[]) {
  if (!dependsOn.length) return;
  const tasks = await tx.workflowTask.findMany({ where: { workflowId }, select: { id: true, dependencies: { select: { dependsOnTaskId: true } } } });
  const graph = new Map(tasks.map((t) => [t.id, t.dependencies.map((d) => d.dependsOnTaskId)]));
  for (const d of dependsOn) {
    if (!graph.has(d) || d === taskId) throw badRequest('A task can only depend on other tasks in the same workflow.');
  }
  if (!taskId) return;
  graph.set(taskId, dependsOn);
  // Walking from each new dependency must never lead back to the task itself.
  const seen = new Set<string>();
  const stack = [...dependsOn];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === taskId) throw badRequest('These dependencies would create a loop.');
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(graph.get(id) ?? []));
  }
}

async function validateAssignee(tx: Tx, organizationId: string, assigneeId: string | null) {
  if (assigneeId && !(await tx.user.findFirst({ where: { id: assigneeId, organizationId, isActive: true }, select: { id: true } }))) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { assigneeId: 'Choose an active user.' } });
  }
}

// ── Editing (people who manage the case) ──

export async function addTask(user: AuthUser, caseId: string, input: TaskInput) {
  const c = await db.transitionCase.findFirst({ where: { AND: [await caseScope(user), { id: caseId }] }, include: { workflow: true, employee: { select: { fullName: true } } } });
  if (!c || !c.workflow) throw notFound('Transition');
  if (!(await canManageCase(user, c))) throw forbidden();
  if (c.status === 'COMPLETED' || c.status === 'CANCELLED') throw conflict('A closed transition cannot be changed.');
  const { dependsOn, ...data } = input;
  const workflowId = c.workflow.id;

  const created = await db.$transaction(async (tx) => {
    await validateAssignee(tx, c.organizationId, data.assigneeId);
    await validateDependencies(tx, workflowId, null, dependsOn);
    const last = await tx.workflowTask.aggregate({ where: { workflowId }, _max: { sortOrder: true } });
    const task = await tx.workflowTask.create({ data: { ...data, workflowId, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
    if (dependsOn.length) await tx.taskDependency.createMany({ data: dependsOn.map((d) => ({ taskId: task.id, dependsOnTaskId: d })) });
    await audit(user, { action: 'task.added', entityType: 'WorkflowTask', entityId: task.id, employeeId: c.employeeId, transitionCaseId: c.id, summary: `${user.name} added the task “${task.title}”` }, tx);
    if (c.status === 'ACTIVE' && task.assigneeId && task.assigneeId !== user.id) {
      await notify(c.organizationId, [{ userId: task.assigneeId, type: 'TASK_ASSIGNED', title: `New task: ${task.title}`, body: `${TYPE_LABEL[c.type]} for ${c.employee.fullName}`, link: caseLink(c.type, c.id) }], tx);
    }
    return task;
  });
  return { id: created.id };
}

export async function updateTask(user: AuthUser, taskId: string, input: TaskInput) {
  const { task, c, manage } = await loadTask(user, taskId);
  if (!manage) throw forbidden();
  if (c.status === 'COMPLETED' || c.status === 'CANCELLED') throw conflict('A closed transition cannot be changed.');
  if (task.status === 'COMPLETED') throw conflict('Reopen the task before editing it.');
  const { dependsOn, ...data } = input;

  await db.$transaction(async (tx) => {
    await validateAssignee(tx, c.organizationId, data.assigneeId);
    await validateDependencies(tx, task.workflowId, taskId, dependsOn);
    await tx.workflowTask.update({ where: { id: taskId }, data });
    await tx.taskDependency.deleteMany({ where: { taskId } });
    if (dependsOn.length) await tx.taskDependency.createMany({ data: dependsOn.map((d) => ({ taskId, dependsOnTaskId: d })) });

    const reassigned = data.assigneeId !== task.assigneeId;
    await audit(user, { action: reassigned ? 'task.reassigned' : 'task.updated', entityType: 'WorkflowTask', entityId: taskId, employeeId: c.employeeId, transitionCaseId: c.id, summary: `${user.name} ${reassigned ? 'reassigned' : 'updated'} the task “${data.title}”` }, tx);
    if (reassigned && c.status === 'ACTIVE' && data.assigneeId && data.assigneeId !== user.id) {
      await notify(c.organizationId, [{ userId: data.assigneeId, type: 'TASK_ASSIGNED', title: `Task assigned to you: ${data.title}`, body: `${TYPE_LABEL[c.type]} for ${c.employee.fullName}`, link: caseLink(c.type, c.id) }], tx);
    }
  });
  return { ok: true };
}

/** Tasks can be removed while the workflow is still a draft; afterwards they are skipped instead, which keeps the record. */
export async function removeTask(user: AuthUser, taskId: string) {
  const { task, c, manage } = await loadTask(user, taskId);
  if (!manage) throw forbidden();
  if (c.status !== 'DRAFT' && c.status !== 'PENDING_APPROVAL') throw conflict('Tasks can only be removed before activation. Skip the task instead.');
  await db.$transaction(async (tx) => {
    await tx.workflowTask.delete({ where: { id: taskId } });
    await audit(user, { action: 'task.removed', entityType: 'WorkflowTask', entityId: taskId, employeeId: c.employeeId, transitionCaseId: c.id, summary: `${user.name} removed the task “${task.title}”` }, tx);
  });
}

// ── Execution ──

const readinessOf = async (tx: Tx, caseId: string) => {
  const c = await tx.transitionCase.findUniqueOrThrow({ where: { id: caseId }, include: { workflow: { include: readinessInclude } } });
  return readinessForCase(c.workflow, c.targetDate);
};

export async function changeTaskStatus(user: AuthUser, taskId: string, input: StatusAction) {
  const { task, c, manage } = await loadTask(user, taskId);
  const mine = task.assigneeId === user.id;
  if (!mine && !manage) throw forbidden('Only the task owner or someone managing this transition can update it.');
  if (c.status !== 'ACTIVE') throw conflict('Tasks can only be worked on while the transition is active.');

  const waitingOn = task.dependencies.filter((d) => d.dependsOn.status !== 'COMPLETED' && d.dependsOn.status !== 'SKIPPED').map((d) => d.dependsOn.title);
  const open = task.status === 'PENDING' || task.status === 'IN_PROGRESS';
  let data: Prisma.WorkflowTaskUncheckedUpdateInput;
  let verb: string;
  let reason: string | undefined;

  switch (input.action) {
    case 'start':
      if (task.status !== 'PENDING') throw conflict('Only a pending task can be started.');
      // Dependencies are enforced here, on the server, not just hidden in the UI.
      if (waitingOn.length) throw conflict(`This task cannot start until ${listOf(waitingOn)} ${waitingOn.length === 1 ? 'is' : 'are'} complete.`);
      data = { status: 'IN_PROGRESS' };
      verb = 'started';
      break;
    case 'complete':
      if (!open) throw conflict('Only a pending or in-progress task can be completed.');
      if (task.approvalStatus === 'PENDING') throw conflict('This task is already waiting for approval.');
      if (waitingOn.length) throw conflict(`This task cannot be completed until ${listOf(waitingOn)} ${waitingOn.length === 1 ? 'is' : 'are'} complete.`);
      if (task.requiresEvidence && task._count.documents === 0) throw conflict('Attach the required evidence before completing this task.');
      {
        // The task is only as done as the records say: undecided access, unreturned assets etc. keep it open.
        const gate = await evaluateGate(db, task.gate, c);
        if (!gate.ok) throw conflict(`This task cannot be completed yet: ${gate.message}`);
      }
      if (task.requiresApproval) {
        // Done by the owner, but it does not count until someone else approves it.
        data = { status: 'IN_PROGRESS', approvalStatus: 'PENDING', completedById: user.id };
        verb = 'submitted for approval';
      } else {
        data = { status: 'COMPLETED', completedAt: new Date(), completedById: user.id };
        verb = 'completed';
      }
      break;
    case 'block':
      if (!open) throw conflict('Only a pending or in-progress task can be blocked.');
      data = { status: 'BLOCKED', blockedReason: input.reason };
      verb = 'marked as blocked';
      reason = input.reason;
      break;
    case 'unblock':
      if (task.status !== 'BLOCKED') throw conflict('This task is not blocked.');
      data = { status: 'IN_PROGRESS', blockedReason: null };
      verb = 'unblocked';
      break;
    case 'reopen':
      if (!manage) throw forbidden();
      if (task.status !== 'COMPLETED' && task.status !== 'SKIPPED') throw conflict('Only a completed or skipped task can be reopened.');
      data = { status: 'IN_PROGRESS', completedAt: null, completedById: null, approvalStatus: task.requiresApproval ? 'NOT_REQUIRED' : task.approvalStatus };
      verb = 'reopened';
      break;
    case 'skip':
      if (!manage) throw forbidden();
      if (task.isCritical) throw conflict('Critical tasks cannot be skipped. Remove the critical flag first if it truly is not required.');
      if (task.status === 'COMPLETED' || task.status === 'SKIPPED') throw conflict('This task is already closed.');
      data = { status: 'SKIPPED', blockedReason: null };
      verb = 'skipped';
      reason = input.reason;
      break;
  }

  const result = await db.$transaction(async (tx) => {
    const before = await readinessOf(tx, c.id);
    // The previous status is part of the write, so two people cannot both act on the same state.
    const { count } = await tx.workflowTask.updateMany({ where: { id: taskId, status: task.status, approvalStatus: task.approvalStatus }, data });
    if (count === 0) throw conflict('This task was just updated by someone else. Refresh and try again.');
    await audit(user, { action: `task.${input.action}`, entityType: 'WorkflowTask', entityId: taskId, employeeId: c.employeeId, transitionCaseId: c.id, summary: `${user.name} ${verb} “${task.title}” for ${c.employee.fullName}`, metadata: reason ? { reason } : undefined }, tx);

    if (input.action === 'complete' && task.requiresApproval) {
      await notify(c.organizationId, [c.createdById && c.createdById !== user.id ? { userId: c.createdById, type: 'APPROVAL_REQUIRED', title: `Approval needed: ${task.title}`, body: `${user.name} finished this task for ${c.employee.fullName}. It counts once approved.`, link: caseLink(c.type, c.id) } : null], tx);
    }
    const after = await readinessOf(tx, c.id);
    await onReadinessChange(tx, user, c, before.status, after);
    return { status: data.status as string, readiness: { score: after.score, status: after.status } };
  });
  return { ok: true, awaitingApproval: input.action === 'complete' && task.requiresApproval, ...result };
}

export async function decideTaskApproval(user: AuthUser, taskId: string, decision: 'approve' | 'reject', note?: string) {
  const { task, c, manage } = await loadTask(user, taskId);
  if (!manage) throw forbidden();
  if (c.status !== 'ACTIVE' || task.approvalStatus !== 'PENDING') throw conflict('This task is not waiting for approval.');
  if (task.completedById === user.id) throw forbidden('Someone other than the person who did the task must approve it.');
  if (decision === 'reject' && !note) throw badRequest('Give a short reason.');

  return db.$transaction(async (tx) => {
    const before = await readinessOf(tx, c.id);
    const { count } = await tx.workflowTask.updateMany({
      where: { id: taskId, approvalStatus: 'PENDING' },
      data: decision === 'approve' ? { status: 'COMPLETED', approvalStatus: 'APPROVED', completedAt: new Date() } : { approvalStatus: 'REJECTED', completedById: null },
    });
    if (count === 0) throw conflict('This task is not waiting for approval.');
    await audit(user, { action: `task.approval_${decision}`, entityType: 'WorkflowTask', entityId: taskId, employeeId: c.employeeId, transitionCaseId: c.id, summary: `${user.name} ${decision === 'approve' ? 'approved' : 'sent back'} “${task.title}” for ${c.employee.fullName}`, metadata: note ? { reason: note } : undefined }, tx);
    await notify(c.organizationId, [task.completedById ? { userId: task.completedById, type: 'APPROVAL_REQUIRED', title: `${decision === 'approve' ? 'Approved' : 'Sent back'}: ${task.title}`, body: note, link: caseLink(c.type, c.id) } : null], tx);
    const after = await readinessOf(tx, c.id);
    await onReadinessChange(tx, user, c, before.status, after);
    return { ok: true, readiness: { score: after.score, status: after.status } };
  });
}

/** Records readiness transitions that matter: becoming ready (once) and becoming blocked. */
async function onReadinessChange(
  tx: Tx,
  user: AuthUser,
  c: { id: string; type: 'ONBOARDING' | 'INTERNAL' | 'OFFBOARDING'; organizationId: string; employeeId: string; createdById: string | null; readyAt: Date | null; employee: { fullName: string; managerId: string | null } },
  before: string,
  after: Awaited<ReturnType<typeof readinessOf>>,
) {
  if (after.status === before) return;
  const link = caseLink(c.type, c.id);
  const system = { organizationId: c.organizationId, id: null };
  if (after.status === 'READY') {
    if (!c.readyAt) await tx.transitionCase.update({ where: { id: c.id }, data: { readyAt: new Date() } });
    await audit(system, { action: 'readiness.changed', entityType: 'TransitionCase', entityId: c.id, employeeId: c.employeeId, transitionCaseId: c.id, summary: `${c.employee.fullName}'s ${TYPE_LABEL[c.type]} is ready: all critical requirements are complete` }, tx);
  }
  if (after.status === 'BLOCKED') {
    const blocker = after.blockers[0];
    await audit(system, { action: 'readiness.changed', entityType: 'TransitionCase', entityId: c.id, employeeId: c.employeeId, transitionCaseId: c.id, summary: `${c.employee.fullName}'s ${TYPE_LABEL[c.type]} is blocked${blocker ? ` by “${blocker.taskTitle}”` : ''}` }, tx);
    const managerUser = c.employee.managerId ? await tx.user.findFirst({ where: { employeeId: c.employee.managerId, isActive: true }, select: { id: true } }) : null;
    const recipients = new Set([c.createdById, managerUser?.id].filter((r): r is string => !!r && r !== user.id));
    await notify(c.organizationId, [...recipients].map((userId) => ({ userId, type: 'TRANSITION_BLOCKED' as const, title: `${c.employee.fullName}'s ${TYPE_LABEL[c.type]} is blocked`, body: blocker ? `${blocker.taskTitle}: ${blocker.reason}` : undefined, link })), tx);
  }
}

function listOf(titles: string[]): string {
  const quoted = titles.map((t) => `“${t}”`);
  return quoted.length <= 2 ? quoted.join(' and ') : `${quoted.slice(0, 2).join(', ')} and ${quoted.length - 2} more`;
}

// ── Reminders ──

/** What a reminder is about. Only for people managing the case. */
export async function taskForReminder(user: AuthUser, taskId: string) {
  const { task, c, manage } = await loadTask(user, taskId);
  if (!manage) throw forbidden();
  if (c.status !== 'ACTIVE' || task.status === 'COMPLETED' || task.status === 'SKIPPED') throw conflict('Reminders are for open tasks on an active transition.');
  const assignee = task.assigneeId ? await db.user.findUnique({ where: { id: task.assigneeId }, select: { id: true, name: true } }) : null;
  return { id: task.id, title: task.title, dueDate: task.dueDate, status: task.status, isCritical: task.isCritical, blockedReason: task.blockedReason, assigneeId: assignee?.id ?? null, assigneeName: assignee?.name ?? null, employeeName: c.employee.fullName, kind: TYPE_LABEL[c.type], caseType: c.type, caseId: c.id, organizationId: c.organizationId, employeeId: c.employeeId };
}

/** Sends the reminder a person has written or approved. At most one per task per day, so nobody is nagged. */
export async function remindTask(user: AuthUser, taskId: string, message: string) {
  const t = await taskForReminder(user, taskId);
  if (!t.assigneeId) throw conflict('This task has no owner to remind. Assign it first.');
  if (t.assigneeId === user.id) throw conflict('This task is assigned to you.');
  const dedupeKey = `remind:${t.id}:${new Date().toISOString().slice(0, 10)}`;
  if (await db.notification.findUnique({ where: { dedupeKey }, select: { id: true } })) throw conflict(`${t.assigneeName} has already been reminded about this today.`);
  await db.$transaction(async (tx) => {
    await notify(t.organizationId, [{ userId: t.assigneeId!, type: 'TASK_DUE_SOON', title: `Reminder from ${user.name}: ${t.title}`, body: message, link: caseLink(t.caseType, t.caseId), dedupeKey }], tx);
    await audit(user, { action: 'task.reminded', entityType: 'WorkflowTask', entityId: t.id, employeeId: t.employeeId, transitionCaseId: t.caseId, summary: `${user.name} reminded ${t.assigneeName} about “${t.title}”` }, tx);
  });
  return { ok: true, sentTo: t.assigneeName };
}
