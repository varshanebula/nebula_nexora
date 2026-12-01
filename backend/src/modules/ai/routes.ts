import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../shared/auth.js';
import { taskForReminder } from '../workflow/tasks.js';
import { aiInfo } from './provider.js';
import { chat, chatInput, deleteConversation, draftReminder, getConversation, listConversations, suggestTasks, suggestTasksInput } from './service.js';

/**
 * AI routes. Each one authorises first and gathers context through the same
 * scoped services as the rest of the app. None of them changes any record
 * other than the user's own conversation history.
 */
export async function aiRoutes(app: FastifyInstance) {
  const idParam = z.object({ id: z.string() });
  // Model calls cost money and quota; keep any one client well below the provider's limits.
  const limited = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

  /** Lets the interface hide AI features when no provider is configured. Never exposes the key. */
  app.get('/ai/status', async () => aiInfo());

  app.post('/ai/chat', limited, (req) => chat(req.user, chatInput.parse(req.body)));
  app.get('/ai/conversations', (req) => listConversations(req.user));
  app.get('/ai/conversations/:id', (req) => getConversation(req.user, idParam.parse(req.params).id));
  app.delete('/ai/conversations/:id', async (req, reply) => {
    await deleteConversation(req.user, idParam.parse(req.params).id);
    return reply.status(204).send();
  });

  app.post('/ai/suggest-tasks', { ...limited, preHandler: requirePermission('templates:manage') }, (req) => suggestTasks(req.user, suggestTasksInput.parse(req.body)));

  /** Drafts the wording only. Sending is a separate, human step (POST /tasks/:id/remind). */
  app.post('/ai/draft-reminder/:id', { ...limited, preHandler: requirePermission('transitions:create') }, async (req) => draftReminder(req.user, await taskForReminder(req.user, idParam.parse(req.params).id)));
}
