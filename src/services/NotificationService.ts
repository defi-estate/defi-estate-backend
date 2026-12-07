import { and, asc, eq, lte, sql } from 'drizzle-orm';
import type { Database } from '../db';
import { notifications, users, type NotificationRow } from '../db/schema';

export type NotificationType = 'kyc_decision' | 'yield_available';

export interface NotificationInput {
  /** Recipient's Stellar public key. */
  recipient: string;
  type: NotificationType;
  payload: Record<string, unknown>;
}

/** Write side of the outbox, used by request handlers. */
export interface NotificationQueue {
  enqueue(input: NotificationInput): Promise<void>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 60_000;

/** Exponential backoff: 1m, 2m, 4m, 8m, ... */
export function backoffDelayMs(attempts: number): number {
  return BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1);
}

/** Sends through the Resend HTTP API, so no SDK dependency is needed. */
export class ResendEmailProvider implements EmailProvider {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const response = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ from: this.from, ...message }),
    });
    if (!response.ok) {
      throw new Error(`Resend responded ${response.status}`);
    }
  }
}

/** Logs the subject line instead of sending, for local development. */
export class LogEmailProvider implements EmailProvider {
  async send(message: EmailMessage): Promise<void> {
    console.info(`[email] to=${message.to} subject="${message.subject}"`);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderNotification(
  to: string,
  type: string,
  payload: Record<string, unknown>,
): EmailMessage {
  let subject = 'You have a new notification';
  let text = 'You have a new notification on defi-estate.';

  if (type === 'kyc_decision') {
    const approved = payload.decision === 'approved';
    subject = approved ? 'Your KYC has been approved' : 'Your KYC review is complete';
    text = approved
      ? 'Your identity verification has been approved. You can now invest.'
      : `Your identity verification was not approved.${
          typeof payload.notes === 'string' && payload.notes ? ` Reason: ${payload.notes}` : ''
        }`;
  } else if (type === 'yield_available') {
    subject = 'New yield is ready to claim';
    text = `You have ${String(payload.amount)} of yield ready to claim for ${String(payload.period)}.`;
  }

  return { to, subject, text, html: `<p>${escapeHtml(text)}</p>` };
}

export class DrizzleNotificationService implements NotificationQueue {
  constructor(
    private readonly db: Database,
    private readonly provider: EmailProvider,
    private readonly logger: Pick<Console, 'warn' | 'error'> = console,
  ) {}

  async enqueue(input: NotificationInput): Promise<void> {
    await this.db.insert(notifications).values(input);
  }

  /**
   * Sends due notifications. Rows are locked with SKIP LOCKED so several
   * workers can drain the outbox concurrently. Returns how many were sent.
   */
  async processPending(limit = 50): Promise<number> {
    return this.db.transaction(async (tx) => {
      const due = await tx
        .select({ notification: notifications, email: users.email })
        .from(notifications)
        .leftJoin(users, eq(users.publicKey, notifications.recipient))
        .where(
          and(eq(notifications.status, 'pending'), lte(notifications.nextAttemptAt, new Date())),
        )
        .orderBy(asc(notifications.nextAttemptAt))
        .limit(limit)
        .for('update', { of: notifications, skipLocked: true });

      let sent = 0;
      for (const { notification, email } of due) {
        try {
          if (!email) throw new Error('Recipient has no email address');
          await this.provider.send(
            renderNotification(email, notification.type, notification.payload),
          );
          await tx
            .update(notifications)
            .set({ status: 'sent', sentAt: new Date(), lastError: null, updatedAt: new Date() })
            .where(eq(notifications.id, notification.id));
          sent += 1;
        } catch (error) {
          await this.recordFailure(tx, notification, error);
        }
      }
      return sent;
    });
  }

  private async recordFailure(
    tx: Pick<Database, 'update'>,
    row: NotificationRow,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const attempts = row.attempts + 1;
    const failed = attempts >= MAX_ATTEMPTS;
    await tx
      .update(notifications)
      .set({
        attempts,
        lastError: message,
        status: failed ? 'failed' : 'pending',
        nextAttemptAt: failed
          ? row.nextAttemptAt
          : sql`now() + make_interval(secs => ${backoffDelayMs(attempts) / 1000})`,
        updatedAt: new Date(),
      })
      .where(eq(notifications.id, row.id));
    if (failed) {
      this.logger.error(`notification ${row.id} failed permanently after ${attempts} attempts`);
    } else {
      this.logger.warn(`notification ${row.id} send failed: ${message}`);
    }
  }
}

export class InMemoryNotificationQueue implements NotificationQueue {
  readonly items: NotificationInput[] = [];

  async enqueue(input: NotificationInput): Promise<void> {
    this.items.push(input);
  }
}
