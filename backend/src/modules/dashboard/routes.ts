import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../shared/db.js';
import { employeeScope } from '../../shared/scope.js';
import { getDashboard } from './service.js';

const searchQuery = z.object({ q: z.string().trim().min(1).max(80) });

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/dashboard', (req) => getDashboard(req.user));

  /** Global search (top bar). Scoped to what the user may see. */
  app.get('/search', async (req) => {
    const { q } = searchQuery.parse(req.query);
    const contains = { contains: q, mode: 'insensitive' as const };
    const employees = await db.employee.findMany({
      where: {
        AND: [
          await employeeScope(req.user),
          { OR: [{ fullName: contains }, { email: contains }, { employeeCode: contains }, { jobTitle: contains }] },
        ],
      },
      select: { id: true, fullName: true, jobTitle: true, avatarUrl: true, employeeCode: true, department: { select: { name: true } } },
      orderBy: { fullName: 'asc' },
      take: 8,
    });
    return {
      employees: employees.map((e) => ({ ...e, department: e.department?.name ?? null })),
    };
  });
}
