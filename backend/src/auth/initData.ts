import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/** A Telegram user as it appears inside initData. */
export const telegramUserSchema = z.object({
  id: z.number().int().positive(),
  first_name: z.string().min(1).max(64),
  last_name: z.string().max(64).optional(),
  username: z.string().max(32).optional(),
  language_code: z.string().max(8).optional(),
  is_premium: z.boolean().optional(),
  photo_url: z.string().url().max(512).optional(),
});

export type TelegramUser = z.infer<typeof telegramUserSchema>;

export class InitDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InitDataError';
  }
}

/** Reject initData older than this; limits replay of a leaked string. */
const MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * Verify a Telegram Mini App initData string and return the user it describes.
 *
 * Telegram signs the payload with a key derived from the bot token, so a valid
 * hash proves the data came from Telegram and was not tampered with. See
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function verifyInitData(initData: string, botToken: string): TelegramUser {
  const params = new URLSearchParams(initData);

  const hash = params.get('hash');
  if (!hash) throw new InitDataError('initData is missing its hash');
  params.delete('hash');
  // 'signature' belongs to third-party validation and is excluded from the check string.
  params.delete('signature');

  const checkString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');

  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secretKey).update(checkString).digest('hex');

  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new InitDataError('initData signature does not match');
  }

  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate)) throw new InitDataError('initData has no auth_date');
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age > MAX_AGE_SECONDS) throw new InitDataError('initData has expired');
  if (age < -60) throw new InitDataError('initData is dated in the future');

  const rawUser = params.get('user');
  if (!rawUser) throw new InitDataError('initData has no user');

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawUser);
  } catch {
    throw new InitDataError('initData user is not valid JSON');
  }

  const result = telegramUserSchema.safeParse(parsed);
  if (!result.success) throw new InitDataError('initData user has an unexpected shape');

  return result.data;
}
