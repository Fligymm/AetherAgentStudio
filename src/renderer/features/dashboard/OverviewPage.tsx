import { ArrowRight, Bot, Boxes, History, Plug } from 'lucide-react';
import type { Navigate } from '../../app/routes';
import { Button, Card, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
export function OverviewPage({ navigate }: { navigate: Navigate }) {
  return <>
    <PageHeader title="Aether Agent Studio" description="A focused workspace for agents, models and controlled execution."
      action={<StatusBadge tone="warning">Runtime not connected</StatusBadge>} />
    <section className="workspace-intro" aria-labelledby="intro-title">
      <div><p className="eyebrow">START WITH A CLEAR FOUNDATION</p><h2 id="intro-title">Your workspace, ready to take shape.</h2>
        <p>Agents and model connections are stored locally in this workspace. Run history appears after the runtime is implemented.</p>
        <Button variant="primary" icon={ArrowRight} onClick={() => navigate('agents')}>Explore Agents</Button></div>
      <div className="foundation-map" aria-label="Planned workflow, runtime pending">
        <Bot aria-hidden="true" /><span>Define</span><ArrowRight aria-hidden="true" /><Boxes aria-hidden="true" /><span>Connect</span>
        <small>PLANNED WORKFLOW / RUNTIME PENDING</small>
      </div>
    </section>
    <h2 className="section-heading">Workspace essentials</h2>
    <div className="card-grid">
      <Card icon={Bot} title="Your agents"><StatusBadge tone="success">Local data</StatusBadge><p>Agent definitions and version history are stored on this machine.</p><Button variant="ghost" icon={ArrowRight} onClick={() => navigate('agents')}>Open Agents</Button></Card>
      <Card icon={Boxes} title="Model connections"><StatusBadge tone="success">Configurable</StatusBadge><p>Connect OpenAI-compatible and Ollama providers with stored credentials.</p><Button variant="ghost" icon={ArrowRight} onClick={() => navigate('models')}>Open Models</Button></Card>
      <Card icon={Plug} title="Tools & permissions"><StatusBadge>Internal only</StatusBadge><p>Registry and policy services exist in the main process; no tool is wired to this interface.</p><Button variant="ghost" icon={ArrowRight} onClick={() => navigate('tools')}>Open Tools</Button></Card>
    </div>
    <div className="section-heading heading-with-action"><h2>Recent activity</h2><Button variant="ghost" icon={ArrowRight} onClick={() => navigate('runs')}>View Runs</Button></div>
    <EmptyState icon={History} title="No run history connected" description="Run records will appear after the agent runtime is implemented." />
  </>;
}
