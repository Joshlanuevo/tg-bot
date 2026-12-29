import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { InitDataError, verifyInitData } from '../auth/initData.js';
import { createSession, revokeSession, rotateSession, signAccessToken } from '../auth/tokens.js';
import { findById, upsertFromTelegram } from '../repositories/users.js';

export const authRouter = Router();

const loginBody = z.object({ initData: z.string().min(1).max(4096) });

authRouter.post('/telegram', async (req, res) => {
  const body = loginBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: 'bad_request', message: 'initData is required' });
    return;
  }

  let tgUser;
  try {
    tgUser = verifyInitData(body.data.initData, config.bot.token());
  } catch (err) {
    if (err instanceof InitDataError) {
      res.status(401).json({ error: 'invalid_init_data', message: err.message });
      return;
    }
    throw err;
  }

  const userId = await upsertFromTelegram(tgUser);
  const user = await findById(userId);
  if (!user) {
    res.status(500).json({ error: 'internal', message: 'User vanished after upsert' });
    return;
  }
  if (user.status !== 'active') {
    res.status(403).json({ error: 'account_' + user.status });
    return;
  }

  const accessToken = signAccessToken({
    sub: String(user.id),
    tid: String(user.telegramId),
    role: user.role,
    perms: user.permissions,
  });
  const { refreshToken, expiresAt } = await createSession(user.id, {
    userAgent: req.get('user-agent'),
  });

  res.json({ accessToken, refreshToken, expiresAt, user });
});

const refreshBody = z.object({ refreshToken: z.string().min(1).max(256) });

authRouter.post('/refresh', async (req, res) => {
  const body = refreshBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: 'bad_request' });
    return;
  }

  const rotated = await rotateSession(body.data.refreshToken);
  if (!rotated) {
    res.status(401).json({ error: 'invalid_refresh_token' });
    return;
  }

  const user = await findById(rotated.userId);
  if (!user || user.status !== 'active') {
    res.status(403).json({ error: 'account_unavailable' });
    return;
  }

  const accessToken = signAccessToken({
    sub: String(user.id),
    tid: String(user.telegramId),
    role: user.role,
    perms: user.permissions,
  });

  res.json({ accessToken, refreshToken: rotated.refreshToken, expiresAt: rotated.expiresAt, user });
});

authRouter.post('/logout', async (req, res) => {
  const body = refreshBody.safeParse(req.body);
  if (body.success) await revokeSession(body.data.refreshToken);
  res.status(204).end();
});
