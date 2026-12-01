import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { config } from '../../config.js';
import { db } from '../../shared/db.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../shared/errors.js';
import { caseScope } from '../../shared/scope.js';
import { newStorageKey, storage } from '../../shared/storage.js';
import { can } from '../../shared/permissions.js';
import { onDetailDocumentsChanged } from '../details/service.js';
import { canManageCase } from '../transitions/service.js';

/** Accepted types, with the leading bytes we expect where the format has a signature. */
const ALLOWED: Record<string, { ext: string[]; magic?: number[] }> = {
  'application/pdf': { ext: ['pdf'], magic: [0x25, 0x50, 0x44, 0x46] },
  'image/png': { ext: ['png'], magic: [0x89, 0x50, 0x4e, 0x47] },
  'image/jpeg': { ext: ['jpg', 'jpeg'], magic: [0xff, 0xd8, 0xff] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: ['docx'], magic: [0x50, 0x4b] },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { ext: ['xlsx'], magic: [0x50, 0x4b] },
  'text/plain': { ext: ['txt'] },
};

const PREVIEWABLE = ['application/pdf', 'image/png', 'image/jpeg'];

/** Keeps a readable name without path parts or control characters. */
function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  return base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 120) || 'file';
}

/**
 * Who may read a document:
 *   - proof for a personal detail: the employee it belongs to, and HR. Nobody else.
 *   - anything else: people managing the case, whoever uploaded it, and the owner
 *     of the task it is attached to. Holding some other task on the same case is
 *     not enough, and being the subject of a case does not open its files.
 */
async function loadReadable(user: AuthUser, id: string) {
  const doc = await db.document.findFirst({
    where: { id, organizationId: user.organizationId },
    include: { transitionCase: { select: { id: true, employeeId: true, status: true } }, task: { select: { assigneeId: true, status: true, title: true } }, employeeDetail: { select: { id: true, status: true, employeeId: true } } },
  });
  if (!doc) throw notFound('Document');
  if (doc.employeeDetail) {
    const own = !!user.employeeId && doc.employeeDetail.employeeId === user.employeeId;
    const hr = can(user.systemRole, 'employees:view_sensitive');
    if (!own && !hr) throw notFound('Document');
    return { doc, manage: hr };
  }
  const manage = doc.transitionCase ? await canManageCase(user, doc.transitionCase) : false;
  const allowed = manage || doc.uploadedById === user.id || doc.task?.assigneeId === user.id;
  if (!allowed) throw notFound('Document');
  return { doc, manage };
}

export async function documentRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });

  /** multipart/form-data: one of `taskId`, `transitionCaseId` or `employeeDetailId`, then `file`. */
  app.post('/documents', async (req, reply) => {
    const file = await req.file();
    if (!file) throw badRequest('Choose a file to upload.');
    const buffer = await file.toBuffer().catch(() => {
      throw new AppError(413, 'FILE_TOO_LARGE', `Files can be up to ${config.MAX_UPLOAD_MB} MB.`);
    });
    const field = (name: string) => {
      const f = file.fields[name];
      return f && !Array.isArray(f) && f.type === 'field' && typeof f.value === 'string' ? f.value : undefined;
    };
    const taskId = field('taskId');
    const caseId = field('transitionCaseId');
    const detailId = field('employeeDetailId');

    const name = safeName(file.filename);
    const rule = ALLOWED[file.mimetype];
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
    if (!rule || !rule.ext.includes(ext)) throw badRequest('Upload a PDF, PNG, JPG, DOCX, XLSX or TXT file.');
    if (buffer.length === 0) throw badRequest('This file is empty.');
    if (rule.magic && !rule.magic.every((b, i) => buffer[i] === b)) throw badRequest('This file does not match its type. Export it again and retry.');

    // Work out what the file is attached to, and whether this user may attach it.
    let target: { caseId: string | null; employeeId: string; taskId: string | null; detailId?: string; label: string };
    if (detailId) {
      const detail = await db.employeeDetail.findFirst({ where: { id: detailId, organizationId: req.user.organizationId }, include: { _count: { select: { documents: true } } } });
      const own = !!detail && detail.employeeId === req.user.employeeId;
      if (!detail || (!own && !can(req.user.systemRole, 'employees:view_sensitive'))) throw notFound('Detail');
      if (detail.status === 'VERIFIED') throw conflict('This is already verified. Change the details first if something is wrong.');
      if (detail._count.documents >= 4) throw conflict('Remove a file before adding another (up to 4).');
      if (file.mimetype !== 'application/pdf' && !file.mimetype.startsWith('image/')) throw badRequest('Upload a PDF or a photo (PNG or JPG).');
      target = { caseId: null, employeeId: detail.employeeId, taskId: null, detailId, label: 'their personal details' };
    } else if (taskId) {
      const task = await db.workflowTask.findFirst({
        where: { id: taskId, workflow: { transitionCase: await caseScope(req.user) } },
        include: { workflow: { include: { transitionCase: true } } },
      });
      if (!task) throw notFound('Task');
      const c = task.workflow.transitionCase;
      if (task.assigneeId !== req.user.id && !(await canManageCase(req.user, c))) throw forbidden();
      if (c.status !== 'ACTIVE') throw conflict('Files can be attached once the transition is active.');
      if (task.status === 'COMPLETED' || task.status === 'SKIPPED') throw conflict('This task is closed.');
      target = { caseId: c.id, employeeId: c.employeeId, taskId, label: `“${task.title}”` };
    } else if (caseId) {
      const c = await db.transitionCase.findFirst({ where: { AND: [await caseScope(req.user), { id: caseId }] } });
      if (!c) throw notFound('Transition');
      if (c.employeeId !== req.user.employeeId && !(await canManageCase(req.user, c))) throw forbidden();
      if (c.status === 'COMPLETED' || c.status === 'CANCELLED') throw conflict('This transition is closed.');
      target = { caseId: c.id, employeeId: c.employeeId, taskId: null, label: 'the transition' };
    } else {
      throw badRequest('Say which task or transition this file belongs to.');
    }

    const storageKey = newStorageKey(req.user.organizationId);
    await storage.put(storageKey, buffer);
    try {
      const doc = await db.$transaction(async (tx) => {
        const created = await tx.document.create({
          data: { organizationId: req.user.organizationId, name, storageKey, mimeType: file.mimetype, sizeBytes: buffer.length, uploadedById: req.user.id, employeeId: target.employeeId, transitionCaseId: target.caseId, taskId: target.taskId, employeeDetailId: target.detailId },
        });
        if (target.detailId) await onDetailDocumentsChanged(tx, req.user, target.detailId);
        // The file name is logged; contents never are.
        await audit(req.user, { action: 'document.uploaded', entityType: 'Document', entityId: created.id, employeeId: target.employeeId, transitionCaseId: target.caseId, summary: `${req.user.name} attached a document to ${target.label}` }, tx);
        return created;
      });
      return reply.status(201).send({ id: doc.id, name: doc.name, sizeBytes: doc.sizeBytes });
    } catch (err) {
      await storage.remove(storageKey); // no orphaned files if the record could not be saved
      throw err;
    }
  });

  app.get('/documents/:id/download', async (req, reply) => {
    const { doc } = await loadReadable(req.user, idParam.parse(req.params).id);
    // Every download is recorded (kept in the audit trail, not shown in activity feeds).
    await audit(req.user, { action: 'document.downloaded', entityType: 'Document', entityId: doc.id, employeeId: doc.employeeId, transitionCaseId: doc.transitionCaseId, summary: `${req.user.name} downloaded “${doc.name}”` });
    return reply
      .header('Content-Type', doc.mimeType)
      // Always a download, never rendered inline in our origin.
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(doc.name)}`)
      .header('Cache-Control', 'private, no-store')
      .send(await storage.read(doc.storageKey));
  });

  /**
   * Bytes for the in-app viewer. Limited to formats a browser displays without
   * running anything from the file (photos and PDFs, both signature-checked on
   * upload). The app fetches this and shows it from memory; it is never a page
   * the browser navigates to.
   */
  app.get('/documents/:id/preview', async (req, reply) => {
    const { doc } = await loadReadable(req.user, idParam.parse(req.params).id);
    if (!PREVIEWABLE.includes(doc.mimeType)) throw badRequest('This type of file cannot be previewed. Download it instead.');
    await audit(req.user, { action: 'document.viewed', entityType: 'Document', entityId: doc.id, employeeId: doc.employeeId, transitionCaseId: doc.transitionCaseId, summary: `${req.user.name} viewed “${doc.name}”` });
    return reply
      .header('Content-Type', doc.mimeType)
      .header('Content-Disposition', 'inline')
      .header('Cache-Control', 'private, no-store')
      // If someone opened this URL directly, nothing in it may run or load anything.
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .send(await storage.read(doc.storageKey));
  });

  app.delete('/documents/:id', async (req, reply) => {
    const { doc, manage } = await loadReadable(req.user, idParam.parse(req.params).id);
    if (!manage && doc.uploadedById !== req.user.id && !(doc.employeeDetail && doc.employeeDetail.employeeId === req.user.employeeId)) throw forbidden();
    if (doc.task?.status === 'COMPLETED') throw conflict('Evidence for a completed task cannot be removed. Reopen the task first.');
    if (doc.employeeDetail?.status === 'VERIFIED') throw conflict('Proof for verified details cannot be removed.');
    await db.$transaction(async (tx) => {
      await tx.document.delete({ where: { id: doc.id } });
      if (doc.employeeDetail) await onDetailDocumentsChanged(tx, req.user, doc.employeeDetail.id);
      await audit(req.user, { action: 'document.deleted', entityType: 'Document', entityId: doc.id, employeeId: doc.employeeId, transitionCaseId: doc.transitionCaseId, summary: `${req.user.name} removed the document “${doc.name}”` }, tx);
    });
    await storage.remove(doc.storageKey);
    return reply.status(204).send();
  });
}
