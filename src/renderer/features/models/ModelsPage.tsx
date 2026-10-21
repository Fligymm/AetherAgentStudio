import { Boxes, Cloud, Monitor, Plus } from 'lucide-react';
import { Button, Card, EmptyState, PageHeader, StatusBadge } from '../../components/ui';
export function ModelsPage() {
  return <><PageHeader title="Models" description="One workspace for local and cloud model configurations."
    action={<Button icon={Plus} variant="primary" disabled aria-describedby="model-note">Add model</Button>} />
    <EmptyState icon={Boxes} title="No model configurations loaded" description="Provider configuration, credentials and connection testing are not available yet." />
    <p className="availability-note" id="model-note">Add model is unavailable. No model requests are sent and no credentials are stored.</p>
    <h2 className="section-heading">Planned providers</h2><div className="card-grid two-columns">
      <Card title="OpenAI-compatible" icon={Cloud}><StatusBadge>Planned</StatusBadge><p>Cloud configuration with an explicit data destination.</p></Card>
      <Card title="Ollama" icon={Monitor}><StatusBadge>Planned</StatusBadge><p>Local configuration with independent connection validation.</p></Card>
    </div></>;
}
