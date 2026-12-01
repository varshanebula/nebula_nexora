import { daysBetween } from '../../shared/dates.js';

/**
 * Readiness engine — deterministic, pure, no I/O.
 *
 * Readiness is NOT task completion. A case that is 95% complete is still
 * BLOCKED if one critical requirement cannot proceed. The rules, in order:
 *
 *   BLOCKED      a critical task is blocked, or waits (through its dependency
 *                chain) on a blocked task, or is incomplete after the target date
 *   READY        every task is done, or every critical task is done with
 *                nothing blocked (optional tasks may still be open or late)
 *   AT_RISK      a critical task is overdue, a critical task is still open with
 *                the target date <= 3 days away, a non-critical task is blocked,
 *                or 3+ non-critical tasks are overdue
 *   IN_PROGRESS  otherwise
 *
 * The score is weighted completion (critical tasks weigh 3x) and is reported
 * alongside the status, never instead of it.
 */

export type ReadinessStatus = 'READY' | 'IN_PROGRESS' | 'AT_RISK' | 'BLOCKED';
type TaskStatus = 'PENDING' | 'IN_PROGRESS' | 'BLOCKED' | 'COMPLETED' | 'SKIPPED';

export interface EngineTask {
  id: string;
  title: string;
  status: TaskStatus;
  isCritical: boolean;
  dueDate: Date;
  ownerRole: string;
  assigneeName: string | null;
  blockedReason: string | null;
  /** Ids of tasks that must be completed first. */
  dependsOn: string[];
}

export interface ReadinessIssue {
  taskId: string;
  taskTitle: string;
  reason: string;
  severity: 'critical' | 'high' | 'low';
  ownerRole: string;
  /** Null means nobody is assigned — surfaced as-is, never guessed. */
  responsible: string | null;
  /** Titles from the root blocked task down to this task. Empty when not dependency-related. */
  dependencyChain: string[];
}

export interface Readiness {
  score: number;
  status: ReadinessStatus;
  daysToTarget: number;
  totalTasks: number;
  completedTasks: number;
  criticalTotal: number;
  criticalCompleted: number;
  overdueTasks: number;
  blockers: ReadinessIssue[];
  risks: ReadinessIssue[];
  /** Critical tasks that are not done yet. */
  incompleteRequirements: { taskId: string; taskTitle: string; ownerRole: string; responsible: string | null; dueDate: Date }[];
}

const CRITICAL_WEIGHT = 3;
const DEADLINE_WARNING_DAYS = 3;
const LOW_RISK_THRESHOLD = 3;

export function evaluateReadiness(allTasks: EngineTask[], targetDate: Date, now: Date = new Date()): Readiness {
  const tasks = allTasks.filter((t) => t.status !== 'SKIPPED');
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const isDone = (t: EngineTask) => t.status === 'COMPLETED';
  const isOverdue = (t: EngineTask) => !isDone(t) && daysBetween(now, t.dueDate) < 0;
  const daysToTarget = daysBetween(now, targetDate);

  const weight = (t: EngineTask) => (t.isCritical ? CRITICAL_WEIGHT : 1);
  const totalWeight = tasks.reduce((s, t) => s + weight(t), 0);
  const doneWeight = tasks.filter(isDone).reduce((s, t) => s + weight(t), 0);
  const score = totalWeight === 0 ? 0 : Math.round((doneWeight / totalWeight) * 100);

  /** Path of titles from the nearest blocked upstream task to `task`, or null. Cycle-safe. */
  function blockedChain(task: EngineTask, seen = new Set<string>()): string[] | null {
    if (seen.has(task.id)) return null;
    seen.add(task.id);
    for (const depId of task.dependsOn) {
      const dep = byId.get(depId);
      if (!dep || isDone(dep)) continue;
      if (dep.status === 'BLOCKED') return [dep.title, task.title];
      const upstream = blockedChain(dep, seen);
      if (upstream) return [...upstream, task.title];
    }
    return null;
  }

  const issue = (
    t: EngineTask,
    reason: string,
    severity: ReadinessIssue['severity'],
    dependencyChain: string[] = [],
  ): ReadinessIssue => ({
    taskId: t.id,
    taskTitle: t.title,
    reason,
    severity,
    ownerRole: t.ownerRole,
    responsible: t.assigneeName,
    dependencyChain,
  });

  const blockers: ReadinessIssue[] = [];
  const risks: ReadinessIssue[] = [];

  for (const t of tasks) {
    if (isDone(t)) continue;
    const chain = blockedChain(t);

    if (t.isCritical) {
      if (t.status === 'BLOCKED') {
        blockers.push(issue(t, t.blockedReason ?? 'Marked as blocked', 'critical'));
      } else if (chain) {
        blockers.push(issue(t, `Waiting on blocked task “${chain[0]}”`, 'critical', chain));
      } else if (daysToTarget < 0) {
        blockers.push(issue(t, 'Critical requirement incomplete after the target date', 'critical'));
      } else if (isOverdue(t)) {
        const days = -daysBetween(now, t.dueDate);
        risks.push(issue(t, `Critical task overdue by ${days} day${days === 1 ? '' : 's'}`, 'high'));
      } else if (daysToTarget <= DEADLINE_WARNING_DAYS) {
        risks.push(
          issue(t, daysToTarget === 0 ? 'Critical task still open on the target date' : `Critical task still open with ${daysToTarget} day${daysToTarget === 1 ? '' : 's'} left`, 'high'),
        );
      }
    } else if (t.status === 'BLOCKED') {
      risks.push(issue(t, t.blockedReason ?? 'Marked as blocked', 'high'));
    } else if (isOverdue(t)) {
      const days = -daysBetween(now, t.dueDate);
      risks.push(issue(t, `Overdue by ${days} day${days === 1 ? '' : 's'}`, 'low'));
    }
  }

  const critical = tasks.filter((t) => t.isCritical);
  const criticalCompleted = critical.filter(isDone).length;
  const completedTasks = tasks.filter(isDone).length;
  const overdueTasks = tasks.filter(isOverdue).length;
  const anyBlocked = tasks.some((t) => t.status === 'BLOCKED');

  const allDone = tasks.length > 0 && completedTasks === tasks.length;
  const criticalsClear =
    critical.length > 0 && criticalCompleted === critical.length && !anyBlocked;
  const highRisks = risks.filter((r) => r.severity === 'high').length;
  const lowRisks = risks.length - highRisks;

  let status: ReadinessStatus;
  if (blockers.length > 0) status = 'BLOCKED';
  else if (allDone || criticalsClear) status = 'READY';
  else if (highRisks > 0 || lowRisks >= LOW_RISK_THRESHOLD) status = 'AT_RISK';
  else status = 'IN_PROGRESS';

  return {
    score,
    status,
    daysToTarget,
    totalTasks: tasks.length,
    completedTasks,
    criticalTotal: critical.length,
    criticalCompleted,
    overdueTasks,
    blockers,
    risks,
    incompleteRequirements: critical
      .filter((t) => !isDone(t))
      .map((t) => ({ taskId: t.id, taskTitle: t.title, ownerRole: t.ownerRole, responsible: t.assigneeName, dueDate: t.dueDate })),
  };
}
