import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { config } from './config.js';
import { accessRoutes } from './modules/access/routes.js';
import { accountRoutes } from './modules/account/routes.js';
import { policyRoutes } from './modules/policies/routes.js';
import { settingsRoutes } from './modules/settings/routes.js';
import { aiRoutes } from './modules/ai/routes.js';
import { analyticsRoutes } from './modules/analytics/routes.js';
import { attendanceRoutes } from './modules/attendance/routes.js';
import { inviteRoutes, publicInviteRoutes } from './modules/auth/invites.js';
import { authRoutes } from './modules/auth/routes.js';
import { detailRoutes } from './modules/details/routes.js';
import { dashboardRoutes } from './modules/dashboard/routes.js';
import { documentRoutes } from './modules/documents/routes.js';
import { employeeRoutes } from './modules/employees/routes.js';
import { expenseRoutes } from './modules/expenses/service.js';
import { helpdeskRoutes } from './modules/helpdesk/service.js';
import { performanceRoutes } from './modules/performance/service.js';
import { knowledgeRoutes } from './modules/knowledge/routes.js';
import { leaveRoutes } from './modules/leave/routes.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { onboardingRoutes } from './modules/onboarding/routes.js';
import { payrollRoutes } from './modules/payroll/routes.js';
import { resignationRoutes } from './modules/resignations/routes.js';
import { moduleGate } from './shared/modules.js';
import { settlementRoutes } from './modules/payroll/settlement.js';
import { portalRoutes } from './modules/portal/routes.js';
import { projectRoutes } from './modules/projects/routes.js';
import { timesheetRoutes } from './modules/timesheets/routes.js';
import { responsibilityRoutes } from './modules/responsibilities/routes.js';
import { impactRoutes } from './modules/transitions/impact.js';
import { transitionRoutes } from './modules/transitions/routes.js';
import { templateRoutes } from './modules/workflow/templates.js';
import { authenticate, checkOrigin } from './shared/auth.js';
import { db } from './shared/db.js';
import { errorHandler } from './shared/errors.js';

export async function buildApp() {
  const app = Fastify({
    // The frontend proxies requests, so the client IP arrives in X-Forwarded-For.
    trustProxy: true,
    logger: {
      level: config.isProduction ? 'info' : 'warn',
      // Credentials never reach the logs.
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    },
  });

  await app.register(helmet);
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5 } });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }),
  );
  app.addHook('onRequest', checkOrigin);

  app.get('/api/health', async () => {
    await db.$queryRaw`SELECT 1`;
    return { status: 'ok' };
  });

  await app.register(
    async (api) => {
      // Public: login / logout / me (me authenticates itself).
      await api.register(authRoutes);
      await api.register(publicInviteRoutes);

      // Everything else requires a session. Authorisation is per route.
      await api.register(async (secured) => {
        secured.addHook('preHandler', authenticate);
        // After sign-in is known: a module the organisation has switched off answers "not found".
        secured.addHook('preHandler', moduleGate);
        await secured.register(dashboardRoutes);
        await secured.register(employeeRoutes);
        await secured.register(notificationRoutes);
        await secured.register(transitionRoutes);
        await secured.register(templateRoutes);
        await secured.register(onboardingRoutes);
        await secured.register(documentRoutes);
        await secured.register(impactRoutes);
        await secured.register(responsibilityRoutes);
        await secured.register(accessRoutes);
        await secured.register(detailRoutes);
        await secured.register(knowledgeRoutes);
        await secured.register(aiRoutes);
        await secured.register(analyticsRoutes);
        await secured.register(leaveRoutes);
        await secured.register(attendanceRoutes);
        await secured.register(projectRoutes);
        await secured.register(timesheetRoutes);
        await secured.register(payrollRoutes);
        await secured.register(settlementRoutes);
        await secured.register(expenseRoutes);
        await secured.register(helpdeskRoutes);
        await secured.register(performanceRoutes);
        await secured.register(resignationRoutes);
        await secured.register(accountRoutes);
        await secured.register(settingsRoutes);
        await secured.register(policyRoutes);
        await secured.register(portalRoutes);
        await secured.register(inviteRoutes);
      });
    },
    { prefix: '/api' },
  );

  return app;
}
