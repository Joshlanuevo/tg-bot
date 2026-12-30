import { pool } from '../db.js';

/**
 * Philippine mobile numbers for GCash. Accepts 09XXXXXXXXX or +639XXXXXXXXX
 * and stores the 11-digit 09 form, so the same number is never saved twice
 * in two notations.
 */
export function normalizeGcashNumber(input: string): string {
  const digits = input.replace(/[\s()-]/g, '');
  let m = /^(?:\+?63)(9\d{9})$/.exec(digits);
  if (m) return `0${m[1]}`;
  m = /^0(9\d{9})$/.exec(digits);
  if (m) return `0${m[1]}`;
  throw new PayoutAccountError('invalid_number', 'Enter a valid GCash number, e.g. 09171234567');
}

export class PayoutAccountError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PayoutAccountError';
    this.code = code;
  }
}

export type PayoutAccount = {
  id: number;
  channel: 'GCASH';
  accountNumber: string;
  accountName: string;
  isDefault: boolean;
  verifiedAt: string | null;
};

const mapRow = (r: any): PayoutAccount => ({
  id: Number(r.id),
  channel: r.channel,
  accountNumber: r.account_number,
  accountName: r.account_name,
  isDefault: Boolean(r.is_default),
  verifiedAt: r.verified_at ?? null,
});

export async function listAccounts(userId: number): Promise<PayoutAccount[]> {
  const [rows] = await pool.execute<any[]>(
    `SELECT * FROM payout_accounts
     WHERE user_id = ? AND deleted_at IS NULL
     ORDER BY is_default DESC, created_at ASC`,
    [userId]
  );
  return rows.map(mapRow);
}

export async function addAccount(
  userId: number,
  rawNumber: string,
  accountName: string
): Promise<PayoutAccount> {
  const accountNumber = normalizeGcashNumber(rawNumber);
  const name = accountName.trim();
  if (name.length < 2) {
    throw new PayoutAccountError('invalid_name', 'Account name is required');
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.execute<any[]>(
      `SELECT * FROM payout_accounts
       WHERE user_id = ? AND channel = 'GCASH' AND account_number = ? AND deleted_at IS NULL`,
      [userId, accountNumber]
    );
    if (existing.length > 0) {
      await conn.commit();
      return mapRow(existing[0]);
    }

    const [[counts]] = await conn.execute<any[]>(
      'SELECT COUNT(*) AS n FROM payout_accounts WHERE user_id = ? AND deleted_at IS NULL',
      [userId]
    );
    if (Number(counts.n) >= 5) {
      throw new PayoutAccountError('too_many_accounts', 'You can save at most 5 payout accounts');
    }

    const isDefault = Number(counts.n) === 0 ? 1 : 0;
    const [res] = await conn.execute<any>(
      `INSERT INTO payout_accounts (user_id, channel, account_number, account_name, is_default)
       VALUES (?, 'GCASH', ?, ?, ?)`,
      [userId, accountNumber, name, isDefault]
    );

    const [created] = await conn.execute<any[]>('SELECT * FROM payout_accounts WHERE id = ?', [
      res.insertId,
    ]);
    await conn.commit();
    return mapRow(created[0]);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function setDefault(userId: number, accountId: number): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [owned] = await conn.execute<any[]>(
      'SELECT id FROM payout_accounts WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
      [accountId, userId]
    );
    if (owned.length === 0) {
      throw new PayoutAccountError('not_found', 'Payout account not found');
    }
    await conn.execute('UPDATE payout_accounts SET is_default = 0 WHERE user_id = ?', [userId]);
    await conn.execute('UPDATE payout_accounts SET is_default = 1 WHERE id = ?', [accountId]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Soft delete. The row stays so historical withdrawals keep their foreign key,
 * and the unique index includes deleted_at so the number can be added again.
 */
export async function removeAccount(userId: number, accountId: number): Promise<void> {
  const [res] = await pool.execute<any>(
    'UPDATE payout_accounts SET deleted_at = NOW(), is_default = 0 WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
    [accountId, userId]
  );
  if (res.affectedRows === 0) {
    throw new PayoutAccountError('not_found', 'Payout account not found');
  }
}
