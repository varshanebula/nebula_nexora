import { buildApp } from './app.js';
import { config } from './config.js';
import { startReminderSweep } from './modules/notifications/sweep.js';
import { db } from './shared/db.js';

const app = await buildApp();

const shutdown = async () => {
  await app.close();
  await db.$disconnect();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

try {
  await app.listen({ port: config.PORT, host: config.HOST });
  console.log(`NEXORA API listening on http://${config.HOST}:${config.PORT}`);
  // Expired sessions are useless; clear them on boot.
  await db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  startReminderSweep();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
