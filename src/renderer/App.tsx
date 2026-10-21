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

export function App(): ReactElement {
  const [page, setPage] = useState<PageId>('overview');
  const [compact, setCompact] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const appInfo = useAppInfo();
  const pages = {
    overview: <OverviewPage navigate={setPage} />,
    agents: <AgentsPage navigate={setPage} />,
    runs: <RunsPage navigate={setPage} />,
    models: <ModelsPage />,
    tools: <ToolsPage navigate={setPage} />,
    security: <SecurityPage />,
    settings: <SettingsPage compact={compact} setCompact={setCompact} reduceMotion={reduceMotion} setReduceMotion={setReduceMotion} appInfo={appInfo} />,
  };
  return <AppShell page={page} navigate={setPage} compact={compact} reduceMotion={reduceMotion}
    version={appInfo.status === 'ready' ? appInfo.info.version : undefined}>{pages[page]}</AppShell>;
}
