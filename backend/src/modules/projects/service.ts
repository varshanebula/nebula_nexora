import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { localDate } from '../../shared/tz.js';
import { isoDate, parseDate } from '../time/calc.js';
import { loadPolicy } from '../time/policy.js';

/**
 * Projects and who is planned to work on them.
 *
 * An allocation is a plan (a share of someone's time over a period); the
 * timesheet records what actually happened. Managers run the projects they
 * lead; people operations and administrators can change any.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const dateString = z.iso.date('Enter a date.');
const optionalDate = z.preprocess((v) => v || null, dateString.nullable());
const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);

/** Organisation-wide project rights, as opposed to only the projects you lead. */
const orgWide = (user: AuthUser) => can(user.systemRole, 'timesheets:manage');
const canEdit = (user: AuthUser, p: { managerId: string | null }) => can(user.systemRole, 'projects:manage') && (orgWide(user) || (!!user.employeeId && p.managerId === user.employeeId));

/** Allocations in force on `date`. */
export const activeOn = (date: Date): Prisma.ProjectAllocationWhereInput => ({ startDate: { lte: date }, OR: [{ endDate: null }, { endDate: { gte: date } }], project: { status: 'ACTIVE' } });

/** Planned share of each employee's time today, summed across active projects. */
export async function allocationTotals(employeeIds: string[], date: Date): Promise<Map<string, number>> {
  if (!employeeIds.length) return new Map();
  const rows = await db.projectAllocation.groupBy({ by: ['employeeId'], where: { employeeId: { in: employeeIds }, ...activeOn(date) }, _sum: { percent: true } });
  return new Map(rows.map((r) => [r.employeeId, r._sum.percent ?? 0]));
}

/**
 * People who can be planned on a project. Staffing crosses reporting lines, so this is wider
 * than the employee directory, and returns only a name and job title.
 */
export async function plannablePeople(user: AuthUser, q: string) {
  const rows = await db.employee.findMany({
    where: { organizationId: user.organizationId, status: { not: 'DEPARTED' }, fullName: { contains: q, mode: 'insensitive' } },
    select: { id: true, fullName: true, jobTitle: true }, orderBy: { fullName: 'asc' }, take: 8,
  });
  return { items: rows };
}

export const listQuery = z.object({ status: z.enum(['ACTIVE', 'ON_HOLD', 'CLOSED']).optional(), q: z.string().trim().max(80).optional() });

export async function listProjects(user: AuthUser, q: z.infer<typeof listQuery>) {
  const manage = can(user.systemRole, 'projects:manage');
  const today = localDate((await loadPolicy(user.organizationId)).timezone);
  const where: Prisma.ProjectWhereInput = {
    organizationId: user.organizationId,
    ...(q.status ? { status: q.status } : {}),
    ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }, { client: { contains: q.q, mode: 'insensitive' } }] } : {}),
    // Without project rights you see what you work on, plus anything open to everyone.
    ...(manage ? {} : { AND: [{ OR: [{ openToAll: true }, { allocations: { some: { employeeId: user.employeeId ?? '-' } } }] }] }),
  };
  const rows = await db.project.findMany({
    where, orderBy: [{ status: 'asc' }, { name: 'asc' }], take: 200,
    include: { manager: { select: { id: true, fullName: true } }, allocations: { where: activeOn(today), select: { percent: true } } },
  });
  const logged = rows.length ? await db.timesheetEntry.groupBy({ by: ['projectId'], where: { projectId: { in: rows.map((r) => r.id) }, timesheet: { status: { in: ['SUBMITTED', 'APPROVED'] } } }, _sum: { minutes: true } }) : [];
  return {
    canCreate: manage,
    items: rows.map((p) => ({
      id: p.id, code: p.code, name: p.name, client: p.client, billable: p.billable, openToAll: p.openToAll, status: p.status, startDate: p.startDate, endDate: p.endDate, isDemo: p.isDemo,
      manager: p.manager ? { id: p.manager.id, name: p.manager.fullName } : null,
      people: p.allocations.length,
      // Full-time equivalents planned today.
      fte: Math.round(p.allocations.reduce((n, a) => n + a.percent, 0)) / 100,
      loggedMinutes: logged.find((l) => l.projectId === p.id)?._sum.minutes ?? 0,
      canEdit: canEdit(user, p),
    })),
  };
}

export async function getProject(user: AuthUser, id: string) {
  const p = await db.project.findFirst({
    where: { id, organizationId: user.organizationId },
    include: {
      manager: { select: { id: true, fullName: true } },
      allocations: { orderBy: [{ startDate: 'desc' }], include: { employee: { select: { id: true, fullName: true, jobTitle: true, status: true, lastWorkingDay: true, department: { select: { name: true } } } } } },
    },
  });
  const manage = can(user.systemRole, 'projects:manage');
  if (!p || (!manage && !p.openToAll && !p.allocations.some((a) => a.employeeId === user.employeeId))) throw notFound('Project');
  const today = localDate((await loadPolicy(user.organizationId)).timezone);
  const current = (a: { startDate: Date; endDate: Date | null }) => a.startDate <= today && (!a.endDate || a.endDate >= today);
  const [totals, byPerson, sums] = await Promise.all([
    allocationTotals(p.allocations.map((a) => a.employeeId), today),
    db.$queryRaw<{ employeeId: string; minutes: number }[]>`
      SELECT t."employeeId", SUM(e.minutes)::int AS minutes FROM "TimesheetEntry" e JOIN "Timesheet" t ON t.id = e."timesheetId"
      WHERE e."projectId" = ${id} AND t.status IN ('SUBMITTED', 'APPROVED') GROUP BY 1`,
    db.timesheetEntry.aggregate({ where: { projectId: id, timesheet: { status: { in: ['SUBMITTED', 'APPROVED'] } } }, _sum: { minutes: true } }),
  ]);
  const editable = canEdit(user, p);
  return {
    id: p.id, code: p.code, name: p.name, client: p.client, description: p.description, billable: p.billable, openToAll: p.openToAll, status: p.status, startDate: p.startDate, endDate: p.endDate, isDemo: p.isDemo,
    manager: p.manager ? { id: p.manager.id, name: p.manager.fullName } : null,
    canEdit: editable,
    loggedMinutes: sums._sum.minutes ?? 0,
    // Colleagues' allocations are planning detail: shown to whoever runs projects, not to every member.
    allocations: p.allocations.filter((a) => manage || a.employeeId === user.employeeId).map((a) => ({
      id: a.id, percent: a.percent, role: a.role, startDate: a.startDate, endDate: a.endDate, current: current(a),
      employee: { id: a.employee.id, name: a.employee.fullName, jobTitle: a.employee.jobTitle, department: a.employee.department?.name ?? null },
      // Across all their active projects today. Over 100 means they are planned for more than their time.
      totalPercent: manage ? (totals.get(a.employeeId) ?? 0) : null,
      // Someone on notice still allocated past their last day is a staffing gap waiting to happen.
      leavingOn: manage && a.employee.status === 'ON_NOTICE' && a.employee.lastWorkingDay && (!a.endDate || a.endDate > a.employee.lastWorkingDay) ? a.employee.lastWorkingDay : null,
      loggedMinutes: byPerson.find((b) => b.employeeId === a.employeeId)?.minutes ?? 0,
    })),
  };
}

export const projectInput = z.object({
  name: z.string().trim().min(2, 'Enter a name.').max(80),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, '2 to 12 letters, digits or hyphens.'),
  client: optionalText(80),
  description: optionalText(500),
  billable: z.boolean(),
  openToAll: z.boolean().default(false),
  status: z.enum(['ACTIVE', 'ON_HOLD', 'CLOSED']).default('ACTIVE'),
  startDate: dateString,
  endDate: optionalDate,
  managerId: z.string().nullish().transform((v) => v || null),
});

export async function saveProject(user: AuthUser, id: string | null, input: z.infer<typeof projectInput>) {
  const existing = id ? await db.project.findFirst({ where: { id, organizationId: user.organizationId } }) : null;
  if (id && !existing) throw notFound('Project');
  if (existing && !canEdit(user, existing)) throw forbidden('Only the project manager or People Operations can change this project.');
  const startDate = parseDate(input.startDate);
  const endDate = input.endDate ? parseDate(input.endDate) : null;
  if (endDate && endDate < startDate) throw fieldError('endDate', 'The end date cannot be before the start date.');
  // A manager's own projects stay theirs unless someone with wider rights reassigns them.
  const managerId = orgWide(user) ? input.managerId : (existing?.managerId ?? user.employeeId);
  if (managerId && !(await db.employee.findFirst({ where: { id: managerId, organizationId: user.organizationId }, select: { id: true } }))) throw fieldError('managerId', 'Choose a project manager.');
  if (await db.project.findFirst({ where: { organizationId: user.organizationId, code: input.code, ...(id ? { NOT: { id } } : {}) }, select: { id: true } })) throw fieldError('code', 'Another project already uses this code.');
  if (existing && endDate) {
    const late = await db.projectAllocation.count({ where: { projectId: existing.id, OR: [{ endDate: null }, { endDate: { gt: endDate } }] } });
    if (late) throw fieldError('endDate', `${late} allocation${late === 1 ? ' runs' : 's run'} past this date. End ${late === 1 ? 'it' : 'them'} first.`);
  }
  const data = { name: input.name, code: input.code, client: input.client, description: input.description, billable: input.billable, openToAll: input.openToAll, status: input.status, startDate, endDate, managerId };
  const row = existing ? await db.project.update({ where: { id: existing.id }, data }) : await db.project.create({ data: { ...data, organizationId: user.organizationId } });
  await audit(user, { action: existing ? 'project.updated' : 'project.created', entityType: 'Project', entityId: row.id, summary: `${existing ? 'Updated' : 'Created'} project ${row.name}` });
  return getProject(user, row.id);
}

export const allocationInput = z.object({
  employeeId: z.string().min(1, 'Choose a person.'),
  percent: z.number().int().min(5, 'At least 5%.').max(100, 'At most 100%.').multipleOf(5, 'Use steps of 5%.'),
  role: optionalText(60),
  startDate: dateString,
  endDate: optionalDate,
});

async function editableProject(user: AuthUser, projectId: string) {
  const p = await db.project.findFirst({ where: { id: projectId, organizationId: user.organizationId } });
  if (!p) throw notFound('Project');
  if (!canEdit(user, p)) throw forbidden('Only the project manager or People Operations can plan this project.');
  return p;
}

export async function saveAllocation(user: AuthUser, projectId: string, allocationId: string | null, input: z.infer<typeof allocationInput>) {
  const project = await editableProject(user, projectId);
  const startDate = parseDate(input.startDate);
  const endDate = input.endDate ? parseDate(input.endDate) : null;
  if (endDate && endDate < startDate) throw fieldError('endDate', 'The end date cannot be before the start date.');
  if (startDate < project.startDate) throw fieldError('startDate', `The project starts on ${isoDate(project.startDate)}.`);
  if (project.endDate && (!endDate || endDate > project.endDate)) throw fieldError('endDate', `The project ends on ${isoDate(project.endDate)}.`);
  const employee = await db.employee.findFirst({ where: { id: input.employeeId, organizationId: user.organizationId }, select: { id: true, fullName: true, status: true, lastWorkingDay: true } });
  if (!employee || employee.status === 'DEPARTED') throw fieldError('employeeId', 'Choose a current employee.');
  if (employee.lastWorkingDay && startDate > employee.lastWorkingDay) throw fieldError('startDate', `${employee.fullName}'s last working day is ${isoDate(employee.lastWorkingDay)}.`);
  if (allocationId && !(await db.projectAllocation.findFirst({ where: { id: allocationId, projectId } }))) throw notFound('Allocation');
  const clash = await db.projectAllocation.findFirst({
    where: { projectId, employeeId: employee.id, ...(allocationId ? { NOT: { id: allocationId } } : {}), ...(endDate ? { startDate: { lte: endDate } } : {}), OR: [{ endDate: null }, { endDate: { gte: startDate } }] },
  });
  if (clash) throw fieldError('startDate', `${employee.fullName} is already on this project from ${isoDate(clash.startDate)}${clash.endDate ? ` to ${isoDate(clash.endDate)}` : ''}. Change that allocation instead.`);
  const data = { employeeId: employee.id, percent: input.percent, role: input.role, startDate, endDate };
  const row = allocationId ? await db.projectAllocation.update({ where: { id: allocationId }, data }) : await db.projectAllocation.create({ data: { ...data, projectId } });
  await audit(user, { action: allocationId ? 'allocation.updated' : 'allocation.created', entityType: 'ProjectAllocation', entityId: row.id, employeeId: employee.id, summary: `${allocationId ? 'Changed' : 'Planned'} ${employee.fullName} on ${project.name} at ${input.percent}%` });
  return getProject(user, projectId);
}

export async function removeAllocation(user: AuthUser, projectId: string, allocationId: string) {
  const project = await editableProject(user, projectId);
  const row = await db.projectAllocation.findFirst({ where: { id: allocationId, projectId }, include: { employee: { select: { fullName: true } } } });
  if (!row) throw notFound('Allocation');
  await db.projectAllocation.delete({ where: { id: allocationId } });
  await audit(user, { action: 'allocation.deleted', entityType: 'ProjectAllocation', entityId: allocationId, employeeId: row.employeeId, summary: `Removed ${row.employee.fullName} from ${project.name}` });
  return getProject(user, projectId);
}
