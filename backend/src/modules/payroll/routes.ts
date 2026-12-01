import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { settingsInput } from './calc.js';
import {
  addAdjustment, addLoan, adjustmentInput, cancelAdjustment, cancelLoan, createRun, decideRun, deleteRun, getPayslip, getRun, getSalary, listAdjustments, listLoans, listRuns, listSalaries,
  ctcInput, fromCtc, loadSettings, loanInput, markPaid, monthString, myPay, previewInput, previewSalary, recalculateRun, runDecision, withdrawRun, salaryInput, saveSettings, setSalary, submitRun,
} from './service.js';
import { confirmRule, decideRule, listStates, locationInput, proposeRule, ruleDecision, ruleInput, saveLocation, withdrawRule } from './statutory.js';

/**
 * Payroll routes.
 *   payroll:view     see salaries, runs and payslips
 *   payroll:prepare  change salaries, adjustments and loans; calculate, submit and record payment
 *   payroll:approve  approve a run prepared by someone else; change the rates
 * Your own pay (`/payroll/me`, your own payslips and salary) needs no capability.
 */
export async function payrollRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  const view = { preHandler: requirePermission('payroll:view') };
  const prepare = { preHandler: requirePermission('payroll:prepare') };
  const approve = { preHandler: requirePermission('payroll:approve') };

  app.get('/payroll/me', (req) => myPay(req.user));
  app.get('/payroll/payslips/:id', (req) => getPayslip(req.user, idParam.parse(req.params).id));

  app.get('/payroll/settings', view, (req) => loadSettings(req.user.organizationId));
  app.put('/payroll/settings', approve, (req) => saveSettings(req.user, settingsInput.parse(req.body)));

  app.get('/payroll/salaries', view, (req) => listSalaries(req.user));
  app.post('/payroll/salaries/preview', prepare, (req) => previewSalary(req.user, previewInput.parse(req.body)));
  app.post('/payroll/salaries/from-ctc', prepare, (req) => fromCtc(req.user, ctcInput.parse(req.body)));

  // Rules by state. Payroll proposes, an administrator who did not propose approves.
  app.get('/payroll/states', view, (req) => listStates(req.user));
  app.put('/payroll/locations', approve, (req) => saveLocation(req.user, locationInput.parse(req.body)));
  app.post('/payroll/states/rules', prepare, async (req, reply) => reply.status(201).send(await proposeRule(req.user, ruleInput.parse(req.body))));
  app.post('/payroll/states/rules/:id/decide', approve, (req) => decideRule(req.user, idParam.parse(req.params).id, ruleDecision.parse(req.body)));
  app.post('/payroll/states/rules/:id/withdraw', prepare, (req) => withdrawRule(req.user, idParam.parse(req.params).id));
  app.post('/payroll/states/rules/:id/confirm', approve, (req) => confirmRule(req.user, idParam.parse(req.params).id, z.object({ note: z.string().trim().min(5, 'Say who checked the figures, or against what.').max(300) }).parse(req.body).note));
  // Scoped in the service: your own, or anyone's with payroll:view.
  app.get('/payroll/salaries/:id', (req) => getSalary(req.user, idParam.parse(req.params).id));
  app.post('/payroll/salaries/:id', prepare, (req) => setSalary(req.user, idParam.parse(req.params).id, salaryInput.parse(req.body)));

  app.get('/payroll/adjustments', view, (req) => listAdjustments(req.user));
  app.post('/payroll/adjustments', prepare, async (req, reply) => reply.status(201).send(await addAdjustment(req.user, adjustmentInput.parse(req.body))));
  app.post('/payroll/adjustments/:id/cancel', prepare, (req) => cancelAdjustment(req.user, idParam.parse(req.params).id));
  app.get('/payroll/loans', view, (req) => listLoans(req.user));
  app.post('/payroll/loans', prepare, async (req, reply) => reply.status(201).send(await addLoan(req.user, loanInput.parse(req.body))));
  app.post('/payroll/loans/:id/cancel', prepare, (req) => cancelLoan(req.user, idParam.parse(req.params).id, z.object({ reason: z.string().trim().min(5, 'Say why deductions are stopping.').max(200) }).parse(req.body).reason));

  app.get('/payroll/runs', view, (req) => listRuns(req.user));
  app.post('/payroll/runs', prepare, async (req, reply) => reply.status(201).send(await createRun(req.user, z.object({ month: monthString }).parse(req.body).month)));
  app.get('/payroll/runs/:id', view, (req) => getRun(req.user, idParam.parse(req.params).id));
  app.post('/payroll/runs/:id/recalculate', prepare, (req) => recalculateRun(req.user, idParam.parse(req.params).id));
  app.post('/payroll/runs/:id/submit', prepare, (req) => submitRun(req.user, idParam.parse(req.params).id));
  app.post('/payroll/runs/:id/withdraw', prepare, (req) => withdrawRun(req.user, idParam.parse(req.params).id));
  app.post('/payroll/runs/:id/decide', approve, (req) => decideRun(req.user, idParam.parse(req.params).id, runDecision.parse(req.body)));
  app.post('/payroll/runs/:id/paid', prepare, (req) => markPaid(req.user, idParam.parse(req.params).id, z.object({ reference: z.string().trim().min(3, 'Enter the bank or batch reference.').max(80) }).parse(req.body).reference));
  app.delete('/payroll/runs/:id', prepare, async (req, reply) => {
    await deleteRun(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });
}
