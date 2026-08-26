import type { EmailMessage, EmailProvider } from '../../src/modules/notifications/email.provider';

/**
 * Test double for the email transport. Injected through the processor's `provider` option, so
 * no global has to be swapped and two tests can never see each other's messages.
 *
 * `attempted` records every call, `sent` only the calls that succeeded — which is the
 * distinction failure-path tests need: a rejecting provider must still not leave the outbox
 * row marked SENT.
 */
export class RecordingEmailProvider implements EmailProvider {
  readonly name: string;
  readonly sent: EmailMessage[] = [];
  readonly attempted: EmailMessage[] = [];

  private readonly failWith: Error | undefined;

  constructor(options: { name?: string; failWith?: Error } = {}) {
    this.name = options.name ?? 'recording';
    this.failWith = options.failWith;
  }

  send(message: EmailMessage): Promise<void> {
    this.attempted.push(message);
    if (this.failWith) return Promise.reject(this.failWith);
    this.sent.push(message);
    return Promise.resolve();
  }

  /** Convenience for assertions: the subjects actually delivered, in order. */
  get subjects(): string[] {
    return this.sent.map((message) => message.subject);
  }
}

/** A provider whose every send rejects, for retry / FAILED-transition tests. */
export function failingEmailProvider(message = 'email provider unavailable'): RecordingEmailProvider {
  return new RecordingEmailProvider({ name: 'failing', failWith: new Error(message) });
}
