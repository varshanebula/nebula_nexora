import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { allocationInput, getProject, plannablePeople, listProjects, listQuery, projectInput, removeAllocation, saveAllocation, saveProject } from './service.js';

/** Project routes. Changing anything needs `projects:manage`; the service also checks it is your project. */
export async function projectRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const allocParam = z.object({ id: z.string(), allocationId: z.string() });
  const manage = { preHandler: requirePermission('projects:manage') };

  app.get('/projects', (req) => listProjects(req.user, listQuery.parse(req.query)));
  app.get('/projects/people', manage, (req) => plannablePeople(req.user, z.object({ q: z.string().trim().min(2).max(80) }).parse(req.query).q));
  app.get('/projects/:id', (req) => getProject(req.user, idParam.parse(req.params).id));
  app.post('/projects', manage, async (req, reply) => reply.status(201).send(await saveProject(req.user, null, projectInput.parse(req.body))));
  app.put('/projects/:id', manage, (req) => saveProject(req.user, idParam.parse(req.params).id, projectInput.parse(req.body)));
  app.post('/projects/:id/allocations', manage, async (req, reply) => reply.status(201).send(await saveAllocation(req.user, idParam.parse(req.params).id, null, allocationInput.parse(req.body))));
  app.put('/projects/:id/allocations/:allocationId', manage, (req) => {
    const p = allocParam.parse(req.params);
    return saveAllocation(req.user, p.id, p.allocationId, allocationInput.parse(req.body));
  });
  app.delete('/projects/:id/allocations/:allocationId', manage, (req) => {
    const p = allocParam.parse(req.params);
    return removeAllocation(req.user, p.id, p.allocationId);
  });
}
