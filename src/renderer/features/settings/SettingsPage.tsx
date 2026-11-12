import { Info, Settings2 } from 'lucide-react';
import type { AppInfoState } from '../../app/useAppInfo';
import { EmptyState, ErrorState, FormField, LoadingState, PageHeader, StatusBadge } from '../../components/ui';
import type { useSettings } from './useSettings';
export function SettingsPage({ settings, appInfo }: {
  settings: ReturnType<typeof useSettings>; appInfo: AppInfoState;
}) {
  const { state, retry, update } = settings;
  const ready = state.status === 'ready' || state.status === 'saving';
  const saving = state.status === 'saving';
  const current = ready ? state.settings : {
    navigationDensity: 'comfortable' as const, reduceMotion: false, appearance: 'dark' as const,
  };
  const change = (draft: Parameters<typeof update>[0]) => { void update(draft); };
  return <><PageHeader title="Settings" description="Make room for the way you work." action={<StatusBadge>Workspace saved</StatusBadge>} />
    {state.status === 'loading' && <LoadingState />}
    {state.status === 'unavailable' && <EmptyState icon={Settings2} title="Desktop settings unavailable" description="Persistent settings require the desktop application." />}
    {state.status === 'error' && <ErrorState retry={retry} />}
    {ready && <section className="settings-section" aria-label="Persistent settings status">
      <StatusBadge>{saving ? 'Saving' : `Saved · v${ready ? state.settings.version : 0}`}</StatusBadge>
      {state.errorCode && <p role="alert">Settings could not be saved. The current saved value was kept.</p>}
    </section>}
    {ready && <section className="settings-section" aria-labelledby="interface-title"><h2 id="interface-title">Interface</h2>
      <FormField label="Navigation density" htmlFor="density" description="Saved to this desktop workspace.">
        <select id="density" aria-describedby="density-description" disabled={saving} value={current.navigationDensity} onChange={(event) => change({ ...current, navigationDensity: event.target.value as 'compact' | 'comfortable' })}>
          <option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></FormField>
      <FormField label="Reduce motion" htmlFor="motion" description="System reduced-motion preferences are always respected.">
        <input id="motion" aria-describedby="motion-description" disabled={saving} type="checkbox" checked={current.reduceMotion} onChange={(event) => change({ ...current, reduceMotion: event.target.checked })} /></FormField>
      <FormField label="Appearance" htmlFor="appearance" description="Additional themes are not available yet.">
        <select id="appearance" aria-describedby="appearance-description" disabled value={current.appearance}><option value="dark">Graphite dark</option></select></FormField>
    </section>}
    <section className="settings-section"><h2>Data & storage</h2><p>Persistent settings are stored in the local workspace database. Backups and database management are not available yet.</p></section>
    <section className="settings-section" aria-label="About Aether"><h2>About Aether</h2>
      {appInfo.status === 'loading' && <LoadingState />}
      {appInfo.status === 'error' && <ErrorState retry={appInfo.retry} />}
      {appInfo.status === 'unavailable' && <EmptyState icon={Info} title="Desktop details unavailable" description="The desktop bridge is unavailable. Application version cannot be verified here." />}
      {appInfo.status === 'ready' && <dl className="app-details"><div><dt>Application</dt><dd>{appInfo.info.name}</dd></div>
        <div><dt>Version</dt><dd>{appInfo.info.version}</dd></div><div><dt>Build scope</dt><dd>UI prototype</dd></div></dl>}
    </section></>;
}
