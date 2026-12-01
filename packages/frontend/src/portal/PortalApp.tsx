import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, LogOut, MessageSquareText, UserRound } from 'lucide-react';
import type { PortalProfile, PortalServerEntry } from '@ts6/common';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { portalApi, portalSession, writeTokens } from './portal-api';

// The self-service portal for TeamSpeak users (roadmap #28/#29), loaded on /portal instead of the admin
// interface (main.tsx) - none of the admin pages, stores or layout come with it.

/** The message for a failed portal request, by its status. */
function useErrorText() {
  const { t } = useTranslation();
  return (err: any, wrongCode = false): string => {
    const status = err?.response?.status;
    if (status === 429) return t('portal.errors.tooMany');
    if (status === 401 && wrongCode) return t('portal.errors.wrongCode');
    if (status === 403) return t('portal.errors.notAllowed');
    if (status === 404) return t('portal.errors.off');
    if (status === 503) return t('portal.errors.unreachable');
    return t('portal.errors.generic');
  };
}

function Shell({ children, onLogout }: { children: React.ReactNode; onLogout?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <UserRound className="h-5 w-5 shrink-0 text-primary" />
            <span className="truncate font-semibold text-foreground">{t('portal.title')}</span>
          </div>
          {onLogout && (
            <Button variant="ghost" size="sm" onClick={onLogout}>
              <LogOut className="mr-1.5 h-4 w-4" />{t('portal.signOut')}
            </Button>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6">{children}</main>
    </div>
  );
}

function SignIn() {
  const { t } = useTranslation();
  const errorText = useErrorText();
  const [servers, setServers] = useState<PortalServerEntry[] | null>(null);
  const [server, setServer] = useState('');
  const [identity, setIdentity] = useState('');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    portalApi.servers()
      .then((list) => { setServers(list); if (list.length) setServer(`${list[0].configId}/${list[0].sid}`); })
      .catch((err) => { setServers([]); setError(errorText(err)); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const request = async (e: React.FormEvent) => {
    e.preventDefault();
    const [configId, sid] = server.split('/').map(Number);
    setBusy(true); setError(null);
    try {
      setRequestId((await portalApi.requestCode({ configId, sid, identity: identity.trim() })).requestId);
      setCode('');
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { writeTokens(await portalApi.verify({ requestId: requestId!, code })); }
    catch (err) { setError(errorText(err, true)); } finally { setBusy(false); }
  };

  if (!servers) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (!servers.length) {
    return <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">{error ?? t('portal.notAvailable')}</CardContent></Card>;
  }

  return (
    <Card>
      <CardHeader><CardTitle>{t('portal.signIn.title')}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {!requestId ? (
          // Own keys: otherwise React reuses the "Back" button as this form's submit button within the same click, which submits it.
          <form key="identity" onSubmit={request} className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('portal.signIn.intro')}</p>
            {servers.length > 1 && (
              <div className="space-y-1.5">
                <Label>{t('portal.signIn.server')}</Label>
                <Select value={server} onValueChange={setServer}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {servers.map((s) => <SelectItem key={`${s.configId}/${s.sid}`} value={`${s.configId}/${s.sid}`}>{s.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="portal-identity">{t('portal.signIn.identity')}</Label>
              <Input id="portal-identity" value={identity} onChange={(e) => setIdentity(e.target.value)} maxLength={128} autoComplete="username" required />
              <p className="text-xs text-muted-foreground">{t('portal.signIn.identityHint')}</p>
            </div>
            <Button type="submit" className="w-full" disabled={busy || !identity.trim()}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{t('portal.signIn.sendCode')}
            </Button>
          </form>
        ) : (
          <form key="code" onSubmit={verify} className="space-y-4">
            <div className="flex gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
              <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>{t('portal.signIn.sent')}</span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="portal-code">{t('portal.signIn.code')}</Label>
              <Input id="portal-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={16}
                autoComplete="one-time-code" autoCapitalize="characters" className="font-mono tracking-widest" required />
            </div>
            <Button type="submit" className="w-full" disabled={busy || !code.trim()}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{t('portal.signIn.confirm')}
            </Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => { setRequestId(null); setError(null); }}>
              {t('portal.signIn.back')}
            </Button>
          </form>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}

function Profile() {
  const { t, i18n } = useTranslation();
  const errorText = useErrorText();
  const [profile, setProfile] = useState<PortalProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    portalApi.me().then(setProfile).catch((err) => setError(errorText(err)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">{error}</CardContent></Card>;
  if (!profile) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;

  const row = (label: string, value: React.ReactNode) => (
    <div className="grid gap-1 py-2 sm:grid-cols-[10rem_1fr] sm:gap-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{value}</dd>
    </div>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="break-all">{profile.nickname}</span>
          <Badge variant={profile.online ? 'default' : 'secondary'}>{profile.online ? t('portal.profile.online') : t('portal.profile.offline')}</Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">{profile.serverName}</p>
      </CardHeader>
      <CardContent>
        <dl className="divide-y divide-border">
          {row(t('portal.profile.uid'), <code className="break-all font-mono text-xs">{profile.uid}</code>)}
          {row(t('portal.profile.groups'), profile.groups.length
            ? <div className="flex flex-wrap gap-1.5">{profile.groups.map((g) => <Badge key={g.sgid} variant="outline">{g.name}</Badge>)}</div>
            : <span className="text-muted-foreground">{t('portal.profile.noGroups')}</span>)}
          {row(t('portal.profile.linkedAt'), new Date(profile.linkedAt).toLocaleString(i18n.language))}
        </dl>
      </CardContent>
    </Card>
  );
}

export default function PortalApp() {
  const session = useSyncExternalStore(portalSession.subscribe, portalSession.get);
  const { t } = useTranslation();
  useEffect(() => { document.title = t('portal.title'); }, [t]);
  return session
    ? <Shell onLogout={() => { void portalApi.logout(); }}><Profile /></Shell>
    : <Shell><SignIn /></Shell>;
}
