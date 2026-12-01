import type { Prisma } from '@prisma/client';
import { evaluateReadiness, type EngineTask, type Readiness } from './engine.js';

/** The slice of a workflow the engine needs. Include this when loading cases. */
export const readinessInclude = {
  tasks: {
    include: {
      assignee: { select: { name: true } },
      dependencies: { select: { dependsOnTaskId: true } },
    },
  },
} satisfies Prisma.WorkflowInclude;

type WorkflowForReadiness = Prisma.WorkflowGetPayload<{ include: typeof readinessInclude }>;

export function readinessForCase(
  workflow: WorkflowForReadiness | null,
  targetDate: Date,
  now: Date = new Date(),
): Readiness {
  const tasks: EngineTask[] = (workflow?.tasks ?? []).map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    isCritical: t.isCritical,
    dueDate: t.dueDate,
    ownerRole: t.ownerRole,
    assigneeName: t.assignee?.name ?? null,
    blockedReason: t.blockedReason,
    dependsOn: t.dependencies.map((d) => d.dependsOnTaskId),
  }));
  return evaluateReadiness(tasks, targetDate, now);
}
