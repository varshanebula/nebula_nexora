import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db } from './db.js';
import { AppError } from './errors.js';

/**
 * Optional modules. An organisation switches on only what it uses.
 *
 * The core (people, onboarding, moves, offboarding, responsibilities, knowledge,
 * settings) is always on. Switching a module off hides it from the menu and makes
 * its API answer "not found" for everyone: nothing is deleted, and switching it
 * back on brings everything back as it was.
 */

export const MODULES_KEY = 'modules';
export const MODULES = {
  attendance: { label: 'Attendance', routes: ['/attendance'] },
  leave: { label: 'Leave', routes: ['/leave'] },
  projects: { label: 'Projects', routes: ['/projects'] },
  timesheets: { label: 'Timesheets', routes: ['/timesheets', '/utilisation'] },
  payroll: { label: 'Payroll and My pay', routes: ['/payroll'] },
  expenses: { label: 'Expenses', routes: ['/expenses'] },
  performance: { label: 'Performance', routes: ['/goals', '/reviews', '/review-cycles'] },
  helpdesk: { label: 'Helpdesk', routes: ['/helpdesk'] },
  analytics: { label: 'Analytics', routes: ['/analytics'] },
} as const;
export type ModuleKey = keyof typeof MODULES;
const KEYS = Object.keys(MODULES) as ModuleKey[];
/** A module that cannot work without another. */
export const REQUIRES: Partial<Record<ModuleKey, ModuleKey>> = { timesheets: 'projects', expenses: 'payroll' };

const shape = Object.fromEntries(KEYS.map((k) => [k, z.boolean().default(true)])) as Record<ModuleKey, z.ZodDefault<z.ZodBoolean>>;
export const modulesInput = z.object(shape).superRefine((m, ctx) => {
  for (const [needs, needed] of Object.entries(REQUIRES) as [ModuleKey, ModuleKey][]) {
    if (m[needs] && !m[needed]) ctx.addIssue({ code: 'custom', path: [needs], message: `${MODULES[needs].label} needs ${MODULES[needed].label}. Switch that on too, or switch this off.` });
  }
});
export type ModuleSettings = Record<ModuleKey, boolean>;
const ALL_ON = Object.fromEntries(KEYS.map((k) => [k, true])) as ModuleSettings;

// Checked on every request, so it is cached briefly. Saving clears the cache in this process.
const cache = new Map<string, { at: number; value: ModuleSettings }>();
export async function loadModules(organizationId: string): Promise<ModuleSettings> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const row = await db.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: MODULES_KEY } } });
  const parsed = modulesInput.safeParse(row?.value ?? {});
  const value = parsed.success ? (parsed.data as ModuleSettings) : ALL_ON;
  cache.set(organizationId, { at: Date.now(), value });
  return value;
}
export const forgetModules = (organizationId: string) => cache.delete(organizationId);

const owner = (url: string): ModuleKey | null => {
  const path = url.replace(/^\/api/, '').split('?')[0]!;
  return KEYS.find((k) => MODULES[k].routes.some((r) => path === r || path.startsWith(`${r}/`))) ?? null;
};

/** Runs after sign-in is checked: a request to a module that is switched off stops here. */
export async function moduleGate(req: FastifyRequest, _reply: FastifyReply) {
  const key = owner(req.url);
  if (!key || !req.user) return;
  if (!(await loadModules(req.user.organizationId))[key]) throw new AppError(404, 'MODULE_OFF', `${MODULES[key].label} is switched off for your organisation.`);
}
