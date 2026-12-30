import { pool } from '../db.js';
import { getPayoutProvider, PayoutProviderError } from '../payouts/index.js';
import { failWithdrawal, markProcessing } from './withdrawals.js';

/**
 * Hands an approved withdrawal to the payout provider.
 *
 * The provider's own idempotency key is the withdrawal's, so a retry after a
 * timeout cannot pay the same person twice. A non-retryable provider error
 * fails the withdrawal immediately, which releases the hold and gives the
 * user their money back; a retryable one is left alone for the next sweep.
 */
export async function dispatchWithdrawal(withdrawalId: number): Promise<void> {
  const [rows] = await pool.execute<any[]>(
    'SELECT * FROM withdrawals WHERE id = ?',
    [withdrawalId]
  );
  if (rows.length === 0) throw new Error(`Withdrawal ${withdrawalId} not found`);
  const w = rows[0];

  if (w.status !== 'approved') {
    console.warn(`[payout] skipping ${w.reference}: status is ${w.status}, not approved`);
    return;
  }

  const provider = getPayoutProvider();

  try {
    const result = await provider.send({
      reference: w.reference,
      amountCentavos: Number(w.net_centavos),
      channel: 'GCASH',
      accountNumber: w.dest_account_number,
      accountName: w.dest_account_name,
      idempotencyKey: w.idempotency_key,
    });

    await markProcessing(withdrawalId, result.provider, result.providerReference);
    console.log(`[payout] ${w.reference} sent via ${result.provider} as ${result.providerReference}`);
  } catch (err) {
    if (err instanceof PayoutProviderError && !err.retryable) {
      console.error(`[payout] ${w.reference} permanently rejected:`, err.message);
      await failWithdrawal(withdrawalId, `provider_${err.status}`, err.message);
      return;
    }
    // Transient: leave it approved so a later sweep retries it.
    console.error(`[payout] ${w.reference} temporarily failed, will retry:`, err);
    throw err;
  }
}

/** Sends every approved withdrawal that has not reached a provider yet. */
export async function dispatchApproved(limit = 25): Promise<number> {
  const [rows] = await pool.query<any[]>(
    `SELECT id FROM withdrawals
     WHERE status = 'approved' AND provider_reference IS NULL
     ORDER BY requested_at ASC LIMIT ?`,
    [limit]
  );

  let sent = 0;
  for (const row of rows) {
    try {
      await dispatchWithdrawal(Number(row.id));
      sent += 1;
    } catch {
      // dispatchWithdrawal has logged it; keep going with the rest.
    }
  }
  return sent;
}
