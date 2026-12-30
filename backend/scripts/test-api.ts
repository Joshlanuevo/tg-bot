import { createHmac } from 'node:crypto';
import { pool } from '../src/db.js';
import { adjustBalance } from '../src/services/wallet.js';

const TOKEN = process.env.BOT_TOKEN!;
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, x = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${x ? '  -> ' + x : ''}`);
  ok ? pass++ : fail++;
};

function initData(user: object) {
  const p = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify(user),
  });
  const cs = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  p.set('hash', createHmac('sha256', secret).update(cs).digest('hex'));
  return p.toString();
}

const login = async (u: object) =>
  (await (await fetch(BASE + '/api/auth/telegram', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ initData: initData(u) }),
  })).json()) as any;

const api = (tok: string, path: string, method = 'GET', body?: unknown) =>
  fetch(BASE + path, {
    method,
    headers: { authorization: `Bearer ${tok}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

const ALICE_TG = 910000001, ADMIN_TG = 910000002;

async function purge() {
  const [rows] = await pool.query<any[]>('SELECT id FROM users WHERE telegram_id IN (?)', [[ALICE_TG, ADMIN_TG]]);
  const ids = rows.map((r: any) => r.id);
  if (!ids.length) return;
  await pool.query('DELETE FROM ledger_entries WHERE wallet_id IN (SELECT id FROM wallets WHERE user_id IN (?))', [ids]);
  await pool.query('DELETE FROM withdrawal_events WHERE withdrawal_id IN (SELECT id FROM withdrawals WHERE user_id IN (?))', [ids]);
  await pool.query('DELETE FROM withdrawals WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM payout_accounts WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM wallets WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM sessions WHERE user_id IN (?)', [ids]);
  await pool.query('DELETE FROM users WHERE id IN (?)', [ids]);
}

async function main() {
  await purge();

  const alice = await login({ id: ALICE_TG, first_name: 'Alice' });
  const admin = await login({ id: ADMIN_TG, first_name: 'Admin' });
  if (!alice?.user || !admin?.user) {
    console.error('login failed:', JSON.stringify({ alice, admin }, null, 2));
    process.exit(1);
  }
  const A = alice.accessToken;

  // Promote the admin user and re-login so the JWT carries the new perms.
  await pool.execute(
    `INSERT IGNORE INTO user_roles (user_id, role_id)
     SELECT ?, id FROM roles WHERE slug='admin'`, [admin.user.id]
  );
  const ADM = (await login({ id: ADMIN_TG, first_name: 'Admin' })).accessToken;

  // ---- payout accounts ----
  let r = await api(A, '/api/wallet/accounts', 'POST', { accountNumber: '+63 917 123 4567', accountName: 'Alice Cruz' });
  let j: any = await r.json();
  check('add account normalizes +63 to 09', r.status === 201 && j.account?.accountNumber === '09171234567', j.account?.accountNumber);
  check('first account becomes default', j.account?.isDefault === true);
  const acctId = j.account.id;

  r = await api(A, '/api/wallet/accounts', 'POST', { accountNumber: '09171234567', accountName: 'Alice Cruz' });
  j = await r.json();
  check('re-adding the same number returns the existing one', j.account?.id === acctId);

  r = await api(A, '/api/wallet/accounts', 'POST', { accountNumber: '12345', accountName: 'Bad' });
  check('invalid GCash number rejected', r.status === 400, String(r.status));

  // ---- empty wallet ----
  j = await (await api(A, '/api/wallet')).json();
  check('balance starts at zero', j.availableCentavos === 0);

  r = await api(A, '/api/withdrawals', 'POST', { amountCentavos: 100000, payoutAccountId: acctId, clientRequestId: 'api-test-0001' });
  check('withdrawal without funds -> 409', r.status === 409, String(r.status));

  // ---- fund and withdraw ----
  await adjustBalance(Number(alice.user.id), 5_000_00, 'api test seed', Number(alice.user.id));

  r = await api(A, '/api/withdrawals', 'POST', { amountCentavos: 1_000_00, payoutAccountId: acctId, clientRequestId: 'api-test-0001' });
  j = await r.json();
  check('withdrawal created', r.status === 201 && j.withdrawal?.status === 'pending_review', String(r.status));
  const ref = j.withdrawal.reference;

  j = await (await api(A, '/api/wallet')).json();
  check('funds moved to held', j.availableCentavos === 4_000_00 && j.heldCentavos === 1_000_00,
    `avail ${j.availableCentavos} held ${j.heldCentavos}`);

  r = await api(A, '/api/withdrawals', 'POST', { amountCentavos: 1_000_00, payoutAccountId: acctId, clientRequestId: 'api-test-0001' });
  j = await r.json();
  check('retry with same clientRequestId is idempotent', r.status === 200 && j.duplicate === true && j.withdrawal.reference === ref);

  // ---- authorization ----
  r = await api(A, '/api/admin/withdrawals');
  check('plain user cannot see the review queue', r.status === 403, String(r.status));

  r = await api(ADM, '/api/admin/withdrawals');
  j = await r.json();
  check('admin sees pending queue', r.status === 200 && j.withdrawals.some((w: any) => w.reference === ref), String(r.status));

  // ---- self-review guard ----
  const adminWd = await api(ADM, '/api/wallet/accounts', 'POST', { accountNumber: '09181112222', accountName: 'Admin A' });
  const adminAcct = (await adminWd.json()).account.id;
  await adjustBalance(Number(admin.user.id), 1_000_00, 'api test seed', Number(admin.user.id));
  const own = await (await api(ADM, '/api/withdrawals', 'POST', { amountCentavos: 500_00, payoutAccountId: adminAcct, clientRequestId: 'admin-own-0001' })).json();
  r = await api(ADM, `/api/admin/withdrawals/${own.withdrawal.reference}/review`, 'POST', { decision: 'approved' });
  check('admin cannot review their own withdrawal', r.status === 403, String(r.status));

  // ---- approve ----
  r = await api(ADM, `/api/admin/withdrawals/${ref}/review`, 'POST', { decision: 'approved', note: 'looks fine' });
  j = await r.json();
  check('admin approves', r.status === 200 && j.withdrawal.status === 'approved', String(r.status));

  r = await api(ADM, `/api/admin/withdrawals/${ref}/review`, 'POST', { decision: 'rejected' });
  check('cannot reject an approved withdrawal', r.status === 409, String(r.status));

  // ---- ledger visible to user ----
  j = await (await api(A, '/api/wallet/ledger')).json();
  check('ledger lists entries newest first', j.entries.length >= 2 && j.entries[0].type === 'hold', j.entries[0]?.type);

  // ---- cross-user isolation ----
  r = await api(ADM, `/api/withdrawals/${ref}`);
  check('another user cannot read this withdrawal', r.status === 404, String(r.status));

  await purge();
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
