import { Info } from 'lucide-react';
import type { AppInfoState } from '../../app/useAppInfo';
import { EmptyState, ErrorState, FormField, LoadingState, PageHeader, StatusBadge } from '../../components/ui';
export function SettingsPage({ compact, setCompact, reduceMotion, setReduceMotion, appInfo }: {
  compact: boolean; setCompact: (value: boolean) => void; reduceMotion: boolean;
  setReduceMotion: (value: boolean) => void; appInfo: AppInfoState;
}) {
  return <><PageHeader title="Settings" description="Make room for the way you work." action={<StatusBadge>Session only</StatusBadge>} />
    <section className="settings-section" aria-labelledby="interface-title"><h2 id="interface-title">Interface</h2>
      <FormField label="Navigation density" htmlFor="density" description="Session only. Resets when the application reloads.">
        <select id="density" aria-describedby="density-description" value={compact ? 'compact' : 'comfortable'} onChange={(event) => setCompact(event.target.value === 'compact')}>
          <option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></FormField>
      <FormField label="Reduce motion" htmlFor="motion" description="System reduced-motion preferences are always respected.">
        <input id="motion" aria-describedby="motion-description" type="checkbox" checked={reduceMotion} onChange={(event) => setReduceMotion(event.target.checked)} /></FormField>
      <FormField label="Appearance" htmlFor="appearance" description="Additional themes are not available yet.">
        <select id="appearance" aria-describedby="appearance-description" disabled value="dark"><option value="dark">Graphite dark</option></select></FormField>
    </section>
    <section className="settings-section"><h2>Data & storage</h2><p>Persistent settings, backups and database management are not implemented. Preferences remain in memory.</p></section>
    <section className="settings-section" aria-label="About Aether"><h2>About Aether</h2>
      {appInfo.status === 'loading' && <LoadingState />}
      {appInfo.status === 'error' && <ErrorState retry={appInfo.retry} />}
      {appInfo.status === 'unavailable' && <EmptyState icon={Info} title="Desktop details unavailable" description="The desktop bridge is unavailable. Application version cannot be verified here." />}
      {appInfo.status === 'ready' && <dl className="app-details"><div><dt>Application</dt><dd>{appInfo.info.name}</dd></div>
        <div><dt>Version</dt><dd>{appInfo.info.version}</dd></div><div><dt>Build scope</dt><dd>UI prototype</dd></div></dl>}
    </section></>;
}
