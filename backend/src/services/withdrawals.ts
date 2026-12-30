import { randomUUID, createHash } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../db.js';
import { lockWallet, postEntry } from './wallet.js';
import {
  canTransition,
  InvalidTransitionError,
  type WithdrawalStatus,
} from './withdrawalStatus.js';

export class WithdrawalError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'WithdrawalError';
    this.code = code;
  }
}

export type Withdrawal = {
  id: number;
  reference: string;
  userId: number;
  amountCentavos: number;
  feeCentavos: number;
  netCentavos: number;
  status: WithdrawalStatus;
  destAccountNumber: string;
  destAccountName: string;
  failureMessage: string | null;
  requestedAt: string;
  completedAt: string | null;
};

const mapRow = (r: any): Withdrawal => ({
  id: Number(r.id),
  reference: r.reference,
  userId: Number(r.user_id),
  amountCentavos: Number(r.amount_centavos),
  feeCentavos: Number(r.fee_centavos),
  netCentavos: Number(r.net_centavos),
  status: r.status,
  destAccountNumber: r.dest_account_number,
  destAccountName: r.dest_account_name,
  failureMessage: r.failure_message ?? null,
  requestedAt: r.requested_at,
  completedAt: r.completed_at ?? null,
});

async function recordEvent(
  conn: PoolConnection,
  withdrawalId: number,
  from: WithdrawalStatus | null,
  to: WithdrawalStatus,
  source: 'user' | 'admin' | 'provider' | 'system',
  actorId?: number,
  note?: string
): Promise<void> {
  await conn.execute(
    `INSERT INTO withdrawal_events (withdrawal_id, from_status, to_status, actor_id, source, note)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [withdrawalId, from, to, actorId ?? null, source, note ?? null]
  );
}

/**
 * Creates a withdrawal and holds the money in one transaction.
 *
 * The caller supplies a client request id; we hash it with the user id into
 * an idempotency key with a UNIQUE index behind it. A retried submit returns
 * the original withdrawal instead of moving money twice.
 */
export async function requestWithdrawal(params: {
  userId: number;
  amountCentavos: number;
  payoutAccountId: number;
  clientRequestId: string;
}): Promise<{ withdrawal: Withdrawal; duplicate: boolean }> {
  const idempotencyKey = createHash('sha256')
    .update(`${params.userId}:${params.clientRequestId}`)
    .digest('hex');

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.execute<any[]>(
      'SELECT * FROM withdrawals WHERE idempotency_key = ?',
      [idempotencyKey]
    );
    if (existing.length > 0) {
      await conn.commit();
      return { withdrawal: mapRow(existing[0]), duplicate: true };
    }

    const [accounts] = await conn.execute<any[]>(
      `SELECT * FROM payout_accounts
       WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      [params.payoutAccountId, params.userId]
    );
    if (accounts.length === 0) {
      throw new WithdrawalError('unknown_payout_account', 'That payout account does not exist');
    }
    const account = accounts[0];

    const [limitRows] = await conn.execute<any[]>(
      `SELECT l.* FROM withdrawal_limits l
       JOIN user_roles ur ON ur.user_id = ?
       JOIN roles r       ON r.id = ur.role_id AND r.slug = l.role_slug
       WHERE l.channel = ?
       ORDER BY l.max_centavos DESC LIMIT 1`,
      [params.userId, account.channel]
    );
    if (limitRows.length === 0) {
      throw new WithdrawalError('no_limits_configured', 'Withdrawals are not configured');
    }
    const limits = limitRows[0];
    const amount = params.amountCentavos;

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new WithdrawalError('invalid_amount', 'Amount must be a positive whole number of centavos');
    }
    if (amount < Number(limits.min_centavos)) {
      throw new WithdrawalError('below_minimum', `Minimum withdrawal is ${limits.min_centavos} centavos`);
    }
    if (amount > Number(limits.max_centavos)) {
      throw new WithdrawalError('above_maximum', `Maximum withdrawal is ${limits.max_centavos} centavos`);
    }

    // Velocity checks count everything not rejected/cancelled/failed.
    const [[totals]] = await conn.execute<any[]>(
      `SELECT
         COALESCE(SUM(CASE WHEN requested_at >= CURDATE() THEN amount_centavos END), 0) AS day_sum,
         COALESCE(SUM(CASE WHEN requested_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01') THEN amount_centavos END), 0) AS month_sum,
         COALESCE(SUM(CASE WHEN requested_at >= CURDATE() THEN 1 END), 0) AS day_count
       FROM withdrawals
       WHERE user_id = ? AND status NOT IN ('rejected','cancelled','failed')`,
      [params.userId]
    );
    if (Number(totals.day_count) >= Number(limits.daily_max_count)) {
      throw new WithdrawalError('daily_count_exceeded', 'Daily withdrawal count reached');
    }
    if (Number(totals.day_sum) + amount > Number(limits.daily_max_centavos)) {
      throw new WithdrawalError('daily_limit_exceeded', 'Daily withdrawal limit reached');
    }
    if (Number(totals.month_sum) + amount > Number(limits.monthly_max_centavos)) {
      throw new WithdrawalError('monthly_limit_exceeded', 'Monthly withdrawal limit reached');
    }

    const wallet = await lockWallet(conn, params.userId);
    if (Number(wallet.available_centavos) < amount) {
      throw new WithdrawalError('insufficient_balance', 'Not enough available balance');
    }

    const fee = 0;
    const net = amount - fee;
    const reference = randomUUID();
    const autoApprove = Number(limits.auto_approve_below) > 0 && amount < Number(limits.auto_approve_below);
    const status: WithdrawalStatus = autoApprove ? 'approved' : 'pending_review';

    const [res] = await conn.execute<any>(
      `INSERT INTO withdrawals
        (reference, user_id, wallet_id, payout_account_id, amount_centavos, fee_centavos,
         net_centavos, status, dest_channel, dest_account_number, dest_account_name, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        reference, params.userId, wallet.id, account.id, amount, fee, net, status,
        account.channel, account.account_number, account.account_name, idempotencyKey,
      ]
    );
    const withdrawalId = Number(res.insertId);

    await postEntry(conn, {
      wallet,
      type: 'hold',
      availableDelta: -amount,
      heldDelta: amount,
      withdrawalId,
      description: `Withdrawal ${reference} held`,
      actorId: params.userId,
    });

    await recordEvent(conn, withdrawalId, null, status, 'user', params.userId);

    const [created] = await conn.execute<any[]>('SELECT * FROM withdrawals WHERE id = ?', [withdrawalId]);
    await conn.commit();
    return { withdrawal: mapRow(created[0]), duplicate: false };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/** Locks the withdrawal row and checks the transition is legal. */
async function lockForTransition(
  conn: PoolConnection,
  withdrawalId: number,
  to: WithdrawalStatus
): Promise<any> {
  const [rows] = await conn.execute<any[]>(
    'SELECT * FROM withdrawals WHERE id = ? FOR UPDATE',
    [withdrawalId]
  );
  if (rows.length === 0) throw new WithdrawalError('not_found', 'Withdrawal not found');

  const current = rows[0].status as WithdrawalStatus;
  if (current === to) return null; // already applied; treat as a no-op
  if (!canTransition(current, to)) throw new InvalidTransitionError(current, to);
  return rows[0];
}

export async function reviewWithdrawal(
  withdrawalId: number,
  decision: 'approved' | 'rejected',
  adminId: number,
  note?: string
): Promise<Withdrawal | null> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const row = await lockForTransition(conn, withdrawalId, decision);
    if (!row) {
      await conn.commit();
      return null;
    }

    await conn.execute(
      `UPDATE withdrawals SET status = ?, reviewed_by = ?, reviewed_at = NOW(), review_note = ?
       WHERE id = ?`,
      [decision, adminId, note ?? null, withdrawalId]
    );

    if (decision === 'rejected') {
      const wallet = await lockWallet(conn, Number(row.user_id));
      await postEntry(conn, {
        wallet,
        type: 'hold_release',
        availableDelta: Number(row.amount_centavos),
        heldDelta: -Number(row.amount_centavos),
        withdrawalId,
        description: `Withdrawal ${row.reference} rejected`,
        actorId: adminId,
      });
    }

    await recordEvent(conn, withdrawalId, row.status, decision, 'admin', adminId, note);

    const [updated] = await conn.execute<any[]>('SELECT * FROM withdrawals WHERE id = ?', [withdrawalId]);
    await conn.commit();
    return mapRow(updated[0]);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function markProcessing(
  withdrawalId: number,
  provider: string,
  providerReference: string
): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const row = await lockForTransition(conn, withdrawalId, 'processing');
    if (row) {
      await conn.execute(
        'UPDATE withdrawals SET status = ?, provider = ?, provider_reference = ? WHERE id = ?',
        ['processing', provider, providerReference, withdrawalId]
      );
      await recordEvent(conn, withdrawalId, row.status, 'processing', 'system');
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Provider confirmed the payout: the held money leaves the wallet for good.
 * Returns false when the withdrawal was already completed, so a replayed
 * webhook can be reported as a no-op rather than as fresh work.
 */
export async function completeWithdrawal(withdrawalId: number): Promise<boolean> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const row = await lockForTransition(conn, withdrawalId, 'completed');
    if (row) {
      const wallet = await lockWallet(conn, Number(row.user_id));
      await postEntry(conn, {
        wallet,
        type: 'settle',
        availableDelta: 0,
        heldDelta: -Number(row.amount_centavos),
        withdrawalId,
        description: `Withdrawal ${row.reference} paid out`,
      });
      await conn.execute(
        "UPDATE withdrawals SET status = 'completed', completed_at = NOW() WHERE id = ?",
        [withdrawalId]
      );
      await recordEvent(conn, withdrawalId, row.status, 'completed', 'provider');
    }
    await conn.commit();
    return row !== null;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Payout failed: the hold is released and the user can spend the money again.
 * Returns false when the withdrawal had already failed.
 */
export async function failWithdrawal(
  withdrawalId: number,
  failureCode: string,
  failureMessage: string
): Promise<boolean> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const row = await lockForTransition(conn, withdrawalId, 'failed');
    if (row) {
      const wallet = await lockWallet(conn, Number(row.user_id));
      await postEntry(conn, {
        wallet,
        type: 'hold_release',
        availableDelta: Number(row.amount_centavos),
        heldDelta: -Number(row.amount_centavos),
        withdrawalId,
        description: `Withdrawal ${row.reference} failed: ${failureCode}`,
      });
      await conn.execute(
        'UPDATE withdrawals SET status = ?, failure_code = ?, failure_message = ? WHERE id = ?',
        ['failed', failureCode, failureMessage.slice(0, 512), withdrawalId]
      );
      await recordEvent(conn, withdrawalId, row.status, 'failed', 'provider', undefined, failureCode);
    }
    await conn.commit();
    return row !== null;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function listForUser(userId: number, limit = 20): Promise<Withdrawal[]> {
  const [rows] = await pool.query<any[]>(
    'SELECT * FROM withdrawals WHERE user_id = ? ORDER BY requested_at DESC LIMIT ?',
    [userId, limit]
  );
  return rows.map(mapRow);
}

export async function findByReference(reference: string): Promise<Withdrawal | null> {
  const [rows] = await pool.execute<any[]>('SELECT * FROM withdrawals WHERE reference = ?', [reference]);
  return rows.length ? mapRow(rows[0]) : null;
}
