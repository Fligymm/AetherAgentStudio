import { useState, type ReactElement } from 'react';
import { AppShell } from './app/AppShell';
import type { PageId } from './app/routes';
import { useAppInfo } from './app/useAppInfo';
import { OverviewPage } from './features/dashboard/OverviewPage';
import { AgentsPage } from './features/agents/AgentsPage';
import { RunsPage } from './features/runs/RunsPage';
import { ModelsPage } from './features/models/ModelsPage';
import { ToolsPage } from './features/tools/ToolsPage';
import { SecurityPage } from './features/security/SecurityPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { useSettings } from './features/settings/useSettings';

export function App(): ReactElement {
  const [page, setPage] = useState<PageId>('overview');
  const settings = useSettings();
  const appInfo = useAppInfo();
  const compact = settings.state.status === 'ready' || settings.state.status === 'saving'
    ? settings.state.settings.navigationDensity === 'compact' : false;
  const reduceMotion = settings.state.status === 'ready' || settings.state.status === 'saving'
    ? settings.state.settings.reduceMotion : false;
  const pages = {
    overview: <OverviewPage navigate={setPage} />,
    agents: <AgentsPage navigate={setPage} />,
    runs: <RunsPage navigate={setPage} />,
    models: <ModelsPage />,
    tools: <ToolsPage navigate={setPage} />,
    security: <SecurityPage />,
    settings: <SettingsPage settings={settings} appInfo={appInfo} />,
  };
  return <AppShell page={page} navigate={setPage} compact={compact} reduceMotion={reduceMotion}
    version={appInfo.status === 'ready' ? appInfo.info.version : undefined}>{pages[page]}</AppShell>;
}
