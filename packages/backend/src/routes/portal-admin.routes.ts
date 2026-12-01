import { Router, Request, Response } from 'express';
import { normalizePortalSettings, portalSettingsProblem, type PortalLinkEntry, type PortalSettings } from '@ts6/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import { requireRole } from '../middleware/rbac.js';
import { AppError } from '../middleware/error-handler.js';
import { getPortalSettings } from '../utils/portal.js';

// The admin side of the self-service portal, per virtual server: switch it on, choose who may sign in,
// the code message, which functions are on and for whom, the operator's links, and the list of linked
// identities. Admin-only.
export const portalAdminRoutes: Router = Router({ mergeParams: true });

function scope(req: Request) {
  return {
    prisma: req.app.locals.prisma as PrismaClient,
    serverConfigId: parseInt(String(req.params.configId)),
    sid: parseInt(String(req.params.sid)),
  };
}

portalAdminRoutes.get('/settings', requireRole('admin'), async (req: Request, res: Response, next) => {
  try {
    const { prisma, serverConfigId, sid } = scope(req);
    res.json(await getPortalSettings(prisma, serverConfigId, sid));
  } catch (err) { next(err); }
});

portalAdminRoutes.put('/settings', requireRole('admin'), async (req: Request, res: Response, next) => {
  try {
    const { prisma, serverConfigId, sid } = scope(req);
    const problem = portalSettingsProblem(req.body as PortalSettings);
    if (problem) throw new AppError(400, `Invalid portal settings: ${problem}`);
    // Only the known fields are stored, without duplicates.
    const clean = normalizePortalSettings(req.body);
    const settings = JSON.stringify(clean);
    await prisma.portalSettings.upsert({
      where: { serverConfigId_sid: { serverConfigId, sid } },
      create: { serverConfigId, sid, settings },
      update: { settings },
    });
    res.json(clean);
  } catch (err) { next(err); }
});

portalAdminRoutes.get('/links', requireRole('admin'), async (req: Request, res: Response, next) => {
  try {
    const { prisma, serverConfigId, sid } = scope(req);
    const rows = await prisma.portalUser.findMany({ where: { serverConfigId, sid }, orderBy: { lastLoginAt: 'desc' } });
    const out: PortalLinkEntry[] = rows.map((r) => ({
      id: r.id, uid: r.uid, nickname: r.nickname, cldbid: r.cldbid,
      createdAt: r.createdAt.toISOString(), lastLoginAt: r.lastLoginAt.toISOString(),
    }));
    res.json(out);
  } catch (err) { next(err); }
});

// Unlinking ends every portal sign-in of that identity (its refresh tokens go with it; the next
// request with a still valid access token finds no identity and is refused).
portalAdminRoutes.delete('/links/:id', requireRole('admin'), async (req: Request, res: Response, next) => {
  try {
    const { prisma, serverConfigId, sid } = scope(req);
    const id = parseInt(String(req.params.id));
    const { count } = await prisma.portalUser.deleteMany({ where: { id, serverConfigId, sid } });
    if (!count) throw new AppError(404, 'Link not found');
    res.status(204).send();
  } catch (err) { next(err); }
});
