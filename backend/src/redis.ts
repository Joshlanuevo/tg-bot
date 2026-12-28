import { Redis } from 'ioredis';
import { config } from './config.js';

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

redis.on('error', (err: Error) => console.error('[redis]', err.message));

export async function pingRedis(): Promise<void> {
  if (redis.status === 'wait') await redis.connect();
  await redis.ping();
}
