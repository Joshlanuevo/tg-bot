import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  PayoutEvent, PayoutProvider, PayoutRequest, PayoutResult,
} from './types.js';
import { WebhookVerificationError } from './types.js';

/**
 * A local stand-in for a real gateway, so the whole withdrawal flow can be
 * exercised without an account or real money.
 *
 * Deliberately NOT instant: send() returns `pending`, exactly like Xendit, and
 * a webhook settles it later. Code written against this therefore cannot grow
 * a dependency on synchronous completion that would break in production.
 *
 * Test accounts: a destination number ending in 0000 always fails, so the
 * failure path is reachable on demand.
 */
export class MockPayoutProvider implements PayoutProvider {
  readonly name = 'mock';
  private readonly secret: string;
  private readonly sent = new Map<string, PayoutResult>();

  constructor(secret = 'mock-webhook-secret') {
    this.secret = secret;
  }

  async send(request: PayoutRequest): Promise<PayoutResult> {
    const providerReference = `mock_${randomUUID()}`;
    const result: PayoutResult = {
      provider: this.name,
      providerReference,
      status: 'pending',
      raw: { ...request, acceptedAt: new Date().toISOString() },
    };
    this.sent.set(providerReference, result);
    console.log(
      `[payout:mock] accepted ${request.reference} -> ${request.accountNumber} ` +
        `(${request.amountCentavos} centavos) as ${providerReference}`
    );
    return result;
  }

  async getStatus(providerReference: string): Promise<PayoutResult> {
    const known = this.sent.get(providerReference);
    if (known) return known;
    return {
      provider: this.name,
      providerReference,
      status: 'pending',
      raw: { note: 'unknown to this process' },
    };
  }

  /** Builds a signed callback body, for tests and the simulate CLI. */
  signPayload(payload: object): { body: string; signature: string } {
    const body = JSON.stringify(payload);
    const signature = createHmac('sha256', this.secret).update(body).digest('hex');
    return { body, signature };
  }

  verifyWebhook(rawBody: string, headers: Record<string, string | undefined>): PayoutEvent {
    const provided = headers['x-mock-signature'];
    if (!provided) throw new WebhookVerificationError('Missing x-mock-signature header');

    const expected = createHmac('sha256', this.secret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(provided, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new WebhookVerificationError('Mock signature mismatch');
    }

    const parsed = JSON.parse(rawBody) as {
      providerReference: string;
      reference?: string;
      status: 'completed' | 'failed';
      failureCode?: string;
      failureMessage?: string;
    };

    return {
      provider: this.name,
      providerReference: parsed.providerReference,
      reference: parsed.reference,
      status: parsed.status,
      failureCode: parsed.failureCode,
      failureMessage: parsed.failureMessage,
      raw: parsed,
    };
  }
}
