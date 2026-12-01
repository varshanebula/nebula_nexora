import { addDays, daysBetween, startOfDay } from '../../shared/dates.js';
import { db } from '../../shared/db.js';
import { TYPE_LABEL } from '../transitions/service.js';
import { caseLink, notify, type NewNotification } from './service.js';

/**
 * Time-based reminders: due soon, overdue, joining soon, departure approaching.
 * Runs in-process (hourly and at boot). Each reminder carries a dedupeKey, so a
 * given reminder is created at most once however often the sweep runs.
 */
const DUE_SOON_DAYS = 2;
const JOINING_SOON_DAYS = 3;
const DEPARTURE_DAYS = 7;

export async function runReminderSweep(now: Date = new Date()): Promise<number> {
  const today = startOfDay(now);
  const cases = await db.transitionCase.findMany({
    where: { status: 'ACTIVE' },
    select: {
      id: true, type: true, organizationId: true, targetDate: true, createdById: true,
      employee: { select: { fullName: true, manager: { select: { user: { select: { id: true } } } } } },
      workflow: { select: { tasks: { where: { status: { in: ['PENDING', 'IN_PROGRESS'] }, dueDate: { lte: addDays(today, DUE_SOON_DAYS) } }, select: { id: true, title: true, dueDate: true, isCritical: true, assigneeId: true } } } },
    },
  });

  let created = 0;
  for (const c of cases) {
    const link = caseLink(c.type, c.id);
    const who = c.employee.fullName;
    const items: NewNotification[] = [];
    const watchers = [...new Set([c.createdById, c.employee.manager?.user?.id].filter((x): x is string => !!x))];

    for (const t of c.workflow?.tasks ?? []) {
      const days = daysBetween(today, t.dueDate);
      if (days < 0) {
        const body = `“${t.title}” for ${who} was due ${-days} day${days === -1 ? '' : 's'} ago.`;
        if (t.assigneeId) items.push({ userId: t.assigneeId, type: 'TASK_OVERDUE', title: t.isCritical ? 'Critical task overdue' : 'Task overdue', body, link, dedupeKey: `overdue:${t.id}:${t.assigneeId}` });
        // People watching the case hear about critical slips only.
        if (t.isCritical) for (const w of watchers) if (w !== t.assigneeId) items.push({ userId: w, type: 'TASK_OVERDUE', title: 'Critical task overdue', body, link, dedupeKey: `overdue:${t.id}:${w}` });
      } else if (t.assigneeId) {
        items.push({ userId: t.assigneeId, type: 'TASK_DUE_SOON', title: 'Task due soon', body: `“${t.title}” for ${who} is due ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`}.`, link, dedupeKey: `due:${t.id}:${t.assigneeId}` });
      }
    }

    const toTarget = daysBetween(today, c.targetDate);
    if (c.type === 'ONBOARDING' && toTarget >= 0 && toTarget <= JOINING_SOON_DAYS) {
      for (const w of watchers) items.push({ userId: w, type: 'EMPLOYEE_JOINING_SOON', title: `${who} joins ${toTarget === 0 ? 'today' : toTarget === 1 ? 'tomorrow' : `in ${toTarget} days`}`, body: `Check that the ${TYPE_LABEL[c.type]} is on track.`, link, dedupeKey: `joining:${c.id}:${w}` });
    }
    if (c.type === 'OFFBOARDING' && toTarget >= 0 && toTarget <= DEPARTURE_DAYS) {
      for (const w of watchers) items.push({ userId: w, type: 'DEPARTURE_APPROACHING', title: `${who} leaves ${toTarget === 0 ? 'today' : toTarget === 1 ? 'tomorrow' : `in ${toTarget} days`}`, body: 'Check handover, access review and asset return.', link, dedupeKey: `departure:${c.id}:${w}` });
    }

    if (items.length) {
      const before = await db.notification.count({ where: { organizationId: c.organizationId } });
      await notify(c.organizationId, items);
      created += (await db.notification.count({ where: { organizationId: c.organizationId } })) - before;
    }
  }
  return created;
}

export function startReminderSweep() {
  const run = () => void runReminderSweep().catch((err) => console.error('[reminders] sweep failed:', err instanceof Error ? err.message : err));
  run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref(); // never keeps the process alive on shutdown
}
