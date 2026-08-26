import { buildApp } from './app';
import { env } from './config/env';
import { logger } from './lib/logger';
import { startNotificationProcessor } from './modules/notifications/notifications.worker';

const app = buildApp();

/**
 * Outbox delivery runs in this process by default (docs/02 §17). It is scheduling only —
 * `buildApp()` stays free of it so Supertest never starts a background timer, and a
 * deployment that prefers an external scheduler sets `NOTIFICATIONS_POLL_INTERVAL_MS=0`
 * and runs `npm run notifications:drain` instead.
 */
const stopNotifications = startNotificationProcessor();

const server = app.listen(env.PORT, () => {
  logger.info(`IssueHub API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

// Railway stops a container with SIGTERM; stop claiming new work before the socket closes.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info(`received ${signal}, shutting down`);
    stopNotifications();
    server.close(() => process.exit(0));
  });
}
