import type { Prisma, TaskOwnerRole } from '@prisma/client';
import { addDays } from '../../shared/dates.js';

/**
 * Turns a workflow template into a concrete draft workflow for a case:
 * copies tasks, resolves owners from roles, computes due dates from the
 * target date, and re-creates dependencies between the new tasks.
 */

type Tx = Prisma.TransactionClient;

/** Who should own tasks for each function. A missing entry leaves the task unassigned. */
export type OwnerMap = Partial<Record<TaskOwnerRole, string | null>>;

/**
 * Resolves the default owner for each task function on a case.
 * `preferredHrUserId` (usually the person creating the case) wins for HR tasks.
 */
export async function resolveOwners(
  tx: Tx,
  args: { organizationId: string; employeeId: string; managerEmployeeId: string | null; preferredHrUserId?: string | null },
): Promise<OwnerMap> {
  const firstWithRole = async (systemRole: 'HR' | 'IT' | 'SECURITY' | 'PAYROLL') =>
    (
      await tx.user.findFirst({
        where: { organizationId: args.organizationId, systemRole, isActive: true },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      })
    )?.id ?? null;
  const userForEmployee = async (employeeId: string | null) =>
    employeeId
      ? ((await tx.user.findFirst({ where: { employeeId, isActive: true }, select: { id: true } }))?.id ?? null)
      : null;

  return {
    HR: args.preferredHrUserId ?? (await firstWithRole('HR')),
    IT: await firstWithRole('IT'),
    SECURITY: await firstWithRole('SECURITY'),
    MANAGER: await userForEmployee(args.managerEmployeeId),
    EMPLOYEE: await userForEmployee(args.employeeId),
    SUCCESSOR: null, // assigned explicitly during handover planning
    PAYROLL: await firstWithRole('PAYROLL'),
  };
}

export async function instantiateWorkflow(
  tx: Tx,
  args: { transitionCaseId: string; templateId: string; targetDate: Date; owners: OwnerMap },
) {
  const template = await tx.workflowTemplate.findUniqueOrThrow({
    where: { id: args.templateId },
    include: { tasks: { include: { dependencies: true }, orderBy: { sortOrder: 'asc' } } },
  });

  const workflow = await tx.workflow.create({
    data: { transitionCaseId: args.transitionCaseId, templateId: template.id },
  });

  const idMap = new Map<string, string>(); // template task id → workflow task id
  for (const t of template.tasks) {
    const created = await tx.workflowTask.create({
      data: {
        workflowId: workflow.id,
        title: t.title,
        description: t.description,
        ownerRole: t.ownerRole,
        assigneeId: args.owners[t.ownerRole] ?? null,
        dueDate: addDays(args.targetDate, t.dueOffsetDays),
        priority: t.priority,
        isCritical: t.isCritical,
        requiresEvidence: t.requiresEvidence,
        requiresApproval: t.requiresApproval,
        gate: t.gate,
        sortOrder: t.sortOrder,
      },
    });
    idMap.set(t.id, created.id);
  }

  const dependencies = template.tasks.flatMap((t) =>
    t.dependencies.map((d) => ({ taskId: idMap.get(t.id)!, dependsOnTaskId: idMap.get(d.dependsOnTaskId)! })),
  );
  if (dependencies.length) await tx.taskDependency.createMany({ data: dependencies });

  return workflow;
}
