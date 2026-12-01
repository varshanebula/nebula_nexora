import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.js';
import type { AuthUser } from '../../shared/auth.js';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { SECURITY_KEY, forgetSecurity, loadSecurity, newToken, securityInput, sha256 } from '../../shared/security.js';
import { MODULES, MODULES_KEY, REQUIRES, forgetModules, loadModules, modulesInput, type ModuleKey } from '../../shared/modules.js';
import { storage } from '../../shared/storage.js';
import { purgeDetails } from '../details/service.js';
import { notify } from '../notifications/service.js';

/**
 * Organisation settings. Administrators only (`settings:manage`).
 *
 * Covers the organisation's name, email copies of notifications, the security
 * policy, the joiner portal's content, user accounts and roles, and data
 * retention. Retention deletes data for good, so it never runs by itself:
 * an administrator previews exactly what would go and confirms.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const setting = (organizationId: string, key: string, value: object) => db.organizationSetting.upsert({ where: { organizationId_key: { organizationId, key } }, update: { value }, create: { organizationId, key, value } });
const getSetting = async (organizationId: string, key: string) => (await db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key } } }))?.value ?? null;
const ADMIN_RESET_HOURS = 24;

const line = (max: number) => z.string().trim().min(1).max(max);
const portalInput = z.object({
  intro: z.string().trim().max(1000).default(''),
  welcomeGuide: z.array(line(300)).max(10).default([]),
  policies: z.array(z.object({ title: line(80), summary: line(400) })).max(20).default([]),
  faqs: z.array(z.object({ question: line(200), answer: line(600) })).max(20).default([]),
});

// ── Retention ──

const RETENTION_KEY = 'retention.policy';
const retentionInput = z.object({
  /** Read notifications older than this many days. */
  readNotificationsDays: z.number().int().min(30).max(3650),
  /** Assistant conversations not touched for this many days. */
  assistantConversationDays: z.number().int().min(30).max(3650),
  /** Resolved and closed helpdesk tickets older than this many months. */
  closedTicketMonths: z.number().int().min(6).max(240),
  /** Identity, bank, address and phone details (and their proof documents) this many months after someone's last working day. */
  departedDetailsMonths: z.number().int().min(1).max(240),
  /** Audit trail entries older than this many months. At least a year is always kept. */
  auditTrailMonths: z.number().int().min(12).max(240),
});
type Retention = z.infer<typeof retentionInput>;
const DEFAULT_RETENTION: Retention = { readNotificationsDays: 180, assistantConversationDays: 365, closedTicketMonths: 36, departedDetailsMonths: 24, auditTrailMonths: 84 };
async function loadRetention(organizationId: string): Promise<Retention> {
  const parsed = retentionInput.safeParse(await getSetting(organizationId, RETENTION_KEY));
  return parsed.success ? parsed.data : DEFAULT_RETENTION;
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const monthsAgo = (n: number) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() - n); return d; };

/** Exactly what a retention run would remove right now. The run uses the same conditions. */
function retentionScope(organizationId: string, r: Retention) {
  return {
    notifications: { organizationId, readAt: { lt: daysAgo(r.readNotificationsDays) } },
    conversations: { organizationId, updatedAt: { lt: daysAgo(r.assistantConversationDays) } },
    tickets: { organizationId, status: { in: ['RESOLVED', 'CLOSED'] as ('RESOLVED' | 'CLOSED')[] }, updatedAt: { lt: monthsAgo(r.closedTicketMonths) } },
    leavers: { organizationId, status: 'DEPARTED' as const, lastWorkingDay: { lt: monthsAgo(r.departedDetailsMonths) }, details: { some: {} } },
    audit: { organizationId, createdAt: { lt: monthsAgo(r.auditTrailMonths) } },
  };
}
async function retentionPreview(organizationId: string) {
  const policy = await loadRetention(organizationId);
  const scope = retentionScope(organizationId, policy);
  const [notifications, conversations, tickets, leavers, auditEntries, lastRun] = await Promise.all([
    db.notification.count({ where: scope.notifications }),
    db.aIConversation.count({ where: scope.conversations }),
    db.ticket.count({ where: scope.tickets }),
    db.employee.findMany({ where: scope.leavers, select: { fullName: true, lastWorkingDay: true }, orderBy: { lastWorkingDay: 'asc' }, take: 50 }),
    db.activityLog.count({ where: scope.audit }),
    db.activityLog.findFirst({ where: { organizationId, action: 'settings.retention_run' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, summary: true } }),
  ]);
  return { policy, preview: { notifications, conversations, tickets, leavers: leavers.map((l) => ({ name: l.fullName, lastWorkingDay: l.lastWorkingDay })), auditEntries }, lastRun };
}

async function runRetention(user: AuthUser) {
  const policy = await loadRetention(user.organizationId);
  const scope = retentionScope(user.organizationId, policy);
  const keys: string[] = [];
  const counts = await db.$transaction(async (tx) => {
    const leavers = await tx.employee.findMany({ where: scope.leavers, select: { id: true } });
    for (const l of leavers) keys.push(...(await purgeDetails(tx, l.id)));
    const [notifications, conversations, tickets, auditEntries] = await Promise.all([
      tx.notification.deleteMany({ where: scope.notifications }),
      tx.aIConversation.deleteMany({ where: scope.conversations }),
      tx.ticket.deleteMany({ where: scope.tickets }),
      tx.activityLog.deleteMany({ where: scope.audit }),
    ]);
    const result = { notifications: notifications.count, conversations: conversations.count, tickets: tickets.count, leavers: leavers.length, auditEntries: auditEntries.count };
    // The record of the run is written after the old entries are removed, so it always survives.
    await audit(user, { action: 'settings.retention_run', entityType: 'OrganizationSetting', entityId: RETENTION_KEY, summary: `Retention run: removed ${result.notifications} notifications, ${result.conversations} assistant conversations, ${result.tickets} tickets, personal details of ${result.leavers} former employees and ${result.auditEntries} audit entries`, metadata: result }, tx);
    return result;
  }, { timeout: 60_000 });
  // Files go only after the database has let go of them. A file that cannot be removed is reported, not ignored.
  let filesFailed = 0;
  for (const key of keys) await storage.remove(key).catch(() => { filesFailed++; });
  // Housekeeping that carries no information: things that have already stopped working.
  await Promise.all([
    db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
    db.loginChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
    db.passwordReset.deleteMany({ where: { expiresAt: { lt: daysAgo(30) } } }),
  ]);
  return { ...counts, files: keys.length - filesFailed, filesFailed };
}

// ── Users ──

const ROLES = ['ADMIN', 'HR', 'MANAGER', 'IT', 'SECURITY', 'EMPLOYEE', 'PAYROLL'] as const;
async function otherUser(user: AuthUser, id: string) {
  const target = await db.user.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!target) throw notFound('User');
  if (target.id === user.id) throw forbidden('You cannot change your own access. Ask another administrator.');
  return target;
}

export async function settingsRoutes(app: FastifyInstance) {
  const manage = { preHandler: requirePermission('settings:manage') };
  const idParam = z.object({ id: z.string() });

  app.get('/settings/organisation', manage, async (req) => {
    const org = req.user.organizationId;
    const [organisation, email, security, portal] = await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: org }, select: { name: true, isDemo: true } }),
      getSetting(org, 'notifications.email'),
      loadSecurity(org),
      getSetting(org, 'portal.content'),
    ]);
    return { name: organisation.name, isDemo: organisation.isDemo, emailNotifications: !!(email as { enabled?: boolean } | null)?.enabled, // "log" only writes a line to the server log; nothing reaches anyone's inbox.
      emailAvailable: !['none', 'log'].includes(config.EMAIL_PROVIDER), security, portal: portalInput.parse(portal ?? {}) };
  });

  app.put('/settings/organisation', manage, async (req) => {
    const { name } = z.object({ name: z.string().trim().min(2, 'Enter the organisation name.').max(120) }).parse(req.body);
    await db.organization.update({ where: { id: req.user.organizationId }, data: { name } });
    await audit(req.user, { action: 'settings.organisation_updated', entityType: 'Organization', entityId: req.user.organizationId, summary: `Renamed the organisation to ${name}` });
    return { name };
  });

  // ── Modules ──
  app.get('/settings/modules', manage, async (req) => ({
    modules: await loadModules(req.user.organizationId),
    catalogue: (Object.keys(MODULES) as ModuleKey[]).map((key) => ({ key, label: MODULES[key].label, requires: REQUIRES[key] ?? null })),
  }));
  app.put('/settings/modules', manage, async (req) => {
    const value = modulesInput.parse(req.body);
    const before = await loadModules(req.user.organizationId);
    await setting(req.user.organizationId, MODULES_KEY, value);
    forgetModules(req.user.organizationId);
    const changed = (Object.keys(MODULES) as ModuleKey[]).filter((k) => before[k] !== value[k]);
    if (changed.length) await audit(req.user, { action: 'settings.modules_updated', entityType: 'OrganizationSetting', entityId: MODULES_KEY, summary: `Switched ${changed.map((k) => `${MODULES[k].label} ${value[k] ? 'on' : 'off'}`).join(', ')}` });
    return { modules: await loadModules(req.user.organizationId) };
  });

  app.put('/settings/notifications', manage, async (req) => {
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    await setting(req.user.organizationId, 'notifications.email', { enabled });
    await audit(req.user, { action: 'settings.notifications_updated', entityType: 'OrganizationSetting', entityId: 'notifications.email', summary: `Turned email copies of notifications ${enabled ? 'on' : 'off'}` });
    return { enabled };
  });

  app.put('/settings/security', manage, async (req) => {
    const value = securityInput.parse(req.body);
    // Requiring it for administrators while not having it yourself would lock you out of this very page.
    if (value.requireTwoFactorFor.includes(req.user.systemRole)) {
      const self = await db.user.findUniqueOrThrow({ where: { id: req.user.id }, select: { twoFactorEnabledAt: true } });
      if (!self.twoFactorEnabledAt) throw fieldError('requireTwoFactorFor', 'Turn on two-step sign-in for your own account first, then require it for your role.');
    }
    await setting(req.user.organizationId, SECURITY_KEY, value);
    forgetSecurity(req.user.organizationId);
    await audit(req.user, { action: 'settings.security_updated', entityType: 'OrganizationSetting', entityId: SECURITY_KEY, summary: `Changed the security policy: two-step sign-in required for ${value.requireTwoFactorFor.length ? value.requireTwoFactorFor.join(', ') : 'nobody'}` });
    return loadSecurity(req.user.organizationId);
  });

  app.put('/settings/portal', manage, async (req) => {
    const value = portalInput.parse(req.body);
    await setting(req.user.organizationId, 'portal.content', value);
    await audit(req.user, { action: 'settings.portal_updated', entityType: 'OrganizationSetting', entityId: 'portal.content', summary: 'Updated the joiner portal content' });
    return value;
  });

  // ── Users and roles ──

  app.get('/settings/users', manage, async (req) => {
    const rows = await db.user.findMany({ where: { organizationId: req.user.organizationId }, orderBy: { name: 'asc' }, select: { id: true, name: true, email: true, systemRole: true, isActive: true, lastLoginAt: true, twoFactorEnabledAt: true, employeeId: true, employee: { select: { jobTitle: true, status: true } } } });
    // People who lead others, from the records: used to point out a login role that no longer fits. Nothing changes by itself.
    const leads = await db.employee.groupBy({ by: ['managerId'], where: { organizationId: req.user.organizationId, status: { not: 'DEPARTED' }, managerId: { not: null } }, _count: true });
    const reports = (employeeId: string | null) => leads.find((l) => l.managerId === employeeId)?._count ?? 0;
    return rows.map((u) => ({
      directReports: reports(u.employeeId),
      suggestion: !u.isActive || u.employee?.status === 'DEPARTED' ? null : u.systemRole === 'EMPLOYEE' && reports(u.employeeId) > 0 ? ('MANAGER' as const) : u.systemRole === 'MANAGER' && reports(u.employeeId) === 0 ? ('EMPLOYEE' as const) : null, id: u.id, name: u.name, email: u.email, systemRole: u.systemRole, isActive: u.isActive, lastLoginAt: u.lastLoginAt, twoFactor: !!u.twoFactorEnabledAt, jobTitle: u.employee?.jobTitle ?? null, hasLeft: u.employee?.status === 'DEPARTED', isSelf: u.id === req.user.id }));
  });

  app.patch('/settings/users/:id', manage, async (req) => {
    const target = await otherUser(req.user, idParam.parse(req.params).id);
    const input = z.object({ systemRole: z.enum(ROLES).optional(), isActive: z.boolean().optional() }).parse(req.body);
    const losesAdmin = target.systemRole === 'ADMIN' && target.isActive && ((input.systemRole && input.systemRole !== 'ADMIN') || input.isActive === false);
    if (losesAdmin && (await db.user.count({ where: { organizationId: req.user.organizationId, systemRole: 'ADMIN', isActive: true } })) <= 1) throw conflict('This is the only active administrator. Make someone else an administrator first.');
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: target.id }, data: { systemRole: input.systemRole, isActive: input.isActive } });
      // A change of role or a deactivation takes effect now, not when their session happens to expire.
      if (input.isActive === false || (input.systemRole && input.systemRole !== target.systemRole)) await tx.session.deleteMany({ where: { userId: target.id } });
      if (input.systemRole && input.systemRole !== target.systemRole) await audit(req.user, { action: 'settings.role_changed', entityType: 'User', entityId: target.id, summary: `Changed ${target.name}'s role from ${target.systemRole} to ${input.systemRole}` }, tx);
      if (input.isActive !== undefined && input.isActive !== target.isActive) await audit(req.user, { action: input.isActive ? 'settings.user_reactivated' : 'settings.user_deactivated', entityType: 'User', entityId: target.id, summary: `${input.isActive ? 'Reactivated' : 'Deactivated'} ${target.name}'s login` }, tx);
    });
    return { ok: true };
  });

  /** A one-time link the administrator passes on by a channel they trust. It is shown once and never stored. */
  app.post('/settings/users/:id/reset-link', manage, async (req) => {
    const target = await otherUser(req.user, idParam.parse(req.params).id);
    if (!target.isActive) throw conflict('This login is deactivated. Reactivate it first.');
    const token = newToken();
    await db.passwordReset.deleteMany({ where: { userId: target.id, usedAt: null } });
    await db.passwordReset.create({ data: { userId: target.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ADMIN_RESET_HOURS * 3_600_000), createdById: req.user.id } });
    await audit(req.user, { action: 'settings.reset_link_created', entityType: 'User', entityId: target.id, summary: `Created a password reset link for ${target.name}` });
    await notify(req.user.organizationId, [{ userId: target.id, type: 'SECURITY_ALERT', title: 'A password reset link was created for you', body: `By ${req.user.name}. If you did not ask for it, tell them.`, link: '/settings?tab=security' }]);
    return { link: `${config.appOrigins[0]}/reset/${token}`, expiresInHours: ADMIN_RESET_HOURS };
  });

  /** For someone who has lost their phone and their recovery codes. They sign in with their password and set it up again. */
  app.post('/settings/users/:id/reset-2fa', manage, async (req) => {
    const target = await otherUser(req.user, idParam.parse(req.params).id);
    if (!target.twoFactorEnabledAt) throw conflict('Two-step sign-in is not on for this person.');
    await db.$transaction([
      db.user.update({ where: { id: target.id }, data: { twoFactorEnabledAt: null, twoFactorSecret: null, twoFactorLastStep: null, recoveryCodes: [] } }),
      db.session.deleteMany({ where: { userId: target.id } }),
      db.loginChallenge.deleteMany({ where: { userId: target.id } }),
    ]);
    await audit(req.user, { action: 'settings.2fa_reset', entityType: 'User', entityId: target.id, summary: `Turned off two-step sign-in for ${target.name} so they can set it up again` });
    await notify(req.user.organizationId, [{ userId: target.id, type: 'SECURITY_ALERT', title: 'Two-step sign-in was reset on your account', body: `By ${req.user.name}. Set it up again from Settings.`, link: '/settings?tab=security' }]);
    return { ok: true };
  });

  // ── Retention ──

  app.get('/settings/retention', manage, (req) => retentionPreview(req.user.organizationId));
  app.put('/settings/retention', manage, async (req) => {
    const value = retentionInput.parse(req.body);
    await setting(req.user.organizationId, RETENTION_KEY, value);
    await audit(req.user, { action: 'settings.retention_updated', entityType: 'OrganizationSetting', entityId: RETENTION_KEY, summary: 'Changed the data retention periods' });
    return retentionPreview(req.user.organizationId);
  });
  app.post('/settings/retention/run', manage, async (req) => {
    // Typed out by a person: this cannot be undone.
    z.object({ confirm: z.literal('DELETE', 'Type DELETE to confirm.') }).parse(req.body);
    return runRetention(req.user);
  });
}
