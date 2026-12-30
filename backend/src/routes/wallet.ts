import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { getBalance } from '../services/wallet.js';
import {
  addAccount, listAccounts, removeAccount, setDefault, PayoutAccountError,
} from '../services/payoutAccounts.js';

export const walletRouter = Router();
walletRouter.use(requireAuth);

const userId = (req: any) => Number(req.auth.sub);

walletRouter.get('/', async (req, res) => {
  const balance = await getBalance(userId(req));
  res.json({
    currency: 'PHP',
    availableCentavos: balance.available,
    heldCentavos: balance.held,
  });
});

walletRouter.get('/ledger', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 25, 100);
  const [rows] = await pool.query<any[]>(
    `SELECT l.entry_type, l.amount_centavos, l.available_after, l.held_after,
            l.description, l.created_at, w.reference AS withdrawal_reference
     FROM ledger_entries l
     JOIN wallets wa ON wa.id = l.wallet_id
     LEFT JOIN withdrawals w ON w.id = l.withdrawal_id
     WHERE wa.user_id = ?
     ORDER BY l.id DESC LIMIT ?`,
    [userId(req), limit]
  );
  res.json({
    entries: rows.map((r) => ({
      type: r.entry_type,
      amountCentavos: Number(r.amount_centavos),
      availableAfter: Number(r.available_after),
      heldAfter: Number(r.held_after),
      description: r.description,
      withdrawalReference: r.withdrawal_reference,
      createdAt: r.created_at,
    })),
  });
});

walletRouter.get('/accounts', async (req, res) => {
  res.json({ accounts: await listAccounts(userId(req)) });
});

const addAccountBody = z.object({
  accountNumber: z.string().min(7).max(20),
  accountName: z.string().min(2).max(128),
});

walletRouter.post('/accounts', async (req, res) => {
  const body = addAccountBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: 'bad_request', message: 'accountNumber and accountName are required' });
    return;
  }
  try {
    const account = await addAccount(userId(req), body.data.accountNumber, body.data.accountName);
    res.status(201).json({ account });
  } catch (err) {
    if (err instanceof PayoutAccountError) {
      res.status(400).json({ error: err.code, message: err.message });
      return;
    }
    throw err;
  }
});

walletRouter.post('/accounts/:id/default', async (req, res) => {
  try {
    await setDefault(userId(req), Number(req.params.id));
    res.status(204).end();
  } catch (err) {
    if (err instanceof PayoutAccountError) {
      res.status(404).json({ error: err.code, message: err.message });
      return;
    }
    throw err;
  }
});

walletRouter.delete('/accounts/:id', async (req, res) => {
  try {
    await removeAccount(userId(req), Number(req.params.id));
    res.status(204).end();
  } catch (err) {
    if (err instanceof PayoutAccountError) {
      res.status(404).json({ error: err.code, message: err.message });
      return;
    }
    throw err;
  }
});
