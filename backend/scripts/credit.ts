/**
 * Credits a user's wallet, by Telegram id.
 *
 *   npm run credit -- <telegramId> <pesos> ["reason"]
 *
 * This is the operator stand-in for the deposit feature. Every credit lands in
 * the ledger as a normal entry, so the money has the same audit trail as any
 * other movement and `ledger sum == wallet total` still holds.
 */
import { pool } from '../src/db.js';
import { adjustBalance, getBalance } from '../src/services/wallet.js';
import { formatPeso, pesosToCentavos } from '../src/services/money.js';

const [telegramIdArg, pesosArg, ...reasonParts] = process.argv.slice(2);

if (!telegramIdArg || !pesosArg) {
  console.error('usage: npm run credit -- <telegramId> <pesos> ["reason"]');
  console.error('   eg: npm run credit -- 123456789 500 "manual top-up"');
  process.exit(1);
}

const telegramId = Number(telegramIdArg);
const pesos = Number(pesosArg);
if (!Number.isFinite(telegramId) || !Number.isFinite(pesos) || pesos === 0) {
  console.error('telegramId and pesos must be numbers, and pesos must not be zero');
  process.exit(1);
}

const [rows] = await pool.execute<any[]>(
  'SELECT id, first_name, username FROM users WHERE telegram_id = ?',
  [telegramId]
);
if (rows.length === 0) {
  console.error(
    `No user with telegram id ${telegramId}. They must open the Mini App once before they can be credited.`
  );
  await pool.end();
  process.exit(1);
}

const user = rows[0];
const centavos = pesosToCentavos(pesos);
const before = await getBalance(Number(user.id));

if (centavos < 0 && before.available + centavos < 0) {
  console.error(
    `Refusing to debit ${formatPeso(-centavos)}: available balance is only ${formatPeso(before.available)}`
  );
  await pool.end();
  process.exit(1);
}

const reason = reasonParts.join(' ') || 'manual operator credit';
const after = await adjustBalance(Number(user.id), centavos, reason, Number(user.id));

console.log(`${user.first_name}${user.username ? ` (@${user.username})` : ''} - telegram ${telegramId}`);
console.log(`  ${centavos >= 0 ? 'credited' : 'debited'}: ${formatPeso(Math.abs(centavos))}  (${reason})`);
console.log(`  available: ${formatPeso(before.available)} -> ${formatPeso(after.available)}`);
console.log(`  held:      ${formatPeso(before.held)}`);

await pool.end();
