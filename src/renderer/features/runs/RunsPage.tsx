import { ArrowRight, History } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, PageHeader } from '../../components/ui';
export function RunsPage({ navigate }: { navigate: Navigate }) {
  return <><PageHeader title="Runs" description="A record of execution, decisions and results." />
    <EmptyState icon={History} title="No run records loaded" description="No runtime or history storage is connected. This prototype has not executed any tasks.">
      <Button icon={ArrowRight} onClick={() => navigate('agents')}>Explore Agents</Button></EmptyState></>;
}
