import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  PayoutEvent, PayoutProvider, PayoutRequest, PayoutResult, PayoutStatus,
} from './types.js';
import { PayoutConfigError, PayoutProviderError, WebhookVerificationError } from './types.js';

const API = 'https://api.xendit.co';

/**
 * Xendit Disbursements (v2 "payouts").
 *
 * Note this is a different product from the Payment Requests API that POTB
 * already uses for collections: separate endpoints, separate webhooks, and it
 * draws on a funded Xendit balance rather than charging a customer.
 *
 * Docs: https://developers.xendit.co/api-reference/#payouts
 */
export class XenditPayoutProvider implements PayoutProvider {
  readonly name = 'xendit';
  private readonly secretKey: string;
  private readonly webhookToken: string;

  constructor(secretKey?: string, webhookToken?: string) {
    if (!secretKey) throw new PayoutConfigError('XENDIT_SECRET_KEY is not set');
    if (!webhookToken) throw new PayoutConfigError('XENDIT_WEBHOOK_TOKEN is not set');
    this.secretKey = secretKey;
    this.webhookToken = webhookToken;
  }

  private authHeader(): string {
    return `Basic ${Buffer.from(`${this.secretKey}:`).toString('base64')}`;
  }

  private static mapStatus(raw: string): PayoutStatus {
    switch (raw?.toUpperCase()) {
      case 'SUCCEEDED':
      case 'COMPLETED':
        return 'completed';
      case 'FAILED':
      case 'CANCELLED':
      case 'REVERSED':
        return 'failed';
      default:
        return 'pending';
    }
  }

  async send(request: PayoutRequest): Promise<PayoutResult> {
    // Xendit takes PHP in major units for payouts.
    const amount = request.amountCentavos / 100;

    const res = await fetch(`${API}/v2/payouts`, {
      method: 'POST',
      headers: {
        Authorization: this.authHeader(),
        'Content-Type': 'application/json',
        // Xendit deduplicates on this, so a retried send cannot pay twice.
        'Idempotency-key': request.idempotencyKey,
      },
      body: JSON.stringify({
        reference_id: request.reference,
        channel_code: 'PH_GCASH',
        channel_properties: {
          account_number: request.accountNumber,
          account_holder_name: request.accountName,
        },
        amount,
        currency: 'PHP',
        description: `Withdrawal ${request.reference}`,
      }),
    });

    const body = (await res.json().catch(() => ({}))) as any;

    if (!res.ok) {
      // 4xx other than 429 means this exact request will never succeed.
      const retryable = res.status === 429 || res.status >= 500;
      throw new PayoutProviderError(
        this.name,
        res.status,
        body?.message ?? `Xendit payout failed with ${res.status}`,
        body,
        retryable
      );
    }

    return {
      provider: this.name,
      providerReference: body.id,
      status: XenditPayoutProvider.mapStatus(body.status),
      raw: body,
    };
  }

  async getStatus(providerReference: string): Promise<PayoutResult> {
    const res = await fetch(`${API}/v2/payouts/${encodeURIComponent(providerReference)}`, {
      headers: { Authorization: this.authHeader() },
    });
    const body = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      throw new PayoutProviderError(
        this.name, res.status, body?.message ?? 'Xendit status lookup failed', body,
        res.status === 429 || res.status >= 500
      );
    }
    return {
      provider: this.name,
      providerReference,
      status: XenditPayoutProvider.mapStatus(body.status),
      failureCode: body.failure_code,
      raw: body,
    };
  }

  verifyWebhook(rawBody: string, headers: Record<string, string | undefined>): PayoutEvent {
    const provided = headers['x-callback-token'];
    if (!provided) throw new WebhookVerificationError('Missing x-callback-token header');

    // Xendit sends the token verbatim rather than an HMAC. Compare in constant
    // time anyway, and hash both sides first so lengths cannot leak.
    const a = createHmac('sha256', 'cmp').update(provided).digest();
    const b = createHmac('sha256', 'cmp').update(this.webhookToken).digest();
    if (!timingSafeEqual(a, b)) {
      throw new WebhookVerificationError('Xendit callback token mismatch');
    }

    const event = JSON.parse(rawBody) as any;
    const data = event.data ?? event;

    return {
      provider: this.name,
      providerReference: data.id,
      reference: data.reference_id,
      status: XenditPayoutProvider.mapStatus(data.status),
      failureCode: data.failure_code,
      failureMessage: data.failure_code ? String(data.failure_code) : undefined,
      raw: event,
    };
  }
}
