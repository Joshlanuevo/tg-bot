process.env.PAYOUT_PROVIDER = 'mock';
process.env.MOCK_WEBHOOK_SECRET = 'test-secret';

import { pool } from '../src/db.js';
import { adjustBalance, getBalance } from '../src/services/wallet.js';
import { requestWithdrawal, reviewWithdrawal, findByReference } from '../src/services/withdrawals.js';
import { dispatchApproved } from '../src/services/payoutDispatcher.js';
import { getPayoutProvider } from '../src/payouts/index.js';
import type { MockPayoutProvider } from '../src/payouts/mock.js';

const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`);
  ok ? pass++ : fail++;
};

const TG = 920000001;

async function purge() {
  const [rows] = await pool.query<any[]>('SELECT id FROM users WHERE telegram_id = ?', [TG]);
  const ids = rows.map((r: any) => r.id);
  if (!ids.length) return;
  await pool.query('DELETE FROM ledger_entries WHERE wallet_id IN (SELECT id FROM wallets WHERE user_id IN (?))', [ids]);
  await pool.query('DELETE FROM withdrawal_events WHERE withdrawal_id IN (SELECT id FROM withdrawals WHERE user_id IN (?))', [ids]);
  await pool.query('DELETE FROM withdrawals WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM payout_accounts WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM wallets WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM users WHERE id IN (?)', [ids]);
  await pool.query("DELETE FROM provider_webhooks WHERE provider = 'mock'");
}

async function setup() {
  await purge();
  await pool.execute("INSERT INTO users (telegram_id, first_name) VALUES (?, 'PayoutTest')", [TG]);
  const [[u]] = await pool.execute<any[]>('SELECT id FROM users WHERE telegram_id = ?', [TG]);
  await pool.execute("INSERT INTO user_roles (user_id, role_id) SELECT ?, id FROM roles WHERE slug='user'", [u.id]);
  await pool.execute(
    `INSERT INTO payout_accounts (user_id, channel, account_number, account_name, is_default)
     VALUES (?, 'GCASH', '09171234567', 'Payout Test', 1)`, [u.id]
  );
  const [[a]] = await pool.execute<any[]>('SELECT id FROM payout_accounts WHERE user_id = ?', [u.id]);
  return { userId: Number(u.id), accountId: Number(a.id) };
}

/** Posts a signed callback at the live server, exactly as a provider would. */
async function sendWebhook(payload: object, tamper = false) {
  const mock = getPayoutProvider() as MockPayoutProvider;
  const { body, signature } = mock.signPayload(payload);
  return fetch(`${BASE}/api/webhooks/payouts/mock`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-mock-signature': tamper ? 'de'.repeat(32) : signature,
    },
    body,
  });
}

async function main() {
  const { userId, accountId } = await setup();
  await adjustBalance(userId, 10_000_00, 'payout test seed', userId);

  // ---- success path ----
  const { withdrawal } = await requestWithdrawal({
    userId, amountCentavos: 1_500_00, payoutAccountId: accountId, clientRequestId: 'payout-test-1',
  });
  await reviewWithdrawal(withdrawal.id, 'approved', userId);

  const sent = await dispatchApproved();
  check('dispatcher sent the approved withdrawal', sent === 1, String(sent));

  let after = await findByReference(withdrawal.reference);
  check('status is processing after dispatch', after?.status === 'processing', after?.status);

  let bal = await getBalance(userId);
  check('money still held while processing', bal.held === 1_500_00, `held ${bal.held}`);

  const [[wd]] = await pool.execute<any[]>('SELECT provider_reference FROM withdrawals WHERE id = ?', [withdrawal.id]);
  const providerRef = wd.provider_reference;
  check('provider reference stored', typeof providerRef === 'string' && providerRef.startsWith('mock_'), providerRef);

  // ---- tampered webhook rejected ----
  let r = await sendWebhook({ providerReference: providerRef, status: 'completed' }, true);
  check('tampered signature -> 401', r.status === 401, String(r.status));

  after = await findByReference(withdrawal.reference);
  check('tampered webhook changed nothing', after?.status === 'processing', after?.status);

  // ---- genuine completion ----
  r = await sendWebhook({ providerReference: providerRef, reference: withdrawal.reference, status: 'completed' });
  check('valid webhook -> 200', r.status === 200, String(r.status));

  after = await findByReference(withdrawal.reference);
  check('withdrawal completed', after?.status === 'completed', after?.status);

  bal = await getBalance(userId);
  check('held money settled', bal.available === 8_500_00 && bal.held === 0, `avail ${bal.available} held ${bal.held}`);

  // ---- replayed webhook ----
  r = await sendWebhook({ providerReference: providerRef, reference: withdrawal.reference, status: 'completed' });
  const replay: any = await r.json();
  bal = await getBalance(userId);
  check('replayed webhook acknowledged, not reapplied', r.status === 200 && replay.handled === false, JSON.stringify(replay));
  check('balance unchanged after replay', bal.available === 8_500_00 && bal.held === 0, `avail ${bal.available}`);

  // ---- failure path ----
  const second = await requestWithdrawal({
    userId, amountCentavos: 500_00, payoutAccountId: accountId, clientRequestId: 'payout-test-2',
  });
  await reviewWithdrawal(second.withdrawal.id, 'approved', userId);
  await dispatchApproved();
  const [[wd2]] = await pool.execute<any[]>('SELECT provider_reference FROM withdrawals WHERE id = ?', [second.withdrawal.id]);

  r = await sendWebhook({
    providerReference: wd2.provider_reference, reference: second.withdrawal.reference,
    status: 'failed', failureCode: 'INVALID_DESTINATION', failureMessage: 'account not found',
  });
  check('failure webhook -> 200', r.status === 200, String(r.status));

  const failed = await findByReference(second.withdrawal.reference);
  check('withdrawal marked failed', failed?.status === 'failed', failed?.status);

  bal = await getBalance(userId);
  check('failed payout returns the money', bal.available === 8_500_00 && bal.held === 0, `avail ${bal.available} held ${bal.held}`);

  // ---- unknown provider reference ----
  r = await sendWebhook({ providerReference: 'mock_does_not_exist', status: 'completed' });
  const unknown: any = await r.json();
  check('unknown reference acknowledged but not handled', r.status === 200 && unknown.handled === false, JSON.stringify(unknown));

  // ---- ledger invariant ----
  const [[inv]] = await pool.execute<any[]>(
    `SELECT w.available_centavos + w.held_centavos AS total, COALESCE(SUM(l.amount_centavos),0) AS ledger
     FROM wallets w LEFT JOIN ledger_entries l ON l.wallet_id = w.id
     WHERE w.user_id = ? GROUP BY w.id`, [userId]
  );
  check('ledger sum == wallet total', Number(inv.total) === Number(inv.ledger), `${inv.total} vs ${inv.ledger}`);

  await purge();
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
