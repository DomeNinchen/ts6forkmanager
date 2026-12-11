import { useTranslation } from 'react-i18next';
import type { LucideIcon } from 'lucide-react';
import { Circle, CircleDot, Clock, MicOff, Moon, Terminal, VolumeX } from 'lucide-react';
import { isBuiltinIconId, normalizeIconId } from '@ts6/common';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { IconImage } from '@/components/icons/IconImage';
import { cn } from '@/lib/utils';

/** Server group icons shown next to a name before the rest fold into "+N" (his choice, #527). */
export const MAX_GROUP_ICONS = 5;

export interface TreeClient {
  clid: number;
  cid: number;
  nickname: string;
  isQuery: boolean;
  away: boolean;
  awayMessage: string;
  inputMuted: boolean;
  outputMuted: boolean;
  recording: boolean;
  /** client_idle_time; TS6 reports it in milliseconds. */
  idleMs: number;
  servergroups: number[];
}

export interface TreeGroup {
  sgid: number;
  name: string;
  iconId: number;
  sortid: number;
}

/** One clientlist row (-away -voice -times -groups) as the tree uses it. */
export function toTreeClient(c: Record<string, unknown>): TreeClient {
  return {
    clid: Number(c.clid),
    cid: Number(c.cid),
    nickname: String(c.client_nickname || '?'),
    isQuery: String(c.client_type) === '1',
    away: Number(c.client_away) === 1,
    awayMessage: String(c.client_away_message ?? ''),
    inputMuted: Number(c.client_input_muted) === 1,
    outputMuted: Number(c.client_output_muted) === 1,
    recording: Number(c.client_is_recording) === 1,
    idleMs: Number(c.client_idle_time) || 0,
    servergroups: String(c.client_servergroups ?? '').split(',').map(Number).filter((n) => n > 0),
  };
}

/** servergrouplist rows by sgid. */
export function toTreeGroups(list: unknown): Map<number, TreeGroup> {
  const map = new Map<number, TreeGroup>();
  if (!Array.isArray(list)) return map;
  for (const g of list) {
    const sgid = Number(g.sgid);
    map.set(sgid, { sgid, name: String(g.name ?? sgid), iconId: normalizeIconId(g.iconid), sortid: Number(g.sortid) || 0 });
  }
  return map;
}

/** The client's groups in the server's own order (sortid, then id), the way TeamSpeak lists them. */
export function clientGroups(client: TreeClient, groups: Map<number, TreeGroup>): TreeGroup[] {
  return client.servergroups
    .map((id) => groups.get(id))
    .filter((g): g is TreeGroup => !!g)
    .sort((a, b) => a.sortid - b.sortid || a.sgid - b.sgid);
}

function StatusIcon({ icon: Icon, label, className, small }: { icon: LucideIcon; label: string; className?: string; small?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={label} className="inline-flex shrink-0">
          <Icon className={cn(small ? 'h-3 w-3' : 'h-3.5 w-3.5', className)} />
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

interface ClientTreeEntryProps {
  client: TreeClient;
  depth: number;
  idleAfterMs: number;
  /** Empty when the role may not read server groups: then no icons, and nothing asked for. */
  groups: Map<number, TreeGroup>;
}

export function ClientTreeEntry({ client, depth, idleAfterMs, groups }: ClientTreeEntryProps) {
  const { t } = useTranslation();
  const idle = !client.away && client.idleMs >= idleAfterMs;
  const idleMinutes = Math.floor(client.idleMs / 60000);

  // Presence is the main symbol; audio and recording follow as small extras.
  const main = client.isQuery
    ? { icon: Terminal, label: t('pages.channels.status.query'), className: 'text-muted-foreground' }
    : client.away
      ? { icon: Moon, label: client.awayMessage ? t('pages.channels.status.awayWith', { message: client.awayMessage }) : t('pages.channels.status.away'), className: 'text-amber-500' }
      : idle
        ? { icon: Clock, label: t('pages.channels.status.idle', { count: idleMinutes }), className: 'text-muted-foreground/70' }
        : { icon: Circle, label: t('pages.channels.status.active'), className: 'text-emerald-500 fill-emerald-500/30' };

  const withIcon = clientGroups(client, groups).filter((g) => g.iconId > 0 && !isBuiltinIconId(g.iconId));
  const shown = withIcon.slice(0, MAX_GROUP_ICONS);
  const hidden = withIcon.length - shown.length;

  return (
    <div
      className={cn('flex items-center gap-1.5 py-0.5 px-2 text-xs text-muted-foreground', idle && 'opacity-70')}
      style={{ paddingLeft: `${depth * 16 + 28}px` }}
    >
      <StatusIcon {...main} />
      <span className="truncate">{client.nickname}</span>
      {client.isQuery && <Badge variant="outline" className="text-[8px] px-1 py-0 h-3.5">{t('pages.channels.query')}</Badge>}
      {/* Muted speakers silence the microphone too, so that one icon says both. */}
      {client.outputMuted
        ? <StatusIcon small icon={VolumeX} label={t('pages.channels.status.outputMuted')} className="text-red-400" />
        : client.inputMuted && <StatusIcon small icon={MicOff} label={t('pages.channels.status.inputMuted')} className="text-red-400" />}
      {client.recording && <StatusIcon small icon={CircleDot} label={t('pages.channels.status.recording')} className="text-red-500" />}
      {shown.length > 0 && (
        <span className="ml-auto flex items-center gap-0.5 shrink-0">
          {shown.map((g) => (
            <Tooltip key={g.sgid}>
              <TooltipTrigger asChild>
                <span className="inline-flex"><IconImage iconId={g.iconId} size={14} alt={g.name} /></span>
              </TooltipTrigger>
              <TooltipContent>{g.name}</TooltipContent>
            </Tooltip>
          ))}
          {hidden > 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0} className="text-[10px] font-mono-data text-muted-foreground/80 px-0.5" aria-label={t('pages.channels.status.moreGroups', { count: hidden, names: withIcon.map((g) => g.name).join(', ') })}>
                  +{hidden}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                <ul className="space-y-0.5">{withIcon.map((g) => <li key={g.sgid}>{g.name}</li>)}</ul>
              </TooltipContent>
            </Tooltip>
          )}
        </span>
      )}
    </div>
  );
}
