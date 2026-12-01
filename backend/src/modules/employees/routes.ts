import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { employeeInput, listQuery } from './schemas.js';
import { createEmployee, deleteEmployee, employeeOptions, getEmployeeProfile, listEmployees, updateEmployee } from './service.js';

const idParam = z.object({ id: z.string() });

export async function employeeRoutes(app: FastifyInstance) {
  // Reads are limited by record scope (shared/scope.ts) rather than a capability.
  app.get('/employees', (req) => listEmployees(req.user, listQuery.parse(req.query)));
  app.get('/employees/options', (req) => employeeOptions(req.user));
  app.get('/employees/:id', (req) => getEmployeeProfile(req.user, idParam.parse(req.params).id));

  app.post('/employees', { preHandler: requirePermission('employees:create') }, async (req, reply) => {
    const created = await createEmployee(req.user, employeeInput.parse(req.body));
    return reply.status(201).send(created);
  });

  app.put('/employees/:id', { preHandler: requirePermission('employees:update') }, (req) =>
    updateEmployee(req.user, idParam.parse(req.params).id, employeeInput.parse(req.body)),
  );

  app.delete('/employees/:id', { preHandler: requirePermission('employees:delete') }, async (req, reply) => {
    await deleteEmployee(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });
}
