import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Globe, Link2Off, UserRound } from 'lucide-react';
import {
  PORTAL_CODE_MESSAGE_MAX,
  PORTAL_CODE_PLACEHOLDER,
  PORTAL_FEATURES,
  PORTAL_URL_MAX,
  portalDefaults,
  portalSettingsProblem,
  portalUrlProblem,
  type PortalLinkEntry,
  type PortalSettings as Settings,
} from '@ts6/common';
import { portalAdminApi } from '@/api/portal.api';
import { useServerStore } from '@/stores/server.store';
import { useServerGroups } from '@/hooks/use-groups';
import { tsErrorMessage } from '@/lib/ts-errors';
import { formatTempDate } from '@/components/temporary-groups/TemporaryGroups';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState } from '@/components/shared/EmptyState';
import { PageLoader } from '@/components/shared/LoadingSpinner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';

const WIKI_DEPLOYMENT = 'https://github.com/DomeNinchen/ts6forkmanager/wiki/Deployment#a-public-self-service-portal';

type ServerGroupRow = { sgid: number; name: string };

/**
 * Ticks for server groups; nothing ticked means "no limit" wherever it is used here. A stored group that
 * TeamSpeak no longer lists (deleted since) stays visible and ticked, so it can be taken out: otherwise
 * the page would look like "no limit" while the backend still requires that group.
 */
function GroupChecklist({ groups, loaded, selected, onChange, label }: {
  groups: ServerGroupRow[];
  loaded: boolean;
  selected: number[];
  onChange: (next: number[]) => void;
  label: string;
}) {
  const { t } = useTranslation();
  const missing: ServerGroupRow[] = loaded
    ? selected.filter((id) => !groups.some((g) => g.sgid === id)).map((id) => ({ sgid: id, name: t('pages.portalSettings.unknownGroup', { id }) }))
    : [];
  return (
    <div role="group" aria-label={label} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {[...groups, ...missing].map((g) => (
        <label key={g.sgid} className="flex min-w-0 items-center gap-2">
          <Checkbox
            checked={selected.includes(g.sgid)}
            onCheckedChange={(v) => onChange(v === true ? [...selected, g.sgid] : selected.filter((x) => x !== g.sgid))}
          />
          <span className="truncate">{g.name}</span>
        </label>
      ))}
    </div>
  );
}

// Admin page of the self-service portal (roadmap #28/#29) for the selected virtual server.
export default function PortalSettings() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { selectedConfigId: c, selectedSid: s } = useServerStore();
  const settingsQ = useQuery({ queryKey: ['portal-settings', c, s], queryFn: () => portalAdminApi.settings(c!, s!), enabled: !!c && !!s });
  const linksQ = useQuery({ queryKey: ['portal-links', c, s], queryFn: () => portalAdminApi.links(c!, s!), enabled: !!c && !!s });
  const groupsQ = useServerGroups();
  const [draft, setDraft] = useState<Settings>(portalDefaults);
  const [unlink, setUnlink] = useState<PortalLinkEntry | null>(null);
  useEffect(() => { if (settingsQ.data) setDraft(settingsQ.data); }, [settingsQ.data]);

  const onError = (err: unknown) => toast.error(tsErrorMessage(err, t('components.bulkResult.unknownError'), t));
  const save = useMutation({
    mutationFn: (body: Settings) => portalAdminApi.save(c!, s!, body),
    onSuccess: (saved) => { qc.setQueryData(['portal-settings', c, s], saved); toast.success(t('pages.portalSettings.saved')); },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: number) => portalAdminApi.unlink(c!, s!, id),
    onSuccess: () => { setUnlink(null); qc.invalidateQueries({ queryKey: ['portal-links', c, s] }); toast.success(t('pages.portalSettings.unlinked')); },
    onError,
  });

  if (settingsQ.isLoading) return <PageLoader />;
  // Regular server groups only (type 1); templates and query groups cannot hold a portal user.
  const groups: ServerGroupRow[] = ((groupsQ.data ?? []) as any[])
    .filter((g) => String(g.type) === '1')
    .map((g) => ({ sgid: Number(g.sgid), name: String(g.name) }));
  const messageMissingCode = !draft.codeMessage.includes(PORTAL_CODE_PLACEHOLDER);
  const privacyUrlProblem = portalUrlProblem(draft.privacyUrl);
  const imprintUrlProblem = portalUrlProblem(draft.imprintUrl);
  const invalid = !!portalSettingsProblem(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settingsQ.data ?? portalDefaults());
  const portalUrl = `${window.location.origin}/portal`;
  const setFeature = (id: string, change: Partial<{ enabled: boolean; groups: number[] }>) =>
    setDraft((d) => {
      const current = (d.features[id] as typeof d.features[string] | undefined) ?? { enabled: false, groups: [] };
      return { ...d, features: { ...d.features, [id]: { ...current, ...change } } };
    });

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">{t('nav.items.portal')}</h1>
      <p className="max-w-3xl text-sm text-muted-foreground">{t('pages.portalSettings.intro')}</p>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">{t('pages.portalSettings.settingsTitle')}</CardTitle></CardHeader>
        <CardContent className="space-y-5 text-sm">
          <div className="flex items-center gap-3">
            <Switch id="portal-enabled" checked={draft.enabled} onCheckedChange={(v) => setDraft((d) => ({ ...d, enabled: v }))} />
            <Label htmlFor="portal-enabled">{t('pages.portalSettings.enabled')}</Label>
          </div>
          <p className="text-muted-foreground">
            {t('pages.portalSettings.address')} <code className="break-all font-mono text-xs text-foreground">{portalUrl}</code>
          </p>
          {/* Hosting (stage 2, his decision 6): what being public means for the setup in front of the manager. */}
          <div role="note" className="flex gap-2.5 rounded-md border border-border bg-muted/40 p-3 text-muted-foreground">
            <Globe className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
            <div className="space-y-1">
              <p className="font-medium text-foreground">{t('pages.portalSettings.hosting.title')}</p>
              <p>{t('pages.portalSettings.hosting.public')}</p>
              <p>{t('pages.portalSettings.hosting.proxy')}</p>
              <p>
                {t('pages.portalSettings.hosting.private')}{' '}
                <a href={WIKI_DEPLOYMENT} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-4 hover:underline">
                  {t('pages.portalSettings.hosting.wiki')}
                </a>
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <Label>{t('pages.portalSettings.groups')}</Label>
            <p className="text-muted-foreground">{t('pages.portalSettings.groupsHint')}</p>
            <GroupChecklist groups={groups} loaded={groupsQ.isSuccess} selected={draft.allowedGroups} label={t('pages.portalSettings.groups')}
              onChange={(next) => setDraft((d) => ({ ...d, allowedGroups: next }))} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="portal-message">{t('pages.portalSettings.message')}</Label>
            <Textarea id="portal-message" rows={3} maxLength={PORTAL_CODE_MESSAGE_MAX} value={draft.codeMessage}
              onChange={(e) => setDraft((d) => ({ ...d, codeMessage: e.target.value }))} />
            <p className="text-muted-foreground">{t('pages.portalSettings.messageHint', { placeholder: PORTAL_CODE_PLACEHOLDER })}</p>
            {messageMissingCode && <p role="alert" className="text-destructive">{t('pages.portalSettings.messageMissingCode', { placeholder: PORTAL_CODE_PLACEHOLDER })}</p>}
            <Button size="sm" variant="outline" onClick={() => setDraft((d) => ({ ...d, codeMessage: portalDefaults().codeMessage }))}>
              {t('pages.portalSettings.defaultMessage')}
            </Button>
          </div>

          {/* Operator links (his decision 5), shown at the foot of every portal page. */}
          <div className="space-y-3">
            <div>
              <p className="font-medium">{t('pages.portalSettings.legal.title')}</p>
              <p className="text-muted-foreground">{t('pages.portalSettings.legal.hint')}</p>
            </div>
            {([
              ['privacyUrl', 'portal-privacy-url', t('pages.portalSettings.legal.privacy'), privacyUrlProblem],
              ['imprintUrl', 'portal-imprint-url', t('pages.portalSettings.legal.imprint'), imprintUrlProblem],
            ] as const).map(([key, id, label, problem]) => (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={id}>{label}</Label>
                <Input id={id} type="url" inputMode="url" placeholder="https://" maxLength={PORTAL_URL_MAX} value={draft[key]}
                  aria-invalid={!!problem} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value.trim() }))} />
                {problem && <p role="alert" className="text-destructive">{t('pages.portalSettings.legal.invalid')}</p>}
              </div>
            ))}
          </div>

          {/* The portal's functions and who may use them (stage 2, his decision 1). */}
          <div className="space-y-3">
            <div>
              <p className="font-medium">{t('pages.portalSettings.features.title')}</p>
              <p className="text-muted-foreground">{t('pages.portalSettings.features.hint')}</p>
            </div>
            <ul className="divide-y divide-border rounded-md border border-border">
              {PORTAL_FEATURES.map((feature) => {
                const rights = draft.features[feature.id] ?? { enabled: false, groups: [] };
                return (
                  <li key={feature.id} className="space-y-3 p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p id={`portal-feature-name-${feature.id}`} className="font-medium">{t(`portal.features.${feature.id}.name`)}</p>
                        <p className="text-muted-foreground">{t(`portal.features.${feature.id}.description`)}</p>
                      </div>
                      {feature.alwaysOn
                        ? <Badge variant="secondary">{t('pages.portalSettings.features.alwaysOn')}</Badge>
                        : (
                          <div className="flex items-center gap-2">
                            {/* Named by the function and "On", not "On" alone: every function's switch reads the same otherwise. */}
                            <Switch id={`portal-feature-${feature.id}`} checked={rights.enabled} onCheckedChange={(v) => setFeature(feature.id, { enabled: v })}
                              aria-labelledby={`portal-feature-name-${feature.id} portal-feature-on-${feature.id}`} />
                            <Label id={`portal-feature-on-${feature.id}`} htmlFor={`portal-feature-${feature.id}`}>{t('pages.portalSettings.features.on')}</Label>
                          </div>
                        )}
                    </div>
                    {!feature.alwaysOn && rights.enabled && (
                      <div className="space-y-2">
                        <p className="text-muted-foreground">{t('pages.portalSettings.features.groupsHint')}</p>
                        <GroupChecklist groups={groups} loaded={groupsQ.isSuccess} selected={rights.groups} label={t(`portal.features.${feature.id}.name`)}
                          onChange={(next) => setFeature(feature.id, { groups: next })} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="text-muted-foreground">{t('pages.portalSettings.features.more')}</p>
          </div>

          <Button size="sm" onClick={() => save.mutate(draft)} disabled={!dirty || invalid || save.isPending}>
            {save.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">{t('pages.portalSettings.linksTitle')}</CardTitle></CardHeader>
        <CardContent className="text-sm">
          {!linksQ.data?.length ? (
            <EmptyState icon={UserRound} title={t('pages.portalSettings.noLinks')} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="font-normal">{t('pages.portalSettings.columns.nickname')}</th>
                    <th className="pl-2 font-normal">{t('pages.portalSettings.columns.uid')}</th>
                    <th className="pl-2 font-normal">{t('pages.portalSettings.columns.linked')}</th>
                    <th className="pl-2 font-normal">{t('pages.portalSettings.columns.lastSignIn')}</th>
                    <th className="pl-2 font-normal"><span className="sr-only">{t('pages.portalSettings.unlink')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {linksQ.data.map((l) => (
                    <tr key={l.id} className="border-t border-border">
                      <td className="max-w-[12rem] truncate py-1.5">{l.nickname}</td>
                      <td className="max-w-[14rem] truncate pl-2 font-mono text-xs" title={l.uid}>{l.uid}</td>
                      <td className="pl-2 tabular-nums">{formatTempDate(l.createdAt)}</td>
                      <td className="pl-2 tabular-nums">{formatTempDate(l.lastLoginAt)}</td>
                      <td className="pl-2 text-right">
                        <Button size="sm" variant="ghost" onClick={() => setUnlink(l)}>
                          <Link2Off className="mr-1.5 h-4 w-4" aria-hidden />{t('pages.portalSettings.unlink')}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={!!unlink}
        onOpenChange={(o) => { if (!o) setUnlink(null); }}
        title={t('pages.portalSettings.unlinkTitle')}
        description={t('pages.portalSettings.unlinkDescription', { nickname: unlink?.nickname ?? '' })}
        confirmLabel={t('pages.portalSettings.unlink')}
        destructive
        loading={remove.isPending}
        onConfirm={() => unlink && remove.mutate(unlink.id)}
      />
    </div>
  );
}
