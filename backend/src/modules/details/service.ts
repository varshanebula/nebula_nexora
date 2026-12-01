import type { DetailKind, Prisma, PrismaClient } from '@prisma/client';
import { assertConsent } from '../policies/routes.js';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { decryptJson, encryptJson } from '../../shared/crypto.js';
import { db } from '../../shared/db.js';
import { conflict, forbidden, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { employeeScope } from '../../shared/scope.js';
import { notify } from '../notifications/service.js';
import { ALL_KINDS, KINDS, prepare } from './kinds.js';

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * Personal details: who may do what.
 *   self  the employee: submit and correct their own, see masked values
 *   hr    people with employees:view_sensitive: see, reveal, verify, send back
 *   status  anyone else who can see the employee: sees only whether each item is done
 * Managers, IT and Security never see the values or the documents.
 */
type Access = 'self' | 'hr' | 'status';

async function accessTo(user: AuthUser, employeeId: string): Promise<{ access: Access; employee: { id: string; fullName: string; status: string } }> {
  const employee = await db.employee.findFirst({ where: { AND: [await employeeScope(user), { id: employeeId }] }, select: { id: true, fullName: true, status: true } });
  if (!employee) throw notFound('Employee');
  const access: Access = user.employeeId === employeeId ? 'self' : can(user.systemRole, 'employees:view_sensitive') ? 'hr' : 'status';
  return { access, employee };
}

/** Which details this organisation requires. Defaults to all of them. */
export async function requiredKinds(client: Client, organizationId: string): Promise<DetailKind[]> {
  const setting = await client.organizationSetting.findUnique({ where: { organizationId_key: { organizationId, key: 'onboarding.requiredDetails' } } });
  const value = setting?.value;
  return Array.isArray(value) ? ALL_KINDS.filter((k) => value.includes(k)) : ALL_KINDS;
}

export async function listDetails(user: AuthUser, employeeId: string) {
  const { access, employee } = await accessTo(user, employeeId);
  const [rows, required] = await Promise.all([
    db.employeeDetail.findMany({
      where: { employeeId },
      include: { verifiedBy: { select: { name: true } }, documents: { select: { id: true, name: true, sizeBytes: true, createdAt: true, uploadedById: true }, orderBy: { createdAt: 'desc' } } },
    }),
    requiredKinds(db, user.organizationId),
  ]);
  const byKind = new Map(rows.map((r) => [r.kind, r]));
  const full = access !== 'status';

  const items = ALL_KINDS.map((kind) => {
    const r = byKind.get(kind);
    const locked = r?.status === 'VERIFIED';
    return {
      id: r?.id ?? null, kind, label: KINDS[kind].label, required: required.includes(kind), needsDocument: KINDS[kind].needsDocument,
      status: r?.status ?? 'NOT_SUBMITTED',
      // Values saved but proof still missing: tell the employee what is left to do.
      awaitingDocument: !!r?.dataEncrypted && r.status === 'NOT_SUBMITTED' && KINDS[kind].needsDocument,
      masked: full ? ((r?.masked as Record<string, string> | null) ?? null) : null,
      rejectionReason: full ? (r?.rejectionReason ?? null) : null,
      submittedAt: r?.submittedAt ?? null, verifiedAt: r?.verifiedAt ?? null, verifiedBy: full ? (r?.verifiedBy?.name ?? null) : null,
      documents: full ? (r?.documents ?? []).map(({ uploadedById: _u, ...d }) => ({ ...d, canDelete: !locked })) : [],
    };
  }).filter((i) => i.required || i.id);

  const requiredItems = items.filter((i) => i.required);
  return {
    employee: { id: employee.id, fullName: employee.fullName },
    items,
    summary: {
      required: requiredItems.length,
      submitted: requiredItems.filter((i) => i.status === 'SUBMITTED' || i.status === 'VERIFIED').length,
      verified: requiredItems.filter((i) => i.status === 'VERIFIED').length,
      sentBack: requiredItems.filter((i) => i.status === 'REJECTED').length,
    },
    can: { see: full, edit: full, verify: access === 'hr', reveal: access === 'hr' },
  };
}

/** Submitted means: values saved, and proof attached where proof is needed. */
async function settleStatus(tx: Prisma.TransactionClient, id: string) {
  const d = await tx.employeeDetail.findUniqueOrThrow({ where: { id }, include: { _count: { select: { documents: true } } } });
  const complete = !!d.dataEncrypted && (!KINDS[d.kind].needsDocument || d._count.documents > 0);
  // Anything that changes after verification has to be verified again.
  const status = complete ? 'SUBMITTED' : 'NOT_SUBMITTED';
  await tx.employeeDetail.update({ where: { id }, data: { status, submittedAt: complete ? new Date() : null, verifiedAt: null, verifiedById: null, ...(complete ? { rejectionReason: null } : {}) } });
  return { ...d, status };
}

/** After a change by the employee: if everything required is now in, tell whoever runs their onboarding. */
async function notifyIfAllSubmitted(tx: Prisma.TransactionClient, organizationId: string, employee: { id: string; fullName: string }, actorId: string) {
  const required = await requiredKinds(tx, organizationId);
  const done = await tx.employeeDetail.count({ where: { employeeId: employee.id, kind: { in: required }, status: { in: ['SUBMITTED', 'VERIFIED'] } } });
  const waiting = await tx.employeeDetail.count({ where: { employeeId: employee.id, kind: { in: required }, status: 'SUBMITTED' } });
  if (done < required.length || waiting === 0) return;
  const open = await tx.transitionCase.findFirst({ where: { employeeId: employee.id, type: 'ONBOARDING', status: 'ACTIVE' }, select: { id: true, createdById: true } });
  if (open?.createdById && open.createdById !== actorId) {
    await notify(organizationId, [{ userId: open.createdById, type: 'DOCUMENT_REVIEW_REQUIRED', title: `${employee.fullName} has submitted all personal details`, body: 'They are ready for you to verify.', link: `/onboarding/${open.id}`, dedupeKey: `details-ready:${employee.id}:${new Date().toISOString().slice(0, 10)}` }], tx);
  }
}

export async function saveDetail(user: AuthUser, employeeId: string, kind: DetailKind, input: unknown) {
  const { access, employee } = await accessTo(user, employeeId);
  if (access === 'status') throw forbidden('Only the employee or People Operations can enter these details.');
  if (employee.status === 'DEPARTED') throw conflict('Details of someone who has left cannot be changed.');
  // Their own data, their own consent: asked for where the organisation requires it.
  if (access === 'self') await assertConsent(user);
  const { stored, masked } = prepare(kind, input);

  return db.$transaction(async (tx) => {
    const row = await tx.employeeDetail.upsert({
      where: { employeeId_kind: { employeeId, kind } },
      create: { organizationId: user.organizationId, employeeId, kind, dataEncrypted: encryptJson(stored), masked },
      update: { dataEncrypted: encryptJson(stored), masked },
    });
    const settled = await settleStatus(tx, row.id);
    // Never the values — only that something was entered, and by whom.
    await audit(user, { action: 'detail.submitted', entityType: 'EmployeeDetail', entityId: row.id, employeeId, summary: `${user.name} ${access === 'self' ? 'entered their' : `entered ${employee.fullName}'s`} ${KINDS[kind].label.toLowerCase()} details` }, tx);
    if (settled.status === 'SUBMITTED') await notifyIfAllSubmitted(tx, user.organizationId, employee, user.id);
    return { id: row.id, status: settled.status };
  });
}

/** Called after a proof document is added or removed. */
export async function onDetailDocumentsChanged(tx: Prisma.TransactionClient, user: AuthUser, detailId: string) {
  const settled = await settleStatus(tx, detailId);
  if (settled.status === 'SUBMITTED') {
    const employee = await tx.employee.findUniqueOrThrow({ where: { id: settled.employeeId }, select: { id: true, fullName: true } });
    await notifyIfAllSubmitted(tx, settled.organizationId, employee, user.id);
  }
}

/** Loads a detail for an HR action. 404 unless the user has sensitive access. */
async function loadForHr(user: AuthUser, id: string) {
  if (!can(user.systemRole, 'employees:view_sensitive')) throw forbidden();
  const d = await db.employeeDetail.findFirst({ where: { id, organizationId: user.organizationId }, include: { employee: { select: { id: true, fullName: true, user: { select: { id: true } } } } } });
  if (!d) throw notFound('Detail');
  return d;
}

export async function decideDetail(user: AuthUser, id: string, decision: 'verify' | 'reject', reason?: string) {
  const d = await loadForHr(user, id);
  if (d.employeeId === user.employeeId) throw forbidden('Someone else must verify your own details.');
  if (d.status !== 'SUBMITTED') throw conflict(d.status === 'VERIFIED' ? 'This is already verified.' : 'There is nothing submitted to review yet.');
  const label = KINDS[d.kind].label;

  await db.$transaction(async (tx) => {
    const { count } = await tx.employeeDetail.updateMany({
      where: { id, status: 'SUBMITTED' },
      data: decision === 'verify' ? { status: 'VERIFIED', verifiedAt: new Date(), verifiedById: user.id, rejectionReason: null } : { status: 'REJECTED', rejectionReason: reason ?? null },
    });
    if (count === 0) throw conflict('This was just changed by someone else. Refresh and try again.');
    await audit(user, { action: decision === 'verify' ? 'detail.verified' : 'detail.rejected', entityType: 'EmployeeDetail', entityId: id, employeeId: d.employeeId, summary: `${user.name} ${decision === 'verify' ? 'verified' : 'sent back'} ${d.employee.fullName}'s ${label.toLowerCase()} details`, metadata: reason ? { reason } : undefined }, tx);
    if (decision === 'reject' && d.employee.user) {
      await notify(user.organizationId, [{ userId: d.employee.user.id, type: 'DOCUMENT_REVIEW_REQUIRED', title: `Please correct your ${label.toLowerCase()} details`, body: reason, link: '/portal' }], tx);
    }
  });
  return { ok: true };
}

/** Shows the stored values. Every use is recorded. */
export async function revealDetail(user: AuthUser, id: string) {
  const d = await loadForHr(user, id);
  if (!d.dataEncrypted) throw conflict('Nothing has been entered yet.');
  const values = decryptJson<Record<string, unknown>>(d.dataEncrypted);
  await audit(user, { action: 'detail.viewed', entityType: 'EmployeeDetail', entityId: id, employeeId: d.employeeId, summary: `${user.name} viewed ${d.employee.fullName}'s ${KINDS[d.kind].label.toLowerCase()} details` });
  return {
    kind: d.kind, values,
    note: d.kind === 'AADHAAR' ? 'Only the last four digits are stored. Check the full number against the uploaded card.' : null,
  };
}

/**
 * Removes a person's details and proof documents. Used when an onboarding is
 * cancelled for someone who never joined: we should not keep their identity
 * and bank data. Returns storage keys to delete once the transaction commits.
 */
export async function purgeDetails(tx: Prisma.TransactionClient, employeeId: string): Promise<string[]> {
  const docs = await tx.document.findMany({ where: { employeeDetail: { employeeId } }, select: { storageKey: true } });
  await tx.employeeDetail.deleteMany({ where: { employeeId } }); // cascades to the document rows
  return docs.map((d) => d.storageKey);
}
