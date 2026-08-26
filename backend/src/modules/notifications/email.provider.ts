import { env } from '../../config/env';
import { logger } from '../../lib/logger';

/**
 * The email transport boundary.
 *
 * Both implementations here are local/CI only and are deliberately incapable of delivering
 * mail off the machine: this module imports nothing but the project's own config and logger,
 * so there is no client, no socket and no outbound request anywhere in the delivery path.
 * A real provider would arrive as a new `EMAIL_PROVIDER` variant reading its credentials
 * from the environment, and is out of scope for this assignment (docs/01 §6.1).
 */

export interface EmailMessage {
  to: string;
  from: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<void>;
}

/** The deep link the body carries, for the console summary. Absent rather than guessed. */
function summariseLink(text: string): string {
  const match = /https?:\/\/\S+/.exec(text);
  return match ? match[0] : '(no link)';
}

/**
 * Masks the local part of an address: `ravi.menon@example.com` → `r***@example.com`.
 *
 * Enough for a developer to tell which of their seeded users was notified, without writing
 * a list of real email addresses into a terminal scrollback or a log aggregator. The log is
 * a debugging aid, not a delivery record.
 */
function maskAddress(address: string): string {
  const at = address.lastIndexOf('@');
  if (at <= 0) return '***';
  return `${address.slice(0, 1)}***${address.slice(at)}`;
}

/**
 * Prints a one-line summary to the server log: masked recipient, subject and the plain deep
 * link only — never the rendered body, so a shared terminal or a log aggregator never
 * becomes a copy of everyone's notifications.
 */
export class ConsoleEmailProvider implements EmailProvider {
  readonly name = 'console';

  send(message: EmailMessage): Promise<void> {
    logger.info(
      `email[console] to=${maskAddress(message.to)} subject="${message.subject}" link=${summariseLink(
        message.text,
      )}`,
    );
    return Promise.resolve();
  }
}

/** Discards the message. Used where even a log line is noise (CI, integration tests). */
export class NoopEmailProvider implements EmailProvider {
  readonly name = 'noop';

  send(_message: EmailMessage): Promise<void> {
    return Promise.resolve();
  }
}

/** Memoised so the whole process shares one provider instance. */
let cached: EmailProvider | undefined;

export function getEmailProvider(): EmailProvider {
  if (cached) return cached;

  const configured = env.EMAIL_PROVIDER;
  switch (configured) {
    case 'console':
      cached = new ConsoleEmailProvider();
      break;
    case 'noop':
      cached = new NoopEmailProvider();
      break;
    default: {
      // A new EMAIL_PROVIDER variant must be handled here or typecheck fails.
      const unreachable: never = configured;
      throw new Error(`Unsupported EMAIL_PROVIDER: ${String(unreachable)}`);
    }
  }
  return cached;
}
