/**
 * Sends every approved withdrawal to the payout provider.
 *
 *   npm run payouts:dispatch
 *
 * Run it on a timer in production. Safe to run repeatedly: each withdrawal
 * carries its own idempotency key, so a double run cannot pay twice.
 */
import { pool } from '../src/db.js';
import { dispatchApproved } from '../src/services/payoutDispatcher.js';

const sent = await dispatchApproved();
console.log(sent === 0 ? 'Nothing approved and waiting.' : `Dispatched ${sent} withdrawal(s).`);
await pool.end();
