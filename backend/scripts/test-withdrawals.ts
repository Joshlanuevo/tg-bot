import { pool } from '../src/db.js';
import { adjustBalance, getBalance } from '../src/services/wallet.js';
import {
  requestWithdrawal, reviewWithdrawal, markProcessing,
  completeWithdrawal, failWithdrawal, WithdrawalError,
} from '../src/services/withdrawals.js';
import { InvalidTransitionError } from '../src/services/withdrawalStatus.js';

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`);
  ok ? pass++ : fail++;
};

const TG_ID = 888000111;

/**
 * Withdrawals deliberately have no ON DELETE CASCADE, so a financial record
 * cannot vanish with its user. Test teardown therefore deletes in dependency
 * order rather than relying on the database to cascade.
 */
async function purge(telegramIds: number[]) {
  const [rows] = await pool.query<any[]>('SELECT id FROM users WHERE telegram_id IN (?)', [telegramIds]);
  const ids = rows.map((u: any) => u.id);
  if (!ids.length) return;
  await pool.query('DELETE FROM ledger_entries WHERE wallet_id IN (SELECT id FROM wallets WHERE user_id IN (?))', [ids]);
  await pool.query('DELETE FROM withdrawal_events WHERE withdrawal_id IN (SELECT id FROM withdrawals WHERE user_id IN (?))', [ids]);
  await pool.query('DELETE FROM withdrawals WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM payout_accounts WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM wallets WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM users WHERE id IN (?)', [ids]);
}

async function reset() {
  await purge([TG_ID, TG_ID + 1]);
  const c = await pool.getConnection();
  await c.execute(
    `INSERT INTO users (telegram_id, first_name) VALUES (?, 'LedgerTest')`, [TG_ID]
  );
  const [[u]] = await c.execute<any[]>('SELECT id FROM users WHERE telegram_id = ?', [TG_ID]);
  await c.execute(`INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE slug='user'`, [u.id]);
  await c.execute(
    `INSERT INTO payout_accounts (user_id, channel, account_number, account_name, is_default)
     VALUES (?, 'GCASH', '09171234567', 'Ledger Test', 1)`, [u.id]
  );
  const [[a]] = await c.execute<any[]>('SELECT id FROM payout_accounts WHERE user_id = ?', [u.id]);
  c.release();
  return { userId: Number(u.id), accountId: Number(a.id) };
}

/** The invariant that must hold no matter what: ledger sum == cached wallet. */
async function assertLedgerMatchesWallet(userId: number, label: string) {
  const [[row]] = await pool.execute<any[]>(
    `SELECT w.available_centavos AS av, w.held_centavos AS hd,
            COALESCE(SUM(l.amount_centavos),0) AS ledger_sum
     FROM wallets w LEFT JOIN ledger_entries l ON l.wallet_id = w.id
     WHERE w.user_id = ? GROUP BY w.id`, [userId]
  );
  const total = Number(row.av) + Number(row.hd);
  check(`ledger sum == wallet total (${label})`, total === Number(row.ledger_sum),
    `wallet ${total} vs ledger ${row.ledger_sum}`);
}

async function main() {
  const { userId, accountId } = await reset();

  // --- funding ---
  await adjustBalance(userId, 100_000_00, 'test seed', userId); // PHP 100,000
  let bal = await getBalance(userId);
  check('wallet funded', bal.available === 100_000_00, String(bal.available));

  // --- happy path hold ---
  const r1 = await requestWithdrawal({ userId, amountCentavos: 1_000_00, payoutAccountId: accountId, clientRequestId: 'req-1' });
  bal = await getBalance(userId);
  check('request holds funds', bal.available === 99_000_00 && bal.held === 1_000_00,
    `avail ${bal.available} held ${bal.held}`);
  check('starts pending_review', r1.withdrawal.status === 'pending_review', r1.withdrawal.status);
  await assertLedgerMatchesWallet(userId, 'after hold');

  // --- idempotency ---
  const r1b = await requestWithdrawal({ userId, amountCentavos: 1_000_00, payoutAccountId: accountId, clientRequestId: 'req-1' });
  bal = await getBalance(userId);
  check('same clientRequestId is idempotent', r1b.duplicate && r1b.withdrawal.id === r1.withdrawal.id);
  check('idempotent retry holds no extra money', bal.held === 1_000_00, String(bal.held));

  // --- reject returns funds ---
  await reviewWithdrawal(r1.withdrawal.id, 'rejected', userId, 'test reject');
  bal = await getBalance(userId);
  check('reject releases hold', bal.available === 100_000_00 && bal.held === 0,
    `avail ${bal.available} held ${bal.held}`);
  await assertLedgerMatchesWallet(userId, 'after reject');

  // --- full success path ---
  const r2 = await requestWithdrawal({ userId, amountCentavos: 2_500_00, payoutAccountId: accountId, clientRequestId: 'req-2' });
  await reviewWithdrawal(r2.withdrawal.id, 'approved', userId);
  await markProcessing(r2.withdrawal.id, 'xendit', 'disb-test-001');
  await completeWithdrawal(r2.withdrawal.id);
  bal = await getBalance(userId);
  check('completed settles held money', bal.available === 97_500_00 && bal.held === 0,
    `avail ${bal.available} held ${bal.held}`);
  await assertLedgerMatchesWallet(userId, 'after settle');

  // --- replayed webhook must not double-settle ---
  await completeWithdrawal(r2.withdrawal.id);
  bal = await getBalance(userId);
  check('replayed completion is a no-op', bal.available === 97_500_00 && bal.held === 0,
    `avail ${bal.available} held ${bal.held}`);

  // --- failure returns funds ---
  const r3 = await requestWithdrawal({ userId, amountCentavos: 500_00, payoutAccountId: accountId, clientRequestId: 'req-3' });
  await reviewWithdrawal(r3.withdrawal.id, 'approved', userId);
  await markProcessing(r3.withdrawal.id, 'xendit', 'disb-test-002');
  await failWithdrawal(r3.withdrawal.id, 'INVALID_DESTINATION', 'bad account');
  bal = await getBalance(userId);
  check('failure releases hold', bal.available === 97_500_00 && bal.held === 0,
    `avail ${bal.available} held ${bal.held}`);

  // --- illegal transition ---
  let threw = false;
  try { await completeWithdrawal(r1.withdrawal.id); } catch (e) { threw = e instanceof InvalidTransitionError; }
  check('cannot complete a rejected withdrawal', threw);

  // --- limits ---
  threw = false;
  try {
    await requestWithdrawal({ userId, amountCentavos: 10_00, payoutAccountId: accountId, clientRequestId: 'too-small' });
  } catch (e) { threw = e instanceof WithdrawalError && e.code === 'below_minimum'; }
  check('below minimum rejected', threw);

  threw = false;
  try {
    await requestWithdrawal({ userId, amountCentavos: 60_000_00, payoutAccountId: accountId, clientRequestId: 'too-big' });
  } catch (e) { threw = e instanceof WithdrawalError && e.code === 'above_maximum'; }
  check('above maximum rejected', threw);

  // --- CONCURRENCY: 8 parallel requests, only enough balance for some ---
  const { userId: u2, accountId: a2 } = await (async () => {
    await pool.execute(`INSERT INTO users (telegram_id, first_name) VALUES (?, 'RaceTest')`, [TG_ID + 1]);
    const [[u]] = await pool.execute<any[]>('SELECT id FROM users WHERE telegram_id = ?', [TG_ID + 1]);
    await pool.execute(`INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE slug='user'`, [u.id]);
    await pool.execute(
      `INSERT INTO payout_accounts (user_id, channel, account_number, account_name)
       VALUES (?, 'GCASH', '09179999999', 'Race Test')`, [u.id]);
    const [[a]] = await pool.execute<any[]>('SELECT id FROM payout_accounts WHERE user_id = ?', [u.id]);
    return { userId: Number(u.id), accountId: Number(a.id) };
  })();

  await adjustBalance(u2, 3_000_00, 'race seed', u2); // only 3 x PHP 1,000 fits

  const results = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) =>
      requestWithdrawal({ userId: u2, amountCentavos: 1_000_00, payoutAccountId: a2, clientRequestId: `race-${i}` })
    )
  );
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  const insufficient = results.filter(
    (r) => r.status === 'rejected' && (r.reason as any)?.code === 'insufficient_balance'
  ).length;
  const other = results.filter(
    (r) => r.status === 'rejected' && (r.reason as any)?.code !== 'insufficient_balance'
  );

  bal = await getBalance(u2);
  check('concurrent: no overdraft', bal.available >= 0, `avail ${bal.available}`);
  check('concurrent: held never exceeds funded', bal.held <= 3_000_00, `held ${bal.held}`);
  check('concurrent: exactly 3 succeeded', ok === 3, `${ok} ok, ${insufficient} insufficient`);
  if (other.length) console.log('    unexpected errors:', other.map((o: any) => o.reason?.code ?? o.reason?.message));
  await assertLedgerMatchesWallet(u2, 'after race');

  await purge([TG_ID, TG_ID + 1]);

  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
