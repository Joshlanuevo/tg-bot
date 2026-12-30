import { Router, raw } from 'express';
import { pool } from '../db.js';
import { getPayoutProvider, WebhookVerificationError } from '../payouts/index.js';
import { completeWithdrawal, failWithdrawal } from '../services/withdrawals.js';
import { InvalidTransitionError } from '../services/withdrawalStatus.js';

export const webhookRouter = Router();

/**
 * Status codes here are not just diagnostics: providers disable an endpoint
 * after a run of non-2xx replies. The rule is narrow — reply 2xx unless a
 * retry of this exact delivery could plausibly succeed.
 *
 *   401  bad signature. Not retryable, but deliberately loud: a rotated secret
 *        would otherwise silently discard every real payout confirmation.
 *   503  we could not record the event at all, so the provider should resend.
 *   200  everything else, including events we have already applied.
 */
webhookRouter.post(
  '/payouts/:provider',
  // The RAW body is required for signature verification. Never re-serialize.
  raw({ type: '*/*', limit: '256kb' }),
  async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body ?? '');
    const provider = getPayoutProvider();

    if (String(req.params.provider) !== provider.name) {
      res.status(404).json({ error: 'unknown_provider' });
      return;
    }

    let event;
    try {
      event = provider.verifyWebhook(rawBody, req.headers as Record<string, string | undefined>);
    } catch (err) {
      if (err instanceof WebhookVerificationError) {
        console.error(
          `[webhook] ${provider.name}: SIGNATURE VERIFICATION FAILED - ${err.message}. ` +
            'If this repeats, check the signing secret; the provider will disable this endpoint.'
        );
        res.status(401).json({ error: 'verification_failed', message: err.message });
        return;
      }
      // Unparseable. Replaying it changes nothing, so acknowledge and log.
      console.error(`[webhook] ${provider.name}: could not parse event:`, err);
      res.status(200).json({ received: true, handled: false, error: 'unparseable_event' });
      return;
    }

    // Record the raw delivery first, so nothing is lost if handling throws.
    try {
      await pool.execute(
        `INSERT INTO provider_webhooks (provider, event_type, external_id, signature_ok, payload)
         VALUES (?, ?, ?, 1, CAST(? AS JSON))
         ON DUPLICATE KEY UPDATE received_at = received_at`,
        [provider.name, event.status, event.providerReference, rawBody]
      );
    } catch (err) {
      console.error(`[webhook] ${provider.name}: could not store delivery:`, err);
      res.status(503).json({ error: 'storage_unavailable' });
      return;
    }

    const [rows] = await pool.execute<any[]>(
      'SELECT id, status FROM withdrawals WHERE provider = ? AND provider_reference = ?',
      [provider.name, event.providerReference]
    );
    if (rows.length === 0) {
      console.warn(`[webhook] ${provider.name}: no withdrawal for ${event.providerReference}`);
      res.status(200).json({ received: true, handled: false, error: 'unknown_withdrawal' });
      return;
    }

    const withdrawalId = Number(rows[0].id);
    let applied = false;
    try {
      if (event.status === 'completed') {
        applied = await completeWithdrawal(withdrawalId);
      } else if (event.status === 'failed') {
        applied = await failWithdrawal(
          withdrawalId,
          event.failureCode ?? 'provider_failed',
          event.failureMessage ?? 'Payout failed at the provider'
        );
      }
      if (!applied) {
        console.log(
          `[webhook] ${provider.name}: ${event.providerReference} already ${event.status}; replay ignored`
        );
      }
      await pool.execute(
        'UPDATE provider_webhooks SET processed_at = NOW() WHERE provider = ? AND external_id = ? AND event_type = ?',
        [provider.name, event.providerReference, event.status]
      );
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        // A replay or an out-of-order delivery. Already settled; acknowledge.
        console.warn(`[webhook] ${provider.name}: ignoring ${event.status} - ${err.message}`);
        res.status(200).json({ received: true, handled: false, reason: 'already_settled' });
        return;
      }
      throw err;
    }

    res.status(200).json({ received: true, handled: applied, ...(applied ? {} : { reason: 'already_applied' }) });
  }
);
