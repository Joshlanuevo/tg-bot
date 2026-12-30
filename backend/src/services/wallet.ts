import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../db.js';

export type WalletRow = {
  id: number;
  user_id: number;
  available_centavos: number;
  held_centavos: number;
};

export type LedgerEntryType =
  | 'credit'
  | 'hold'
  | 'hold_release'
  | 'settle'
  | 'fee'
  | 'adjustment';

/**
 * Loads the wallet and locks the row for the rest of the transaction.
 * Every balance change must go through here first, so two concurrent
 * withdrawals can never both see the same available balance.
 */
export async function lockWallet(conn: PoolConnection, userId: number): Promise<WalletRow> {
  await conn.execute(
    `INSERT INTO wallets (user_id, currency) VALUES (?, 'PHP')
     ON DUPLICATE KEY UPDATE id = id`,
    [userId]
  );

  const [rows] = await conn.execute<any[]>(
    `SELECT id, user_id, available_centavos, held_centavos
     FROM wallets WHERE user_id = ? AND currency = 'PHP' FOR UPDATE`,
    [userId]
  );
  return rows[0] as WalletRow;
}

/**
 * Appends a ledger entry and moves the cached wallet balances to match.
 * Caller must already hold the wallet lock.
 */
export async function postEntry(
  conn: PoolConnection,
  params: {
    wallet: WalletRow;
    type: LedgerEntryType;
    availableDelta: number;
    heldDelta: number;
    withdrawalId?: number;
    description?: string;
    actorId?: number;
  }
): Promise<{ availableAfter: number; heldAfter: number }> {
  const availableAfter = Number(params.wallet.available_centavos) + params.availableDelta;
  const heldAfter = Number(params.wallet.held_centavos) + params.heldDelta;

  if (availableAfter < 0) throw new Error('Ledger entry would make the available balance negative');
  if (heldAfter < 0) throw new Error('Ledger entry would make the held balance negative');

  await conn.execute(
    `INSERT INTO ledger_entries
       (wallet_id, withdrawal_id, entry_type, amount_centavos,
        available_after, held_after, description, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.wallet.id,
      params.withdrawalId ?? null,
      params.type,
      params.availableDelta + params.heldDelta,
      availableAfter,
      heldAfter,
      params.description ?? null,
      params.actorId ?? null,
    ]
  );

  await conn.execute(
    `UPDATE wallets
     SET available_centavos = ?, held_centavos = ?, version = version + 1
     WHERE id = ?`,
    [availableAfter, heldAfter, params.wallet.id]
  );

  params.wallet.available_centavos = availableAfter;
  params.wallet.held_centavos = heldAfter;
  return { availableAfter, heldAfter };
}

export async function getBalance(
  userId: number
): Promise<{ available: number; held: number }> {
  const [rows] = await pool.execute<any[]>(
    `SELECT available_centavos, held_centavos FROM wallets
     WHERE user_id = ? AND currency = 'PHP'`,
    [userId]
  );
  if (rows.length === 0) return { available: 0, held: 0 };
  return {
    available: Number(rows[0].available_centavos),
    held: Number(rows[0].held_centavos),
  };
}

/** Operator-initiated credit or debit. Used for deposits until that feature lands. */
export async function adjustBalance(
  userId: number,
  amountCentavos: number,
  description: string,
  actorId: number
): Promise<{ available: number; held: number }> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const wallet = await lockWallet(conn, userId);
    const after = await postEntry(conn, {
      wallet,
      type: amountCentavos >= 0 ? 'credit' : 'adjustment',
      availableDelta: amountCentavos,
      heldDelta: 0,
      description,
      actorId,
    });
    await conn.commit();
    return { available: after.availableAfter, held: after.heldAfter };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
