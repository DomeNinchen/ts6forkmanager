import { PORTAL_CODE_PLACEHOLDER, PORTAL_DEFAULTS, portalSettingsProblem, type PortalSettings } from '@ts6/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { ListedClient } from './support-queue.js';

/** The portal settings of a virtual server; no row (or a broken one) = the defaults, which keep it off. */
export async function getPortalSettings(prisma: PrismaClient, serverConfigId: number, sid: number): Promise<PortalSettings> {
  const row = await prisma.portalSettings.findUnique({ where: { serverConfigId_sid: { serverConfigId, sid } } });
  if (!row) return { ...PORTAL_DEFAULTS };
  try {
    const merged = { ...PORTAL_DEFAULTS, ...JSON.parse(row.settings) } as PortalSettings;
    return portalSettingsProblem(merged) ? { ...PORTAL_DEFAULTS } : merged;
  } catch {
    return { ...PORTAL_DEFAULTS };
  }
}

/**
 * The online connections of the identity the visitor named (his decision B): an exact UID, or else the
 * exact nickname of an online client. Every connection of that UID is returned - a user may be
 * connected several times with one identity, and the code goes to all of them.
 */
export function findPortalIdentity(online: ListedClient[], input: string): ListedClient[] {
  const wanted = input.trim();
  if (!wanted) return [];
  const uid = online.find((c) => c.uid === wanted)?.uid ?? online.find((c) => c.nickname === wanted)?.uid;
  return uid ? online.filter((c) => c.uid === uid) : [];
}

/** His decision 7: an empty list lets every identity in, otherwise one of its server groups must be listed. */
export function portalAllows(s: PortalSettings, groups: number[]): boolean {
  return s.allowedGroups.length === 0 || groups.some((g) => s.allowedGroups.includes(g));
}

export function portalCodeMessage(s: PortalSettings, code: string): string {
  return s.codeMessage.split(PORTAL_CODE_PLACEHOLDER).join(code);
}
