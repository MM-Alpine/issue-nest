import { env, isTest } from '../../config/env';
import { logger } from '../../lib/logger';
import { processPendingNotifications } from './notifications.processor';

/**
 * In-process scheduling for outbox delivery. Deliberately the simplest thing that works:
 * docs/02 §1 rules out a queue or a scheduler dependency, and the processor is already safe
 * to run concurrently, so an interval that skips overlapping ticks is sufficient.
 *
 * Disabled entirely under test and whenever `NOTIFICATIONS_POLL_INTERVAL_MS` is `0` — tests
 * drive `processPendingNotifications` directly, and a deployment that prefers an external
 * scheduler sets `0` and runs the one-shot `drain` entry point instead.
 */
export function startNotificationProcessor(): () => void {
  const intervalMs = env.NOTIFICATIONS_POLL_INTERVAL_MS;
  if (isTest || intervalMs <= 0) return () => undefined;

  let inFlight = false;

  const tick = async (): Promise<void> => {
    // A slow pass must not stack up behind itself.
    if (inFlight) return;
    inFlight = true;
    try {
      const result = await processPendingNotifications();
      if (result.claimed > 0) {
        logger.info(
          `notifications: claimed=${result.claimed} sent=${result.sent} ` +
            `failed=${result.failed} cancelled=${result.cancelled} retrying=${result.retrying}`,
        );
      }
    } catch (error) {
      // Never an unhandled rejection: a failed pass is logged and the next tick tries again.
      logger.error('notification processor pass failed', error);
    } finally {
      inFlight = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  // Unreferenced so a pending timer can never keep the process alive.
  timer.unref();

  logger.info(`notification processor started (every ${intervalMs}ms)`);
  return () => clearInterval(timer);
}
