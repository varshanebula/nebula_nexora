import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthUser } from '../../shared/auth.js';
import { requirePermission } from '../../shared/auth.js';
import { audit } from '../../shared/audit.js';
import { db } from '../../shared/db.js';
import { conflict, notFound } from '../../shared/errors.js';
import { can } from '../../shared/permissions.js';
import { loadSecurity } from '../../shared/security.js';
import { notify } from '../notifications/service.js';

/**
 * Policies and consent.
 *
 * People operations publish documents (a code of conduct, a privacy notice…).
 * Each person acknowledges the current version; that record is dated, tied to
 * the version they saw, and never edited. Changing a document's text in a way
 * that matters starts a new version, which everyone is asked to accept again.
 *
 * The privacy notice doubles as consent: an organisation can require it to be
 * accepted before someone submits their own identity and bank details.
 */

const input = z.object({
  title: z.string().trim().min(3, 'Give it a title.').max(120),
  body: z.string().trim().min(20, 'Write the text people are agreeing to.').max(20_000),
  kind: z.enum(['POLICY', 'PRIVACY']).default('POLICY'),
  requiresAcknowledgement: z.boolean().default(true),
  isActive: z.boolean().default(true),
  /** On an edit: whether people who accepted the previous text must accept this one. */
  newVersion: z.boolean().default(false),
});

const audience = (organizationId: string) => db.user.findMany({ where: { organizationId, isActive: true }, select: { id: true, name: true, employee: { select: { jobTitle: true } } }, orderBy: { name: 'asc' } });

/** Throws unless this person has accepted the current privacy notice, when the organisation requires it. */
export async function assertConsent(user: AuthUser) {
  if (!(await loadSecurity(user.organizationId)).requireConsentForDetails) return;
  const notices = await db.policyDocument.findMany({ where: { organizationId: user.organizationId, kind: 'PRIVACY', isActive: true }, select: { title: true, version: true, acknowledgements: { where: { userId: user.id }, select: { version: true } } } });
  const missing = notices.find((n) => !n.acknowledgements.some((a) => a.version === n.version));
  if (missing) throw conflict(`Read and accept “${missing.title}” first. It explains how these details are used. You will find it under Settings, Policies.`);
}

export async function policyRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const manage = { preHandler: requirePermission('policies:manage') };

  /** What this person is asked to read, with whether they have accepted the current version. */
  app.get('/policies', async (req) => {
    const rows = await db.policyDocument.findMany({ where: { organizationId: req.user.organizationId, isActive: true }, orderBy: [{ kind: 'desc' }, { title: 'asc' }], include: { acknowledgements: { where: { userId: req.user.id }, orderBy: { version: 'desc' }, take: 1 } } });
    return {
      canManage: can(req.user.systemRole, 'policies:manage'),
      items: rows.map((p) => {
        const mine = p.acknowledgements[0];
        return { id: p.id, title: p.title, body: p.body, kind: p.kind, version: p.version, publishedAt: p.publishedAt, requiresAcknowledgement: p.requiresAcknowledgement, acknowledgedAt: mine?.version === p.version ? mine.acknowledgedAt : null, acceptedOlderVersion: !!mine && mine.version < p.version };
      }),
    };
  });

  app.post('/policies/:id/acknowledge', async (req) => {
    const { id } = idParam.parse(req.params);
    // The version they read is sent back, so nobody accepts text that changed while the page was open.
    const { version } = z.object({ version: z.number().int().min(1) }).parse(req.body);
    const policy = await db.policyDocument.findFirst({ where: { id, organizationId: req.user.organizationId, isActive: true } });
    if (!policy) throw notFound('Policy');
    if (policy.version !== version) throw conflict('This document has changed since you opened it. Read the new version, then accept it.');
    await db.policyAcknowledgement.upsert({ where: { policyId_userId_version: { policyId: id, userId: req.user.id, version } }, update: {}, create: { policyId: id, userId: req.user.id, version, ipAddress: req.ip } });
    await audit(req.user, { action: 'policy.acknowledged', entityType: 'PolicyDocument', entityId: id, summary: `${req.user.name} accepted “${policy.title}” (version ${version})` });
    return { ok: true };
  });

  // ── Publishing ──

  app.get('/policies/admin', manage, async (req) => {
    const [rows, people] = await Promise.all([
      db.policyDocument.findMany({ where: { organizationId: req.user.organizationId }, orderBy: [{ isActive: 'desc' }, { title: 'asc' }], include: { acknowledgements: { select: { userId: true, version: true } } } }),
      audience(req.user.organizationId),
    ]);
    return {
      people: people.length,
      items: rows.map((p) => ({ id: p.id, title: p.title, body: p.body, kind: p.kind, version: p.version, requiresAcknowledgement: p.requiresAcknowledgement, isActive: p.isActive, publishedAt: p.publishedAt, isDemo: p.isDemo, accepted: people.filter((u) => p.acknowledgements.some((a) => a.userId === u.id && a.version === p.version)).length })),
    };
  });

  /** Who has and has not accepted the current version. */
  app.get('/policies/:id/acknowledgements', manage, async (req) => {
    const policy = await db.policyDocument.findFirst({ where: { id: idParam.parse(req.params).id, organizationId: req.user.organizationId }, include: { acknowledgements: { select: { userId: true, version: true, acknowledgedAt: true } } } });
    if (!policy) throw notFound('Policy');
    const people = await audience(req.user.organizationId);
    return {
      title: policy.title, version: policy.version,
      people: people.map((u) => ({ id: u.id, name: u.name, jobTitle: u.employee?.jobTitle ?? null, acknowledgedAt: policy.acknowledgements.find((a) => a.userId === u.id && a.version === policy.version)?.acknowledgedAt ?? null })),
    };
  });

  const announce = async (user: AuthUser, policy: { id: string; title: string; requiresAcknowledgement: boolean; isActive: boolean }, changed: boolean) => {
    if (!policy.isActive || !policy.requiresAcknowledgement) return;
    const people = await audience(user.organizationId);
    await notify(user.organizationId, people.map((u) => ({ userId: u.id, type: 'POLICY_PUBLISHED' as const, title: changed ? `“${policy.title}” has changed` : `Please read “${policy.title}”`, body: 'Read it and confirm you accept it.', link: '/settings?tab=policies' })));
  };

  app.post('/policies', manage, async (req, reply) => {
    const { newVersion: _n, ...data } = input.parse(req.body);
    const policy = await db.policyDocument.create({ data: { ...data, organizationId: req.user.organizationId, createdById: req.user.id } });
    await audit(req.user, { action: 'policy.published', entityType: 'PolicyDocument', entityId: policy.id, summary: `Published “${policy.title}”` });
    await announce(req.user, policy, false);
    return reply.status(201).send({ id: policy.id });
  });

  app.put('/policies/:id', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const { newVersion, ...data } = input.parse(req.body);
    const existing = await db.policyDocument.findFirst({ where: { id, organizationId: req.user.organizationId } });
    if (!existing) throw notFound('Policy');
    // The text people agreed to is what they agreed to: changing it without a new version would rewrite that.
    if (data.body !== existing.body && !newVersion && (await db.policyAcknowledgement.count({ where: { policyId: id, version: existing.version } }))) throw conflict('People have already accepted this text. Publish the change as a new version so they are asked again.');
    const policy = await db.policyDocument.update({ where: { id }, data: { ...data, ...(newVersion ? { version: existing.version + 1, publishedAt: new Date() } : {}) } });
    await audit(req.user, { action: newVersion ? 'policy.new_version' : 'policy.updated', entityType: 'PolicyDocument', entityId: id, summary: newVersion ? `Published version ${policy.version} of “${policy.title}”` : `Updated “${policy.title}”` });
    if (newVersion || (!existing.isActive && policy.isActive)) await announce(req.user, policy, newVersion);
    return { id: policy.id, version: policy.version };
  });
}
