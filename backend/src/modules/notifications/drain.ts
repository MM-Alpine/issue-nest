import { logger } from '../../lib/logger';
import { prisma } from '../../lib/prisma';
import { processPendingNotifications } from './notifications.processor';

/**
 * One-shot outbox drain. Processes a single batch and exits, so the outbox can be flushed
 * from a shell, a cron entry or a deploy step without running the interval worker
 * (`NOTIFICATIONS_POLL_INTERVAL_MS=0`).
 *
 * Exits non-zero only when the pass itself throws. Individual notifications that fail are a
 * normal, recorded outcome — the row keeps its state and is retried or parked — not a
 * failure of the command.
 */
async function main(): Promise<void> {
  const result = await processPendingNotifications();
  logger.info(
    `notification drain: claimed=${result.claimed} sent=${result.sent} ` +
      `failed=${result.failed} cancelled=${result.cancelled} retrying=${result.retrying}`,
  );
}

void main()
  .catch((error: unknown) => {
    logger.error('notification drain failed', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
