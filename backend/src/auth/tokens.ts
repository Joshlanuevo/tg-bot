import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { pool } from '../db.js';

export type AccessClaims = {
  sub: string;
  tid: string;
  role: string;
  perms: string[];
};

const REFRESH_TTL_DAYS = 30;

export function signAccessToken(claims: AccessClaims): string {
  return jwt.sign(claims, config.jwtSecret(), {
    expiresIn: config.jwtExpiresIn,
    issuer: 'jmbot',
  } as jwt.SignOptions);
}

export function verifyAccessToken(token: string): AccessClaims {
  return jwt.verify(token, config.jwtSecret(), { issuer: 'jmbot' }) as AccessClaims;
}

const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

/** Issues an opaque refresh token and records only its hash. */
export async function createSession(
  userId: number,
  meta: { userAgent?: string; ip?: string }
): Promise<{ refreshToken: string; expiresAt: Date }> {
  const raw = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + REFRESH_TTL_DAYS * 86_400_000);

  await pool.execute(
    `INSERT INTO sessions (id, user_id, refresh_token_hash, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [randomUUID(), userId, hashToken(raw), meta.userAgent?.slice(0, 255) ?? null, expiresAt]
  );

  return { refreshToken: raw, expiresAt };
}

/** Consumes a refresh token and issues a new one, so a stolen token is single-use. */
export async function rotateSession(
  rawToken: string
): Promise<{ userId: number; refreshToken: string; expiresAt: Date } | null> {
  const [rows] = await pool.execute<any[]>(
    `SELECT id, user_id FROM sessions
     WHERE refresh_token_hash = ? AND revoked_at IS NULL AND expires_at > NOW()`,
    [hashToken(rawToken)]
  );
  if (rows.length === 0) return null;

  const { id, user_id: userId } = rows[0];
  await pool.execute('UPDATE sessions SET revoked_at = NOW() WHERE id = ?', [id]);
  const next = await createSession(userId, {});
  return { userId, ...next };
}

export async function revokeSession(rawToken: string): Promise<void> {
  await pool.execute(
    'UPDATE sessions SET revoked_at = NOW() WHERE refresh_token_hash = ? AND revoked_at IS NULL',
    [hashToken(rawToken)]
  );
}
