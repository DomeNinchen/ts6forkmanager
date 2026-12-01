// Self-service portal (roadmap #28/#29): a separate, optional area for ordinary TeamSpeak users. They sign
// in with their TeamSpeak identity - a one-time code arrives as a private message in TeamSpeak - and see
// only their own data. Set up per virtual server by an admin; off by default.

export interface PortalSettings {
  enabled: boolean;
  /** Server groups whose members may sign in; empty = every identity on the virtual server. */
  allowedGroups: number[];
  /** The private message carrying the code; must contain {code}. */
  codeMessage: string;
}

export const PORTAL_CODE_PLACEHOLDER = '{code}';
export const PORTAL_CODE_MESSAGE_MAX = 1000;
export const PORTAL_CODE_LENGTH = 8;
export const PORTAL_CODE_TTL_MS = 10 * 60_000;

export const PORTAL_DEFAULTS: PortalSettings = {
  enabled: false,
  allowedGroups: [],
  codeMessage: 'Your code for the self-service portal: {code}\nIt is valid for 10 minutes. If you did not ask for it, ignore this message.',
};

export function portalSettingsProblem(s: PortalSettings): string | null {
  if (!s || typeof s !== 'object') return 'settings missing';
  if (typeof s.enabled !== 'boolean') return 'enabled must be true or false';
  if (!Array.isArray(s.allowedGroups) || !s.allowedGroups.every((g) => Number.isInteger(g) && g > 0)) return 'allowedGroups must be a list of server group ids';
  if (typeof s.codeMessage !== 'string' || !s.codeMessage.includes(PORTAL_CODE_PLACEHOLDER)) return `codeMessage must contain ${PORTAL_CODE_PLACEHOLDER}`;
  if (s.codeMessage.length > PORTAL_CODE_MESSAGE_MAX) return `codeMessage is longer than ${PORTAL_CODE_MESSAGE_MAX} characters`;
  return null;
}

/** A virtual server the portal is open on, for the sign-in page. */
export interface PortalServerEntry {
  configId: number;
  sid: number;
  name: string;
}

export interface PortalTokens {
  accessToken: string;
  refreshToken: string;
}

/** "My profile": only the signed-in identity's own data. */
export interface PortalProfile {
  serverName: string;
  uid: string;
  nickname: string;
  online: boolean;
  groups: { sgid: number; name: string }[];
  linkedAt: string;
}

/** One linked identity, for the admin's list. */
export interface PortalLinkEntry {
  id: number;
  uid: string;
  nickname: string;
  cldbid: number;
  createdAt: string;
  lastLoginAt: string;
}
