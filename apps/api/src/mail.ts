import type { FastifyBaseLogger } from 'fastify';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: readonly { filename: string; contentType: string; content: string | Uint8Array }[];
  /** The same key never sends twice, even when a send is tried again. */
  idempotencyKey?: string;
}

/** Everything Tably e-mails goes through this (plan §6), so the provider can be swapped in one place. */
export interface Mailer {
  /** False = messages are only logged: no mail service is set up. */
  readonly delivers: boolean;
  send(message: MailMessage): Promise<void>;
}

/** Production: Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export class ResendMailer implements Mailer {
  readonly delivers = true;
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(m: MailMessage): Promise<void> {
    const res = await this.fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
        ...(m.idempotencyKey ? { 'idempotency-key': m.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: this.from,
        to: [m.to],
        subject: m.subject,
        text: m.text,
        ...(m.html ? { html: m.html } : {}),
        ...(m.attachments?.length
          ? {
              attachments: m.attachments.map((a) => ({
                filename: a.filename,
                content_type: a.contentType,
                content: Buffer.from(a.content).toString('base64'),
              })),
            }
          : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    // The body may repeat the address: keep it out of the error, which is logged and stored.
    if (!res.ok) throw new Error(`The mail service answered ${res.status}`);
  }
}

/** Development and tests: nothing leaves the machine. Keeps the last messages, and logs who one was for. */
export class LogMailer implements Mailer {
  readonly delivers = false;
  readonly sent: MailMessage[] = [];
  constructor(private readonly log?: FastifyBaseLogger) {}

  async send(m: MailMessage): Promise<void> {
    this.sent.push(m);
    if (this.sent.length > 100) this.sent.shift();
    this.log?.info(
      // The address only masked (a guest's is personal data); never the text (it may hold a status link).
      {
        to: maskAddress(m.to),
        subject: m.subject,
        attachments: m.attachments?.map((a) => a.filename),
      },
      'mail not sent (no RESEND_API_KEY): logged instead',
    );
  }
}

/** "lucia@example.com" → "l***@example.com", for logs. */
export function maskAddress(address: string): string {
  const at = address.lastIndexOf('@');
  return at > 0 ? `${address[0]}***${address.slice(at)}` : '***';
}
