import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../src/config/env';
import {
  ConsoleEmailProvider,
  NoopEmailProvider,
  getEmailProvider,
  type EmailMessage,
} from '../../src/modules/notifications/email.provider';
import { RecordingEmailProvider, failingEmailProvider } from '../helpers/email';

const PROVIDER_PATH = 'src/modules/notifications/email.provider.ts';

/** Resolved from the working directory so the test passes from `backend/` or the repo root. */
function readProviderSource(): string {
  const candidates = [
    join(process.cwd(), PROVIDER_PATH),
    join(process.cwd(), 'backend', PROVIDER_PATH),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`Could not locate ${PROVIDER_PATH} from ${process.cwd()}`);
  return readFileSync(found, 'utf8');
}

const message: EmailMessage = {
  to: 'mulder@example.com',
  from: env.EMAIL_FROM,
  subject: '[APOLLO] Assigned to you: Login button does nothing',
  text: `Hi Fox Mulder,\n\nDana Scully assigned this issue to you.\n\n${env.APP_BASE_URL}/issues/cissue0000000000000000001`,
  html: '<p>Hi Fox Mulder,</p>',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('local email providers cannot reach the network', () => {
  it('ConsoleEmailProvider resolves without performing a fetch', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('network access is not allowed in a local provider'));

    const provider = new ConsoleEmailProvider();
    await expect(provider.send(message)).resolves.toBeUndefined();

    expect(provider.name).toBe('console');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('NoopEmailProvider resolves without performing a fetch', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('network access is not allowed in a local provider'));

    const provider = new NoopEmailProvider();
    await expect(provider.send(message)).resolves.toBeUndefined();

    expect(provider.name).toBe('noop');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  /**
   * Structural proof rather than a behavioural one: the module imports only the project's own
   * config and logger, so there is no client, socket or request API in scope for it to use.
   * A future real provider will fail this test, which is exactly when the review conversation
   * about outbound mail should happen.
   */
  it('the provider module imports nothing but local project modules', () => {
    const source = readProviderSource();
    const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1] ?? '');

    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) {
      expect(specifier.startsWith('.')).toBe(true);
    }
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/\bnew\s+(?:WebSocket|XMLHttpRequest)\b/);
  });
});

describe('getEmailProvider', () => {
  it('resolves the provider named by EMAIL_PROVIDER', () => {
    expect(getEmailProvider().name).toBe(env.EMAIL_PROVIDER);
  });

  it('memoises one instance for the process', () => {
    expect(getEmailProvider()).toBe(getEmailProvider());
  });
});

describe('RecordingEmailProvider (test helper)', () => {
  it('records sent messages in order', async () => {
    const provider = new RecordingEmailProvider();

    await provider.send(message);
    await provider.send({ ...message, subject: 'second' });

    expect(provider.name).toBe('recording');
    expect(provider.sent).toHaveLength(2);
    expect(provider.subjects).toEqual([message.subject, 'second']);
  });

  it('records the attempt but not a send when configured to fail', async () => {
    const provider = failingEmailProvider('provider exploded');

    await expect(provider.send(message)).rejects.toThrow('provider exploded');

    expect(provider.attempted).toHaveLength(1);
    expect(provider.sent).toHaveLength(0);
  });
});
