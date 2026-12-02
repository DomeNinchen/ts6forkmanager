import { Router, Request, Response } from 'express';
import {
  RANK_ERROR_CODES, RANK_IMPORT_PREVIEW_MAX, cleanRankSettings, rankSettingsProblem,
  type RankFlowImportPreview, type RankFlowImportResult, type RankOldFlow, type RankSettings, type RankSystemView,
} from '@ts6/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { ConnectionPool } from '../ts-client/connection-pool.js';
import type { BotEngine } from '../bot-engine/engine.js';
import { requirePermission } from '../middleware/rbac.js';
import { AppError } from '../middleware/error-handler.js';
import { groupBlocked, readServerGroupFacts, type ServerGroupFacts } from '../utils/portal-groups.js';
import { importMax, rankCheckModes } from '../utils/rank-logic.js';
import { parseRankSettings, type RankSystemService } from '../utils/rank-system.js';

// The rank system's settings page (roadmap #38/#39). Everything here needs ranks.manage: it decides
// which server groups the manager gives out (an escalating permission, R8).
export const rankSystemRoutes: Router = Router({ mergeParams: true });

function scope(req: Request) {
  return {
    prisma: req.app.locals.prisma as PrismaClient,
    pool: req.app.locals.connectionPool as ConnectionPool,
    ranks: req.app.locals.rankSystem as RankSystemService,
    botEngine: req.app.locals.botEngine as BotEngine | undefined,
    serverConfigId: parseInt(String(req.params.configId)),
    sid: parseInt(String(req.params.sid)),
  };
}

/** The flows with a rankCheck node on this virtual server, and their stored times. */
async function oldFlows(prisma: PrismaClient, serverConfigId: number, sid: number) {
  const all = await prisma.botFlow.findMany({ where: { serverConfigId, virtualServerId: sid }, select: { id: true, name: true, enabled: true, flowData: true }, orderBy: { id: 'asc' } });
  const flows = all
    .map((f) => ({ f, modes: rankCheckModes(f.flowData) }))
    .filter((x) => x.modes.length > 0);
  const vars = flows.length
    ? await prisma.botVariable.findMany({ where: { flowId: { in: flows.map((x) => x.f.id) }, scope: 'flow', name: { startsWith: 'onlinetime_' } }, select: { flowId: true, name: true, value: true } })
    : [];
  const list: RankOldFlow[] = flows.map(({ f, modes }) => ({
    id: f.id,
    name: f.name,
    enabled: f.enabled,
    mode: modes.includes('accumulatedTime') ? 'accumulatedTime' : 'firstConnectionAge',
    clients: importMax(vars.filter((v) => v.flowId === f.id)).size,
  }));
  return { list, vars };
}

async function view(req: Request): Promise<RankSystemView> {
  const { prisma, pool, ranks, serverConfigId, sid } = scope(req);
  const [row, members, flows] = await Promise.all([
    prisma.rankSystem.findUnique({ where: { serverConfigId_sid: { serverConfigId, sid } } }),
    prisma.rankMember.count({ where: { serverConfigId, sid, excluded: false } }),
    oldFlows(prisma, serverConfigId, sid),
  ]);
  let facts: ServerGroupFacts | null = null;
  try { facts = await readServerGroupFacts(prisma, pool.getClient(serverConfigId), serverConfigId, sid); } catch { /* the page shows ids then */ }
  return {
    enabled: row?.enabled ?? false,
    settings: parseRankSettings(row?.settings),
    status: ranks.status(serverConfigId, sid, members),
    oldFlows: flows.list,
    groups: facts ? [...facts.regular].map(([sgid, name]) => ({ sgid, name })).sort((a, b) => a.sgid - b.sgid) : [],
    blockedGroupIds: facts ? [facts.defaultGroup, ...facts.protectedIds].filter((g) => facts!.regular.has(g)) : [],
  };
}

rankSystemRoutes.get('/', requirePermission('ranks.manage'), async (req: Request, res: Response, next) => {
  try { res.json(await view(req)); } catch (err) { next(err); }
});

rankSystemRoutes.put('/', requirePermission('ranks.manage'), async (req: Request, res: Response, next) => {
  try {
    const { prisma, pool, ranks, serverConfigId, sid } = scope(req);
    const { enabled, settings } = req.body ?? {};
    if (typeof enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false');
    const problem = rankSettingsProblem(settings as RankSettings);
    if (problem) throw new AppError(400, `Invalid rank settings: ${problem}`);
    const clean = cleanRankSettings(settings as RankSettings);
    // Tier groups: regular, not the default group, not protected - read live, a group may have changed.
    if (clean.tiers.length) {
      const facts = await readServerGroupFacts(prisma, pool.getClient(serverConfigId), serverConfigId, sid);
      for (const t of clean.tiers) {
        const why = groupBlocked(facts, t.groupId);
        if (why) throw new AppError(400, `Server group ${t.groupId} cannot be a tier group (${why})`, why, RANK_ERROR_CODES.badTierGroup);
      }
    }
    // An old rank flow next to the rank system would give the groups the rank system takes away (his decision 7).
    if (enabled) {
      const running = (await oldFlows(prisma, serverConfigId, sid)).list.filter((f) => f.enabled);
      if (running.length) {
        throw new AppError(409, `Switch off the rank flows first: ${running.map((f) => f.name).join(', ')}`, undefined, RANK_ERROR_CODES.oldFlowsActive);
      }
    }
    await prisma.rankSystem.upsert({
      where: { serverConfigId_sid: { serverConfigId, sid } },
      create: { serverConfigId, sid, enabled, settings: JSON.stringify(clean) },
      update: { enabled, settings: JSON.stringify(clean) },
    });
    await ranks.reload(serverConfigId, sid);
    res.json(await view(req));
  } catch (err) { next(err); }
});

/** Per client the highest time across the old flows, against the rank system's own. */
async function importPlan(prisma: PrismaClient, serverConfigId: number, sid: number) {
  const { list, vars } = await oldFlows(prisma, serverConfigId, sid);
  const max = importMax(vars);
  const members = max.size
    ? await prisma.rankMember.findMany({ where: { serverConfigId, sid, cldbid: { in: [...max.keys()] } }, select: { cldbid: true, seconds: true, activeSeconds: true } })
    : [];
  const current = new Map(members.map((m) => [m.cldbid, m]));
  const rows = [...max].map(([cldbid, v]) => ({ cldbid, ...v, current: current.get(cldbid) ?? null })).sort((a, b) => b.seconds - a.seconds);
  return { flows: list, rows };
}

rankSystemRoutes.get('/flow-import', requirePermission('ranks.manage'), async (req: Request, res: Response, next) => {
  try {
    const { prisma, serverConfigId, sid } = scope(req);
    const plan = await importPlan(prisma, serverConfigId, sid);
    const preview: RankFlowImportPreview = {
      flows: plan.flows,
      changes: plan.rows.filter((r) => r.seconds > (r.current?.seconds ?? 0)).length,
      total: plan.rows.length,
      rows: plan.rows.slice(0, RANK_IMPORT_PREVIEW_MAX).map((r) => ({
        cldbid: r.cldbid,
        hours: r.seconds / 3600,
        currentHours: r.current ? r.current.seconds / 3600 : null,
        inSeveralFlows: r.flows > 1,
      })),
    };
    res.json(preview);
  } catch (err) { next(err); }
});

// Takes the times over (the higher value wins, so a second run adds nothing) and switches the old rank
// flows off in the same step (his decision 7).
rankSystemRoutes.post('/flow-import', requirePermission('ranks.manage'), async (req: Request, res: Response, next) => {
  try {
    const { prisma, botEngine, serverConfigId, sid } = scope(req);
    const plan = await importPlan(prisma, serverConfigId, sid);
    const from = `flows ${plan.flows.map((f) => `#${f.id}`).join(', ')}`;
    const ops: any[] = [];
    for (const r of plan.rows) {
      const cur = r.current?.seconds ?? 0;
      if (r.seconds <= cur) continue;
      const data = { seconds: r.seconds, activeSeconds: Math.max(r.current?.activeSeconds ?? 0, r.seconds) };
      ops.push(prisma.rankMember.upsert({
        where: { serverConfigId_sid_cldbid: { serverConfigId, sid, cldbid: r.cldbid } },
        create: { serverConfigId, sid, cldbid: r.cldbid, ...data },
        update: data,
      }));
      ops.push(prisma.rankAdjustment.create({ data: {
        serverConfigId, sid, cldbid: r.cldbid, deltaSeconds: r.seconds - cur, source: 'flow-import', reason: `taken over from ${from}`,
        userId: req.user?.id ?? null, username: req.user?.username ?? 'unknown',
      } }));
    }
    const running = plan.flows.filter((f) => f.enabled);
    if (running.length) ops.push(prisma.botFlow.updateMany({ where: { id: { in: running.map((f) => f.id) } }, data: { enabled: false } }));
    if (ops.length) await prisma.$transaction(ops);
    for (const f of running) await botEngine?.disableFlow(f.id);
    const result: RankFlowImportResult = { changed: plan.rows.filter((r) => r.seconds > (r.current?.seconds ?? 0)).length, flowsDisabled: running.length };
    res.json(result);
  } catch (err) { next(err); }
});
