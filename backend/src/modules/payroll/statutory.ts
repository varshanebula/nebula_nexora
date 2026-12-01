import type { StatutoryRule } from '@prisma/client';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { AppError, conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { localDate } from '../../shared/tz.js';
import { notify } from '../notifications/service.js';
import { isoDate } from '../time/calc.js';
import { loadPolicy } from '../time/policy.js';
import { STATES, stateCode, stateRulesInput, type StateRules } from './calc.js';

/**
 * Rules that depend on where someone works: professional tax and the labour welfare fund.
 *
 * - A work location belongs to a state. Payroll uses the rules of that state, unless the
 *   person's salary record names another (someone working remotely).
 * - A state's rules are versioned by the month they start. Payroll proposes a version and
 *   someone else approves it; an approved version is never edited.
 * - "Confirmed" records the last time a person vouched that the figures are current. A run
 *   says so when it uses rules nobody has confirmed in its financial year.
 */

const fieldError = (field: string, message: string) => new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { [field]: message } });
const monthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.');
const log = (user: AuthUser, action: string, entityId: string, summary: string, metadata?: object) => audit(user, { action: `payroll.${action}`, entityType: 'StatutoryRule', entityId, summary, metadata });

/** The financial year (April to March) a payroll month falls in. */
export function financialYear(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const startYear = m >= 4 ? y : y - 1;
  return { start: new Date(Date.UTC(startYear, 3, 1)), label: `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}` };
}
const isConfirmed = (r: { confirmedAt: Date | null }, month: string) => !!r.confirmedAt && r.confirmedAt >= financialYear(month).start;

export interface RuleInForce { id: string; state: string; effectiveFrom: string; data: StateRules; confirmed: boolean }

/** The approved rules each state has in a given month. */
export async function rulesFor(organizationId: string, month: string): Promise<Map<string, RuleInForce>> {
  const rows = await db.statutoryRule.findMany({ where: { organizationId, status: 'APPROVED', effectiveFrom: { lte: month } }, orderBy: [{ effectiveFrom: 'asc' }, { decidedAt: 'asc' }] });
  const out = new Map<string, RuleInForce>();
  for (const r of rows) {
    const parsed = stateRulesInput.safeParse(r.data);
    if (parsed.success) out.set(r.state, { id: r.id, state: r.state, effectiveFrom: r.effectiveFrom, data: parsed.data, confirmed: isConfirmed(r, month) }); // later rows replace earlier ones
  }
  return out;
}

/** Location name → state code (or null when the location has no state). Unlisted locations are absent. */
export async function locationStates(organizationId: string): Promise<Map<string, string | null>> {
  const rows = await db.workLocation.findMany({ where: { organizationId }, select: { name: true, state: true } });
  return new Map(rows.map((r) => [r.name, r.state]));
}

async function lastLockedMonth(organizationId: string) {
  return (await db.payrollRun.findFirst({ where: { organizationId, status: { in: ['APPROVED', 'PAID'] } }, orderBy: { month: 'desc' }, select: { month: true } }))?.month ?? null;
}

// ── Reading ──

export async function listStates(user: AuthUser) {
  const org = user.organizationId;
  const today = localDate((await loadPolicy(org)).timezone);
  const month = isoDate(today).slice(0, 7);
  const [rules, locations, headcounts] = await Promise.all([
    db.statutoryRule.findMany({ where: { organizationId: org }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] }),
    db.workLocation.findMany({ where: { organizationId: org }, orderBy: { name: 'asc' } }),
    db.employee.groupBy({ by: ['location'], where: { organizationId: org, status: { not: 'DEPARTED' } }, _count: true }),
  ]);
  const people = await db.user.findMany({ where: { id: { in: [...new Set(rules.flatMap((r) => [r.proposedById, r.decidedById, r.confirmedById]).filter((x): x is string => !!x))] } }, select: { id: true, name: true } });
  const name = (id: string | null) => people.find((p) => p.id === id)?.name ?? null;
  const propose = can(user.systemRole, 'payroll:prepare');
  const approve = can(user.systemRole, 'payroll:approve');
  const view = (r: StatutoryRule) => ({
    id: r.id, state: r.state, effectiveFrom: r.effectiveFrom, data: stateRulesInput.parse(r.data), source: r.source, status: r.status, isDemo: r.isDemo,
    proposedBy: name(r.proposedById), decidedBy: name(r.decidedById), decidedAt: r.decidedAt, decisionNote: r.decisionNote,
    confirmedBy: name(r.confirmedById), confirmedAt: r.confirmedAt, confirmationNote: r.confirmationNote, confirmed: isConfirmed(r, month),
    can: {
      decide: approve && r.status === 'PROPOSED' && r.proposedById !== user.id,
      proposedByYou: r.status === 'PROPOSED' && r.proposedById === user.id,
      withdraw: propose && r.status === 'PROPOSED',
      confirm: approve && r.status === 'APPROVED',
    },
  });
  const count = new Map(headcounts.map((h) => [h.location, h._count]));
  const known = new Set(locations.map((l) => l.name));
  const codes = [...new Set([...rules.map((r) => r.state), ...locations.map((l) => l.state).filter((s): s is string => !!s)])].sort((a, b) => (STATES[a] ?? a).localeCompare(STATES[b] ?? b));
  return {
    currentMonth: month, financialYear: financialYear(month).label, canPropose: propose, canApprove: approve,
    allStates: Object.entries(STATES).map(([code, label]) => ({ code, name: label })),
    locations: [
      ...locations.map((l) => ({ name: l.name, state: l.state, stateName: l.state ? (STATES[l.state] ?? l.state) : null, listed: true, people: count.get(l.name) ?? 0 })),
      // Places people are recorded at that nobody has assigned to a state yet.
      ...headcounts.filter((h) => !known.has(h.location)).map((h) => ({ name: h.location, state: null, stateName: null, listed: false, people: h._count })),
    ],
    states: codes.map((code) => {
      const mine = rules.filter((r) => r.state === code);
      const approved = mine.filter((r) => r.status === 'APPROVED');
      const inForce = approved.find((r) => r.effectiveFrom <= month) ?? null;
      return {
        code, name: STATES[code] ?? code,
        people: locations.filter((l) => l.state === code).reduce((n, l) => n + (count.get(l.name) ?? 0), 0),
        inForce: inForce ? view(inForce) : null,
        upcoming: approved.filter((r) => r.effectiveFrom > month).map(view),
        pending: mine.filter((r) => r.status === 'PROPOSED').map(view),
        history: mine.filter((r) => r !== inForce && (r.status !== 'PROPOSED') && !(r.status === 'APPROVED' && r.effectiveFrom > month)).slice(0, 8).map(view),
      };
    }),
  };
}

// ── Locations ──

export const locationInput = z.object({ name: z.string().trim().min(2, 'Name the location.').max(60), state: stateCode.nullable() });

/** Which state a location belongs to. Changes which rules apply to everyone there from the next calculation. */
export async function saveLocation(user: AuthUser, input: z.infer<typeof locationInput>) {
  const row = await db.workLocation.upsert({ where: { organizationId_name: { organizationId: user.organizationId, name: input.name } }, update: { state: input.state }, create: { organizationId: user.organizationId, name: input.name, state: input.state } });
  await audit(user, { action: 'payroll.location_saved', entityType: 'WorkLocation', entityId: row.id, summary: `Set ${input.name} to ${input.state ? STATES[input.state] : 'no state (outside India or remote)'} for payroll` });
  return listStates(user);
}

// ── Proposing and deciding rules ──

export const ruleInput = z.object({ state: stateCode, effectiveFrom: monthString, data: stateRulesInput, source: z.string().trim().min(10, 'Say where these figures come from: the notification, circular or adviser.').max(300) });

export async function proposeRule(user: AuthUser, input: z.infer<typeof ruleInput>) {
  const locked = await lastLockedMonth(user.organizationId);
  if (locked && input.effectiveFrom <= locked) throw fieldError('effectiveFrom', 'Payroll for that month is already approved. Rules can only change from a later month.');
  if (await db.statutoryRule.count({ where: { organizationId: user.organizationId, state: input.state, status: 'PROPOSED' } })) throw conflict(`A change for ${STATES[input.state]} is already waiting for approval. Withdraw it first.`);
  const row = await db.statutoryRule.create({ data: { organizationId: user.organizationId, state: input.state, effectiveFrom: input.effectiveFrom, data: input.data, source: input.source, proposedById: user.id } });
  await log(user, 'state_rule_proposed', row.id, `Proposed payroll rules for ${STATES[input.state]} from ${input.effectiveFrom}`, { state: input.state });
  const approvers = await db.user.findMany({ where: { organizationId: user.organizationId, isActive: true, systemRole: 'ADMIN', id: { not: user.id } }, select: { id: true } });
  await notify(user.organizationId, approvers.map((a) => ({ userId: a.id, type: 'PAYROLL_APPROVAL' as const, title: `Payroll rules for ${STATES[input.state]} need approval`, body: `Proposed by ${user.name}, from ${input.effectiveFrom}.`, link: '/payroll?tab=states' })));
  return listStates(user);
}

async function ruleOf(user: AuthUser, id: string) {
  const row = await db.statutoryRule.findFirst({ where: { id, organizationId: user.organizationId } });
  if (!row) throw notFound('Rule');
  return row;
}

export const ruleDecision = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(300).optional() });

export async function decideRule(user: AuthUser, id: string, input: z.infer<typeof ruleDecision>) {
  const row = await ruleOf(user, id);
  if (row.status !== 'PROPOSED') throw conflict('This change has already been decided.');
  if (row.proposedById === user.id) throw forbidden('You proposed this change, so someone else must approve it.');
  if (input.decision === 'REJECT' && (input.note?.length ?? 0) < 5) throw fieldError('note', 'Say what is wrong with it.');
  if (input.decision === 'APPROVE') {
    const locked = await lastLockedMonth(user.organizationId);
    if (locked && row.effectiveFrom <= locked) throw conflict('Payroll for the month these rules start in has been approved since they were proposed. Reject this and propose a later month.');
  }
  const now = new Date();
  const approved = input.decision === 'APPROVE';
  const done = await db.statutoryRule.updateMany({
    where: { id, status: 'PROPOSED' },
    // Approving is vouching for the figures, so it counts as confirming them.
    data: { status: approved ? 'APPROVED' : 'REJECTED', decidedById: user.id, decidedAt: now, decisionNote: input.note || null, ...(approved ? { confirmedById: user.id, confirmedAt: now, confirmationNote: input.note || null } : {}) },
  });
  if (!done.count) throw conflict('This change was decided by someone else. Reload and try again.');
  await log(user, approved ? 'state_rule_approved' : 'state_rule_rejected', id, `${approved ? 'Approved' : 'Rejected'} payroll rules for ${STATES[row.state]} from ${row.effectiveFrom}`, { state: row.state });
  if (row.proposedById) await notify(user.organizationId, [{ userId: row.proposedById, type: 'PAYROLL_APPROVAL', title: `Payroll rules for ${STATES[row.state]} were ${approved ? 'approved' : 'rejected'}`, body: input.note ? `${user.name}: ${input.note}` : `By ${user.name}.`, link: '/payroll?tab=states' }]);
  return listStates(user);
}

export async function withdrawRule(user: AuthUser, id: string) {
  const row = await ruleOf(user, id);
  const done = await db.statutoryRule.updateMany({ where: { id, status: 'PROPOSED' }, data: { status: 'WITHDRAWN' } });
  if (!done.count) throw conflict('This change has already been decided.');
  await log(user, 'state_rule_withdrawn', id, `Withdrew the proposed payroll rules for ${STATES[row.state]}`, { state: row.state });
  return listStates(user);
}

/** Records that someone has checked the figures and they still hold, without changing them. */
export async function confirmRule(user: AuthUser, id: string, note: string) {
  const row = await ruleOf(user, id);
  const done = await db.statutoryRule.updateMany({ where: { id, status: 'APPROVED' }, data: { confirmedById: user.id, confirmedAt: new Date(), confirmationNote: note } });
  if (!done.count) throw conflict('Only approved rules can be confirmed.');
  await log(user, 'state_rule_confirmed', id, `Confirmed the payroll rules for ${STATES[row.state]} are current`, { state: row.state });
  return listStates(user);
}
