// Self-service portal (roadmap #28/#29): a separate, optional area for ordinary TeamSpeak users. They sign
// in with their TeamSpeak identity - a one-time code arrives as a private message in TeamSpeak - and see
// only their own data. Set up per virtual server by an admin; off by default.

// ---- the portal's functions ----------------------------------------------------

/**
 * Every function of the portal, in the order of its navigation. A later function adds itself here with
 * `alwaysOn: false`: it then starts switched off on every virtual server, an admin switches it on and may
 * limit it to server groups (`PortalSettings.features`), and its backend routes sit behind
 * `requirePortalFeature` (backend middleware/portal-auth.ts). The frontend needs a page for each id
 * (frontend portal/features.tsx) and the names under `portal.features.<id>` in the translations.
 */
export const PORTAL_FEATURES = [
  { id: 'profile', alwaysOn: true },
] as const satisfies readonly PortalFeatureDefinition[];

export interface PortalFeatureDefinition {
  id: string;
  /** On for everyone who may sign in, not switchable (the profile). */
  alwaysOn: boolean;
}

export type PortalFeatureId = (typeof PORTAL_FEATURES)[number]['id'];

/** Who may use one switchable function on a virtual server. */
export interface PortalFeatureRights {
  enabled: boolean;
  /** Server groups whose members may use it; empty = everyone who may sign in to the portal. */
  groups: number[];
}

// ---- settings per virtual server -----------------------------------------------

export interface PortalSettings {
  enabled: boolean;
  /** Server groups whose members may sign in; empty = every identity on the virtual server. */
  allowedGroups: number[];
  /** The private message carrying the code; must contain {code}. */
  codeMessage: string;
  /**
   * Rights of the switchable functions, by function id. A function with no entry is off. A function
   * that needs settings of its own keeps them in its entry here (no schema change needed) and adds
   * them to portalSettingsProblem and normalizePortalSettings, which drop what they do not know.
   * normalizePortalSettings checks them per entry: a broken entry drops that one function, never the
   * whole portal.
   */
  features: Record<string, PortalFeatureRights>;
  /** The operator's privacy policy and legal notice, shown on every portal page; '' = none. */
  privacyUrl: string;
  imprintUrl: string;
}

export const PORTAL_CODE_PLACEHOLDER = '{code}';
export const PORTAL_CODE_MESSAGE_MAX = 1000;
export const PORTAL_CODE_LENGTH = 8;
export const PORTAL_CODE_TTL_MS = 10 * 60_000;
export const PORTAL_URL_MAX = 500;

const DEFAULT_CODE_MESSAGE = 'Your code for the self-service portal: {code}\nIt is valid for 10 minutes. If you did not ask for it, ignore this message.';

/** Fresh defaults (portal off). A function, so no caller can change a shared object. */
export function portalDefaults(): PortalSettings {
  return { enabled: false, allowedGroups: [], codeMessage: DEFAULT_CODE_MESSAGE, features: {}, privacyUrl: '', imprintUrl: '' };
}

const isGroupList = (v: unknown): v is number[] => Array.isArray(v) && v.every((g) => Number.isInteger(g) && g > 0);

function switchable(id: string, features: readonly PortalFeatureDefinition[]): boolean {
  return features.some((f) => f.id === id && !f.alwaysOn);
}

/**
 * '' or an absolute http(s) address. Anything else (javascript:, data:, a relative path) is refused:
 * the address ends up as a link on a public page.
 */
export function portalUrlProblem(url: unknown): string | null {
  if (typeof url !== 'string') return 'must be text';
  if (url === '') return null;
  if (url.length > PORTAL_URL_MAX) return `is longer than ${PORTAL_URL_MAX} characters`;
  if (!PORTAL_URL_PATTERN.test(url)) return 'must be a complete address starting with https:// or http://';
  return null;
}
// http(s)://, a host, then anything - no spaces or control characters anywhere (a browser would drop them
// and could make another address out of the rest).
const PORTAL_URL_PATTERN = /^https?:\/\/[^\u0000- \u007f/?#\\]+(?:[/?#][^\u0000- \u007f]*)?$/i;

/** What is wrong with settings an admin wants to save, or null. Strict: unknown functions are refused. */
export function portalSettingsProblem(s: PortalSettings, features: readonly PortalFeatureDefinition[] = PORTAL_FEATURES): string | null {
  if (!s || typeof s !== 'object') return 'settings missing';
  if (typeof s.enabled !== 'boolean') return 'enabled must be true or false';
  if (!isGroupList(s.allowedGroups)) return 'allowedGroups must be a list of server group ids';
  if (typeof s.codeMessage !== 'string' || !s.codeMessage.includes(PORTAL_CODE_PLACEHOLDER)) return `codeMessage must contain ${PORTAL_CODE_PLACEHOLDER}`;
  if (s.codeMessage.length > PORTAL_CODE_MESSAGE_MAX) return `codeMessage is longer than ${PORTAL_CODE_MESSAGE_MAX} characters`;
  if (!s.features || typeof s.features !== 'object' || Array.isArray(s.features)) return 'features must be an object';
  for (const [id, rights] of Object.entries(s.features)) {
    if (!switchable(id, features)) return `features: ${id} is not a function that can be switched`;
    if (!rights || typeof rights !== 'object' || typeof rights.enabled !== 'boolean') return `features.${id}.enabled must be true or false`;
    if (!isGroupList(rights.groups)) return `features.${id}.groups must be a list of server group ids`;
  }
  for (const key of ['privacyUrl', 'imprintUrl'] as const) {
    const problem = portalUrlProblem(s[key]);
    if (problem) return `${key} ${problem}`;
  }
  return null;
}

/**
 * Settings as stored (or sent), reduced to what this version knows: unknown fields and functions are
 * dropped (a function this version does not have, e.g. after going back to an older version, must not
 * switch the whole portal off), duplicates removed. Anything else that is broken gives the defaults,
 * which keep the portal off.
 */
export function normalizePortalSettings(raw: unknown, features: readonly PortalFeatureDefinition[] = PORTAL_FEATURES): PortalSettings {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const d = portalDefaults();
  const s: PortalSettings = {
    enabled: r.enabled === undefined ? d.enabled : (r.enabled as boolean),
    allowedGroups: isGroupList(r.allowedGroups) ? [...new Set(r.allowedGroups)] : (r.allowedGroups === undefined ? d.allowedGroups : (r.allowedGroups as number[])),
    codeMessage: r.codeMessage === undefined ? d.codeMessage : (r.codeMessage as string),
    features: {},
    privacyUrl: r.privacyUrl === undefined ? d.privacyUrl : (r.privacyUrl as string),
    imprintUrl: r.imprintUrl === undefined ? d.imprintUrl : (r.imprintUrl as string),
  };
  const f = r.features;
  if (f && typeof f === 'object' && !Array.isArray(f)) {
    for (const [id, rights] of Object.entries(f as Record<string, unknown>)) {
      if (!switchable(id, features) || !rights || typeof rights !== 'object') continue;
      const { enabled, groups } = rights as Record<string, unknown>;
      if (typeof enabled === 'boolean' && isGroupList(groups)) s.features[id] = { enabled, groups: [...new Set(groups)] };
    }
  }
  return portalSettingsProblem(s, features) ? portalDefaults() : s;
}

// ---- answers of the portal API -------------------------------------------------

/** A virtual server the portal is open on, for the sign-in page. */
export interface PortalServerEntry {
  configId: number;
  sid: number;
  name: string;
  privacyUrl: string;
  imprintUrl: string;
}

export interface PortalTokens {
  accessToken: string;
  refreshToken: string;
}

/** "My profile": only the signed-in identity's own data, plus what the portal frame needs. */
export interface PortalProfile {
  serverName: string;
  uid: string;
  nickname: string;
  online: boolean;
  groups: { sgid: number; name: string }[];
  linkedAt: string;
  /** The functions this identity may open right now, in navigation order. */
  features: PortalFeatureId[];
  privacyUrl: string;
  imprintUrl: string;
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
