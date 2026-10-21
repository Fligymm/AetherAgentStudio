import { ArrowRight, Bot, Plus } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
export function AgentsPage({ navigate }: { navigate: Navigate }) {
  return <><PageHeader title="Agents" description="Define a purpose. Choose a model. Set clear boundaries."
    action={<Button icon={Plus} variant="primary" disabled aria-describedby="agent-note">Create agent</Button>} />
    <div className="list-heading"><h2>Agent library</h2><StatusBadge>No data source</StatusBadge></div>
    <EmptyState icon={Bot} title="Your agent library starts here" description="No agents are loaded. Creation, editing and storage are not implemented in this prototype.">
      <Button icon={ArrowRight} onClick={() => navigate('models')}>Explore Models</Button></EmptyState>
    <p className="availability-note" id="agent-note">Create agent is unavailable until configuration and storage are implemented.</p></>;
}
