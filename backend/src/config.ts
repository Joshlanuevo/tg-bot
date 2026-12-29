import 'dotenv/config';

/** Read an env var that must be present, at the point of use rather than at import. */
function requireEnv(key: string): string {
  const v = process.env[key];
  if (!v) {
    throw new Error(
      `Missing required env var: ${key}. Add it to backend/.env (see .env.example).`
    );
  }
  return v;
}

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  isProd: process.env.NODE_ENV === 'production',

  bot: {
    /** Throws only when the bot is actually started, so db tooling can run without it. */
    token: () => requireEnv('BOT_TOKEN'),
    username: process.env.BOT_USERNAME ?? '',
    webAppUrl: process.env.WEBAPP_URL ?? 'http://localhost:5173',
  },

  db: {
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'jmbot',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'jmbot',
  },

  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  jwtSecret: () => requireEnv('JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
} as const;
