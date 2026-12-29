import type { NextFunction, Request, Response } from 'express';
import { verifyAccessToken, type AccessClaims } from './tokens.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AccessClaims;
    }
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.get('authorization');
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'unauthorized', message: 'Missing bearer token' });
    return;
  }

  try {
    req.auth = verifyAccessToken(header.slice(7));
    next();
  } catch {
    res.status(401).json({ error: 'unauthorized', message: 'Invalid or expired token' });
  }
}

/** Gate a route on a permission slug, e.g. requirePermission('user.suspend'). */
export function requirePermission(slug: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    if (!req.auth.perms.includes(slug)) {
      res.status(403).json({ error: 'forbidden', message: `Requires permission: ${slug}` });
      return;
    }
    next();
  };
}
