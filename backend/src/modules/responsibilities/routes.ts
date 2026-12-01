import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import {
  createResponsibility, deleteResponsibility, getResponsibility, listQuery, listResponsibilities, markHandedOver, migrationWorkspace,
  planInput, responsibilityInput, setPlan, suggestSuccessors, updateResponsibility, validateHandover,
} from './service.js';

export async function responsibilityRoutes(app: FastifyInstance) {
  const id = (req: { params: unknown }) => z.object({ id: z.string() }).parse(req.params).id;
  const manage = { preHandler: requirePermission('responsibilities:manage') };

  app.get('/responsibilities', (req) => listResponsibilities(req.user, listQuery.parse(req.query)));
  app.get('/responsibilities/migration', (req) => migrationWorkspace(req.user));
  app.get('/responsibilities/:id', (req) => getResponsibility(req.user, id(req)));
  app.post('/responsibilities', manage, async (req, reply) => reply.status(201).send(await createResponsibility(req.user, responsibilityInput.parse(req.body))));
  app.put('/responsibilities/:id', manage, (req) => updateResponsibility(req.user, id(req), responsibilityInput.parse(req.body)));
  app.delete('/responsibilities/:id', manage, async (req, reply) => {
    await deleteResponsibility(req.user, id(req));
    return reply.status(204).send();
  });

  // Migration
  app.get('/responsibilities/:id/suggestions', manage, (req) => suggestSuccessors(req.user, id(req)));
  app.put('/responsibilities/:id/plan', manage, (req) => setPlan(req.user, id(req), planInput.parse(req.body)));
  // The next two are open to the people involved (outgoing owner, successor), checked in the service.
  app.post('/responsibilities/:id/handover', (req) => markHandedOver(req.user, id(req)));
  app.post('/responsibilities/:id/validate', (req) => validateHandover(req.user, id(req), z.object({ note: z.string().trim().max(500).optional() }).parse(req.body ?? {}).note));
}
