import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../../shared/auth.js';
import { addDays, startOfDay } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { can } from '../../shared/permissions.js';
import { caseScope, employeeScope } from '../../shared/scope.js';
import { readinessForCase, readinessInclude } from '../readiness/service.js';

const OPEN_STATUSES = ['ACTIVE', 'PENDING_APPROVAL'] as const;
const HORIZON_DAYS = 30;

const employeeSummary = {
  select: { id: true, fullName: true, jobTitle: true, avatarUrl: true, department: { select: { name: true } } },
} satisfies Prisma.EmployeeDefaultArgs;

/** Everything on the dashboard, computed from live data within the user's scope. */
export async function getDashboard(user: AuthUser) {
  const [cScope, eScope] = await Promise.all([caseScope(user), employeeScope(user)]);
  const viewAll = can(user.systemRole, 'transitions:view_all');
  const today = startOfDay();
  const horizon = addDays(today, HORIZON_DAYS);
  const org = { organizationId: user.organizationId };
  // Responsibilities and knowledge follow their owner's visibility.
  const ownerScope = viewAll ? {} : { owner: eScope };

  const [cases, knowledgePending, criticalWithoutSuccessor, activity, myTasks] = await Promise.all([
    db.transitionCase.findMany({
      where: { AND: [cScope, { status: { in: [...OPEN_STATUSES] } }] },
      include: { employee: employeeSummary, workflow: { include: readinessInclude } },
      orderBy: { targetDate: 'asc' },
    }),
    db.knowledgeItem.count({
      where: { ...org, ...ownerScope, status: { not: 'VERIFIED' }, transitionCase: { status: { in: [...OPEN_STATUSES] } } },
    }),
    db.responsibility.count({
      where: {
        ...org,
        priority: { in: ['HIGH', 'CRITICAL'] },
        proposedSuccessorId: null,
        transferPlan: { not: 'TEAM' },
        ...(viewAll
          ? { OR: [{ ownerId: null }, { owner: departing }] }
          : { owner: { AND: [eScope, departing] } }),
      },
    }),
    db.activityLog.findMany({
      where: {
        ...org,
        NOT: [{ action: { startsWith: 'auth.' } }, { action: { startsWith: 'payroll.' } }, { action: { startsWith: 'settings.' } }, { action: { startsWith: 'policy.' } }, { action: { startsWith: 'helpdesk.' } }, { action: { startsWith: 'performance.' } }, { action: { in: ['document.downloaded', 'document.viewed', 'detail.viewed'] } }],
        ...(viewAll ? {} : { AND: [{ OR: [{ actorId: user.id }, { employee: eScope }] }, { OR: [{ transitionCaseId: null }, { transitionCase: cScope }] }] }),
      },
      include: { actor: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 8,
    }),
    db.workflowTask.findMany({
      where: {
        assigneeId: user.id,
        status: { in: ['PENDING', 'IN_PROGRESS', 'BLOCKED'] },
        workflow: { status: 'ACTIVE', transitionCase: org },
      },
      include: { workflow: { select: { transitionCase: { select: { id: true, type: true, employee: { select: { id: true, fullName: true } } } } } } },
      orderBy: [{ dueDate: 'asc' }, { sortOrder: 'asc' }],
      take: 6,
    }),
  ]);

  const active = cases
    .filter((c) => c.status === 'ACTIVE')
    .map((c) => ({ c, readiness: readinessForCase(c.workflow, c.targetDate) }));
  const inHorizon = (d: Date) => d >= today && d <= horizon;
  const count = (pred: (x: (typeof active)[number]) => boolean) => active.filter(pred).length;

  const stats = {
    activeTransitions: active.length,
    upcomingJoiners: cases.filter((c) => c.type === 'ONBOARDING' && inHorizon(c.targetDate)).length,
    readyToJoin: count((x) => x.c.type === 'ONBOARDING' && x.readiness.status === 'READY'),
    atRisk: count((x) => x.readiness.status === 'AT_RISK'),
    blocked: count((x) => x.readiness.status === 'BLOCKED'),
    upcomingDepartures: cases.filter((c) => c.type === 'OFFBOARDING' && inHorizon(c.targetDate)).length,
    internalTransfers: cases.filter((c) => c.type === 'INTERNAL').length,
    knowledgeHandoversPending: knowledgePending,
    criticalWithoutSuccessor,
  };

  const distribution = { READY: 0, IN_PROGRESS: 0, AT_RISK: 0, BLOCKED: 0 };
  for (const x of active) distribution[x.readiness.status]++;

  const canApprove = can(user.systemRole, 'transitions:approve');

  return {
    horizonDays: HORIZON_DAYS,
    stats,
    readiness: {
      distribution,
      cases: active.map(({ c, readiness }) => ({
        id: c.id,
        type: c.type,
        employee: flattenEmployee(c.employee),
        targetDate: c.targetDate,
        score: readiness.score,
        status: readiness.status,
        daysToTarget: readiness.daysToTarget,
        completedTasks: readiness.completedTasks,
        totalTasks: readiness.totalTasks,
      })),
    },
    timeline: cases
      .filter((c) => inHorizon(c.targetDate))
      .map((c) => ({
        caseId: c.id,
        type: c.type,
        status: c.status,
        date: c.targetDate,
        employee: flattenEmployee(c.employee),
      })),
    // Blockers first, then high risks; low-severity noise stays off the dashboard.
    issues: active
      .flatMap(({ c, readiness }) =>
        [...readiness.blockers, ...readiness.risks.filter((r) => r.severity === 'high')].map((i) => ({
          ...i,
          caseId: c.id,
          caseType: c.type,
          employee: { id: c.employee.id, fullName: c.employee.fullName },
        })),
      )
      .sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'))
      .slice(0, 8),
    approvals: canApprove
      ? cases
          // Nobody approves their own transition.
          .filter((c) => c.status === 'PENDING_APPROVAL' && c.employeeId !== user.employeeId)
          .map((c) => ({
            caseId: c.id,
            type: c.type,
            internalKind: c.internalKind,
            targetDate: c.targetDate,
            requestedAt: c.createdAt,
            employee: flattenEmployee(c.employee),
          }))
      : [],
    activity: activity.map((a) => ({
      id: a.id,
      summary: a.summary,
      action: a.action,
      actorName: a.actor?.name ?? 'System',
      employeeId: a.employeeId,
      createdAt: a.createdAt,
    })),
    myTasks: myTasks.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      dueDate: t.dueDate,
      isCritical: t.isCritical,
      caseId: t.workflow.transitionCase.id,
      caseType: t.workflow.transitionCase.type,
      employee: t.workflow.transitionCase.employee,
    })),
  };
}

/** Owner is leaving: has an open offboarding case. */
const departing: Prisma.EmployeeWhereInput = {
  transitionCases: { some: { type: 'OFFBOARDING', status: { in: [...OPEN_STATUSES] } } },
};

function flattenEmployee(e: Prisma.EmployeeGetPayload<typeof employeeSummary>) {
  return { id: e.id, fullName: e.fullName, jobTitle: e.jobTitle, avatarUrl: e.avatarUrl, department: e.department?.name ?? null };
}
