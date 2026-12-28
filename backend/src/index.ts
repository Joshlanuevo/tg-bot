import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { bot } from './bot.js';
import { pingDb } from './db.js';
import { pingRedis } from './redis.js';

const app = express();

app.use(cors({ origin: config.corsOrigin, credentials: true }));
app.use(express.json());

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

app.get('/api/me', (_req, res) => {
  res.status(501).json({ error: 'not_implemented', message: 'Auth lands in Phase 1 / Week 1 task 4' });
});

const server = app.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port}`);
});

// Long polling in dev; switch to webhooks for production on AWS.
if (!config.isProd) {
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
