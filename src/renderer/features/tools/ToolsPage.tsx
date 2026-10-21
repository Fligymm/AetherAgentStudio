import { ArrowRight, Plug, Plus } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, PageHeader } from '../../components/ui';
export function ToolsPage({ navigate }: { navigate: Navigate }) {
  return <><PageHeader title="Tools" description="Explicit capabilities. Constrained access."
    action={<Button icon={Plus} disabled aria-describedby="tools-note">Register tool</Button>} />
    <EmptyState icon={Plug} title="No tools registered" description="Registration and execution are not implemented. This interface exposes no file access or command execution.">
      <Button icon={ArrowRight} onClick={() => navigate('security')}>Review Security</Button></EmptyState>
    <p className="availability-note" id="tools-note">Registration will require a validated schema, risk classification and permission checks.</p></>;
}
