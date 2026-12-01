import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from './db.js';

type Client = PrismaClient | Prisma.TransactionClient;

/** Who did it. An AuthUser fits; pass `id: null` for system actions. */
interface Actor {
  organizationId: string;
  id: string | null;
}

interface AuditEntry {
  action: string; // e.g. "employee.created"
  entityType: string;
  entityId: string;
  /** Human-readable, shown in activity feeds. Must not contain sensitive values. */
  summary: string;
  employeeId?: string | null;
  transitionCaseId?: string | null;
  metadata?: Prisma.InputJsonValue;
}

/** Appends to the audit trail. Pass the transaction client to keep it atomic with the change. */
export function audit(actor: Actor, entry: AuditEntry, client: Client = db) {
  return client.activityLog.create({
    data: { organizationId: actor.organizationId, actorId: actor.id, ...entry },
  });
}
