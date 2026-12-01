import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import {
  approvalsQuery, decideSheet, decisionInput, getSheet, listApprovals, myOverview, myWeek, recallWeek, reopenSheet, saveInput, saveWeek, submitWeek, utilisation, utilisationQuery, weekQuery,
} from './service.js';

/** Timesheet routes. Your own week needs no capability; deciding and utilisation are scoped in the service. */
export async function timesheetRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const weekBody = z.object({ weekStart: z.iso.date() });

  app.get('/timesheets/overview', (req) => myOverview(req.user));
  app.get('/timesheets/week', (req) => myWeek(req.user, weekQuery.parse(req.query)));
  app.put('/timesheets/week', (req) => saveWeek(req.user, saveInput.parse(req.body)));
  app.post('/timesheets/week/submit', (req) => submitWeek(req.user, weekBody.parse(req.body).weekStart));
  app.post('/timesheets/week/recall', (req) => recallWeek(req.user, weekBody.parse(req.body).weekStart));

  app.get('/timesheets/approvals', (req) => listApprovals(req.user, approvalsQuery.parse(req.query)));
  app.get('/timesheets/:id', (req) => getSheet(req.user, idParam.parse(req.params).id));
  app.post('/timesheets/:id/decide', (req) => decideSheet(req.user, idParam.parse(req.params).id, decisionInput.parse(req.body)));
  app.post('/timesheets/:id/reopen', { preHandler: requirePermission('timesheets:manage') }, (req) =>
    reopenSheet(req.user, idParam.parse(req.params).id, z.object({ reason: z.string().trim().min(5, 'Say why this week is being reopened.').max(300) }).parse(req.body).reason));

  app.get('/utilisation', (req) => utilisation(req.user, utilisationQuery.parse(req.query)));
}
