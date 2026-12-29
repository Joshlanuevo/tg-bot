import { Router } from 'express';
import { requireAuth } from '../auth/middleware.js';
import { findById } from '../repositories/users.js';

export const meRouter = Router();

meRouter.get('/', requireAuth, async (req, res) => {
  const user = await findById(Number(req.auth!.sub));
  if (!user) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ user });
});
