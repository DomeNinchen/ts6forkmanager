import type { Request, Response, NextFunction } from 'express';
import type { PortalUser, PrismaClient } from '../generated/prisma/client.js';
import { verifyPortalAccess } from '../utils/portal-auth.js';
import { getPortalSettings } from '../utils/portal.js';

declare global {
  namespace Express {
    interface Request {
      portalUser?: PortalUser;
    }
  }
}

/**
 * The portal's own sign-in check, the counterpart of authMiddleware: only portal access tokens pass (an
 * admin token fails on the key), the linked identity must still exist (an admin may have unlinked it),
 * and the portal must still be on for its virtual server - off answers 404 like an unknown route.
 */
export async function portalAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) { res.status(401).json({ error: 'No token provided' }); return; }
  let payload;
  try { payload = verifyPortalAccess(header.substring(7)); }
  catch { res.status(401).json({ error: 'Invalid or expired token' }); return; }
  try {
    const prisma = req.app.locals.prisma as PrismaClient;
    const user = await prisma.portalUser.findUnique({ where: { id: payload.pid } });
    if (!user || user.serverConfigId !== payload.configId || user.sid !== payload.sid) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    if (!(await getPortalSettings(prisma, user.serverConfigId, user.sid)).enabled) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    req.portalUser = user;
    next();
  } catch (err) { next(err); }
}
