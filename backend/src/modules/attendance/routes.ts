import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  cancelCorrection, clockIn, clockOut, correctionDecision, correctionInput, correctionsQuery, decideCorrection, employeeAttendance,
  listCorrections, monthQuery, myAttendance, requestCorrection, teamDay, teamQuery,
} from './service.js';

/** Attendance routes. Who may see or decide what is enforced in the service. */
export async function attendanceRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });

  app.get('/attendance/me', (req) => myAttendance(req.user, monthQuery.parse(req.query)));
  app.post('/attendance/clock-in', (req) => clockIn(req.user));
  app.post('/attendance/clock-out', (req) => clockOut(req.user));
  app.get('/attendance/team', (req) => teamDay(req.user, teamQuery.parse(req.query)));
  app.get('/attendance/employees/:id', (req) => employeeAttendance(req.user, idParam.parse(req.params).id, monthQuery.parse(req.query)));

  app.get('/attendance/corrections', (req) => listCorrections(req.user, correctionsQuery.parse(req.query)));
  app.post('/attendance/corrections', async (req, reply) => reply.status(201).send(await requestCorrection(req.user, correctionInput.parse(req.body))));
  app.post('/attendance/corrections/:id/decide', (req) => decideCorrection(req.user, idParam.parse(req.params).id, correctionDecision.parse(req.body)));
  app.post('/attendance/corrections/:id/cancel', async (req, reply) => {
    await cancelCorrection(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });
}
