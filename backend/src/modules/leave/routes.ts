import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../shared/audit.js';
import { requirePermission } from '../../shared/auth.js';
import { db } from '../../shared/db.js';
import { localDate } from '../../shared/tz.js';
import { POLICY_KEY, loadPolicy, policyInput } from '../time/policy.js';
import {
  addHoliday, adjustBalance, adjustmentInput, approvalsQuery, calendarQuery, cancelRequest, createRequest, decideRequest, decisionInput,
  employeeLeave, holidayInput, listApprovals, listHolidays, listTypes, myLeave, previewRequest, removeHoliday, requestInput, saveType, teamCalendar, typeInput,
} from './service.js';

/** Leave routes. Reading and deciding are scoped in the service; administration needs `leave:manage`. */
export async function leaveRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const manage = { preHandler: requirePermission('leave:manage') };

  app.get('/leave/me', (req) => myLeave(req.user));
  app.post('/leave/preview', (req) => previewRequest(req.user, requestInput.parse(req.body)));
  app.post('/leave/requests', async (req, reply) => reply.status(201).send(await createRequest(req.user, requestInput.parse(req.body))));
  app.post('/leave/requests/:id/decide', (req) => decideRequest(req.user, idParam.parse(req.params).id, decisionInput.parse(req.body)));
  app.post('/leave/requests/:id/cancel', (req) => cancelRequest(req.user, idParam.parse(req.params).id, z.object({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {}).reason));
  app.get('/leave/approvals', (req) => listApprovals(req.user, approvalsQuery.parse(req.query)));
  app.get('/leave/calendar', (req) => teamCalendar(req.user, calendarQuery.parse(req.query)));
  app.get('/leave/employees/:id', (req) => employeeLeave(req.user, idParam.parse(req.params).id));

  // Administration
  app.get('/leave/types', manage, (req) => listTypes(req.user.organizationId));
  app.post('/leave/types', manage, async (req, reply) => reply.status(201).send(await saveType(req.user, null, typeInput.parse(req.body))));
  app.put('/leave/types/:id', manage, (req) => saveType(req.user, idParam.parse(req.params).id, typeInput.parse(req.body)));
  app.post('/leave/adjustments', manage, (req) => adjustBalance(req.user, adjustmentInput.parse(req.body)));
  app.get('/holidays', async (req) => {
    const policy = await loadPolicy(req.user.organizationId);
    const { year } = z.object({ year: z.coerce.number().int().min(2000).max(2100).default(localDate(policy.timezone).getUTCFullYear()) }).parse(req.query);
    return listHolidays(req.user.organizationId, year);
  });
  app.post('/holidays', manage, async (req, reply) => reply.status(201).send(await addHoliday(req.user, holidayInput.parse(req.body))));
  app.delete('/holidays/:id', manage, async (req, reply) => {
    await removeHoliday(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });

  // Working-time policy: readable by everyone (it explains their own records), changed by people operations.
  app.get('/work-policy', (req) => loadPolicy(req.user.organizationId));
  app.put('/work-policy', { preHandler: requirePermission('attendance:manage') }, async (req) => {
    const value = policyInput.parse(req.body);
    await db.organizationSetting.upsert({ where: { organizationId_key: { organizationId: req.user.organizationId, key: POLICY_KEY } }, update: { value }, create: { organizationId: req.user.organizationId, key: POLICY_KEY, value } });
    await audit(req.user, { action: 'policy.updated', entityType: 'OrganizationSetting', entityId: POLICY_KEY, summary: 'Updated the working-time policy' });
    return loadPolicy(req.user.organizationId);
  });
}
