import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import {
  requestWithdrawal, listForUser, findByReference, reviewWithdrawal, WithdrawalError,
} from '../services/withdrawals.js';
import { InvalidTransitionError } from '../services/withdrawalStatus.js';
import { pool } from '../db.js';

export const withdrawalRouter = Router();
withdrawalRouter.use(requireAuth);

const userId = (req: any) => Number(req.auth.sub);

/** Maps a domain error code to the right HTTP status. */
const STATUS_BY_CODE: Record<string, number> = {
  unknown_payout_account: 404,
  not_found: 404,
  insufficient_balance: 409,
  daily_limit_exceeded: 409,
  monthly_limit_exceeded: 409,
  daily_count_exceeded: 409,
  no_limits_configured: 503,
};

const createBody = z.object({
  amountCentavos: z.number().int().positive(),
  payoutAccountId: z.number().int().positive(),
  clientRequestId: z.string().min(8).max(64),
});

withdrawalRouter.post('/', async (req, res) => {
  const body = createBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({
      error: 'bad_request',
      message: 'amountCentavos, payoutAccountId and clientRequestId are required',
    });
    return;
  }

  try {
    const { withdrawal, duplicate } = await requestWithdrawal({
      userId: userId(req),
      amountCentavos: body.data.amountCentavos,
      payoutAccountId: body.data.payoutAccountId,
      clientRequestId: body.data.clientRequestId,
    });
    res.status(duplicate ? 200 : 201).json({ withdrawal, duplicate });
  } catch (err) {
    if (err instanceof WithdrawalError) {
      res.status(STATUS_BY_CODE[err.code] ?? 400).json({ error: err.code, message: err.message });
      return;
    }
    throw err;
  }
});

withdrawalRouter.get('/', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  res.json({ withdrawals: await listForUser(userId(req), limit) });
});

withdrawalRouter.get('/:reference', async (req, res) => {
  const withdrawal = await findByReference(String(req.params.reference));
  if (!withdrawal || withdrawal.userId !== userId(req)) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ withdrawal });
});

// ---------------------------------------------------------------- admin ----

export const adminWithdrawalRouter = Router();
adminWithdrawalRouter.use(requireAuth);

adminWithdrawalRouter.get('/', requirePermission('withdrawal.read'), async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : 'pending_review';
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const [rows] = await pool.query<any[]>(
    `SELECT w.reference, w.amount_centavos, w.status, w.dest_account_number,
            w.dest_account_name, w.requested_at,
            u.telegram_id, u.first_name, u.username
     FROM withdrawals w JOIN users u ON u.id = w.user_id
     WHERE w.status = ? ORDER BY w.requested_at ASC LIMIT ?`,
    [status, limit]
  );
  res.json({
    withdrawals: rows.map((r) => ({
      reference: r.reference,
      amountCentavos: Number(r.amount_centavos),
      status: r.status,
      destination: { number: r.dest_account_number, name: r.dest_account_name },
      requestedAt: r.requested_at,
      user: { telegramId: Number(r.telegram_id), firstName: r.first_name, username: r.username },
    })),
  });
});

const reviewBody = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().max(512).optional(),
});

adminWithdrawalRouter.post(
  '/:reference/review',
  requirePermission('withdrawal.review'),
  async (req, res) => {
    const body = reviewBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: 'bad_request', message: 'decision must be approved or rejected' });
      return;
    }

    const existing = await findByReference(String(req.params.reference));
    if (!existing) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    // An admin must not review their own request.
    if (existing.userId === Number((req as any).auth.sub)) {
      res.status(403).json({ error: 'self_review', message: 'You cannot review your own withdrawal' });
      return;
    }

    try {
      const updated = await reviewWithdrawal(
        existing.id,
        body.data.decision,
        Number((req as any).auth.sub),
        body.data.note
      );
      res.json({ withdrawal: updated ?? existing, changed: updated !== null });
    } catch (err) {
      if (err instanceof InvalidTransitionError) {
        res.status(409).json({ error: 'invalid_transition', message: err.message });
        return;
      }
      throw err;
    }
  }
);
