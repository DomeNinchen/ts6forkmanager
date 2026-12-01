import { Router, Request, Response } from 'express';
import type { PortalProfile, PortalServerEntry } from '@ts6/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { ConnectionPool } from '../ts-client/connection-pool.js';
import type { WebQueryClient } from '../ts-client/webquery-client.js';
import { AppError } from '../middleware/error-handler.js';
import { portalAuth } from '../middleware/portal-auth.js';
import { PortalCodes } from '../utils/portal-codes.js';
import { endPortalSignIn, issuePortalTokens, refreshPortalTokens } from '../utils/portal-auth.js';
import { findPortalIdentity, getPortalSettings, portalAllows, portalCodeMessage } from '../utils/portal.js';
import { parseClientList } from '../utils/support-queue.js';

// The self-service portal's public API (roadmap #28/#29), mounted in front of authMiddleware and never
// behind it: sign-in by one-time code, the portal's own token refresh, and the signed-in user's own data.
// Every route of a virtual server whose portal is off answers 404.
export const portalRoutes: Router = Router();
export const portalCodes = new PortalCodes();

const IDENTITY_MAX = 128;

const prismaOf = (req: Request) => req.app.locals.prisma as PrismaClient;
function clientOf(req: Request, configId: number): WebQueryClient {
  const client = (req.app.locals.connectionPool as ConnectionPool).tryGetClient(configId);
  if (!client) throw new AppError(503, 'The TeamSpeak server cannot be reached right now');
  return client;
}
const first = (r: any) => (Array.isArray(r) ? r[0] : r) ?? {};
async function serverName(client: WebQueryClient, sid: number, fallback: string): Promise<string> {
  try { return String(first(await client.execute(sid, 'serverinfo')).virtualserver_name || fallback); } catch { return fallback; }
}

// The virtual servers the portal is open on, for the sign-in page.
portalRoutes.get('/servers', async (req: Request, res: Response, next) => {
  try {
    const prisma = prismaOf(req);
    const rows = await prisma.portalSettings.findMany({ include: { serverConfig: { select: { name: true, enabled: true } } } });
    const out: PortalServerEntry[] = [];
    for (const row of rows) {
      if (!row.serverConfig.enabled || !(await getPortalSettings(prisma, row.serverConfigId, row.sid)).enabled) continue;
      const client = (req.app.locals.connectionPool as ConnectionPool).tryGetClient(row.serverConfigId);
      const fallback = `${row.serverConfig.name} #${row.sid}`;
      out.push({ configId: row.serverConfigId, sid: row.sid, name: client ? await serverName(client, row.sid, fallback) : fallback });
    }
    res.json(out);
  } catch (err) { next(err); }
});

/**
 * Starts a sign-in. The answer is the same whoever was named (his decision 3) and comes before the
 * TeamSpeak lookup, so neither its content nor its timing tells whether the identity exists or is online.
 */
portalRoutes.post('/login/request', async (req: Request, res: Response, next) => {
  try {
    const configId = Number(req.body?.configId);
    const sid = Number(req.body?.sid);
    const identity = req.body?.identity;
    if (!Number.isInteger(configId) || !Number.isInteger(sid) || sid < 1) throw new AppError(400, 'configId and sid are required');
    if (typeof identity !== 'string' || !identity.trim() || identity.length > IDENTITY_MAX) throw new AppError(400, 'identity must be a nickname or a unique ID');
    const prisma = prismaOf(req);
    const settings = await getPortalSettings(prisma, configId, sid);
    if (!settings.enabled) throw new AppError(404, 'Not found');
    const client = clientOf(req, configId);
    const { requestId, code } = portalCodes.open(configId, sid);
    res.json({ requestId });

    void (async () => {
      const online = parseClientList(await client.execute(sid, 'clientlist', { '-uid': '', '-groups': '' }));
      const mine = findPortalIdentity(online, identity);
      if (!mine.length || !portalAllows(settings, mine.flatMap((c) => c.groups))) return;
      if (!portalCodes.attach(requestId, { uid: mine[0].uid, cldbid: mine[0].cldbid, nickname: mine[0].nickname })) return;
      const msg = portalCodeMessage(settings, code);
      for (const c of mine) {
        await client.execute(sid, 'sendtextmessage', { targetmode: 1, target: c.clid, msg })
          .catch((err: any) => console.warn(`[Portal] Code to clid ${c.clid} on ${configId}/${sid} failed: ${err?.code ?? ''} ${err?.message ?? err}`));
      }
    })().catch((err: any) => console.warn(`[Portal] Sign-in lookup on ${configId}/${sid} failed: ${err?.code ?? ''} ${err?.message ?? err}`));
  } catch (err) { next(err); }
});

// The code from the private message: links the identity (first time) and signs it in.
portalRoutes.post('/login/verify', async (req: Request, res: Response, next) => {
  try {
    const { requestId, code } = req.body ?? {};
    if (typeof requestId !== 'string' || typeof code !== 'string') throw new AppError(400, 'requestId and code are required');
    const hit = portalCodes.verify(requestId, code);
    if (!hit) throw new AppError(401, 'The code is wrong or no longer valid');
    const prisma = prismaOf(req);
    if (!(await getPortalSettings(prisma, hit.configId, hit.sid)).enabled) throw new AppError(404, 'Not found');
    const { uid, cldbid, nickname } = hit.identity;
    const user = await prisma.portalUser.upsert({
      where: { serverConfigId_sid_uid: { serverConfigId: hit.configId, sid: hit.sid, uid } },
      create: { serverConfigId: hit.configId, sid: hit.sid, uid, cldbid, nickname },
      update: { cldbid, nickname, lastLoginAt: new Date() },
    });
    res.json(await issuePortalTokens(prisma, user));
  } catch (err) { next(err); }
});

portalRoutes.post('/auth/refresh', async (req: Request, res: Response, next) => {
  try {
    const token = req.body?.refreshToken;
    if (typeof token !== 'string' || !token) throw new AppError(400, 'Refresh token required');
    const tokens = await refreshPortalTokens(prismaOf(req), token);
    if (!tokens) throw new AppError(401, 'Invalid refresh token');
    res.json(tokens);
  } catch (err) { next(err); }
});

portalRoutes.post('/auth/logout', async (req: Request, res: Response, next) => {
  try {
    const token = req.body?.refreshToken;
    if (typeof token === 'string' && token) await endPortalSignIn(prismaOf(req), token);
    res.status(204).send();
  } catch (err) { next(err); }
});

// "My profile": read-only, the signed-in identity's own data only.
portalRoutes.get('/me', portalAuth, async (req: Request, res: Response, next) => {
  try {
    const user = req.portalUser!;
    const prisma = prismaOf(req);
    const client = clientOf(req, user.serverConfigId);
    const online = parseClientList(await client.execute(user.sid, 'clientlist', { '-uid': '', '-groups': '' })).filter((c) => c.uid === user.uid);
    // No group at all answers with an error on TeamSpeak's side ("empty result set").
    const rows: any[] = await client.execute(user.sid, 'servergroupsbyclientid', { cldbid: user.cldbid }).catch(() => []);
    const groups = (Array.isArray(rows) ? rows : [rows]).filter((g) => g?.sgid).map((g) => ({ sgid: Number(g.sgid), name: String(g.name ?? '') }));
    const settings = await getPortalSettings(prisma, user.serverConfigId, user.sid);
    if (!portalAllows(settings, groups.map((g) => g.sgid))) throw new AppError(403, 'Your server groups do not give access to the portal');
    const nickname = online[0]?.nickname ?? user.nickname;
    if (nickname !== user.nickname) await prisma.portalUser.update({ where: { id: user.id }, data: { nickname } });
    const profile: PortalProfile = {
      serverName: await serverName(client, user.sid, `#${user.sid}`),
      uid: user.uid,
      nickname,
      online: online.length > 0,
      groups,
      linkedAt: user.createdAt.toISOString(),
    };
    res.json(profile);
  } catch (err) { next(err); }
});
