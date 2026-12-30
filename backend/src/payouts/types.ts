/**
 * Provider-agnostic payout layer.
 *
 * Business logic never talks to a gateway directly: it asks the registry for
 * the configured provider and calls this interface. Swapping Xendit for the
 * GCash partner API means adding one file, not touching withdrawals.ts.
 *
 * Amounts crossing this boundary are PHP centavos, as integers. Each adapter
 * converts to whatever unit its provider wants.
 */

export type PayoutChannel = 'GCASH';

export type PayoutRequest = {
  /** Our withdrawal reference; echoed back on the webhook. */
  reference: string;
  amountCentavos: number;
  channel: PayoutChannel;
  accountNumber: string;
  accountName: string;
  /** Stable per withdrawal, so a retried send cannot pay twice. */
  idempotencyKey: string;
};

export type PayoutStatus = 'pending' | 'completed' | 'failed';

export type PayoutResult = {
  provider: string;
  /** The provider's own id for this payout. */
  providerReference: string;
  status: PayoutStatus;
  failureCode?: string;
  failureMessage?: string;
  raw: unknown;
};

/** A verified callback, normalized across providers. */
export type PayoutEvent = {
  provider: string;
  providerReference: string;
  /** Our withdrawal reference, when the provider echoes it. */
  reference?: string;
  status: PayoutStatus;
  failureCode?: string;
  failureMessage?: string;
  raw: unknown;
};

export interface PayoutProvider {
  readonly name: string;
  send(request: PayoutRequest): Promise<PayoutResult>;
  /** Polled during reconciliation, when a webhook never arrived. */
  getStatus(providerReference: string): Promise<PayoutResult>;
  /**
   * Verifies a raw callback body and normalizes it.
   * Must be given the RAW body string, never a re-serialized object.
   */
  verifyWebhook(rawBody: string, headers: Record<string, string | undefined>): PayoutEvent;
}

export class PayoutConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayoutConfigError';
  }
}

export class PayoutProviderError extends Error {
  provider: string;
  status: number;
  detail: unknown;
  /** False when retrying the same request cannot possibly succeed. */
  retryable: boolean;
  constructor(provider: string, status: number, message: string, detail?: unknown, retryable = true) {
    super(message);
    this.name = 'PayoutProviderError';
    this.provider = provider;
    this.status = status;
    this.detail = detail;
    this.retryable = retryable;
  }
}

export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookVerificationError';
  }
}
