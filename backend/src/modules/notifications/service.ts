import type { NotificationType, Prisma, PrismaClient, TransitionType } from '@prisma/client';
import { config } from '../../config.js';
import { db } from '../../shared/db.js';
import { emailEnabled, sendEmail } from '../../shared/email.js';

type Client = PrismaClient | Prisma.TransactionClient;

export interface NewNotification {
  userId: string;
  type: NotificationType;
  title: string;
  body?: string;
  /** In-app path, e.g. /onboarding/abc */
  link?: string;
  /** Makes a scheduled reminder idempotent. */
  dedupeKey?: string;
}

/** In-app page for a transition case. */
export const caseLink = (type: TransitionType, id: string) =>
  type === 'ONBOARDING' ? `/onboarding/${id}` : `/transitions/${id}`;

// Only decisions and blockers are worth an email; everything else stays in-app.
const EMAILED: NotificationType[] = ['APPROVAL_REQUIRED', 'TRANSITION_BLOCKED', 'TASK_ASSIGNED'];

/** Creates in-app notifications. Entries without a recipient are dropped; duplicates of a dedupeKey are skipped. */
export async function notify(organizationId: string, items: (NewNotification | null)[], client: Client = db) {
  const data = items.filter((i): i is NewNotification => i !== null).map((i) => ({ ...i, organizationId }));
  if (!data.length) return;
  await client.notification.createMany({ data, skipDuplicates: true });

  const toEmail = data.filter((d) => EMAILED.includes(d.type) && !d.dedupeKey);
  if (emailEnabled && toEmail.length) {
    // After the response, outside any transaction, and never fatal.
    setImmediate(() => void emailCopies(organizationId, toEmail).catch(() => {}));
  }
}

/** At most one email per recipient per event, and only if the organisation switched email on. */
async function emailCopies(organizationId: string, items: NewNotification[]) {
  const setting = await db.organizationSetting.findUnique({
    where: { organizationId_key: { organizationId, key: 'notifications.email' } },
  });
  if (!(setting?.value as { enabled?: boolean } | null)?.enabled) return;

  const first = new Map<string, NewNotification>();
  for (const i of items) if (!first.has(i.userId)) first.set(i.userId, i);
  const users = await db.user.findMany({ where: { id: { in: [...first.keys()] }, isActive: true }, select: { id: true, email: true } });
  const origin = config.appOrigins[0];
  for (const u of users) {
    const n = first.get(u.id)!;
    await sendEmail({ to: u.email, subject: n.title, text: `${n.body ?? ''}\n\n${n.link ? origin + n.link : origin}`.trim() });
  }
}
