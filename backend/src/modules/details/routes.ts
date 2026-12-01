import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { kindParam } from './kinds.js';
import { decideDetail, listDetails, revealDetail, saveDetail } from './service.js';

export async function detailRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const sensitive = { preHandler: requirePermission('employees:view_sensitive') };

  // Who sees what is decided in the service: the employee, HR, or status only.
  app.get('/employees/:id/details', (req) => listDetails(req.user, idParam.parse(req.params).id));

  app.put('/employees/:id/details/:kind', (req) => {
    const { id, kind } = z.object({ id: z.string(), kind: kindParam }).parse(req.params);
    return saveDetail(req.user, id, kind, req.body);
  });

  app.post('/details/:id/verify', sensitive, (req) => decideDetail(req.user, idParam.parse(req.params).id, 'verify'));
  app.post('/details/:id/reject', sensitive, (req) => {
    const { reason } = z.object({ reason: z.string().trim().min(5, 'Say what needs correcting.').max(500) }).parse(req.body);
    return decideDetail(req.user, idParam.parse(req.params).id, 'reject', reason);
  });

  // POST, not GET: it has a side effect (an audit entry) and must never be cached or prefetched.
  app.post('/details/:id/reveal', sensitive, (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return revealDetail(req.user, idParam.parse(req.params).id);
  });
}
