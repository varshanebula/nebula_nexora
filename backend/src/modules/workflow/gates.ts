import type { Prisma, PrismaClient, TaskGate } from '@prisma/client';
import { requiredKinds } from '../details/service.js';

type Client = PrismaClient | Prisma.TransactionClient;

export interface GateResult {
  ok: boolean;
  /** What still has to happen, in plain words. Empty when ok. */
  message: string;
}

const OK: GateResult = { ok: true, message: '' };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Gates tie a task to real state. "Review access for revocation" cannot be
 * ticked off while entries are still undecided; the task is only as done as
 * the records say it is.
 */
export async function evaluateGate(client: Client, gate: TaskGate, c: { id: string; employeeId: string; organizationId: string }): Promise<GateResult> {
  switch (gate) {
    case 'NONE':
      return OK;

    case 'RESPONSIBILITY_PLAN': {
      const rows = await client.responsibility.findMany({ where: { transitionCaseId: c.id }, select: { transferPlan: true, _count: { select: { successors: true } }, teamDepartmentId: true } });
      const open = rows.filter((r) => r.transferPlan === 'UNDECIDED' || (r.transferPlan === 'TRANSFER' && r._count.successors < 1) || (r.transferPlan === 'SPLIT' && r._count.successors < 2) || (r.transferPlan === 'TEAM' && !r.teamDepartmentId)).length;
      return open ? { ok: false, message: `${plural(open, 'responsibility still needs', 'responsibilities still need')} a plan.` } : OK;
    }

    case 'HANDOVER_VALIDATION': {
      const [open, knowledge] = await Promise.all([
        client.responsibility.count({ where: { transitionCaseId: c.id, validationStatus: { not: 'VALIDATED' } } }),
        // Captured knowledge is part of the handover: the successor must have validated it too.
        client.knowledgeItem.count({ where: { transitionCaseId: c.id, status: { notIn: ['SUCCESSOR_VALIDATED', 'VERIFIED'] } } }),
      ]);
      if (open) return { ok: false, message: `${plural(open, 'responsibility has', 'responsibilities have')} not been validated by whoever takes over.` };
      return knowledge ? { ok: false, message: `${plural(knowledge, 'knowledge item has', 'knowledge items have')} not been validated by the successor.` } : OK;
    }

    case 'KNOWLEDGE_CAPTURED': {
      const approved = ['OWNER_APPROVED', 'SUCCESSOR_VALIDATED', 'VERIFIED'] as const;
      const [undocumented, drafts] = await Promise.all([
        // Anything flagged as "not written down" needs at least one approved document.
        client.responsibility.count({ where: { transitionCaseId: c.id, needsDocumentation: true, knowledgeItems: { none: { status: { in: [...approved] } } } } }),
        client.knowledgeItem.count({ where: { transitionCaseId: c.id, status: { in: ['CAPTURED', 'STRUCTURED'] } } }),
      ]);
      if (undocumented) return { ok: false, message: `${plural(undocumented, 'responsibility marked as undocumented still has', 'responsibilities marked as undocumented still have')} no approved knowledge.` };
      return drafts ? { ok: false, message: `${plural(drafts, 'knowledge item is', 'knowledge items are')} still a draft: review and approve ${drafts === 1 ? 'it' : 'them'}.` } : OK;
    }

    case 'ACCESS_REVIEW': {
      const open = await client.accessGrant.count({ where: { transitionCaseId: c.id, decision: null } });
      return open ? { ok: false, message: `${plural(open, 'access entry has', 'access entries have')} no decision yet.` } : OK;
    }

    case 'ACCESS_CHANGES': {
      const [undecided, unconfirmed] = await Promise.all([
        client.accessGrant.count({ where: { transitionCaseId: c.id, decision: null } }),
        // RETAIN changes nothing, so it needs no confirmation.
        client.accessGrant.count({ where: { transitionCaseId: c.id, decision: { in: ['REVOKE', 'GRANT', 'DENY'] }, confirmedAt: null } }),
      ]);
      if (undecided) return { ok: false, message: `${plural(undecided, 'access entry is', 'access entries are')} still waiting for a review decision.` };
      return unconfirmed ? { ok: false, message: `${plural(unconfirmed, 'access change has', 'access changes have')} not been confirmed as applied.` } : OK;
    }

    case 'DETAILS_SUBMITTED':
    case 'DETAILS_VERIFIED': {
      const required = await requiredKinds(client, c.organizationId);
      const accepted = gate === 'DETAILS_VERIFIED' ? (['VERIFIED'] as const) : (['SUBMITTED', 'VERIFIED'] as const);
      const done = await client.employeeDetail.count({ where: { employeeId: c.employeeId, kind: { in: required }, status: { in: [...accepted] } } });
      const open = required.length - done;
      if (!open) return OK;
      return { ok: false, message: gate === 'DETAILS_VERIFIED' ? `${plural(open, 'personal detail has', 'personal details have')} not been verified.` : `${plural(open, 'personal detail is', 'personal details are')} still to be submitted.` };
    }

    case 'SETTLEMENT_APPROVED': {
      const settlement = await client.finalSettlement.findUnique({ where: { employeeId: c.employeeId }, select: { status: true } });
      if (settlement?.status === 'APPROVED' || settlement?.status === 'PAID') return OK;
      return { ok: false, message: settlement ? 'The full-and-final settlement has not been approved yet.' : 'The full-and-final settlement has not been started. Payroll prepares it.' };
    }

    case 'SALARY_SET': {
      const c2 = await client.transitionCase.findUnique({ where: { id: c.id }, select: { type: true, createdAt: true } });
      // Joining: any salary on record. A move: one recorded since the case was opened, even if the amount is unchanged.
      const since = c2?.type === 'ONBOARDING' ? {} : { createdAt: { gte: c2?.createdAt ?? new Date() } };
      const n = await client.salaryStructure.count({ where: { employeeId: c.employeeId, ...since } });
      if (n) return OK;
      return { ok: false, message: c2?.type === 'ONBOARDING' ? 'No salary has been recorded yet. Payroll records it under Payroll, Salaries.' : 'The salary has not been reviewed since this case was opened. Payroll records the result under Payroll, Salaries, even when the amount stays the same.' };
    }

    case 'ASSET_RETURN': {
      const open = await client.asset.count({ where: { employeeId: c.employeeId, status: 'ASSIGNED' } });
      return open ? { ok: false, message: `${plural(open, 'asset has', 'assets have')} not been returned or written off.` } : OK;
    }
  }
}

export const GATE_LABEL: Record<TaskGate, string> = {
  NONE: '',
  RESPONSIBILITY_PLAN: 'Needs a plan for every responsibility',
  HANDOVER_VALIDATION: 'Needs every handover and its knowledge validated',
  ACCESS_REVIEW: 'Needs a decision on every access entry',
  ACCESS_CHANGES: 'Needs every access change confirmed',
  ASSET_RETURN: 'Needs every asset returned',
  DETAILS_SUBMITTED: 'Needs every personal detail submitted',
  DETAILS_VERIFIED: 'Needs every personal detail verified',
  KNOWLEDGE_CAPTURED: 'Needs knowledge captured and approved',
  SETTLEMENT_APPROVED: 'Needs the full-and-final settlement approved',
  SALARY_SET: 'Needs the salary recorded by payroll',
};
