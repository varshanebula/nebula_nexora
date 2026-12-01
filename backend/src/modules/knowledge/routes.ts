import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { answersSchema } from './structure.js';
import {
  approveKnowledge, captureOptions, confirmKnowledge, createInput, createKnowledge, deleteKnowledge, getKnowledge, listKnowledge, listQuery,
  returnKnowledge, setSuccessor, structureKnowledge, updateAnswers, updateContent, validateKnowledge,
} from './service.js';

const updateInput = createInput.pick({ title: true, type: true }).extend({ answers: answersSchema });

/** Who may take each step is decided in the service from the person's relation to the item. */
export async function knowledgeRoutes(app: FastifyInstance) {
  const id = (req: { params: unknown }) => z.object({ id: z.string() }).parse(req.params).id;

  app.get('/knowledge', (req) => listKnowledge(req.user, listQuery.parse(req.query)));
  app.get('/knowledge/options', (req) => captureOptions(req.user, z.object({ ownerId: z.string().optional() }).parse(req.query).ownerId ?? null));
  app.get('/knowledge/:id', (req) => getKnowledge(req.user, id(req)));
  app.post('/knowledge', async (req, reply) => reply.status(201).send(await createKnowledge(req.user, createInput.parse(req.body))));
  app.put('/knowledge/:id', (req) => updateAnswers(req.user, id(req), updateInput.parse(req.body)));
  app.delete('/knowledge/:id', async (req, reply) => {
    await deleteKnowledge(req.user, id(req));
    return reply.status(204).send();
  });

  app.post('/knowledge/:id/structure', (req) => structureKnowledge(req.user, id(req)));
  app.put('/knowledge/:id/content', (req) => updateContent(req.user, id(req), req.body));
  app.put('/knowledge/:id/successor', (req) => setSuccessor(req.user, id(req), z.object({ successorId: z.string().nullable() }).parse(req.body).successorId));
  app.post('/knowledge/:id/approve', (req) => approveKnowledge(req.user, id(req)));
  app.post('/knowledge/:id/validate', (req) => validateKnowledge(req.user, id(req)));
  app.post('/knowledge/:id/return', (req) => returnKnowledge(req.user, id(req), z.object({ note: z.string().trim().min(5, 'Say what is unclear or missing.').max(1000) }).parse(req.body).note));
  app.post('/knowledge/:id/confirm', (req) => confirmKnowledge(req.user, id(req)));
}
