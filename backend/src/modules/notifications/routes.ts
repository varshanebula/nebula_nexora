import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../shared/db.js';
import { notFound } from '../../shared/errors.js';

const listQuery = z.object({
  unread: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export async function notificationRoutes(app: FastifyInstance) {
  // A user only ever sees their own notifications.
  app.get('/notifications', async (req) => {
    const { unread, page, pageSize } = listQuery.parse(req.query);
    const where = { userId: req.user.id, ...(unread === 'true' ? { readAt: null } : {}) };
    const [items, total, unreadCount] = await Promise.all([
      db.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { id: true, type: true, title: true, body: true, link: true, readAt: true, createdAt: true },
      }),
      db.notification.count({ where }),
      db.notification.count({ where: { userId: req.user.id, readAt: null } }),
    ]);
    return { items, total, page, pageSize, unreadCount };
  });

  app.post('/notifications/:id/read', async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const { count } = await db.notification.updateMany({
      where: { id, userId: req.user.id, readAt: null },
      data: { readAt: new Date() },
    });
    if (count === 0 && !(await db.notification.findFirst({ where: { id, userId: req.user.id } }))) {
      throw notFound('Notification');
    }
    return { ok: true };
  });

  app.post('/notifications/read-all', async (req) => {
    const { count } = await db.notification.updateMany({
      where: { userId: req.user.id, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true, count };
  });
}
