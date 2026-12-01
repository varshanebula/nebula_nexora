import { config } from '../config.js';

/**
 * Email abstraction. Core flows never depend on it: in-app notifications are
 * the source of truth and email is a best-effort copy.
 *
 *   EMAIL_PROVIDER=none  (default) nothing is sent
 *   EMAIL_PROVIDER=log   messages are written to the server log (development)
 *
 * A real provider (SMTP, SES) implements `EmailProvider` and is selected here.
 */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

const providers: Record<string, EmailProvider | null> = {
  none: null,
  log: {
    async send(m) {
      // Subject only — bodies may contain HR details and stay out of logs.
      console.log(`[email:log] to=${m.to} subject="${m.subject}"`);
    },
  },
};

const provider = providers[config.EMAIL_PROVIDER] ?? null;
export const emailEnabled = provider !== null;

/** Sends without throwing. Returns whether the provider accepted the message. */
export async function sendEmail(message: EmailMessage): Promise<boolean> {
  if (!provider) return false;
  try {
    await provider.send(message);
    return true;
  } catch (err) {
    console.error('[email] delivery failed:', err instanceof Error ? err.message : 'unknown error');
    return false;
  }
}
