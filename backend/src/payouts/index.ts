import { MockPayoutProvider } from './mock.js';
import { XenditPayoutProvider } from './xendit.js';
import type { PayoutProvider } from './types.js';
import { PayoutConfigError } from './types.js';

let cached: PayoutProvider | null = null;

/**
 * The configured payout provider.
 *
 * PAYOUT_PROVIDER=mock   local testing, no account and no real money
 * PAYOUT_PROVIDER=xendit real disbursements
 *
 * Defaults to mock outside production, and refuses to default in production
 * so a misconfigured deploy fails loudly instead of silently paying nobody.
 */
export function getPayoutProvider(): PayoutProvider {
  if (cached) return cached;

  const name = process.env.PAYOUT_PROVIDER
    ?? (process.env.NODE_ENV === 'production' ? '' : 'mock');

  switch (name) {
    case 'mock':
      if (process.env.NODE_ENV === 'production') {
        throw new PayoutConfigError('The mock payout provider must never run in production');
      }
      cached = new MockPayoutProvider(process.env.MOCK_WEBHOOK_SECRET);
      break;
    case 'xendit':
      cached = new XenditPayoutProvider(
        process.env.XENDIT_SECRET_KEY,
        process.env.XENDIT_WEBHOOK_TOKEN
      );
      break;
    default:
      throw new PayoutConfigError(
        `PAYOUT_PROVIDER must be "mock" or "xendit", got ${JSON.stringify(name)}`
      );
  }
  return cached;
}

/** Test helper: drop the memoized provider so env changes take effect. */
export function resetPayoutProvider(): void {
  cached = null;
}

export * from './types.js';
