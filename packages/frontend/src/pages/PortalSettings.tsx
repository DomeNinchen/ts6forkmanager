import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Link2Off, UserRound } from 'lucide-react';
import { PORTAL_CODE_MESSAGE_MAX, PORTAL_CODE_PLACEHOLDER, PORTAL_DEFAULTS, portalSettingsProblem, type PortalLinkEntry, type PortalSettings as Settings } from '@ts6/common';
import { portalAdminApi } from '@/api/portal.api';
import { useServerStore } from '@/stores/server.store';
import { useServerGroups } from '@/hooks/use-groups';
import { tsErrorMessage } from '@/lib/ts-errors';
import { formatTempDate } from '@/components/temporary-groups/TemporaryGroups';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState } from '@/components/shared/EmptyState';
import { PageLoader } from '@/components/shared/LoadingSpinner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';

// Admin page of the self-service portal (roadmap #28/#29) for the selected virtual server.
export default function PortalSettings() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { selectedConfigId: c, selectedSid: s } = useServerStore();
  const settingsQ = useQuery({ queryKey: ['portal-settings', c, s], queryFn: () => portalAdminApi.settings(c!, s!), enabled: !!c && !!s });
  const linksQ = useQuery({ queryKey: ['portal-links', c, s], queryFn: () => portalAdminApi.links(c!, s!), enabled: !!c && !!s });
  const groupsQ = useServerGroups();
  const [draft, setDraft] = useState<Settings>(PORTAL_DEFAULTS);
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
  const groups = ((groupsQ.data ?? []) as any[]).filter((g) => String(g.type) === '1');
  const problem = portalSettingsProblem(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settingsQ.data ?? PORTAL_DEFAULTS);
  const toggleGroup = (sgid: number, on: boolean) =>
    setDraft((d) => ({ ...d, allowedGroups: on ? [...d.allowedGroups, sgid] : d.allowedGroups.filter((g) => g !== sgid) }));
  const portalUrl = `${window.location.origin}/portal`;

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

          <div className="space-y-2">
            <Label>{t('pages.portalSettings.groups')}</Label>
            <p className="text-muted-foreground">{t('pages.portalSettings.groupsHint')}</p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {groups.map((g) => {
                const sgid = Number(g.sgid);
                return (
                  <label key={sgid} className="flex min-w-0 items-center gap-2">
                    <Checkbox checked={draft.allowedGroups.includes(sgid)} onCheckedChange={(v) => toggleGroup(sgid, v === true)} />
                    <span className="truncate">{g.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="portal-message">{t('pages.portalSettings.message')}</Label>
            <Textarea id="portal-message" rows={3} maxLength={PORTAL_CODE_MESSAGE_MAX} value={draft.codeMessage}
              onChange={(e) => setDraft((d) => ({ ...d, codeMessage: e.target.value }))} />
            <p className="text-muted-foreground">{t('pages.portalSettings.messageHint', { placeholder: PORTAL_CODE_PLACEHOLDER })}</p>
            {problem && <p role="alert" className="text-destructive">{t('pages.portalSettings.messageMissingCode', { placeholder: PORTAL_CODE_PLACEHOLDER })}</p>}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => save.mutate(draft)} disabled={!dirty || !!problem || save.isPending}>
              {save.isPending ? t('common.saving') : t('common.save')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDraft((d) => ({ ...d, codeMessage: PORTAL_DEFAULTS.codeMessage }))}>
              {t('pages.portalSettings.defaultMessage')}
            </Button>
          </div>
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
