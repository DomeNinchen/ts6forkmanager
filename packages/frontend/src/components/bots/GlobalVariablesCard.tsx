import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Globe, Pencil, Plus, Trash2 } from 'lucide-react';
import type { GlobalVariableList } from '@ts6/common';
import { globalVariablesApi } from '@/api/global-variables.api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { LoadingSpinner } from '@/components/shared/LoadingSpinner';
import { timeAgo } from '@/lib/utils';

type Variable = GlobalVariableList['variables'][number];
type Draft = { id?: number; name: string; value: string; description: string };

/**
 * Global flow variables of the selected virtual server ({{global.name}}): every flow there shares them.
 * Flows create them on their first write; here they can be seen, created, changed and deleted.
 */
export function GlobalVariablesCard({ configId, sid }: { configId: number; sid: number }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ['global-variables', configId, sid];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => globalVariablesApi.list(configId, sid) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<Variable | null>(null);

  const failed = (err: any) => toast.error(err?.response?.data?.error || t('pages.botList.globalVariables.saveFailed'));
  const save = useMutation({
    mutationFn: (d: Draft) => d.id
      ? globalVariablesApi.update(configId, sid, d.id, { value: d.value, description: d.description })
      : globalVariablesApi.create(configId, sid, { name: d.name, value: d.value, description: d.description }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); setDraft(null); toast.success(t('pages.botList.globalVariables.saved')); },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (id: number) => globalVariablesApi.remove(configId, sid, id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); setDeleting(null); toast.success(t('pages.botList.globalVariables.deleted')); },
    onError: failed,
  });

  const nameOk = /^[\w-]{1,100}$/.test(draft?.name ?? '');

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-sm font-medium flex items-center gap-2"><Globe className="h-4 w-4" aria-hidden /> {t('pages.botList.globalVariables.title', { sid })}</CardTitle>
          <Button size="sm" variant="outline" onClick={() => setDraft({ name: '', value: '', description: '' })}>
            <Plus className="h-4 w-4 mr-1" /> {t('pages.botList.globalVariables.add')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('pages.botList.globalVariables.description', { example: '{{global.name}}', interpolation: { escapeValue: false } })}</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {isLoading || !data ? <LoadingSpinner /> : data.variables.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('pages.botList.globalVariables.empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-muted-foreground text-left">
                <tr>
                  <th className="py-1 pr-3 font-medium">{t('pages.botList.globalVariables.name')}</th>
                  <th className="py-1 pr-3 font-medium">{t('pages.botList.globalVariables.value')}</th>
                  <th className="py-1 pr-3 font-medium">{t('pages.botList.globalVariables.usedBy')}</th>
                  <th className="py-1 pr-3 font-medium">{t('pages.botList.globalVariables.changed')}</th>
                  <th className="py-1"><span className="sr-only">{t('common.actions')}</span></th>
                </tr>
              </thead>
              <tbody>
                {data.variables.map((v) => (
                  <tr key={v.id} className="border-t border-border/50 align-top">
                    <td className="py-1.5 pr-3 font-mono-data">
                      {v.name}
                      {v.description && <div className="text-[10px] text-muted-foreground font-sans">{v.description}</div>}
                    </td>
                    <td className="py-1.5 pr-3 font-mono-data max-w-[16rem] truncate" title={v.value}>{v.value || <span className="text-muted-foreground">—</span>}</td>
                    <td className="py-1.5 pr-3">
                      {v.usedBy.length === 0 ? <span className="text-muted-foreground">{t('pages.botList.globalVariables.unused')}</span>
                        : v.usedBy.map((f, i) => <span key={f.id}>{i > 0 && ', '}<Link className="underline underline-offset-2" to={`/bots/${f.id}`}>{f.name}</Link></span>)}
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap text-muted-foreground">{timeAgo(new Date(v.updatedAt).getTime() / 1000)}</td>
                    <td className="py-1.5 whitespace-nowrap text-right">
                      <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t('pages.botList.globalVariables.edit', { name: v.name })} title={t('pages.botList.globalVariables.edit', { name: v.name })}
                        onClick={() => setDraft({ id: v.id, name: v.name, value: v.value, description: v.description ?? '' })}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive hover:text-destructive" aria-label={t('pages.botList.globalVariables.delete', { name: v.name })} title={t('pages.botList.globalVariables.delete', { name: v.name })}
                        onClick={() => setDeleting(v)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.dynamicNameFlows.length > 0 && (
          <p className="text-[10px] text-muted-foreground">
            {t('pages.botList.globalVariables.dynamicHint', { flows: data.dynamicNameFlows.map((f) => f.name).join(', ') })}
          </p>
        )}
      </CardContent>

      <Dialog open={!!draft} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{draft?.id ? t('pages.botList.globalVariables.edit', { name: draft.name }) : t('pages.botList.globalVariables.add')}</DialogTitle></DialogHeader>
          {draft && (
            <div className="space-y-3">
              <div>
                <Label htmlFor="gv-name">{t('pages.botList.globalVariables.name')}</Label>
                <Input id="gv-name" className="font-mono-data" value={draft.name} disabled={!!draft.id} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                {!draft.id && <p className="text-[10px] text-muted-foreground mt-1">{t('pages.botList.globalVariables.nameRule')}</p>}
              </div>
              <div>
                <Label htmlFor="gv-value">{t('pages.botList.globalVariables.value')}</Label>
                <Textarea id="gv-value" className="font-mono-data text-xs" rows={4} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
                <p className="text-[10px] text-muted-foreground mt-1">{t('pages.botList.globalVariables.noSecrets')}</p>
              </div>
              <div>
                <Label htmlFor="gv-desc">{t('pages.botList.globalVariables.note')}</Label>
                <Input id="gv-desc" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
            <Button onClick={() => draft && save.mutate(draft)} disabled={!draft || !nameOk || save.isPending}>{t('common.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('pages.botList.globalVariables.delete', { name: deleting?.name ?? '' })}
        description={deleting?.usedBy.length
          ? t('pages.botList.globalVariables.deleteUsed', { flows: deleting.usedBy.map((f) => f.name).join(', ') })
          : t('pages.botList.globalVariables.deleteConfirm')}
        destructive
        loading={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </Card>
  );
}
