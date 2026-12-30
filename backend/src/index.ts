import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { config } from './config.js';
import { bot } from './bot.js';
import { pingDb } from './db.js';
import { pingRedis } from './redis.js';
import { authRouter } from './routes/auth.js';
import { meRouter } from './routes/me.js';
import { walletRouter } from './routes/wallet.js';
import { withdrawalRouter, adminWithdrawalRouter } from './routes/withdrawals.js';
import { webhookRouter } from './routes/webhooks.js';

const app = express();

app.set('trust proxy', 1);
app.use(cors({ origin: config.corsOrigin, credentials: true }));
// Mounted before express.json: webhook signatures need the raw body.
app.use('/api/webhooks', webhookRouter);

app.use(express.json({ limit: '64kb' }));

app.get(['/health', '/api/health'], async (_req, res) => {
  const checks = { db: 'down', redis: 'down' };
  try {
    await pingDb();
    checks.db = 'up';
  } catch { /* stays down */ }
  try {
    await pingRedis();
    checks.redis = 'up';
  } catch { /* stays down */ }

  const healthy = Object.values(checks).every((v) => v === 'up');
  res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', ...checks });
});

app.use('/api/auth', authRouter);
app.use('/api/me', meRouter);
app.use('/api/wallet', walletRouter);
app.use('/api/withdrawals', withdrawalRouter);
app.use('/api/admin/withdrawals', adminWithdrawalRouter);

app.use((_req, res) => {
  res.status(404).json({ error: 'not_found' });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[api]', err);
  res.status(500).json({ error: 'internal' });
});

const server = app.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port}`);
});

// Long polling in development only; production on AWS should use webhooks.
if (config.env === 'development') {
  if (!config.bot.webAppUrl.startsWith('https://')) {
    console.warn(
      `[bot] WEBAPP_URL is ${config.bot.webAppUrl} - Telegram requires HTTPS for Mini App buttons, so /start will not show one`
    );
  }
  bot.start({
    onStart: (info) => console.log(`[bot] @${info.username} started (long polling)`),
  });
}

async function shutdown(signal: string) {
  console.log(`\n[app] ${signal} received, shutting down`);
  await bot.stop().catch(() => {});
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
