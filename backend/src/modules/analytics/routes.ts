import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { addDays, daysBetween, startOfDay } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { readinessForCase, readinessInclude } from '../readiness/service.js';

/**
 * Operational analytics. Everything is computed from live records for cases
 * started in the chosen period. A figure with nothing behind it is returned as
 * null (shown as "no data"), never as zero.
 */
const query = z.object({
  days: z.coerce.number().int().refine((d) => [30, 90, 180, 365].includes(d)).default(180),
  departmentId: z.string().optional(),
});

const DAY = 86_400_000;
const avg = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null);
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);
const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

export async function analyticsRoutes(app: FastifyInstance) {
  app.get('/analytics', { preHandler: requirePermission('analytics:view') }, async (req) => {
    const { days, departmentId } = query.parse(req.query);
    const today = startOfDay();
    const from = addDays(today, -days);
    const scope: Prisma.TransitionCaseWhereInput = {
      organizationId: req.user.organizationId,
      createdAt: { gte: from },
      status: { not: 'DRAFT' },
      ...(departmentId ? { employee: { departmentId } } : {}),
    };

    const cases = await db.transitionCase.findMany({
      where: scope,
      include: {
        employee: { select: { department: { select: { id: true, name: true } } } },
        fromDepartment: { select: { name: true } },
        toDepartment: { select: { name: true } },
        workflow: { include: readinessInclude },
      },
    });
    const ids = (type: string) => cases.filter((c) => c.type === type).map((c) => c.id);
    const offIds = ids('OFFBOARDING');
    const moveIds = [...offIds, ...ids('INTERNAL')];

    const [responsibilities, knowledge, grants, blockLogs, departments] = await Promise.all([
      db.responsibility.findMany({ where: { transitionCaseId: { in: moveIds } }, select: { transitionCaseId: true, transferPlan: true, validationStatus: true, _count: { select: { successors: true } } } }),
      db.knowledgeItem.findMany({ where: { transitionCaseId: { in: offIds } }, select: { status: true } }),
      db.accessGrant.findMany({ where: { transitionCaseId: { in: offIds } }, select: { decision: true, confirmedAt: true } }),
      // "Blocked" is an event, so it is counted from the audit trail rather than from current task state.
      db.activityLog.findMany({ where: { organizationId: req.user.organizationId, createdAt: { gte: from }, action: { in: ['task.block', 'task.blocked'] }, transitionCaseId: { in: ids('ONBOARDING') } }, select: { summary: true } }),
      db.department.findMany({ where: { organizationId: req.user.organizationId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);

    const evaluated = cases.map((c) => {
      const tasks = (c.workflow?.tasks ?? []).filter((t) => t.status !== 'SKIPPED');
      return { c, tasks, readiness: c.status === 'ACTIVE' ? readinessForCase(c.workflow, c.targetDate) : null };
    });
    const of = (type: string) => evaluated.filter((x) => x.c.type === type);
    // Late = still open past its target date, or finished more than a day after it.
    const isDelayed = (x: (typeof evaluated)[number]) =>
      (x.c.status === 'ACTIVE' && daysBetween(today, x.c.targetDate) < 0) || (x.c.status === 'COMPLETED' && !!x.c.completedAt && x.c.completedAt.getTime() - x.c.targetDate.getTime() > DAY);
    const daysToReady = (x: (typeof evaluated)[number]) => (x.c.readyAt && x.c.approvedAt ? Math.max(0, (x.c.readyAt.getTime() - x.c.approvedAt.getTime()) / DAY) : null);
    const taskCompletion = (list: typeof evaluated) => pct(list.reduce((n, x) => n + x.tasks.filter((t) => t.status === 'COMPLETED').length, 0), list.reduce((n, x) => n + x.tasks.length, 0));
    const counts = (list: typeof evaluated) => ({ total: list.length, active: list.filter((x) => x.c.status === 'ACTIVE').length, completed: list.filter((x) => x.c.status === 'COMPLETED').length, cancelled: list.filter((x) => x.c.status === 'CANCELLED').length, awaitingApproval: list.filter((x) => x.c.status === 'PENDING_APPROVAL').length });

    // Onboarding
    const onboarding = of('ONBOARDING');
    const distribution = { READY: 0, IN_PROGRESS: 0, AT_RISK: 0, BLOCKED: 0 };
    for (const x of onboarding) if (x.readiness) distribution[x.readiness.status]++;
    const blockers = new Map<string, number>();
    for (const log of blockLogs) {
      const title = /“([^”]+)”/.exec(log.summary)?.[1];
      if (title) blockers.set(title, (blockers.get(title) ?? 0) + 1);
    }
    const byDepartment = new Map<string, { name: string; cases: typeof evaluated }>();
    for (const x of onboarding) {
      const d = x.c.employee.department;
      const key = d?.id ?? 'none';
      if (!byDepartment.has(key)) byDepartment.set(key, { name: d?.name ?? 'No department', cases: [] });
      byDepartment.get(key)!.cases.push(x);
    }

    // Offboarding
    const offboarding = of('OFFBOARDING');
    const offResp = responsibilities.filter((r) => offIds.includes(r.transitionCaseId!));
    const openOff = new Set(offboarding.filter((x) => x.c.status === 'ACTIVE' || x.c.status === 'PENDING_APPROVAL').map((x) => x.c.id));
    const noSuccessor = (r: (typeof responsibilities)[number]) => r.transferPlan === 'UNDECIDED' || ((r.transferPlan === 'TRANSFER' || r.transferPlan === 'SPLIT') && r._count.successors === 0);
    const needsConfirm = grants.filter((g) => g.decision && g.decision !== 'RETAIN');

    // Internal moves
    const internal = of('INTERNAL');
    const durations = internal.filter((x) => x.c.status === 'COMPLETED' && x.c.completedAt && x.c.approvedAt).map((x) => (x.c.completedAt!.getTime() - x.c.approvedAt!.getTime()) / DAY);
    const movement = new Map<string, { from: string; to: string; count: number }>();
    for (const x of internal) {
      const a = x.c.fromDepartment?.name;
      const b = x.c.toDepartment?.name;
      if (!a || !b || a === b) continue;
      const key = `${a}>${b}`;
      movement.set(key, { from: a, to: b, count: (movement.get(key)?.count ?? 0) + 1 });
    }

    // Volume by month, including months with nothing so the axis is continuous.
    const months: { month: string; ONBOARDING: number; INTERNAL: number; OFFBOARDING: number }[] = [];
    for (let d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1)); d <= today; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push({ month: monthKey(d), ONBOARDING: 0, INTERNAL: 0, OFFBOARDING: 0 });
    for (const x of evaluated) {
      const m = months.find((row) => row.month === monthKey(x.c.createdAt));
      if (m) m[x.c.type]++;
    }

    return {
      range: { days, from, to: today },
      departments,
      volume: months,
      onboarding: {
        ...counts(onboarding),
        distribution,
        avgDaysToReady: avg(onboarding.map(daysToReady).filter((d): d is number => d !== null)),
        measuredForReadiness: onboarding.filter((x) => daysToReady(x) !== null).length,
        delayed: onboarding.filter(isDelayed).length,
        taskCompletion: taskCompletion(onboarding),
        commonBlockers: [...blockers].map(([title, count]) => ({ title, count })).sort((a, b) => b.count - a.count).slice(0, 6),
        byDepartment: [...byDepartment.values()].map((d) => ({
          department: d.name,
          cases: d.cases.length,
          avgDaysToReady: avg(d.cases.map(daysToReady).filter((v): v is number => v !== null)),
          delayed: d.cases.filter(isDelayed).length,
          blocked: d.cases.filter((x) => x.readiness?.status === 'BLOCKED').length,
        })).sort((a, b) => b.cases - a.cases),
      },
      offboarding: {
        ...counts(offboarding),
        delayed: offboarding.filter(isDelayed).length,
        responsibilities: offResp.length,
        handoverCompletion: pct(offResp.filter((r) => r.validationStatus === 'VALIDATED').length, offResp.length),
        responsibilityPlanned: pct(offResp.filter((r) => r.transferPlan !== 'UNDECIDED').length, offResp.length),
        missingSuccessor: offResp.filter((r) => openOff.has(r.transitionCaseId!) && noSuccessor(r)).length,
        knowledgeItems: knowledge.length,
        knowledgeValidation: pct(knowledge.filter((k) => k.status === 'SUCCESSOR_VALIDATED' || k.status === 'VERIFIED').length, knowledge.length),
        accessEntries: grants.length,
        accessReviewCompletion: pct(grants.filter((g) => g.decision).length, grants.length),
        accessChangesConfirmed: pct(needsConfirm.filter((g) => g.confirmedAt).length, needsConfirm.length),
      },
      internal: {
        ...counts(internal),
        delayed: internal.filter(isDelayed).length,
        avgDurationDays: avg(durations),
        workflowCompletion: taskCompletion(internal),
        departmentMovement: [...movement.values()].sort((a, b) => b.count - a.count),
      },
    };
  });
}
